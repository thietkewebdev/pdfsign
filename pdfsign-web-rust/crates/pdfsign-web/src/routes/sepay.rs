//! Automatic payment by VietQR bank transfer, confirmed by SePay's webhook.
//!
//! 1. A signed-in user opens checkout → we create (or reuse) an order with a
//!    unique payment code, e.g. `PDS7K3QXA`, and show a VietQR whose transfer
//!    content is that code.
//! 2. SePay sees the transfer land in the bank account and POSTs it to
//!    `/api/v1/billing/sepay/webhook`. We store every transfer (deduped on
//!    SePay's id), find the code, check the amount, record the payment and
//!    extend the plan — all in one transaction.
//! 3. The checkout screen polls the order and shows success.
//!
//! Anything that cannot be matched safely (no code, short payment, order
//! already paid) is kept for an admin to resolve from the admin panel.
//!
//! The bank account may also take money for other businesses: SePay reports
//! every transfer into it. A transfer with no PDFSign code and an amount that
//! is not a PDFSign price is stored as `foreign` and kept out of the admin queue.

use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::payments::{apply_in_tx, price_for, send_receipt, NewPayment};
use crate::plans::{plan_by_id, PLAN_FREE};
use crate::routes::admin::{audit, require_admin, Actor};
use crate::state::AppState;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use axum_extra::extract::cookie::CookieJar;
use chrono::{DateTime, Duration, Utc};
use hmac::{Hmac, Mac};
use rand::Rng;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Sha256;
use subtle::ConstantTimeEq;

/// How long a checkout order (and its QR) stays open.
const ORDER_TTL_HOURS: i64 = 24;
/// Characters of the random part of a payment code (no 0/O/1/I to avoid misreading).
const CODE_ALPHABET: &[u8] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const CODE_LEN: usize = 6;
/// HMAC timestamp tolerance, per SePay's docs.
const HMAC_SKEW_SECS: i64 = 300;

fn new_code(prefix: &str) -> String {
    let mut rng = rand::rngs::OsRng;
    let tail: String = (0..CODE_LEN)
        .map(|_| CODE_ALPHABET[rng.gen_range(0..CODE_ALPHABET.len())] as char)
        .collect();
    format!("{prefix}{tail}")
}

fn qr_url(state: &AppState, amount: i64, code: &str) -> String {
    let cfg = &state.cfg;
    let mut u = url::Url::parse("https://qr.sepay.vn/img").expect("static url");
    u.query_pairs_mut()
        .append_pair("acc", cfg.sepay_bank_account.as_deref().unwrap_or_default())
        .append_pair("bank", cfg.sepay_bank_code.as_deref().unwrap_or_default())
        .append_pair("amount", &amount.to_string())
        .append_pair("des", code)
        .append_pair("template", "compact");
    u.to_string()
}

type OrderRow = (
    String,                // id
    String,                // code
    String,                // plan
    String,                // plan_period
    i32,                   // months
    i64,                   // amount_vnd
    String,                // status
    DateTime<Utc>,         // created_at
    DateTime<Utc>,         // expires_at
    Option<DateTime<Utc>>, // paid_at
);

const ORDER_COLS: &str =
    "id, code, plan, plan_period, months, amount_vnd, status, created_at, expires_at, paid_at";

fn order_json(state: &AppState, o: &OrderRow) -> Value {
    let plan_name = crate::plans::plan_name(&o.2);
    let cfg = &state.cfg;
    json!({
        "id": o.0,
        "code": o.1,
        "plan": o.2,
        "planName": plan_name,
        "planPeriod": o.3,
        "months": o.4,
        "amountVnd": o.5,
        "status": o.6,
        "createdAt": o.7.to_rfc3339(),
        "expiresAt": o.8.to_rfc3339(),
        "paidAt": o.9.map(|t| t.to_rfc3339()),
        "qrUrl": qr_url(state, o.5, &o.1),
        "bank": {
            "code": cfg.sepay_bank_code,
            "account": cfg.sepay_bank_account,
            "accountName": cfg.sepay_account_name,
        },
    })
}

// ---------- Checkout (signed-in user) ----------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutBody {
    pub plan: String,
    pub plan_period: String,
}

