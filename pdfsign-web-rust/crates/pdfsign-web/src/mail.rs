//! Transactional email through DigiMail (`POST {DIGIMAIL_API_URL}/v1/emails`).
//!
//! Without `DIGIMAIL_API_KEY` every send is skipped (logged), so the app runs
//! the same with or without email. Templates are plain, table-free HTML that
//! renders in Gmail/Outlook, each with a text alternative.

use crate::config::Config;
use crate::state::AppState;
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Clone)]
pub struct Email {
    pub to: String,
    pub subject: String,
    pub html: String,
    pub text: String,
    /// Short label stored with the message in DigiMail (e.g. "password_reset").
    pub tag: &'static str,
    /// Same key = DigiMail sends once (safe retries).
    pub idempotency_key: Option<String>,
    /// Extra message headers (List-Unsubscribe on reminders).
    pub headers: Vec<(&'static str, String)>,
}

/// Send now; returns DigiMail's message id. `Ok(None)` when email is not configured.
pub async fn send(cfg: &Config, email: Email) -> Result<Option<String>, String> {
    let Some(key) = cfg.digimail_api_key.clone() else {
        tracing::info!(to = %mask(&email.to), tag = email.tag, "mail skipped: DIGIMAIL_API_KEY not set");
        return Ok(None);
    };
    let url = format!("{}/v1/emails", cfg.digimail_api_url);
    let mut body = json!({
        "from": cfg.mail_from,
        "from_name": cfg.mail_from_name,
        "to": email.to,
        "reply_to": cfg.mail_reply_to,
        "subject": email.subject,
        "html": email.html,
        "text": email.text,
        "stream": "transactional",
        "tags": { "app": "pdfsign", "type": email.tag },
    });
    if !email.headers.is_empty() {
        let h: serde_json::Map<String, Value> = email
            .headers
            .iter()
            .map(|(k, v)| ((*k).to_string(), Value::String(v.clone())))
            .collect();
        body["headers"] = Value::Object(h);
    }
    let body = body.to_string();
    let idem = email.idempotency_key.clone();
    let to = email.to.clone();
    let tag = email.tag;
    let res = tokio::task::spawn_blocking(move || -> Result<(u16, String), String> {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(15)))
            .http_status_as_error(false)
            .build()
            .into();
        let mut req = agent
            .post(&url)
            .header("Authorization", &format!("Bearer {key}"))
            .header("Content-Type", "application/json");
        if let Some(k) = &idem {
            req = req.header("Idempotency-Key", k);
        }
        let mut resp = req
            .send(body.as_bytes())
            .map_err(|e| format!("DigiMail request failed: {e}"))?;
        let status = resp.status().as_u16();
        let text = resp
            .body_mut()
            .with_config()
            .limit(64 * 1024)
            .read_to_string()
            .unwrap_or_default();
        Ok((status, text))
    })
    .await
    .map_err(|e| e.to_string())??;

    let (status, text) = res;
    if status == 200 || status == 202 {
        let id = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.get("id").and_then(|x| x.as_str()).map(str::to_string));
        tracing::info!(to = %mask(&to), tag, ?id, "mail queued at DigiMail");
        Ok(id)
    } else {
        let detail: String = text.chars().take(300).collect();
        tracing::warn!(to = %mask(&to), tag, status, %detail, "DigiMail refused the message");
        Err(format!("DigiMail trả lỗi {status}: {detail}"))
    }
}

/// Fire and forget: the request that triggered the email never waits on it.
pub fn send_background(state: &AppState, email: Email) {
    let cfg = state.cfg.clone();
    tokio::spawn(async move {
        // A blip at the mail service must not lose an invite or an OTP notice: try three
        // times. Refusals (4xx other than 429) are final. Idempotency keys stop duplicates.
        for wait in [0u64, 3, 20] {
            if wait > 0 {
                tokio::time::sleep(Duration::from_secs(wait)).await;
            }
            match send(&cfg, email.clone()).await {
                Ok(_) => return,
                Err(e) if e.contains("trả lỗi 4") && !e.contains("trả lỗi 429") => return,
                Err(_) => {}
            }
        }
        tracing::error!(to = %mask(&email.to), tag = email.tag, "mail not sent after 3 attempts");
    });
}

