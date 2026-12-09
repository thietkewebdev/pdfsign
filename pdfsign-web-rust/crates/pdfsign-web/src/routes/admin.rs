//! System administration API (`/api/v1/admin/*`).
//!
//! Access: a signed-in user with role ADMIN (set by `ADMIN_EMAILS` or by another
//! admin), or the `ADMIN_TOKEN` bearer for scripts. Every change is written to
//! `admin_audit`.

use crate::auth::{hash_password, user_from_jar};
use crate::error::{AppError, AppResult};
use crate::plans::{all_plans, is_valid_plan, plan_by_id, PLAN_FREE};
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use axum_extra::extract::cookie::CookieJar;
use chrono::{DateTime, Utc};
use rand::Rng;
use serde::Deserialize;
use serde_json::{json, Value};

/// Who is acting: an admin user, or the ADMIN_TOKEN (scripts).
pub struct Actor {
    pub id: Option<String>,
    pub email: String,
    pub ip: String,
}

impl Actor {
    /// An automated actor (e.g. the SePay webhook) for the audit log.
    pub fn system(name: &str) -> Self {
        Actor {
            id: None,
            email: name.into(),
            ip: String::new(),
        }
    }
}

pub(crate) async fn require_admin(
    state: &AppState,
    jar: &CookieJar,
    headers: &HeaderMap,
) -> AppResult<Actor> {
    let ip = crate::guest::client_ip(headers);
    if let Some(token) = &state.cfg.admin_token {
        let bearer = headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.strip_prefix("Bearer ").unwrap_or(v).to_string());
        let header = headers
            .get("X-Admin-Token")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        if bearer.as_deref() == Some(token.as_str()) || header.as_deref() == Some(token.as_str()) {
            return Ok(Actor {
                id: None,
                email: "admin-token".into(),
                ip,
            });
        }
    }
    if let Some(u) = user_from_jar(state, jar).await? {
        if u.role.eq_ignore_ascii_case("ADMIN") {
            return Ok(Actor {
                id: Some(u.id),
                email: u.email,
                ip,
            });
        }
    }
    Err(AppError::new(
        StatusCode::FORBIDDEN,
        "Chỉ quản trị viên được dùng",
    ))
}

pub(crate) async fn audit(
    state: &AppState,
    actor: &Actor,
    action: &str,
    target_type: &str,
    target_id: &str,
    label: &str,
    detail: Value,
) {
    let res = sqlx::query(
        r#"INSERT INTO admin_audit (actor_id, actor_email, action, target_type, target_id, target_label, detail, ip)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)"#,
    )
    .bind(&actor.id)
    .bind(&actor.email)
    .bind(action)
    .bind(target_type)
    .bind(target_id)
    .bind(label)
    .bind(detail.to_string())
    .bind(Some(actor.ip.as_str()).filter(|ip| !ip.is_empty() && *ip != "unknown"))
    .execute(&state.db)
    .await;
    if let Err(e) = res {
        tracing::error!(error = %e, action, "admin audit write failed");
    }
}

fn ts(t: Option<DateTime<Utc>>) -> Value {
    t.map(|t| json!(t.to_rfc3339())).unwrap_or(Value::Null)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ListQuery {
    pub q: Option<String>,
    pub plan: Option<String>,
    pub status: Option<String>,
    pub page: Option<i64>,
}

const PAGE: i64 = 50;

fn page_offset(p: Option<i64>) -> (i64, i64) {
    let page = p.unwrap_or(1).max(1);
    (page, (page - 1) * PAGE)
}

fn like(q: &Option<String>) -> Option<String> {
    q.as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            format!(
                "%{}%",
                s.replace('\\', "\\\\")
                    .replace('%', "\\%")
                    .replace('_', "\\_")
                    .to_lowercase()
            )
        })
}

// ---------- Overview ----------