pub async fn checkout(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CheckoutBody>,
) -> AppResult<Json<Value>> {
    if !state.cfg.sepay_enabled() {
        return Err(AppError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "Thanh toán tự động chưa bật, vui lòng liên hệ để nâng cấp",
        ));
    }
    let def = plan_by_id(&body.plan)
        .filter(|d| d.id != PLAN_FREE)
        .ok_or_else(|| AppError::bad("Chọn gói trả phí"))?;
    let period = body.plan_period.to_ascii_lowercase();
    let (months, amount) = price_for(def, &period)
        .ok_or_else(|| AppError::bad("Gói này không thanh toán trực tuyến, vui lòng liên hệ"))?;
    let uid = &user.0.id;

    // Reuse an open order for the same plan so a reload does not mint a new code.
    let existing: Option<OrderRow> = sqlx::query_as(&format!(
        r#"SELECT {ORDER_COLS} FROM payment_orders
           WHERE user_id = $1 AND plan = $2 AND plan_period = $3 AND amount_vnd = $4
             AND status = 'pending' AND expires_at > NOW() + INTERVAL '30 minutes'
           ORDER BY created_at DESC LIMIT 1"#
    ))
    .bind(uid)
    .bind(def.id)
    .bind(&period)
    .bind(amount)
    .fetch_optional(&state.db)
    .await?;
    if let Some(o) = existing {
        return Ok(Json(json!({ "order": order_json(&state, &o) })));
    }

    // At most a handful of open orders per user (stops code farming).
    let open: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM payment_orders WHERE user_id = $1 AND status = 'pending' AND expires_at > NOW()",
    )
    .bind(uid)
    .fetch_one(&state.db)
    .await?;
    if open >= 5 {
        sqlx::query(
            r#"UPDATE payment_orders SET status = 'cancelled'
               WHERE id IN (SELECT id FROM payment_orders WHERE user_id = $1 AND status = 'pending'
                            ORDER BY created_at ASC LIMIT 1)"#,
        )
        .bind(uid)
        .execute(&state.db)
        .await?;
    }

    let expires = Utc::now() + Duration::hours(ORDER_TTL_HOURS);
    for _ in 0..6 {
        let id = crate::crypto::generate_id("ord_");
        let code = new_code(&state.cfg.sepay_code_prefix);
        let row: Option<OrderRow> = sqlx::query_as(&format!(
            r#"INSERT INTO payment_orders (id, code, user_id, plan, plan_period, months, amount_vnd, expires_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
               ON CONFLICT (code) DO NOTHING
               RETURNING {ORDER_COLS}"#
        ))
        .bind(&id)
        .bind(&code)
        .bind(uid)
        .bind(def.id)
        .bind(&period)
        .bind(months as i32)
        .bind(amount)
        .bind(expires)
        .fetch_optional(&state.db)
        .await?;
        if let Some(o) = row {
            return Ok(Json(json!({ "order": order_json(&state, &o) })));
        }
    }
    Err(AppError::internal("Không tạo được mã thanh toán, thử lại"))
}

pub async fn order_status(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let o: OrderRow = sqlx::query_as(&format!(
        "SELECT {ORDER_COLS} FROM payment_orders WHERE id = $1 AND user_id = $2"
    ))
    .bind(&id)
    .bind(&user.0.id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Không tìm thấy đơn"))?;
    let mut v = order_json(&state, &o);
    if o.6 == "paid" {
        let exp: Option<DateTime<Utc>> =
            sqlx::query_scalar("SELECT plan_expires_at FROM users WHERE id = $1")
                .bind(&user.0.id)
                .fetch_one(&state.db)
                .await?;
        v["planExpiresAt"] = json!(exp.map(|t| t.to_rfc3339()));
    }
    Ok(Json(json!({ "order": v })))
}

// ---------- Webhook (SePay → us) ----------

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct SepayTx {
    id: Value,
    gateway: Option<String>,
    transaction_date: Option<String>,
    account_number: Option<String>,
    sub_account: Option<String>,
    code: Option<String>,
    content: Option<String>,
    transfer_type: Option<String>,
    transfer_amount: Option<Value>,
    reference_code: Option<String>,
    description: Option<String>,
}

fn ok_body() -> Response {
    (StatusCode::OK, Json(json!({ "success": true }))).into_response()
}

fn deny(status: StatusCode, msg: &str) -> Response {
    (status, Json(json!({ "success": false, "message": msg }))).into_response()
}

fn ct_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}

