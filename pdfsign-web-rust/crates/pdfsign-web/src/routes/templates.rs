//! Signature templates ("Mẫu chữ ký"): the look of the visible signature, per account.
//!
//! The config is pdfsign-core's `StampTemplate`, so the web preview (rendered here with the
//! same `appearance` code) is exactly what the desktop signer draws. Seal / handwritten
//! signature images are private: served to the owner through this API and to the signer app
//! only through short-lived signed URLs.

use crate::auth::{AuthUser, OptionalUser};
use crate::crypto::generate_id;
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use axum::extract::{Multipart, Path, State};
use axum::http::{header, StatusCode};
use axum::response::IntoResponse;
use axum::Json;
use chrono::Utc;
use pdfsign_core::appearance::{preview_pdf, safe_date_format, StampValues, DEFAULT_DATE_FORMAT};
use pdfsign_core::{AppearanceOptions, StampTemplate};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::FromRow;

const MAX_TEMPLATES: i64 = 20;
const MAX_IMAGE_BYTES: usize = 1024 * 1024;
const MAX_LINES: usize = 8;
const MAX_LINE_CHARS: usize = 120;

/// `{date}` formats offered in the editor (anything else is replaced by the default).
pub const DATE_FORMATS: &[(&str, &str)] = &[
    ("%d/%m/%Y %H:%M:%S", "28/11/2026 14:30:05"),
    ("%d/%m/%Y %H:%M", "28/11/2026 14:30"),
    ("%d/%m/%Y", "28/11/2026"),
    ("%H:%M:%S %d/%m/%Y", "14:30:05 28/11/2026"),
    ("Ngày %d tháng %m năm %Y", "Ngày 28 tháng 11 năm 2026"),
];

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Slot {
    Seal,
    Signature,
}

impl Slot {
    fn parse(s: &str) -> AppResult<Self> {
        match s {
            "seal" => Ok(Slot::Seal),
            "signature" => Ok(Slot::Signature),
            _ => Err(AppError::bad("Loại ảnh không hợp lệ")),
        }
    }
    fn column(self) -> &'static str {
        match self {
            Slot::Seal => "seal_key",
            Slot::Signature => "signature_key",
        }
    }
}

#[derive(FromRow)]
pub struct TemplateRow {
    pub id: String,
    pub name: String,
    pub config_json: String,
    pub seal_key: Option<String>,
    pub signature_key: Option<String>,
    pub is_default: bool,
    pub updated_at: chrono::DateTime<Utc>,
}

impl TemplateRow {
    pub fn config(&self) -> StampTemplate {
        let mut t: StampTemplate = serde_json::from_str(&self.config_json).unwrap_or_default();
        t.id = self.id.clone();
        t.name = self.name.clone();
        t
    }

    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "config": self.config(),
            "hasSeal": self.seal_key.is_some(),
            "hasSignature": self.signature_key.is_some(),
            "isDefault": self.is_default,
            "updatedAt": self.updated_at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        })
    }
}

fn valid_color(c: &str) -> bool {
    c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|ch| ch.is_ascii_hexdigit())
}

/// Clamp an untrusted config (from the browser) to what the signer can safely render.
pub fn sanitize(mut t: StampTemplate) -> StampTemplate {
    let d = StampTemplate::default();
    t.seal_image = None;
    t.signature_image = None;
    t.lines = t
        .lines
        .into_iter()
        .map(|l| l.trim().chars().take(MAX_LINE_CHARS).collect::<String>())
        .filter(|l| !l.is_empty())
        .take(MAX_LINES)
        .collect();
    if !valid_color(&t.accent_color) {
        t.accent_color = d.accent_color.clone();
    }
    if !valid_color(&t.text_color) {
        t.text_color = d.text_color.clone();
    }
    if !DATE_FORMATS.iter().any(|(f, _)| *f == t.date_format) {
        t.date_format = DEFAULT_DATE_FORMAT.into();
    }
    t.font_size = t.font_size.map(|s| s.clamp(4.0, 36.0));
    t
}

fn clean_name(name: &str) -> AppResult<String> {
    let n: String = name.trim().chars().take(60).collect();
    if n.is_empty() {
        return Err(AppError::bad("Đặt tên cho mẫu chữ ký"));
    }
    Ok(n)
}

