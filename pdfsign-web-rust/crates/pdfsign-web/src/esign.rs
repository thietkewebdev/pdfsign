//! Electronic signatures for signers without a USB token.
//!
//! The signer proves control of their email with a one-time code and draws
//! their signature. PDFSign then applies a PAdES signature with the platform's
//! own key ("PDFSign E-Signature"): the visible box shows the drawn signature,
//! the signer's name, the verified email and the time, and the cryptographic
//! seal makes any later change to the document detectable. Because it is an
//! incremental update, token signatures before or after it stay valid.
//!
//! Key: ESIGN_KEY_FILE + ESIGN_CERT_FILE (PEM; e.g. an organisation certificate
//! issued by a CA), otherwise a self-signed key generated once and kept under
//! STORAGE_DIR/keys/.

use crate::error::{AppError, AppResult};
use crate::placement::{PageSpec as WebPage, Placement};
use crate::state::AppState;
use chrono::{DateTime, Utc};
use pdfsign_core::soft::SoftSigner;
use pdfsign_core::{
    AppearanceOptions, PageSpec, RawSigner, RectPct, SignOptions, StampLayout, StampTemplate,
    TextAlign,
};
use std::path::PathBuf;
use std::sync::OnceLock;

static KEY: OnceLock<(String, Vec<u8>)> = OnceLock::new();

fn key_paths(state: &AppState) -> (PathBuf, PathBuf) {
    match (
        std::env::var("ESIGN_KEY_FILE"),
        std::env::var("ESIGN_CERT_FILE"),
    ) {
        (Ok(k), Ok(c)) if !k.trim().is_empty() && !c.trim().is_empty() => (k.into(), c.into()),
        _ => {
            let dir = state.cfg.storage_dir.join("keys");
            (dir.join("esign.key.pem"), dir.join("esign.cert.pem"))
        }
    }
}

/// Load (or create once) the platform signing key: (PKCS#8 PEM key, cert bytes).
async fn platform_key(state: &AppState) -> AppResult<&'static (String, Vec<u8>)> {
    if let Some(k) = KEY.get() {
        return Ok(k);
    }
    let (key_path, cert_path) = key_paths(state);
    let loaded = match (
        tokio::fs::read_to_string(&key_path).await,
        tokio::fs::read(&cert_path).await,
    ) {
        (Ok(k), Ok(c)) => (k, c),
        _ => {
            tracing::info!(path = %key_path.display(), "generating platform e-signature key");
            let (k, c) = tokio::task::spawn_blocking(generate_self_signed)
                .await
                .map_err(|e| AppError::internal(e.to_string()))??;
            if let Some(dir) = key_path.parent() {
                tokio::fs::create_dir_all(dir)
                    .await
                    .map_err(|e| AppError::internal(e.to_string()))?;
            }
            tokio::fs::write(&key_path, &k)
                .await
                .map_err(|e| AppError::internal(e.to_string()))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&key_path, std::fs::Permissions::from_mode(0o600));
            }
            tokio::fs::write(&cert_path, &c)
                .await
                .map_err(|e| AppError::internal(e.to_string()))?;
            (k, c.into_bytes())
        }
    };
    Ok(KEY.get_or_init(|| loaded))
}