/// Accept `Authorization: Apikey <key>` or a valid `X-SePay-Signature` HMAC.
fn authorized(state: &AppState, headers: &HeaderMap, raw: &[u8]) -> bool {
    let cfg = &state.cfg;
    if let Some(secret) = &cfg.sepay_hmac_secret {
        let sig = headers
            .get("x-sepay-signature")
            .and_then(|v| v.to_str().ok());
        let ts = headers
            .get("x-sepay-timestamp")
            .and_then(|v| v.to_str().ok());
        if let (Some(sig), Some(ts)) = (sig, ts) {
            let fresh = ts
                .trim()
                .parse::<i64>()
                .map(|t| (Utc::now().timestamp() - t).abs() <= HMAC_SKEW_SECS)
                .unwrap_or(false);
            if fresh {
                if let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(secret.as_bytes()) {
                    mac.update(ts.trim().as_bytes());
                    mac.update(b".");
                    mac.update(raw);
                    let expected = hex::encode(mac.finalize().into_bytes());
                    let given = sig.trim().strip_prefix("sha256=").unwrap_or(sig.trim());
                    if ct_eq(&given.to_ascii_lowercase(), &expected) {
                        return true;
                    }
                }
            }
        }
    }
    if let Some(key) = &cfg.sepay_webhook_key {
        if let Some(h) = headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
        {
            let h = h.trim();
            let given = ["Apikey ", "ApiKey ", "apikey ", "APIKEY "]
                .iter()
                .find_map(|p| h.strip_prefix(p))
                .unwrap_or("");
            if !given.is_empty() && ct_eq(given.trim(), key) {
                return true;
            }
        }
    }
    false
}

fn digits(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_uppercase()
}

/// Find candidate payment codes (`PREFIX` + 6 chars) in SePay's `code` field
/// and the transfer content. Banks often strip spaces or glue words together,
/// so we scan the uppercased text rather than splitting on words.
fn find_codes(prefix: &str, code: Option<&str>, texts: &[Option<&str>]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push = |c: String| {
        if !out.contains(&c) {
            out.push(c);
        }
    };
    if let Some(c) = code {
        let c = digits(c);
        if c.starts_with(prefix) && c.len() == prefix.len() + CODE_LEN {
            push(c);
        }
    }
    for t in texts.iter().flatten() {
        let up: Vec<char> = t.to_ascii_uppercase().chars().collect();
        let pre: Vec<char> = prefix.chars().collect();
        let mut i = 0;
        while i + pre.len() + CODE_LEN <= up.len() {
            if up[i..i + pre.len()] == pre[..] {
                let tail: String = up[i + pre.len()..i + pre.len() + CODE_LEN].iter().collect();
                if tail.chars().all(|c| CODE_ALPHABET.contains(&(c as u8))) {
                    push(format!("{prefix}{tail}"));
                }
            }
            i += 1;
        }
    }
    out
}

/// Every amount a PDFSign plan can cost (monthly and yearly).
fn plan_prices() -> Vec<i64> {
    crate::plans::all_plans()
        .iter()
        .flat_map(|p| [p.monthly_vnd, p.yearly_vnd])
        .flatten()
        .filter(|v| *v > 0)
        .collect()
}

/// A transfer without a PDFSign code at an amount no PDFSign plan costs: money for another
/// business on the same bank account. Overpaying slightly still counts as ours.
fn looks_foreign(codes: &[String], amount: i64) -> bool {
    codes.is_empty()
        && !plan_prices()
            .iter()
            .any(|p| amount >= *p && amount <= p + p / 10)
}

/// Move transfers stored as "no code" before `foreign` existed out of the admin queue.
pub async fn reclassify_foreign(state: &AppState) {
    let prices = plan_prices();
    let res = sqlx::query(
        r#"UPDATE bank_transactions t
           SET status = 'foreign', note = 'Không phải giao dịch PDFSign (không có mã, số tiền không khớp gói)'
           WHERE t.status = 'unmatched' AND t.code IS NULL AND t.order_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM unnest($1::bigint[]) p WHERE t.amount_vnd BETWEEN p AND p + p / 10)"#,
    )
    .bind(&prices)
    .execute(&state.db)
    .await;
    match res {
        Ok(r) if r.rows_affected() > 0 => {
            tracing::info!(
                moved = r.rows_affected(),
                "bank transfers marked as not PDFSign"
            )
        }
        Ok(_) => {}
        Err(e) => tracing::warn!(error = %e, "reclassify foreign transfers failed"),
    }
}