async fn load_owned(state: &AppState, user_id: &str, id: &str) -> AppResult<TemplateRow> {
    sqlx::query_as::<_, TemplateRow>(
        r#"SELECT id, name, config_json, seal_key, signature_key, is_default, updated_at
           FROM signature_templates WHERE id = $1 AND user_id = $2"#,
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Không tìm thấy mẫu chữ ký"))
}

/// Built-in presets; `default` is what guests always get.
pub fn preset(id: &str) -> Option<StampTemplate> {
    StampTemplate::presets().into_iter().find(|p| p.id == id)
}

pub async fn list(State(state): State<AppState>, user: OptionalUser) -> AppResult<Json<Value>> {
    let rows = match &user.0 {
        Some(u) => {
            sqlx::query_as::<_, TemplateRow>(
                r#"SELECT id, name, config_json, seal_key, signature_key, is_default, updated_at
                   FROM signature_templates WHERE user_id = $1
                   ORDER BY is_default DESC, updated_at DESC"#,
            )
            .bind(&u.id)
            .fetch_all(&state.db)
            .await?
        }
        None => Vec::new(),
    };
    Ok(Json(json!({
        "templates": rows.iter().map(TemplateRow::to_json).collect::<Vec<_>>(),
        "presets": StampTemplate::presets(),
        "dateFormats": DATE_FORMATS.iter().map(|(f, ex)| json!({ "value": f, "example": ex })).collect::<Vec<_>>(),
        "canCustomize": user.0.is_some(),
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateBody {
    pub name: Option<String>,
    pub config: Option<StampTemplate>,
    pub is_default: Option<bool>,
}

pub async fn create(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<TemplateBody>,
) -> AppResult<Json<Value>> {
    let (count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM signature_templates WHERE user_id = $1")
            .bind(&user.0.id)
            .fetch_one(&state.db)
            .await?;
    if count >= MAX_TEMPLATES {
        return Err(AppError::bad("Tối đa 20 mẫu chữ ký"));
    }
    let name = clean_name(body.name.as_deref().unwrap_or("Mẫu chữ ký"))?;
    let config = sanitize(body.config.unwrap_or_default());
    let id = generate_id("tpl_");
    let first = count == 0;
    sqlx::query(
        r#"INSERT INTO signature_templates (id, user_id, name, config_json, is_default)
           VALUES ($1, $2, $3, $4, $5)"#,
    )
    .bind(&id)
    .bind(&user.0.id)
    .bind(&name)
    .bind(serde_json::to_string(&config).map_err(|e| AppError::bad(e.to_string()))?)
    .bind(first || body.is_default.unwrap_or(false))
    .execute(&state.db)
    .await?;
    if body.is_default == Some(true) && !first {
        set_only_default(&state, &user.0.id, &id).await?;
    }
    Ok(Json(load_owned(&state, &user.0.id, &id).await?.to_json()))
}

async fn set_only_default(state: &AppState, user_id: &str, id: &str) -> AppResult<()> {
    sqlx::query("UPDATE signature_templates SET is_default = (id = $2) WHERE user_id = $1")
        .bind(user_id)
        .bind(id)
        .execute(&state.db)
        .await?;
    Ok(())
}

pub async fn update(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<TemplateBody>,
) -> AppResult<Json<Value>> {
    let row = load_owned(&state, &user.0.id, &id).await?;
    let name = match body.name.as_deref() {
        Some(n) => clean_name(n)?,
        None => row.name.clone(),
    };
    let config = match body.config {
        Some(c) => sanitize(c),
        None => row.config(),
    };
    sqlx::query(
        r#"UPDATE signature_templates SET name = $3, config_json = $4, updated_at = NOW()
           WHERE id = $1 AND user_id = $2"#,
    )
    .bind(&id)
    .bind(&user.0.id)
    .bind(&name)
    .bind(serde_json::to_string(&config).map_err(|e| AppError::bad(e.to_string()))?)
    .execute(&state.db)
    .await?;
    if body.is_default == Some(true) {
        set_only_default(&state, &user.0.id, &id).await?;
    }
    Ok(Json(load_owned(&state, &user.0.id, &id).await?.to_json()))
}

async fn remove_blob(state: &AppState, key: Option<&str>) {
    if let Some(k) = key {
        if let Err(e) = tokio::fs::remove_file(state.storage.abs_path(k)).await {
            tracing::warn!(key = %k, error = %e, "template image delete failed");
        }
    }
}

pub async fn delete(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    let row = load_owned(&state, &user.0.id, &id).await?;
    sqlx::query("DELETE FROM signature_templates WHERE id = $1 AND user_id = $2")
        .bind(&id)
        .bind(&user.0.id)
        .execute(&state.db)
        .await?;
    remove_blob(&state, row.seal_key.as_deref()).await;
    remove_blob(&state, row.signature_key.as_deref()).await;
    if row.is_default {
        // Promote the most recent remaining template, if any.
        sqlx::query(
            r#"UPDATE signature_templates SET is_default = TRUE WHERE id = (
                 SELECT id FROM signature_templates WHERE user_id = $1
                 ORDER BY updated_at DESC LIMIT 1)"#,
        )
        .bind(&user.0.id)
        .execute(&state.db)
        .await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

fn image_ext(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else {
        None
    }
}

pub async fn put_image(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, slot)): Path<(String, String)>,
    mut multipart: Multipart,
) -> AppResult<Json<Value>> {
    let slot = Slot::parse(&slot)?;
    let row = load_owned(&state, &user.0.id, &id).await?;
    let mut data: Option<Vec<u8>> = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::bad(e.to_string()))?
    {
        if field.name() == Some("file") {
            let bytes = field
                .bytes()
                .await
                .map_err(|e| AppError::bad(e.to_string()))?;
            if bytes.len() > MAX_IMAGE_BYTES {
                return Err(AppError::new(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "Ảnh quá lớn (tối đa 1MB)",
                ));
            }
            data = Some(bytes.to_vec());
        }
    }
    let bytes = data.ok_or_else(|| AppError::bad("Chưa chọn ảnh"))?;
    let ext = image_ext(&bytes).ok_or_else(|| AppError::bad("Ảnh phải là PNG hoặc JPG"))?;
    // Reject images the signer could not embed before storing them.
    let probe = AppearanceOptions {
        image: Some(bytes.clone()),
        ..Default::default()
    };
    preview_pdf(
        120.0,
        40.0,
        &sample_values(None, DEFAULT_DATE_FORMAT),
        &probe,
    )
    .map_err(|_| AppError::bad("Không đọc được ảnh"))?;

    let key = format!(
        "templates/{}/{}/{}-{}.{ext}",
        user.0.id,
        id,
        if slot == Slot::Seal {
            "seal"
        } else {
            "signature"
        },
        generate_id("")
    );
    state.storage.upload(&key, &bytes).await?;
    let old = match slot {
        Slot::Seal => row.seal_key.clone(),
        Slot::Signature => row.signature_key.clone(),
    };
    sqlx::query(&format!(
        "UPDATE signature_templates SET {} = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2",
        slot.column()
    ))
    .bind(&id)
    .bind(&user.0.id)
    .bind(&key)
    .execute(&state.db)
    .await?;
    remove_blob(&state, old.as_deref()).await;
    Ok(Json(load_owned(&state, &user.0.id, &id).await?.to_json()))
}

pub async fn delete_image(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, slot)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    let slot = Slot::parse(&slot)?;
    let row = load_owned(&state, &user.0.id, &id).await?;
    let old = match slot {
        Slot::Seal => row.seal_key,
        Slot::Signature => row.signature_key,
    };
    sqlx::query(&format!(
        "UPDATE signature_templates SET {} = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2",
        slot.column()
    ))
    .bind(&id)
    .bind(&user.0.id)
    .execute(&state.db)
    .await?;
    remove_blob(&state, old.as_deref()).await;
    Ok(Json(load_owned(&state, &user.0.id, &id).await?.to_json()))
}

pub async fn get_image(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, slot)): Path<(String, String)>,
) -> AppResult<impl IntoResponse> {
    let slot = Slot::parse(&slot)?;
    let row = load_owned(&state, &user.0.id, &id).await?;
    let key = match slot {
        Slot::Seal => row.seal_key,
        Slot::Signature => row.signature_key,
    }
    .ok_or_else(|| AppError::not_found("Mẫu chưa có ảnh này"))?;
    let bytes = state.storage.read(&key).await?;
    let ct = if key.ends_with(".png") {
        "image/png"
    } else {
        "image/jpeg"
    };
    Ok((
        [
            (header::CONTENT_TYPE, ct),
            (header::CACHE_CONTROL, "private, no-store"),
        ],
        bytes,
    ))
}

/// Placeholder values for previews: the account's last signer name when known.
pub fn sample_values(signer: Option<(String, String)>, date_format: &str) -> StampValues {
    let (org, cn) = signer.unwrap_or_else(|| ("CÔNG TY TNHH MẪU".into(), "NGUYỄN VĂN A".into()));
    let now = Utc::now().with_timezone(&chrono::FixedOffset::east_opt(7 * 3600).expect("+07"));
    StampValues {
        name: if org.is_empty() {
            cn.clone()
        } else {
            org.clone()
        },
        cn,
        org,
        issuer: "Viettel-CA".into(),
        serial: "540100000ABCDEF0".into(),
        date: now.format(safe_date_format(date_format)).to_string(),
        reason: "Phê duyệt".into(),
        location: "Hà Nội".into(),
    }
}

async fn last_signer(state: &AppState, user_id: &str) -> Option<(String, String)> {
    let row: Option<(Option<String>,)> = sqlx::query_as(
        r#"SELECT j.cert_meta_json FROM signing_jobs j
           JOIN documents d ON d.id = j.document_id
           WHERE d.user_id = $1 AND j.cert_meta_json IS NOT NULL
           ORDER BY j.completed_at DESC NULLS LAST LIMIT 1"#,
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();
    let meta: Value = serde_json::from_str(row?.0.as_deref()?).ok()?;
    let s = |k: &str| {
        meta.get(k)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let (org, cn) = (s("subjectO"), s("subjectCN"));
    (!org.is_empty() || !cn.is_empty()).then_some((org, cn))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewBody {
    /// Unsaved editor state; falls back to the saved template / default.
    pub config: Option<StampTemplate>,
    /// Saved template whose images to use (owner only).
    pub template_id: Option<String>,
    /// Box size in PDF points.
    pub width: Option<f64>,
    pub height: Option<f64>,
    /// Render the initials ("ký nháy") variant.
    #[serde(default)]
    pub initials: bool,
}

pub async fn preview(
    State(state): State<AppState>,
    user: OptionalUser,
    Json(body): Json<PreviewBody>,
) -> AppResult<impl IntoResponse> {
    let mut appearance = AppearanceOptions::default();
    let mut signer = None;
    if let Some(u) = &user.0 {
        signer = last_signer(&state, &u.id).await;
        if let Some(id) = body
            .template_id
            .as_deref()
            .filter(|id| id.starts_with("tpl_"))
        {
            let row = load_owned(&state, &u.id, id).await?;
            appearance.template = row.config();
            if let Some(k) = &row.seal_key {
                appearance.image = state.storage.read(k).await.ok();
            }
            if let Some(k) = &row.signature_key {
                appearance.signature_image = state.storage.read(k).await.ok();
            }
        }
    }
    if let Some(id) = body.template_id.as_deref().and_then(preset) {
        appearance.template = id;
    }
    // Guests only ever see the default look.
    if let (Some(c), Some(_)) = (body.config, &user.0) {
        appearance.template = sanitize(c);
    }
    if body.initials {
        appearance = appearance.initials();
    }
    let w = body.width.unwrap_or(220.0).clamp(20.0, 1000.0);
    let h = body.height.unwrap_or(70.0).clamp(10.0, 600.0);
    let values = sample_values(signer, &appearance.template.date_format);
    let pdf = preview_pdf(w, h, &values, &appearance)
        .map_err(|e| AppError::bad(format!("Không dựng được xem trước: {e}")))?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/pdf"),
            (header::CACHE_CONTROL, "private, no-store"),
        ],
        pdf,
    ))
}

/// Template snapshot for a new job: (config, seal key, signature key). Guests and unknown ids
/// get the default preset; images only come from the user's own saved template.
pub async fn resolve_for_job(
    state: &AppState,
    user_id: Option<&str>,
    template_id: Option<&str>,
) -> AppResult<(StampTemplate, Option<String>, Option<String>)> {
    let Some(uid) = user_id else {
        return Ok((StampTemplate::default(), None, None));
    };
    match template_id {
        Some(id) if id.starts_with("tpl_") => {
            let row = load_owned(state, uid, id).await?;
            Ok((row.config(), row.seal_key, row.signature_key))
        }
        Some(id) => Ok((preset(id).unwrap_or_default(), None, None)),
        None => {
            // Account default, else the built-in default.
            let row = sqlx::query_as::<_, TemplateRow>(
                r#"SELECT id, name, config_json, seal_key, signature_key, is_default, updated_at
                   FROM signature_templates WHERE user_id = $1 AND is_default"#,
            )
            .bind(uid)
            .fetch_optional(&state.db)
            .await?;
            Ok(match row {
                Some(r) => (r.config(), r.seal_key.clone(), r.signature_key.clone()),
                None => (StampTemplate::default(), None, None),
            })
        }
    }
}
