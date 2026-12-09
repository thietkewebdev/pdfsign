//! Hourly cleanup: delete expired document blobs and mark documents EXPIRED.

use crate::state::AppState;
use sqlx::FromRow;
use std::time::Duration;
use tokio::time::interval;

#[derive(FromRow)]
struct PurgeRow {
    id: String,
    public_id: String,
}

pub async fn purge_expired(state: &AppState) -> anyhow::Result<usize> {
    let rows = sqlx::query_as::<_, PurgeRow>(
        r#"SELECT id, public_id FROM documents
           WHERE purged_at IS NULL
             AND status <> 'PURGED'
             AND expires_at IS NOT NULL
             AND expires_at <= NOW()
           ORDER BY expires_at ASC
           LIMIT 200"#,
    )
    .fetch_all(&state.db)
    .await?;

    let mut n = 0usize;
    for row in rows {
        purge_document(state, &row.id, "EXPIRED").await?;
        n += 1;
        tracing::info!(doc = %row.public_id, "retention: purged expired document");
    }
    Ok(n)
}

/// Delete every stored version of a document and mark it gone (`EXPIRED` by
/// retention, `PURGED` when an admin deletes it).
pub async fn purge_document(
    state: &AppState,
    document_id: &str,
    status: &str,
) -> anyhow::Result<()> {
    let keys: Vec<(String,)> =
        sqlx::query_as(r#"SELECT storage_key FROM document_versions WHERE document_id = $1"#)
            .bind(document_id)
            .fetch_all(&state.db)
            .await?;
    for (key,) in keys {
        let path = state.storage.abs_path(&key);
        if let Err(e) = tokio::fs::remove_file(&path).await {
            if e.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(%key, error = %e, "purge: failed to delete blob");
            }
        }
        if let Some(parent) = path.parent() {
            let _ = tokio::fs::remove_dir(parent).await;
        }
    }
    sqlx::query(r#"UPDATE documents SET status = $2, purged_at = NOW() WHERE id = $1"#)
        .bind(document_id)
        .bind(status)
        .execute(&state.db)
        .await?;
    Ok(())
}

/// Paid plans whose paid period ended fall back to free (logged in the admin
/// audit). Files they kept get FILE_GRACE_DAYS before deletion.
pub async fn expire_plans(state: &AppState) -> anyhow::Result<usize> {
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        r#"SELECT id, email, plan FROM users
           WHERE plan <> 'free' AND plan_expires_at IS NOT NULL AND plan_expires_at <= NOW()
           LIMIT 200"#,
    )
    .fetch_all(&state.db)
    .await?;
    let mut n = 0;
    for (id, email, old_plan) in &rows {
        let mut tx = state.db.begin().await?;
        let changed = sqlx::query(
            r#"UPDATE users SET plan = 'free', plan_expires_at = NULL, quota_used = 0
               WHERE id = $1 AND plan <> 'free' AND plan_expires_at <= NOW()"#,
        )
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if changed == 0 {
            continue;
        }
        let delete_after = crate::plans::start_grace(&mut tx, id, state.cfg.file_grace_days)
            .await
            .map_err(|e| anyhow::anyhow!(e.message))?;
        sqlx::query(
            r#"INSERT INTO admin_audit (actor_email, action, target_type, target_id, target_label, detail)
               VALUES ('system', 'plan.expired', 'user', $1, $2, $3)"#,
        )
        .bind(id)
        .bind(email)
        .bind(
            serde_json::json!({ "from": old_plan, "to": "free",
                "filesDeleteAfter": delete_after.map(|t| t.to_rfc3339()) })
            .to_string(),
        )
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        n += 1;
    }
    Ok(n)
}

/// Emails during the grace period after a paid plan ended: one when it ends
/// (files kept until …), one about 7 days before the files are deleted.
pub async fn notify_file_grace(state: &AppState) -> anyhow::Result<usize> {
    // Deletion time passed: the documents' own expiry purges them; stop tracking.
    sqlx::query("UPDATE users SET files_delete_after = NULL, files_notice_stage = NULL WHERE files_delete_after <= NOW()")
        .execute(&state.db)
        .await?;
    type Row = (
        String,
        String,
        Option<String>,
        chrono::DateTime<chrono::Utc>,
        Option<String>,
    );
    let rows: Vec<Row> = sqlx::query_as(
        r#"SELECT id, email, name, files_delete_after, files_notice_stage FROM users
           WHERE files_delete_after IS NOT NULL AND plan = 'free' AND NOT is_disabled
             AND (files_notice_stage IS NULL
                  OR (files_notice_stage = 'ended' AND files_delete_after <= NOW() + INTERVAL '7 days'))
           LIMIT 200"#,
    )
    .fetch_all(&state.db)
    .await?;
    let mut n = 0;
    for (id, email, name, when, stage) in rows {
        let final_notice = stage.as_deref() == Some("ended")
            || when <= chrono::Utc::now() + chrono::Duration::days(7);
        let (msg, next) = if final_notice {
            (
                crate::mail::files_deleting_soon(
                    &state.cfg,
                    &email,
                    name.as_deref(),
                    &crate::mail::vn_date(when),
                    &format!("{id}-{}", when.timestamp()),
                ),
                "final",
            )
        } else {
            (
                crate::mail::plan_ended(
                    &state.cfg,
                    &email,
                    name.as_deref(),
                    &crate::mail::vn_date(when),
                    &format!("{id}-{}", when.timestamp()),
                ),
                "ended",
            )
        };
        if crate::mail::send(&state.cfg, msg).await.is_ok() {
            sqlx::query("UPDATE users SET files_notice_stage = $2 WHERE id = $1")
                .bind(&id)
                .bind(next)
                .execute(&state.db)
                .await?;
            n += 1;
        }
    }
    Ok(n)
}

