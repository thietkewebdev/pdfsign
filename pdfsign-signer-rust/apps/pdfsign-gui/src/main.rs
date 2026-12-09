#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use pdfsign_app::jobs::{run_job_with, FileResult, JobEvent, SignJob};
use pdfsign_app::remote::run_remote_job_with_api;
use pdfsign_app::settings::{config_dir, Settings};
use pdfsign_app::templates::{ImageSlot, TemplateStore};
use pdfsign_app::verify_view::{verify_file, SignatureView};
use pdfsign_app::AppError;
use pdfsign_core::appearance::preview_pdf;
use pdfsign_core::ltv::UreqHttp;
use pdfsign_core::tsa::HttpTimestamper;
use pdfsign_core::{PadesLevel, StampTemplate, StampValues, Timestamper};
use pdfsign_token::{discover_present, pin_from_string, CertSelector, Module, TokenError};
use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;

/// Set by `cancel_sign`: the running batch stops before its next file.
static CANCEL_SIGN: AtomicBool = AtomicBool::new(false);

/// Deep links that arrived before the webview subscribed to `deep-link`.
static PENDING_DEEP_LINK: Mutex<Option<String>> = Mutex::new(None);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UiError {
    code: String,
    message: String,
}

const KNOWN_CODES: &[&str] = &[
    "PIN_INCORRECT",
    "PIN_LOCKED",
    "PIN_EXPIRED",
    "PIN_INVALID",
    "TOKEN_NOT_FOUND",
    "TOKEN_REMOVED",
    "NO_CERTS",
    "CERT_EXPIRED",
    "CERT_NOT_YET_VALID",
    "NO_PKCS11_DLL",
    "DEVICE_ERROR",
    "LAUNCH_USED",
    "LAUNCH_EXPIRED",
    "JOB_EXPIRED",
    "JOB_NOT_READY",
    "INVALID_TOKEN",
    "FILE_TOO_LARGE",
    "RATE_LIMITED",
    "INTEGRITY_FAILED",
];

fn support_log_path() -> PathBuf {
    config_dir().join("logs").join("pdfsign.log")
}

fn support_log(line: &str) {
    let path = support_log_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        let ts = chrono::Utc::now().to_rfc3339();
        let _ = writeln!(f, "[{ts}] {line}");
    }
}

fn ui_err(e: impl std::fmt::Display) -> UiError {
    let message = e.to_string();
    support_log(&format!("ERROR {message}"));
    let code = KNOWN_CODES
        .iter()
        .find(|c| message.contains(*c))
        .copied()
        .unwrap_or("GENERAL");
    UiError {
        code: code.into(),
        message,
    }
}

fn ui_app_err(e: AppError) -> UiError {
    let mut code = e.code_str().to_string();
    let mut message = e.to_string();
    support_log(&format!("ERROR [{code}] {message}"));
    // Token errors raised while signing arrive as "PIN_INCORRECT: Mã PIN…": surface the code
    // (the app reacts to PIN_*) and show only the sentence.
    if let Some((head, rest)) = message.split_once(": ") {
        if !head.is_empty() && head.chars().all(|c| c.is_ascii_uppercase() || c == '_') {
            code = head.to_string();
            message = rest.to_string();
        }
    }
    UiError { code, message }
}

impl From<TokenError> for UiError {
    fn from(e: TokenError) -> Self {
        support_log(&format!("ERROR [{}] {}", e.code.as_str(), e.detail));
        UiError {
            code: e.code.as_str().into(),
            message: e.user_message(),
        }
    }
}

type UiResult<T> = Result<T, UiError>;

fn store() -> TemplateStore {
    TemplateStore::new(&config_dir())
}

const QUICK_LABEL: &str = "quick";
const MAIN_LABEL: &str = "main";

fn focus(win: &tauri::WebviewWindow) {
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
}

/// Full app window (offline / batch signing, templates, verify, settings).
fn open_main(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window(MAIN_LABEL) {
        return focus(&win);
    }
    let Some(cfg) = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN_LABEL)
        .cloned()
    else {
        return;
    };
    match tauri::WebviewWindowBuilder::from_config(app, &cfg).and_then(|b| b.build()) {
        Ok(win) => {
            fit_to_screen(&win);
            focus(&win);
        }
        Err(e) => support_log(&format!("open main window: {e}")),
    }
}

