use crate::auth::{user_from_jar, AuthUser, OptionalUser};
use crate::crypto::{generate_id, generate_public_id};
use crate::error::{AppError, AppResult};
use crate::guest::{assert_under_limit, ensure_guest, guest_from_jar, GUEST_FREE_LIMIT};
use crate::plans::{assert_can_sign, retention_label};
use crate::state::AppState;
use axum::extract::{Multipart, Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::Json;
use axum_extra::extract::cookie::CookieJar;
use chrono::Utc;
use serde_json::{json, Value};
use sqlx::FromRow;

/// Map internal document status (+ version) to short Vietnamese label.
pub fn document_status_label(status: &str, version: i32) -> &'static str {
    match status {
        "EXPIRED" | "PURGED" => "Đã xóa",
        "ACTIVE" if version > 1 => "Đã ký",
        "ACTIVE" => "Chờ ký",
        "SIGNED" => "Đã ký",
        _ => "Chờ ký",
    }
}

#[derive(FromRow)]
struct DocListRow {
    id: String,
    public_id: String,
    title: Option<String>,
    status: String,
    created_at: chrono::DateTime<chrono::Utc>,
    expires_at: Option<chrono::DateTime<chrono::Utc>>,
    version: Option<i32>,
}

fn expiry_fields(state: &AppState, expires_at: Option<chrono::DateTime<Utc>>) -> Value {
    let hours = state.cfg.file_retention_hours;
    // No expiry = kept by a paid plan.
    let label = if expires_at.is_none() {
        "Lưu lâu dài".to_string()
    } else {
        retention_label(hours)
    };
    let remaining_secs = expires_at.map(|e| (e - Utc::now()).num_seconds().max(0));
    json!({
        "expiresAt": expires_at.map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)),
        "retentionHours": hours,
        "retentionLabel": label,
        "remainingSeconds": remaining_secs,
    })
}

#[derive(serde::Deserialize, Default)]
pub struct DocListQuery {
    pub q: Option<String>,
    /// "today" | "week"
    pub since: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

const DOC_FILTER: &str = r#"d.user_id = $1 AND d.status = 'ACTIVE' AND d.purged_at IS NULL
             AND ($2::TEXT IS NULL OR d.title ILIKE $2 OR d.public_id ILIKE $2)
             AND ($3::INT IS NULL OR d.created_at >= NOW() - make_interval(days => $3::INT))"#;

pub async fn list(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<DocListQuery>,
) -> AppResult<Json<Value>> {
    let like =
        q.q.as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| format!("%{}%", s.replace(['\\', '%', '_'], "")));
    let days: Option<i32> = match q.since.as_deref() {
        Some("today") => Some(1),
        Some("week") => Some(7),
        _ => None,
    };
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let offset = q.offset.unwrap_or(0).max(0);
    let total: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM documents d WHERE {DOC_FILTER}"
    ))
    .bind(&user.0.id)
    .bind(&like)
    .bind(days)
    .fetch_one(&state.db)
    .await?;
    let rows = sqlx::query_as::<_, DocListRow>(&format!(
        r#"SELECT d.id, d.public_id, d.title, d.status, d.created_at, d.expires_at,
                  (SELECT MAX(v.version) FROM document_versions v WHERE v.document_id = d.id) AS version
           FROM documents d
           WHERE {DOC_FILTER}
           ORDER BY d.created_at DESC
           LIMIT $4 OFFSET $5"#
    ))
    .bind(&user.0.id)
    .bind(&like)
    .bind(days)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.db)
    .await?;
    let shown = rows.len() as i64;

    let docs: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let version = r.version.unwrap_or(1);
            let mut v = json!({
                "id": r.id,
                "publicId": r.public_id,
                "title": r.title,
                "status": r.status,
                "statusLabel": document_status_label(&r.status, version),
                "createdAt": r.created_at,
                "version": version,
            });
            if let Value::Object(ref mut map) = v {
                if let Value::Object(extra) = expiry_fields(&state, r.expires_at) {
                    map.extend(extra);
                }
            }
            v
        })
        .collect();
    let keeps = sqlx::query_scalar::<_, String>("SELECT plan FROM users WHERE id = $1")
        .bind(&user.0.id)
        .fetch_optional(&state.db)
        .await?
        .is_some_and(|p| p != crate::plans::PLAN_FREE);
    Ok(Json(json!({
        "documents": docs,
        "total": total,
        "hasMore": offset + shown < total,
        "retentionHours": state.cfg.file_retention_hours,
        "retentionLabel": if keeps { "Gói Pro: file được lưu lâu dài".to_string() } else { retention_label(state.cfg.file_retention_hours) },
        "keepsFiles": keeps,
    })))
}

