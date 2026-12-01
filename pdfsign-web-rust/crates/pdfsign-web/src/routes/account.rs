//! Self-service account flows: which sign-in methods are on, forgot / reset password.

use crate::auth::{create_session, hash_password, verify_password, AuthUser};
use crate::crypto::{generate_id, generate_session_token, sha256_hex};
use crate::error::{AppError, AppResult};
use crate::guest::client_ip;
use crate::state::AppState;
use axum::extract::{Path, State};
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
    // With two-step sign-in on, a mailbox alone must not open the account: sign in with the code.
    let two_step: bool =
        sqlx::query_scalar("SELECT totp_enabled_at IS NOT NULL FROM users WHERE id = $1")
            .bind(&user_id)
            .fetch_one(&state.db)
            .await?;
    if two_step {
        return Ok((jar, Json(json!({ "twoStep": true, "email": user.0 }))));
    }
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
    let two_step: (bool, Option<String>) = sqlx::query_as(
        "SELECT totp_enabled_at IS NOT NULL, totp_recovery FROM users WHERE id = $1",
    )
    .bind(&user.0.id)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(json!({
        "hasPassword": !hash.is_empty(),
        "google": google.is_some(),
        "emailVerified": crate::routes::auth::email_verified(&state, &user.0.id).await?,
        "otherSessions": others,
        "twoStep": two_step.0,
        "recoveryCodesLeft": two_step.1.as_deref().and_then(|r| serde_json::from_str::<Vec<String>>(r).ok()).map(|v| v.len()).unwrap_or(0),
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

// ---------------------------------------------------------------------------
// Two-step sign-in
// ---------------------------------------------------------------------------

/// POST /account/2fa/setup — a new secret to scan; nothing changes until it is confirmed.
pub async fn totp_setup(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    let on: bool =
        sqlx::query_scalar("SELECT totp_enabled_at IS NOT NULL FROM users WHERE id = $1")
            .bind(&user.0.id)
            .fetch_one(&state.db)
            .await?;
    if on {
        return Err(AppError::bad(
            "Xác thực 2 bước đang bật. Tắt trước nếu muốn đổi ứng dụng.",
        ));
    }
    let secret = crate::totp::new_secret();
    sqlx::query("UPDATE users SET totp_secret = $2, totp_last_step = NULL WHERE id = $1")
        .bind(&user.0.id)
        .bind(&secret)
        .execute(&state.db)
        .await?;
    let url = crate::totp::otpauth_url("PDFSign", &user.0.email, &secret);
    Ok(Json(
        json!({ "secret": secret, "otpauthUrl": url, "qrSvg": crate::totp::qr_svg(&url) }),
    ))
}

#[derive(Deserialize)]
pub struct CodeBody {
    pub code: String,
}

/// POST /account/2fa/enable — confirm with a code from the app; returns the recovery codes once.
pub async fn totp_enable(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CodeBody>,
) -> AppResult<Json<Value>> {
    let (secret, on): (Option<String>, bool) =
        sqlx::query_as("SELECT totp_secret, totp_enabled_at IS NOT NULL FROM users WHERE id = $1")
            .bind(&user.0.id)
            .fetch_one(&state.db)
            .await?;
    if on {
        return Err(AppError::bad("Xác thực 2 bước đã bật"));
    }
    let secret =
        secret.ok_or_else(|| AppError::bad("Bấm \"Bật xác thực 2 bước\" để lấy mã QR trước"))?;
    let Some(step) = crate::totp::verify(&secret, &body.code, Utc::now().timestamp(), None) else {
        return Err(AppError::bad(
            "Mã không đúng. Kiểm tra giờ trên điện thoại rồi nhập mã mới.",
        ));
    };
    let codes: Vec<String> = (0..10)
        .map(|_| {
            let h = generate_id("");
            format!("{}-{}", &h[..5], &h[5..10])
        })
        .collect();
    let hashes: Vec<String> = codes
        .iter()
        .map(|c| sha256_hex(&format!("recovery|{}|{}", user.0.id, c.replace('-', ""))))
        .collect();
    sqlx::query("UPDATE users SET totp_enabled_at = NOW(), totp_last_step = $2, totp_recovery = $3 WHERE id = $1")
        .bind(&user.0.id)
        .bind(step)
        .bind(serde_json::to_string(&hashes).unwrap_or_else(|_| "[]".into()))
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": true, "recoveryCodes": codes })))
}

/// POST /account/2fa/disable — needs a current code (or a recovery code).
pub async fn totp_disable(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CodeBody>,
) -> AppResult<Json<Value>> {
    let on: bool =
        sqlx::query_scalar("SELECT totp_enabled_at IS NOT NULL FROM users WHERE id = $1")
            .bind(&user.0.id)
            .fetch_one(&state.db)
            .await?;
    if !on {
        return Ok(Json(json!({ "ok": true })));
    }
    if !crate::routes::auth::check_second_step(&state, &user.0.id, &body.code).await? {
        return Err(AppError::bad("Mã xác thực không đúng"));
    }
    sqlx::query("UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_recovery = NULL, totp_last_step = NULL WHERE id = $1")
        .bind(&user.0.id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------
// API keys and webhook (Pro)
// ---------------------------------------------------------------------------

async fn require_pro(state: &AppState, user: &AuthUser) -> AppResult<()> {
    if crate::plans::limits(state, &user.0.id).await?.plan == crate::plans::PLAN_FREE {
        return Err(AppError::coded(
            axum::http::StatusCode::PAYMENT_REQUIRED,
            "PRO_ONLY",
            "API và webhook dành cho gói Pro",
        ));
    }
    Ok(())
}

/// GET /account/api — keys (never the key itself), webhook and its recent deliveries.
pub async fn api_info(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    type KeyRow = (
        String,
        String,
        String,
        Option<chrono::DateTime<Utc>>,
        chrono::DateTime<Utc>,
    );
    let keys: Vec<KeyRow> = sqlx::query_as(
        "SELECT id, name, prefix, last_used_at, created_at FROM api_keys WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC",
    )
    .bind(&user.0.id)
    .fetch_all(&state.db)
    .await?;
    let (url, secret): (Option<String>, Option<String>) =
        sqlx::query_as("SELECT webhook_url, webhook_secret FROM users WHERE id = $1")
            .bind(&user.0.id)
            .fetch_one(&state.db)
            .await?;
    type DelRow = (
        String,
        Option<i32>,
        Option<String>,
        i32,
        chrono::DateTime<Utc>,
    );
    let deliveries: Vec<DelRow> = sqlx::query_as(
        "SELECT event, status, error, attempts, created_at FROM webhook_deliveries WHERE user_id = $1 ORDER BY id DESC LIMIT 10",
    )
    .bind(&user.0.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({
        "pro": crate::plans::limits(&state, &user.0.id).await?.plan != crate::plans::PLAN_FREE,
        "baseUrl": format!("{}/api/v1", state.cfg.api_base()),
        "keys": keys.iter().map(|k| json!({ "id": k.0, "name": k.1, "prefix": k.2, "lastUsedAt": k.3.map(|t| t.to_rfc3339()), "createdAt": k.4.to_rfc3339() })).collect::<Vec<_>>(),
        "webhook": { "url": url, "secret": secret },
        "deliveries": deliveries.iter().map(|d| json!({ "event": d.0, "status": d.1, "error": d.2, "attempts": d.3, "at": d.4.to_rfc3339() })).collect::<Vec<_>>(),
    })))
}

#[derive(Deserialize)]
pub struct KeyBody {
    pub name: Option<String>,
}

/// POST /account/api-keys — the full key is shown this one time.
pub async fn api_key_create(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<KeyBody>,
) -> AppResult<Json<Value>> {
    require_pro(&state, &user).await?;
    let n: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM api_keys WHERE user_id = $1 AND revoked_at IS NULL",
    )
    .bind(&user.0.id)
    .fetch_one(&state.db)
    .await?;
    if n >= 5 {
        return Err(AppError::bad(
            "Tối đa 5 API key. Thu hồi key không dùng trước khi tạo thêm.",
        ));
    }
    let key = format!(
        "{}{}{}",
        crate::auth::API_KEY_PREFIX,
        generate_session_token(),
        generate_id("")
    );
    let key: String = key
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(52)
        .collect();
    let name: String = body
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("API key")
        .chars()
        .take(60)
        .collect();
    let id = generate_id("key_");
    sqlx::query(
        "INSERT INTO api_keys (id, user_id, name, prefix, key_hash) VALUES ($1,$2,$3,$4,$5)",
    )
    .bind(&id)
    .bind(&user.0.id)
    .bind(&name)
    .bind(&key[..12])
    .bind(sha256_hex(&key))
    .execute(&state.db)
    .await?;
    Ok(Json(json!({ "id": id, "name": name, "key": key })))
}

/// DELETE /account/api-keys/{id}
pub async fn api_key_revoke(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    sqlx::query("UPDATE api_keys SET revoked_at = NOW() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL")
        .bind(&id)
        .bind(&user.0.id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct WebhookBody {
    pub url: String,
}

/// POST /account/webhook — set (or with an empty url, remove) the webhook.
pub async fn webhook_save(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<WebhookBody>,
) -> AppResult<Json<Value>> {
    let url = body.url.trim();
    if url.is_empty() {
        sqlx::query("UPDATE users SET webhook_url = NULL WHERE id = $1")
            .bind(&user.0.id)
            .execute(&state.db)
            .await?;
        return Ok(Json(json!({ "url": null })));
    }
    require_pro(&state, &user).await?;
    let parsed = crate::notify::webhook_url_ok(url).map_err(AppError::bad)?;
    let secret: Option<String> =
        sqlx::query_scalar("SELECT webhook_secret FROM users WHERE id = $1")
            .bind(&user.0.id)
            .fetch_one(&state.db)
            .await?;
    let secret = secret.unwrap_or_else(|| format!("whsec_{}{}", generate_id(""), generate_id("")));
    sqlx::query("UPDATE users SET webhook_url = $2, webhook_secret = $3 WHERE id = $1")
        .bind(&user.0.id)
        .bind(parsed.as_str())
        .bind(&secret)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "url": parsed.as_str(), "secret": secret })))
}

/// POST /account/webhook/test — send a test event and say what came back.
pub async fn webhook_test(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    let (url, secret): (Option<String>, Option<String>) =
        sqlx::query_as("SELECT webhook_url, webhook_secret FROM users WHERE id = $1")
            .bind(&user.0.id)
            .fetch_one(&state.db)
            .await?;
    let (Some(url), Some(secret)) = (url, secret) else {
        return Err(AppError::bad("Chưa đặt địa chỉ webhook"));
    };
    let (status, error) = crate::notify::webhook_test(&state, &user.0.id, &url, &secret).await;
    Ok(Json(
        json!({ "ok": error.is_none(), "status": status, "error": error }),
    ))
}

// ---------------------------------------------------------------------------
// Notifications (the bell)
// ---------------------------------------------------------------------------

/// GET /notifications — newest 30 and how many are unread.
pub async fn notifications(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    type Row = (
        i64,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<chrono::DateTime<Utc>>,
        chrono::DateTime<Utc>,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id, kind, title, body, link, read_at, created_at FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 30",
    )
    .bind(&user.0.id)
    .fetch_all(&state.db)
    .await?;
    let unread: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND read_at IS NULL",
    )
    .bind(&user.0.id)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(json!({
        "unread": unread,
        "items": rows.iter().map(|r| json!({ "id": r.0, "kind": r.1, "title": r.2, "body": r.3, "link": r.4, "read": r.5.is_some(), "at": r.6.to_rfc3339() })).collect::<Vec<_>>(),
    })))
}

/// POST /notifications/read — mark everything read.
pub async fn notifications_read(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    sqlx::query("UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL")
        .bind(&user.0.id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
}
