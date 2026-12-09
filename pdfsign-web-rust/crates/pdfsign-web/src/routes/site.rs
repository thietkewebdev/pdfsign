//! Public website serving (SEO).
//!
//! - Prerendered pages: `web/dist/<path>/index.html` (built by `npm run build`).
//! - App routes (dashboard, documents…) get the SPA shell with `noindex`.
//! - Unknown paths get a real 404 page (status 404, not a redirect to `/`).
//! - Legacy pdfsign.vn URLs are 301-redirected; `//x` and `/x/` collapse to `/x`.
//! - Only the canonical host (`SITE_HOST`, default pdfsign.vn) is indexable:
//!   any other host (staging, raw IP) answers `X-Robots-Tag: noindex` and a
//!   `Disallow: /` robots.txt, so it can never compete with the real site.

use crate::state::AppState;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use std::path::{Path, PathBuf};

const INSTALLER: &str = "/downloads/PDFSign-setup.exe";

/// Host the request was made to (proxy-aware), lowercase, without port.
pub fn request_host(headers: &HeaderMap) -> Option<String> {
    let raw = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))?
        .to_str()
        .ok()?;
    let first = raw.split(',').next()?.trim();
    let no_port = first
        .rsplit_once(':')
        .map(|(h, p)| {
            if p.chars().all(|c| c.is_ascii_digit()) {
                h
            } else {
                first
            }
        })
        .unwrap_or(first);
    Some(no_port.trim_end_matches('.').to_ascii_lowercase())
}

fn is_canonical(state: &AppState, headers: &HeaderMap) -> bool {
    request_host(headers).as_deref() == Some(state.cfg.site_host.as_str())
}

/// Old pdfsign.vn (Next.js) URLs that must keep working after the move.
fn legacy_redirect(path: &str) -> Option<&'static str> {
    match path {
        "/api/signer/download" | "/api/download/offline" => Some(INSTALLER),
        "/opengraph-image" => Some("/og.png"),
        "/contract/create" => Some("/dashboard"),
        "/index.html" => Some("/"),
        _ if path.starts_with("/sign/") || path == "/sign" => Some("/"),
        _ if path.starts_with("/contract/") => Some("/dashboard"),
        _ => None,
    }
}

fn normalized(path: &str) -> Option<String> {
    if path.starts_with("/api/") || path.starts_with("/assets/") || path.starts_with("/downloads/")
    {
        return None;
    }
    let mut out = String::with_capacity(path.len());
    for seg in path.split('/').filter(|s| !s.is_empty()) {
        out.push('/');
        out.push_str(seg);
    }
    if out.is_empty() {
        out.push('/');
    }
    (out != path).then_some(out)
}

fn moved(location: &str) -> Response {
    (
        StatusCode::MOVED_PERMANENTLY,
        [
            (header::LOCATION, location.to_string()),
            (header::CACHE_CONTROL, "public, max-age=3600".into()),
        ],
    )
        .into_response()
}

/// Redirects + noindex for non-canonical hosts. Runs in front of every route.
pub async fn site_layer(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let canonical = is_canonical(&state, req.headers());
    if matches!(*req.method(), Method::GET | Method::HEAD) {
        let path = req.uri().path();
        let query = req
            .uri()
            .query()
            .map(|q| format!("?{q}"))
            .unwrap_or_default();
        let host = request_host(req.headers()).unwrap_or_default();
        if host == format!("www.{}", state.cfg.site_host) {
            return moved(&format!("https://{}{}{}", state.cfg.site_host, path, query));
        }
        if let Some(to) = legacy_redirect(path) {
            return moved(to);
        }
        if let Some(clean) = normalized(path) {
            if let Some(to) = legacy_redirect(&clean) {
                return moved(to);
            }
            return moved(&format!("{clean}{query}"));
        }
    }
    let mut res = next.run(req).await;
    if !canonical {
        res.headers_mut().insert(
            "x-robots-tag",
            HeaderValue::from_static("noindex, nofollow"),
        );
    }
    res
}

pub async fn robots(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let body = if is_canonical(&state, &headers) {
        format!(
            "User-agent: *\nAllow: /\nDisallow: /d/\nDisallow: /jobs/\nDisallow: /api/\nDisallow: /dashboard\nDisallow: /documents\nDisallow: /templates\nDisallow: /settings\nDisallow: /admin\n\nSitemap: https://{}/sitemap.xml\n",
            state.cfg.site_host
        )
    } else {
        "User-agent: *\nDisallow: /\n".to_string()
    };
    ([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], body).into_response()
}

fn is_app_route(path: &str) -> bool {
    const EXACT: [&str; 5] = [
        "/dashboard",
        "/documents",
        "/templates",
        "/settings",
        "/admin",
    ];
    EXACT
        .iter()
        .any(|p| path == *p || path.starts_with(&format!("{p}/")))
        || path.starts_with("/d/")
        || path.starts_with("/jobs/")
        || path == "/reset-password"
        || path == "/yeu-cau-ky"
        || path.starts_with("/yeu-cau-ky/")
        || path.starts_with("/ky/")
        || path == "/van-ban-ky"
        || path.starts_with("/van-ban-ky/")
        || path.starts_with("/xm/")
        || path == "/xac-minh-email"
}

