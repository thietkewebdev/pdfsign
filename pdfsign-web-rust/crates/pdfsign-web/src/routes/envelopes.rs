//! Signed documents ("văn bản ký"): contracts, appendices, quotes and minutes
//! (biên bản) that two or more parties sign.
//!
//! A sender uploads one or more PDFs, gives the document a type and number
//! (auto `HĐ-2026-0001`, `BBNT-2026-0001`…), optionally links it to a parent
//! contract (bộ hồ sơ), lists the signers in order (optionally acting for an
//! organisation with its tax code) and places their boxes. Before anyone signs,
//! every page gets the number and a verification link, and the last page a QR
//! code (`/xm/{code}`). Signers are invited one at a time by email with a
//! private link (`/ky/{signer_id}.{mac}`) and sign with a USB token through the
//! desktop app (the certificate must carry the declared tax code) or
//! electronically (email OTP + drawn signature sealed by the platform key).
//! Copy recipients get the finished files. Each finished file gets a document
//! timestamp. Every step goes to `envelope_events` for the audit trail.

use crate::auth::AuthUser;
use crate::crypto::{
    deep_link, envelope_link_mac, envelope_link_ok, generate_id, generate_jti, issue_launch_jwt,
    reminder_link_check, reminder_link_token, ReminderLinkError, REMINDER_LINK_DAYS,
};
use crate::error::{AppError, AppResult};
use crate::placement::Placement;
use crate::plans::{assert_can_sign, record_signed_usage, PLAN_FREE};
use crate::state::AppState;
use axum::extract::{Multipart, Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Form, Json};
use chrono::{DateTime, Datelike, Duration, NaiveDate, Utc};
use rand::Rng;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::FromRow;

const MAX_SIGNERS: usize = 10;
const MAX_CC: usize = 10;
const MAX_FILES: usize = 10;
const MAX_BOXES: usize = 20;
const FREE_ENVELOPES_PER_MONTH: i64 = 1;
const OTP_MINUTES: i64 = 10;
const OTP_MAX_ATTEMPTS: i32 = 5;
const OTP_MAX_SENDS: i32 = 8;
/// After the OTP is verified the signer has this long to submit the signature.
const OTP_VALID_FOR_SIGNING_MIN: i64 = 30;
const REMIND_AFTER_HOURS: i64 = 48;
const MAX_REMINDERS: i32 = 3;
/// Free plan: how long finished files stay downloadable.
const FREE_KEEP_DAYS: i64 = 30;
const CODE_ALPHABET: &[u8] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/// (id, label, number prefix)
pub const DOC_TYPES: &[(&str, &str, &str)] = &[
    ("hop_dong", "Hợp đồng", "HĐ"),
    ("phu_luc", "Phụ lục hợp đồng", "PLHĐ"),
    ("bao_gia", "Báo giá", "BG"),
    ("bb_nghiem_thu", "Biên bản nghiệm thu", "BBNT"),
    ("bb_ban_giao", "Biên bản bàn giao", "BBBG"),
    ("bb_thanh_ly", "Biên bản thanh lý", "BBTL"),
    ("bb_lam_viec", "Biên bản làm việc", "BBLV"),
    ("khac", "Văn bản khác", "VB"),
];

fn doc_type(id: &str) -> (&'static str, &'static str, &'static str) {
    DOC_TYPES
        .iter()
        .copied()
        .find(|t| t.0 == id)
        .unwrap_or(DOC_TYPES[DOC_TYPES.len() - 1])
}

/// Contracts and appendices have a value and an expiry date; minutes don't.
fn is_contract(t: &str) -> bool {
    t == "hop_dong" || t == "phu_luc"
}

#[derive(FromRow, Clone)]
struct EnvRow {
    id: String,
    user_id: String,
    #[allow(dead_code)]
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
    doc_type: String,
    doc_number: Option<String>,
    counterparty: Option<String>,
    value_vnd: Option<i64>,
    effective_date: Option<NaiveDate>,
    expiry_date: Option<NaiveDate>,
    parent_id: Option<String>,
    verify_code: Option<String>,
    signing_mode: String,
    /// Contract expiry reminders switched off (NULL = still reminded).
    reminder_muted_at: Option<DateTime<Utc>>,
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
    org: Option<String>,
    tax_code: Option<String>,
    job_title: Option<String>,
    party: Option<String>,
}

#[derive(FromRow, Clone)]
struct DocRow {
    position: i32,
    document_id: String,
    title: Option<String>,
    stamped: bool,
    original_sha256: Option<String>,
    final_sha256: Option<String>,
}

const ENV_COLS: &str = "id, user_id, document_id, title, message, status, current_order, original_sha256, final_sha256, expires_at, completed_at, created_at, doc_type, doc_number, counterparty, value_vnd, effective_date, expiry_date, parent_id, verify_code, signing_mode, reminder_muted_at";
const SIGNER_COLS: &str = "id, envelope_id, order_index, name, email, method, boxes_json, status, link_nonce, invited_at, viewed_at, signed_at, declined_at, decline_reason, reminder_count, otp_hash, otp_expires_at, otp_attempts, otp_sent_count, otp_last_sent_at, otp_verified_at, sign_ip, sign_user_agent, cert_json, org, tax_code, job_title, party";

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
    format!("{}/van-ban-ky/{}", state.cfg.api_base(), env_id)
}

fn verify_url(state: &AppState, code: &str) -> String {
    format!("{}/xm/{}", state.cfg.api_base(), code)
}

fn new_verify_code() -> String {
    let mut rng = rand::rngs::OsRng;
    (0..8)
        .map(|_| CODE_ALPHABET[rng.gen_range(0..CODE_ALPHABET.len())] as char)
        .collect()
}

async fn load_env(state: &AppState, id: &str) -> AppResult<EnvRow> {
    sqlx::query_as::<_, EnvRow>(&format!("SELECT {ENV_COLS} FROM envelopes WHERE id = $1"))
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Không tìm thấy văn bản"))
}

async fn load_signers(state: &AppState, env_id: &str) -> AppResult<Vec<SignerRow>> {
    Ok(sqlx::query_as::<_, SignerRow>(&format!(
        "SELECT {SIGNER_COLS} FROM envelope_signers WHERE envelope_id = $1 ORDER BY order_index"
    ))
    .bind(env_id)
    .fetch_all(&state.db)
    .await?)
}

async fn load_docs(state: &AppState, env_id: &str) -> AppResult<Vec<DocRow>> {
    Ok(sqlx::query_as::<_, DocRow>(
        "SELECT position, document_id, title, stamped, original_sha256, final_sha256 FROM envelope_documents WHERE envelope_id = $1 ORDER BY position",
    )
    .bind(env_id)
    .fetch_all(&state.db)
    .await?)
}

/// Copy recipients are stored as signers with method 'cc'.
fn is_cc(s: &SignerRow) -> bool {
    s.method == "cc"
}

struct Sender {
    display: String,
    /// The account holder's full name, if given.
    name: Option<String>,
    email: String,
    company: Option<String>,
    has_logo: bool,
}

