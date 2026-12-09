//! "Continue with Google" — OAuth 2.0 authorization-code flow with PKCE, done
//! entirely on the server. The browser only ever sees Google's consent screen
//! and our redirects; the client secret and tokens never reach it.
//!
//! Accounts are matched by Google's stable `sub`, then by verified email (an
//! existing email/password account gets Google linked to it).

use crate::auth::create_session;
use crate::crypto::generate_id;
use crate::guest::attach_guest_docs_to_user;
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::response::{IntoResponse, Redirect, Response};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::time::Duration;
use subtle::ConstantTimeEq;

const COOKIE: &str = "pdfsign_oauth";
const COOKIE_PATH: &str = "/api/v1/auth/google";

fn random_b64(n: usize) -> String {
    let mut b = vec![0u8; n];
    rand::rngs::OsRng.fill_bytes(&mut b);
    URL_SAFE_NO_PAD.encode(b)
}

/// Only same-site relative paths: "/dashboard", never "//evil.com" or "https://…".
fn safe_next(next: Option<&str>) -> String {
    match next {
        Some(n)
            if n.starts_with('/')
                && !n.starts_with("//")
                && !n.starts_with("/\\")
                && n.len() < 300
                && !n.contains(['\r', '\n']) =>
        {
            n.to_string()
        }
        _ => "/dashboard".into(),
    }
}

fn redirect_uri(state: &AppState) -> String {
    format!(
        "{}/api/v1/auth/google/callback",
        state.cfg.public_url.trim_end_matches('/')
    )
}

fn fail(jar: CookieJar, code: &str) -> Response {
    (
        jar.remove(Cookie::build(COOKIE).path(COOKIE_PATH)),
        Redirect::to(&format!("/login?error={code}")),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct StartQuery {
    pub next: Option<String>,
}

/// GET /auth/google/start?next=/documents
pub async fn start(
    State(state): State<AppState>,
    jar: CookieJar,
    Query(q): Query<StartQuery>,
) -> Response {
    let Some(client_id) = state
        .cfg
        .google_client_id
        .clone()
        .filter(|_| state.cfg.google_enabled())
    else {
        return Redirect::to("/login?error=google_off").into_response();
    };
    let st = random_b64(24);
    let verifier = random_b64(48);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let next = safe_next(q.next.as_deref());
    let value = format!(
        "{st}.{verifier}.{}",
        URL_SAFE_NO_PAD.encode(next.as_bytes())
    );
    let mut cookie = Cookie::new(COOKIE, value);
    cookie.set_http_only(true);
    cookie.set_path(COOKIE_PATH);
    // Lax: the cookie must come back on Google's top-level redirect to our callback.
    cookie.set_same_site(SameSite::Lax);
    cookie.set_secure(state.cfg.cookie_secure);
    cookie.set_max_age(time::Duration::minutes(10));
    let mut url = url::Url::parse(&state.cfg.google_auth_url).expect("google auth url");
    url.query_pairs_mut()
        .append_pair("client_id", &client_id)
        .append_pair("redirect_uri", &redirect_uri(&state))
        .append_pair("response_type", "code")
        .append_pair("scope", "openid email profile")
        .append_pair("state", &st)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("prompt", "select_account");
    (jar.add(cookie), Redirect::to(url.as_str())).into_response()
}

#[derive(Deserialize)]
pub struct CallbackQuery {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

#[derive(Deserialize)]
struct GoogleUser {
    sub: String,
    email: Option<String>,
    email_verified: Option<bool>,
    name: Option<String>,
}

/// Exchange the code (with the PKCE verifier) and read the verified profile.
fn fetch_profile(
    token_url: &str,
    userinfo_url: &str,
    form: Vec<(&'static str, String)>,
) -> Result<GoogleUser, String> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(15)))
        .http_status_as_error(false)
        .build()
        .into();
    let pairs: Vec<(&str, &str)> = form.iter().map(|(k, v)| (*k, v.as_str())).collect();
    let mut resp = agent
        .post(token_url)
        .send_form(pairs)
        .map_err(|e| format!("token request: {e}"))?;
    let status = resp.status().as_u16();
    let body = resp
        .body_mut()
        .with_config()
        .limit(64 * 1024)
        .read_to_string()
        .unwrap_or_default();
    if status != 200 {
        return Err(format!(
            "token endpoint {status}: {}",
            body.chars().take(200).collect::<String>()
        ));
    }
    let tok: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("token json: {e}"))?;
    let access = tok
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or("no access_token")?;
    let mut resp = agent
        .get(userinfo_url)
        .header("Authorization", &format!("Bearer {access}"))
        .call()
        .map_err(|e| format!("userinfo request: {e}"))?;
    let status = resp.status().as_u16();
    let body = resp
        .body_mut()
        .with_config()
        .limit(64 * 1024)
        .read_to_string()
        .unwrap_or_default();
    if status != 200 {
        return Err(format!("userinfo {status}"));
    }
    serde_json::from_str(&body).map_err(|e| format!("userinfo json: {e}"))
}

