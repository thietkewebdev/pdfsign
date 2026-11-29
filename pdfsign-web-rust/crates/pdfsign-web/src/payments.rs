//! Recording a payment and extending the user's plan. Shared by the admin
//! "record payment" form and the automatic SePay webhook so both follow the
//! same rule: paid months start at the current expiry when the same plan is
//! still running, otherwise now.

use crate::error::{AppError, AppResult};
use crate::plans::PlanDef;
use crate::state::AppState;
use chrono::{DateTime, Months, Utc};
use sqlx::{Postgres, Transaction};

pub struct NewPayment<'a> {
    pub user_id: &'a str,
    pub plan: &'static PlanDef,
    /// "monthly" | "yearly"
    pub period: &'a str,
    pub months: u32,
    pub amount_vnd: i64,
    /// bank_transfer | cash | other | sepay
    pub method: &'a str,
    pub reference: Option<String>,
    pub note: Option<String>,
    pub paid_at: Option<DateTime<Utc>>,
    pub created_by: &'a str,
}

pub struct Applied {
    pub payment_id: String,
    pub email: String,
    pub expires_at: DateTime<Utc>,
    pub plan_name: &'static str,
    pub months: u32,
    pub amount_vnd: i64,
}

/// Insert the payment and extend the plan inside the caller's transaction
/// (the user row is locked FOR UPDATE).
pub async fn apply_in_tx(
    tx: &mut Transaction<'_, Postgres>,
    p: NewPayment<'_>,
) -> AppResult<Applied> {
    let (email, cur_plan, cur_exp): (String, String, Option<DateTime<Utc>>) =
        sqlx::query_as("SELECT email, plan, plan_expires_at FROM users WHERE id = $1 FOR UPDATE")
            .bind(p.user_id)
            .fetch_optional(&mut **tx)
            .await?
            .ok_or_else(|| AppError::bad("Không tìm thấy người dùng"))?;
    let now = Utc::now();
    let start = match cur_exp {
        Some(e) if cur_plan == p.plan.id && e > now => e,
        _ => now,
    };
    let expires_at = start
        .checked_add_months(Months::new(p.months))
        .ok_or_else(|| AppError::bad("Ngày hết hạn không hợp lệ"))?;
    let payment_id = crate::crypto::generate_id("pay_");
    sqlx::query(
        r#"INSERT INTO payments (id, user_id, user_email, amount_vnd, plan, plan_period, months, method, reference, note, paid_at, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11, NOW()), $12)"#,
    )
    .bind(&payment_id)
    .bind(p.user_id)
    .bind(&email)
    .bind(p.amount_vnd)
    .bind(p.plan.id)
    .bind(p.period)
    .bind(p.months as i32)
    .bind(p.method)
    .bind(&p.reference)
    .bind(&p.note)
    .bind(p.paid_at)
    .bind(p.created_by)
    .execute(&mut **tx)
    .await?;
    let plan_changed = cur_plan != p.plan.id;
    sqlx::query(
        r#"UPDATE users SET plan = $2, plan_period = $3, plan_expires_at = $4,
               quota_used = CASE WHEN $5 THEN 0 ELSE quota_used END,
               quota_period_start = CASE WHEN $5 THEN date_trunc('month', NOW()) ELSE quota_period_start END
           WHERE id = $1"#,
    )
    .bind(p.user_id)
    .bind(p.plan.id)
    .bind(p.period)
    .bind(expires_at)
    .bind(plan_changed)
    .execute(&mut **tx)
    .await?;
    // Paid again: keep every remaining file, cancel any pending deletion.
    crate::plans::keep_files(tx, p.user_id).await?;
    Ok(Applied {
        payment_id,
        email,
        expires_at,
        plan_name: p.plan.name,
        months: p.months,
        amount_vnd: p.amount_vnd,
    })
}

/// Email the receipt (after commit). Idempotent per payment id on DigiMail.
pub fn send_receipt(state: &AppState, a: &Applied) {
    crate::mail::send_background(
        state,
        crate::mail::payment_confirmed(
            &state.cfg,
            &a.email,
            a.plan_name,
            a.months,
            a.amount_vnd,
            &crate::mail::vn_date(a.expires_at),
            &a.payment_id,
        ),
    );
}

/// What a plan costs for one checkout: monthly = 1 month, yearly = 12 months
/// at the yearly price. None for free / contact-only plans.
pub fn price_for(plan: &PlanDef, period: &str) -> Option<(u32, i64)> {
    match period {
        "monthly" => plan.monthly_vnd.filter(|v| *v > 0).map(|v| (1, v)),
        "yearly" => plan.yearly_vnd.filter(|v| *v > 0).map(|v| (12, v)),
        _ => None,
    }
}