fn mask(email: &str) -> String {
    match email.split_once('@') {
        Some((u, d)) => format!("{}***@{d}", u.chars().next().unwrap_or('*')),
        None => "***".into(),
    }
}

pub fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

// ---------- templates ----------

struct Btn<'a> {
    label: &'a str,
    url: &'a str,
}

/// One-column branded layout. `body` is trusted HTML built by the callers below.
fn layout(
    cfg: &Config,
    preheader: &str,
    heading: &str,
    body: &str,
    btn: Option<Btn>,
    footnote: &str,
) -> String {
    layout_with(cfg, preheader, heading, body, btn, "", footnote)
}

/// `after`: trusted HTML placed under the button, inside the card.
fn layout_with(
    cfg: &Config,
    preheader: &str,
    heading: &str,
    body: &str,
    btn: Option<Btn>,
    after: &str,
    footnote: &str,
) -> String {
    let base = cfg.public_url.trim_end_matches('/');
    let button = btn
        .map(|b| {
            format!(
                r#"<p style="margin:28px 0"><a href="{url}" style="display:inline-block;background:#e11d48;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:10px">{label}</a></p><p style="margin:0 0 8px;font-size:12px;color:#64748b">Nút không bấm được? Mở đường dẫn này:<br><a href="{url}" style="color:#9f1239;word-break:break-all">{url}</a></p>"#,
                url = esc(b.url),
                label = esc(b.label)
            )
        })
        .unwrap_or_default();
    format!(
        r#"<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">{pre}</span>
<div style="max-width:560px;margin:0 auto;padding:32px 16px">
  <div style="margin:0 0 20px"><a href="{base}" style="text-decoration:none;color:#0f172a;font-weight:700;font-size:18px"><span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;border-radius:8px;background:#e11d48;color:#fff;margin-right:8px">&#10003;</span>PDFSign</a></div>
  <div style="background:#ffffff;border-radius:16px;padding:32px 28px;border:1px solid #e2e8f0">
    <h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">{title}</h1>
    <div style="font-size:15px;line-height:1.65;color:#334155">{body}</div>
    {button}{after}
  </div>
  <p style="margin:20px 4px 0;font-size:12px;line-height:1.6;color:#64748b">{foot}<br>PDFSign, ký số PDF online bằng USB Token. <a href="{base}" style="color:#64748b">pdfsign.vn</a>. Hỗ trợ: info@pdfsign.vn, Zalo 0984.056.777.</p>
</div></body></html>"#,
        title = esc(heading),
        pre = esc(preheader),
        base = esc(base),
        body = body,
        button = button,
        after = after,
        foot = esc(footnote),
    )
}

fn hello(name: Option<&str>) -> String {
    match name.map(str::trim).filter(|n| !n.is_empty()) {
        Some(n) => format!("Chào {},", esc(n)),
        None => "Chào bạn,".into(),
    }
}

/// `verify`: link that confirms the address (password sign-ups); the button then verifies
/// and lands on the dashboard.
pub fn welcome(cfg: &Config, to: &str, name: Option<&str>, verify: Option<&str>) -> Email {
    let base = cfg.public_url.trim_end_matches('/');
    let link = verify
        .map(str::to_string)
        .unwrap_or_else(|| format!("{base}/dashboard"));
    let (label, extra) = match verify {
        Some(_) => (
            "Xác minh email và bắt đầu",
            "<p>Bấm nút bên dưới để xác minh đây là email của bạn. Cần xác minh trước khi gửi văn bản cho người khác ký.</p>",
        ),
        None => ("Ký file đầu tiên", ""),
    };
    let html = layout(
        cfg,
        "Tài khoản PDFSign đã sẵn sàng. Ký file đầu tiên trong một phút.",
        "Tài khoản PDFSign đã sẵn sàng",
        &format!(
            "<p>{}</p><p>Gói Miễn phí cho bạn ký 5 file mỗi tháng. Ba bước để ký file đầu tiên:</p><ol style=\"padding-left:20px;margin:0 0 8px\"><li>Tải file PDF lên và kéo ô chữ ký vào chỗ cần ký.</li><li>Cài app PDFSign cho Windows (một lần, khoảng 8 MB).</li><li>Cắm USB Token, nhập PIN. Xong.</li></ol>{extra}",
            hello(name)
        ),
        Some(Btn { label, url: &link }),
        "Bạn nhận email này vì vừa tạo tài khoản PDFSign.",
    );
    let text = format!(
        "{}\n\nTài khoản PDFSign đã sẵn sàng. Gói Miễn phí: 5 file mỗi tháng.\n1. Tải PDF lên, kéo ô chữ ký vào chỗ cần ký.\n2. Cài app PDFSign cho Windows.\n3. Cắm USB Token, nhập PIN.\n\nBắt đầu: {link}\n\nHỗ trợ: info@pdfsign.vn, Zalo 0984.056.777",
        hello(name)
    );
    Email {
        to: to.into(),
        subject: "Chào mừng bạn đến với PDFSign".into(),
        html,
        text,
        tag: "welcome",
        idempotency_key: None,
        headers: Vec::new(),
    }
}

