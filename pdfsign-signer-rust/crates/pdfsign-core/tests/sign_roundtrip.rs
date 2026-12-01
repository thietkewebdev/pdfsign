use pdfsign_core::soft::SoftSigner;
use pdfsign_core::{sign_pdf, verify_pdf, AppearanceOptions, PageSpec, RectPct, SignOptions};
use std::path::PathBuf;
use std::process::Command;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures")
}

fn signer() -> SoftSigner {
    let dir = fixtures().join("pki");
    let key = std::fs::read_to_string(dir.join("signer.key.pem")).unwrap();
    let cert = std::fs::read(dir.join("signer.cert.pem")).unwrap();
    let ca = std::fs::read(dir.join("ca.cert.der")).unwrap();
    SoftSigner::from_pem(&key, &cert, vec![ca]).unwrap()
}

fn qpdf_check(bytes: &[u8], name: &str) {
    let path = std::env::temp_dir().join(format!("pdfsign-core-{name}.pdf"));
    std::fs::write(&path, bytes).unwrap();
    if let Ok(out) = Command::new("qpdf").arg("--check").arg(&path).output() {
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            out.status.success(),
            "qpdf --check failed for {name}: {stdout}"
        );
    }
}

fn sign_file(name: &str, opts: &SignOptions) -> Vec<u8> {
    let input = std::fs::read(fixtures().join(name)).unwrap();
    let out = sign_pdf(&input, opts, &mut signer(), None).unwrap();
    assert!(
        out.starts_with(&input),
        "incremental update must keep original bytes"
    );
    out
}

#[test]
fn signs_classic_xref_pdf() {
    let out = sign_file("sample.pdf", &SignOptions::default());
    let reports = verify_pdf(&out).unwrap();
    assert_eq!(reports.len(), 1);
    let r = &reports[0];
    assert!(r.is_intact(), "{r:?}");
    assert!(r.covers_whole_file);
    assert_eq!(r.sub_filter, "ETSI.CAdES.detached");
    assert!(r.has_signing_certificate_v2);
    assert!(!r.has_timestamp);
    assert_eq!(r.signer_cn.as_deref(), Some("Nguyễn Văn Thử"));
    qpdf_check(&out, "classic");
}

#[test]
fn signs_xref_stream_pdf() {
    let opts = SignOptions {
        page: PageSpec::Number(1),
        ..Default::default()
    };
    let out = sign_file("sample-xrefstream.pdf", &opts);
    let reports = verify_pdf(&out).unwrap();
    assert_eq!(reports.len(), 1);
    assert!(reports[0].is_intact() && reports[0].covers_whole_file);
    qpdf_check(&out, "xrefstream");
}

#[test]
fn signs_rotated_page_with_image() {
    let png = {
        let mut img = image::RgbaImage::new(64, 64);
        for (x, y, p) in img.enumerate_pixels_mut() {
            let d = ((x as i32 - 32).pow(2) + (y as i32 - 32).pow(2)) as f64;
            *p = if d < 900.0 {
                image::Rgba([220, 38, 38, 255])
            } else {
                image::Rgba([0, 0, 0, 0])
            };
        }
        let mut buf = std::io::Cursor::new(Vec::new());
        img.write_to(&mut buf, image::ImageFormat::Png).unwrap();
        buf.into_inner()
    };
    let opts = SignOptions {
        rect: RectPct {
            x: 0.55,
            y: 0.05,
            w: 0.4,
            h: 0.12,
        },
        appearance: AppearanceOptions {
            image: Some(png),
            ..Default::default()
        },
        ..Default::default()
    };
    let out = sign_file("sample-rotated.pdf", &opts);
    assert!(verify_pdf(&out).unwrap()[0].is_intact());
    qpdf_check(&out, "rotated");
}

#[test]
fn second_signature_keeps_first_valid() {
    let first = sign_file("sample.pdf", &SignOptions::default());
    let opts = SignOptions {
        rect: RectPct {
            x: 0.05,
            y: 0.06,
            w: 0.32,
            h: 0.10,
        },
        ..Default::default()
    };
    let second = sign_pdf(&first, &opts, &mut signer(), None).unwrap();
    let reports = verify_pdf(&second).unwrap();
    assert_eq!(reports.len(), 2);
    assert!(reports.iter().all(|r| r.is_intact()));
    assert!(!reports[0].covers_whole_file && reports[1].covers_whole_file);
    assert_eq!(reports[0].field_name, "Signature1");
    assert_eq!(reports[1].field_name, "Signature2");
    qpdf_check(&second, "double");
}

