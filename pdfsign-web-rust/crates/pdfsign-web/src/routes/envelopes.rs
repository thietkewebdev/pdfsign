//! Signing requests ("yêu cầu ký").
//!
//! A sender picks one of their PDFs, lists the signers in order and places each
//! signer's boxes. Signers are invited one at a time by email with a private
//! link (`/ky/{signer_id}.{mac}`). A signer either signs with a USB token
//! through the PDFSign desktop app (a normal signing job on the latest version)
//! or electronically: email OTP, drawn signature, sealed by the platform key
//! (see `esign`). Both add an incremental signature, so earlier signatures stay
//! valid. Every step is written to `envelope_events` for the audit trail.

use crate::auth::AuthUser;
use crate::crypto::{
    deep_link, envelope_link_mac, envelope_link_ok, generate_id, generate_jti, issue_launch_jwt,
};
use crate::error::{AppError, AppResult};
use crate::placement::Placement;
use crate::plans::{assert_can_sign, record_signed_usage, PLAN_FREE};
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::{DateTime, Duration, Utc};
use rand::Rng;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::FromRow;

const MAX_SIGNERS: usize = 10;
const MAX_BOXES: usize = 10;
const FREE_ENVELOPES_PER_MONTH: i64 = 1;
const OTP_MINUTES: i64 = 10;
const OTP_MAX_ATTEMPTS: i32 = 5;
const OTP_MAX_SENDS: i32 = 8;
/// After the OTP is verified the signer has this long to submit the signature.
const OTP_VALID_FOR_SIGNING_MIN: i64 = 30;
const REMIND_AFTER_HOURS: i64 = 48;
const MAX_REMINDERS: i32 = 3;

#[derive(FromRow, Clone)]
struct EnvRow {
    id: String,
    user_id: String,
    document_id: String,
    title: String,
    message: Option<String>,
    status: String,
    current_order: i32,
    original_sha256: Option<String>,
    final_sha256: Option<String>,
    expires_at: DateTime<Utc>,
    completed_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

#[derive(FromRow, Clone)]
struct SignerRow {
    id: String,
    envelope_id: String,
    order_index: i32,
    name: String,
    email: String,
    method: String,
    boxes_json: String,
    status: String,
    link_nonce: String,
    invited_at: Option<DateTime<Utc>>,
    viewed_at: Option<DateTime<Utc>>,
    signed_at: Option<DateTime<Utc>>,
    declined_at: Option<DateTime<Utc>>,
    decline_reason: Option<String>,
    reminder_count: i32,
    otp_hash: Option<String>,
    otp_expires_at: Option<DateTime<Utc>>,
    otp_attempts: i32,
    otp_sent_count: i32,
    otp_last_sent_at: Option<DateTime<Utc>>,
    otp_verified_at: Option<DateTime<Utc>>,
    sign_ip: Option<String>,
    sign_user_agent: Option<String>,
    cert_json: Option<String>,
}

const ENV_COLS: &str = "id, user_id, document_id, title, message, status, current_order, original_sha256, final_sha256, expires_at, completed_at, created_at";
const SIGNER_COLS: &str = "id, envelope_id, order_index, name, email, method, boxes_json, status, link_nonce, invited_at, viewed_at, signed_at, declined_at, decline_reason, reminder_count, otp_hash, otp_expires_at, otp_attempts, otp_sent_count, otp_last_sent_at, otp_verified_at, sign_ip, sign_user_agent, cert_json";

fn ts(t: Option<DateTime<Utc>>) -> Value {
    t.map(|t| json!(t.to_rfc3339())).unwrap_or(Value::Null)
}

fn sha_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn meta(headers: &HeaderMap) -> (Option<String>, Option<String>) {
    let ip = crate::guest::client_ip(headers);
    let ip = Some(ip).filter(|i| !i.is_empty() && i != "unknown");
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.chars().take(300).collect::<String>());
    (ip, ua)
}

async fn event(
    state: &AppState,
    env_id: &str,
    signer_id: Option<&str>,
    event: &str,
    detail: Value,
    headers: Option<&HeaderMap>,
) {
    let (ip, ua) = headers.map(meta).unwrap_or((None, None));
    let r = sqlx::query(
        "INSERT INTO envelope_events (envelope_id, signer_id, event, detail, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6)",
    )
    .bind(env_id)
    .bind(signer_id)
    .bind(event)
    .bind(if detail.is_null() { None } else { Some(detail.to_string()) })
    .bind(ip)
    .bind(ua)
    .execute(&state.db)
    .await;
    if let Err(e) = r {
        tracing::error!(error = %e, event, "envelope event write failed");
    }
}

fn link_for(state: &AppState, s: &SignerRow) -> String {
    format!(
        "{}/ky/{}.{}",
        state.cfg.api_base(),
        s.id,
        envelope_link_mac(&state.cfg.jwt_secret, &s.id, &s.link_nonce)
    )
}

fn sender_page(state: &AppState, env_id: &str) -> String {
    format!("{}/yeu-cau-ky/{}", state.cfg.api_base(), env_id)
}

async fn load_env(state: &AppState, id: &str) -> AppResult<EnvRow> {
    sqlx::query_as::<_, EnvRow>(&format!("SELECT {ENV_COLS} FROM envelopes WHERE id = $1"))
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Không tìm thấy yêu cầu ký"))
}

async fn load_signers(state: &AppState, env_id: &str) -> AppResult<Vec<SignerRow>> {
    Ok(sqlx::query_as::<_, SignerRow>(&format!(
        "SELECT {SIGNER_COLS} FROM envelope_signers WHERE envelope_id = $1 ORDER BY order_index"
    ))
    .bind(env_id)
    .fetch_all(&state.db)
    .await?)
}