async fn sender_of(state: &AppState, user_id: &str) -> Sender {
    type UserRow = (String, Option<String>, Option<String>, Option<String>);
    let r: Option<UserRow> = sqlx::query_as(
        "SELECT email, name, company_name, company_logo_key FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();
    match r {
        Some((email, name, company, logo)) => {
            let company = company.filter(|c| !c.trim().is_empty());
            let name = name.filter(|n| !n.trim().is_empty());
            Sender {
                display: company
                    .clone()
                    .or(name.clone())
                    .unwrap_or_else(|| email.clone()),
                name,
                email,
                company,
                has_logo: logo.is_some(),
            }
        }
        None => Sender {
            display: "PDFSign".into(),
            name: None,
            email: String::new(),
            company: None,
            has_logo: false,
        },
    }
}

/// (version id, version number, storage key) of a document's newest version.
async fn latest_version(state: &AppState, doc_id: &str) -> AppResult<(String, i32, String)> {
    sqlx::query_as(
        "SELECT id, version, storage_key FROM document_versions WHERE document_id = $1 ORDER BY version DESC LIMIT 1",
    )
    .bind(doc_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Tài liệu không còn trên máy chủ"))
}

/// Store `bytes` as the next version of a document; returns (version id, number).
async fn add_version(state: &AppState, doc_id: &str, bytes: &[u8]) -> AppResult<(String, i32)> {
    let (_, cur, _) = latest_version(state, doc_id).await?;
    let public_id: String = sqlx::query_scalar("SELECT public_id FROM documents WHERE id = $1")
        .bind(doc_id)
        .fetch_one(&state.db)
        .await?;
    let next = cur + 1;
    let key = format!("documents/{public_id}/v{next}.pdf");
    state.storage.upload(&key, bytes).await?;
    let ver_id = generate_id("ver_");
    sqlx::query(
        "INSERT INTO document_versions (id, document_id, version, storage_key, storage_driver, size_bytes, sha256) VALUES ($1,$2,$3,$4,'local',$5,$6)",
    )
    .bind(&ver_id)
    .bind(doc_id)
    .bind(next)
    .bind(&key)
    .bind(bytes.len() as i32)
    .bind(sha_hex(bytes))
    .execute(&state.db)
    .await?;
    Ok((ver_id, next))
}

/// A signer's boxes with the file position each one is on.
fn boxes_of(s: &SignerRow) -> AppResult<Vec<(i32, Placement)>> {
    let raw: Vec<Value> = serde_json::from_str(&s.boxes_json).unwrap_or_default();
    raw.iter()
        .map(|b| {
            let doc = b.get("doc").and_then(Value::as_i64).unwrap_or(0) as i32;
            Placement::normalize(b).map(|p| (doc, p))
        })
        .collect()
}

fn positions_of(boxes: &[(i32, Placement)]) -> Vec<i32> {
    let mut v: Vec<i32> = boxes.iter().map(|b| b.0).collect();
    v.sort_unstable();
    v.dedup();
    v
}

async fn signed_positions(state: &AppState, signer_id: &str) -> AppResult<Vec<i32>> {
    Ok(sqlx::query_scalar(
        "SELECT position FROM envelope_signer_docs WHERE signer_id = $1 ORDER BY position",
    )
    .bind(signer_id)
    .fetch_all(&state.db)
    .await?)
}

fn doc_label(env: &EnvRow) -> String {
    match env.doc_number.as_deref().filter(|n| !n.is_empty()) {
        Some(n) => format!("{} ({n})", env.title),
        None => env.title.clone(),
    }
}

async fn invite(state: &AppState, env: &EnvRow, s: &SignerRow, reminder: bool) {
    let sender = sender_of(state, &env.user_id).await;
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
            &sender.display,
            &doc_label(env),
            env.message.as_deref(),
            &s.method,
            &link_for(state, s),
            &crate::mail::vn_date(env.expires_at),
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

fn public_data(state: &AppState, env: &EnvRow, status: &str) -> Value {
    json!({
        "id": env.id, "title": env.title, "docType": env.doc_type, "docNumber": env.doc_number,
        "status": status, "verifyUrl": env.verify_code.as_deref().map(|c| verify_url(state, c)),
        "url": sender_page(state, &env.id),
    })
}

/// Bell + webhook for the sender.
async fn tell_sender(
    state: &AppState,
    env: &EnvRow,
    kind: &'static str,
    status: &str,
    title: String,
    extra: Value,
) {
    crate::notify::notify(
        state,
        &env.user_id,
        kind,
        &title,
        Some(&doc_label(env)),
        Some(&format!("/van-ban-ky/{}", env.id)),
    )
    .await;
    let mut data = public_data(state, env, status);
    if let (Value::Object(d), Value::Object(e)) = (&mut data, extra) {
        d.extend(e);
    }
    crate::notify::webhook(state, &env.user_id, kind, data);
}

/// Move forward: invite the next signer, or finish when everyone signed.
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
    if next.is_some() && env.signing_mode == "parallel" {
        // Everyone signs at once: invite all who are still waiting.
        let all: Vec<SignerRow> = sqlx::query_as(&format!(
            "UPDATE envelope_signers SET status = 'pending', invited_at = NOW() WHERE envelope_id = $1 AND status = 'waiting' RETURNING {SIGNER_COLS}"
        ))
        .bind(env_id)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        for s in &all {
            invite(state, &env, s, false).await;
        }
        return Ok(());
    }
    if let Some(s) = next {
        sqlx::query(
            "UPDATE envelope_signers SET status = 'pending', invited_at = NOW() WHERE id = $1",
        )
        .bind(&s.id)
        .execute(&mut *tx)
        .await?;
        sqlx::query("UPDATE envelopes SET current_order = $2, updated_at = NOW() WHERE id = $1")
            .bind(env_id)
            .bind(s.order_index)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        invite(state, &env, &s, false).await;
        return Ok(());
    }
    // Everyone signed: claim completion, then seal each file outside the lock.
    sqlx::query("UPDATE envelopes SET status = 'completed', completed_at = NOW(), updated_at = NOW() WHERE id = $1")
        .bind(env_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    finish(state, &env).await
}

async fn finish(state: &AppState, env: &EnvRow) -> AppResult<()> {
    let docs = load_docs(state, &env.id).await?;
    let mut finals = Vec::new();
    for d in &docs {
        let (_, _, key) = latest_version(state, &d.document_id).await?;
        let mut bytes = state.storage.read(&key).await?;
        let mut timestamped = false;
        if let Some(out) = crate::esign::document_timestamp(state, bytes.clone()).await {
            add_version(state, &d.document_id, &out).await?;
            bytes = out;
            timestamped = true;
        }
        let sha = sha_hex(&bytes);
        sqlx::query("UPDATE envelope_documents SET final_sha256 = $3 WHERE envelope_id = $1 AND position = $2")
            .bind(&env.id)
            .bind(d.position)
            .bind(&sha)
            .execute(&state.db)
            .await?;
        finals.push(json!({ "file": d.title, "sha256": sha, "timestamp": timestamped }));
    }
    let first_sha = finals
        .first()
        .and_then(|f| f["sha256"].as_str())
        .map(str::to_string);
    sqlx::query("UPDATE envelopes SET final_sha256 = $2 WHERE id = $1")
        .bind(&env.id)
        .bind(&first_sha)
        .execute(&state.db)
        .await?;
    // Free plan: keep the finished files a while for everyone to download.
    let plan: String = sqlx::query_scalar("SELECT plan FROM users WHERE id = $1")
        .bind(&env.user_id)
        .fetch_one(&state.db)
        .await?;
    if plan == PLAN_FREE {
        sqlx::query(
            "UPDATE documents SET expires_at = NOW() + make_interval(days => $2::INT) WHERE id IN (SELECT document_id FROM envelope_documents WHERE envelope_id = $1) AND purged_at IS NULL",
        )
        .bind(&env.id)
        .bind(FREE_KEEP_DAYS as i32)
        .execute(&state.db)
        .await?;
    }
    event(
        state,
        &env.id,
        None,
        "completed",
        json!({ "files": finals }),
        None,
    )
    .await;
    tell_sender(
        state,
        env,
        "document.completed",
        "completed",
        "Văn bản đã ký xong".into(),
        json!({ "files": finals }),
    )
    .await;
    let sender = sender_of(state, &env.user_id).await;
    let signers = load_signers(state, &env.id).await?;
    let label = doc_label(env);
    if !sender.email.is_empty()
        && !signers
            .iter()
            .any(|s| s.email.eq_ignore_ascii_case(&sender.email))
    {
        crate::mail::send_background(
            state,
            crate::mail::envelope_completed(
                &state.cfg,
                &sender.email,
                &sender.display,
                &label,
                &sender_page(state, &env.id),
                &format!("{}-sender", env.id),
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
                &label,
                &link_for(state, s),
                &s.id,
            ),
        );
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
    pub org: Option<String>,
    pub tax_code: Option<String>,
    pub job_title: Option<String>,
    /// "Bên A", "Bên B", "Bên giao"…
    pub party: Option<String>,
    #[serde(default)]
    pub boxes: Vec<Value>,
}

#[derive(Deserialize)]
pub struct CcInput {
    pub name: Option<String>,
    pub email: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBody {
    /// One document (older clients) or several.
    pub document_id: Option<String>,
    #[serde(default)]
    pub document_ids: Vec<String>,
    pub title: Option<String>,
    pub message: Option<String>,
    pub signers: Vec<SignerInput>,
    #[serde(default)]
    pub cc: Vec<CcInput>,
    pub expires_days: Option<i64>,
    pub doc_type: Option<String>,
    pub doc_number: Option<String>,
    pub counterparty: Option<String>,
    pub value_vnd: Option<i64>,
    pub effective_date: Option<NaiveDate>,
    pub expiry_date: Option<NaiveDate>,
    pub parent_id: Option<String>,
    /// Print number + verification link/QR on the pages (default on).
    pub stamp: Option<bool>,
    /// "parallel": everyone is invited at once; otherwise one after another.
    pub signing_mode: Option<String>,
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

/// "0317056837" or "0317056837-001" (12-digit personal IDs are accepted too).
fn normalize_tax(t: &str) -> AppResult<Option<String>> {
    let t: String = t
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == '-')
        .collect();
    if t.is_empty() {
        return Ok(None);
    }
    let ok = match t.split_once('-') {
        None => t.len() == 10 || t.len() == 12,
        Some((a, b)) => a.len() == 10 && b.len() == 3 && !b.contains('-'),
    };
    if !ok {
        return Err(AppError::bad(format!(
            "MST {t} không đúng dạng (10 số, hoặc 10 số-3 số cho chi nhánh)"
        )));
    }
    Ok(Some(t))
}

fn clean(s: &Option<String>, max: usize) -> Option<String> {
    s.as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(|v| v.chars().take(max).collect())
}

async fn next_number(state: &AppState, user_id: &str, prefix: &str) -> AppResult<String> {
    let year = Utc::now().year();
    let n: i32 = sqlx::query_scalar(
        r#"INSERT INTO doc_counters (user_id, prefix, year, last) VALUES ($1, $2, $3, 1)
           ON CONFLICT (user_id, prefix, year) DO UPDATE SET last = doc_counters.last + 1
           RETURNING last"#,
    )
    .bind(user_id)
    .bind(prefix)
    .bind(year)
    .fetch_one(&state.db)
    .await?;
    Ok(format!("{prefix}-{year}-{n:04}"))
}

struct NewSigner {
    name: String,
    email: String,
    method: String,
    org: Option<String>,
    tax_code: Option<String>,
    job_title: Option<String>,
    party: Option<String>,
    boxes: Vec<Value>,
}

pub async fn create(
    State(state): State<AppState>,
    user: AuthUser,
    headers: HeaderMap,
    Json(body): Json<CreateBody>,
) -> AppResult<Json<Value>> {
    let uid = user.0.id.clone();
    let mut ids: Vec<String> = Vec::new();
    for id in body.document_ids.iter().chain(body.document_id.iter()) {
        if !ids.contains(id) {
            ids.push(id.clone());
        }
    }
    if ids.is_empty() {
        return Err(AppError::bad("Chọn ít nhất một file PDF"));
    }
    if ids.len() > MAX_FILES {
        return Err(AppError::bad("Tối đa 10 file mỗi văn bản"));
    }
    if body.signers.is_empty() {
        return Err(AppError::bad("Thêm ít nhất một người ký"));
    }
    if body.signers.len() > MAX_SIGNERS {
        return Err(AppError::bad("Tối đa 10 người ký"));
    }
    if body.cc.len() > MAX_CC {
        return Err(AppError::bad("Tối đa 10 người nhận bản sao"));
    }

    // Files: owned, active, not in another open request.
    let mut docs: Vec<(String, Option<String>)> = Vec::new();
    for id in &ids {
        let d: (String, Option<String>) = sqlx::query_as(
            "SELECT id, title FROM documents WHERE (id = $1 OR public_id = $1) AND user_id = $2 AND status = 'ACTIVE' AND purged_at IS NULL",
        )
        .bind(id)
        .bind(&uid)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::not_found("Không tìm thấy tài liệu"))?;
        let busy: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM envelope_documents ed JOIN envelopes e ON e.id = ed.envelope_id WHERE ed.document_id = $1 AND e.status = 'in_progress'",
        )
        .bind(&d.0)
        .fetch_one(&state.db)
        .await?;
        if busy > 0 {
            return Err(AppError::bad(format!(
                "File \"{}\" đang chờ ký trong một văn bản khác",
                d.1.clone().unwrap_or_default()
            )));
        }
        if docs.iter().any(|x| x.0 == d.0) {
            continue;
        }
        docs.push(d);
    }
    let nfiles = docs.len() as i32;

    // Signers and copy recipients.
    let mut signers: Vec<NewSigner> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut boxed = vec![false; docs.len()];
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
        let mut boxes = Vec::new();
        for b in &s.boxes {
            let doc = b.get("doc").and_then(Value::as_i64).unwrap_or(0);
            if doc < 0 || doc >= nfiles as i64 {
                return Err(AppError::bad(format!(
                    "Người ký {n}: ô ký nằm ở file không có trong văn bản"
                )));
            }
            boxed[doc as usize] = true;
            let p = Placement::normalize(b)?;
            let mut v = p.to_json();
            v["doc"] = json!(doc);
            boxes.push(v);
        }
        signers.push(NewSigner {
            name,
            email,
            method: s.method.clone(),
            org: clean(&s.org, 200),
            tax_code: normalize_tax(s.tax_code.as_deref().unwrap_or(""))?,
            job_title: clean(&s.job_title, 120),
            party: clean(&s.party, 40),
            boxes,
        });
    }
    if let Some(i) = boxed.iter().position(|b| !b) {
        return Err(AppError::bad(format!(
            "File \"{}\" chưa có ô ký của ai",
            docs[i].1.clone().unwrap_or_else(|| format!("{}", i + 1))
        )));
    }
    let mut ccs = Vec::new();
    for c in &body.cc {
        let email = c.email.trim().to_lowercase();
        if email.is_empty() {
            continue;
        }
        if !valid_email(&email) {
            return Err(AppError::bad(format!(
                "Email nhận bản sao {email} không hợp lệ"
            )));
        }
        if !seen.insert(email.clone()) {
            continue;
        }
        let name = clean(&c.name, 120).unwrap_or_else(|| email.clone());
        ccs.push((name, email));
    }

    // Document details.
    let dtype = doc_type(body.doc_type.as_deref().unwrap_or("khac"));
    let contract = is_contract(dtype.0);
    let parent_id = match body.parent_id.as_deref().filter(|p| !p.is_empty()) {
        Some(p) => {
            let owner: Option<String> =
                sqlx::query_scalar("SELECT user_id FROM envelopes WHERE id = $1")
                    .bind(p)
                    .fetch_optional(&state.db)
                    .await?;
            if owner.as_deref() != Some(uid.as_str()) {
                return Err(AppError::bad("Không tìm thấy hợp đồng gốc"));
            }
            Some(p.to_string())
        }
        None => None,
    };
    let effective_date = body.effective_date;
    let expiry_date = if contract { body.expiry_date } else { None };
    if let (Some(a), Some(b)) = (effective_date, expiry_date) {
        if b < a {
            return Err(AppError::bad("Ngày hết hạn phải sau ngày hiệu lực"));
        }
    }
    let value_vnd = if contract {
        body.value_vnd.filter(|v| *v >= 0)
    } else {
        None
    };

    // Sending under an address nobody proved would let anyone pose as someone else.
    if !crate::routes::auth::email_verified(&state, &uid).await? {
        return Err(AppError::coded(
            StatusCode::FORBIDDEN,
            "EMAIL_UNVERIFIED",
            "Xác minh email của bạn trước khi gửi văn bản ký. Mở email PDFSign đã gửi và bấm nút xác minh.",
        ));
    }

    // Plan rules: files count toward the month; Free may send one document a month.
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
                "Gói Miễn phí gửi được 1 văn bản ký mỗi tháng. Nâng cấp Pro để gửi thêm.",
            ));
        }
    }
    let q = assert_can_sign(&state, &uid).await?;
    if let Some(left) = q.remaining {
        if left < nfiles {
            return Err(AppError::coded(
                StatusCode::PAYMENT_REQUIRED,
                "PLAN_QUOTA_REACHED",
                format!("Tháng này còn {left} file, văn bản có {nfiles} file."),
            ));
        }
    }

    let doc_number = match clean(&body.doc_number, 60) {
        Some(n) => n,
        None => next_number(&state, &uid, dtype.2).await?,
    };
    let mut code = new_verify_code();
    for _ in 0..5 {
        let taken: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM envelopes WHERE verify_code = $1")
                .bind(&code)
                .fetch_one(&state.db)
                .await?;
        if taken == 0 {
            break;
        }
        code = new_verify_code();
    }

    // Number + verification QR on the pages, before anyone signs.
    let want_stamp = body.stamp.unwrap_or(true);
    let vurl = verify_url(&state, &code);
    let mut doc_rows = Vec::new();
    for (i, (doc_id, title)) in docs.iter().enumerate() {
        let (_, _, key) = latest_version(&state, doc_id).await?;
        let bytes = state.storage.read(&key).await?;
        let mut stamped = false;
        let mut sent = bytes.clone();
        if want_stamp && !crate::stamp::is_signed(&bytes) {
            let (num, c, u) = (doc_number.clone(), code.clone(), vurl.clone());
            let out = tokio::task::spawn_blocking(move || {
                crate::stamp::stamp(&bytes, Some(&num), &c, &u)
            })
            .await
            .map_err(|e| AppError::internal(e.to_string()))?;
            match out {
                Ok(out) => {
                    add_version(&state, doc_id, &out).await?;
                    sent = out;
                    stamped = true;
                }
                Err(e) => tracing::warn!(error = %e, "verification stamp skipped"),
            }
        }
        doc_rows.push((
            i as i32,
            doc_id.clone(),
            title.clone(),
            stamped,
            sha_hex(&sent),
        ));
    }

    let days = body.expires_days.unwrap_or(14).clamp(1, 60);
    let expires_at = Utc::now() + Duration::days(days);
    let title: String = clean(&body.title, 200)
        .or(docs[0]
            .1
            .clone()
            .map(|t| t.trim_end_matches(".pdf").to_string()))
        .unwrap_or_else(|| dtype.1.into());
    let message = clean(&body.message, 1000);
    let env_id = generate_id("env_");

    let mut tx = state.db.begin().await?;
    sqlx::query(
        r#"INSERT INTO envelopes (id, user_id, document_id, title, message, expires_at, original_sha256,
               doc_type, doc_number, counterparty, value_vnd, effective_date, expiry_date, parent_id, verify_code, signing_mode)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)"#,
    )
    .bind(&env_id)
    .bind(&uid)
    .bind(&docs[0].0)
    .bind(&title)
    .bind(&message)
    .bind(expires_at)
    .bind(&doc_rows[0].4)
    .bind(dtype.0)
    .bind(&doc_number)
    .bind(clean(&body.counterparty, 200))
    .bind(value_vnd)
    .bind(effective_date)
    .bind(expiry_date)
    .bind(&parent_id)
    .bind(&code)
    .bind(if body.signing_mode.as_deref() == Some("parallel") { "parallel" } else { "sequential" })
    .execute(&mut *tx)
    .await?;
    for (pos, doc_id, t, stamped, sha) in &doc_rows {
        sqlx::query(
            "INSERT INTO envelope_documents (envelope_id, position, document_id, title, stamped, original_sha256) VALUES ($1,$2,$3,$4,$5,$6)",
        )
        .bind(&env_id)
        .bind(pos)
        .bind(doc_id)
        .bind(t)
        .bind(stamped)
        .bind(sha)
        .execute(&mut *tx)
        .await?;
    }
    for (i, s) in signers.iter().enumerate() {
        sqlx::query(
            "INSERT INTO envelope_signers (id, envelope_id, order_index, name, email, method, boxes_json, link_nonce, org, tax_code, job_title, party) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
        )
        .bind(generate_id("sgn_"))
        .bind(&env_id)
        .bind(i as i32 + 1)
        .bind(&s.name)
        .bind(&s.email)
        .bind(&s.method)
        .bind(Value::Array(s.boxes.clone()).to_string())
        .bind(generate_id(""))
        .bind(&s.org)
        .bind(&s.tax_code)
        .bind(&s.job_title)
        .bind(&s.party)
        .execute(&mut *tx)
        .await?;
    }
    for (i, (name, email)) in ccs.iter().enumerate() {
        sqlx::query(
            "INSERT INTO envelope_signers (id, envelope_id, order_index, name, email, method, boxes_json, link_nonce, status) VALUES ($1,$2,$3,$4,$5,'cc','[]',$6,'cc')",
        )
        .bind(generate_id("sgn_"))
        .bind(&env_id)
        .bind(100 + i as i32)
        .bind(name)
        .bind(email)
        .bind(generate_id(""))
        .execute(&mut *tx)
        .await?;
    }
    // Files must outlive the request (Free files normally go after 2 days).
    if limits.plan == PLAN_FREE {
        for (_, doc_id, ..) in &doc_rows {
            sqlx::query("UPDATE documents SET expires_at = $2 WHERE id = $1")
                .bind(doc_id)
                .bind(expires_at + Duration::days(FREE_KEEP_DAYS))
                .execute(&mut *tx)
                .await?;
        }
    }
    tx.commit().await?;
    for _ in 0..nfiles {
        record_signed_usage(&state, &uid).await?;
    }
    event(
        &state,
        &env_id,
        None,
        "created",
        json!({ "by": user.0.email, "signers": signers.len(), "cc": ccs.len(), "files": nfiles,
                "number": doc_number, "type": dtype.0, "stamped": doc_rows.iter().any(|d| d.3) }),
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
        return Err(AppError::not_found("Không tìm thấy văn bản"));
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
        "org": s.org,
        "taxCode": s.tax_code,
        "jobTitle": s.job_title,
        "party": s.party,
        "invitedAt": ts(s.invited_at),
        "viewedAt": ts(s.viewed_at),
        "signedAt": ts(s.signed_at),
        "declinedAt": ts(s.declined_at),
        "declineReason": s.decline_reason,
        "boxes": serde_json::from_str::<Value>(&s.boxes_json).unwrap_or(Value::Array(vec![])),
        "cert": cert,
    })
}

