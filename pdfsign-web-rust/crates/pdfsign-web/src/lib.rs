pub mod auth;
pub mod config;
pub mod crypto;
pub mod error;
pub mod esign;
pub mod guest;
pub mod mail;
pub mod notify;
pub mod payments;
pub mod placement;
pub mod plans;
pub mod ratelimit;
pub mod retention;
pub mod routes;
pub mod services;
pub mod stamp;
pub mod state;
pub mod storage;
pub mod totp;

use crate::config::Config;
use crate::state::AppState;
use crate::storage::LocalStorage;
use sqlx::postgres::PgPoolOptions;
use std::path::PathBuf;

pub async fn build_state() -> anyhow::Result<AppState> {
    let cfg = Config::from_env();
    let storage = LocalStorage::new(&cfg);
    storage
        .ensure_root()
        .await
        .map_err(|e| anyhow::anyhow!(e.message))?;
    let db = PgPoolOptions::new()
        .max_connections(10)
        .connect(&cfg.database_url)
        .await?;

    let migr_dir = find_migrations();
    tracing::info!(dir = %migr_dir.display(), "running SQL migrations");
    sqlx::migrate::Migrator::new(migr_dir)
        .await?
        .run(&db)
        .await?;

    if !cfg.admin_emails.is_empty() {
        let promoted = sqlx::query(
            "UPDATE users SET role = 'ADMIN' WHERE lower(email) = ANY($1) AND role <> 'ADMIN'",
        )
        .bind(&cfg.admin_emails)
        .execute(&db)
        .await?
        .rows_affected();
        tracing::info!(
            admins = cfg.admin_emails.len(),
            promoted,
            "ADMIN_EMAILS applied"
        );
    }

    Ok(AppState { db, cfg, storage })
}

fn find_migrations() -> PathBuf {
    // Prefer next to the binary (deploy layout), then cwd / repo paths.
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("migrations"));
            candidates.push(dir.join("../migrations"));
            candidates.push(dir.join("../share/pdfsign-web/migrations"));
        }
    }
    candidates.extend([
        PathBuf::from("migrations"),
        PathBuf::from("pdfsign-web-rust/migrations"),
        PathBuf::from("/workspace/pdfsign-web-rust/migrations"),
        PathBuf::from("/opt/pdfsign/migrations"),
    ]);
    for p in candidates {
        if p.exists() {
            return p;
        }
    }
    PathBuf::from("migrations")
}

pub fn app(state: AppState) -> axum::Router {
    use axum::http::{header, HeaderName, HeaderValue, Method};
    use std::time::Duration;
    use tower_http::cors::{AllowOrigin, CorsLayer};
    use tower_http::limit::RequestBodyLimitLayer;
    use tower_http::trace::TraceLayer;

    let origins: Vec<HeaderValue> = state
        .cfg
        .cors_origins
        .iter()
        .filter_map(|o| o.parse().ok())
        .collect();
    // Credentials forbid Allow-Headers: *; list what the SPA / desktop send.
    let allow_headers = [
        header::CONTENT_TYPE,
        header::AUTHORIZATION,
        header::ACCEPT,
        HeaderName::from_static("x-pdfsign-fingerprint"),
        HeaderName::from_static("idempotency-key"),
        HeaderName::from_static("x-admin-token"),
    ];
    let methods = [
        Method::GET,
        Method::POST,
        Method::PUT,
        Method::PATCH,
        Method::DELETE,
        Method::OPTIONS,
    ];
    let cors = if origins.is_empty() {
        // No CORS_ORIGINS: only the site itself (and local dev servers) may call with cookies.
        let own = state.cfg.api_base();
        CorsLayer::new()
            .allow_origin(AllowOrigin::predicate(move |origin, _| {
                let o = origin.to_str().unwrap_or("");
                o == own || o.starts_with("http://localhost:") || o.starts_with("http://127.0.0.1:")
            }))
            .allow_methods(methods.clone())
            .allow_headers(allow_headers.clone())
            .allow_credentials(true)
    } else {
        CorsLayer::new()
            .allow_origin(AllowOrigin::list(origins))
            .allow_methods(methods)
            .allow_headers(allow_headers)
            .allow_credentials(true)
    };

    let hsts = state.cfg.cookie_secure;
    routes::router(state)
        .layer(axum::middleware::from_fn(
            move |req: axum::extract::Request, next: axum::middleware::Next| async move {
                let mut res = next.run(req).await;
                let h = res.headers_mut();
                let mut set = |k: &'static str, v: &'static str| {
                    h.entry(HeaderName::from_static(k))
                        .or_insert(HeaderValue::from_static(v));
                };
                set("x-content-type-options", "nosniff");
                // Pages (signing links included) may only be framed by the site itself.
                set("x-frame-options", "SAMEORIGIN");
                set("content-security-policy", "frame-ancestors 'self'");
                // Private signing links must not leak to other sites through Referer.
                set("referrer-policy", "strict-origin-when-cross-origin");
                set(
                    "permissions-policy",
                    "camera=(), microphone=(), geolocation=(), payment=()",
                );
                if hsts {
                    set(
                        "strict-transport-security",
                        "max-age=31536000; includeSubDomains",
                    );
                }
                res
            },
        ))
        .layer(crate::ratelimit::RateLimitLayer::new(
            // Requests per client IP per minute (an office behind one IP shares it).
            std::env::var("RATE_LIMIT_PER_MINUTE")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(300),
            Duration::from_secs(60),
        ))
        .layer(TraceLayer::new_for_http())
        .layer(RequestBodyLimitLayer::new(55 * 1024 * 1024))
        .layer(cors)
}
