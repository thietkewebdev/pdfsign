//! Tell an account about something that happened: the in-app bell and, when the account
//! has one, its webhook.

use crate::state::AppState;
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;
use std::net::IpAddr;
use std::time::Duration;

/// A line in the bell menu.
pub async fn notify(
    state: &AppState,
    user_id: &str,
    kind: &str,
    title: &str,
    body: Option<&str>,
    link: Option<&str>,
) {
    let r = sqlx::query(
        "INSERT INTO notifications (user_id, kind, title, body, link) VALUES ($1,$2,$3,$4,$5)",
    )
    .bind(user_id)
    .bind(kind)
    .bind(title)
    .bind(body)
    .bind(link)
    .execute(&state.db)
    .await;
    if let Err(e) = r {
        tracing::error!(error = %e, "notification write failed");
    }
    // Keep the newest 200 per account.
    let _ = sqlx::query(
        "DELETE FROM notifications WHERE user_id = $1 AND id < (SELECT id FROM notifications WHERE user_id = $1 ORDER BY id DESC OFFSET 200 LIMIT 1)",
    )
    .bind(user_id)
    .execute(&state.db)
    .await;
}

fn private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_unspecified()
                || v.is_broadcast()
                || v.octets()[0] == 100 && (v.octets()[1] & 0xc0) == 64
        }
        IpAddr::V6(v) => {
            v.is_loopback()
                || v.is_unspecified()
                || (v.segments()[0] & 0xfe00) == 0xfc00
                || (v.segments()[0] & 0xffc0) == 0xfe80
                || v.to_ipv4_mapped()
                    .is_some_and(|m| private_ip(IpAddr::V4(m)))
        }
    }
}

fn allow_private() -> bool {
    std::env::var("WEBHOOK_ALLOW_PRIVATE").ok().as_deref() == Some("1")
}

/// A webhook must be a public https address: the server will not call into private networks.
pub fn webhook_url_ok(raw: &str) -> Result<url::Url, String> {
    let u = url::Url::parse(raw.trim()).map_err(|_| "Địa chỉ webhook không hợp lệ".to_string())?;
    let dev = allow_private();
    if u.scheme() != "https" && !(dev && u.scheme() == "http") {
        return Err("Webhook phải dùng https://".into());
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err("Địa chỉ webhook không được chứa tên đăng nhập".into());
    }
    let host = u
        .host_str()
        .ok_or("Địa chỉ webhook thiếu tên miền")?
        .to_ascii_lowercase();
    if !dev {
        let literal = host.trim_matches(['[', ']']).parse::<IpAddr>().ok();
        if host == "localhost"
            || host.ends_with(".local")
            || host.ends_with(".internal")
            || literal.is_some_and(private_ip)
        {
            return Err("Webhook phải là địa chỉ công khai trên Internet".into());
        }
    }
    Ok(u)
}

async fn resolves_public(u: &url::Url) -> bool {
    if allow_private() {
        return true;
    }
    let Some(host) = u.host_str() else {
        return false;
    };
    let port = u.port_or_known_default().unwrap_or(443);
    match tokio::net::lookup_host((host.trim_matches(['[', ']']), port)).await {
        Ok(addrs) => {
            let all: Vec<_> = addrs.collect();
            !all.is_empty() && all.iter().all(|a| !private_ip(a.ip()))
        }
        Err(_) => false,
    }
}

pub fn sign(secret: &str, timestamp: i64, body: &str) -> String {
    let mut mac =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(format!("{timestamp}.{body}").as_bytes());
    format!("sha256={}", hex::encode(mac.finalize().into_bytes()))
}