/// The configured 1320×880 window is taller than many laptop screens at 125–150% scaling
/// (1366×768 → about 614 px of room), which pushed the Ký button off screen. Shrink the
/// window to fit the screen, and maximize it on small screens.
fn fit_to_screen(win: &tauri::WebviewWindow) {
    let monitor = match win.current_monitor() {
        Ok(Some(m)) => m,
        _ => match win.primary_monitor() {
            Ok(Some(m)) => m,
            _ => return,
        },
    };
    let scale = monitor.scale_factor();
    let screen_w = monitor.size().width as f64 / scale;
    // Leave room for the taskbar and the window title bar.
    let screen_h = monitor.size().height as f64 / scale - 56.0;
    if screen_w < 1180.0 || screen_h < 720.0 {
        let _ = win.maximize();
        return;
    }
    let w = 1320f64.min(screen_w * 0.94);
    let h = 880f64.min(screen_h * 0.94);
    let _ = win.set_size(tauri::LogicalSize::new(w, h));
    let _ = win.center();
}

/// Compact PIN-only window used for web signing (pdfsign:// deep links).
fn open_quick(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window(QUICK_LABEL) {
        return focus(&win);
    }
    let built = tauri::WebviewWindowBuilder::new(
        app,
        QUICK_LABEL,
        tauri::WebviewUrl::App("quick.html".into()),
    )
    .title("PDFSign - Ký số")
    .inner_size(420.0, 440.0)
    .resizable(false)
    .maximizable(false)
    .always_on_top(true)
    .center()
    .focused(true)
    .build();
    match built {
        Ok(win) => focus(&win),
        Err(e) => support_log(&format!("open quick window: {e}")),
    }
}

fn emit_deep_link(app: &tauri::AppHandle, url: &str) {
    let url = url.trim();
    if url.is_empty() {
        return;
    }
    if let Ok(mut g) = PENDING_DEEP_LINK.lock() {
        *g = Some(url.to_string());
    }
    open_quick(app);
    // A freshly created window drains PENDING_DEEP_LINK on boot; an open one gets the event.
    let _ = app.emit_to(QUICK_LABEL, "deep-link", url.to_string());
}

#[tauri::command]
fn open_main_window(app: tauri::AppHandle) {
    open_main(&app);
}

/// Drain a buffered deep link (cold start before `listen("deep-link")`).
#[tauri::command]
fn take_pending_deep_link() -> Option<String> {
    PENDING_DEEP_LINK.lock().ok().and_then(|mut g| g.take())
}

#[tauri::command]
fn support_log_file() -> String {
    support_log_path().display().to_string()
}

#[tauri::command]
fn get_settings() -> Settings {
    Settings::load(&config_dir())
}

#[tauri::command]
fn save_settings(settings: Settings) -> UiResult<()> {
    settings.save(&config_dir()).map_err(ui_err)
}

#[tauri::command]
fn config_path() -> String {
    config_dir().display().to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ModuleInfo {
    path: PathBuf,
    vendor: Option<String>,
    slots: Vec<pdfsign_token::SlotSummary>,
    error: Option<String>,
}

#[tauri::command]
async fn list_tokens(extra_module: Option<PathBuf>) -> Vec<ModuleInfo> {
    tauri::async_runtime::spawn_blocking(move || {
        let extra = extra_module.or(Settings::load(&config_dir()).last_module);
        discover_present(extra.as_deref())
            .into_iter()
            .map(
                |c| match Module::load(&c.path).and_then(|m| m.token_slots()) {
                    Ok(slots) => ModuleInfo {
                        path: c.path,
                        vendor: c.vendor,
                        slots: slots.into_iter().map(|(_, s)| s).collect(),
                        error: None,
                    },
                    Err(e) => ModuleInfo {
                        path: c.path,
                        vendor: c.vendor,
                        slots: vec![],
                        error: Some(e.code.as_str().into()),
                    },
                },
            )
            .collect()
    })
    .await
    .unwrap_or_default()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CertInfo {
    index: usize,
    display_name: String,
    subject_cn: Option<String>,
    issuer_cn: Option<String>,
    serial: String,
    valid_to: String,
    valid_now: bool,
    is_ca: bool,
}

#[tauri::command]
async fn list_certs(module: PathBuf, slot: usize) -> UiResult<Vec<CertInfo>> {
    tauri::async_runtime::spawn_blocking(move || -> UiResult<Vec<CertInfo>> {
        let m = Module::load(&module)?;
        let now = chrono::Utc::now();
        Ok(m.list_certs(slot, None)?
            .into_iter()
            .map(|c| CertInfo {
                index: c.index,
                display_name: c.summary.display_name(),
                subject_cn: c.summary.subject_cn.clone(),
                issuer_cn: c.summary.issuer_cn.clone(),
                serial: c.summary.serial.clone(),
                valid_to: c.summary.valid_to.format("%d-%m-%Y").to_string(),
                valid_now: c.summary.is_time_valid(now),
                is_ca: c.summary.is_ca,
            })
            .collect())
    })
    .await
    .map_err(ui_err)?
}

/// PDF bytes as a binary IPC response (ArrayBuffer in JS) for pdf.js.
#[tauri::command]
fn read_pdf(path: PathBuf) -> UiResult<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(
        std::fs::read(path).map_err(ui_err)?,
    ))
}

