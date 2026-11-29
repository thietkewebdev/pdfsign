//! Account plans, monthly signing quotas, storage and file retention.
//!
//! Two plans: Free (a few files a month, PDFs auto-deleted after
//! FILE_RETENTION_HOURS) and Pro (paid: more files, PDFs kept while the plan
//! is paid, storage cap). Larger customers get per-user overrides set by an
//! admin (`custom_file_quota`, `custom_storage_mb`). When a paid plan ends the
//! kept files get a grace period (FILE_GRACE_DAYS) before deletion.

use crate::config::Config;
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use axum::http::StatusCode;
use chrono::{DateTime, Datelike, TimeZone, Utc};
use serde::Serialize;
use sqlx::PgConnection;

pub const PLAN_FREE: &str = "free";
pub const PLAN_PRO: &str = "pro";

const MB: i64 = 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanDef {
    pub id: &'static str,
    pub name: &'static str,
    pub monthly_vnd: Option<i64>,
    pub yearly_vnd: Option<i64>,
    /// Signed files per calendar month (Free: overridden by FREE_MONTHLY_FILES).
    pub monthly_file_quota: Option<i32>,
    /// Storage for kept PDFs; None = files are not kept (auto-delete).
    pub storage_mb: Option<i32>,
    /// PDFs stay until the user deletes them (while the plan is paid).
    pub keeps_files: bool,
    pub max_users: Option<i32>,
    pub featured: bool,
}

pub fn all_plans() -> &'static [PlanDef] {
    &[
        PlanDef {
            id: PLAN_FREE,
            name: "Miễn phí",
            monthly_vnd: Some(0),
            yearly_vnd: Some(0),
            monthly_file_quota: Some(5),
            storage_mb: None,
            keeps_files: false,
            max_users: Some(1),
            featured: false,
        },
        PlanDef {
            id: PLAN_PRO,
            name: "Pro",
            monthly_vnd: Some(100_000),
            yearly_vnd: Some(1_000_000),
            monthly_file_quota: Some(100),
            storage_mb: Some(1024),
            keeps_files: true,
            max_users: Some(1),
            featured: true,
        },
    ]
}

pub fn plan_by_id(id: &str) -> Option<&'static PlanDef> {
    all_plans().iter().find(|p| p.id == id)
}

pub fn is_valid_plan(id: &str) -> bool {
    plan_by_id(id).is_some()
}

/// Display name, including plans retired from sale (old payments/orders).
pub fn plan_name(id: &str) -> &'static str {
    match id {
        "personal" => "Cá nhân",
        "business" => "Doanh nghiệp",
        "unlimited" => "Không giới hạn",
        _ => plan_by_id(id).map(|d| d.name).unwrap_or("Trả phí"),
    }
}