pub async fn upload(
    State(state): State<AppState>,
    user: OptionalUser,
    jar: CookieJar,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> AppResult<(CookieJar, Json<Value>)> {
    let mut title: Option<String> = None;
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut file_name: Option<String> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::bad(e.to_string()))?
    {
        let name = field.name().unwrap_or("").to_string();
        if name == "title" {
            title = Some(
                field
                    .text()
                    .await
                    .map_err(|e| AppError::bad(e.to_string()))?,
            );
        } else if name == "file" {
            file_name = field.file_name().map(|s| s.to_string());
            let ct = field.content_type().map(|s| s.to_string());
            let data = field
                .bytes()
                .await
                .map_err(|e| AppError::bad(e.to_string()))?;
            if ct.as_deref() != Some("application/pdf")
                && !file_name
                    .as_deref()
                    .unwrap_or("")
                    .to_lowercase()
                    .ends_with(".pdf")
            {
                return Err(AppError::bad("File không phải PDF"));
            }
            if data.len() > 50 * 1024 * 1024 {
                return Err(AppError::new(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "PDF quá lớn (tối đa 50MB)",
                ));
            }
            file_bytes = Some(data.to_vec());
        }
    }

    let bytes = file_bytes.ok_or_else(|| AppError::bad("Thiếu file hoặc file không hợp lệ"))?;
    if bytes.len() < 5 || &bytes[..5] != b"%PDF-" {
        return Err(AppError::bad("File không phải PDF"));
    }
    let public_id = generate_public_id();
    let doc_id = generate_id("doc_");
    let ver_id = generate_id("ver_");
    let storage_key = format!("documents/{public_id}/v1.pdf");
    let title = title
        .filter(|s| !s.trim().is_empty())
        .or(file_name)
        .unwrap_or_else(|| "Untitled".into());

    let owner = user.0.as_ref().map(|u| u.id.clone());
    let mut jar = jar;
    let mut guest_id: Option<String> = None;
    let mut guest_remaining: Option<i64> = None;
    if let Some(ref uid) = owner {
        // Registered accounts need remaining trial/plan quota to upload for signing.
        assert_can_sign(&state, uid).await?;
        crate::plans::assert_storage(&state, uid, bytes.len() as i64).await?;
    } else {
        let (j, guest) = ensure_guest(&state, jar, &headers).await?;
        jar = j;
        let used = assert_under_limit(&state, &guest, &headers).await?;
        guest_remaining = Some(GUEST_FREE_LIMIT - used);
        guest_id = Some(guest.id);
    }

    state.storage.upload(&storage_key, &bytes).await?;
    // Paid accounts keep their files; Free and guests get the retention window.
    let expires_at = crate::plans::doc_expiry(&state, owner.as_deref()).await?;

    sqlx::query(
        r#"INSERT INTO documents (id, public_id, title, status, user_id, guest_id, expires_at)
           VALUES ($1, $2, $3, 'ACTIVE', $4, $5, $6)"#,
    )
    .bind(&doc_id)
    .bind(&public_id)
    .bind(&title)
    .bind(&owner)
    .bind(guest_id.as_deref())
    .bind(expires_at)
    .execute(&state.db)
    .await?;

    sqlx::query(
        r#"INSERT INTO document_versions (id, document_id, version, storage_key, storage_driver, size_bytes)
           VALUES ($1, $2, 1, $3, 'local', $4)"#,
    )
    .bind(&ver_id)
    .bind(&doc_id)
    .bind(&storage_key)
    .bind(bytes.len() as i32)
    .execute(&state.db)
    .await?;

    let public_url = format!(
        "{}/d/{}",
        state.cfg.public_url.trim_end_matches('/'),
        public_id
    );
    let mut body = json!({
        "documentId": doc_id,
        "publicId": public_id,
        "publicUrl": public_url,
        "title": title,
        "version": 1,
        "guest": guest_id.is_some(),
        "guestRemaining": guest_remaining,
        "guestLimit": GUEST_FREE_LIMIT,
    });
    if let Value::Object(ref mut map) = body {
        if let Value::Object(extra) = expiry_fields(&state, expires_at) {
            map.extend(extra);
        }
    }
    Ok((jar, Json(body)))
}

#[derive(FromRow)]
struct DocDetail {
    id: String,
    public_id: String,
    title: Option<String>,
    status: String,
    created_at: chrono::DateTime<chrono::Utc>,
    expires_at: Option<chrono::DateTime<chrono::Utc>>,
}

