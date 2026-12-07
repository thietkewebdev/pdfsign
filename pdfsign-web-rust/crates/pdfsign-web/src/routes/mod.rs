pub mod account;
pub mod admin;
pub mod auth;
pub mod billing;
pub mod documents;
pub mod envelopes;
pub mod guest;
pub mod health;
pub mod jobs;
pub mod oauth;
pub mod sepay;
pub mod site;
pub mod storage;
pub mod templates;
pub mod uploads;
pub mod verify;

use crate::state::AppState;
use axum::routing::{delete, get, patch, post, put};
use axum::Router;
use tower::ServiceBuilder;
use tower_http::services::ServeDir;
use tower_http::set_header::SetResponseHeaderLayer;

pub fn router(state: AppState) -> Router {
    let v1 = Router::new()
        .route("/health", get(health::health))
        .route("/health/ready", get(health::ready))
        .route("/auth/register", post(auth::register))
        .route("/auth/login", post(auth::login))
        .route("/auth/logout", post(auth::logout))
        .route("/auth/me", get(auth::me))
        .route("/auth/config", get(account::config))
        .route("/auth/forgot", post(account::forgot))
        .route("/auth/reset", post(account::reset))
        .route("/auth/verify-email", post(auth::verify_email))
        .route("/auth/verify-email/resend", post(auth::resend_verification))
        .route("/account/security", get(account::security))
        .route("/account/password", post(account::change_password))
        .route("/account/2fa/setup", post(account::totp_setup))
        .route("/account/2fa/enable", post(account::totp_enable))
        .route("/account/2fa/disable", post(account::totp_disable))
        .route("/account/api", get(account::api_info))
        .route("/account/api-keys", post(account::api_key_create))
        .route(
            "/account/api-keys/{key_id}",
            delete(account::api_key_revoke),
        )
        .route("/account/webhook", post(account::webhook_save))
        .route("/account/webhook/test", post(account::webhook_test))
        .route("/notifications", get(account::notifications))
        .route("/notifications/read", post(account::notifications_read))
        .route("/envelope-drafts", get(envelopes::drafts))
        .route(
            "/envelope-drafts/{draft_id}",
            get(envelopes::draft_get)
                .put(envelopes::draft_save)
                .delete(envelopes::draft_delete),
        )
        .route(
            "/account/sessions/revoke-others",
            post(account::revoke_other_sessions),
        )
        .route("/auth/google/start", get(oauth::start))
        .route("/auth/google/callback", get(oauth::callback))
        .route("/guest/quota", get(guest::quota))
        .route("/billing/plans", get(billing::plans))
        .route("/billing/quota", get(billing::my_quota))
        .route("/billing/payments", get(billing::my_payments))
        .route("/billing/checkout", post(sepay::checkout))
        .route("/billing/orders/{order_id}", get(sepay::order_status))
        .route("/billing/sepay/webhook", post(sepay::webhook))
        .route("/documents", get(documents::list).post(documents::upload))
        .route(
            "/documents/{public_id}",
            get(documents::get_one).delete(documents::delete_own),
        )
        .route("/documents/{public_id}/file", get(documents::file))
        .route("/uploads", post(uploads::create))
        .route("/uploads/{id}/chunks/{n}", put(uploads::put_chunk))
        .route("/uploads/{id}/finish", post(uploads::finish))
        .route("/templates", get(templates::list).post(templates::create))
        .route("/templates/preview", post(templates::preview))
        .route(
            "/templates/{id}",
            put(templates::update).delete(templates::delete),
        )
        .route(
            "/templates/{id}/image/{slot}",
            get(templates::get_image)
                .put(templates::put_image)
                .delete(templates::delete_image),
        )
        .route("/jobs", post(jobs::create))
        .route("/jobs/{job_id}/status", get(jobs::status))
        .route("/signer/handshake", post(jobs::handshake))
        .route("/signer/job", get(jobs::signer_job))
        .route("/signer/file", get(jobs::signer_file))
        .route("/signer/complete", post(jobs::complete))
        .route("/verify", post(verify::verify_upload))
        .route("/envelopes", get(envelopes::list).post(envelopes::create))
        .route("/envelopes/{env_id}", get(envelopes::detail))
        .route("/envelopes/{env_id}/cancel", post(envelopes::cancel))
        .route(
            "/envelopes/{env_id}/reminder",
            patch(envelopes::set_reminder),
        )
        .route("/envelopes/{env_id}/expiry", patch(envelopes::set_expiry))
        .route("/envelopes/{env_id}/remind", post(envelopes::remind))
        .route("/envelopes/{env_id}/audit", get(envelopes::audit))
        .route(
            "/envelopes/{env_id}/signers/{signer_id}/link",
            get(envelopes::signer_link),
        )
        .route("/envelopes/{env_id}/file", get(envelopes::sender_file))
        .route("/envelopes/{env_id}/zip", get(envelopes::download_zip))
        .route("/envelope-contacts", get(envelopes::contacts))
        .route(
            "/envelopes/{env_id}/signers/{signer_id}",
            post(envelopes::update_signer),
        )
        .route(
            "/account/branding",
            get(envelopes::branding_get).post(envelopes::branding_save),
        )
        .route("/account/branding/logo", get(envelopes::branding_logo))
        .route("/sign/{token}/logo", get(envelopes::sign_logo))
        .route("/xm/{code}", get(envelopes::verify_view))
        .route("/xm/{code}/check", post(envelopes::verify_check))
        .route("/xm/{code}/logo", get(envelopes::verify_logo))
        .route("/sign/{token}", get(envelopes::sign_view))
        .route("/sign/{token}/file", get(envelopes::sign_file))
        .route("/sign/{token}/otp", post(envelopes::otp_send))
        .route("/sign/{token}/otp/verify", post(envelopes::otp_verify))
        .route("/sign/{token}/esign", post(envelopes::esign))
        .route("/sign/{token}/job", post(envelopes::start_job))
        .route("/sign/{token}/decline", post(envelopes::decline))
        .route("/sign/{token}/audit", get(envelopes::sign_audit))
        .route("/admin/overview", get(admin::overview))
        .route("/admin/users", get(admin::list_users))
        .route("/admin/users/{user_id}/plan", post(admin::set_user_plan))
        .route(
            "/admin/users/{user_id}/status",
            post(admin::set_user_status),
        )
        .route("/admin/users/{user_id}/role", post(admin::set_user_role))
        .route(
            "/admin/users/{user_id}/reset-password",
            post(admin::reset_password),
        )
        .route(
            "/admin/users/{user_id}/limits",
            get(admin::user_limits).post(admin::set_user_limits),
        )
        .route("/admin/documents", get(admin::list_documents))
        .route(
            "/admin/documents/{public_id}",
            delete(admin::delete_document),
        )
        .route(
            "/admin/documents/{public_id}/versions",
            get(admin::document_versions),
        )
        .route(
            "/admin/documents/{public_id}/file",
            get(admin::document_file),
        )
        .route(
            "/admin/payments",
            get(admin::list_payments).post(admin::create_payment),
        )
        .route("/admin/bank-transactions", get(sepay::admin_list))
        .route(
            "/admin/bank-transactions/{tx_id}/resolve",
            post(sepay::admin_resolve),
        )
        .route("/admin/audit", get(admin::list_audit))
        .route("/admin/mail/test", post(admin::test_mail))
        .route("/admin/maintenance/run", post(admin::run_maintenance))
        .route("/storage/{*key}", get(storage::get_file));

    let assets = state.cfg.web_dist.join("assets");
    // Public installer / static downloads — not under STORAGE_DIR (no HMAC).
    let downloads = ServeDir::new(state.cfg.downloads_dir.clone());
    // Hashed file names: safe to cache forever.
    let assets = ServiceBuilder::new()
        .layer(SetResponseHeaderLayer::if_not_present(
            axum::http::header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static("public, max-age=31536000, immutable"),
        ))
        .service(ServeDir::new(assets));

    Router::new()
        .nest("/api/v1", v1)
        .route("/api/health", get(health::health))
        .route("/robots.txt", get(site::robots))
        .route(
            "/tat-nhac",
            get(envelopes::mute_link).post(envelopes::mute_link_post),
        )
        .route("/tat-nhac/bat-lai", post(envelopes::unmute_link))
        .nest_service("/downloads", downloads)
        .nest_service("/assets", assets)
        .fallback(get(site::page))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            site::site_layer,
        ))
        .with_state(state)
}