/// GET /auth/google/callback
pub async fn callback(
    State(state): State<AppState>,
    jar: CookieJar,
    Query(q): Query<CallbackQuery>,
) -> Response {
    if q.error.is_some() {
        return fail(jar, "google_denied");
    }
    let Some(saved) = jar.get(COOKIE).map(|c| c.value().to_string()) else {
        return fail(jar, "google_expired");
    };
    let mut parts = saved.splitn(3, '.');
    let (Some(st), Some(verifier), Some(next_b64)) = (parts.next(), parts.next(), parts.next())
    else {
        return fail(jar, "google_failed");
    };
    let given = q.state.unwrap_or_default();
    if given.is_empty() || !bool::from(given.as_bytes().ct_eq(st.as_bytes())) {
        return fail(jar, "google_failed");
    }
    let next = safe_next(
        URL_SAFE_NO_PAD
            .decode(next_b64)
            .ok()
            .and_then(|b| String::from_utf8(b).ok())
            .as_deref(),
    );
    let (Some(code), Some(cid), Some(secret)) = (
        q.code,
        state.cfg.google_client_id.clone(),
        state.cfg.google_client_secret.clone(),
    ) else {
        return fail(jar, "google_failed");
    };
    let form = vec![
        ("code", code),
        ("client_id", cid),
        ("client_secret", secret),
        ("redirect_uri", redirect_uri(&state)),
        ("grant_type", "authorization_code".to_string()),
        ("code_verifier", verifier.to_string()),
    ];
    let (tu, uu) = (
        state.cfg.google_token_url.clone(),
        state.cfg.google_userinfo_url.clone(),
    );
    let profile = match tokio::task::spawn_blocking(move || fetch_profile(&tu, &uu, form)).await {
        Ok(Ok(p)) => p,
        Ok(Err(e)) => {
            tracing::warn!(error = %e, "google sign-in failed");
            return fail(jar, "google_failed");
        }
        Err(_) => return fail(jar, "google_failed"),
    };
    let Some(email) = profile
        .email
        .map(|e| e.trim().to_lowercase())
        .filter(|e| e.contains('@'))
    else {
        return fail(jar, "google_unverified");
    };
    if profile.email_verified != Some(true) {
        return fail(jar, "google_unverified");
    }

    type Found = (
        String,
        bool,
        Option<String>,
        Option<chrono::DateTime<chrono::Utc>>,
    );
    let found: Result<Option<Found>, _> = sqlx::query_as(
        "SELECT id, is_disabled, google_sub, email_verified_at FROM users WHERE google_sub = $1 OR email = $2 ORDER BY (google_sub = $1) DESC NULLS LAST LIMIT 1",
    )
    .bind(&profile.sub)
    .bind(&email)
    .fetch_optional(&state.db)
    .await;
    let found = match found {
        Ok(f) => f,
        Err(e) => {
            tracing::error!(error = %e, "google sign-in lookup");
            return fail(jar, "google_failed");
        }
    };
    let (user_id, is_new) = match found {
        Some((_, true, _, _)) => return fail(jar, "locked"),
        Some((id, false, sub, verified)) => {
            if sub.as_deref() != Some(profile.sub.as_str()) {
                if sub.is_some() {
                    // The email's account is linked to a different Google account.
                    return fail(jar, "google_conflict");
                }
                if verified.is_none() {
                    // Nobody ever proved this mailbox: the password may have been set by
                    // someone else who pre-registered the address. Google just proved
                    // ownership, so that password and its sessions stop working.
                    let _ = sqlx::query("UPDATE users SET password_hash = '' WHERE id = $1")
                        .bind(&id)
                        .execute(&state.db)
                        .await;
                    let _ = sqlx::query("DELETE FROM sessions WHERE user_id = $1")
                        .bind(&id)
                        .execute(&state.db)
                        .await;
                    tracing::info!(user = %id, "google linked to an unverified account: old password cleared");
                }
                let _ = sqlx::query("UPDATE users SET google_sub = $2 WHERE id = $1")
                    .bind(&id)
                    .bind(&profile.sub)
                    .execute(&state.db)
                    .await;
            }
            let _ = sqlx::query("UPDATE users SET last_login_at = NOW(), email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = $1")
                .bind(&id)
                .execute(&state.db)
                .await;
            (id, false)
        }
        None => {
            let id = generate_id("usr_");
            let role = if state.cfg.admin_emails.contains(&email) {
                "ADMIN"
            } else {
                "USER"
            };
            // Empty hash = no password yet; "Quên mật khẩu" can set one later.
            let res = sqlx::query(
                r#"INSERT INTO users (id, email, name, password_hash, role, google_sub, email_verified_at, last_login_at)
                   VALUES ($1, $2, $3, '', $4, $5, NOW(), NOW())"#,
            )
            .bind(&id)
            .bind(&email)
            .bind(profile.name.as_deref())
            .bind(role)
            .bind(&profile.sub)
            .execute(&state.db)
            .await;
            if let Err(e) = res {
                tracing::error!(error = %e, "google sign-up insert");
                return fail(jar, "google_failed");
            }
            (id, true)
        }
    };

    let jar = jar.remove(Cookie::build(COOKIE).path(COOKIE_PATH));
    let jar = match create_session(&state, jar, &user_id).await {
        Ok(j) => j,
        Err(_) => return Redirect::to("/login?error=google_failed").into_response(),
    };
    let _ = attach_guest_docs_to_user(&state, &jar, &user_id).await;
    if is_new {
        crate::mail::send_background(
            &state,
            crate::mail::welcome(&state.cfg, &email, profile.name.as_deref(), None),
        );
    }
    (jar, Redirect::to(&next)).into_response()
}

#[cfg(test)]
mod tests {
    use super::safe_next;

    #[test]
    fn next_is_same_site_only() {
        assert_eq!(safe_next(Some("/documents")), "/documents");
        assert_eq!(safe_next(Some("//evil.com")), "/dashboard");
        assert_eq!(safe_next(Some("/\\evil.com")), "/dashboard");
        assert_eq!(safe_next(Some("https://evil.com")), "/dashboard");
        assert_eq!(safe_next(Some("/a\r\nSet-Cookie: x")), "/dashboard");
        assert_eq!(safe_next(None), "/dashboard");
    }
}