pub fn verify_email(cfg: &Config, to: &str, name: Option<&str>, link: &str) -> Email {
    simple(
        cfg,
        to,
        "Xác minh email cho tài khoản PDFSign".into(),
        "Xác minh email của bạn",
        format!(
            "<p>{}</p><p>Bấm nút bên dưới để xác minh đây là email của bạn. Link có hiệu lực 7 ngày.</p>",
            hello(name)
        ),
        format!("Xác minh email cho tài khoản PDFSign: {link}"),
        Some(("Xác minh email", link)),
        "Bạn nhận email này vì có người dùng địa chỉ này cho tài khoản PDFSign. Nếu không phải bạn, hãy bỏ qua.",
        "verify_email",
        None,
    )
}

pub fn password_changed(cfg: &Config, to: &str, name: Option<&str>) -> Email {
    let link = format!("{}/forgot-password", cfg.public_url.trim_end_matches('/'));
    simple(
        cfg,
        to,
        "Mật khẩu PDFSign vừa được đổi".into(),
        "Mật khẩu đã được đổi",
        format!(
            "<p>{}</p><p>Mật khẩu tài khoản PDFSign của bạn vừa được đổi và các thiết bị khác đã bị đăng xuất. Nếu không phải bạn làm, hãy đặt lại mật khẩu ngay.</p>",
            hello(name)
        ),
        format!("Mật khẩu PDFSign của bạn vừa được đổi. Nếu không phải bạn, đặt lại tại {link}"),
        Some(("Không phải tôi, đặt lại mật khẩu", &link)),
        "Bạn nhận email này vì mật khẩu tài khoản PDFSign vừa thay đổi.",
        "password_changed",
        None,
    )
}

pub fn password_reset(
    cfg: &Config,
    to: &str,
    name: Option<&str>,
    link: &str,
    minutes: i64,
) -> Email {
    let html = layout(
        cfg,
        "Đường dẫn đặt lại mật khẩu PDFSign, dùng một lần.",
        "Đặt lại mật khẩu",
        &format!(
            "<p>{}</p><p>Có yêu cầu đặt lại mật khẩu cho tài khoản <b>{}</b>. Bấm nút dưới đây để chọn mật khẩu mới. Đường dẫn dùng được một lần, hết hạn sau {} phút.</p>",
            hello(name),
            esc(to),
            minutes
        ),
        Some(Btn { label: "Đặt mật khẩu mới", url: link }),
        "Không phải bạn yêu cầu? Bỏ qua email này, mật khẩu hiện tại vẫn giữ nguyên.",
    );
    let text = format!(
        "{}\n\nĐặt lại mật khẩu cho {to}: {link}\nĐường dẫn dùng một lần, hết hạn sau {minutes} phút.\nKhông phải bạn yêu cầu? Bỏ qua email này.",
        hello(name)
    );
    Email {
        to: to.into(),
        subject: "Đặt lại mật khẩu PDFSign".into(),
        html,
        text,
        tag: "password_reset",
        idempotency_key: None,
        headers: Vec::new(),
    }
}