fn env_summary(state: &AppState, env: &EnvRow) -> Value {
    let t = doc_type(&env.doc_type);
    json!({
        "id": env.id,
        "title": env.title,
        "message": env.message,
        "status": env.status,
        "currentOrder": env.current_order,
        "createdAt": env.created_at.to_rfc3339(),
        "expiresAt": env.expires_at.to_rfc3339(),
        "completedAt": ts(env.completed_at),
        "docType": t.0,
        "docTypeLabel": t.1,
        "docNumber": env.doc_number,
        "counterparty": env.counterparty,
        "valueVnd": env.value_vnd,
        "effectiveDate": env.effective_date.map(|d| d.to_string()),
        "expiryDate": env.expiry_date.map(|d| d.to_string()),
        "parentId": env.parent_id,
        "verifyCode": env.verify_code,
        "verifyUrl": env.verify_code.as_deref().map(|c| verify_url(state, c)),
        "signingMode": env.signing_mode,
        "reminderMuted": env.reminder_muted_at.is_some(),
        "reminderMutedAt": ts(env.reminder_muted_at),
    })
}

fn brief(e: &EnvRow) -> Value {
    let t = doc_type(&e.doc_type);
    json!({ "id": e.id, "title": e.title, "docNumber": e.doc_number, "docTypeLabel": t.1, "status": e.status,
            "createdAt": e.created_at.to_rfc3339() })
}

/// (parent, other documents in the same bộ hồ sơ)
async fn related(state: &AppState, env: &EnvRow) -> AppResult<(Option<EnvRow>, Vec<EnvRow>)> {
    let parent = match &env.parent_id {
        Some(p) => load_env(state, p).await.ok(),
        None => None,
    };
    let root = env.parent_id.clone().unwrap_or_else(|| env.id.clone());
    let kids: Vec<EnvRow> = sqlx::query_as(&format!(
        "SELECT {ENV_COLS} FROM envelopes WHERE parent_id = $1 AND id <> $2 ORDER BY created_at"
    ))
    .bind(&root)
    .bind(&env.id)
    .fetch_all(&state.db)
    .await?;
    Ok((parent, kids))
}