/// Only plain slugs map to files: no dots, no traversal, no odd characters.
fn page_file(dist: &Path, path: &str) -> Option<PathBuf> {
    if path == "/" {
        return Some(dist.join("index.html"));
    }
    let rel = path.trim_start_matches('/');
    let ok = rel.split('/').all(|seg| {
        !seg.is_empty()
            && seg
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    });
    ok.then(|| dist.join(rel).join("index.html"))
}

/// Top-level static files in dist (og.png, favicon.svg, sitemap.xml…).
fn static_file(dist: &Path, path: &str) -> Option<PathBuf> {
    let name = path.strip_prefix('/')?;
    let ok = !name.contains('/')
        && !name.starts_with('.')
        && name.contains('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.');
    let blocked = matches!(name, "index.html" | "app.html" | "404.html");
    (ok && !blocked).then(|| dist.join(name))
}

fn html(status: StatusCode, bytes: Vec<u8>, noindex: bool) -> Response {
    let mut res = (
        status,
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        Body::from(bytes),
    )
        .into_response();
    if noindex {
        res.headers_mut().insert(
            "x-robots-tag",
            HeaderValue::from_static("noindex, nofollow"),
        );
    }
    res
}

/// Fallback for every non-API GET.
pub async fn page(State(state): State<AppState>, req: Request) -> Response {
    let dist = state.cfg.web_dist.clone();
    let path = req.uri().path().to_string();

    if let Some(file) = static_file(&dist, &path) {
        if let Ok(bytes) = tokio::fs::read(&file).await {
            let mime = mime_guess::from_path(&file).first_or_octet_stream();
            return (
                [
                    (header::CONTENT_TYPE, mime.essence_str().to_string()),
                    (header::CACHE_CONTROL, "public, max-age=86400".to_string()),
                ],
                bytes,
            )
                .into_response();
        }
    } else if let Some(file) = page_file(&dist, &path) {
        if let Ok(bytes) = tokio::fs::read(&file).await {
            return html(StatusCode::OK, bytes, false);
        }
    }

    if is_app_route(&path) {
        // SPA shell; fall back to index.html for builds made before prerendering.
        for name in ["app.html", "index.html"] {
            if let Ok(bytes) = tokio::fs::read(dist.join(name)).await {
                return html(StatusCode::OK, bytes, true);
            }
        }
    }

    match tokio::fs::read(dist.join("404.html")).await {
        Ok(bytes) => html(StatusCode::NOT_FOUND, bytes, true),
        Err(_) => match tokio::fs::read(dist.join("index.html")).await {
            Ok(bytes) => html(StatusCode::NOT_FOUND, bytes, true),
            Err(_) => StatusCode::NOT_FOUND.into_response(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_slashes() {
        assert_eq!(normalized("//sign-pdf").as_deref(), Some("/sign-pdf"));
        assert_eq!(normalized("/faq/").as_deref(), Some("/faq"));
        assert_eq!(normalized("/blog//x/").as_deref(), Some("/blog/x"));
        assert_eq!(normalized("/"), None);
        assert_eq!(normalized("/faq"), None);
        assert_eq!(normalized("/api/v1/x/"), None);
    }

    #[test]
    fn legacy_urls() {
        assert_eq!(legacy_redirect("/api/signer/download"), Some(INSTALLER));
        assert_eq!(legacy_redirect("/api/download/offline"), Some(INSTALLER));
        assert_eq!(legacy_redirect("/opengraph-image"), Some("/og.png"));
        assert_eq!(legacy_redirect("/sign-pdf"), None);
        assert_eq!(legacy_redirect("/signer"), None);
    }

    #[test]
    fn page_paths_are_safe() {
        let d = Path::new("/dist");
        assert_eq!(page_file(d, "/faq"), Some(d.join("faq/index.html")));
        assert_eq!(
            page_file(d, "/blog/huong-dan-ky-so-pdf-bang-usb-token"),
            Some(d.join("blog/huong-dan-ky-so-pdf-bang-usb-token/index.html"))
        );
        assert_eq!(page_file(d, "/../etc"), None);
        assert_eq!(page_file(d, "/FAQ"), None);
        assert_eq!(static_file(d, "/og.png"), Some(d.join("og.png")));
        assert_eq!(static_file(d, "/app.html"), None);
        assert_eq!(static_file(d, "/a/b.png"), None);
        assert_eq!(static_file(d, "/..png"), None);
    }

    #[test]
    fn host_parsing() {
        let mut h = HeaderMap::new();
        h.insert(header::HOST, HeaderValue::from_static("PDFSign.vn:443"));
        assert_eq!(request_host(&h).as_deref(), Some("pdfsign.vn"));
        h.insert(
            "x-forwarded-host",
            HeaderValue::from_static("pdfsign.thietkeweb.dev, proxy"),
        );
        assert_eq!(request_host(&h).as_deref(), Some("pdfsign.thietkeweb.dev"));
    }
}
