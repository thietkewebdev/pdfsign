//! Self-service account flows: which sign-in methods are on, forgot / reset password.

use crate::auth::{create_session, hash_password, verify_password, AuthUser};
use crate::crypto::{generate_id, generate_session_token, sha256_hex};
use crate::error::{AppError, AppResult};
use crate::guest::client_ip;
use crate::state::AppState;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use axum_extra::extract::cookie::CookieJar;
use chrono::{Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

const RESET_MINUTES: i64 = 30;

/// GET /auth/config — what the sign-in page may offer.
pub async fn config(State(state): State<AppState>) -> Json<Value> {
    Json(json!({ "google": state.cfg.google_enabled(), "passwordReset": state.cfg.mail_enabled() }))
}

#[derive(Deserialize)]
pub struct ForgotBody {
    pub email: String,
}

/// POST /auth/forgot — always the same answer, so it never reveals which emails exist.
pub async fn forgot(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ForgotBody>,
) -> AppResult<Json<Value>> {
    if !state.cfg.mail_enabled() {
        return Err(AppError::new(
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            "Chưa bật gửi email. Liên hệ info@pdfsign.vn hoặc Zalo 0984.056.777 để được đặt lại mật khẩu.",
        ));
    }
    let email = body.email.trim().to_lowercase();
    let reply = Json(json!({ "ok": true }));
    if !email.contains('@') {
        return Ok(reply);
    }
    let user: Option<(String, Option<String>, bool)> =
        sqlx::query_as("SELECT id, name, is_disabled FROM users WHERE email = $1")
            .bind(&email)
            .fetch_optional(&state.db)
            .await?;
    let Some((user_id, name, disabled)) = user else {
        return Ok(reply);
    };
    if disabled {
        return Ok(reply);
    }
    // At most one link per minute per account (stops mailbox flooding).
    let (recent,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM password_resets WHERE user_id = $1 AND created_at > NOW() - INTERVAL '60 seconds'",
    )
    .bind(&user_id)
    .fetch_one(&state.db)
    .await?;
    if recent > 0 {
        return Ok(reply);
    }
    let token = generate_session_token();
    sqlx::query(
        "INSERT INTO password_resets (id, user_id, token_hash, expires_at, ip) VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(generate_id("pwr_"))
    .bind(&user_id)
    .bind(sha256_hex(&token))
    .bind(Utc::now() + Duration::minutes(RESET_MINUTES))
    .bind(Some(client_ip(&headers)).filter(|ip| ip != "unknown"))
    .execute(&state.db)
    .await?;
    let link = format!(
        "{}/reset-password?token={token}",
        state.cfg.public_url.trim_end_matches('/')
    );
    crate::mail::send_background(
        &state,
        crate::mail::password_reset(&state.cfg, &email, name.as_deref(), &link, RESET_MINUTES),
    );
    Ok(reply)
}

#[derive(Deserialize)]
pub struct ResetBody {
    pub token: String,
    pub password: String,
}

/// POST /auth/reset — set a new password from an emailed link, sign out other
/// devices, and sign in here.
pub async fn reset(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(body): Json<ResetBody>,
) -> AppResult<(CookieJar, Json<Value>)> {
    if body.password.len() < 8 {
        return Err(AppError::bad("Mật khẩu tối thiểu 8 ký tự"));
    }
    let hash = sha256_hex(body.token.trim());
    let mut tx = state.db.begin().await?;
    let row: Option<(String, String)> = sqlx::query_as(
        r#"UPDATE password_resets SET used_at = NOW()
           WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
           RETURNING id, user_id"#,
    )
    .bind(&hash)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((_, user_id)) = row else {
        return Err(AppError::bad(
            "Đường dẫn đặt lại mật khẩu không hợp lệ hoặc đã hết hạn. Yêu cầu đường dẫn mới.",
        ));
    };
    let user: (String, Option<String>, bool) =
        sqlx::query_as("SELECT email, name, is_disabled FROM users WHERE id = $1")
            .bind(&user_id)
            .fetch_one(&mut *tx)
            .await?;
    if user.2 {
        return Err(AppError::new(
            axum::http::StatusCode::FORBIDDEN,
            "Tài khoản đã bị khóa. Liên hệ info@pdfsign.vn.",
        ));
    }
    let pw = hash_password(&body.password)?;
    // Clicking the emailed link proves the mailbox, so the email counts as verified.
    sqlx::query("UPDATE users SET password_hash = $2, email_verified_at = COALESCE(email_verified_at, NOW()), last_login_at = NOW() WHERE id = $1")
        .bind(&user_id)
        .bind(&pw)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE password_resets SET used_at = COALESCE(used_at, NOW()) WHERE user_id = $1")
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE user_id = $1")
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let jar = create_session(&state, jar, &user_id).await?;
    Ok((
        jar,
        Json(json!({ "id": user_id, "email": user.0, "name": user.1 })),
    ))
}

/// GET /account/security — what the Settings page shows about sign-in.
pub async fn security(
    State(state): State<AppState>,
    user: AuthUser,
    jar: CookieJar,
) -> AppResult<Json<Value>> {
    let (hash, google): (String, Option<String>) =
        sqlx::query_as("SELECT password_hash, google_sub FROM users WHERE id = $1")
            .bind(&user.0.id)
            .fetch_one(&state.db)
            .await?;
    let current = jar
        .get(&state.cfg.cookie_name)
        .map(|c| c.value().to_string())
        .unwrap_or_default();
    let others: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sessions WHERE user_id = $1 AND expires_at > NOW() AND session_token <> $2",
    )
    .bind(&user.0.id)
    .bind(&current)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(json!({
        "hasPassword": !hash.is_empty(),
        "google": google.is_some(),
        "emailVerified": crate::routes::auth::email_verified(&state, &user.0.id).await?,
        "otherSessions": others,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordBody {
    pub current: Option<String>,
    pub new_password: String,
}

/// POST /account/password — change (or, for Google-only accounts, set) the password.
/// Other devices are signed out.
pub async fn change_password(
    State(state): State<AppState>,
    user: AuthUser,
    jar: CookieJar,
    Json(body): Json<PasswordBody>,
) -> AppResult<Json<Value>> {
    if body.new_password.len() < 8 {
        return Err(AppError::bad("Mật khẩu mới cần ít nhất 8 ký tự"));
    }
    let hash: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1")
        .bind(&user.0.id)
        .fetch_one(&state.db)
        .await?;
    if !hash.is_empty() {
        let cur = body.current.as_deref().unwrap_or("");
        if !verify_password(cur, &hash) {
            return Err(AppError::bad("Mật khẩu hiện tại không đúng"));
        }
        if cur == body.new_password {
            return Err(AppError::bad("Mật khẩu mới phải khác mật khẩu hiện tại"));
        }
    }
    sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1")
        .bind(&user.0.id)
        .bind(hash_password(&body.new_password)?)
        .execute(&state.db)
        .await?;
    let current = jar
        .get(&state.cfg.cookie_name)
        .map(|c| c.value().to_string())
        .unwrap_or_default();
    let n = sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND session_token <> $2")
        .bind(&user.0.id)
        .bind(&current)
        .execute(&state.db)
        .await?
        .rows_affected();
    crate::mail::send_background(
        &state,
        crate::mail::password_changed(&state.cfg, &user.0.email, user.0.name.as_deref()),
    );
    Ok(Json(json!({ "ok": true, "signedOut": n })))
}

/// POST /account/sessions/revoke-others — sign out every other device.
pub async fn revoke_other_sessions(
    State(state): State<AppState>,
    user: AuthUser,
    jar: CookieJar,
) -> AppResult<Json<Value>> {
    let current = jar
        .get(&state.cfg.cookie_name)
        .map(|c| c.value().to_string())
        .unwrap_or_default();
    let n = sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND session_token <> $2")
        .bind(&user.0.id)
        .bind(&current)
        .execute(&state.db)
        .await?
        .rows_affected();
    Ok(Json(json!({ "ok": true, "signedOut": n })))
}