async fn sender_of(state: &AppState, user_id: &str) -> (String, String) {
    let r: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT email, name FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_optional(&state.db)
            .await
            .ok()
            .flatten();
    match r {
        Some((email, name)) => (
            name.filter(|n| !n.trim().is_empty())
                .unwrap_or_else(|| email.clone()),
            email,
        ),
        None => ("PDFSign".into(), String::new()),
    }
}

/// (version id, version number, storage key) of the newest version.
async fn latest_version(state: &AppState, doc_id: &str) -> AppResult<(String, i32, String)> {
    sqlx::query_as(
        "SELECT id, version, storage_key FROM document_versions WHERE document_id = $1 ORDER BY version DESC LIMIT 1",
    )
    .bind(doc_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Tài liệu không còn trên máy chủ"))
}

fn vn_deadline(t: DateTime<Utc>) -> String {
    crate::mail::vn_date(t)
}

async fn invite(state: &AppState, env: &EnvRow, s: &SignerRow, reminder: bool) {
    let (sender, _) = sender_of(state, &env.user_id).await;
    let key = format!(
        "{}-{}",
        s.id,
        if reminder { s.reminder_count + 1 } else { 0 }
    );
    crate::mail::send_background(
        state,
        crate::mail::envelope_invite(
            &state.cfg,
            &s.email,
            &s.name,
            &sender,
            &env.title,
            env.message.as_deref(),
            &s.method,
            &link_for(state, s),
            &vn_deadline(env.expires_at),
            reminder,
            &key,
        ),
    );
    if reminder {
        let _ = sqlx::query(
            "UPDATE envelope_signers SET reminder_count = reminder_count + 1, last_reminded_at = NOW() WHERE id = $1",
        )
        .bind(&s.id)
        .execute(&state.db)
        .await;
        event(
            state,
            &env.id,
            Some(&s.id),
            "reminded",
            json!({ "email": s.email }),
            None,
        )
        .await;
    } else {
        event(
            state,
            &env.id,
            Some(&s.id),
            "invited",
            json!({ "email": s.email }),
            None,
        )
        .await;
    }
}

/// Move the request forward: invite the next signer, or finish when all signed.
async fn advance(state: &AppState, env_id: &str) -> AppResult<()> {
    let mut tx = state.db.begin().await?;
    let env: EnvRow = sqlx::query_as(&format!(
        "SELECT {ENV_COLS} FROM envelopes WHERE id = $1 FOR UPDATE"
    ))
    .bind(env_id)
    .fetch_one(&mut *tx)
    .await?;
    if env.status != "in_progress" {
        return Ok(());
    }
    let pending: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM envelope_signers WHERE envelope_id = $1 AND status = 'pending'",
    )
    .bind(env_id)
    .fetch_one(&mut *tx)
    .await?;
    if pending > 0 {
        return Ok(());
    }
    let next: Option<SignerRow> = sqlx::query_as(&format!(
        "SELECT {SIGNER_COLS} FROM envelope_signers WHERE envelope_id = $1 AND status = 'waiting' ORDER BY order_index LIMIT 1"
    ))
    .bind(env_id)
    .fetch_optional(&mut *tx)
    .await?;
    match next {
        Some(s) => {
            sqlx::query(
                "UPDATE envelope_signers SET status = 'pending', invited_at = NOW() WHERE id = $1",
            )
            .bind(&s.id)
            .execute(&mut *tx)
            .await?;
            sqlx::query(
                "UPDATE envelopes SET current_order = $2, updated_at = NOW() WHERE id = $1",
            )
            .bind(env_id)
            .bind(s.order_index)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            invite(state, &env, &s, false).await;
        }
        None => {
            let (_, _, key) = latest_version(state, &env.document_id).await?;
            let final_sha = state.storage.read(&key).await.map(|b| sha_hex(&b)).ok();
            sqlx::query(
                "UPDATE envelopes SET status = 'completed', completed_at = NOW(), final_sha256 = $2, updated_at = NOW() WHERE id = $1",
            )
            .bind(env_id)
            .bind(&final_sha)
            .execute(&mut *tx)
            .await?;
            // Free plan: keep the finished file a week for everyone to download.
            let plan: String = sqlx::query_scalar("SELECT plan FROM users WHERE id = $1")
                .bind(&env.user_id)
                .fetch_one(&mut *tx)
                .await?;
            if plan == PLAN_FREE {
                sqlx::query("UPDATE documents SET expires_at = NOW() + INTERVAL '7 days' WHERE id = $1 AND purged_at IS NULL")
                    .bind(&env.document_id)
                    .execute(&mut *tx)
                    .await?;
            }
            tx.commit().await?;
            event(
                state,
                env_id,
                None,
                "completed",
                json!({ "sha256": final_sha }),
                None,
            )
            .await;
            let (sender_name, sender_email) = sender_of(state, &env.user_id).await;
            let signers = load_signers(state, env_id).await?;
            if !sender_email.is_empty()
                && !signers
                    .iter()
                    .any(|s| s.email.eq_ignore_ascii_case(&sender_email))
            {
                crate::mail::send_background(
                    state,
                    crate::mail::envelope_completed(
                        &state.cfg,
                        &sender_email,
                        &sender_name,
                        &env.title,
                        &sender_page(state, env_id),
                        &format!("{env_id}-sender"),
                    ),
                );
            }
            for s in &signers {
                crate::mail::send_background(
                    state,
                    crate::mail::envelope_completed(
                        &state.cfg,
                        &s.email,
                        &s.name,
                        &env.title,
                        &link_for(state, s),
                        &s.id,
                    ),
                );
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Sender
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignerInput {
    pub name: String,
    pub email: String,
    /// digital | electronic
    pub method: String,
    #[serde(default)]
    pub boxes: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBody {
    pub document_id: String,
    pub title: Option<String>,
    pub message: Option<String>,
    pub signers: Vec<SignerInput>,
    pub expires_days: Option<i64>,
}

fn valid_email(e: &str) -> bool {
    let e = e.trim();
    let Some((local, domain)) = e.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && e.len() <= 200
        && !e.contains(char::is_whitespace)
}

pub async fn create(
    State(state): State<AppState>,
    user: AuthUser,
    headers: HeaderMap,
    Json(body): Json<CreateBody>,
) -> AppResult<Json<Value>> {
    let uid = user.0.id.clone();
    if body.signers.is_empty() {
        return Err(AppError::bad("Thêm ít nhất một người ký"));
    }
    if body.signers.len() > MAX_SIGNERS {
        return Err(AppError::bad("Tối đa 10 người ký"));
    }
    let mut signers = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (i, s) in body.signers.iter().enumerate() {
        let n = i + 1;
        let name: String = s.name.trim().chars().take(120).collect();
        let email = s.email.trim().to_lowercase();
        if name.is_empty() {
            return Err(AppError::bad(format!("Người ký {n}: nhập họ tên")));
        }
        if !valid_email(&email) {
            return Err(AppError::bad(format!("Người ký {n}: email không hợp lệ")));
        }
        if !seen.insert(email.clone()) {
            return Err(AppError::bad(format!("Email {email} bị trùng")));
        }
        if s.method != "digital" && s.method != "electronic" {
            return Err(AppError::bad(format!("Người ký {n}: chọn cách ký")));
        }
        if s.boxes.is_empty() {
            return Err(AppError::bad(format!(
                "Người ký {n}: đặt ít nhất một ô chữ ký"
            )));
        }
        if s.boxes.len() > MAX_BOXES {
            return Err(AppError::bad(format!("Người ký {n}: tối đa {MAX_BOXES} ô")));
        }
        let boxes: Vec<Placement> = s
            .boxes
            .iter()
            .map(Placement::normalize)
            .collect::<AppResult<_>>()?;
        signers.push((name, email, s.method.clone(), boxes));
    }

    let doc: (String, String, Option<String>) = sqlx::query_as(
        "SELECT id, public_id, title FROM documents WHERE (id = $1 OR public_id = $1) AND user_id = $2 AND status = 'ACTIVE' AND purged_at IS NULL",
    )
    .bind(&body.document_id)
    .bind(&uid)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Không tìm thấy tài liệu"))?;
    let busy: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM envelopes WHERE document_id = $1 AND status = 'in_progress'",
    )
    .bind(&doc.0)
    .fetch_one(&state.db)
    .await?;
    if busy > 0 {
        return Err(AppError::bad("Tài liệu này đang trong một yêu cầu ký khác"));
    }

    // Plan rules: Pro uses its monthly files; Free may try one request a month.
    let limits = crate::plans::limits(&state, &uid).await?;
    if limits.plan == PLAN_FREE {
        let used: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM envelopes WHERE user_id = $1 AND created_at >= date_trunc('month', NOW())",
        )
        .bind(&uid)
        .fetch_one(&state.db)
        .await?;
        if used >= FREE_ENVELOPES_PER_MONTH {
            return Err(AppError::coded(
                StatusCode::PAYMENT_REQUIRED,
                "ENVELOPE_LIMIT",
                "Gói Miễn phí gửi được 1 yêu cầu ký mỗi tháng. Nâng cấp Pro để gửi thêm.",
            ));
        }
    }
    assert_can_sign(&state, &uid).await?;

    let (_, _, key) = latest_version(&state, &doc.0).await?;
    let original_sha = state.storage.read(&key).await.map(|b| sha_hex(&b)).ok();
    let days = body.expires_days.unwrap_or(14).clamp(1, 60);
    let expires_at = Utc::now() + Duration::days(days);
    let title: String = body
        .title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .or(doc.2.clone())
        .unwrap_or_else(|| "Tài liệu".into())
        .chars()
        .take(200)
        .collect();
    let message = body
        .message
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .map(|m| m.chars().take(1000).collect::<String>());

    let env_id = generate_id("env_");
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "INSERT INTO envelopes (id, user_id, document_id, title, message, expires_at, original_sha256) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    )
    .bind(&env_id)
    .bind(&uid)
    .bind(&doc.0)
    .bind(&title)
    .bind(&message)
    .bind(expires_at)
    .bind(&original_sha)
    .execute(&mut *tx)
    .await?;
    for (i, (name, email, method, boxes)) in signers.iter().enumerate() {
        let boxes_json = Value::Array(boxes.iter().map(Placement::to_json).collect()).to_string();
        sqlx::query(
            "INSERT INTO envelope_signers (id, envelope_id, order_index, name, email, method, boxes_json, link_nonce) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        )
        .bind(generate_id("sgn_"))
        .bind(&env_id)
        .bind(i as i32 + 1)
        .bind(name)
        .bind(email)
        .bind(method)
        .bind(boxes_json)
        .bind(generate_id(""))
        .execute(&mut *tx)
        .await?;
    }
    // The file must outlive the request (Free files normally go after 2 days).
    if limits.plan == PLAN_FREE {
        sqlx::query("UPDATE documents SET expires_at = $2 WHERE id = $1")
            .bind(&doc.0)
            .bind(expires_at + Duration::days(7))
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    record_signed_usage(&state, &uid).await?;
    event(
        &state,
        &env_id,
        None,
        "created",
        json!({ "by": user.0.email, "signers": signers.len(), "sha256": original_sha }),
        Some(&headers),
    )
    .await;
    advance(&state, &env_id).await?;
    detail_json(&state, &load_env(&state, &env_id).await?)
        .await
        .map(Json)
}

async fn owned(state: &AppState, user: &AuthUser, id: &str) -> AppResult<EnvRow> {
    let env = load_env(state, id).await?;
    if env.user_id != user.0.id {
        return Err(AppError::not_found("Không tìm thấy yêu cầu ký"));
    }
    Ok(env)
}

fn signer_public(s: &SignerRow) -> Value {
    let cert: Option<Value> = s
        .cert_json
        .as_deref()
        .and_then(|c| serde_json::from_str(c).ok());
    json!({
        "id": s.id,
        "order": s.order_index,
        "name": s.name,
        "email": s.email,
        "method": s.method,
        "status": s.status,
        "invitedAt": ts(s.invited_at),
        "viewedAt": ts(s.viewed_at),
        "signedAt": ts(s.signed_at),
        "declinedAt": ts(s.declined_at),
        "declineReason": s.decline_reason,
        "boxes": serde_json::from_str::<Value>(&s.boxes_json).unwrap_or(Value::Array(vec![])),
        "cert": cert,
    })
}

async fn detail_json(state: &AppState, env: &EnvRow) -> AppResult<Value> {
    let signers = load_signers(state, &env.id).await?;
    let doc: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT public_id, title FROM documents WHERE id = $1")
            .bind(&env.document_id)
            .fetch_optional(&state.db)
            .await?;
    Ok(json!({
        "id": env.id,
        "title": env.title,
        "message": env.message,
        "status": env.status,
        "currentOrder": env.current_order,
        "createdAt": env.created_at.to_rfc3339(),
        "expiresAt": env.expires_at.to_rfc3339(),
        "completedAt": ts(env.completed_at),
        "document": doc.map(|d| json!({ "publicId": d.0, "title": d.1 })),
        "signers": signers.iter().map(signer_public).collect::<Vec<_>>(),
        "signedCount": signers.iter().filter(|s| s.status == "signed").count(),
    }))
}

#[derive(Deserialize, Default)]
pub struct ListQuery {
    pub status: Option<String>,
}

pub async fn list(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ListQuery>,
) -> AppResult<Json<Value>> {
    let rows: Vec<EnvRow> = sqlx::query_as(&format!(
        "SELECT {ENV_COLS} FROM envelopes WHERE user_id = $1 AND ($2::TEXT IS NULL OR status = $2) ORDER BY created_at DESC LIMIT 200"
    ))
    .bind(&user.0.id)
    .bind(q.status.as_deref().filter(|s| !s.is_empty()))
    .fetch_all(&state.db)
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for env in &rows {
        out.push(detail_json(&state, env).await?);
    }
    let limits = crate::plans::limits(&state, &user.0.id).await?;
    let used_this_month: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM envelopes WHERE user_id = $1 AND created_at >= date_trunc('month', NOW())",
    )
    .bind(&user.0.id)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(json!({
        "envelopes": out,
        "plan": limits.plan,
        "freeMonthlyLimit": FREE_ENVELOPES_PER_MONTH,
        "usedThisMonth": used_this_month,
    })))
}

pub async fn detail(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let env = owned(&state, &user, &id).await?;
    detail_json(&state, &env).await.map(Json)
}

pub async fn cancel(
    State(state): State<AppState>,
    user: AuthUser,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let env = owned(&state, &user, &id).await?;
    let n = sqlx::query("UPDATE envelopes SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND status = 'in_progress'")
        .bind(&env.id)
        .execute(&state.db)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(AppError::bad("Yêu cầu ký này đã kết thúc"));
    }
    event(
        &state,
        &env.id,
        None,
        "cancelled",
        json!({ "by": user.0.email }),
        Some(&headers),
    )
    .await;
    let (sender, _) = sender_of(&state, &env.user_id).await;
    for s in load_signers(&state, &env.id)
        .await?
        .iter()
        .filter(|s| s.status == "pending")
    {
        crate::mail::send_background(
            &state,
            crate::mail::envelope_stopped(
                &state.cfg, &s.email, &s.name, &env.title, &sender, false, &s.id,
            ),
        );
    }
    detail_json(&state, &load_env(&state, &env.id).await?)
        .await
        .map(Json)
}

pub async fn remind(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let env = owned(&state, &user, &id).await?;
    if env.status != "in_progress" {
        return Err(AppError::bad("Yêu cầu ký này đã kết thúc"));
    }
    let s = load_signers(&state, &env.id)
        .await?
        .into_iter()
        .find(|s| s.status == "pending")
        .ok_or_else(|| AppError::bad("Không có ai đang chờ ký"))?;
    let last: Option<DateTime<Utc>> =
        sqlx::query_scalar("SELECT last_reminded_at FROM envelope_signers WHERE id = $1")
            .bind(&s.id)
            .fetch_one(&state.db)
            .await?;
    if last.is_some_and(|t| Utc::now() - t < Duration::hours(1))
        || s.invited_at
            .is_some_and(|t| Utc::now() - t < Duration::minutes(10))
    {
        return Err(AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Vừa gửi email cho người này, thử lại sau ít phút",
        ));
    }
    invite(&state, &env, &s, true).await;
    Ok(Json(json!({ "ok": true, "to": s.email })))
}

/// The signer's private link, for the sender to share another way (Zalo…).
pub async fn signer_link(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, signer_id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    let env = owned(&state, &user, &id).await?;
    let s = load_signers(&state, &env.id)
        .await?
        .into_iter()
        .find(|s| s.id == signer_id)
        .ok_or_else(|| AppError::not_found("Không tìm thấy người ký"))?;
    Ok(Json(json!({ "link": link_for(&state, &s) })))
}

async fn audit_json(state: &AppState, env: &EnvRow) -> AppResult<Value> {
    let signers = load_signers(state, &env.id).await?;
    let (sender_name, sender_email) = sender_of(state, &env.user_id).await;
    type EventRow = (
        i64,
        Option<String>,
        String,
        Option<String>,
        Option<String>,
        DateTime<Utc>,
    );
    let events: Vec<EventRow> =
        sqlx::query_as(
            "SELECT id, signer_id, event, detail, ip, created_at FROM envelope_events WHERE envelope_id = $1 ORDER BY id",
        )
        .bind(&env.id)
        .fetch_all(&state.db)
        .await?;
    let name_of = |sid: &Option<String>| {
        sid.as_ref()
            .and_then(|id| signers.iter().find(|s| &s.id == id))
            .map(|s| s.name.clone())
    };
    let doc_title: Option<String> = sqlx::query_scalar("SELECT title FROM documents WHERE id = $1")
        .bind(&env.document_id)
        .fetch_optional(&state.db)
        .await?
        .flatten();
    Ok(json!({
        "envelope": {
            "id": env.id, "title": env.title, "status": env.status, "documentTitle": doc_title,
            "createdAt": env.created_at.to_rfc3339(), "completedAt": ts(env.completed_at),
            "expiresAt": env.expires_at.to_rfc3339(),
            "originalSha256": env.original_sha256, "finalSha256": env.final_sha256,
            "sender": { "name": sender_name, "email": sender_email },
        },
        "signers": signers.iter().map(|s| {
            let mut v = signer_public(s);
            v["ip"] = json!(s.sign_ip);
            v["userAgent"] = json!(s.sign_user_agent);
            v["otpVerifiedAt"] = ts(s.otp_verified_at);
            v
        }).collect::<Vec<_>>(),
        "events": events.into_iter().map(|e| json!({
            "id": e.0, "signer": name_of(&e.1), "event": e.2,
            "detail": e.3.and_then(|d| serde_json::from_str::<Value>(&d).ok()),
            "ip": e.4, "at": e.5.to_rfc3339(),
        })).collect::<Vec<_>>(),
    }))
}

pub async fn audit(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let env = owned(&state, &user, &id).await?;
    audit_json(&state, &env).await.map(Json)
}

// ---------------------------------------------------------------------------
// Signer (public, by private link)
// ---------------------------------------------------------------------------

async fn by_token(state: &AppState, token: &str) -> AppResult<(EnvRow, SignerRow)> {
    let gone = || AppError::not_found("Đường dẫn ký không đúng hoặc đã bị thay đổi");
    let (sid, mac) = token.split_once('.').ok_or_else(gone)?;
    let s: SignerRow = sqlx::query_as(&format!(
        "SELECT {SIGNER_COLS} FROM envelope_signers WHERE id = $1"
    ))
    .bind(sid)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(gone)?;
    if !envelope_link_ok(&state.cfg.jwt_secret, &s.id, &s.link_nonce, mac) {
        return Err(gone());
    }
    let env = load_env(state, &s.envelope_id).await?;
    Ok((env, s))
}

fn otp_hash(secret: &str, signer_id: &str, code: &str) -> String {
    hex::encode(Sha256::digest(format!("{secret}|otp|{signer_id}|{code}")))
}

fn otp_fresh(s: &SignerRow) -> bool {
    s.otp_verified_at
        .is_some_and(|t| Utc::now() - t < Duration::minutes(OTP_VALID_FOR_SIGNING_MIN))
}

pub async fn sign_view(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(token): Path<String>,
) -> AppResult<Json<Value>> {
    let (env, me) = by_token(&state, &token).await?;
    if me.viewed_at.is_none() {
        let _ = sqlx::query(
            "UPDATE envelope_signers SET viewed_at = NOW() WHERE id = $1 AND viewed_at IS NULL",
        )
        .bind(&me.id)
        .execute(&state.db)
        .await;
        event(
            &state,
            &env.id,
            Some(&me.id),
            "viewed",
            Value::Null,
            Some(&headers),
        )
        .await;
    }
    let signers = load_signers(&state, &env.id).await?;
    let (sender_name, sender_email) = sender_of(&state, &env.user_id).await;
    let doc: Option<(Option<String>, i32)> = sqlx::query_as(
        "SELECT d.title, COALESCE((SELECT MAX(version) FROM document_versions v WHERE v.document_id = d.id), 1) FROM documents d WHERE d.id = $1 AND d.purged_at IS NULL",
    )
    .bind(&env.document_id)
    .fetch_optional(&state.db)
    .await?;
    let expired = env.status == "in_progress" && Utc::now() > env.expires_at;
    let my_turn = env.status == "in_progress" && !expired && me.status == "pending";
    Ok(Json(json!({
        "envelope": {
            "title": env.title, "message": env.message,
            "status": if expired { "expired" } else { env.status.as_str() },
            "expiresAt": env.expires_at.to_rfc3339(), "completedAt": ts(env.completed_at),
            "sender": { "name": sender_name, "email": sender_email },
        },
        "document": doc.as_ref().map(|d| json!({ "title": d.0, "version": d.1 })),
        "fileAvailable": doc.is_some(),
        "me": {
            "name": me.name, "email": me.email, "method": me.method, "status": me.status,
            "order": me.order_index, "myTurn": my_turn,
            "boxes": serde_json::from_str::<Value>(&me.boxes_json).unwrap_or(Value::Array(vec![])),
            "otpVerified": otp_fresh(&me),
            "signedAt": ts(me.signed_at),
        },
        "signers": signers.iter().map(|s| json!({
            "order": s.order_index, "name": s.name, "method": s.method, "status": s.status,
            "signedAt": ts(s.signed_at), "isMe": s.id == me.id,
        })).collect::<Vec<_>>(),
    })))
}

#[derive(Deserialize, Default)]
pub struct FileQuery {
    pub download: Option<String>,
}

pub async fn sign_file(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Query(q): Query<FileQuery>,
) -> AppResult<Response> {
    let (env, _) = by_token(&state, &token).await?;
    let (_, version, key) = latest_version(&state, &env.document_id).await?;
    let bytes = state.storage.read(&key).await?;
    let safe: String = env
        .title
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let name = format!("{}-v{version}.pdf", safe.trim_matches('-'));
    let disp = if q.download.is_some() {
        format!("attachment; filename=\"{name}\"")
    } else {
        format!("inline; filename=\"{name}\"")
    };
    Ok((
        [
            (header::CONTENT_TYPE, "application/pdf".to_string()),
            (header::CACHE_CONTROL, "private, no-store".to_string()),
            (header::CONTENT_DISPOSITION, disp),
        ],
        bytes,
    )
        .into_response())
}

fn ensure_turn(env: &EnvRow, s: &SignerRow) -> AppResult<()> {
    if env.status != "in_progress" || Utc::now() > env.expires_at {
        return Err(AppError::bad("Yêu cầu ký này đã kết thúc"));
    }
    match s.status.as_str() {
        "pending" => Ok(()),
        "signed" => Err(AppError::bad("Bạn đã ký tài liệu này")),
        "declined" => Err(AppError::bad("Bạn đã từ chối ký tài liệu này")),
        _ => Err(AppError::bad("Chưa đến lượt bạn ký")),
    }
}

pub async fn otp_send(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(token): Path<String>,
) -> AppResult<Json<Value>> {
    let (env, s) = by_token(&state, &token).await?;
    ensure_turn(&env, &s)?;
    if s.method != "electronic" {
        return Err(AppError::bad("Người ký này ký bằng USB Token"));
    }
    if s.otp_last_sent_at
        .is_some_and(|t| Utc::now() - t < Duration::seconds(60))
    {
        return Err(AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Đợi 1 phút rồi gửi lại mã",
        ));
    }
    if s.otp_sent_count >= OTP_MAX_SENDS {
        return Err(AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Đã gửi mã quá nhiều lần. Liên hệ người gửi tài liệu.",
        ));
    }
    let code = format!("{:06}", rand::rngs::OsRng.gen_range(0..1_000_000));
    sqlx::query(
        "UPDATE envelope_signers SET otp_hash = $2, otp_expires_at = $3, otp_attempts = 0, otp_sent_count = otp_sent_count + 1, otp_last_sent_at = NOW() WHERE id = $1",
    )
    .bind(&s.id)
    .bind(otp_hash(&state.cfg.jwt_secret, &s.id, &code))
    .bind(Utc::now() + Duration::minutes(OTP_MINUTES))
    .execute(&state.db)
    .await?;
    crate::mail::send(
        &state.cfg,
        crate::mail::envelope_otp(&state.cfg, &s.email, &s.name, &code, &env.title),
    )
    .await
    .map_err(|_| AppError::internal("Không gửi được email mã xác thực, thử lại sau"))?;
    event(
        &state,
        &env.id,
        Some(&s.id),
        "otp_sent",
        json!({ "email": s.email }),
        Some(&headers),
    )
    .await;
    Ok(Json(
        json!({ "ok": true, "email": mask_email(&s.email), "expiresInMinutes": OTP_MINUTES }),
    ))
}