pub fn payment_confirmed(
    cfg: &Config,
    to: &str,
    plan_name: &str,
    months: u32,
    amount_vnd: i64,
    expires: &str,
    payment_id: &str,
) -> Email {
    let base = cfg.public_url.trim_end_matches('/');
    let link = format!("{base}/settings");
    let amount = format_vnd(amount_vnd);
    let html = layout(
        cfg,
        &format!("Đã nhận {amount}. Gói {plan_name} dùng tới {expires}."),
        "Đã nhận thanh toán",
        &format!(
            "<p>Cảm ơn bạn. PDFSign đã nhận thanh toán và kích hoạt gói:</p><table style=\"border-collapse:collapse;width:100%;font-size:14px;margin:8px 0\"><tr><td style=\"padding:8px 0;color:#64748b\">Gói</td><td style=\"padding:8px 0;text-align:right;font-weight:600\">{}</td></tr><tr><td style=\"padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9\">Thời hạn thêm</td><td style=\"padding:8px 0;text-align:right;font-weight:600;border-top:1px solid #f1f5f9\">{} tháng</td></tr><tr><td style=\"padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9\">Số tiền</td><td style=\"padding:8px 0;text-align:right;font-weight:600;border-top:1px solid #f1f5f9\">{}</td></tr><tr><td style=\"padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9\">Dùng tới</td><td style=\"padding:8px 0;text-align:right;font-weight:600;border-top:1px solid #f1f5f9\">{}</td></tr></table><p>Cần hóa đơn VAT, trả lời email này kèm thông tin công ty.</p>",
            esc(plan_name), months, esc(&amount), esc(expires)
        ),
        Some(Btn { label: "Xem gói của bạn", url: &link }),
        "Bạn nhận email này vì có thanh toán cho tài khoản PDFSign của bạn.",
    );
    let text = format!(
        "PDFSign đã nhận thanh toán.\nGói: {plan_name}\nThời hạn thêm: {months} tháng\nSố tiền: {amount}\nDùng tới: {expires}\n\nXem gói: {link}\nCần hóa đơn VAT, trả lời email này kèm thông tin công ty."
    );
    Email {
        to: to.into(),
        subject: format!("Đã nhận thanh toán gói {plan_name}"),
        html,
        text,
        tag: "payment_confirmed",
        idempotency_key: Some(format!("pdfsign-payment-{payment_id}")),
        headers: Vec::new(),
    }
}

pub fn plan_expiring(
    cfg: &Config,
    to: &str,
    name: Option<&str>,
    plan_name: &str,
    expires: &str,
    key: &str,
) -> Email {
    let base = cfg.public_url.trim_end_matches('/');
    let link = format!("{base}/settings");
    let html = layout(
        cfg,
        &format!("Gói {plan_name} hết hạn ngày {expires}."),
        &format!("Gói {plan_name} sắp hết hạn"),
        &format!(
            "<p>{}</p><p>Gói <b>{}</b> của bạn hết hạn ngày <b>{}</b>. Sau ngày này tài khoản về gói Miễn phí (5 file mỗi tháng), các file đã lưu được giữ thêm 30 ngày rồi tự xóa. Gia hạn để không bị gián đoạn: thanh toán VietQR trong trang Cài đặt hoặc nhắn Zalo 0984.056.777.</p>",
            hello(name),
            esc(plan_name),
            esc(expires)
        ),
        Some(Btn { label: "Gia hạn gói", url: &link }),
        "Bạn nhận email này vì gói trả phí PDFSign của bạn sắp hết hạn.",
    );
    let text = format!(
        "{}\n\nGói {plan_name} hết hạn ngày {expires}. Sau đó tài khoản về gói Miễn phí.\nGia hạn: {link} hoặc Zalo 0984.056.777.",
        hello(name)
    );
    Email {
        to: to.into(),
        subject: format!("Gói {plan_name} hết hạn ngày {expires}"),
        html,
        text,
        tag: "plan_expiring",
        idempotency_key: Some(format!("pdfsign-expiring-{key}")),
        headers: Vec::new(),
    }
}