async fn detail_json(state: &AppState, env: &EnvRow) -> AppResult<Value> {
    let all = load_signers(state, &env.id).await?;
    let docs = load_docs(state, &env.id).await?;
    let mut files = Vec::new();
    for d in &docs {
        let info: Option<(String, i32)> = sqlx::query_as(
            "SELECT d.public_id, COALESCE((SELECT MAX(version) FROM document_versions v WHERE v.document_id = d.id), 1) FROM documents d WHERE d.id = $1 AND d.purged_at IS NULL",
        )
        .bind(&d.document_id)
        .fetch_optional(&state.db)
        .await?;
        files.push(json!({
            "position": d.position, "title": d.title, "stamped": d.stamped,
            "publicId": info.as_ref().map(|i| i.0.clone()), "version": info.as_ref().map(|i| i.1),
            "originalSha256": d.original_sha256, "finalSha256": d.final_sha256,
        }));
    }
    let (parent, kids) = related(state, env).await?;
    let mut v = env_summary(state, env);
    let signers: Vec<&SignerRow> = all.iter().filter(|s| !is_cc(s)).collect();
    v["document"] = files.first().cloned().unwrap_or(Value::Null);
    v["documents"] = Value::Array(files);
    v["signers"] = Value::Array(signers.iter().map(|s| signer_public(s)).collect());
    v["cc"] = Value::Array(
        all.iter()
            .filter(|s| is_cc(s))
            .map(|s| json!({ "id": s.id, "name": s.name, "email": s.email }))
            .collect(),
    );
    v["signedCount"] = json!(signers.iter().filter(|s| s.status == "signed").count());
    v["parent"] = parent.as_ref().map(brief).unwrap_or(Value::Null);
    v["related"] = Value::Array(kids.iter().map(brief).collect());
    Ok(v)
}

#[derive(Deserialize, Default)]
pub struct ListQuery {
    pub status: Option<String>,
    #[serde(rename = "type")]
    pub doc_type: Option<String>,
    pub q: Option<String>,
    /// Page size (default 50, at most 500) and offset.
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

const LIST_FILTER: &str = r#"user_id = $1
             AND ($2::TEXT IS NULL
                  OR ($2 = 'other' AND status IN ('declined','cancelled','expired'))
                  OR ($2 = 'expiring' AND status = 'completed' AND expiry_date IS NOT NULL AND expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 30)
                  OR status = $2)
             AND ($3::TEXT IS NULL OR doc_type = $3)
             AND ($4::TEXT IS NULL OR title ILIKE $4 OR doc_number ILIKE $4 OR counterparty ILIKE $4)"#;

pub async fn list(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ListQuery>,
) -> AppResult<Json<Value>> {
    let status = q.status.as_deref().filter(|s| !s.is_empty() && *s != "all");
    let like =
        q.q.as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| format!("%{}%", s.replace(['\\', '%', '_'], "")));
    let doc_type = q.doc_type.as_deref().filter(|t| !t.is_empty());
    let limit = q.limit.unwrap_or(50).clamp(1, 500);
    let offset = q.offset.unwrap_or(0).max(0);
    // "Sắp hết hiệu lực": soonest first, documents with reminders off last.
    let order = if status == Some("expiring") {
        "(reminder_muted_at IS NOT NULL), expiry_date, created_at DESC"
    } else {
        "created_at DESC"
    };
    let total: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM envelopes WHERE {LIST_FILTER}"
    ))
    .bind(&user.0.id)
    .bind(status)
    .bind(doc_type)
    .bind(&like)
    .fetch_one(&state.db)
    .await?;
    let rows: Vec<EnvRow> = sqlx::query_as(&format!(
        "SELECT {ENV_COLS} FROM envelopes WHERE {LIST_FILTER} ORDER BY {order} LIMIT $5 OFFSET $6"
    ))
    .bind(&user.0.id)
    .bind(status)
    .bind(doc_type)
    .bind(&like)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await?;
    // Signers and file counts for the whole page in two queries, not two per row.
    let ids: Vec<String> = rows.iter().map(|e| e.id.clone()).collect();
    type Brief = (
        String,
        i32,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
    );
    let all_signers: Vec<Brief> = sqlx::query_as(
        "SELECT envelope_id, order_index, name, method, status, org, party FROM envelope_signers WHERE envelope_id = ANY($1) AND method <> 'cc' ORDER BY envelope_id, order_index",
    )
    .bind(&ids)
    .fetch_all(&state.db)
    .await?;
    let file_counts: Vec<(String, i64)> = sqlx::query_as(
        "SELECT envelope_id, COUNT(*) FROM envelope_documents WHERE envelope_id = ANY($1) GROUP BY envelope_id",
    )
    .bind(&ids)
    .fetch_all(&state.db)
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for env in &rows {
        let signers: Vec<&Brief> = all_signers.iter().filter(|s| s.0 == env.id).collect();
        let files = file_counts
            .iter()
            .find(|f| f.0 == env.id)
            .map(|f| f.1)
            .unwrap_or(1);
        let mut v = env_summary(&state, env);
        v["files"] = json!(files);
        v["signedCount"] = json!(signers.iter().filter(|s| s.4 == "signed").count());
        v["signers"] = Value::Array(
            signers
                .iter()
                .map(|s| json!({ "id": format!("{}-{}", env.id, s.1), "order": s.1, "name": s.2, "method": s.3, "status": s.4, "org": s.5, "party": s.6 }))
                .collect(),
        );
        out.push(v);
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
        "total": total,
        "hasMore": offset + (out.len() as i64) < total,
        "docTypes": DOC_TYPES.iter().map(|t| json!({ "id": t.0, "label": t.1, "prefix": t.2 })).collect::<Vec<_>>(),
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
        return Err(AppError::bad("Văn bản này đã kết thúc"));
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
    crate::notify::webhook(
        &state,
        &env.user_id,
        "document.cancelled",
        public_data(&state, &env, "cancelled"),
    );
    let sender = sender_of(&state, &env.user_id).await;
    for s in load_signers(&state, &env.id)
        .await?
        .iter()
        .filter(|s| s.status == "pending")
    {
        crate::mail::send_background(
            &state,
            crate::mail::envelope_stopped(
                &state.cfg,
                &s.email,
                &s.name,
                &doc_label(&env),
                &sender.display,
                false,
                &s.id,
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
        return Err(AppError::bad("Văn bản này đã kết thúc"));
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
    let docs = load_docs(state, &env.id).await?;
    let sender = sender_of(state, &env.user_id).await;
    type EventRow = (
        i64,
        Option<String>,
        String,
        Option<String>,
        Option<String>,
        DateTime<Utc>,
    );
    let events: Vec<EventRow> = sqlx::query_as(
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
    let mut v = env_summary(state, env);
    v["originalSha256"] = json!(env.original_sha256);
    v["finalSha256"] = json!(env.final_sha256);
    v["sender"] = json!({ "name": sender.display, "email": sender.email });
    Ok(json!({
        "envelope": v,
        "documents": docs.iter().map(|d| json!({
            "position": d.position, "title": d.title, "stamped": d.stamped,
            "originalSha256": d.original_sha256, "finalSha256": d.final_sha256,
        })).collect::<Vec<_>>(),
        "signers": signers.iter().filter(|s| !is_cc(s)).map(|s| {
            let mut v = signer_public(s);
            v["ip"] = json!(s.sign_ip);
            v["userAgent"] = json!(s.sign_user_agent);
            v["otpVerifiedAt"] = ts(s.otp_verified_at);
            v
        }).collect::<Vec<_>>(),
        "cc": signers.iter().filter(|s| is_cc(s)).map(|s| json!({ "name": s.name, "email": s.email })).collect::<Vec<_>>(),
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

#[derive(Deserialize, Default)]
pub struct FileQuery {
    pub download: Option<String>,
    pub doc: Option<i32>,
}

/// Sender download of one file of the document (latest version).
pub async fn sender_file(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Query(q): Query<FileQuery>,
) -> AppResult<Response> {
    let env = owned(&state, &user, &id).await?;
    file_response(&state, &env, q.doc.unwrap_or(0), q.download.is_some()).await
}

/// Unsent documents of this account.
pub async fn drafts(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    let rows: Vec<(String, Option<String>, DateTime<Utc>)> = sqlx::query_as(
        "SELECT id, title, updated_at FROM envelope_drafts WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 50",
    )
    .bind(&user.0.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(
        json!({ "drafts": rows.iter().map(|r| json!({ "id": r.0, "title": r.1, "updatedAt": r.2.to_rfc3339() })).collect::<Vec<_>>() }),
    ))
}

pub async fn draft_get(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let row: Option<(Option<String>, String, DateTime<Utc>)> = sqlx::query_as(
        "SELECT title, data_json, updated_at FROM envelope_drafts WHERE id = $1 AND user_id = $2",
    )
    .bind(&id)
    .bind(&user.0.id)
    .fetch_optional(&state.db)
    .await?;
    let (title, data, at) = row.ok_or_else(|| AppError::not_found("Không tìm thấy bản nháp"))?;
    Ok(Json(
        json!({ "id": id, "title": title, "updatedAt": at.to_rfc3339(),
        "data": serde_json::from_str::<Value>(&data).unwrap_or(Value::Null) }),
    ))
}

#[derive(Deserialize)]
pub struct DraftBody {
    pub title: Option<String>,
    pub data: Value,
}

/// PUT: the wizard saves its state under an id it chose (create or update).
pub async fn draft_save(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<DraftBody>,
) -> AppResult<Json<Value>> {
    if id.len() < 8
        || id.len() > 40
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(AppError::bad("Mã bản nháp không hợp lệ"));
    }
    let data = body.data.to_string();
    if data.len() > 200_000 {
        return Err(AppError::bad("Bản nháp quá lớn"));
    }
    let exists: Option<String> =
        sqlx::query_scalar("SELECT user_id FROM envelope_drafts WHERE id = $1")
            .bind(&id)
            .fetch_optional(&state.db)
            .await?;
    match exists {
        Some(owner) if owner != user.0.id => {
            return Err(AppError::not_found("Không tìm thấy bản nháp"))
        }
        Some(_) => {}
        None => {
            let n: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM envelope_drafts WHERE user_id = $1")
                    .bind(&user.0.id)
                    .fetch_one(&state.db)
                    .await?;
            if n >= 50 {
                return Err(AppError::bad(
                    "Đã có 50 bản nháp. Xóa bớt bản cũ trong Sổ văn bản.",
                ));
            }
        }
    }
    sqlx::query(
        r#"INSERT INTO envelope_drafts (id, user_id, title, data_json) VALUES ($1,$2,$3,$4)
           ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, data_json = EXCLUDED.data_json, updated_at = NOW()"#,
    )
    .bind(&id)
    .bind(&user.0.id)
    .bind(clean(&body.title, 200))
    .bind(&data)
    .execute(&state.db)
    .await?;
    Ok(Json(json!({ "ok": true, "id": id })))
}

pub async fn draft_delete(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    sqlx::query("DELETE FROM envelope_drafts WHERE id = $1 AND user_id = $2")
        .bind(&id)
        .bind(&user.0.id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
}

/// People this sender has asked to sign before, newest first (address book for the wizard).
pub async fn contacts(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    type Row = (
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let rows: Vec<Row> = sqlx::query_as(
        r#"SELECT name, email, method, org, tax_code, job_title FROM (
             SELECT DISTINCT ON (lower(s.email)) s.name, s.email, s.method, s.org, s.tax_code, s.job_title, e.created_at
             FROM envelope_signers s JOIN envelopes e ON e.id = s.envelope_id
             WHERE e.user_id = $1 AND s.method <> 'cc'
             ORDER BY lower(s.email), e.created_at DESC
           ) c ORDER BY created_at DESC LIMIT 300"#,
    )
    .bind(&user.0.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({ "contacts": rows.iter().map(|r| json!({
        "name": r.0, "email": r.1, "method": r.2, "org": r.3, "taxCode": r.4, "jobTitle": r.5,
    })).collect::<Vec<_>>() })))
}

#[derive(Deserialize)]
pub struct SignerPatch {
    pub name: Option<String>,
    pub email: String,
}

/// Fix a signer who has not signed yet (wrong address, someone else signs instead).
/// The old link stops working; a signer whose turn it is gets a new invite.
pub async fn update_signer(
    State(state): State<AppState>,
    user: AuthUser,
    headers: HeaderMap,
    Path((id, signer_id)): Path<(String, String)>,
    Json(body): Json<SignerPatch>,
) -> AppResult<Json<Value>> {
    let env = owned(&state, &user, &id).await?;
    if env.status != "in_progress" {
        return Err(AppError::bad("Văn bản này đã kết thúc"));
    }
    let signers = load_signers(&state, &env.id).await?;
    let s = signers
        .iter()
        .find(|s| s.id == signer_id)
        .ok_or_else(|| AppError::not_found("Không tìm thấy người ký"))?;
    if s.status != "pending" && s.status != "waiting" {
        return Err(AppError::bad("Chỉ sửa được người chưa ký"));
    }
    let email = body.email.trim().to_lowercase();
    if !valid_email(&email) {
        return Err(AppError::bad("Email không hợp lệ"));
    }
    if signers
        .iter()
        .any(|o| o.id != s.id && o.email.eq_ignore_ascii_case(&email))
    {
        return Err(AppError::bad(format!(
            "Email {email} đã có trong văn bản này"
        )));
    }
    let name = clean(&body.name, 120).unwrap_or_else(|| s.name.clone());
    if email == s.email && name == s.name {
        return detail_json(&state, &env).await.map(Json);
    }
    // Files this signer already signed with a token stay signed; they only finish the rest.
    sqlx::query(
        r#"UPDATE envelope_signers SET name = $2, email = $3, link_nonce = $4, viewed_at = NULL,
               otp_hash = NULL, otp_expires_at = NULL, otp_attempts = 0, otp_sent_count = 0,
               otp_last_sent_at = NULL, otp_verified_at = NULL, reminder_count = 0, last_reminded_at = NULL,
               invited_at = CASE WHEN status = 'pending' THEN NOW() ELSE invited_at END
           WHERE id = $1 AND status IN ('pending', 'waiting')"#,
    )
    .bind(&s.id)
    .bind(&name)
    .bind(&email)
    .bind(generate_id(""))
    .execute(&state.db)
    .await?;
    event(
        &state,
        &env.id,
        Some(&s.id),
        "signer_changed",
        json!({ "by": user.0.email, "from": s.email, "to": email, "name": name }),
        Some(&headers),
    )
    .await;
    if s.status == "pending" {
        let fresh: SignerRow = sqlx::query_as(&format!(
            "SELECT {SIGNER_COLS} FROM envelope_signers WHERE id = $1"
        ))
        .bind(&s.id)
        .fetch_one(&state.db)
        .await?;
        invite(&state, &env, &fresh, false).await;
    }
    detail_json(&state, &env).await.map(Json)
}

fn zip_name(s: &str) -> String {
    let t: String = s
        .trim()
        .trim_end_matches(".pdf")
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                '-'
            } else {
                c
            }
        })
        .take(80)
        .collect();
    if t.trim().is_empty() {
        "van-ban".into()
    } else {
        t.trim().to_string()
    }
}

/// One .zip with the latest version of every file of this document and of the rest of its
/// bộ hồ sơ (contract, appendices, minutes), a folder per document.
pub async fn download_zip(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Response> {
    let env = owned(&state, &user, &id).await?;
    let (parent, kids) = related(&state, &env).await?;
    let mut set: Vec<EnvRow> = Vec::new();
    set.extend(parent);
    set.push(env.clone());
    set.extend(kids);
    set.retain(|e| e.user_id == user.0.id);
    let many = set.len() > 1;
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    let mut total = 0usize;
    for e in &set {
        let folder = zip_name(&match e.doc_number.as_deref() {
            Some(n) => format!("{n} {}", e.title),
            None => e.title.clone(),
        });
        for d in load_docs(&state, &e.id).await? {
            let Ok((_, _, key)) = latest_version(&state, &d.document_id).await else {
                continue;
            };
            let Ok(bytes) = state.storage.read(&key).await else {
                continue;
            };
            total += bytes.len();
            if total > 300 * 1024 * 1024 {
                return Err(AppError::bad(
                    "Bộ hồ sơ quá lớn để nén một lần, hãy tải từng file",
                ));
            }
            let file = format!("{}.pdf", zip_name(d.title.as_deref().unwrap_or(&e.title)));
            let mut path = if many {
                format!("{folder}/{file}")
            } else {
                file
            };
            let mut n = 2;
            while entries.iter().any(|x| x.0 == path) {
                path = path
                    .trim_end_matches(".pdf")
                    .trim_end_matches(&format!(" ({})", n - 1))
                    .to_string()
                    + &format!(" ({n}).pdf");
                n += 1;
            }
            entries.push((path, bytes));
        }
    }
    if entries.is_empty() {
        return Err(AppError::not_found("File không còn trên máy chủ"));
    }
    let data = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        use std::io::Write;
        let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let opt = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, bytes) in entries {
            w.start_file(name, opt).map_err(|e| e.to_string())?;
            w.write_all(&bytes).map_err(|e| e.to_string())?;
        }
        Ok(w.finish().map_err(|e| e.to_string())?.into_inner())
    })
    .await
    .map_err(|e| AppError::internal(e.to_string()))?
    .map_err(AppError::internal)?;
    let root = set.first().unwrap_or(&env);
    let ascii: String = zip_name(root.doc_number.as_deref().unwrap_or("ho-so"))
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip".to_string()),
            (header::CACHE_CONTROL, "private, no-store".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{ascii}.zip\""),
            ),
        ],
        data,
    )
        .into_response())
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
    let sender = sender_of(&state, &env.user_id).await;
    let mut files = Vec::new();
    for d in load_docs(&state, &env.id).await? {
        let ver: Option<i32> = sqlx::query_scalar(
            "SELECT MAX(v.version) FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE d.id = $1 AND d.purged_at IS NULL",
        )
        .bind(&d.document_id)
        .fetch_one(&state.db)
        .await?;
        files.push(json!({ "position": d.position, "title": d.title, "version": ver, "available": ver.is_some() }));
    }
    let expired = env.status == "in_progress" && Utc::now() > env.expires_at;
    let my_turn = env.status == "in_progress" && !expired && me.status == "pending";
    let boxes = boxes_of(&me).unwrap_or_default();
    let to_sign = positions_of(&boxes);
    let done = signed_positions(&state, &me.id).await?;
    let t = doc_type(&env.doc_type);
    let available = files.iter().all(|f| f["available"] == json!(true));
    // Latest desktop job: the page polls this to know whether the app claimed it.
    let job: Option<(String, bool)> = sqlx::query_as(
        "SELECT id, launch_used_at IS NOT NULL FROM signing_jobs WHERE envelope_signer_id = $1 ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&me.id)
    .fetch_optional(&state.db)
    .await?;
    Ok(Json(json!({
        "envelope": {
            "title": env.title, "message": env.message,
            "status": if expired { "expired" } else { env.status.as_str() },
            "expiresAt": env.expires_at.to_rfc3339(), "completedAt": ts(env.completed_at),
            "docType": t.0, "docTypeLabel": t.1, "docNumber": env.doc_number,
            "verifyUrl": env.verify_code.as_deref().map(|c| verify_url(&state, c)),
            "signingMode": env.signing_mode,
            "sender": {
                "name": sender.display, "email": sender.email, "company": sender.company,
                "logoUrl": if sender.has_logo { Some(format!("/api/v1/sign/{token}/logo")) } else { None },
            },
        },
        "documents": files,
        "fileAvailable": available,
        "me": {
            "name": me.name, "email": me.email, "method": me.method, "status": me.status,
            "order": me.order_index, "myTurn": my_turn, "isCc": is_cc(&me),
            "org": me.org, "taxCode": me.tax_code, "jobTitle": me.job_title, "party": me.party,
            "boxes": serde_json::from_str::<Value>(&me.boxes_json).unwrap_or(Value::Array(vec![])),
            "docsToSign": to_sign, "docsSigned": done,
            "otpVerified": otp_fresh(&me),
            "signedAt": ts(me.signed_at),
            "job": job.map(|(id, claimed)| json!({ "id": id, "appOpened": claimed })),
        },
        "signers": signers.iter().filter(|s| !is_cc(s)).map(|s| json!({
            "order": s.order_index, "name": s.name, "org": s.org, "party": s.party, "method": s.method, "status": s.status,
            "signedAt": ts(s.signed_at), "isMe": s.id == me.id,
        })).collect::<Vec<_>>(),
    })))
}