pub async fn get_one(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(public_id): Path<String>,
) -> AppResult<Json<Value>> {
    let row: Option<(String, Option<String>, Option<String>)> = sqlx::query_as(
        r#"SELECT id, user_id, guest_id FROM documents WHERE public_id = $1 OR id = $1"#,
    )
    .bind(&public_id)
    .fetch_optional(&state.db)
    .await?;
    let (doc_id, owner_id, guest_id) =
        row.ok_or_else(|| AppError::not_found("Không tìm thấy tài liệu"))?;

    let mut allowed = false;
    if let Some(u) = user_from_jar(&state, &jar).await? {
        allowed = owner_id.as_deref() == Some(u.id.as_str());
    } else if let Some(g) = guest_from_jar(&state, &jar).await? {
        allowed = guest_id.as_deref() == Some(g.id.as_str());
    }
    if !allowed {
        return Err(AppError::not_found("Không tìm thấy tài liệu"));
    }

    let doc = sqlx::query_as::<_, DocDetail>(
        r#"SELECT id, public_id, title, status, created_at, expires_at FROM documents
           WHERE id = $1"#,
    )
    .bind(&doc_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Không tìm thấy tài liệu"))?;

    if doc.status == "EXPIRED" || doc.status == "PURGED" {
        return Err(AppError::coded(
            StatusCode::GONE,
            "DOCUMENT_EXPIRED",
            "File đã hết hạn lưu và bị xóa tự động",
        ));
    }

    let version: Option<(i32, String, i32)> = sqlx::query_as(
        r#"SELECT version, storage_key, size_bytes FROM document_versions
           WHERE document_id = $1 ORDER BY version DESC LIMIT 1"#,
    )
    .bind(&doc.id)
    .fetch_optional(&state.db)
    .await?;

    let (version, size) = version.map(|(v, _, s)| (v, s)).unwrap_or((1, 0));

    let file_url = format!(
        "{}/api/v1/documents/{}/file",
        state.cfg.public_url.trim_end_matches('/'),
        doc.public_id
    );

    let mut body = json!({
        "id": doc.id,
        "publicId": doc.public_id,
        "title": doc.title,
        "status": doc.status,
        "statusLabel": document_status_label(&doc.status, version),
        "createdAt": doc.created_at,
        "version": version,
        "sizeBytes": size,
        "fileUrl": file_url,
    });
    if let Value::Object(ref mut map) = body {
        if let Value::Object(extra) = expiry_fields(&state, doc.expires_at) {
            map.extend(extra);
        }
    }
    Ok(Json(body))
}

pub async fn file(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(public_id): Path<String>,
) -> AppResult<impl IntoResponse> {
    let doc: Option<(String, String, Option<String>, Option<String>)> = sqlx::query_as(
        r#"SELECT id, status, user_id, guest_id FROM documents WHERE public_id = $1 OR id = $1"#,
    )
    .bind(&public_id)
    .fetch_optional(&state.db)
    .await?;
    let (doc_id, status, owner_id, guest_id) =
        doc.ok_or_else(|| AppError::not_found("Không tìm thấy tài liệu"))?;
    if status == "EXPIRED" || status == "PURGED" {
        return Err(AppError::coded(
            StatusCode::GONE,
            "DOCUMENT_EXPIRED",
            "File đã hết hạn lưu và bị xóa tự động",
        ));
    }

    let mut allowed = false;
    if let Some(u) = user_from_jar(&state, &jar).await? {
        if owner_id.as_deref() == Some(u.id.as_str()) {
            allowed = true;
        } else {
            return Err(AppError::not_found("Không tìm thấy tài liệu"));
        }
    } else if let Some(g) = guest_from_jar(&state, &jar).await? {
        if guest_id.as_deref() == Some(g.id.as_str()) {
            allowed = true;
        }
    }
    if !allowed {
        return Err(AppError::coded(
            StatusCode::FORBIDDEN,
            "FORBIDDEN",
            "Không có quyền tải file này",
        ));
    }

    let key: Option<(String,)> = sqlx::query_as(
        r#"SELECT storage_key FROM document_versions
           WHERE document_id = $1 ORDER BY version DESC LIMIT 1"#,
    )
    .bind(&doc_id)
    .fetch_optional(&state.db)
    .await?;
    let key = key
        .ok_or_else(|| AppError::not_found("Tài liệu chưa có phiên bản"))?
        .0;
    let bytes = state.storage.read(&key).await?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/pdf"),
            (header::CACHE_CONTROL, "private, max-age=60"),
        ],
        bytes,
    ))
}

/// The owner deletes one of their documents (frees storage on paid plans).
pub async fn delete_own(
    State(state): State<AppState>,
    user: AuthUser,
    Path(public_id): Path<String>,
) -> AppResult<Json<Value>> {
    let id: String = sqlx::query_scalar(
        "SELECT id FROM documents WHERE (public_id = $1 OR id = $1) AND user_id = $2 AND purged_at IS NULL",
    )
    .bind(&public_id)
    .bind(&user.0.id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("Không tìm thấy tài liệu"))?;
    crate::retention::purge_document(&state, &id, "PURGED").await?;
    Ok(Json(json!({ "ok": true })))
}