/// The paid plan ended; kept files survive until `delete_on`.
pub fn plan_ended(cfg: &Config, to: &str, name: Option<&str>, delete_on: &str, key: &str) -> Email {
    let base = cfg.public_url.trim_end_matches('/');
    let link = format!("{base}/settings");
    let html = layout(
        cfg,
        &format!("File của bạn được giữ đến {delete_on}."),
        "Gói Pro đã hết hạn",
        &format!(
            "<p>{}</p><p>Gói Pro của bạn đã hết hạn, tài khoản chuyển về gói Miễn phí. Các file đã lưu <b>vẫn còn nguyên đến hết ngày {}</b>. Sau ngày này file sẽ bị xóa vĩnh viễn.</p><p>Gia hạn trước ngày đó để giữ toàn bộ file. Bạn cũng có thể đăng nhập để tải về những file cần giữ.</p>",
            hello(name),
            esc(delete_on)
        ),
        Some(Btn { label: "Gia hạn gói Pro", url: &link }),
        "Bạn nhận email này vì gói trả phí PDFSign của bạn vừa hết hạn.",
    );
    let text = format!(
        "{}\n\nGói Pro đã hết hạn. File đã lưu được giữ đến hết ngày {delete_on}, sau đó bị xóa.\nGia hạn: {link}",
        hello(name)
    );
    Email {
        to: to.into(),
        subject: format!("Gói Pro đã hết hạn, file được giữ đến {delete_on}"),
        html,
        text,
        tag: "plan_ended",
        idempotency_key: Some(format!("pdfsign-plan-ended-{key}")),
        headers: Vec::new(),
    }
}

/// Last reminder before kept files are deleted.
pub fn files_deleting_soon(
    cfg: &Config,
    to: &str,
    name: Option<&str>,
    delete_on: &str,
    key: &str,
) -> Email {
    let base = cfg.public_url.trim_end_matches('/');
    let link = format!("{base}/settings");
    let html = layout(
        cfg,
        &format!("File sẽ bị xóa vào {delete_on}."),
        "File của bạn sắp bị xóa",
        &format!(
            "<p>{}</p><p>Các file đã lưu trên PDFSign sẽ bị <b>xóa vĩnh viễn vào ngày {}</b> vì gói Pro đã hết hạn. Gia hạn ngay để giữ lại, hoặc đăng nhập để tải về những file cần giữ.</p>",
            hello(name),
            esc(delete_on)
        ),
        Some(Btn { label: "Gia hạn để giữ file", url: &link }),
        "Bạn nhận email này vì file của bạn trên PDFSign sắp bị xóa.",
    );
    let text = format!(
        "{}\n\nFile đã lưu sẽ bị xóa vĩnh viễn vào ngày {delete_on}. Gia hạn: {link}",
        hello(name)
    );
    Email {
        to: to.into(),
        subject: format!("File của bạn sẽ bị xóa ngày {delete_on}"),
        html,
        text,
        tag: "files_deleting",
        idempotency_key: Some(format!("pdfsign-files-deleting-{key}")),
        headers: Vec::new(),
    }
}

// ---------- signing requests ----------

/// A plain message with one button; every signing-request email uses this shape.
#[allow(clippy::too_many_arguments)]
fn simple(
    cfg: &Config,
    to: &str,
    subject: String,
    heading: &str,
    body_html: String,
    text: String,
    btn: Option<(&str, &str)>,
    foot: &str,
    tag: &'static str,
    idem: Option<String>,
) -> Email {
    let html = layout(
        cfg,
        &subject,
        heading,
        &body_html,
        btn.map(|(label, url)| Btn { label, url }),
        foot,
    );
    Email {
        to: to.into(),
        subject,
        html,
        text,
        tag,
        idempotency_key: idem,
        headers: Vec::new(),
    }
}

fn quote(msg: Option<&str>) -> String {
    match msg.map(str::trim).filter(|m| !m.is_empty()) {
        Some(m) => format!(
            r#"<p style="margin:16px 0;padding:12px 14px;border-left:3px solid #e11d48;background:#fff1f2;border-radius:6px;white-space:pre-line">{}</p>"#,
            esc(m)
        ),
        None => String::new(),
    }
}

fn method_line(method: &str) -> &'static str {
    if method == "digital" {
        "Bạn ký bằng <b>USB Token chữ ký số</b> qua app PDFSign cho Windows."
    } else {
        "Bạn ký bằng <b>chữ ký điện tử</b>: nhận mã xác thực qua email này rồi vẽ chữ ký, không cần USB Token."
    }
}