/// One POST. Returns (http status, error text).
pub async fn deliver_once(
    url: &url::Url,
    secret: &str,
    body: &str,
) -> (Option<u16>, Option<String>) {
    if !resolves_public(url).await {
        return (
            None,
            Some("Tên miền không trỏ tới địa chỉ công khai".into()),
        );
    }
    let ts = chrono::Utc::now().timestamp();
    let (u, sig, payload) = (url.to_string(), sign(secret, ts, body), body.to_string());
    let res = tokio::task::spawn_blocking(move || -> Result<u16, String> {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(10)))
            .http_status_as_error(false)
            .max_redirects(0)
            .build()
            .into();
        agent
            .post(&u)
            .header("Content-Type", "application/json")
            .header("User-Agent", "PDFSign-Webhook/1")
            .header("X-PDFSign-Timestamp", &ts.to_string())
            .header("X-PDFSign-Signature", &sig)
            .send(payload.as_bytes())
            .map(|r| r.status().as_u16())
            .map_err(|e| e.to_string())
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()));
    match res {
        Ok(s) if (200..300).contains(&s) => (Some(s), None),
        Ok(s) => (Some(s), Some(format!("Máy chủ của bạn trả mã {s}"))),
        Err(e) => (None, Some(e.chars().take(200).collect())),
    }
}

pub fn event_body(event: &str, data: Value) -> String {
    json!({
        "id": crate::crypto::generate_id("evt_"),
        "event": event,
        "createdAt": chrono::Utc::now().to_rfc3339(),
        "data": data,
    })
    .to_string()
}

async fn record(
    state: &AppState,
    user_id: &str,
    event: &str,
    url: &str,
    status: Option<u16>,
    error: Option<&str>,
    attempts: i32,
) {
    let _ = sqlx::query("INSERT INTO webhook_deliveries (user_id, event, url, status, error, attempts) VALUES ($1,$2,$3,$4,$5,$6)")
        .bind(user_id)
        .bind(event)
        .bind(url)
        .bind(status.map(|s| s as i32))
        .bind(error)
        .bind(attempts)
        .execute(&state.db)
        .await;
    let _ = sqlx::query(
        "DELETE FROM webhook_deliveries WHERE user_id = $1 AND id < (SELECT id FROM webhook_deliveries WHERE user_id = $1 ORDER BY id DESC OFFSET 50 LIMIT 1)",
    )
    .bind(user_id)
    .execute(&state.db)
    .await;
}

/// Send `event` to the account's webhook in the background (three tries), if it has one.
pub fn webhook(state: &AppState, user_id: &str, event: &'static str, data: Value) {
    let (state, user_id) = (state.clone(), user_id.to_string());
    tokio::spawn(async move {
        let cfg: Option<(Option<String>, Option<String>)> =
            sqlx::query_as("SELECT webhook_url, webhook_secret FROM users WHERE id = $1")
                .bind(&user_id)
                .fetch_optional(&state.db)
                .await
                .ok()
                .flatten();
        let Some((Some(raw), Some(secret))) = cfg else {
            return;
        };
        let Ok(url) = webhook_url_ok(&raw) else {
            return;
        };
        let body = event_body(event, data);
        let mut last = (None, None);
        let mut attempts = 0;
        for wait in [0u64, 5, 30] {
            if wait > 0 {
                tokio::time::sleep(Duration::from_secs(wait)).await;
            }
            attempts += 1;
            last = deliver_once(&url, &secret, &body).await;
            if last.1.is_none() {
                break;
            }
        }
        record(
            &state,
            &user_id,
            event,
            &raw,
            last.0,
            last.1.as_deref(),
            attempts,
        )
        .await;
    });
}

/// Send a test event now and report what the receiving server answered.
pub async fn webhook_test(
    state: &AppState,
    user_id: &str,
    raw: &str,
    secret: &str,
) -> (Option<u16>, Option<String>) {
    let url = match webhook_url_ok(raw) {
        Ok(u) => u,
        Err(e) => return (None, Some(e)),
    };
    let body = event_body(
        "webhook.test",
        json!({ "message": "PDFSign webhook hoạt động" }),
    );
    let r = deliver_once(&url, secret, &body).await;
    record(state, user_id, "webhook.test", raw, r.0, r.1.as_deref(), 1).await;
    r
}