/// Self-signed RSA-2048 certificate "PDFSign E-Signature", valid 10 years.
fn generate_self_signed() -> AppResult<(String, String)> {
    use der::{Decode, Encode, EncodePem};
    use rsa::pkcs8::{EncodePrivateKey, LineEnding};
    use std::str::FromStr;
    use x509_cert::builder::{Builder, CertificateBuilder, Profile};
    use x509_cert::name::Name;
    use x509_cert::serial_number::SerialNumber;
    use x509_cert::spki::SubjectPublicKeyInfoOwned;
    use x509_cert::time::Validity;

    let err = |e: &dyn std::fmt::Display| AppError::internal(format!("e-sign key: {e}"));
    let mut rng = rand::rngs::OsRng;
    let key = rsa::RsaPrivateKey::new(&mut rng, 2048).map_err(|e| err(&e))?;
    let pub_der = rsa::pkcs8::EncodePublicKey::to_public_key_der(&key.to_public_key())
        .map_err(|e| err(&e))?;
    let spki = SubjectPublicKeyInfoOwned::from_der(pub_der.as_bytes()).map_err(|e| err(&e))?;
    let subject = Name::from_str("CN=PDFSign E-Signature,O=PDFSign,C=VN").map_err(|e| err(&e))?;
    let mut serial = [0u8; 16];
    rand::RngCore::fill_bytes(&mut rng, &mut serial);
    serial[0] &= 0x7f;
    let validity = Validity::from_now(std::time::Duration::from_secs(10 * 365 * 24 * 3600))
        .map_err(|e| err(&e))?;
    let signer = rsa::pkcs1v15::SigningKey::<sha2::Sha256>::new(key.clone());
    let builder = CertificateBuilder::new(
        Profile::Root,
        SerialNumber::new(&serial).map_err(|e| err(&e))?,
        validity,
        subject,
        spki,
        &signer,
    )
    .map_err(|e| err(&e))?;
    let cert = builder
        .build::<rsa::pkcs1v15::Signature>()
        .map_err(|e| err(&e))?;
    let _ = cert.to_der().map_err(|e| err(&e))?;
    let cert_pem = cert.to_pem(LineEnding::LF).map_err(|e| err(&e))?;
    let key_pem = key.to_pkcs8_pem(LineEnding::LF).map_err(|e| err(&e))?;
    Ok((key_pem.to_string(), cert_pem))
}

/// TSA for e-signatures and the final document timestamp. ESIGN_TIMESTAMP=0 turns it off;
/// otherwise TSA_URL, else a public TSA.
pub fn timestamp_url(state: &AppState) -> Option<String> {
    match std::env::var("ESIGN_TIMESTAMP")
        .ok()
        .as_deref()
        .map(str::trim)
    {
        Some("0") | Some("off") | Some("false") => None,
        _ => Some(
            state
                .cfg
                .tsa_url
                .clone()
                .unwrap_or_else(|| "http://timestamp.digicert.com".into()),
        ),
    }
}

/// Add a PAdES document timestamp (locks the finished file). Best effort.
pub async fn document_timestamp(state: &AppState, pdf: Vec<u8>) -> Option<Vec<u8>> {
    let url = timestamp_url(state)?;
    tokio::task::spawn_blocking(move || {
        let tsa = pdfsign_core::tsa::HttpTimestamper::new(url);
        pdfsign_core::ltv::add_document_timestamp(&pdf, &tsa as &dyn pdfsign_core::Timestamper)
    })
    .await
    .ok()?
    .map_err(|e| tracing::warn!(error = %e, "document timestamp skipped"))
    .ok()
}

/// Who signs electronically and what to show in their box(es).
pub struct ESigner<'a> {
    pub name: &'a str,
    pub email: &'a str,
    /// "Chức vụ, Tổ chức" shown under the name when acting for an organisation.
    pub org_line: Option<String>,
    pub signature_png: Vec<u8>,
    pub boxes: &'a [Placement],
    pub signed_at: DateTime<Utc>,
    pub envelope_title: &'a str,
}

fn to_core(p: &Placement) -> (PageSpec, RectPct) {
    let page = match p.page {
        WebPage::Last => PageSpec::Last,
        WebPage::Number(n) => PageSpec::Number(n),
    };
    (
        page,
        RectPct {
            x: p.rect_pct.x,
            y: p.rect_pct.y,
            w: p.rect_pct.w,
            h: p.rect_pct.h,
        },
    )
}