#[allow(clippy::too_many_arguments)]
pub fn envelope_invite(
    cfg: &Config,
    to: &str,
    signer_name: &str,
    sender: &str,
    title: &str,
    message: Option<&str>,
    method: &str,
    link: &str,
    deadline: &str,
    reminder: bool,
    key: &str,
) -> Email {
    let heading = if reminder {
        "Nhắc: tài liệu đang chờ bạn ký"
    } else {
        "Bạn được mời ký văn bản"
    };
    let body = format!(
        "<p>{}</p><p><b>{}</b> gửi bạn tài liệu <b>{}</b> để ký.</p>{}<p>{}</p><p style=\"font-size:13px;color:#64748b\">Hạn ký: {}.</p>",
        hello(Some(signer_name)),
        esc(sender),
        esc(title),
        quote(message),
        method_line(method),
        esc(deadline)
    );
    let text = format!(
        "Chào {signer_name},\n\n{sender} gửi bạn tài liệu \"{title}\" để ký.\n{}\nMở để xem và ký: {link}\nHạn ký: {deadline}.",
        message.map(|m| format!("\nLời nhắn: {m}\n")).unwrap_or_default()
    );
    simple(
        cfg,
        to,
        format!(
            "{}{sender} mời bạn ký: {title}",
            if reminder { "Nhắc: " } else { "" }
        ),
        heading,
        body,
        text,
        Some(("Xem và ký văn bản", link)),
        "Chỉ bạn nhận được đường dẫn này. Đừng chuyển tiếp email cho người khác.",
        if reminder {
            "envelope_reminder"
        } else {
            "envelope_invite"
        },
        Some(format!(
            "pdfsign-env-{}-{key}",
            if reminder { "remind" } else { "invite" }
        )),
    )
}

pub fn envelope_otp(cfg: &Config, to: &str, name: &str, code: &str, title: &str) -> Email {
    let body = format!(
        "<p>{}</p><p>Mã xác thực để ký điện tử tài liệu <b>{}</b>:</p><p style=\"font-size:32px;font-weight:700;letter-spacing:8px;margin:12px 0;color:#0f172a\">{}</p><p>Mã có hiệu lực 10 phút. Nếu bạn không yêu cầu, hãy bỏ qua email này.</p>",
        hello(Some(name)),
        esc(title),
        esc(code)
    );
    let text = format!("Mã xác thực ký văn bản \"{title}\": {code}\nHiệu lực 10 phút.");
    simple(
        cfg,
        to,
        format!("{code} là mã xác thực ký văn bản"),
        "Mã xác thực chữ ký điện tử",
        body,
        text,
        None,
        "Không chia sẻ mã này với bất kỳ ai, kể cả nhân viên PDFSign.",
        "envelope_otp",
        None,
    )
}

pub fn envelope_completed(
    cfg: &Config,
    to: &str,
    name: &str,
    title: &str,
    link: &str,
    key: &str,
) -> Email {
    let body = format!(
        "<p>{}</p><p>Tất cả các bên đã ký xong văn bản <b>{}</b>. Bạn có thể tải bản đã ký và xem chứng từ ký (ai ký, lúc nào, bằng cách nào).</p>",
        hello(Some(name)),
        esc(title)
    );
    let text = format!("Tất cả các bên đã ký xong \"{title}\". Tải bản đã ký: {link}");
    simple(
        cfg,
        to,
        format!("Đã ký xong: {title}"),
        "Văn bản đã được ký đầy đủ",
        body,
        text,
        Some(("Tải văn bản đã ký", link)),
        "Bạn nhận email này vì là một bên của văn bản ký trên PDFSign.",
        "envelope_completed",
        Some(format!("pdfsign-env-done-{key}")),
    )
}

pub fn envelope_progress(
    cfg: &Config,
    to: &str,
    title: &str,
    who: &str,
    link: &str,
    key: &str,
) -> Email {
    let body = format!(
        "<p><b>{}</b> đã ký văn bản <b>{}</b>. PDFSign đã gửi lời mời đến người ký tiếp theo.</p>",
        esc(who),
        esc(title)
    );
    let text = format!("{who} đã ký \"{title}\". Theo dõi: {link}");
    simple(
        cfg,
        to,
        format!("{who} đã ký: {title}"),
        "Có người vừa ký",
        body,
        text,
        Some(("Xem tiến độ", link)),
        "Bạn nhận email này vì đã gửi văn bản ký trên PDFSign.",
        "envelope_progress",
        Some(format!("pdfsign-env-progress-{key}")),
    )
}