fn mask_email(e: &str) -> String {
    match e.split_once('@') {
        Some((l, d)) if l.len() > 2 => format!("{}***@{d}", &l[..2]),
        Some((_, d)) => format!("***@{d}"),
        None => e.to_string(),
    }
}

#[derive(Deserialize)]
pub struct OtpBody {
    pub code: String,
}

pub async fn otp_verify(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(token): Path<String>,
    Json(body): Json<OtpBody>,
) -> AppResult<Json<Value>> {
    let (env, s) = by_token(&state, &token).await?;
    ensure_turn(&env, &s)?;
    let (Some(hash), Some(exp)) = (&s.otp_hash, s.otp_expires_at) else {
        return Err(AppError::bad(
            "Bấm \"Gửi mã\" để nhận mã xác thực qua email",
        ));
    };
    if Utc::now() > exp {
        return Err(AppError::bad("Mã đã hết hạn, gửi lại mã mới"));
    }
    if s.otp_attempts >= OTP_MAX_ATTEMPTS {
        return Err(AppError::bad("Nhập sai quá nhiều lần, gửi lại mã mới"));
    }
    let code: String = body.code.chars().filter(|c| c.is_ascii_digit()).collect();
    let ok = code.len() == 6
        && subtle::ConstantTimeEq::ct_eq(
            otp_hash(&state.cfg.jwt_secret, &s.id, &code).as_bytes(),
            hash.as_bytes(),
        )
        .into();
    if !ok {
        sqlx::query("UPDATE envelope_signers SET otp_attempts = otp_attempts + 1 WHERE id = $1")
            .bind(&s.id)
            .execute(&state.db)
            .await?;
        event(
            &state,
            &env.id,
            Some(&s.id),
            "otp_failed",
            Value::Null,
            Some(&headers),
        )
        .await;
        let left = OTP_MAX_ATTEMPTS - s.otp_attempts - 1;
        return Err(AppError::bad(if left > 0 {
            format!("Mã không đúng, còn {left} lần thử")
        } else {
            "Mã không đúng. Gửi lại mã mới để thử tiếp".into()
        }));
    }
    sqlx::query(
        "UPDATE envelope_signers SET otp_verified_at = NOW(), otp_hash = NULL WHERE id = $1",
    )
    .bind(&s.id)
    .execute(&state.db)
    .await?;
    event(
        &state,
        &env.id,
        Some(&s.id),
        "otp_verified",
        json!({ "email": s.email }),
        Some(&headers),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ESignBody {
    /// PNG data URL of the drawn or typed signature.
    pub signature: String,
    pub agree: bool,
}

fn decode_png(data_url: &str) -> AppResult<Vec<u8>> {
    use base64::Engine;
    let b64 = data_url
        .strip_prefix("data:image/png;base64,")
        .ok_or_else(|| AppError::bad("Chữ ký phải là ảnh PNG"))?;
    if b64.len() > 1_400_000 {
        return Err(AppError::bad("Ảnh chữ ký quá lớn"));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|_| AppError::bad("Ảnh chữ ký không hợp lệ"))?;
    if bytes.len() < 8 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" {
        return Err(AppError::bad("Ảnh chữ ký không hợp lệ"));
    }
    Ok(bytes)
}

pub async fn esign(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(token): Path<String>,
    Json(body): Json<ESignBody>,
) -> AppResult<Json<Value>> {
    let (env, s) = by_token(&state, &token).await?;
    ensure_turn(&env, &s)?;
    if s.method != "electronic" {
        return Err(AppError::bad("Người ký này ký bằng USB Token"));
    }
    if !body.agree {
        return Err(AppError::bad("Hãy đồng ý sử dụng chữ ký điện tử"));
    }
    if !otp_fresh(&s) {
        return Err(AppError::bad("Xác thực email bằng mã OTP trước khi ký"));
    }
    let png = decode_png(&body.signature)?;
    let boxes: Vec<Placement> = serde_json::from_str::<Vec<Value>>(&s.boxes_json)
        .unwrap_or_default()
        .iter()
        .map(Placement::normalize)
        .collect::<AppResult<_>>()?;

    let mut tx = state.db.begin().await?;
    let locked: String =
        sqlx::query_scalar("SELECT status FROM envelopes WHERE id = $1 FOR UPDATE")
            .bind(&env.id)
            .fetch_one(&mut *tx)
            .await?;
    let still: String =
        sqlx::query_scalar("SELECT status FROM envelope_signers WHERE id = $1 FOR UPDATE")
            .bind(&s.id)
            .fetch_one(&mut *tx)
            .await?;
    if locked != "in_progress" || still != "pending" {
        return Err(AppError::bad("Yêu cầu ký đã thay đổi, tải lại trang"));
    }
    let (_, version, key) = latest_version(&state, &env.document_id).await?;
    let pdf = state.storage.read(&key).await?;
    let now = Utc::now();
    let signed = crate::esign::apply(
        &state,
        pdf,
        crate::esign::ESigner {
            name: &s.name,
            email: &s.email,
            signature_png: png,
            boxes: &boxes,
            signed_at: now,
            envelope_title: &env.title,
        },
    )
    .await?;
    let public_id: String = sqlx::query_scalar("SELECT public_id FROM documents WHERE id = $1")
        .bind(&env.document_id)
        .fetch_one(&mut *tx)
        .await?;
    let next = version + 1;
    let new_key = format!("documents/{public_id}/v{next}.pdf");
    state.storage.upload(&new_key, &signed).await?;
    let ver_id = generate_id("ver_");
    sqlx::query(
        "INSERT INTO document_versions (id, document_id, version, storage_key, storage_driver, size_bytes) VALUES ($1,$2,$3,$4,'local',$5)",
    )
    .bind(&ver_id)
    .bind(&env.document_id)
    .bind(next)
    .bind(&new_key)
    .bind(signed.len() as i32)
    .execute(&mut *tx)
    .await?;
    let (ip, ua) = meta(&headers);
    sqlx::query(
        "UPDATE envelope_signers SET status = 'signed', signed_at = $2, version_id = $3, sign_ip = $4, sign_user_agent = $5 WHERE id = $1",
    )
    .bind(&s.id)
    .bind(now)
    .bind(&ver_id)
    .bind(&ip)
    .bind(&ua)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    event(
        &state,
        &env.id,
        Some(&s.id),
        "signed",
        json!({ "method": "electronic", "version": next, "sha256": sha_hex(&signed) }),
        Some(&headers),
    )
    .await;
    after_signed(&state, &env, &s).await?;
    Ok(Json(json!({ "ok": true, "version": next })))
}

/// Tell the sender, then invite the next signer or finish.
async fn after_signed(state: &AppState, env: &EnvRow, s: &SignerRow) -> AppResult<()> {
    let (_, sender_email) = sender_of(state, &env.user_id).await;
    let remaining: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM envelope_signers WHERE envelope_id = $1 AND status <> 'signed'",
    )
    .bind(&env.id)
    .fetch_one(&state.db)
    .await?;
    if remaining > 0 && !sender_email.is_empty() && !s.email.eq_ignore_ascii_case(&sender_email) {
        crate::mail::send_background(
            state,
            crate::mail::envelope_progress(
                &state.cfg,
                &sender_email,
                &env.title,
                &s.name,
                &sender_page(state, &env.id),
                &s.id,
            ),
        );
    }
    advance(state, &env.id).await
}

