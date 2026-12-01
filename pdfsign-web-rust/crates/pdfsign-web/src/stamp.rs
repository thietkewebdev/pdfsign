//! Print the document number and a verification link on every page, and a QR
//! code on the last page, before anyone signs (changing pages after a
//! signature would break it, so PDFs that are already signed are left alone).

use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

const FONT: &[u8] = b"PdsVF";

/// True when the PDF already carries a signature (then it must not be rewritten).
pub fn is_signed(pdf: &[u8]) -> bool {
    pdf.windows(10).any(|w| w == b"/ByteRange")
}

fn ascii(s: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    s.replace(['Đ', 'đ'], "D")
        .nfd()
        .filter(|c| c.is_ascii() && !c.is_ascii_control())
        .collect::<String>()
        .replace(['(', ')', '\\'], "")
}

fn inherited(doc: &Document, page: ObjectId, key: &[u8]) -> Option<Object> {
    let mut id = page;
    for _ in 0..32 {
        let dict = doc.get_dictionary(id).ok()?;
        if let Ok(v) = dict.get(key) {
            return Some(match v {
                Object::Reference(r) => doc.get_object(*r).ok()?.clone(),
                o => o.clone(),
            });
        }
        id = dict.get(b"Parent").and_then(Object::as_reference).ok()?;
    }
    None
}

fn num(o: &Object) -> f32 {
    match o {
        Object::Integer(i) => *i as f32,
        Object::Real(r) => *r,
        _ => 0.0,
    }
}

fn media_box(doc: &Document, page: ObjectId) -> (f32, f32, f32, f32) {
    let b = inherited(doc, page, b"CropBox")
        .or_else(|| inherited(doc, page, b"MediaBox"))
        .and_then(|o| o.as_array().ok().cloned())
        .filter(|a| a.len() == 4)
        .map(|a| (num(&a[0]), num(&a[1]), num(&a[2]), num(&a[3])))
        .unwrap_or((0.0, 0.0, 595.0, 842.0));
    (b.0.min(b.2), b.1.min(b.3), b.0.max(b.2), b.1.max(b.3))
}

fn register_font(doc: &mut Document, page: ObjectId, font_id: ObjectId) -> lopdf::Result<()> {
    let res = doc.get_or_create_resources(page)?;
    let res = match res {
        Object::Dictionary(d) => d,
        _ => return Ok(()),
    };
    if !res.has(b"Font") {
        res.set("Font", Dictionary::new());
    }
    let fonts_ref = match res.get(b"Font")? {
        Object::Reference(r) => Some(*r),
        _ => None,
    };
    let fonts = match fonts_ref {
        Some(r) => doc.get_dictionary_mut(r)?,
        None => {
            let res = doc.get_or_create_resources(page)?.as_dict_mut()?;
            res.get_mut(b"Font")?.as_dict_mut()?
        }
    };
    fonts.set(FONT, Object::Reference(font_id));
    Ok(())
}

/// Wrap the page's existing content in q … Q so our drawing starts from a clean state.
fn isolate(doc: &mut Document, page: ObjectId) -> lopdf::Result<()> {
    let current: Vec<Object> = match doc.get_dictionary(page)?.get(b"Contents") {
        Ok(Object::Reference(id)) => match doc.get_object(*id) {
            Ok(Object::Array(a)) => a.clone(),
            _ => vec![Object::Reference(*id)],
        },
        Ok(Object::Array(a)) => a.clone(),
        _ => vec![],
    };
    let q = doc.add_object(Stream::new(Dictionary::new(), b"q\n".to_vec()));
    let big_q = doc.add_object(Stream::new(Dictionary::new(), b"\nQ\n".to_vec()));
    let mut list = vec![Object::Reference(q)];
    list.extend(current);
    list.push(Object::Reference(big_q));
    doc.get_dictionary_mut(page)?.set("Contents", list);
    Ok(())
}

