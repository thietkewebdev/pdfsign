use std::env;
use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct Config {
    pub database_url: String,
    pub listen: String,
    pub public_url: String,
    pub storage_dir: PathBuf,
    /// Static downloads (Windows installer, etc.) — independent of STORAGE_DIR.
    pub downloads_dir: PathBuf,
    pub web_dist: PathBuf,
    pub job_expires_minutes: i64,
    pub launch_ttl_minutes: i64,
    pub max_signed_pdf_bytes: usize,
    pub cookie_secure: bool,
    pub cookie_name: String,
    pub jwt_secret: String,
    pub server_upgrade_level: Option<String>,
    pub tsa_url: Option<String>,
    /// Auto-delete uploaded/signed file blobs after this many hours (default 48).
    pub file_retention_hours: i64,
    /// One-time free signatures for newly registered accounts on plan=free.
    pub registered_trial_files: i32,
    /// Days kept files survive after a paid plan ends (FILE_GRACE_DAYS, default 30).
    pub file_grace_days: i64,
    /// Optional bearer token for admin plan endpoints (in addition to role=ADMIN).
    pub admin_token: Option<String>,
    /// Comma-separated CORS origins. Empty → derive from public_url + localhost.
    pub cors_origins: Vec<String>,
    /// Canonical public host (indexable by search engines). Other hosts get noindex.
    pub site_host: String,
    /// Emails that are always system admins (comma-separated `ADMIN_EMAILS`).
    pub admin_emails: Vec<String>,
    /// DigiMail (transactional email). No key = email features off.
    pub digimail_api_url: String,
    pub digimail_api_key: Option<String>,
    pub mail_from: String,
    pub mail_from_name: String,
    pub mail_reply_to: Option<String>,
    /// Google sign-in (OAuth 2.0 web client). Both set = "Continue with Google" on.
    pub google_client_id: Option<String>,
    pub google_client_secret: Option<String>,
    /// Overridable for tests only.
    pub google_auth_url: String,
    pub google_token_url: String,
    pub google_userinfo_url: String,
    /// SePay (VietQR bank transfer → webhook → automatic plan activation).
    /// Webhook auth: `Authorization: Apikey <SEPAY_WEBHOOK_KEY>` and/or HMAC
    /// (`X-SePay-Signature`) with SEPAY_HMAC_SECRET. Checkout is on only when a
    /// secret and the receiving bank account are both configured.
    pub sepay_webhook_key: Option<String>,
    pub sepay_hmac_secret: Option<String>,
    pub sepay_bank_account: Option<String>,
    /// Bank short name for qr.sepay.vn (e.g. MBBank, Vietcombank).
    pub sepay_bank_code: Option<String>,
    pub sepay_account_name: Option<String>,
    /// Prefix of the payment code put in the transfer content (default PDS).
    pub sepay_code_prefix: String,
}

impl Config {
    pub fn from_env() -> Self {
        let _ = dotenvy::dotenv();
        let public_url = env::var("PUBLIC_BASE_URL")
            .or_else(|_| env::var("APP_URL"))
            .unwrap_or_else(|_| "http://127.0.0.1:8080".into());
        let storage_dir =
            PathBuf::from(env::var("STORAGE_DIR").unwrap_or_else(|_| "./storage".into()));
        let downloads_dir =
            PathBuf::from(env::var("DOWNLOADS_DIR").unwrap_or_else(|_| "./downloads".into()));
        let web_dist = PathBuf::from(env::var("WEB_DIST").unwrap_or_else(|_| "web/dist".into()));

        let allow_insecure = env::var("PDFSIGN_ALLOW_INSECURE_DEV").ok().as_deref() == Some("1");
        let jwt_secret = match env::var("JWT_SECRET").or_else(|_| env::var("HMAC_SECRET")) {
            Ok(s) if s.len() >= 32 => s,
            Ok(s) if allow_insecure => {
                tracing::warn!("JWT_SECRET shorter than 32 bytes (insecure dev mode)");
                s
            }
            Ok(_) => panic!(
                "JWT_SECRET must be at least 32 characters (set PDFSIGN_ALLOW_INSECURE_DEV=1 only for local dev)"
            ),
            Err(_) if allow_insecure => {
                tracing::warn!("Using insecure default JWT_SECRET (dev only)");
                "dev-pdfsign-jwt-secret-change-me".into()
            }
            Err(_) => panic!(
                "JWT_SECRET is required (or set PDFSIGN_ALLOW_INSECURE_DEV=1 for local development)"
            ),
        };

        let cors_origins = env::var("CORS_ORIGINS")
            .ok()
            .map(|s| {
                s.split(',')
                    .map(|x| x.trim().trim_end_matches('/').to_string())
                    .filter(|x| !x.is_empty())
                    .collect::<Vec<_>>()
            })
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| {
                let mut v = vec![
                    public_url.trim_end_matches('/').to_string(),
                    "http://127.0.0.1:8080".into(),
                    "http://localhost:8080".into(),
                    "http://127.0.0.1:5173".into(),
                    "http://localhost:5173".into(),
                ];
                v.sort();
                v.dedup();
                v
            });