#[tauri::command]
fn list_templates() -> Vec<StampTemplate> {
    store().list()
}

#[tauri::command]
fn save_template(template: StampTemplate) -> UiResult<StampTemplate> {
    store().save(template).map_err(ui_err)
}

#[tauri::command]
fn delete_template(id: String) -> UiResult<()> {
    store().delete(&id).map_err(ui_err)
}

#[tauri::command]
fn set_template_image(id: String, slot: String, path: Option<PathBuf>) -> UiResult<StampTemplate> {
    let slot = if slot == "seal" {
        ImageSlot::Seal
    } else {
        ImageSlot::Signature
    };
    store()
        .set_image(&id, slot, path.as_deref())
        .map_err(ui_err)
}

/// Stamp preview as a one-page PDF at the box size (points), with sample values.
#[tauri::command]
fn template_preview(
    template: StampTemplate,
    width: f64,
    height: f64,
    signer: Option<String>,
) -> UiResult<tauri::ipc::Response> {
    let opts = store().appearance(&template).map_err(ui_err)?;
    let now = chrono::Utc::now().with_timezone(&pdfsign_core::sign::vn_offset());
    let values = StampValues {
        name: signer.clone().unwrap_or_else(|| "CÔNG TY TNHH MẪU".into()),
        cn: signer.unwrap_or_else(|| "Nguyễn Văn A".into()),
        org: "CÔNG TY TNHH MẪU".into(),
        issuer: "CA mẫu".into(),
        serial: "0123ABCD".into(),
        date: now
            .format(pdfsign_core::appearance::safe_date_format(
                &template.date_format,
            ))
            .to_string(),
        reason: "Phê duyệt".into(),
        location: "Hà Nội".into(),
    };
    let pdf = preview_pdf(width.max(20.0), height.max(10.0), &values, &opts).map_err(ui_err)?;
    Ok(tauri::ipc::Response::new(pdf))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignRequest {
    job: SignJob,
    template_id: String,
    module: PathBuf,
    slot: usize,
    cert_serial: String,
    pin: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    done: usize,
    total: usize,
    current: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileDone {
    index: usize,
    total: usize,
    result: FileResult,
}

/// Ask the running batch to stop; the file being signed is finished first.
#[tauri::command]
fn cancel_sign() {
    CANCEL_SIGN.store(true, Ordering::SeqCst);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileInfo {
    path: PathBuf,
    pages: usize,
    size: u64,
    /// Signatures already in the file.
    signatures: usize,
    error: Option<String>,
}

/// Page count, size and existing signatures of each PDF, for the file queue.
#[tauri::command]
async fn inspect_files(paths: Vec<PathBuf>) -> UiResult<Vec<FileInfo>> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .into_iter()
            .map(|path| match std::fs::read(&path) {
                Ok(bytes) => {
                    let pages = pdfsign_core::page_count(&bytes);
                    FileInfo {
                        size: bytes.len() as u64,
                        signatures: pdfsign_core::ltv::signature_contents(&bytes)
                            .map(|s| s.len())
                            .unwrap_or(0),
                        error: pages.as_ref().err().map(|e| e.to_string()),
                        pages: pages.unwrap_or(0),
                        path,
                    }
                }
                Err(e) => FileInfo {
                    path,
                    pages: 0,
                    size: 0,
                    signatures: 0,
                    error: Some(e.to_string()),
                },
            })
            .collect()
    })
    .await
    .map_err(ui_err)
}

/// PDF files in a folder (and its subfolders when `recursive`), sorted by path. Capped at 2000.
#[tauri::command]
async fn list_pdfs(dir: PathBuf, recursive: bool) -> UiResult<Vec<PathBuf>> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::new();
        let mut stack = vec![dir];
        while let Some(d) = stack.pop() {
            let Ok(entries) = std::fs::read_dir(&d) else {
                continue;
            };
            for e in entries.flatten() {
                let p = e.path();
                if p.is_dir() {
                    if recursive {
                        stack.push(p);
                    }
                } else if p.extension().is_some_and(|x| x.eq_ignore_ascii_case("pdf")) {
                    out.push(p);
                }
            }
        }
        out.sort();
        out.truncate(2000);
        out
    })
    .await
    .map_err(ui_err)
}

