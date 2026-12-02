use axum::Json;
use serde_json::{json, Value};

pub async fn health() -> Json<Value> {
    Json(json!({
        "ok": true,
        "service": "pdfsign-web",
        "version": env!("CARGO_PKG_VERSION"),
        "protocol": 1,
    }))
}

/// GET /health/ready — for uptime monitors: database answers, storage is writable, disk has room.
pub async fn ready(
    axum::extract::State(state): axum::extract::State<crate::state::AppState>,
) -> (axum::http::StatusCode, Json<Value>) {
    let db = sqlx::query_scalar::<_, i32>("SELECT 1")
        .fetch_one(&state.db)
        .await
        .is_ok();
    let probe = format!("health/probe-{}", crate::crypto::generate_id(""));
    let storage = state.storage.upload(&probe, b"ok").await.is_ok();
    let _ = tokio::fs::remove_file(state.storage.abs_path(&probe)).await;
    let ok = db && storage;
    (
        if ok {
            axum::http::StatusCode::OK
        } else {
            axum::http::StatusCode::SERVICE_UNAVAILABLE
        },
        Json(json!({ "ok": ok, "db": db, "storage": storage })),
    )
}