pub async fn overview(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    require_admin(&state, &jar, &headers).await?;
    let db = &state.db;

    let (users_total, users_7d, users_30d, disabled, admins): (i64, i64, i64, i64, i64) =
        sqlx::query_as(
            r#"SELECT COUNT(*),
                  COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days'),
                  COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '30 days'),
                  COUNT(*) FILTER (WHERE is_disabled),
                  COUNT(*) FILTER (WHERE role = 'ADMIN')
           FROM users"#,
        )
        .fetch_one(db)
        .await?;

    let by_plan: Vec<(String, String, i64)> =
        sqlx::query_as(r#"SELECT plan, plan_period, COUNT(*) FROM users WHERE NOT is_disabled GROUP BY plan, plan_period"#)
            .fetch_all(db)
            .await?;
    // Monthly recurring revenue estimated from active paid plans at list price.
    let mut mrr: i64 = 0;
    let mut plans: Vec<Value> = Vec::new();
    for def in all_plans() {
        let monthly: i64 = by_plan
            .iter()
            .filter(|r| r.0 == def.id && r.1 == "monthly")
            .map(|r| r.2)
            .sum();
        let yearly: i64 = by_plan
            .iter()
            .filter(|r| r.0 == def.id && r.1 == "yearly")
            .map(|r| r.2)
            .sum();
        mrr += monthly * def.monthly_vnd.unwrap_or(0) + yearly * def.yearly_vnd.unwrap_or(0) / 12;
        plans.push(json!({ "id": def.id, "name": def.name, "users": monthly + yearly }));
    }

    let (docs_today, docs_7d, docs_30d, docs_live): (i64, i64, i64, i64) = sqlx::query_as(
        r#"SELECT COUNT(*) FILTER (WHERE created_at > date_trunc('day', NOW())),
                  COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days'),
                  COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '30 days'),
                  COUNT(*) FILTER (WHERE purged_at IS NULL AND status = 'ACTIVE')
           FROM documents"#,
    )
    .fetch_one(db)
    .await?;

    let (signed_today, signed_7d, signed_30d, signed_all): (i64, i64, i64, i64) = sqlx::query_as(
        r#"SELECT COUNT(*) FILTER (WHERE completed_at > date_trunc('day', NOW())),
                  COUNT(*) FILTER (WHERE completed_at > NOW() - INTERVAL '7 days'),
                  COUNT(*) FILTER (WHERE completed_at > NOW() - INTERVAL '30 days'),
                  COUNT(*)
           FROM signing_jobs WHERE status = 'COMPLETED'"#,
    )
    .fetch_one(db)
    .await?;

    let (storage_bytes,): (Option<i64>,) = sqlx::query_as(
        r#"SELECT SUM(v.size_bytes)::BIGINT FROM document_versions v
           JOIN documents d ON d.id = v.document_id WHERE d.purged_at IS NULL"#,
    )
    .fetch_one(db)
    .await?;

    let (rev_month, rev_prev, rev_all): (Option<i64>, Option<i64>, Option<i64>) = sqlx::query_as(
        r#"SELECT SUM(amount_vnd) FILTER (WHERE paid_at >= date_trunc('month', NOW()))::BIGINT,
                  SUM(amount_vnd) FILTER (WHERE paid_at >= date_trunc('month', NOW()) - INTERVAL '1 month'
                                            AND paid_at < date_trunc('month', NOW()))::BIGINT,
                  SUM(amount_vnd)::BIGINT
           FROM payments"#,
    )
    .fetch_one(db)
    .await?;

    let (bank_attention,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM bank_transactions WHERE status IN ('unmatched', 'underpaid', 'duplicate_order', 'wrong_account')",
    )
    .fetch_one(db)
    .await?;

    let (expiring,): (i64,) = sqlx::query_as(
        r#"SELECT COUNT(*) FROM users WHERE plan <> 'free' AND plan_expires_at IS NOT NULL
             AND plan_expires_at <= NOW() + INTERVAL '7 days'"#,
    )
    .fetch_one(db)
    .await?;

    // 30-day series, Vietnam time (UTC+7) day boundaries.
    let series: Vec<(String, i64, i64, i64)> = sqlx::query_as(
        r#"WITH days AS (
             SELECT generate_series((NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - 29,
                                    (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, '1 day')::date AS d)
           SELECT to_char(days.d, 'YYYY-MM-DD'),
             (SELECT COUNT(*) FROM documents WHERE (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = days.d),
             (SELECT COUNT(*) FROM signing_jobs WHERE status = 'COMPLETED'
                AND (completed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = days.d),
             (SELECT COUNT(*) FROM users WHERE (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = days.d)
           FROM days ORDER BY days.d"#,
    )
    .fetch_all(db)
    .await?;

    Ok(Json(json!({
        "users": { "total": users_total, "new7d": users_7d, "new30d": users_30d, "disabled": disabled, "admins": admins },
        "plans": plans,
        "documents": { "today": docs_today, "last7d": docs_7d, "last30d": docs_30d, "live": docs_live },
        "signed": { "today": signed_today, "last7d": signed_7d, "last30d": signed_30d, "total": signed_all },
        "storageBytes": storage_bytes.unwrap_or(0),
        "revenue": { "thisMonth": rev_month.unwrap_or(0), "lastMonth": rev_prev.unwrap_or(0), "total": rev_all.unwrap_or(0), "mrrEstimate": mrr },
        "expiringSoon": expiring,
        "bankAttention": bank_attention,
        "integrations": { "mail": state.cfg.mail_enabled(), "google": state.cfg.google_enabled(), "mailFrom": state.cfg.mail_from, "sepay": state.cfg.sepay_enabled() },
        "series": series.into_iter().map(|(d, up, sg, nu)| json!({ "date": d, "uploads": up, "signed": sg, "newUsers": nu })).collect::<Vec<_>>(),
    })))
}

// ---------- Users ----------

type UserListRow = (
    String,
    String,
    Option<String>,
    String,
    String,
    String,
    bool,
    Option<String>,
    i32,
    i32,
    Option<DateTime<Utc>>,
    DateTime<Utc>,
    Option<DateTime<Utc>>,
    i64,
    i64,
);

pub async fn list_users(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Query(q): Query<ListQuery>,
) -> AppResult<Json<Value>> {
    require_admin(&state, &jar, &headers).await?;
    let (page, offset) = page_offset(q.page);
    let pattern = like(&q.q);
    let plan = q.plan.filter(|p| is_valid_plan(p));
    let status = q.status.unwrap_or_default();
    let where_sql = r#"
        WHERE ($1::TEXT IS NULL OR lower(u.email) LIKE $1 OR lower(coalesce(u.name, '')) LIKE $1)
          AND ($2::TEXT IS NULL OR u.plan = $2)
          AND ($3 = '' OR ($3 = 'disabled' AND u.is_disabled) OR ($3 = 'active' AND NOT u.is_disabled)
               OR ($3 = 'admin' AND u.role = 'ADMIN')
               OR ($3 = 'expiring' AND u.plan <> 'free' AND u.plan_expires_at <= NOW() + INTERVAL '7 days'))"#;
    let (total,): (i64,) = sqlx::query_as(&format!("SELECT COUNT(*) FROM users u {where_sql}"))
        .bind(&pattern)
        .bind(&plan)
        .bind(&status)
        .fetch_one(&state.db)
        .await?;
    let rows: Vec<UserListRow> = sqlx::query_as(&format!(
        r#"SELECT u.id, u.email, u.name, u.role, u.plan, u.plan_period, u.is_disabled, u.disabled_reason,
                  u.trial_files_used, u.quota_used, u.plan_expires_at, u.created_at, u.last_login_at,
                  (SELECT COUNT(*) FROM documents d WHERE d.user_id = u.id),
                  (SELECT COUNT(*) FROM signing_jobs j JOIN documents d ON d.id = j.document_id
                     WHERE d.user_id = u.id AND j.status = 'COMPLETED')
           FROM users u {where_sql}
           ORDER BY u.created_at DESC LIMIT {PAGE} OFFSET $4"#
    ))
    .bind(&pattern)
    .bind(&plan)
    .bind(&status)
    .bind(offset)
    .fetch_all(&state.db)
    .await?;
    let users: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.0, "email": r.1, "name": r.2, "role": r.3, "plan": r.4, "planPeriod": r.5,
                "disabled": r.6, "disabledReason": r.7, "trialFilesUsed": r.8, "quotaUsed": r.9,
                "planExpiresAt": ts(r.10), "createdAt": r.11.to_rfc3339(), "lastLoginAt": ts(r.12),
                "documents": r.13, "signed": r.14,
            })
        })
        .collect();
    Ok(Json(
        json!({ "users": users, "total": total, "page": page, "pageSize": PAGE, "defaultPlan": PLAN_FREE }),
    ))
}