pub fn envelope_declined(
    cfg: &Config,
    to: &str,
    title: &str,
    who: &str,
    reason: Option<&str>,
    link: &str,
    key: &str,
) -> Email {
    let body = format!(
        "<p><b>{}</b> đã từ chối ký văn bản <b>{}</b>. Văn bản ký đã dừng.</p>{}",
        esc(who),
        esc(title),
        quote(reason)
    );
    let text = format!(
        "{who} đã từ chối ký \"{title}\".{}\nXem: {link}",
        reason.map(|r| format!(" Lý do: {r}")).unwrap_or_default()
    );
    simple(
        cfg,
        to,
        format!("{who} từ chối ký: {title}"),
        "Một người đã từ chối ký",
        body,
        text,
        Some(("Xem văn bản", link)),
        "Bạn nhận email này vì đã gửi văn bản ký trên PDFSign.",
        "envelope_declined",
        Some(format!("pdfsign-env-declined-{key}")),
    )
}

pub fn envelope_stopped(
    cfg: &Config,
    to: &str,
    name: &str,
    title: &str,
    sender: &str,
    expired: bool,
    key: &str,
) -> Email {
    let (subject, heading, body) = if expired {
        (
            format!("Hết hạn ký: {title}"),
            "Văn bản ký đã hết hạn",
            format!(
                "<p>{}</p><p>Văn bản <b>{}</b> đã quá hạn mà chưa đủ chữ ký nên đã dừng.</p>",
                hello(Some(name)),
                esc(title)
            ),
        )
    } else {
        (
            format!("{sender} đã hủy việc ký: {title}"),
            "Văn bản ký đã bị hủy",
            format!(
                "<p>{}</p><p><b>{}</b> đã hủy văn bản <b>{}</b>. Bạn không cần ký nữa.</p>",
                hello(Some(name)),
                esc(sender),
                esc(title)
            ),
        )
    };
    let text = format!("{subject}.");
    simple(
        cfg,
        to,
        subject,
        heading,
        body,
        text,
        None,
        "Bạn nhận email này vì liên quan đến một văn bản ký trên PDFSign.",
        "envelope_stopped",
        Some(format!("pdfsign-env-stopped-{key}")),
    )
}

/// "Chào Nguyễn Văn An," with the full name, otherwise "Chào anh/chị," (plain text).
fn greeting_full(name: Option<&str>) -> String {
    match name.map(str::trim).filter(|n| !n.is_empty()) {
        Some(n) => format!("Chào {n},"),
        None => "Chào anh/chị,".into(),
    }
}

/// Contract expiry reminder to the document's owner. `mute_link` is the one-click
/// "Tắt nhắc" link in the body; `unsubscribe` (another single-use link) goes in the
/// List-Unsubscribe header for one-click unsubscribe in Gmail/Outlook.
#[allow(clippy::too_many_arguments)]
pub fn contract_expiring(
    cfg: &Config,
    to: &str,
    full_name: Option<&str>,
    title: &str,
    expiry: &str,
    days: i64,
    link: &str,
    mute_link: &str,
    unsubscribe: &str,
    key: &str,
) -> Email {
    let left = if days <= 0 {
        "hôm nay".to_string()
    } else {
        format!("còn {days} ngày")
    };
    let body = format!(
        "<p>{}</p><p>Hợp đồng <b>{}</b> sắp hết hiệu lực.</p><p><b>Hiệu lực đến {}</b> ({}).</p>",
        esc(&greeting_full(full_name)),
        esc(title),
        esc(expiry),
        esc(&left)
    );
    let after = format!(
        r#"<p style="margin:16px 0 0;font-size:13px"><a href="{}" style="color:#64748b">Tắt nhắc cho hợp đồng này</a></p>"#,
        esc(mute_link)
    );
    let subject = "Hợp đồng sắp hết hiệu lực".to_string();
    let html = layout_with(
        cfg,
        &format!("{title}: hiệu lực đến {expiry}"),
        &subject,
        &body,
        Some(Btn {
            label: "Xem hợp đồng",
            url: link,
        }),
        &after,
        "Bạn nhận email này vì đã ghi ngày hết hiệu lực cho hợp đồng trong Sổ văn bản trên PDFSign.",
    );
    let name_line = greeting_full(full_name);
    let text = format!(
        "{name_line}\n\nHợp đồng \"{title}\" sắp hết hiệu lực.\nHiệu lực đến {expiry} ({left}).\n\nXem hợp đồng: {link}\nTắt nhắc cho hợp đồng này: {mute_link}"
    );
    Email {
        to: to.into(),
        subject,
        html,
        text,
        tag: "contract_expiring",
        idempotency_key: Some(format!("pdfsign-contract-expiry-{key}")),
        headers: vec![
            ("List-Unsubscribe", format!("<{unsubscribe}>")),
            ("List-Unsubscribe-Post", "List-Unsubscribe=One-Click".into()),
        ],
    }
}