/// Desktop signing job for a token signer, on the newest version.
pub async fn start_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(token): Path<String>,
) -> AppResult<Json<Value>> {
    let (env, s) = by_token(&state, &token).await?;
    ensure_turn(&env, &s)?;
    if s.method != "digital" {
        return Err(AppError::bad("Người ký này ký điện tử bằng mã OTP"));
    }
    let boxes: Vec<Placement> = serde_json::from_str::<Vec<Value>>(&s.boxes_json)
        .unwrap_or_default()
        .iter()
        .map(Placement::normalize)
        .collect::<AppResult<_>>()?;
    let first = boxes
        .first()
        .ok_or_else(|| AppError::bad("Người ký chưa có ô chữ ký"))?
        .clone();
    let (ver_id, _, _) = latest_version(&state, &env.document_id).await?;
    let job_id = generate_id("job_");
    let jti = generate_jti();
    let idem = generate_id("idem_");
    let expires_at = Utc::now() + Duration::minutes(state.cfg.job_expires_minutes);
    let launch = issue_launch_jwt(
        &state.cfg.jwt_secret,
        &job_id,
        &state.cfg.api_base(),
        &jti,
        state.cfg.launch_ttl_minutes,
    )?;
    let to_json = |list: &[Placement]| {
        Value::Array(list.iter().map(Placement::to_json).collect()).to_string()
    };
    let template = pdfsign_core::StampTemplate::default();
    sqlx::query(
        r#"INSERT INTO signing_jobs (
             id, document_version_id, document_id, status, placement_json, template_id,
             launch_jti, idempotency_key, expires_at,
             template_json, seal_image_key, signature_image_key, signatures_json, initials_json, envelope_signer_id
           ) VALUES ($1,$2,$3,'READY',$4,NULL,$5,$6,$7,$8,NULL,NULL,$9,$10,$11)"#,
    )
    .bind(&job_id)
    .bind(&ver_id)
    .bind(&env.document_id)
    .bind(first.to_json().to_string())
    .bind(&jti)
    .bind(&idem)
    .bind(expires_at)
    .bind(serde_json::to_string(&template).map_err(|e| AppError::bad(e.to_string()))?)
    .bind(to_json(std::slice::from_ref(&first)))
    .bind(to_json(&boxes[1..]))
    .bind(&s.id)
    .execute(&state.db)
    .await?;
    event(
        &state,
        &env.id,
        Some(&s.id),
        "job_started",
        json!({ "job": job_id }),
        Some(&headers),
    )
    .await;
    Ok(Json(json!({
        "jobId": job_id,
        "deepLink": deep_link(&launch),
        "expiresAt": expires_at.to_rfc3339(),
    })))
}