/// One email per paid period, about 7 days before it ends.
pub async fn remind_expiring_plans(state: &AppState) -> anyhow::Result<usize> {
    type Row = (
        String,
        String,
        Option<String>,
        String,
        chrono::DateTime<chrono::Utc>,
    );
    let rows: Vec<Row> = sqlx::query_as(
        r#"SELECT id, email, name, plan, plan_expires_at FROM users
           WHERE plan <> 'free' AND NOT is_disabled AND plan_expires_at IS NOT NULL
             AND plan_expires_at > NOW() AND plan_expires_at <= NOW() + INTERVAL '7 days'
             AND plan_reminder_sent_for IS DISTINCT FROM plan_expires_at
           LIMIT 200"#,
    )
    .fetch_all(&state.db)
    .await?;
    let mut n = 0;
    for (id, email, name, plan, expires) in rows {
        let plan_name = crate::plans::plan_name(&plan);
        let key = format!("{id}-{}", expires.timestamp());
        let msg = crate::mail::plan_expiring(
            &state.cfg,
            &email,
            name.as_deref(),
            plan_name,
            &crate::mail::vn_date(expires),
            &key,
        );
        if crate::mail::send(&state.cfg, msg).await.is_ok() {
            sqlx::query("UPDATE users SET plan_reminder_sent_for = $2 WHERE id = $1")
                .bind(&id)
                .bind(expires)
                .execute(&state.db)
                .await?;
            n += 1;
        }
    }
    Ok(n)
}

pub fn spawn_cleanup_loop(state: AppState) {
    tokio::spawn(async move {
        // Run soon after boot, then hourly.
        let mut tick = interval(Duration::from_secs(3600));
        // First tick completes immediately
        loop {
            tick.tick().await;
            match purge_expired(&state).await {
                Ok(n) if n > 0 => tracing::info!(purged = n, "retention cleanup done"),
                Ok(_) => tracing::debug!("retention cleanup: nothing to purge"),
                Err(e) => tracing::error!(error = %e, "retention cleanup failed"),
            }
            if state.cfg.mail_enabled() {
                match remind_expiring_plans(&state).await {
                    Ok(n) if n > 0 => tracing::info!(reminded = n, "plan expiry reminders sent"),
                    Ok(_) => {}
                    Err(e) => tracing::error!(error = %e, "plan expiry reminders failed"),
                }
            }
            crate::routes::sepay::expire_orders(&state).await;
            crate::routes::sepay::reclassify_foreign(&state).await;
            match expire_plans(&state).await {
                Ok(n) if n > 0 => tracing::info!(expired = n, "paid plans expired to free"),
                Ok(_) => {}
                Err(e) => tracing::error!(error = %e, "plan expiry failed"),
            }
            if let Err(e) = notify_file_grace(&state).await {
                tracing::error!(error = %e, "file grace notices failed");
            }
            if let Err(e) = crate::routes::envelopes::housekeeping(&state).await {
                tracing::error!(error = %e, "signing request housekeeping failed");
            }
        }
    });
}

/// Run every scheduled job once (admin "run maintenance now" and tests).
pub async fn run_maintenance(state: &AppState) -> anyhow::Result<serde_json::Value> {
    crate::routes::sepay::expire_orders(state).await;
    let expired = expire_plans(state).await?;
    let notices = notify_file_grace(state).await?;
    let purged = purge_expired(state).await?;
    let (env_expired, env_reminded) = crate::routes::envelopes::housekeeping(state).await?;
    Ok(
        serde_json::json!({ "plansExpired": expired, "graceNotices": notices, "purged": purged,
        "requestsExpired": env_expired, "requestsReminded": env_reminded }),
    )
}