async fn file_response(
    state: &AppState,
    env: &EnvRow,
    position: i32,
    download: bool,
) -> AppResult<Response> {
    let (doc_id, title): (String, Option<String>) = sqlx::query_as(
        "SELECT document_id, title FROM envelope_documents WHERE envelope_id = $1 AND position = $2",
    )
    .bind(&env.id)
    .bind(position)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Không có file này"))?;
    let (_, version, key) = latest_version(state, &doc_id).await?;
    let bytes = state.storage.read(&key).await?;
    let base = title.unwrap_or_else(|| env.title.clone());
    let safe: String = base
        .trim_end_matches(".pdf")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let safe = safe.trim_matches('-');
    let name = format!(
        "{}-v{version}.pdf",
        if safe.is_empty() { "van-ban" } else { safe }
    );
    let disp = if download {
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

pub async fn sign_file(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Query(q): Query<FileQuery>,
) -> AppResult<Response> {
    let (env, _) = by_token(&state, &token).await?;
    file_response(&state, &env, q.doc.unwrap_or(0), q.download.is_some()).await
}

fn ensure_turn(env: &EnvRow, s: &SignerRow) -> AppResult<()> {
    if env.status != "in_progress" || Utc::now() > env.expires_at {
        return Err(AppError::bad("Văn bản này đã kết thúc"));
    }
    match s.status.as_str() {
        "pending" => Ok(()),
        "signed" => Err(AppError::bad("Bạn đã ký văn bản này")),
        "declined" => Err(AppError::bad("Bạn đã từ chối ký văn bản này")),
        "cc" => Err(AppError::bad("Bạn chỉ nhận bản sao, không cần ký")),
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
            "Đã gửi mã quá nhiều lần. Liên hệ người gửi văn bản.",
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
        crate::mail::envelope_otp(&state.cfg, &s.email, &s.name, &code, &doc_label(&env)),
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
        Some((l, d)) if l.chars().count() > 2 => {
            format!("{}***@{d}", l.chars().take(2).collect::<String>())
        }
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

fn org_line(s: &SignerRow) -> Option<String> {
    let role = match (s.job_title.as_deref(), s.org.as_deref()) {
        (Some(t), Some(o)) => Some(format!("{t}, {o}")),
        (None, Some(o)) => Some(o.to_string()),
        (Some(t), None) => Some(t.to_string()),
        _ => None,
    };
    match (s.party.as_deref(), role) {
        (Some(p), Some(r)) => Some(format!("{p}: {r}")),
        (Some(p), None) => Some(format!("Đại diện {p}")),
        (None, r) => r,
    }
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
    let boxes = boxes_of(&s)?;
    let docs = load_docs(&state, &env.id).await?;

    // One signer at a time per document: lock it while the files are signed.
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
        return Err(AppError::bad("Văn bản đã thay đổi, tải lại trang"));
    }
    let now = Utc::now();
    let (ip, ua) = meta(&headers);
    let done = signed_positions(&state, &s.id).await?;
    let label = doc_label(&env);
    let mut signed_files = Vec::new();
    let mut last_ver = None;
    for pos in positions_of(&boxes) {
        if done.contains(&pos) {
            continue;
        }
        let d = docs
            .iter()
            .find(|d| d.position == pos)
            .ok_or_else(|| AppError::internal("envelope file missing"))?;
        let mine: Vec<Placement> = boxes
            .iter()
            .filter(|b| b.0 == pos)
            .map(|b| b.1.clone())
            .collect();
        let (_, _, key) = latest_version(&state, &d.document_id).await?;
        let pdf = state.storage.read(&key).await?;
        let signed = crate::esign::apply(
            &state,
            pdf,
            crate::esign::ESigner {
                name: &s.name,
                email: &s.email,
                org_line: org_line(&s),
                signature_png: png.clone(),
                boxes: &mine,
                signed_at: now,
                envelope_title: &label,
            },
        )
        .await?;
        let (ver_id, ver) = add_version(&state, &d.document_id, &signed).await?;
        sqlx::query(
            "INSERT INTO envelope_signer_docs (signer_id, position, version_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        )
        .bind(&s.id)
        .bind(pos)
        .bind(&ver_id)
        .execute(&mut *tx)
        .await?;
        signed_files.push(json!({ "file": d.title, "version": ver, "sha256": sha_hex(&signed) }));
        last_ver = Some(ver_id);
    }
    sqlx::query(
        "UPDATE envelope_signers SET status = 'signed', signed_at = $2, sign_ip = $3, sign_user_agent = $4, version_id = COALESCE($5, version_id) WHERE id = $1",
    )
    .bind(&s.id)
    .bind(now)
    .bind(&ip)
    .bind(&ua)
    .bind(&last_ver)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    event(
        &state,
        &env.id,
        Some(&s.id),
        "signed",
        json!({ "method": "electronic", "files": signed_files }),
        Some(&headers),
    )
    .await;
    after_signed(&state, &env, &s).await?;
    Ok(Json(json!({ "ok": true, "files": signed_files.len() })))
}

/// Tell the sender, then invite the next signer or finish.
async fn after_signed(state: &AppState, env: &EnvRow, s: &SignerRow) -> AppResult<()> {
    let sender = sender_of(state, &env.user_id).await;
    let remaining: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM envelope_signers WHERE envelope_id = $1 AND status NOT IN ('signed', 'cc')",
    )
    .bind(&env.id)
    .fetch_one(&state.db)
    .await?;
    if remaining > 0 {
        tell_sender(
            state,
            env,
            "document.signed",
            "in_progress",
            format!("{} đã ký", s.name),
            json!({ "signer": { "name": s.name, "email": s.email, "party": s.party, "method": s.method }, "remaining": remaining }),
        )
        .await;
    }
    if remaining > 0 && !sender.email.is_empty() && !s.email.eq_ignore_ascii_case(&sender.email) {
        crate::mail::send_background(
            state,
            crate::mail::envelope_progress(
                &state.cfg,
                &sender.email,
                &doc_label(env),
                &s.name,
                &sender_page(state, &env.id),
                &s.id,
            ),
        );
    }
    advance(state, &env.id).await
}

/// Desktop signing job for a token signer: the next of their files, newest version.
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
    let boxes = boxes_of(&s)?;
    let done = signed_positions(&state, &s.id).await?;
    let positions = positions_of(&boxes);
    let pos = *positions
        .iter()
        .find(|p| !done.contains(p))
        .ok_or_else(|| AppError::bad("Bạn đã ký hết các file"))?;
    let mine: Vec<Placement> = boxes
        .iter()
        .filter(|b| b.0 == pos)
        .map(|b| b.1.clone())
        .collect();
    let first = mine
        .first()
        .ok_or_else(|| AppError::bad("Người ký chưa có ô chữ ký"))?
        .clone();
    let doc_id: String = sqlx::query_scalar(
        "SELECT document_id FROM envelope_documents WHERE envelope_id = $1 AND position = $2",
    )
    .bind(&env.id)
    .bind(pos)
    .fetch_one(&state.db)
    .await?;
    // Signing at once: two tokens writing the same file would lose one signature.
    let busy: i64 = sqlx::query_scalar(
        r#"SELECT COUNT(*) FROM signing_jobs WHERE document_id = $1 AND envelope_signer_id IS NOT NULL
             AND envelope_signer_id <> $2 AND (status = 'COMPLETING' OR (status = 'READY' AND launch_used_at IS NOT NULL))
             AND created_at > NOW() - INTERVAL '3 minutes'"#,
    )
    .bind(&doc_id)
    .bind(&s.id)
    .fetch_one(&state.db)
    .await?;
    if busy > 0 {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            "FILE_BUSY",
            "Một bên khác đang ký file này. Đợi khoảng một phút rồi bấm ký lại.",
        ));
    }
    let (ver_id, _, _) = latest_version(&state, &doc_id).await?;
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
             template_json, seal_image_key, signature_image_key, signatures_json, initials_json,
             envelope_signer_id, envelope_doc_position
           ) VALUES ($1,$2,$3,'READY',$4,NULL,$5,$6,$7,$8,NULL,NULL,$9,$10,$11,$12)"#,
    )
    .bind(&job_id)
    .bind(&ver_id)
    .bind(&doc_id)
    .bind(first.to_json().to_string())
    .bind(&jti)
    .bind(&idem)
    .bind(expires_at)
    .bind(serde_json::to_string(&template).map_err(|e| AppError::bad(e.to_string()))?)
    .bind(to_json(std::slice::from_ref(&first)))
    .bind(to_json(&mine[1..]))
    .bind(&s.id)
    .bind(pos)
    .execute(&state.db)
    .await?;
    event(
        &state,
        &env.id,
        Some(&s.id),
        "job_started",
        json!({ "job": job_id, "file": pos }),
        Some(&headers),
    )
    .await;
    Ok(Json(json!({
        "jobId": job_id,
        "deepLink": deep_link(&launch),
        "expiresAt": expires_at.to_rfc3339(),
        "file": pos,
        "remaining": positions.iter().filter(|p| !done.contains(p)).count(),
    })))
}