/// Called by `jobs::complete` when a desktop signature for a request is stored.
pub async fn on_digital_signed(
    state: &AppState,
    signer_id: &str,
    version_id: &str,
    version: i32,
    sha256: &str,
    cert_meta: Option<&Value>,
) -> AppResult<()> {
    let s: SignerRow = sqlx::query_as(&format!(
        "SELECT {SIGNER_COLS} FROM envelope_signers WHERE id = $1"
    ))
    .bind(signer_id)
    .fetch_one(&state.db)
    .await?;
    let cert = cert_meta.map(|m| {
        json!({
            "cn": m.get("subjectCN"), "org": m.get("subjectO"),
            "issuer": m.get("issuerCN"), "serial": m.get("serial"),
        })
    });
    let n = sqlx::query(
        "UPDATE envelope_signers SET status = 'signed', signed_at = NOW(), version_id = $2, cert_json = $3 WHERE id = $1 AND status = 'pending'",
    )
    .bind(&s.id)
    .bind(version_id)
    .bind(cert.as_ref().map(|c| c.to_string()))
    .execute(&state.db)
    .await?
    .rows_affected();
    if n == 0 {
        return Ok(());
    }
    let env = load_env(state, &s.envelope_id).await?;
    event(
        state,
        &env.id,
        Some(&s.id),
        "signed",
        json!({ "method": "digital", "version": version, "sha256": sha256, "cert": cert }),
        None,
    )
    .await;
    after_signed(state, &env, &s).await
}