async fn load_user(state: &AppState, user_id: &str) -> AppResult<(String, String, String, bool)> {
    let row: Option<(String, String, String, bool)> = sqlx::query_as(
        "SELECT id, email, role, is_disabled FROM users WHERE id = $1 OR email = lower($1)",
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?;
    row.ok_or_else(|| AppError::not_found("Không tìm thấy người dùng"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetPlanBody {
    pub plan: String,
    pub plan_period: Option<String>,
    /// Paid period end; absent/null = no expiry.
    pub expires_at: Option<DateTime<Utc>>,
}

pub async fn set_user_plan(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Path(user_id): Path<String>,
    Json(body): Json<SetPlanBody>,
) -> AppResult<Json<Value>> {
    let actor = require_admin(&state, &jar, &headers).await?;
    if !is_valid_plan(&body.plan) {
        return Err(AppError::bad(format!(
            "Gói không hợp lệ (free|pro): {}",
            body.plan
        )));
    }
    let period = body
        .plan_period
        .unwrap_or_else(|| "monthly".into())
        .to_lowercase();
    if period != "monthly" && period != "yearly" {
        return Err(AppError::bad("planPeriod phải là monthly hoặc yearly"));
    }
    let expires = if body.plan == PLAN_FREE {
        None
    } else {
        body.expires_at
    };
    let (id, email, _, _) = load_user(&state, &user_id).await?;
    let mut tx = state.db.begin().await?;
    let (old_plan,): (String,) = sqlx::query_as("SELECT plan FROM users WHERE id = $1 FOR UPDATE")
        .bind(&id)
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query(
        r#"UPDATE users SET plan = $2, plan_period = $3, plan_expires_at = $4,
               quota_used = 0, quota_period_start = date_trunc('month', NOW())
           WHERE id = $1"#,
    )
    .bind(&id)
    .bind(&body.plan)
    .bind(&period)
    .bind(expires)
    .execute(&mut *tx)
    .await?;
    // Paid keeps the user's files; dropping to Free starts the grace period.
    if body.plan != PLAN_FREE {
        crate::plans::keep_files(&mut tx, &id).await?;
    } else if old_plan != PLAN_FREE {
        crate::plans::start_grace(&mut tx, &id, state.cfg.file_grace_days).await?;
    }
    tx.commit().await?;
    audit(
        &state,
        &actor,
        "user.plan",
        "user",
        &id,
        &email,
        json!({ "from": old_plan, "to": body.plan, "period": period, "expiresAt": ts(expires) }),
    )
    .await;
    Ok(Json(
        json!({ "id": id, "email": email, "plan": body.plan, "planPeriod": period, "planExpiresAt": ts(expires), "ok": true }),
    ))
}

#[derive(Deserialize)]
pub struct StatusBody {
    pub disabled: bool,
    pub reason: Option<String>,
}

pub async fn set_user_status(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Path(user_id): Path<String>,
    Json(body): Json<StatusBody>,
) -> AppResult<Json<Value>> {
    let actor = require_admin(&state, &jar, &headers).await?;
    let (id, email, role, _) = load_user(&state, &user_id).await?;
    if body.disabled && actor.id.as_deref() == Some(id.as_str()) {
        return Err(AppError::bad("Không thể tự khóa tài khoản của chính mình"));
    }
    if body.disabled && role == "ADMIN" {
        return Err(AppError::bad(
            "Gỡ quyền quản trị trước khi khóa tài khoản này",
        ));
    }
    let reason = body
        .reason
        .map(|r| r.trim().chars().take(300).collect::<String>())
        .filter(|r| !r.is_empty());
    sqlx::query("UPDATE users SET is_disabled = $2, disabled_reason = $3 WHERE id = $1")
        .bind(&id)
        .bind(body.disabled)
        .bind(if body.disabled { reason.clone() } else { None })
        .execute(&state.db)
        .await?;
    if body.disabled {
        sqlx::query("DELETE FROM sessions WHERE user_id = $1")
            .bind(&id)
            .execute(&state.db)
            .await?;
    }
    let action = if body.disabled {
        "user.disable"
    } else {
        "user.enable"
    };
    audit(
        &state,
        &actor,
        action,
        "user",
        &id,
        &email,
        json!({ "reason": reason }),
    )
    .await;
    Ok(Json(
        json!({ "id": id, "disabled": body.disabled, "ok": true }),
    ))
}

#[derive(Deserialize)]
pub struct RoleBody {
    pub role: String,
}

pub async fn set_user_role(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Path(user_id): Path<String>,
    Json(body): Json<RoleBody>,
) -> AppResult<Json<Value>> {
    let actor = require_admin(&state, &jar, &headers).await?;
    let role = body.role.to_ascii_uppercase();
    if role != "ADMIN" && role != "USER" {
        return Err(AppError::bad("role phải là ADMIN hoặc USER"));
    }
    let (id, email, old_role, disabled) = load_user(&state, &user_id).await?;
    if role == "ADMIN" && disabled {
        return Err(AppError::bad(
            "Mở khóa tài khoản trước khi cấp quyền quản trị",
        ));
    }
    if role == "USER" && old_role == "ADMIN" {
        if state.cfg.admin_emails.contains(&email) {
            return Err(AppError::bad(
                "Email này nằm trong ADMIN_EMAILS trên máy chủ; gỡ ở đó trước",
            ));
        }
        let (admins,): (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM users WHERE role = 'ADMIN' AND NOT is_disabled")
                .fetch_one(&state.db)
                .await?;
        if admins <= 1 {
            return Err(AppError::bad(
                "Đây là quản trị viên cuối cùng, không thể gỡ quyền",
            ));
        }
    }
    sqlx::query("UPDATE users SET role = $2 WHERE id = $1")
        .bind(&id)
        .bind(&role)
        .execute(&state.db)
        .await?;
    audit(
        &state,
        &actor,
        "user.role",
        "user",
        &id,
        &email,
        json!({ "from": old_role, "to": role }),
    )
    .await;
    Ok(Json(json!({ "id": id, "role": role, "ok": true })))
}

/// Sets a random temporary password and signs the user out everywhere. The
/// password is returned once, for the admin to pass on; it is never stored or logged.
pub async fn reset_password(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Path(user_id): Path<String>,
) -> AppResult<Json<Value>> {
    let actor = require_admin(&state, &jar, &headers).await?;
    let (id, email, _, _) = load_user(&state, &user_id).await?;
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
    let mut rng = rand::rngs::OsRng;
    let temp: String = (0..12)
        .map(|_| ALPHABET[rng.gen_range(0..ALPHABET.len())] as char)
        .collect();
    let hash = hash_password(&temp)?;
    sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1")
        .bind(&id)
        .bind(&hash)
        .execute(&state.db)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE user_id = $1")
        .bind(&id)
        .execute(&state.db)
        .await?;
    audit(
        &state,
        &actor,
        "user.reset_password",
        "user",
        &id,
        &email,
        json!({}),
    )
    .await;
    Ok(Json(
        json!({ "id": id, "email": email, "temporaryPassword": temp }),
    ))
}

/// Per-user limits for customers who need more than Pro ("liên hệ").
pub async fn user_limits(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Path(user_id): Path<String>,
) -> AppResult<Json<Value>> {
    require_admin(&state, &jar, &headers).await?;
    let (id, _, _, _) = load_user(&state, &user_id).await?;
    let (custom_files, custom_mb): (Option<i32>, Option<i32>) =
        sqlx::query_as("SELECT custom_file_quota, custom_storage_mb FROM users WHERE id = $1")
            .bind(&id)
            .fetch_one(&state.db)
            .await?;
    let q = crate::plans::quota_status(&state, &id).await?;
    Ok(Json(json!({
        "customFileQuota": custom_files,
        "customStorageMb": custom_mb,
        "filesPerMonth": q.monthly_file_quota,
        "quotaUsed": q.quota_used,
        "storageUsedBytes": q.storage_used_bytes,
        "storageLimitBytes": q.storage_limit_bytes,
        "keepsFiles": q.keeps_files,
        "filesDeleteAfter": q.files_delete_after,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitsBody {
    /// Files per month; null = plan default.
    pub file_quota: Option<i32>,
    /// Storage in MB for kept files; null = plan default.
    pub storage_mb: Option<i32>,
}

pub async fn set_user_limits(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Path(user_id): Path<String>,
    Json(body): Json<LimitsBody>,
) -> AppResult<Json<Value>> {
    let actor = require_admin(&state, &jar, &headers).await?;
    if body
        .file_quota
        .is_some_and(|v| !(0..=1_000_000).contains(&v))
    {
        return Err(AppError::bad("Số file mỗi tháng từ 0 đến 1.000.000"));
    }
    if body
        .storage_mb
        .is_some_and(|v| !(0..=10_000_000).contains(&v))
    {
        return Err(AppError::bad("Dung lượng không hợp lệ"));
    }
    let (id, email, _, _) = load_user(&state, &user_id).await?;
    sqlx::query("UPDATE users SET custom_file_quota = $2, custom_storage_mb = $3 WHERE id = $1")
        .bind(&id)
        .bind(body.file_quota)
        .bind(body.storage_mb)
        .execute(&state.db)
        .await?;
    audit(
        &state,
        &actor,
        "user.limits",
        "user",
        &id,
        &email,
        json!({ "fileQuota": body.file_quota, "storageMb": body.storage_mb }),
    )
    .await;
    user_limits(State(state), jar, headers, Path(id)).await
}

// ---------- Documents ----------

type DocRow = (
    String,
    String,
    Option<String>,
    String,
    Option<String>,
    Option<String>,
    DateTime<Utc>,
    Option<DateTime<Utc>>,
    Option<DateTime<Utc>>,
    i64,
    Option<i64>,
    i64,
    i64,
    Option<String>,
    Option<String>,
    Option<DateTime<Utc>>,
);

pub async fn list_documents(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Query(q): Query<ListQuery>,
) -> AppResult<Json<Value>> {
    require_admin(&state, &jar, &headers).await?;
    let (page, offset) = page_offset(q.page);
    let pattern = like(&q.q);
    let status = q.status.unwrap_or_default();
    let where_sql = r#"
        WHERE ($1::TEXT IS NULL OR lower(coalesce(d.title, '')) LIKE $1 OR lower(d.public_id) LIKE $1
               OR lower(coalesce(u.email, '')) LIKE $1)
          AND ($2 = '' OR ($2 = 'live' AND d.purged_at IS NULL AND d.status = 'ACTIVE')
               OR ($2 = 'gone' AND (d.purged_at IS NOT NULL OR d.status <> 'ACTIVE'))
               OR ($2 = 'guest' AND d.user_id IS NULL))"#;
    let (total,): (i64,) = sqlx::query_as(&format!(
        "SELECT COUNT(*) FROM documents d LEFT JOIN users u ON u.id = d.user_id {where_sql}"
    ))
    .bind(&pattern)
    .bind(&status)
    .fetch_one(&state.db)
    .await?;
    let rows: Vec<DocRow> = sqlx::query_as(&format!(
        r#"SELECT d.id, d.public_id, d.title, d.status, u.email, d.user_id, d.created_at, d.expires_at, d.purged_at,
                  (SELECT COUNT(*) FROM document_versions v WHERE v.document_id = d.id),
                  (SELECT SUM(v.size_bytes)::BIGINT FROM document_versions v WHERE v.document_id = d.id),
                  (SELECT COUNT(*) FROM signing_jobs j WHERE j.document_id = d.id AND j.status = 'COMPLETED'),
                  (SELECT COUNT(*) FROM signing_jobs j WHERE j.document_id = d.id),
                  lj.status, lj.last_error_code, lj.launch_used_at
           FROM documents d
           LEFT JOIN LATERAL (SELECT status, last_error_code, launch_used_at FROM signing_jobs j
                              WHERE j.document_id = d.id ORDER BY j.created_at DESC LIMIT 1) lj ON TRUE LEFT JOIN users u ON u.id = d.user_id {where_sql}
           ORDER BY d.created_at DESC LIMIT {PAGE} OFFSET $3"#
    ))
    .bind(&pattern)
    .bind(&status)
    .bind(offset)
    .fetch_all(&state.db)
    .await?;
    let docs: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.0, "publicId": r.1, "title": r.2, "status": r.3, "ownerEmail": r.4, "guest": r.5.is_none(),
                "createdAt": r.6.to_rfc3339(), "expiresAt": ts(r.7), "purgedAt": ts(r.8),
                "versions": r.9, "sizeBytes": r.10.unwrap_or(0), "signatures": r.11,
                // Why a document has no signed copy: never sent to the app, app never
                // opened, or the last attempt failed with this code.
                "jobs": r.12, "lastJobStatus": r.13, "lastJobError": r.14, "appOpenedAt": ts(r.15),
            })
        })
        .collect();
    Ok(Json(
        json!({ "documents": docs, "total": total, "page": page, "pageSize": PAGE }),
    ))
}

pub async fn delete_document(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Path(public_id): Path<String>,
) -> AppResult<Json<Value>> {
    let actor = require_admin(&state, &jar, &headers).await?;
    let row: Option<(String, Option<String>, Option<DateTime<Utc>>)> =
        sqlx::query_as("SELECT id, title, purged_at FROM documents WHERE public_id = $1")
            .bind(&public_id)
            .fetch_optional(&state.db)
            .await?;
    let Some((id, title, purged)) = row else {
        return Err(AppError::not_found("Không tìm thấy tài liệu"));
    };
    if purged.is_some() {
        return Err(AppError::bad("Tài liệu đã bị xóa trước đó"));
    }
    crate::retention::purge_document(&state, &id, "PURGED")
        .await
        .map_err(|e| AppError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    audit(
        &state,
        &actor,
        "document.delete",
        "document",
        &public_id,
        title.as_deref().unwrap_or(&public_id),
        json!({}),
    )
    .await;
    Ok(Json(json!({ "publicId": public_id, "ok": true })))
}

/// GET /admin/documents/{public_id}/versions — the original and every signed version.
pub async fn document_versions(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Path(public_id): Path<String>,
) -> AppResult<Json<Value>> {
    require_admin(&state, &jar, &headers).await?;
    type DocRow = (
        String,
        Option<String>,
        String,
        Option<DateTime<Utc>>,
        Option<String>,
    );
    let doc: Option<DocRow> = sqlx::query_as(
        r#"SELECT d.id, d.title, d.status, d.purged_at, u.email FROM documents d
           LEFT JOIN users u ON u.id = d.user_id WHERE d.public_id = $1"#,
    )
    .bind(&public_id)
    .fetch_optional(&state.db)
    .await?;
    let Some((doc_id, title, status, purged, owner)) = doc else {
        return Err(AppError::not_found("Không tìm thấy tài liệu"));
    };
    type VerRow = (
        i32,
        i32,
        DateTime<Utc>,
        Option<String>,
        Option<DateTime<Utc>>,
    );
    let rows: Vec<VerRow> = sqlx::query_as(
        r#"SELECT v.version, v.size_bytes, v.created_at,
                  (SELECT j.cert_meta_json FROM signing_jobs j WHERE j.output_version_id = v.id LIMIT 1),
                  (SELECT j.completed_at FROM signing_jobs j WHERE j.output_version_id = v.id LIMIT 1)
           FROM document_versions v WHERE v.document_id = $1 ORDER BY v.version"#,
    )
    .bind(&doc_id)
    .fetch_all(&state.db)
    .await?;
    let gone = purged.is_some() || status != "ACTIVE";
    let versions: Vec<Value> = rows
        .into_iter()
        .map(|(v, size, at, meta, signed_at)| {
            let signer = meta
                .and_then(|m| serde_json::from_str::<Value>(&m).ok())
                .and_then(|m| {
                    ["subjectCN", "cn", "commonName", "signer"]
                        .iter()
                        .find_map(|k| m.get(*k).and_then(|x| x.as_str()).map(str::to_string))
                });
            json!({ "version": v, "sizeBytes": size, "createdAt": at.to_rfc3339(), "signed": v > 1 || signed_at.is_some(), "signer": signer, "signedAt": ts(signed_at) })
        })
        .collect();
    Ok(Json(
        json!({ "publicId": public_id, "title": title, "ownerEmail": owner, "gone": gone, "versions": versions }),
    ))
}

#[derive(Deserialize)]
pub struct FileQuery {
    pub v: Option<i32>,
    pub download: Option<u8>,
}

/// GET /admin/documents/{public_id}/file?v=2[&download=1] — open a member's file.
/// Every open is written to the admin audit log.
pub async fn document_file(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Path(public_id): Path<String>,
    Query(q): Query<FileQuery>,
) -> AppResult<axum::response::Response> {
    use axum::response::IntoResponse;
    let actor = require_admin(&state, &jar, &headers).await?;
    type DocRow4 = (String, Option<String>, String, Option<DateTime<Utc>>);
    let doc: Option<DocRow4> =
        sqlx::query_as("SELECT id, title, status, purged_at FROM documents WHERE public_id = $1")
            .bind(&public_id)
            .fetch_optional(&state.db)
            .await?;
    let Some((doc_id, title, status, purged)) = doc else {
        return Err(AppError::not_found("Không tìm thấy tài liệu"));
    };
    if purged.is_some() || status != "ACTIVE" {
        return Err(AppError::coded(
            StatusCode::GONE,
            "DOCUMENT_EXPIRED",
            "File đã bị xóa khỏi máy chủ",
        ));
    }
    let row: Option<(i32, String)> = sqlx::query_as(
        r#"SELECT version, storage_key FROM document_versions WHERE document_id = $1
           AND ($2::INT IS NULL OR version = $2) ORDER BY version DESC LIMIT 1"#,
    )
    .bind(&doc_id)
    .bind(q.v)
    .fetch_optional(&state.db)
    .await?;
    let Some((version, key)) = row else {
        return Err(AppError::not_found("Không có phiên bản này"));
    };
    let bytes = state.storage.read(&key).await?;
    let label = title.clone().unwrap_or_else(|| public_id.clone());
    audit(
        &state,
        &actor,
        "document.view",
        "document",
        &public_id,
        &label,
        json!({ "version": version, "download": q.download == Some(1) }),
    )
    .await;
    // ASCII fallback name + RFC 5987 UTF-8 name for Vietnamese titles.
    let base = label.trim_end_matches(".pdf").trim_end_matches(".PDF");
    let utf8_name = format!(
        "{base}{}.pdf",
        if version > 1 {
            format!("-v{version}")
        } else {
            String::new()
        }
    );
    let ascii: String = utf8_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "-_.".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    let encoded = url::form_urlencoded::byte_serialize(utf8_name.as_bytes())
        .collect::<String>()
        .replace('+', "%20");
    let disposition = format!(
        "{}; filename=\"{ascii}\"; filename*=UTF-8''{encoded}",
        if q.download == Some(1) {
            "attachment"
        } else {
            "inline"
        }
    );
    Ok((
        [
            (
                axum::http::header::CONTENT_TYPE,
                "application/pdf".to_string(),
            ),
            (axum::http::header::CONTENT_DISPOSITION, disposition),
            (
                axum::http::header::CACHE_CONTROL,
                "private, no-store".to_string(),
            ),
            (
                axum::http::HeaderName::from_static("x-content-type-options"),
                "nosniff".to_string(),
            ),
        ],
        bytes,
    )
        .into_response())
}

// ---------- Payments ----------

pub async fn list_payments(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Query(q): Query<ListQuery>,
) -> AppResult<Json<Value>> {
    require_admin(&state, &jar, &headers).await?;
    let (page, offset) = page_offset(q.page);
    let pattern = like(&q.q);
    type PayRow = (
        String,
        Option<String>,
        String,
        i64,
        String,
        String,
        i32,
        String,
        Option<String>,
        Option<String>,
        DateTime<Utc>,
        String,
    );
    let (total, sum): (i64, Option<i64>) = sqlx::query_as(
        r#"SELECT COUNT(*), SUM(amount_vnd)::BIGINT FROM payments
           WHERE ($1::TEXT IS NULL OR lower(user_email) LIKE $1 OR lower(coalesce(reference, '')) LIKE $1)"#,
    )
    .bind(&pattern)
    .fetch_one(&state.db)
    .await?;
    let rows: Vec<PayRow> = sqlx::query_as(&format!(
        r#"SELECT id, user_id, user_email, amount_vnd, plan, plan_period, months, method, reference, note, paid_at, created_by
           FROM payments
           WHERE ($1::TEXT IS NULL OR lower(user_email) LIKE $1 OR lower(coalesce(reference, '')) LIKE $1)
           ORDER BY paid_at DESC LIMIT {PAGE} OFFSET $2"#
    ))
    .bind(&pattern)
    .bind(offset)
    .fetch_all(&state.db)
    .await?;
    let payments: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.0, "userId": r.1, "userEmail": r.2, "amountVnd": r.3, "plan": r.4, "planPeriod": r.5,
                "months": r.6, "method": r.7, "reference": r.8, "note": r.9, "paidAt": r.10.to_rfc3339(), "createdBy": r.11,
            })
        })
        .collect();
    Ok(Json(
        json!({ "payments": payments, "total": total, "sumVnd": sum.unwrap_or(0), "page": page, "pageSize": PAGE }),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentBody {
    pub user: String,
    pub plan: String,
    pub plan_period: String,
    pub months: u32,
    pub amount_vnd: i64,
    pub method: Option<String>,
    pub reference: Option<String>,
    pub note: Option<String>,
    pub paid_at: Option<DateTime<Utc>>,
}

/// Record a payment and extend the user's plan: the paid months start at the
/// current expiry when the same plan is still running, otherwise now.
pub async fn create_payment(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Json(body): Json<PaymentBody>,
) -> AppResult<Json<Value>> {
    let actor = require_admin(&state, &jar, &headers).await?;
    let def = plan_by_id(&body.plan)
        .filter(|d| d.id != PLAN_FREE)
        .ok_or_else(|| AppError::bad("Chọn gói trả phí"))?;
    let period = body.plan_period.to_lowercase();
    if period != "monthly" && period != "yearly" {
        return Err(AppError::bad("planPeriod phải là monthly hoặc yearly"));
    }
    if body.months == 0 || body.months > 60 {
        return Err(AppError::bad("Số tháng từ 1 đến 60"));
    }
    if body.amount_vnd < 0 || body.amount_vnd > 1_000_000_000 {
        return Err(AppError::bad("Số tiền không hợp lệ"));
    }
    let method = body.method.unwrap_or_else(|| "bank_transfer".into());
    if !["bank_transfer", "cash", "other"].contains(&method.as_str()) {
        return Err(AppError::bad("method: bank_transfer | cash | other"));
    }
    let clip = |s: Option<String>, n: usize| {
        s.map(|v| v.trim().chars().take(n).collect::<String>())
            .filter(|v| !v.is_empty())
    };
    let reference = clip(body.reference, 120);
    let note = clip(body.note, 500);
    let (id, _, _, _) = load_user(&state, &body.user).await?;

    let mut tx = state.db.begin().await?;
    let applied = crate::payments::apply_in_tx(
        &mut tx,
        crate::payments::NewPayment {
            user_id: &id,
            plan: def,
            period: &period,
            months: body.months,
            amount_vnd: body.amount_vnd,
            method: &method,
            reference: reference.clone(),
            note,
            paid_at: body.paid_at,
            created_by: &actor.email,
        },
    )
    .await?;
    tx.commit().await?;
    crate::payments::send_receipt(&state, &applied);
    let pay_id = &applied.payment_id;
    let new_exp = applied.expires_at;
    audit(
        &state,
        &actor,
        "payment.create",
        "user",
        &id,
        &applied.email,
        json!({ "paymentId": pay_id, "amountVnd": body.amount_vnd, "plan": def.id, "period": period, "months": body.months, "expiresAt": new_exp.to_rfc3339(), "reference": reference }),
    )
    .await;
    Ok(Json(
        json!({ "id": pay_id, "userId": id, "plan": def.id, "planExpiresAt": new_exp.to_rfc3339(), "ok": true }),
    ))
}

// ---------- Audit ----------

pub async fn list_audit(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Query(q): Query<ListQuery>,
) -> AppResult<Json<Value>> {
    require_admin(&state, &jar, &headers).await?;
    let (page, offset) = page_offset(q.page);
    let pattern = like(&q.q);
    type AuditRow = (
        i64,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        DateTime<Utc>,
    );
    let (total,): (i64,) = sqlx::query_as(
        r#"SELECT COUNT(*) FROM admin_audit
           WHERE ($1::TEXT IS NULL OR lower(actor_email) LIKE $1 OR lower(coalesce(target_label, '')) LIKE $1 OR action LIKE $1)"#,
    )
    .bind(&pattern)
    .fetch_one(&state.db)
    .await?;
    let rows: Vec<AuditRow> = sqlx::query_as(&format!(
        r#"SELECT id, actor_email, action, target_type, target_id, target_label, detail, ip, created_at FROM admin_audit
           WHERE ($1::TEXT IS NULL OR lower(actor_email) LIKE $1 OR lower(coalesce(target_label, '')) LIKE $1 OR action LIKE $1)
           ORDER BY created_at DESC LIMIT {PAGE} OFFSET $2"#
    ))
    .bind(&pattern)
    .bind(offset)
    .fetch_all(&state.db)
    .await?;
    let entries: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.0, "actor": r.1, "action": r.2, "targetType": r.3, "targetId": r.4, "targetLabel": r.5,
                "detail": r.6.and_then(|d| serde_json::from_str::<Value>(&d).ok()), "ip": r.7, "at": r.8.to_rfc3339(),
            })
        })
        .collect();
    Ok(Json(
        json!({ "entries": entries, "total": total, "page": page, "pageSize": PAGE }),
    ))
}

// ---------- Mail ----------

#[derive(Deserialize)]
pub struct TestMailBody {
    pub to: Option<String>,
}

/// POST /admin/mail/test — send a test email (to the admin by default) and
/// report DigiMail's answer, so a wrong key or unverified domain shows up here.
pub async fn test_mail(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    Json(body): Json<TestMailBody>,
) -> AppResult<Json<Value>> {
    let actor = require_admin(&state, &jar, &headers).await?;
    if !state.cfg.mail_enabled() {
        return Err(AppError::bad("Chưa cấu hình DIGIMAIL_API_KEY trên máy chủ"));
    }
    let to = body
        .to
        .map(|t| t.trim().to_lowercase())
        .filter(|t| t.contains('@'))
        .unwrap_or_else(|| actor.email.clone());
    if !to.contains('@') {
        return Err(AppError::bad("Nhập email nhận thư thử"));
    }
    let res = crate::mail::send(&state.cfg, crate::mail::test_message(&state.cfg, &to)).await;
    audit(
        &state,
        &actor,
        "mail.test",
        "email",
        &to,
        &to,
        json!({ "ok": res.is_ok() }),
    )
    .await;
    match res {
        Ok(id) => Ok(Json(json!({ "ok": true, "to": to, "messageId": id }))),
        Err(e) => Err(AppError::new(StatusCode::BAD_GATEWAY, e)),
    }
}

/// Run the hourly jobs now (plan expiry, grace emails, file purge).
pub async fn run_maintenance(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let actor = require_admin(&state, &jar, &headers).await?;
    let r = crate::retention::run_maintenance(&state).await?;
    audit(
        &state,
        &actor,
        "maintenance.run",
        "system",
        "",
        "",
        r.clone(),
    )
    .await;
    Ok(Json(r))
}