        Self {
            database_url: env::var("DATABASE_URL")
                .unwrap_or_else(|_| "postgres://pdfsign:pdfsign@127.0.0.1:5432/pdfsign".into()),
            listen: env::var("LISTEN").unwrap_or_else(|_| "0.0.0.0:8080".into()),
            public_url,
            storage_dir,
            downloads_dir,
            web_dist,
            job_expires_minutes: env::var("SIGNING_JOB_EXPIRES_MINUTES")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(90),
            launch_ttl_minutes: env::var("LAUNCH_TTL_MINUTES")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(15),
            max_signed_pdf_bytes: 25 * 1024 * 1024,
            cookie_secure: env::var("COOKIE_SECURE").ok().as_deref() == Some("1"),
            cookie_name: "pdfsign_session".into(),
            jwt_secret,
            server_upgrade_level: env::var("SERVER_UPGRADE_LEVEL")
                .ok()
                .filter(|s| !s.is_empty()),
            tsa_url: env::var("TSA_URL").ok().filter(|s| !s.is_empty()),
            file_retention_hours: env::var("FILE_RETENTION_HOURS")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(48),
            // Free plan: signed files per month (REGISTERED_TRIAL_FILES kept as an alias).
            registered_trial_files: env::var("FREE_MONTHLY_FILES")
                .or_else(|_| env::var("REGISTERED_TRIAL_FILES"))
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(5),
            file_grace_days: env::var("FILE_GRACE_DAYS")
                .ok()
                .and_then(|s| s.parse().ok())
                .filter(|d: &i64| *d >= 1)
                .unwrap_or(30),
            admin_token: env::var("ADMIN_TOKEN").ok().filter(|s| !s.is_empty()),
            cors_origins,
            site_host: env::var("SITE_HOST")
                .ok()
                .map(|s| s.trim().trim_end_matches('.').to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "pdfsign.vn".into()),
            admin_emails: env::var("ADMIN_EMAILS")
                .unwrap_or_default()
                .split(',')
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| s.contains('@'))
                .collect(),
            digimail_api_url: env::var("DIGIMAIL_API_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "https://api.digimail.vn".into())
                .trim_end_matches('/')
                .to_string(),
            digimail_api_key: non_empty("DIGIMAIL_API_KEY"),
            mail_from: non_empty("MAIL_FROM").unwrap_or_else(|| "no-reply@pdfsign.vn".into()),
            mail_from_name: non_empty("MAIL_FROM_NAME").unwrap_or_else(|| "PDFSign".into()),
            mail_reply_to: non_empty("MAIL_REPLY_TO").or_else(|| Some("info@pdfsign.vn".into())),
            google_client_id: non_empty("GOOGLE_CLIENT_ID"),
            google_client_secret: non_empty("GOOGLE_CLIENT_SECRET"),
            google_auth_url: non_empty("GOOGLE_AUTH_URL")
                .unwrap_or_else(|| "https://accounts.google.com/o/oauth2/v2/auth".into()),
            google_token_url: non_empty("GOOGLE_TOKEN_URL")
                .unwrap_or_else(|| "https://oauth2.googleapis.com/token".into()),
            google_userinfo_url: non_empty("GOOGLE_USERINFO_URL")
                .unwrap_or_else(|| "https://openidconnect.googleapis.com/v1/userinfo".into()),
            sepay_webhook_key: non_empty("SEPAY_WEBHOOK_KEY"),
            sepay_hmac_secret: non_empty("SEPAY_HMAC_SECRET"),
            sepay_bank_account: non_empty("SEPAY_BANK_ACCOUNT").map(|s| s.replace(' ', "")),
            sepay_bank_code: non_empty("SEPAY_BANK_CODE").or_else(|| non_empty("SEPAY_BANK_NAME")),
            sepay_account_name: non_empty("SEPAY_ACCOUNT_NAME"),
            sepay_code_prefix: non_empty("SEPAY_CODE_PREFIX")
                .map(|s| s.to_ascii_uppercase())
                .filter(|s| {
                    s.len() >= 2 && s.len() <= 8 && s.chars().all(|c| c.is_ascii_alphabetic())
                })
                .unwrap_or_else(|| "PDS".into()),
        }
    }

    pub fn mail_enabled(&self) -> bool {
        self.digimail_api_key.is_some()
    }

    pub fn google_enabled(&self) -> bool {
        self.google_client_id.is_some() && self.google_client_secret.is_some()
    }

    /// Automatic bank-transfer checkout is available.
    pub fn sepay_enabled(&self) -> bool {
        (self.sepay_webhook_key.is_some() || self.sepay_hmac_secret.is_some())
            && self.sepay_bank_account.is_some()
            && self.sepay_bank_code.is_some()
    }

    pub fn api_base(&self) -> String {
        self.public_url.trim_end_matches('/').to_string()
    }
}

fn non_empty(key: &str) -> Option<String> {
    env::var(key)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}
