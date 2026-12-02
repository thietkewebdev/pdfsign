use crate::auth::{AuthUser, OptionalUser};
use crate::error::AppResult;
use crate::plans::{all_plans, quota_status};
use crate::state::AppState;
use axum::extract::State;
use axum::Json;
use serde_json::{json, Value};

pub async fn plans(State(state): State<AppState>) -> AppResult<Json<Value>> {
    Ok(Json(json!({
        "vatIncluded": true,
        "lead": "Giá đã gồm VAT. Có hóa đơn điện tử. Cần nhiều hơn, liên hệ để có hạn mức riêng.",
        "yearlyBonus": "Trả theo năm, tặng 2 tháng",
        "registeredTrialFiles": state.cfg.registered_trial_files,
        "freeMonthlyFiles": state.cfg.registered_trial_files,
        "fileRetentionHours": state.cfg.file_retention_hours,
        "fileGraceDays": state.cfg.file_grace_days,
        "guestFreeFiles": crate::guest::GUEST_FREE_LIMIT,
        "plans": all_plans(),
        // Automatic VietQR checkout (SePay) available; otherwise contact sales.
        "checkout": state.cfg.sepay_enabled(),
        "contact": {
            "hotline": "0984.056.777",
            "tel": "0984056777",
            "zalo": "https://zalo.me/0984056777",
        },
    })))
}

pub async fn my_quota(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    let q = quota_status(&state, &user.0.id).await?;
    Ok(Json(json!(q)))
}

pub async fn me_or_anon_quota(
    State(state): State<AppState>,
    user: OptionalUser,
) -> AppResult<Json<Value>> {
    if let Some(u) = user.0 {
        let q = quota_status(&state, &u.id).await?;
        return Ok(Json(json!(q)));
    }
    Ok(Json(json!({
        "plan": "guest",
        "canSign": true,
        "guestLimit": crate::guest::GUEST_FREE_LIMIT,
    })))
}

/// The signed-in user's own payments (receipts), newest first.
pub async fn my_payments(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    type PaymentRow = (
        String,
        i64,
        String,
        String,
        i32,
        String,
        Option<String>,
        chrono::DateTime<chrono::Utc>,
    );
    let rows: Vec<PaymentRow> = sqlx::query_as(
        r#"SELECT id, amount_vnd, plan, plan_period, months, method, reference, paid_at
               FROM payments WHERE user_id = $1 ORDER BY paid_at DESC LIMIT 50"#,
    )
    .bind(&user.0.id)
    .fetch_all(&state.db)
    .await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.0, "amountVnd": r.1, "plan": r.2,
                "planName": crate::plans::plan_name(&r.2),
                "planPeriod": r.3, "months": r.4, "method": r.5, "reference": r.6, "paidAt": r.7.to_rfc3339(),
            })
        })
        .collect();
    Ok(Json(json!({ "payments": items })))
}