/// Save the batch result as a CSV file Excel opens directly (UTF-8 with BOM).
#[tauri::command]
fn save_report(path: PathBuf, results: Vec<ReportRow>) -> UiResult<()> {
    let cell = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
    let mut csv =
        String::from("\u{feff}File gốc,Kết quả,File đã ký,Mức ký,Thời gian (giây),Ghi chú\r\n");
    for r in results {
        csv.push_str(&format!(
            "{},{},{},{},{:.1},{}\r\n",
            cell(&r.input),
            if r.ok { "Đã ký" } else { "Lỗi" },
            cell(r.output.as_deref().unwrap_or("")),
            cell(r.level.as_deref().unwrap_or("")),
            r.millis as f64 / 1000.0,
            cell(r.error.as_deref().unwrap_or("")),
        ));
    }
    std::fs::write(path, csv).map_err(ui_err)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReportRow {
    input: String,
    output: Option<String>,
    ok: bool,
    level: Option<String>,
    error: Option<String>,
    #[serde(default)]
    millis: u64,
}

#[tauri::command]
async fn sign_job(app: tauri::AppHandle, req: SignRequest) -> UiResult<Vec<FileResult>> {
    tauri::async_runtime::spawn_blocking(move || -> UiResult<Vec<FileResult>> {
        let pin = pin_from_string(req.pin);
        let tpl = store().get(&req.template_id).unwrap_or_default();
        let appearance = store().appearance(&tpl).map_err(ui_err)?;
        let m = Module::load(&req.module)?;
        let mut signer = m.signer(
            req.slot,
            &pin,
            &CertSelector::Serial(req.cert_serial.clone()),
        )?;
        drop(pin);
        make_room_for_token_dialog(&app, MAIN_LABEL, &signer);
        // Remember the token and certificate, never the PIN.
        let mut settings = Settings::load(&config_dir());
        settings.last_module = Some(req.module.clone());
        settings.last_slot = req.slot;
        settings.last_cert_serial = Some(req.cert_serial.clone());
        let _ = settings.save(&config_dir());

        let tsa = req
            .job
            .tsa_url
            .clone()
            .filter(|u| !u.trim().is_empty())
            .map(HttpTimestamper::new);
        let http = UreqHttp::default();
        CANCEL_SIGN.store(false, Ordering::SeqCst);
        let results = run_job_with(
            &req.job,
            &appearance,
            &mut signer,
            tsa.as_ref().map(|t| t as &dyn Timestamper),
            Some(&http),
            |ev| match ev {
                JobEvent::Start {
                    index,
                    total,
                    input,
                } => {
                    if CANCEL_SIGN.load(Ordering::SeqCst) {
                        return false;
                    }
                    let _ = app.emit(
                        "sign-progress",
                        Progress {
                            done: index,
                            total,
                            current: input.display().to_string(),
                        },
                    );
                    true
                }
                JobEvent::Done {
                    index,
                    total,
                    result,
                } => {
                    let _ = app.emit(
                        "sign-file",
                        FileDone {
                            index,
                            total,
                            result: result.clone(),
                        },
                    );
                    true
                }
            },
        );
        let ok = results.iter().filter(|r| r.ok).count();
        support_log(&format!("sign_job: {ok}/{} files signed", results.len()));
        Ok(results)
    })
    .await
    .map_err(ui_err)?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebSignRequest {
    deep_link: String,
    template_id: String,
    module: PathBuf,
    slot: usize,
    cert_serial: String,
    pin: String,
    level: Option<PadesLevel>,
    tsa_url: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WebSignResult {
    signed_download_url: String,
}

/// When the token signs through Windows, its software opens its own PIN dialog: make `label`
/// the owner of that dialog and stop keeping the window on top, so the dialog is in front.
fn make_room_for_token_dialog(
    app: &tauri::AppHandle,
    label: &str,
    signer: &pdfsign_token::TokenSigner,
) {
    if !signer.via_windows_store() {
        return;
    }
    support_log("signing through the Windows certificate store");
    if let Some(win) = app.get_webview_window(label) {
        let _ = win.set_always_on_top(false);
        #[cfg(windows)]
        if let Ok(h) = win.hwnd() {
            pdfsign_token::wincert::set_parent_window(h.0 as isize);
        }
    }
}

/// Handshake → fetch job → sign with token PIN → complete (protocol v1).
#[tauri::command]
async fn web_sign(app: tauri::AppHandle, req: WebSignRequest) -> UiResult<WebSignResult> {
    tauri::async_runtime::spawn_blocking(move || -> UiResult<WebSignResult> {
        let _ = app.emit(
            "sign-progress",
            Progress {
                done: 0,
                total: 1,
                current: "web".into(),
            },
        );
        let pin = pin_from_string(req.pin);
        let tpl = store().get(&req.template_id).unwrap_or_default();
        let appearance = store().appearance(&tpl).map_err(ui_err)?;
        let m = Module::load(&req.module)?;
        let mut signer = m.signer(
            req.slot,
            &pin,
            &CertSelector::Serial(req.cert_serial.clone()),
        )?;
        drop(pin);
        make_room_for_token_dialog(&app, QUICK_LABEL, &signer);

        let mut settings = Settings::load(&config_dir());
        settings.last_module = Some(req.module.clone());
        settings.last_slot = req.slot;
        settings.last_cert_serial = Some(req.cert_serial.clone());
        let _ = settings.save(&config_dir());

        let level = req.level.unwrap_or(settings.level);
        let tsa_url = req.tsa_url.filter(|u| !u.trim().is_empty()).or_else(|| {
            if matches!(level, PadesLevel::BB) {
                None
            } else {
                Some(settings.tsa_url.clone())
            }
        });
        let tsa = tsa_url.map(HttpTimestamper::new);
        let http = UreqHttp::default();
        support_log(&format!(
            "web_sign start module={} slot={} cert={} level={}",
            req.module.display(),
            req.slot,
            req.cert_serial,
            level.as_str()
        ));
        let url = run_remote_job_with_api(
            &req.deep_link,
            Some(settings.web_api_base.as_str()),
            &appearance,
            &mut signer,
            level,
            tsa.as_ref().map(|t| t as &dyn Timestamper),
            Some(&http),
        )
        .map_err(ui_app_err)?;
        support_log("web_sign ok");
        let _ = app.emit(
            "sign-progress",
            Progress {
                done: 1,
                total: 1,
                current: "web".into(),
            },
        );
        Ok(WebSignResult {
            signed_download_url: url,
        })
    })
    .await
    .map_err(ui_err)?
}

#[tauri::command]
async fn verify(path: PathBuf) -> UiResult<Vec<SignatureView>> {
    tauri::async_runtime::spawn_blocking(move || {
        let anchors = Settings::load(&config_dir()).trust_anchors;
        verify_file(&path, &anchors).map_err(ui_err)
    })
    .await
    .map_err(ui_err)?
}

#[tauri::command]
async fn test_tsa(url: String) -> UiResult<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let token = HttpTimestamper::new(url)
            .timestamp(&[7u8; 32])
            .map_err(ui_err)?;
        Ok(format!("OK ({} byte)", token.len()))
    })
    .await
    .map_err(ui_err)?
}