/// DER bytes of the CMS in the last signature's /Contents.
fn last_signature_cms(pdf: &[u8]) -> Option<Vec<u8>> {
    let needle = b"/Contents";
    let mut best: Option<Vec<u8>> = None;
    let mut i = 0;
    while let Some(off) = pdf[i..].windows(needle.len()).position(|w| w == needle) {
        let mut j = i + off + needle.len();
        while j < pdf.len() && pdf[j].is_ascii_whitespace() {
            j += 1;
        }
        if j < pdf.len() && pdf[j] == b'<' {
            if let Some(end) = pdf[j + 1..].iter().position(|c| *c == b'>') {
                let hex_part: Vec<u8> = pdf[j + 1..j + 1 + end]
                    .iter()
                    .copied()
                    .filter(|c| c.is_ascii_hexdigit())
                    .collect();
                if hex_part.len() > 400 {
                    if let Ok(bytes) = hex::decode(&hex_part[..hex_part.len() / 2 * 2]) {
                        best = Some(bytes);
                    }
                }
            }
        }
        i = j.max(i + off + 1);
    }
    best
}

/// A token signer acting for an organisation must use a certificate of that
/// organisation: its tax code has to appear in the signing certificate.
/// Called by `jobs::complete` before the signed file is stored.
pub async fn check_job_certificate(state: &AppState, job_id: &str, pdf: &[u8]) -> AppResult<()> {
    let sid: Option<String> =
        sqlx::query_scalar("SELECT envelope_signer_id FROM signing_jobs WHERE id = $1")
            .bind(job_id)
            .fetch_one(&state.db)
            .await?;
    let Some(sid) = sid else { return Ok(()) };
    // The signature must sit on the newest file: if someone else signed meanwhile,
    // storing this one would drop theirs.
    let fresh: bool = sqlx::query_scalar(
        r#"SELECT j.document_version_id = (SELECT v.id FROM document_versions v WHERE v.document_id = j.document_id ORDER BY v.version DESC LIMIT 1)
           FROM signing_jobs j WHERE j.id = $1"#,
    )
    .bind(job_id)
    .fetch_one(&state.db)
    .await?;
    if !fresh {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            "VERSION_STALE",
            "Một bên khác vừa ký xong file này. Quay lại trang ký và bấm ký lại để ký trên bản mới nhất.",
        ));
    }
    let row: Option<(String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT envelope_id, tax_code, org FROM envelope_signers WHERE id = $1")
            .bind(&sid)
            .fetch_optional(&state.db)
            .await?;
    let Some((env_id, Some(tax), org)) = row else {
        return Ok(());
    };
    let cms = last_signature_cms(pdf).unwrap_or_default();
    let base = tax.split('-').next().unwrap_or(&tax).to_string();
    if cms.windows(base.len()).any(|w| w == base.as_bytes()) {
        return Ok(());
    }
    event(
        state,
        &env_id,
        Some(&sid),
        "cert_rejected",
        json!({ "taxCode": tax }),
        None,
    )
    .await;
    Err(AppError::coded(
        StatusCode::UNPROCESSABLE_ENTITY,
        "CERT_TAX_MISMATCH",
        format!(
            "Chứng thư số không thuộc MST {tax}{}. Hãy dùng đúng USB Token của tổ chức này.",
            org.map(|o| format!(" ({o})")).unwrap_or_default()
        ),
    ))
}

/// The file position a request job is signing, if it is one.
pub async fn job_position(state: &AppState, job_id: &str) -> AppResult<Option<(String, i32)>> {
    let r: Option<(Option<String>, Option<i32>)> = sqlx::query_as(
        "SELECT envelope_signer_id, envelope_doc_position FROM signing_jobs WHERE id = $1",
    )
    .bind(job_id)
    .fetch_optional(&state.db)
    .await?;
    Ok(r.and_then(|(s, p)| s.map(|s| (s, p.unwrap_or(0)))))
}

