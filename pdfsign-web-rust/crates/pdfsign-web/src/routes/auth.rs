use crate::auth::{
    clear_session, create_session, hash_password, user_from_jar, verify_password, AuthUser,
};
use crate::crypto::generate_id;
use crate::error::{AppError, AppResult};
use crate::guest::attach_guest_docs_to_user;
use crate::state::AppState;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use axum_extra::extract::cookie::CookieJar;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration as StdDuration, Instant};

#[derive(Deserialize)]
pub struct RegisterBody {
    pub email: String,
    pub password: String,
    pub name: Option<String>,
}

const VERIFY_DAYS: i64 = 7;
const LOGIN_WINDOW: StdDuration = StdDuration::from_secs(15 * 60);
/// Wrong passwords allowed per email+IP, and per IP, inside the window.
const LOGIN_MAX_PER_ACCOUNT: u32 = 8;
const LOGIN_MAX_PER_IP: u32 = 40;

fn throttle() -> &'static Mutex<HashMap<String, (u32, Instant)>> {
    static T: OnceLock<Mutex<HashMap<String, (u32, Instant)>>> = OnceLock::new();
    T.get_or_init(|| Mutex::new(HashMap::new()))
}

fn throttle_count(key: &str, window: StdDuration) -> u32 {
    let mut m = throttle().lock().unwrap_or_else(|e| e.into_inner());
    match m.get(key) {
        Some((n, t)) if t.elapsed() < window => *n,
        Some(_) => {
            m.remove(key);
            0
        }
        None => 0,
    }
}

fn throttle_hit(key: &str, window: StdDuration) {
    let mut m = throttle().lock().unwrap_or_else(|e| e.into_inner());
    if m.len() > 50_000 {
        m.retain(|_, (_, t)| t.elapsed() < window);
    }
    let e = m.entry(key.to_string()).or_insert((0, Instant::now()));
    if e.1.elapsed() >= window {
        *e = (0, Instant::now());
    }
    e.0 += 1;
}

fn throttle_clear(key: &str) {
    throttle()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(key);
}

/// Link in the welcome / verification email.
pub fn verify_link(state: &AppState, user_id: &str, email: &str) -> String {
    let exp = (chrono::Utc::now() + chrono::Duration::days(VERIFY_DAYS)).timestamp();
    format!(
        "{}/xac-minh-email?t={}",
        state.cfg.api_base(),
        crate::crypto::email_verify_token(&state.cfg.jwt_secret, user_id, email, exp)
    )
}