fn qr_ops(url: &str, x: f32, y: f32, size: f32) -> String {
    let Ok(code) = qrcode::QrCode::with_error_correction_level(url.as_bytes(), qrcode::EcLevel::M)
    else {
        return String::new();
    };
    let w = code.width();
    let cell = size / w as f32;
    let colors = code.to_colors();
    let mut out = format!(
        "q 1 1 1 rg {:.2} {:.2} {:.2} {:.2} re f 0 0 0 rg\n",
        x - 3.0,
        y - 3.0,
        size + 6.0,
        size + 6.0
    );
    for (i, c) in colors.iter().enumerate() {
        if *c == qrcode::Color::Dark {
            let (cx, cy) = (i % w, i / w);
            out.push_str(&format!(
                "{:.3} {:.3} {:.3} {:.3} re\n",
                x + cx as f32 * cell,
                y + size - (cy + 1) as f32 * cell,
                cell + 0.02,
                cell + 0.02
            ));
        }
    }
    out.push_str("f Q\n");
    out
}

/// Stamp `pdf`: footer on every page, QR (linking to `url`) on the last page.
pub fn stamp(pdf: &[u8], number: Option<&str>, code: &str, url: &str) -> Result<Vec<u8>, String> {
    let mut doc = Document::load_mem(pdf).map_err(|e| format!("Không đọc được PDF: {e}"))?;
    let pages: Vec<ObjectId> = doc.get_pages().into_values().collect();
    if pages.is_empty() {
        return Err("PDF không có trang".into());
    }
    let mut font = Dictionary::new();
    font.set("Type", Object::Name(b"Font".to_vec()));
    font.set("Subtype", Object::Name(b"Type1".to_vec()));
    font.set("BaseFont", Object::Name(b"Helvetica".to_vec()));
    font.set("Encoding", Object::Name(b"WinAnsiEncoding".to_vec()));
    let font_id = doc.add_object(font);
    let short_url = url
        .trim_start_matches("https://")
        .trim_start_matches("http://");
    let total = pages.len();
    for (i, page) in pages.iter().enumerate() {
        let (x0, y0, x1, _) = media_box(&doc, *page);
        isolate(&mut doc, *page).map_err(|e| e.to_string())?;
        register_font(&mut doc, *page, font_id).map_err(|e| e.to_string())?;
        let mut text = String::new();
        if let Some(n) = number.filter(|n| !n.trim().is_empty()) {
            text.push_str(&format!("So: {}   |   ", ascii(n)));
        }
        text.push_str(&format!(
            "Ma xac minh {code}: {}   |   Trang {}/{}",
            ascii(short_url),
            i + 1,
            total
        ));
        let mut ops = format!(
            "q BT /{} 6.5 Tf 0.45 0.45 0.45 rg {:.2} {:.2} Td ({}) Tj ET Q\n",
            String::from_utf8_lossy(FONT),
            x0 + 24.0,
            y0 + 10.0,
            text
        );
        if i + 1 == total {
            let size = 46.0;
            let qx = x1 - 24.0 - size;
            let qy = y0 + 22.0;
            ops.push_str(&qr_ops(url, qx, qy, size));
            ops.push_str(&format!(
                "q BT /{} 5.5 Tf 0.45 0.45 0.45 rg {:.2} {:.2} Td (Quet de xac minh) Tj ET Q\n",
                String::from_utf8_lossy(FONT),
                qx + 2.0,
                qy - 9.5
            ));
        }
        doc.add_page_contents(*page, ops.into_bytes())
            .map_err(|e| e.to_string())?;
    }
    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| format!("Không ghi được PDF: {e}"))?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stamps_every_page_and_stays_readable() {
        let pdf = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../pdfsign-signer-rust/tests/fixtures/sample.pdf"
        ))
        .unwrap();
        assert!(!is_signed(&pdf));
        let out = stamp(
            &pdf,
            Some("HĐ-2026-0001"),
            "AB12CD34",
            "https://pdfsign.vn/xm/AB12CD34",
        )
        .unwrap();
        let doc = Document::load_mem(&out).unwrap();
        assert_eq!(
            doc.get_pages().len(),
            Document::load_mem(&pdf).unwrap().get_pages().len()
        );
        let s = String::from_utf8_lossy(&out);
        assert!(s.contains("So: HD-2026-0001"));
        assert!(s.contains("Ma xac minh AB12CD34"));
        // Still signable afterwards.
        assert!(!is_signed(&out));
    }
}