/// Called by `jobs::complete` when a desktop signature for a document is stored.
pub async fn on_digital_signed(
    state: &AppState,
    signer_id: &str,
    position: i32,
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
    if s.status != "pending" {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO envelope_signer_docs (signer_id, position, version_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
    )
    .bind(&s.id)
    .bind(position)
    .bind(version_id)
    .execute(&state.db)
    .await?;
    let cert = cert_meta.map(|m| {
        json!({
            "cn": m.get("subjectCN"), "org": m.get("subjectO"),
            "issuer": m.get("issuerCN"), "serial": m.get("serial"),
        })
    });
    let env = load_env(state, &s.envelope_id).await?;
    let done = signed_positions(state, &s.id).await?;
    let all = positions_of(&boxes_of(&s)?);
    let finished = all.iter().all(|p| done.contains(p));
    event(
        state,
        &env.id,
        Some(&s.id),
        if finished { "signed" } else { "signed_file" },
        json!({ "method": "digital", "file": position, "version": version, "sha256": sha256, "cert": cert }),
        None,
    )
    .await;
    if !finished {
        return Ok(());
    }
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
    let reason = clean(&body.reason, 500);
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
    tell_sender(
        &state,
        &env,
        "document.declined",
        "declined",
        format!("{} từ chối ký", s.name),
        json!({ "signer": { "name": s.name, "email": s.email, "party": s.party }, "reason": reason }),
    )
    .await;
    let sender = sender_of(&state, &env.user_id).await;
    if !sender.email.is_empty() {
        crate::mail::send_background(
            &state,
            crate::mail::envelope_declined(
                &state.cfg,
                &sender.email,
                &doc_label(&env),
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

async fn logo_response(state: &AppState, user_id: &str) -> AppResult<Response> {
    let key: Option<String> =
        sqlx::query_scalar("SELECT company_logo_key FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_optional(&state.db)
            .await?
            .flatten();
    let key = key.ok_or_else(|| AppError::not_found("Chưa có logo"))?;
    let bytes = state.storage.read(&key).await?;
    let ct = if key.ends_with(".png") {
        "image/png"
    } else {
        "image/jpeg"
    };
    Ok((
        [
            (header::CONTENT_TYPE, ct),
            (header::CACHE_CONTROL, "public, max-age=3600"),
        ],
        bytes,
    )
        .into_response())
}

pub async fn sign_logo(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> AppResult<Response> {
    let (env, _) = by_token(&state, &token).await?;
    logo_response(&state, &env.user_id).await
}

// ---------------------------------------------------------------------------
// Public verification (QR on the pages)
// ---------------------------------------------------------------------------

async fn by_code(state: &AppState, code: &str) -> AppResult<EnvRow> {
    let code: String = code
        .trim()
        .to_ascii_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(16)
        .collect();
    sqlx::query_as::<_, EnvRow>(&format!(
        "SELECT {ENV_COLS} FROM envelopes WHERE verify_code = $1"
    ))
    .bind(&code)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Không tìm thấy văn bản với mã xác minh này"))
}

pub async fn verify_view(
    State(state): State<AppState>,
    Path(code): Path<String>,
) -> AppResult<Json<Value>> {
    let env = by_code(&state, &code).await?;
    let t = doc_type(&env.doc_type);
    let sender = sender_of(&state, &env.user_id).await;
    let docs = load_docs(&state, &env.id).await?;
    let signers = load_signers(&state, &env.id).await?;
    let (parent, kids) = related(&state, &env).await?;
    let public = |e: &EnvRow| {
        let t = doc_type(&e.doc_type);
        json!({ "docNumber": e.doc_number, "title": e.title, "docTypeLabel": t.1, "status": e.status })
    };
    let vc = env.verify_code.clone().unwrap_or_default();
    Ok(Json(json!({
        "code": vc,
        "title": env.title,
        "docType": t.0, "docTypeLabel": t.1, "docNumber": env.doc_number,
        "status": env.status,
        "createdAt": env.created_at.to_rfc3339(), "completedAt": ts(env.completed_at),
        "effectiveDate": env.effective_date.map(|d| d.to_string()),
        "expiryDate": env.expiry_date.map(|d| d.to_string()),
        "sender": {
            "name": sender.display,
            "logoUrl": if sender.has_logo { Some(format!("/api/v1/xm/{vc}/logo")) } else { None },
        },
        "documents": docs.iter().map(|d| json!({ "position": d.position, "title": d.title,
            "originalSha256": d.original_sha256, "finalSha256": d.final_sha256 })).collect::<Vec<_>>(),
        "signers": signers.iter().filter(|s| !is_cc(s)).map(|s| json!({
            "order": s.order_index, "name": s.name, "org": s.org, "taxCode": s.tax_code, "party": s.party, "method": s.method,
            "status": s.status, "signedAt": ts(s.signed_at),
            "email": mask_email(&s.email),
        })).collect::<Vec<_>>(),
        "parent": parent.as_ref().map(public),
        "related": kids.iter().map(public).collect::<Vec<_>>(),
    })))
}

/// Upload a PDF to see whether it is the signed file, an earlier stage, or something else.
pub async fn verify_check(
    State(state): State<AppState>,
    Path(code): Path<String>,
    mut multipart: Multipart,
) -> AppResult<Json<Value>> {
    let env = by_code(&state, &code).await?;
    let mut bytes = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::bad(e.to_string()))?
    {
        if field.name() == Some("file") {
            let b = field
                .bytes()
                .await
                .map_err(|e| AppError::bad(e.to_string()))?;
            bytes = Some(b);
        }
    }
    let bytes = bytes.ok_or_else(|| AppError::bad("Chọn file PDF để đối chiếu"))?;
    let sha = sha_hex(&bytes);
    for d in load_docs(&state, &env.id).await? {
        if d.final_sha256.as_deref() == Some(sha.as_str()) {
            return Ok(Json(
                json!({ "result": "final", "file": d.title, "sha256": sha }),
            ));
        }
        let keys: Vec<(String, i32, String, Option<String>)> = sqlx::query_as(
            "SELECT id, version, storage_key, sha256 FROM document_versions WHERE document_id = $1 ORDER BY version DESC",
        )
        .bind(&d.document_id)
        .fetch_all(&state.db)
        .await?;
        let latest = keys.first().map(|k| k.1);
        for (ver_id, ver, key, known) in keys {
            // Hashes are kept in the database; a version is read from disk once at most.
            let ver_sha = match known {
                Some(h) => Some(h),
                None => match state.storage.read(&key).await {
                    Ok(b) => {
                        let h = sha_hex(&b);
                        let _ =
                            sqlx::query("UPDATE document_versions SET sha256 = $2 WHERE id = $1")
                                .bind(&ver_id)
                                .bind(&h)
                                .execute(&state.db)
                                .await;
                        Some(h)
                    }
                    Err(_) => None,
                },
            };
            {
                if ver_sha.as_deref() == Some(sha.as_str()) {
                    let result = if d.original_sha256.as_deref() == Some(sha.as_str()) {
                        "original"
                    } else if Some(ver) == latest && env.status == "completed" {
                        "final"
                    } else {
                        "intermediate"
                    };
                    return Ok(Json(
                        json!({ "result": result, "file": d.title, "version": ver, "sha256": sha }),
                    ));
                }
            }
        }
    }
    Ok(Json(json!({ "result": "none", "sha256": sha })))
}

pub async fn verify_logo(
    State(state): State<AppState>,
    Path(code): Path<String>,
) -> AppResult<Response> {
    let env = by_code(&state, &code).await?;
    logo_response(&state, &env.user_id).await
}

// ---------------------------------------------------------------------------
// Company branding (sender)
// ---------------------------------------------------------------------------

pub async fn branding_get(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    let (name, logo): (Option<String>, Option<String>) =
        sqlx::query_as("SELECT company_name, company_logo_key FROM users WHERE id = $1")
            .bind(&user.0.id)
            .fetch_one(&state.db)
            .await?;
    Ok(Json(
        json!({ "companyName": name, "hasLogo": logo.is_some() }),
    ))
}

pub async fn branding_logo(State(state): State<AppState>, user: AuthUser) -> AppResult<Response> {
    logo_response(&state, &user.0.id).await
}

/// multipart: companyName (text), logo (PNG/JPEG ≤ 512 KB, Pro only), removeLogo=1.
pub async fn branding_save(
    State(state): State<AppState>,
    user: AuthUser,
    mut multipart: Multipart,
) -> AppResult<Json<Value>> {
    let mut name: Option<String> = None;
    let mut logo: Option<Vec<u8>> = None;
    let mut remove = false;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::bad(e.to_string()))?
    {
        match field.name() {
            Some("companyName") => {
                name = Some(
                    field
                        .text()
                        .await
                        .map_err(|e| AppError::bad(e.to_string()))?,
                )
            }
            Some("removeLogo") => {
                remove = field
                    .text()
                    .await
                    .map(|t| t == "1" || t == "true")
                    .unwrap_or(false)
            }
            Some("logo") => {
                let b = field
                    .bytes()
                    .await
                    .map_err(|e| AppError::bad(e.to_string()))?;
                if !b.is_empty() {
                    logo = Some(b.to_vec());
                }
            }
            _ => {}
        }
    }
    if let Some(b) = &logo {
        let plan = crate::plans::limits(&state, &user.0.id).await?.plan;
        if plan == PLAN_FREE {
            return Err(AppError::coded(
                StatusCode::PAYMENT_REQUIRED,
                "PRO_ONLY",
                "Logo công ty dành cho gói Pro",
            ));
        }
        if b.len() > 512 * 1024 {
            return Err(AppError::bad("Logo tối đa 512 KB"));
        }
        if !(b.starts_with(b"\x89PNG\r\n\x1a\n") || b.starts_with(&[0xFF, 0xD8, 0xFF])) {
            return Err(AppError::bad("Logo phải là ảnh PNG hoặc JPG"));
        }
    }
    if let Some(n) = name {
        let n: String = n.trim().chars().take(160).collect();
        sqlx::query("UPDATE users SET company_name = $2 WHERE id = $1")
            .bind(&user.0.id)
            .bind(if n.is_empty() { None } else { Some(n) })
            .execute(&state.db)
            .await?;
    }
    if remove {
        sqlx::query("UPDATE users SET company_logo_key = NULL WHERE id = $1")
            .bind(&user.0.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(b) = logo {
        let ext = if b.starts_with(b"\x89PNG\r\n\x1a\n") {
            "png"
        } else {
            "jpg"
        };
        let key = format!(
            "branding/{}/logo-{}.{ext}",
            user.0.id,
            Utc::now().timestamp()
        );
        state.storage.upload(&key, &b).await?;
        sqlx::query("UPDATE users SET company_logo_key = $2 WHERE id = $1")
            .bind(&user.0.id)
            .bind(&key)
            .execute(&state.db)
            .await?;
    }
    branding_get(State(state), user).await
}

// ---------------------------------------------------------------------------
// Hourly: reminders, expiry, contract expiry notices
// ---------------------------------------------------------------------------

pub async fn housekeeping(state: &AppState) -> anyhow::Result<(usize, usize)> {
    let expired: Vec<EnvRow> = sqlx::query_as(&format!(
        "UPDATE envelopes SET status = 'expired', updated_at = NOW() WHERE status = 'in_progress' AND expires_at < NOW() RETURNING {ENV_COLS}"
    ))
    .fetch_all(&state.db)
    .await?;
    for env in &expired {
        event(state, &env.id, None, "expired", Value::Null, None).await;
        tell_sender(
            state,
            env,
            "document.expired",
            "expired",
            "Văn bản hết hạn ký".into(),
            json!({}),
        )
        .await;
        let sender = sender_of(state, &env.user_id).await;
        if !sender.email.is_empty() {
            crate::mail::send_background(
                state,
                crate::mail::envelope_stopped(
                    &state.cfg,
                    &sender.email,
                    &sender.display,
                    &doc_label(env),
                    &sender.display,
                    true,
                    &env.id,
                ),
            );
        }
    }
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
    // Contracts reaching their expiry date: notices 30 and 7 days before.
    let expiring: Vec<EnvRow> = sqlx::query_as(&format!(
        r#"SELECT {ENV_COLS} FROM envelopes
           WHERE status = 'completed' AND expiry_date IS NOT NULL AND expiry_date >= CURRENT_DATE
             AND reminder_muted_at IS NULL
             AND ((expiry_notice_stage IS NULL AND expiry_date <= CURRENT_DATE + 30)
                  OR (expiry_notice_stage = '30' AND expiry_date <= CURRENT_DATE + 7))
           LIMIT 200"#
    ))
    .fetch_all(&state.db)
    .await?;
    for env in &expiring {
        let Some(exp) = env.expiry_date else { continue };
        let days = (exp - Utc::now().date_naive()).num_days();
        let stage = if days <= 7 { "7" } else { "30" };
        let sender = sender_of(state, &env.user_id).await;
        if !sender.email.is_empty() {
            crate::mail::send_background(
                state,
                crate::mail::contract_expiring(
                    &state.cfg,
                    &sender.email,
                    sender.name.as_deref(),
                    &doc_label(env),
                    &exp.format("%d/%m/%Y").to_string(),
                    days,
                    &sender_page(state, &env.id),
                    &mute_url(state, env),
                    &mute_url(state, env),
                    &format!("{}-{stage}", env.id),
                ),
            );
        }
        event(
            state,
            &env.id,
            None,
            "expiry_notice",
            json!({ "days": days }),
            None,
        )
        .await;
        sqlx::query("UPDATE envelopes SET expiry_notice_stage = $2 WHERE id = $1")
            .bind(&env.id)
            .bind(stage)
            .execute(&state.db)
            .await?;
    }
    Ok((expired.len(), due.len()))
}

// ---------------------------------------------------------------------------
// Expiry reminders: on/off per document, and the one-click links in the email
// ---------------------------------------------------------------------------

/// Only the document's owner may switch its reminders (accounts have no
/// organisation yet; when they do, widen this check).
async fn manageable(state: &AppState, user: &AuthUser, id: &str) -> AppResult<EnvRow> {
    owned(state, user, id).await
}

async fn set_muted(
    state: &AppState,
    env: &EnvRow,
    muted: bool,
    via: &str,
    headers: Option<&HeaderMap>,
) -> AppResult<()> {
    let changed = sqlx::query(if muted {
        "UPDATE envelopes SET reminder_muted_at = NOW() WHERE id = $1 AND reminder_muted_at IS NULL"
    } else {
        "UPDATE envelopes SET reminder_muted_at = NULL WHERE id = $1 AND reminder_muted_at IS NOT NULL"
    })
    .bind(&env.id)
    .execute(&state.db)
    .await?
    .rows_affected();
    if changed > 0 {
        let name = if muted {
            "reminder_muted"
        } else {
            "reminder_unmuted"
        };
        event(state, &env.id, None, name, json!({ "via": via }), headers).await;
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct ReminderBody {
    pub muted: bool,
}

/// `PATCH /envelopes/{id}/reminder` `{ "muted": true|false }`.
pub async fn set_reminder(
    State(state): State<AppState>,
    user: AuthUser,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<ReminderBody>,
) -> AppResult<Json<Value>> {
    let env = manageable(&state, &user, &id).await?;
    set_muted(&state, &env, body.muted, "app", Some(&headers)).await?;
    let env = load_env(&state, &id).await?;
    Ok(Json(detail_json(&state, &env).await?))
}

#[derive(Deserialize)]
pub struct ExpiryBody {
    /// New "hiệu lực đến" date; null or absent clears it (no reminders then).
    #[serde(rename = "expiryDate", default)]
    pub expiry_date: Option<NaiveDate>,
}

/// `PATCH /envelopes/{id}/expiry` `{ "expiryDate": "2027-01-31" | null }`.
pub async fn set_expiry(
    State(state): State<AppState>,
    user: AuthUser,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<ExpiryBody>,
) -> AppResult<Json<Value>> {
    let env = manageable(&state, &user, &id).await?;
    if body.expiry_date.is_some() && !is_contract(&env.doc_type) {
        return Err(AppError::bad(
            "Chỉ hợp đồng và phụ lục có ngày hết hiệu lực",
        ));
    }
    if let (Some(a), Some(b)) = (env.effective_date, body.expiry_date) {
        if b < a {
            return Err(AppError::bad("Ngày hết hiệu lực phải sau ngày có hiệu lực"));
        }
    }
    if body.expiry_date != env.expiry_date {
        // A new date starts the 30/7-day reminders over.
        sqlx::query("UPDATE envelopes SET expiry_date = $2, expiry_notice_stage = NULL, updated_at = NOW() WHERE id = $1")
            .bind(&env.id)
            .bind(body.expiry_date)
            .execute(&state.db)
            .await?;
        event(
            &state,
            &env.id,
            None,
            "expiry_changed",
            json!({ "from": env.expiry_date.map(|d| d.to_string()), "to": body.expiry_date.map(|d| d.to_string()) }),
            Some(&headers),
        )
        .await;
    }
    let env = load_env(&state, &id).await?;
    Ok(Json(detail_json(&state, &env).await?))
}

fn reminder_token(state: &AppState, purpose: &str, env: &EnvRow) -> String {
    let exp = (Utc::now() + Duration::days(REMINDER_LINK_DAYS)).timestamp();
    reminder_link_token(&state.cfg.jwt_secret, purpose, &env.id, &env.user_id, exp)
}

/// A fresh single-use "Tắt nhắc" link (each call has its own nonce).
fn mute_url(state: &AppState, env: &EnvRow) -> String {
    format!(
        "{}/tat-nhac?t={}",
        state.cfg.api_base(),
        reminder_token(state, "mute", env)
    )
}

/// Checks a reminder link and spends it. Errors are (HTTP status, message).
async fn use_reminder_link(
    state: &AppState,
    purpose: &str,
    token: Option<&str>,
) -> Result<EnvRow, (StatusCode, &'static str)> {
    const INVALID: (StatusCode, &str) = (StatusCode::BAD_REQUEST, "Liên kết không hợp lệ");
    let token = token.unwrap_or_default();
    let link = reminder_link_check(
        &state.cfg.jwt_secret,
        purpose,
        token,
        Utc::now().timestamp(),
    )
    .map_err(|e| match e {
        ReminderLinkError::Invalid => INVALID,
        ReminderLinkError::Expired => (StatusCode::GONE, "Liên kết đã hết hạn"),
    })?;
    let env = load_env(state, &link.env_id).await.map_err(|_| INVALID)?;
    // Bound to the recipient: the owner the email went to.
    if env.user_id != link.user_id {
        return Err(INVALID);
    }
    let fresh =
        sqlx::query("INSERT INTO reminder_link_uses (nonce) VALUES ($1) ON CONFLICT DO NOTHING")
            .bind(&link.nonce)
            .execute(&state.db)
            .await
            .map_err(|_| {
                (
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Hệ thống đang bận, thử lại sau",
                )
            })?
            .rows_affected();
    if fresh == 0 {
        return Err((StatusCode::GONE, "Liên kết đã được dùng"));
    }
    Ok(env)
}

fn reminder_page(status: StatusCode, heading: &str, body: &str) -> Response {
    let html = format!(
        r#"<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>{h} · PDFSign</title></head>
<body style="margin:0;background:#f1f5f9;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a">
<main style="max-width:440px;margin:12vh auto 0;padding:0 16px"><div style="background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px">
<h1 style="margin:0 0 10px;font-size:22px">{h}</h1>{body}
</div><p style="margin:16px 4px;font-size:13px"><a href="/" style="color:#64748b">PDFSign</a></p></main></body></html>"#,
        h = crate::mail::esc(heading),
    );
    (
        status,
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        html,
    )
        .into_response()
}

fn doc_line(env: &EnvRow) -> String {
    format!(
        r#"<p style="margin:0 0 18px;color:#334155">{}</p>"#,
        crate::mail::esc(&doc_label(env))
    )
}

#[derive(Deserialize)]
pub struct LinkQuery {
    pub t: Option<String>,
}

async fn mute_by_link(state: &AppState, token: Option<&str>) -> Response {
    let env = match use_reminder_link(state, "mute", token).await {
        Ok(e) => e,
        Err((code, msg)) => return reminder_page(code, msg, ""),
    };
    if let Err(e) = set_muted(state, &env, true, "email", None).await {
        tracing::error!(error = %e.message, "mute by link failed");
        return reminder_page(
            StatusCode::SERVICE_UNAVAILABLE,
            "Hệ thống đang bận, thử lại sau",
            "",
        );
    }
    let again = reminder_token(state, "unmute", &env);
    reminder_page(
        StatusCode::OK,
        "Đã tắt nhắc",
        &format!(
            r#"{}<form method="post" action="/tat-nhac/bat-lai"><input type="hidden" name="t" value="{}"><button type="submit" style="font:inherit;font-weight:600;background:#e11d48;color:#fff;border:0;border-radius:10px;padding:10px 18px;cursor:pointer">Bật lại</button></form>"#,
            doc_line(&env),
            crate::mail::esc(&again)
        ),
    )
}

/// `GET /tat-nhac?t=` — the "Tắt nhắc cho hợp đồng này" link: mutes at once, no sign-in.
pub async fn mute_link(State(state): State<AppState>, Query(q): Query<LinkQuery>) -> Response {
    mute_by_link(&state, q.t.as_deref()).await
}

/// `POST /tat-nhac?t=` — RFC 8058 one-click unsubscribe (List-Unsubscribe-Post).
pub async fn mute_link_post(State(state): State<AppState>, Query(q): Query<LinkQuery>) -> Response {
    mute_by_link(&state, q.t.as_deref()).await
}

#[derive(Deserialize)]
pub struct UnmuteForm {
    pub t: Option<String>,
}

/// `POST /tat-nhac/bat-lai` — the "Bật lại" button on the result page.
pub async fn unmute_link(State(state): State<AppState>, Form(f): Form<UnmuteForm>) -> Response {
    let env = match use_reminder_link(&state, "unmute", f.t.as_deref()).await {
        Ok(e) => e,
        Err((code, msg)) => return reminder_page(code, msg, ""),
    };
    if let Err(e) = set_muted(&state, &env, false, "email", None).await {
        tracing::error!(error = %e.message, "unmute by link failed");
        return reminder_page(
            StatusCode::SERVICE_UNAVAILABLE,
            "Hệ thống đang bận, thử lại sau",
            "",
        );
    }
    reminder_page(StatusCode::OK, "Đã bật lại nhắc", &doc_line(&env))
}