/// Without a mail service nobody can receive a link, so every address counts as verified.
pub async fn email_verified(state: &AppState, user_id: &str) -> AppResult<bool> {
    if !state.cfg.mail_enabled() {
        return Ok(true);
    }
    let at: Option<chrono::DateTime<chrono::Utc>> =
        sqlx::query_scalar("SELECT email_verified_at FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_optional(&state.db)
            .await?
            .flatten();
    Ok(at.is_some())
}

/// ADMIN_EMAILS grants the admin role only once the address is proven.
async fn promote_if_admin(state: &AppState, user_id: &str, email: &str) {
    if state.cfg.admin_emails.contains(&email.to_string()) {
        let _ = sqlx::query(
            "UPDATE users SET role = 'ADMIN' WHERE id = $1 AND role <> 'ADMIN' AND email_verified_at IS NOT NULL",
        )
        .bind(user_id)
        .execute(&state.db)
        .await;
    }
}

#[derive(Deserialize)]
pub struct LoginBody {
    pub email: String,
    pub password: String,
    /// 6-digit authenticator code or a recovery code, when two-step sign-in is on.
    pub code: Option<String>,
}

/// Checks the second step. Ok(false) = wrong code.
pub async fn check_second_step(state: &AppState, user_id: &str, code: &str) -> AppResult<bool> {
    type Row = (Option<String>, Option<String>, Option<i64>);
    let (secret, recovery, last): Row = sqlx::query_as(
        "SELECT totp_secret, totp_recovery, totp_last_step FROM users WHERE id = $1 AND totp_enabled_at IS NOT NULL",
    )
    .bind(user_id)
    .fetch_one(&state.db)
    .await?;
    let Some(secret) = secret else {
        return Ok(false);
    };
    if let Some(step) = crate::totp::verify(&secret, code, chrono::Utc::now().timestamp(), last) {
        sqlx::query("UPDATE users SET totp_last_step = $2 WHERE id = $1")
            .bind(user_id)
            .bind(step)
            .execute(&state.db)
            .await?;
        return Ok(true);
    }
    // A recovery code works once.
    let norm: String = code
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_lowercase();
    let mut hashes: Vec<String> = recovery
        .as_deref()
        .and_then(|r| serde_json::from_str(r).ok())
        .unwrap_or_default();
    let h = crate::crypto::sha256_hex(&format!("recovery|{user_id}|{norm}"));
    if norm.len() >= 8 {
        if let Some(i) = hashes.iter().position(|x| *x == h) {
            hashes.remove(i);
            sqlx::query("UPDATE users SET totp_recovery = $2 WHERE id = $1")
                .bind(user_id)
                .bind(serde_json::to_string(&hashes).unwrap_or_else(|_| "[]".into()))
                .execute(&state.db)
                .await?;
            return Ok(true);
        }
    }
    Ok(false)
}

pub async fn register(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(body): Json<RegisterBody>,
) -> AppResult<(CookieJar, Json<Value>)> {
    let email = body.email.trim().to_lowercase();
    if !email.contains('@') || body.password.len() < 8 {
        return Err(AppError::bad(
            "Email hoặc mật khẩu không hợp lệ (tối thiểu 8 ký tự)",
        ));
    }
    let exists: Option<(String,)> = sqlx::query_as("SELECT id FROM users WHERE email = $1")
        .bind(&email)
        .fetch_optional(&state.db)
        .await?;
    if exists.is_some() {
        return Err(AppError::new(StatusCode::CONFLICT, "Email đã được dùng"));
    }
    let id = generate_id("usr_");
    let hash = hash_password(&body.password)?;
    // With a mail service the address must be verified before ADMIN_EMAILS applies;
    // otherwise whoever registers an admin address first would become admin.
    let role = if state.cfg.admin_emails.contains(&email) && !state.cfg.mail_enabled() {
        "ADMIN"
    } else {
        "USER"
    };
    sqlx::query(
        r#"INSERT INTO users (id, email, name, password_hash, role, last_login_at)
           VALUES ($1, $2, $3, $4, $5, NOW())"#,
    )
    .bind(&id)
    .bind(&email)
    .bind(body.name.as_deref())
    .bind(&hash)
    .bind(role)
    .execute(&state.db)
    .await?;

    let jar = create_session(&state, jar, &id).await?;
    attach_guest_docs_to_user(&state, &jar, &id).await?;
    crate::mail::send_background(
        &state,
        crate::mail::welcome(
            &state.cfg,
            &email,
            body.name.as_deref(),
            Some(&verify_link(&state, &id, &email)),
        ),
    );
    Ok((
        jar,
        Json(
            json!({ "id": id, "email": email, "name": body.name, "emailVerified": !state.cfg.mail_enabled() }),
        ),
    ))
}

pub async fn login(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Json(body): Json<LoginBody>,
) -> AppResult<(CookieJar, Json<Value>)> {
    let email = body.email.trim().to_lowercase();
    let ip = crate::guest::client_ip(&headers);
    let (acct_key, ip_key) = (format!("login|{email}|{ip}"), format!("login-ip|{ip}"));
    if throttle_count(&acct_key, LOGIN_WINDOW) >= LOGIN_MAX_PER_ACCOUNT
        || throttle_count(&ip_key, LOGIN_WINDOW) >= LOGIN_MAX_PER_IP
    {
        return Err(AppError::coded(
            StatusCode::TOO_MANY_REQUESTS,
            "LOGIN_THROTTLED",
            "Sai mật khẩu quá nhiều lần. Thử lại sau 15 phút hoặc dùng \"Quên mật khẩu\".",
        ));
    }
    let fail = || {
        throttle_hit(&acct_key, LOGIN_WINDOW);
        throttle_hit(&ip_key, LOGIN_WINDOW);
        AppError::unauthorized("Email hoặc mật khẩu sai")
    };
    let row: Option<(String, String, Option<String>, String, bool)> = sqlx::query_as(
        r#"SELECT id, password_hash, name, plan, is_disabled FROM users WHERE email = $1"#,
    )
    .bind(&email)
    .fetch_optional(&state.db)
    .await?;

    let Some((id, hash, name, plan, disabled)) = row else {
        return Err(fail());
    };
    if !verify_password(&body.password, &hash) {
        return Err(fail());
    }
    let two_step: bool =
        sqlx::query_scalar("SELECT totp_enabled_at IS NOT NULL FROM users WHERE id = $1")
            .bind(&id)
            .fetch_one(&state.db)
            .await?;
    if two_step && !disabled {
        match body
            .code
            .as_deref()
            .map(str::trim)
            .filter(|c| !c.is_empty())
        {
            None => {
                return Err(AppError::coded(
                    StatusCode::UNAUTHORIZED,
                    "TOTP_REQUIRED",
                    "Nhập mã 6 số từ ứng dụng xác thực",
                ))
            }
            Some(code) => {
                if !check_second_step(&state, &id, code).await? {
                    throttle_hit(&acct_key, LOGIN_WINDOW);
                    throttle_hit(&ip_key, LOGIN_WINDOW);
                    return Err(AppError::coded(
                        StatusCode::UNAUTHORIZED,
                        "TOTP_INVALID",
                        "Mã xác thực không đúng",
                    ));
                }
            }
        }
    }
    throttle_clear(&acct_key);
    promote_if_admin(&state, &id, &email).await;
    // Only after the password checks out, so a lock does not reveal which emails exist.
    if disabled {
        return Err(AppError::new(
            StatusCode::FORBIDDEN,
            "Tài khoản đã bị khóa. Liên hệ info@pdfsign.vn hoặc Zalo 0984.056.777 để được hỗ trợ.",
        ));
    }
    let _ = sqlx::query("UPDATE users SET last_login_at = NOW() WHERE id = $1")
        .bind(&id)
        .execute(&state.db)
        .await;
    let jar = create_session(&state, jar, &id).await?;
    attach_guest_docs_to_user(&state, &jar, &id).await?;
    let verified = email_verified(&state, &id).await.unwrap_or(true);
    Ok((
        jar,
        Json(
            json!({ "id": id, "email": email, "name": name, "plan": plan, "emailVerified": verified }),
        ),
    ))
}

pub async fn logout(
    State(state): State<AppState>,
    jar: CookieJar,
) -> AppResult<(CookieJar, Json<Value>)> {
    let jar = clear_session(&state, jar).await?;
    Ok((jar, Json(json!({ "ok": true }))))
}

pub async fn me(State(state): State<AppState>, jar: CookieJar) -> AppResult<Json<Value>> {
    match user_from_jar(&state, &jar).await? {
        Some(u) => {
            let quota = crate::plans::quota_status(&state, &u.id).await.ok();
            let verified = email_verified(&state, &u.id).await.unwrap_or(true);
            Ok(Json(json!({
                "id": u.id,
                "email": u.email,
                "name": u.name,
                "role": u.role,
                "plan": u.plan,
                "emailVerified": verified,
                "quota": quota,
            })))
        }
        None => Err(AppError::unauthorized("Chưa đăng nhập hoặc phiên đã hết")),
    }
}

#[derive(Deserialize)]
pub struct VerifyBody {
    pub token: String,
}

/// POST /auth/verify-email — the page behind the emailed link posts the token here
/// (a POST, so mail scanners that prefetch links cannot verify an address).
pub async fn verify_email(
    State(state): State<AppState>,
    Json(body): Json<VerifyBody>,
) -> AppResult<Json<Value>> {
    let bad = || {
        AppError::bad("Link xác minh không đúng hoặc đã hết hạn. Đăng nhập rồi bấm \"Gửi lại email xác minh\".")
    };
    let mut it = body.token.trim().splitn(3, '.');
    let (Some(uid), Some(exp), Some(mac)) = (it.next(), it.next(), it.next()) else {
        return Err(bad());
    };
    let exp: i64 = exp.parse().map_err(|_| bad())?;
    if exp < chrono::Utc::now().timestamp() {
        return Err(bad());
    }
    let email: Option<String> = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
        .bind(uid)
        .fetch_optional(&state.db)
        .await?;
    let Some(email) = email else {
        return Err(bad());
    };
    if !crate::crypto::email_verify_ok(&state.cfg.jwt_secret, uid, &email, exp, mac) {
        return Err(bad());
    }
    sqlx::query(
        "UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = $1",
    )
    .bind(uid)
    .execute(&state.db)
    .await?;
    promote_if_admin(&state, uid, &email).await;
    Ok(Json(json!({ "ok": true, "email": email })))
}

/// POST /auth/verify-email/resend — signed-in user asks for a new link (one a minute).
pub async fn resend_verification(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    if email_verified(&state, &user.0.id).await? {
        return Ok(Json(json!({ "ok": true, "alreadyVerified": true })));
    }
    let key = format!("verify-mail|{}", user.0.id);
    let minute = StdDuration::from_secs(60);
    if throttle_count(&key, minute) > 0 {
        return Err(AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Vừa gửi rồi, đợi 1 phút rồi thử lại",
        ));
    }
    throttle_hit(&key, minute);
    crate::mail::send(
        &state.cfg,
        crate::mail::verify_email(
            &state.cfg,
            &user.0.email,
            user.0.name.as_deref(),
            &verify_link(&state, &user.0.id, &user.0.email),
        ),
    )
    .await
    .map_err(|_| AppError::internal("Không gửi được email, thử lại sau"))?;
    Ok(Json(json!({ "ok": true, "to": user.0.email })))
}

pub async fn _require(_user: AuthUser) {}