/// Period start = first day of current UTC month.
pub fn current_quota_period_start() -> DateTime<Utc> {
    let now = Utc::now();
    Utc.with_ymd_and_hms(now.year(), now.month(), 1, 0, 0, 0)
        .single()
        .unwrap_or(now)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaStatus {
    pub plan: String,
    pub plan_period: String,
    pub monthly_file_quota: Option<i32>,
    pub quota_used: i32,
    pub remaining: Option<i32>,
    /// Kept for older clients: on Free these mirror the monthly numbers.
    pub trial_files_used: i32,
    pub trial_files_limit: i32,
    pub trial_remaining: i32,
    pub can_sign: bool,
    pub upgrade_required: bool,
    /// When the paid plan ends (None for free / no expiry).
    pub plan_expires_at: Option<String>,
    /// PDFs are kept (paid plan) rather than auto-deleted.
    pub keeps_files: bool,
    pub storage_used_bytes: i64,
    pub storage_limit_bytes: Option<i64>,
    pub retention_hours: i64,
    /// After a paid plan ended: kept files are deleted at this time unless renewed.
    pub files_delete_after: Option<String>,
}

/// What a user may do, after per-user overrides.
pub struct Limits {
    pub plan: String,
    pub plan_period: String,
    pub quota_used: i32,
    pub files_per_month: i32,
    pub storage_bytes: Option<i64>,
    pub keeps_files: bool,
    pub plan_expires_at: Option<DateTime<Utc>>,
    pub files_delete_after: Option<DateTime<Utc>>,
}

type LimitRow = (
    String,
    String,
    i32,
    Option<i32>,
    Option<i32>,
    Option<DateTime<Utc>>,
    Option<DateTime<Utc>>,
);

pub async fn limits(state: &AppState, user_id: &str) -> AppResult<Limits> {
    let r: LimitRow = sqlx::query_as(
        r#"SELECT plan, plan_period, quota_used, custom_file_quota, custom_storage_mb, plan_expires_at, files_delete_after
           FROM users WHERE id = $1"#,
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Không tìm thấy người dùng"))?;
    let (
        plan,
        plan_period,
        quota_used,
        custom_files,
        custom_mb,
        plan_expires_at,
        files_delete_after,
    ) = r;
    let def = plan_by_id(&plan).or_else(|| plan_by_id(PLAN_PRO).filter(|_| plan != PLAN_FREE));
    let paid = plan != PLAN_FREE;
    let base_files = if paid {
        def.and_then(|d| d.monthly_file_quota).unwrap_or(0)
    } else {
        state.cfg.registered_trial_files
    };
    let storage_bytes = if paid {
        custom_mb
            .or(def.and_then(|d| d.storage_mb))
            .map(|mb| mb as i64 * MB)
    } else {
        None
    };
    Ok(Limits {
        plan,
        plan_period,
        quota_used,
        files_per_month: custom_files.unwrap_or(base_files).max(0),
        storage_bytes,
        keeps_files: paid && def.map(|d| d.keeps_files).unwrap_or(true),
        plan_expires_at,
        files_delete_after,
    })
}

pub async fn ensure_quota_period(state: &AppState, user_id: &str) -> AppResult<()> {
    let period = current_quota_period_start();
    sqlx::query(
        r#"UPDATE users
           SET quota_period_start = $2, quota_used = 0
           WHERE id = $1
             AND (quota_period_start IS NULL OR quota_period_start < $2)"#,
    )
    .bind(user_id)
    .bind(period)
    .execute(&state.db)
    .await?;
    Ok(())
}

/// Bytes of every stored version of the user's documents that still exist.
pub async fn storage_used(state: &AppState, user_id: &str) -> AppResult<i64> {
    let used: Option<i64> = sqlx::query_scalar(
        r#"SELECT SUM(v.size_bytes)::BIGINT FROM document_versions v
           JOIN documents d ON d.id = v.document_id
           WHERE d.user_id = $1 AND d.purged_at IS NULL"#,
    )
    .bind(user_id)
    .fetch_one(&state.db)
    .await?;
    Ok(used.unwrap_or(0))
}

pub async fn quota_status(state: &AppState, user_id: &str) -> AppResult<QuotaStatus> {
    ensure_quota_period(state, user_id).await?;
    let l = limits(state, user_id).await?;
    let used_bytes = storage_used(state, user_id).await?;
    let remaining = (l.files_per_month - l.quota_used).max(0);
    let free = l.plan == PLAN_FREE;
    Ok(QuotaStatus {
        plan_period: l.plan_period.clone(),
        monthly_file_quota: Some(l.files_per_month),
        quota_used: l.quota_used,
        remaining: Some(remaining),
        trial_files_used: if free { l.quota_used } else { 0 },
        trial_files_limit: if free { l.files_per_month } else { 0 },
        trial_remaining: if free { remaining } else { 0 },
        can_sign: remaining > 0,
        upgrade_required: remaining <= 0,
        plan_expires_at: l.plan_expires_at.map(|t| t.to_rfc3339()),
        keeps_files: l.keeps_files,
        storage_used_bytes: used_bytes,
        storage_limit_bytes: l.storage_bytes,
        retention_hours: state.cfg.file_retention_hours,
        files_delete_after: l.files_delete_after.map(|t| t.to_rfc3339()),
        plan: l.plan,
    })
}

/// Block logged-in users who used up this month's files.
pub async fn assert_can_sign(state: &AppState, user_id: &str) -> AppResult<QuotaStatus> {
    let q = quota_status(state, user_id).await?;
    if !q.can_sign {
        return Err(AppError::coded(
            StatusCode::PAYMENT_REQUIRED,
            "PLAN_QUOTA_REACHED",
            if q.plan == PLAN_FREE {
                format!(
                    "Đã dùng hết {} file miễn phí tháng này. Nâng cấp gói Pro để ký tiếp.",
                    q.monthly_file_quota.unwrap_or(0)
                )
            } else {
                "Đã dùng hết số file tháng này. Liên hệ để nâng hạn mức hoặc đợi sang tháng.".into()
            },
        ));
    }
    Ok(q)
}

fn human_size(bytes: i64) -> String {
    if bytes >= 1024 * MB {
        let gb = bytes as f64 / (1024 * MB) as f64;
        if (gb - gb.round()).abs() < 0.05 {
            format!("{}GB", gb.round() as i64)
        } else {
            format!("{gb:.1}GB")
        }
    } else {
        format!("{}MB", (bytes + MB - 1) / MB)
    }
}

/// Paid plans have a storage cap for kept files; refuse an upload that would
/// exceed it (existing files are never deleted for being over).
pub async fn assert_storage(state: &AppState, user_id: &str, add_bytes: i64) -> AppResult<()> {
    let l = limits(state, user_id).await?;
    let Some(cap) = l.storage_bytes else {
        return Ok(());
    };
    let used = storage_used(state, user_id).await?;
    if used + add_bytes > cap {
        return Err(AppError::coded(
            StatusCode::PAYLOAD_TOO_LARGE,
            "STORAGE_FULL",
            format!(
                "Đã dùng hết {} lưu trữ. Xóa bớt file cũ hoặc liên hệ để nâng dung lượng.",
                human_size(cap)
            ),
        ));
    }
    Ok(())
}

/// Count a completed signature against this month's files.
pub async fn record_signed_usage(state: &AppState, user_id: &str) -> AppResult<()> {
    ensure_quota_period(state, user_id).await?;
    sqlx::query(r#"UPDATE users SET quota_used = quota_used + 1 WHERE id = $1"#)
        .bind(user_id)
        .execute(&state.db)
        .await?;
    Ok(())
}

pub fn retention_label(hours: i64) -> String {
    if hours % 24 == 0 {
        let days = hours / 24;
        format!("Tự xóa sau {days} ngày")
    } else {
        format!("Tự xóa sau {hours} giờ")
    }
}

pub fn expires_from_now(cfg: &Config) -> DateTime<Utc> {
    Utc::now() + chrono::Duration::hours(cfg.file_retention_hours)
}

/// When a new or freshly signed document of this owner should be deleted:
/// never while the owner is on a paid plan, otherwise after the retention window.
pub async fn doc_expiry(state: &AppState, owner: Option<&str>) -> AppResult<Option<DateTime<Utc>>> {
    if let Some(uid) = owner {
        let plan: Option<String> = sqlx::query_scalar("SELECT plan FROM users WHERE id = $1")
            .bind(uid)
            .fetch_optional(&state.db)
            .await?;
        if plan.as_deref().is_some_and(|p| p != PLAN_FREE) {
            return Ok(None);
        }
    }
    Ok(Some(expires_from_now(&state.cfg)))
}

/// The user is (again) on a paid plan: keep all their remaining files and
/// cancel any pending deletion.
pub async fn keep_files(db: &mut PgConnection, user_id: &str) -> AppResult<()> {
    sqlx::query("UPDATE documents SET expires_at = NULL WHERE user_id = $1 AND purged_at IS NULL")
        .bind(user_id)
        .execute(&mut *db)
        .await?;
    sqlx::query(
        "UPDATE users SET files_delete_after = NULL, files_notice_stage = NULL WHERE id = $1",
    )
    .bind(user_id)
    .execute(&mut *db)
    .await?;
    Ok(())
}

/// The user dropped to Free: files that were being kept get `grace_days`
/// before deletion. Returns the deletion time when there was anything kept.
pub async fn start_grace(
    db: &mut PgConnection,
    user_id: &str,
    grace_days: i64,
) -> AppResult<Option<DateTime<Utc>>> {
    let delete_after = Utc::now() + chrono::Duration::days(grace_days);
    let n = sqlx::query(
        "UPDATE documents SET expires_at = $2 WHERE user_id = $1 AND purged_at IS NULL AND expires_at IS NULL",
    )
    .bind(user_id)
    .bind(delete_after)
    .execute(&mut *db)
    .await?
    .rows_affected();
    let when = (n > 0).then_some(delete_after);
    sqlx::query(
        "UPDATE users SET files_delete_after = $2, files_notice_stage = NULL WHERE id = $1",
    )
    .bind(user_id)
    .bind(when)
    .execute(&mut *db)
    .await?;
    Ok(when)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_read_naturally() {
        assert_eq!(human_size(1024 * MB), "1GB");
        assert_eq!(human_size(100 * MB), "100MB");
        assert_eq!(human_size(1536 * MB), "1.5GB");
    }

    #[test]
    fn retired_plans_keep_their_names() {
        assert_eq!(plan_name("business"), "Doanh nghiệp");
        assert_eq!(plan_name("pro"), "Pro");
    }
}
