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

/// Paid plans whose paid period ended fall back to free (logged in the admin audit).
pub async fn expire_plans(state: &AppState) -> anyhow::Result<usize> {
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        r#"UPDATE users u SET plan = 'free', plan_expires_at = NULL, quota_used = 0
           FROM (SELECT id, plan FROM users
                 WHERE plan <> 'free' AND plan_expires_at IS NOT NULL AND plan_expires_at <= NOW()
                 FOR UPDATE) old
           WHERE u.id = old.id
           RETURNING u.id, u.email, old.plan"#,
    )
    .fetch_all(&state.db)
    .await?;
    for (id, email, old_plan) in &rows {
        let _ = sqlx::query(
            r#"INSERT INTO admin_audit (actor_email, action, target_type, target_id, target_label, detail)
               VALUES ('system', 'plan.expired', 'user', $1, $2, $3)"#,
        )
        .bind(id)
        .bind(email)
        .bind(serde_json::json!({ "from": old_plan, "to": "free" }).to_string())
        .execute(&state.db)
        .await;
    }
    Ok(rows.len())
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
            match expire_plans(&state).await {
                Ok(n) if n > 0 => tracing::info!(expired = n, "paid plans expired to free"),
                Ok(_) => {}
                Err(e) => tracing::error!(error = %e, "plan expiry failed"),
            }
        }
    });
}