fn as_i64(v: &Option<Value>) -> i64 {
    match v {
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f as i64))
            .unwrap_or(0),
        Some(Value::String(s)) => s.trim().replace([',', '.'], "").parse().unwrap_or(0),
        _ => 0,
    }
}

fn id_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

pub async fn webhook(State(state): State<AppState>, headers: HeaderMap, raw: Bytes) -> Response {
    if state.cfg.sepay_webhook_key.is_none() && state.cfg.sepay_hmac_secret.is_none() {
        return deny(StatusCode::NOT_FOUND, "not configured");
    }
    if !authorized(&state, &headers, &raw) {
        tracing::warn!(ip = %crate::guest::client_ip(&headers), "sepay webhook: bad credentials");
        return deny(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    let tx: SepayTx = match serde_json::from_slice(&raw) {
        Ok(t) => t,
        Err(e) => {
            tracing::warn!(error = %e, "sepay webhook: invalid JSON");
            return deny(StatusCode::BAD_REQUEST, "invalid payload");
        }
    };
    let provider_id = id_string(&tx.id);
    if provider_id.is_empty() {
        return deny(StatusCode::BAD_REQUEST, "missing id");
    }
    match process(&state, &tx, &provider_id, &raw).await {
        Ok(()) => ok_body(),
        Err(e) => {
            // Non-success makes SePay retry later; the unique id keeps it safe.
            tracing::error!(error = %e.message, provider_id, "sepay webhook processing failed");
            deny(StatusCode::INTERNAL_SERVER_ERROR, "retry")
        }
    }
}

async fn process(state: &AppState, t: &SepayTx, provider_id: &str, raw: &[u8]) -> AppResult<()> {
    let cfg = &state.cfg;
    let amount = as_i64(&t.transfer_amount);
    let incoming = t
        .transfer_type
        .as_deref()
        .map(str::to_ascii_lowercase)
        .as_deref()
        == Some("in");
    let our_acc = cfg
        .sepay_bank_account
        .as_deref()
        .map(digits)
        .unwrap_or_default();
    let acc_ok = our_acc.is_empty()
        || t.account_number.as_deref().map(digits).as_deref() == Some(our_acc.as_str())
        || t.sub_account.as_deref().map(digits).as_deref() == Some(our_acc.as_str());
    let codes = find_codes(
        &cfg.sepay_code_prefix,
        t.code.as_deref(),
        &[t.content.as_deref(), t.description.as_deref()],
    );
    let raw_text = String::from_utf8_lossy(raw)
        .chars()
        .take(20_000)
        .collect::<String>();

    let mut db = state.db.begin().await?;
    let row_id: Option<i64> = sqlx::query_scalar(
        r#"INSERT INTO bank_transactions
             (provider, provider_tx_id, gateway, account_number, transfer_type, amount_vnd, content, code,
              reference_code, transaction_date, raw, status)
           VALUES ('sepay', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'received')
           ON CONFLICT (provider, provider_tx_id) DO NOTHING
           RETURNING id"#,
    )
    .bind(provider_id)
    .bind(&t.gateway)
    .bind(&t.account_number)
    .bind(&t.transfer_type)
    .bind(amount)
    .bind(t.content.as_deref().map(|s| s.chars().take(1000).collect::<String>()))
    .bind(codes.first())
    .bind(&t.reference_code)
    .bind(&t.transaction_date)
    .bind(&raw_text)
    .fetch_optional(&mut *db)
    .await?;
    let Some(row_id) = row_id else {
        // Retry of a transfer we already handled.
        db.commit().await?;
        return Ok(());
    };

    let set_status = |status: &'static str,
                      order: Option<String>,
                      payment: Option<String>,
                      note: Option<String>| {
        sqlx::query(
            "UPDATE bank_transactions SET status = $2, order_id = $3, payment_id = $4, note = $5 WHERE id = $1",
        )
        .bind(row_id)
        .bind(status)
        .bind(order)
        .bind(payment)
        .bind(note)
    };

    if !incoming {
        set_status("outgoing", None, None, None)
            .execute(&mut *db)
            .await?;
        db.commit().await?;
        return Ok(());
    }
    if !acc_ok {
        set_status(
            "wrong_account",
            None,
            None,
            Some("Tài khoản nhận không khớp cấu hình".into()),
        )
        .execute(&mut *db)
        .await?;
        db.commit().await?;
        return Ok(());
    }

    if looks_foreign(&codes, amount) {
        set_status(
            "foreign",
            None,
            None,
            Some("Không phải giao dịch PDFSign (không có mã, số tiền không khớp gói)".into()),
        )
        .execute(&mut *db)
        .await?;
        db.commit().await?;
        return Ok(());
    }

    // First code that names a real order wins.
    type Ord = (String, String, String, String, i32, i64, String);
    let mut order: Option<Ord> = None;
    for c in &codes {
        let o: Option<Ord> = sqlx::query_as(
            "SELECT id, code, user_id, plan, months, amount_vnd, status FROM payment_orders WHERE code = $1 FOR UPDATE",
        )
        .bind(c)
        .fetch_optional(&mut *db)
        .await?;
        if o.is_some() {
            order = o;
            break;
        }
    }
    let Some((order_id, code, user_id, plan_id, months, order_amount, order_status)) = order else {
        let note = match codes.first() {
            Some(c) => format!("Có mã {c} nhưng không có đơn nào mang mã này"),
            None => "Đúng số tiền gói nhưng nội dung không có mã đơn".into(),
        };
        set_status("unmatched", None, None, Some(note))
            .execute(&mut *db)
            .await?;
        db.commit().await?;
        return Ok(());
    };
    if order_status == "paid" {
        set_status(
            "duplicate_order",
            Some(order_id),
            None,
            Some(format!("Đơn {code} đã thanh toán trước đó")),
        )
        .execute(&mut *db)
        .await?;
        db.commit().await?;
        return Ok(());
    }
    if amount < order_amount {
        set_status(
            "underpaid",
            Some(order_id),
            None,
            Some(format!("Chuyển {amount}đ, đơn cần {order_amount}đ")),
        )
        .execute(&mut *db)
        .await?;
        db.commit().await?;
        return Ok(());
    }
    let def = plan_by_id(&plan_id).ok_or_else(|| AppError::internal("plan of order is unknown"))?;
    let period: String = sqlx::query_scalar("SELECT plan_period FROM payment_orders WHERE id = $1")
        .bind(&order_id)
        .fetch_one(&mut *db)
        .await?;
    let reference = t
        .reference_code
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("SePay #{provider_id}"));
    let mut note = format!("Đơn {code}");
    if amount > order_amount {
        note.push_str(&format!(" (chuyển thừa {}đ)", amount - order_amount));
    }
    let applied = apply_in_tx(
        &mut db,
        NewPayment {
            user_id: &user_id,
            plan: def,
            period: &period,
            months: months.max(1) as u32,
            amount_vnd: amount,
            method: "sepay",
            reference: Some(reference.chars().take(120).collect()),
            note: Some(note.clone()),
            paid_at: None,
            created_by: "sepay",
        },
    )
    .await?;
    sqlx::query(
        "UPDATE payment_orders SET status = 'paid', paid_at = NOW(), payment_id = $2 WHERE id = $1",
    )
    .bind(&order_id)
    .bind(&applied.payment_id)
    .execute(&mut *db)
    .await?;
    set_status(
        "matched",
        Some(order_id.clone()),
        Some(applied.payment_id.clone()),
        Some(note),
    )
    .execute(&mut *db)
    .await?;
    db.commit().await?;

    send_receipt(state, &applied);
    audit(
        state,
        &Actor::system("sepay"),
        "payment.auto",
        "user",
        &user_id,
        &applied.email,
        json!({ "paymentId": applied.payment_id, "orderId": order_id, "code": code, "amountVnd": amount,
                "plan": def.id, "months": months, "expiresAt": applied.expires_at.to_rfc3339(), "sepayId": provider_id }),
    )
    .await;
    tracing::info!(order = %order_id, payment = %applied.payment_id, "sepay payment activated");
    Ok(())
}

/// Close orders whose QR window has passed (called from the hourly loop).
/// A late transfer with the code is still honoured by the webhook.
pub async fn expire_orders(state: &AppState) {
    if let Err(e) = sqlx::query(
        "UPDATE payment_orders SET status = 'expired' WHERE status = 'pending' AND expires_at < NOW()",
    )
    .execute(&state.db)
    .await
    {
        tracing::warn!(error = %e, "expire payment orders failed");
    }
}

// ---------- Admin: transfers that need a human ----------

#[derive(Deserialize, Default)]
pub struct TxQuery {
    pub status: Option<String>,
    pub page: Option<i64>,
}

pub async fn admin_list(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Query(q): Query<TxQuery>,
) -> AppResult<Json<Value>> {
    require_admin(&state, &jar, &headers).await?;
    let page = q.page.unwrap_or(1).max(1);
    let offset = (page - 1) * 50;
    let attention_only = q.status.as_deref().unwrap_or("attention") == "attention";
    let filter = if attention_only {
        "WHERE t.status IN ('unmatched', 'underpaid', 'duplicate_order', 'wrong_account')"
    } else {
        "WHERE t.status <> 'outgoing'"
    };
    let total: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM bank_transactions t {filter}"
    ))
    .fetch_one(&state.db)
    .await?;
    type Row = (
        i64,
        String,
        Option<String>,
        Option<String>,
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        DateTime<Utc>,
        Option<String>,
    );
    let rows: Vec<Row> = sqlx::query_as(&format!(
        r#"SELECT t.id, t.provider_tx_id, t.gateway, t.account_number, t.amount_vnd, t.content, t.code,
                  t.reference_code, t.transaction_date, t.status, t.order_id, t.payment_id, t.note, t.handled_by,
                  t.created_at, u.email
           FROM bank_transactions t
           LEFT JOIN payment_orders o ON o.id = t.order_id
           LEFT JOIN users u ON u.id = o.user_id
           {filter}
           ORDER BY t.created_at DESC LIMIT 50 OFFSET $1"#
    ))
    .bind(offset)
    .fetch_all(&state.db)
    .await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.0, "sepayId": r.1, "gateway": r.2, "accountNumber": r.3, "amountVnd": r.4,
                "content": r.5, "code": r.6, "referenceCode": r.7, "transactionDate": r.8, "status": r.9,
                "orderId": r.10, "paymentId": r.11, "note": r.12, "handledBy": r.13,
                "receivedAt": r.14.to_rfc3339(), "orderUserEmail": r.15,
            })
        })
        .collect();
    Ok(Json(
        json!({ "transactions": items, "total": total, "page": page, "pageSize": 50 }),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveBody {
    /// "assign" (credit a user's plan with this transfer) or "ignore".
    pub action: String,
    pub user: Option<String>,
    pub plan: Option<String>,
    pub plan_period: Option<String>,
    pub months: Option<u32>,
    pub note: Option<String>,
}

pub async fn admin_resolve(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(body): Json<ResolveBody>,
) -> AppResult<Json<Value>> {
    let actor = require_admin(&state, &jar, &headers).await?;
    let note = body
        .note
        .as_deref()
        .map(|s| s.trim().chars().take(300).collect::<String>())
        .filter(|s| !s.is_empty());
    let mut db = state.db.begin().await?;
    let (status, amount, reference, provider_id): (String, i64, Option<String>, String) = sqlx::query_as(
        "SELECT status, amount_vnd, reference_code, provider_tx_id FROM bank_transactions WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(|| AppError::not_found("Không tìm thấy giao dịch"))?;
    if !["unmatched", "underpaid", "duplicate_order", "wrong_account"].contains(&status.as_str()) {
        return Err(AppError::bad("Giao dịch này đã được xử lý"));
    }

    match body.action.as_str() {
        "ignore" => {
            sqlx::query(
                "UPDATE bank_transactions SET status = 'ignored', handled_by = $2, note = COALESCE($3, note) WHERE id = $1",
            )
            .bind(id)
            .bind(&actor.email)
            .bind(&note)
            .execute(&mut *db)
            .await?;
            db.commit().await?;
            audit(
                &state,
                &actor,
                "bank_tx.ignore",
                "bank_tx",
                &id.to_string(),
                &provider_id,
                json!({ "note": note }),
            )
            .await;
            Ok(Json(json!({ "ok": true, "status": "ignored" })))
        }
        "assign" => {
            let def = body
                .plan
                .as_deref()
                .and_then(plan_by_id)
                .filter(|d| d.id != PLAN_FREE)
                .ok_or_else(|| AppError::bad("Chọn gói trả phí"))?;
            let period = body
                .plan_period
                .as_deref()
                .unwrap_or("monthly")
                .to_ascii_lowercase();
            if period != "monthly" && period != "yearly" {
                return Err(AppError::bad("planPeriod phải là monthly hoặc yearly"));
            }
            let months = body
                .months
                .unwrap_or(if period == "yearly" { 12 } else { 1 });
            if months == 0 || months > 60 {
                return Err(AppError::bad("Số tháng từ 1 đến 60"));
            }
            let who = body
                .user
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad("Nhập email hoặc ID người dùng"))?;
            let user_id: String = sqlx::query_scalar(
                "SELECT id FROM users WHERE id = $1 OR lower(email) = lower($1) LIMIT 1",
            )
            .bind(who)
            .fetch_optional(&mut *db)
            .await?
            .ok_or_else(|| AppError::bad("Không tìm thấy người dùng"))?;
            let applied = apply_in_tx(
                &mut db,
                NewPayment {
                    user_id: &user_id,
                    plan: def,
                    period: &period,
                    months,
                    amount_vnd: amount,
                    method: "sepay",
                    reference: Some(reference.unwrap_or_else(|| format!("SePay #{provider_id}"))),
                    note: Some(
                        note.clone()
                            .unwrap_or_else(|| "Gán thủ công từ giao dịch ngân hàng".into()),
                    ),
                    paid_at: None,
                    created_by: &actor.email,
                },
            )
            .await?;
            sqlx::query(
                "UPDATE bank_transactions SET status = 'resolved', payment_id = $2, handled_by = $3, note = COALESCE($4, note) WHERE id = $1",
            )
            .bind(id)
            .bind(&applied.payment_id)
            .bind(&actor.email)
            .bind(&note)
            .execute(&mut *db)
            .await?;
            db.commit().await?;
            send_receipt(&state, &applied);
            audit(
                &state,
                &actor,
                "bank_tx.assign",
                "user",
                &user_id,
                &applied.email,
                json!({ "bankTx": id, "sepayId": provider_id, "paymentId": applied.payment_id, "amountVnd": amount,
                        "plan": def.id, "months": months, "expiresAt": applied.expires_at.to_rfc3339() }),
            )
            .await;
            Ok(Json(
                json!({ "ok": true, "status": "resolved", "paymentId": applied.payment_id,
                            "planExpiresAt": applied.expires_at.to_rfc3339() }),
            ))
        }
        _ => Err(AppError::bad("action: assign | ignore")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_codes_in_messy_content() {
        let got = find_codes(
            "PDS",
            None,
            &[Some("MBVCB.1234.pds7k3qxa.CT tu NGUYEN VAN A")],
        );
        assert_eq!(got, vec!["PDS7K3QXA".to_string()]);
        let got = find_codes("PDS", Some("PDS7K3QXA"), &[Some("thanh toan")]);
        assert_eq!(got, vec!["PDS7K3QXA".to_string()]);
        // 0/O/1/I are not in the alphabet → not a code.
        assert!(find_codes("PDS", None, &[Some("PDSO0I1AB")]).is_empty());
        assert!(find_codes("PDS", None, &[Some("chuyen tien")]).is_empty());
    }

    #[test]
    fn foreign_transfers_are_told_apart() {
        // 50.000đ "DH…" orders of another shop on the same account.
        assert!(looks_foreign(&[], 50_000));
        assert!(looks_foreign(&[], 2_000_000));
        // A PDFSign price without a code may be a customer who forgot the content.
        assert!(!looks_foreign(&[], 100_000));
        assert!(!looks_foreign(&[], 100_500));
        assert!(!looks_foreign(&[], 1_000_000));
        // Anything carrying our code is ours.
        assert!(!looks_foreign(&["PDS7K3QXA".into()], 50_000));
    }

    #[test]
    fn parses_amounts() {
        assert_eq!(as_i64(&Some(json!(199000))), 199000);
        assert_eq!(as_i64(&Some(json!("199,000"))), 199000);
        assert_eq!(as_i64(&None), 0);
    }
}