/// Apply the electronic signature to `pdf` (incremental update) and return the new bytes.
pub async fn apply(state: &AppState, pdf: Vec<u8>, s: ESigner<'_>) -> AppResult<Vec<u8>> {
    let tsa_url = timestamp_url(state);
    let (key_pem, cert) = platform_key(state).await?;
    let first = s
        .boxes
        .first()
        .ok_or_else(|| AppError::bad("Người ký chưa có ô chữ ký"))?;
    let (page, rect) = to_core(first);
    let initials: Vec<(PageSpec, RectPct)> = s.boxes.iter().skip(1).map(to_core).collect();
    let template = StampTemplate {
        id: "esign".into(),
        name: "Ký điện tử".into(),
        lines: {
            let mut l = vec!["Ký điện tử: {name}".to_string()];
            if let Some(o) = &s.org_line {
                l.push(o.clone());
            }
            l.push(s.email.to_string());
            l.push("Thời gian: {date}".into());
            l
        },
        layout: StampLayout::ImageLeft,
        align: TextAlign::Left,
        show_border: true,
        show_check_icon: false,
        accent_color: "#1d4ed8".into(),
        text_color: "#374151".into(),
        ..StampTemplate::default()
    };
    let opts = SignOptions {
        page,
        rect,
        initials,
        field_name: None,
        reason: Some(format!(
            "Ký điện tử qua PDFSign bởi {} <{}>, email đã xác thực bằng mã OTP. Tài liệu: {}",
            s.name, s.email, s.envelope_title
        )),
        location: Some("pdfsign.vn".into()),
        contact_info: Some(s.email.to_string()),
        signing_time: Some(s.signed_at),
        appearance: AppearanceOptions {
            template,
            signer_name: Some(s.name.to_string()),
            signature_image: Some(s.signature_png),
            ..Default::default()
        },
        ..Default::default()
    };
    let key_pem = key_pem.clone();
    let cert = cert.clone();
    tokio::task::spawn_blocking(move || -> AppResult<Vec<u8>> {
        let mut signer = SoftSigner::from_pem(&key_pem, &cert, Vec::new())
            .map_err(|e| AppError::internal(format!("e-sign key: {e}")))?;
        let _ = signer.certificate_der();
        // Timestamp from a TSA when reachable; never fail the signature over it.
        if let Some(url) = tsa_url {
            let tsa = pdfsign_core::tsa::HttpTimestamper::new(url);
            match pdfsign_core::sign_pdf(
                &pdf,
                &opts,
                &mut signer,
                Some(&tsa as &dyn pdfsign_core::Timestamper),
            ) {
                Ok(out) => return Ok(out),
                Err(e) => tracing::warn!(error = %e, "e-signature timestamp skipped"),
            }
        }
        pdfsign_core::sign_pdf(&pdf, &opts, &mut signer, None)
            .map_err(|e| AppError::bad(format!("Không ký được tài liệu: {e}")))
    })
    .await
    .map_err(|e| AppError::internal(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tiny_png() -> Vec<u8> {
        // 60x20 blue PNG.
        use base64::Engine;
        base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAADwAAAAUCAYAAADRA14pAAAAOklEQVR4Xu3RAQ0AMAjAMI4GRFz2nZ4EGWN1sOzUfT8WyUWtw2A6D9N5mM7DdB6m8zCdh+k8TOdhugZ2nAID85Dz3gAAAABJRU5ErkJggg==")
            .unwrap()
    }

    #[test]
    fn self_signed_key_signs_a_verifiable_pdf() {
        let (key, cert) = generate_self_signed().unwrap();
        let pdf = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../pdfsign-signer-rust/tests/fixtures/sample.pdf"
        ))
        .unwrap();
        let mut signer = SoftSigner::from_pem(&key, cert.as_bytes(), Vec::new()).unwrap();
        let opts = SignOptions {
            appearance: AppearanceOptions {
                signer_name: Some("Nguyễn Văn A".into()),
                signature_image: Some(tiny_png()),
                ..Default::default()
            },
            ..Default::default()
        };
        let signed = pdfsign_core::sign_pdf(&pdf, &opts, &mut signer, None).unwrap();
        let reports = pdfsign_core::verify_pdf(&signed).unwrap();
        assert_eq!(reports.len(), 1);
        assert!(
            reports[0].digest_ok && reports[0].signature_ok,
            "{:?}",
            reports[0]
        );
        // A second electronic signature on top keeps the first one intact.
        let twice = pdfsign_core::sign_pdf(&signed, &opts, &mut signer, None).unwrap();
        let reports = pdfsign_core::verify_pdf(&twice).unwrap();
        assert_eq!(reports.len(), 2);
        assert!(reports.iter().all(|r| r.digest_ok && r.signature_ok));
    }
}