#[derive(Deserialize)]
pub struct DeclineBody {
    pub reason: Option<String>,
}

pub async fn decline(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(token): Path<String>,
    Json(body): Json<DeclineBody>,
) -> AppResult<Json<Value>> {
    let (env, s) = by_token(&state, &token).await?;
    ensure_turn(&env, &s)?;
    let reason = body
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .map(|r| r.chars().take(500).collect::<String>());
    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE envelope_signers SET status = 'declined', declined_at = NOW(), decline_reason = $2 WHERE id = $1")
        .bind(&s.id)
        .bind(&reason)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE envelopes SET status = 'declined', updated_at = NOW() WHERE id = $1 AND status = 'in_progress'")
        .bind(&env.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    event(
        &state,
        &env.id,
        Some(&s.id),
        "declined",
        json!({ "reason": reason }),
        Some(&headers),
    )
    .await;
    let (_, sender_email) = sender_of(&state, &env.user_id).await;
    if !sender_email.is_empty() {
        crate::mail::send_background(
            &state,
            crate::mail::envelope_declined(
                &state.cfg,
                &sender_email,
                &env.title,
                &s.name,
                reason.as_deref(),
                &sender_page(&state, &env.id),
                &s.id,
            ),
        );
    }
    Ok(Json(json!({ "ok": true })))
}

pub async fn sign_audit(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> AppResult<Json<Value>> {
    let (env, _) = by_token(&state, &token).await?;
    audit_json(&state, &env).await.map(Json)
}

// ---------------------------------------------------------------------------
// Hourly: reminders and expiry
// ---------------------------------------------------------------------------

pub async fn housekeeping(state: &AppState) -> anyhow::Result<(usize, usize)> {
    // Expired requests stop; the sender is told.
    let expired: Vec<EnvRow> = sqlx::query_as(&format!(
        "UPDATE envelopes SET status = 'expired', updated_at = NOW() WHERE status = 'in_progress' AND expires_at < NOW() RETURNING {ENV_COLS}"
    ))
    .fetch_all(&state.db)
    .await?;
    for env in &expired {
        event(state, &env.id, None, "expired", Value::Null, None).await;
        let (name, email) = sender_of(state, &env.user_id).await;
        if !email.is_empty() {
            crate::mail::send_background(
                state,
                crate::mail::envelope_stopped(
                    &state.cfg, &email, &name, &env.title, &name, true, &env.id,
                ),
            );
        }
    }
    // Gentle reminders to whoever is holding things up.
    let due: Vec<SignerRow> = sqlx::query_as(&format!(
        r#"SELECT {} FROM envelope_signers s
           WHERE s.status = 'pending' AND s.reminder_count < $1
             AND COALESCE(s.last_reminded_at, s.invited_at) < NOW() - make_interval(hours => $2::INT)
             AND EXISTS (SELECT 1 FROM envelopes e WHERE e.id = s.envelope_id AND e.status = 'in_progress')
           LIMIT 200"#,
        SIGNER_COLS.split(", ").map(|c| format!("s.{c}")).collect::<Vec<_>>().join(", ")
    ))
    .bind(MAX_REMINDERS)
    .bind(REMIND_AFTER_HOURS as i32)
    .fetch_all(&state.db)
    .await?;
    for s in &due {
        if let Ok(env) = load_env(state, &s.envelope_id).await {
            invite(state, &env, s, true).await;
        }
    }
    Ok((expired.len(), due.len()))
}