#[tauri::command]
fn page_count(path: PathBuf) -> UiResult<usize> {
    let bytes = std::fs::read(path).map_err(ui_err)?;
    pdfsign_core::page_count(&bytes).map_err(ui_err)
}

fn main() {
    support_log(&format!("PDFSign {} starting", env!("CARGO_PKG_VERSION")));
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // Second instance: forward deep-link argv into the running app.
            let links: Vec<String> = argv
                .into_iter()
                .skip(1)
                .filter(|a| a.to_ascii_lowercase().starts_with("pdfsign://"))
                .collect();
            if links.is_empty() {
                // Launched again from the Start menu: show the full app.
                open_main(app);
            }
            for link in links {
                support_log("single-instance deep-link");
                emit_deep_link(app, &link);
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // Register pdfsign:// for local/dev runs (NSIS also registers on install).
            #[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
            {
                if let Err(e) = app.deep_link().register_all() {
                    support_log(&format!("deep-link register_all: {e}"));
                }
            }

            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    support_log("on_open_url deep-link");
                    emit_deep_link(&handle, url.as_ref());
                }
            });

            // Cold start: launched by pdfsign:// → only the compact window; otherwise the full app.
            let mut launched_by_link = false;
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                for url in urls {
                    support_log("get_current deep-link");
                    launched_by_link = true;
                    emit_deep_link(app.handle(), url.as_ref());
                }
            }
            if !launched_by_link {
                open_main(app.handle());
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            config_path,
            take_pending_deep_link,
            open_main_window,
            support_log_file,
            list_tokens,
            list_certs,
            read_pdf,
            list_templates,
            save_template,
            delete_template,
            set_template_image,
            template_preview,
            sign_job,
            web_sign,
            verify,
            test_tsa,
            page_count,
            cancel_sign,
            inspect_files,
            list_pdfs,
            save_report
        ])
        .run(tauri::generate_context!())
        .expect("error while running PDFSign");
}