pub fn test_message(cfg: &Config, to: &str) -> Email {
    let html = layout(
        cfg,
        "Email thử từ trang quản trị PDFSign.",
        "Gửi mail đã hoạt động",
        "<p>Đây là email thử gửi từ trang quản trị PDFSign qua DigiMail. Nhận được email này nghĩa là cấu hình gửi mail đã đúng.</p>",
        None,
        "Email thử, không cần trả lời.",
    );
    Email {
        to: to.into(),
        subject: "Email thử từ PDFSign".into(),
        html,
        text: "Đây là email thử gửi từ trang quản trị PDFSign qua DigiMail. Cấu hình gửi mail đã đúng.".into(),
        tag: "test",
        idempotency_key: None,
        headers: Vec::new(),
    }
}

pub fn format_vnd(n: i64) -> String {
    let s = n.abs().to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push('.');
        }
        out.push(c);
    }
    format!("{}{out}đ", if n < 0 { "-" } else { "" })
}

/// dd/mm/yyyy in Vietnam time.
pub fn vn_date(t: chrono::DateTime<chrono::Utc>) -> String {
    (t + chrono::Duration::hours(7))
        .format("%d/%m/%Y")
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vnd() {
        assert_eq!(format_vnd(0), "0đ");
        assert_eq!(format_vnd(49_000), "49.000đ");
        assert_eq!(format_vnd(1_990_000), "1.990.000đ");
    }

    #[test]
    fn escapes_names() {
        assert_eq!(hello(Some("<b>x</b>")), "Chào &lt;b&gt;x&lt;/b&gt;,");
        assert_eq!(hello(Some("  ")), "Chào bạn,");
    }

    #[test]
    fn expiry_reminder_wording() {
        std::env::set_var("PDFSIGN_ALLOW_INSECURE_DEV", "1");
        let cfg = Config::from_env();
        let m = contract_expiring(
            &cfg,
            "a@x.vn",
            Some("Nguyễn Văn An"),
            "HĐ dịch vụ",
            "31/12/2026",
            7,
            "https://x/v",
            "https://x/tat-nhac?t=1",
            "https://x/tat-nhac?t=2",
            "k",
        );
        assert_eq!(m.subject, "Hợp đồng sắp hết hiệu lực");
        assert!(
            m.html.contains("Chào Nguyễn Văn An,") && m.html.contains("Hiệu lực đến 31/12/2026")
        );
        assert!(
            m.html.contains("Tắt nhắc cho hợp đồng này")
                && m.text.contains("https://x/tat-nhac?t=1")
        );
        assert!(m
            .headers
            .contains(&("List-Unsubscribe", "<https://x/tat-nhac?t=2>".to_string())));
        assert!(m.headers.contains(&(
            "List-Unsubscribe-Post",
            "List-Unsubscribe=One-Click".to_string()
        )));
        let m = contract_expiring(
            &cfg,
            "a@x.vn",
            Some("  "),
            "HĐ",
            "31/12/2026",
            7,
            "l",
            "m",
            "u",
            "k",
        );
        assert!(m.html.contains("Chào anh/chị,") && m.text.starts_with("Chào anh/chị,"));
    }

    #[test]
    fn masks() {
        assert_eq!(mask("lan.nguyen@gmail.com"), "l***@gmail.com");
    }
}