#[test]
fn tampering_is_detected() {
    let mut out = sign_file("sample.pdf", &SignOptions::default());
    let pos = out
        .windows(17)
        .position(|w| w == b"Hop dong mau so 1")
        .unwrap();
    out[pos] = b'X';
    let r = &verify_pdf(&out).unwrap()[0];
    assert!(!r.digest_ok);
}

fn red_dot_png() -> Vec<u8> {
    let mut img = image::RgbaImage::new(32, 32);
    for p in img.pixels_mut() {
        *p = image::Rgba([220, 38, 38, 255]);
    }
    let mut buf = std::io::Cursor::new(Vec::new());
    img.write_to(&mut buf, image::ImageFormat::Png).unwrap();
    buf.into_inner()
}

/// Widgets per page, and how many of them are kids of a parent field.
fn widget_counts(pdf: &[u8]) -> (Vec<usize>, usize) {
    let doc = lopdf::Document::load_mem(pdf).unwrap();
    let mut per_page = Vec::new();
    let mut with_parent = 0;
    for (_, pid) in doc.get_pages() {
        let page = doc.get_dictionary(pid).unwrap();
        let annots = match page.get(b"Annots") {
            Ok(lopdf::Object::Array(a)) => a.clone(),
            Ok(lopdf::Object::Reference(id)) => {
                doc.get_object(*id).unwrap().as_array().unwrap().clone()
            }
            _ => Vec::new(),
        };
        per_page.push(annots.len());
        for a in annots {
            let d = doc.get_dictionary(a.as_reference().unwrap()).unwrap();
            if d.has(b"Parent") {
                with_parent += 1;
            }
        }
    }
    (per_page, with_parent)
}

#[test]
fn initials_are_widgets_of_one_signature() {
    let small = |x| RectPct {
        x,
        y: 0.03,
        w: 0.15,
        h: 0.05,
    };
    for appearance in [
        AppearanceOptions::default(),
        AppearanceOptions {
            signature_image: Some(red_dot_png()),
            ..Default::default()
        },
    ] {
        let opts = SignOptions {
            page: PageSpec::Number(2),
            // Page 1 plus a second widget on the signature's own page.
            initials: vec![
                (PageSpec::Number(1), small(0.8)),
                (PageSpec::Number(2), small(0.05)),
            ],
            appearance,
            ..Default::default()
        };
        let out = sign_file("sample.pdf", &opts);
        let reports = verify_pdf(&out).unwrap();
        assert_eq!(reports.len(), 1, "initials must not add signatures");
        assert!(reports[0].is_intact() && reports[0].covers_whole_file);
        assert_eq!(widget_counts(&out), (vec![1, 2], 3));
        qpdf_check(&out, "initials");
    }
}

#[test]
fn full_stamp_on_every_page_is_one_signature_and_one_appearance() {
    let rect = RectPct {
        x: 0.6,
        y: 0.05,
        w: 0.3,
        h: 0.1,
    };
    let opts = SignOptions {
        page: PageSpec::Last,
        rect,
        initials: (1..=11).map(|n| (PageSpec::Number(n), rect)).collect(),
        initials_full: true,
        appearance: AppearanceOptions {
            signature_image: Some(red_dot_png()),
            ..Default::default()
        },
        ..Default::default()
    };
    let out = sign_file("sample-12p.pdf", &opts);
    let reports = verify_pdf(&out).unwrap();
    assert_eq!(reports.len(), 1, "every page is still one signature");
    assert!(reports[0].is_intact() && reports[0].covers_whole_file);
    assert_eq!(widget_counts(&out), (vec![1; 12], 12));
    // All pages have the same size, so every widget points at the same appearance stream.
    let doc = lopdf::Document::load_mem(&out).unwrap();
    let mut aps = std::collections::BTreeSet::new();
    for obj in doc.objects.values() {
        if let Ok(d) = obj.as_dict() {
            if d.get(b"Subtype").and_then(|s| s.as_name()).ok() == Some(b"Widget".as_slice()) {
                let ap = d.get(b"AP").unwrap().as_dict().unwrap();
                aps.insert(ap.get(b"N").unwrap().as_reference().unwrap());
            }
        }
    }
    assert_eq!(aps.len(), 1, "equal pages must share the appearance");
    qpdf_check(&out, "every-page");
}
