use crate::napi_http_error;
use aho_corasick::AhoCorasick;
use napi::bindgen_prelude::*;
use napi_derive::napi;
use std::sync::OnceLock;

pub const MAX_IMAGE_UPLOAD_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_IMAGE_DIMENSION_PX: u32 = 8192;
pub const MAX_IMAGE_TOTAL_PIXELS: u64 = 25_000_000;
const POLYGLOT_SCAN_LIMIT: usize = 65_536;

#[napi(object)]
#[derive(Debug, Clone, PartialEq, Eq)]
#[allow(non_snake_case)]
pub struct DetectedImageFormat {
    pub mime_type: String,
    pub ext: String,
}

#[napi(object)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageDimensions {
    pub width: u32,
    pub height: u32,
}

#[napi(object, use_nullable)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedImageResult {
    pub mime_type: String,
    pub ext: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

fn polyglot_automaton() -> &'static AhoCorasick {
    static AC: OnceLock<AhoCorasick> = OnceLock::new();
    AC.get_or_init(|| {
        AhoCorasick::builder()
            .ascii_case_insensitive(true)
            .build([
                b"script".as_slice(),     // 0
                b"html".as_slice(),       // 1
                b"!doctype".as_slice(),   // 2
                b"svg".as_slice(),        // 3
                b"iframe".as_slice(),     // 4
                b"object".as_slice(),     // 5
                b"embed".as_slice(),      // 6
                b"<?php".as_slice(),      // 7
                b"javascript".as_slice(), // 8
            ])
            .expect("valid polyglot patterns")
    })
}

#[inline]
fn is_latin1_whitespace(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c | 0xa0)
}

#[inline]
fn is_word_boundary_after(window: &[u8], end: usize) -> bool {
    end >= window.len() || !(window[end].is_ascii_alphanumeric() || window[end] == b'_')
}

#[inline]
fn has_open_angle_and_ws_before(window: &[u8], start: usize) -> bool {
    let mut pos = start;
    while pos > 0 && is_latin1_whitespace(window[pos - 1]) {
        pos -= 1;
    }
    pos > 0 && window[pos - 1] == b'<'
}

/// Exact SIMD-accelerated equivalent of JS:
/// `/<\s*(?:script|html|!doctype\s+html|svg|iframe|object|embed)\b|<\?php|javascript\s*:/i`
/// on the first 64 KiB of the image buffer (latin1 1-byte-to-1-codepoint).
pub fn has_polyglot_payload(buf: &[u8]) -> bool {
    let window = &buf[..buf.len().min(POLYGLOT_SCAN_LIMIT)];
    let ac = polyglot_automaton();

    for mat in ac.find_overlapping_iter(window) {
        let pat_id = mat.pattern().as_usize();
        let start = mat.start();
        let end = mat.end();

        match pat_id {
            // `<?php`
            7 => return true,
            // `javascript\s*:`
            8 => {
                let mut pos = end;
                while pos < window.len() && is_latin1_whitespace(window[pos]) {
                    pos += 1;
                }
                if pos < window.len() && window[pos] == b':' {
                    return true;
                }
            }
            // `<\s*!doctype\s+html\b`
            2 => {
                if has_open_angle_and_ws_before(window, start) {
                    let mut pos = end;
                    let ws_start = pos;
                    while pos < window.len() && is_latin1_whitespace(window[pos]) {
                        pos += 1;
                    }
                    if pos > ws_start
                        && pos + 4 <= window.len()
                        && window[pos..pos + 4].eq_ignore_ascii_case(b"html")
                        && is_word_boundary_after(window, pos + 4)
                    {
                        return true;
                    }
                }
            }
            // `<\s*(?:script|html|svg|iframe|object|embed)\b`
            0 | 1 | 3 | 4 | 5 | 6
                if is_word_boundary_after(window, end)
                    && has_open_angle_and_ws_before(window, start) =>
            {
                return true;
            }
            _ => {}
        }
    }

    false
}

pub fn detect_magic_bytes(buf: &[u8]) -> Option<(&'static str, &'static str)> {
    if buf.len() >= 3 && buf[0] == 0xff && buf[1] == 0xd8 && buf[2] == 0xff {
        return Some(("image/jpeg", "jpg"));
    }
    if buf.len() >= 8
        && buf[0] == 0x89
        && buf[1] == 0x50
        && buf[2] == 0x4e
        && buf[3] == 0x47
        && buf[4] == 0x0d
        && buf[5] == 0x0a
        && buf[6] == 0x1a
        && buf[7] == 0x0a
    {
        return Some(("image/png", "png"));
    }
    if buf.len() >= 12 && &buf[0..4] == b"RIFF" && &buf[8..12] == b"WEBP" {
        return Some(("image/webp", "webp"));
    }
    None
}

#[napi]
pub fn detect_image_from_magic_bytes(buf: Buffer) -> Option<DetectedImageFormat> {
    detect_magic_bytes(buf.as_ref()).map(|(mime, ext)| DetectedImageFormat {
        mime_type: mime.to_string(),
        ext: ext.to_string(),
    })
}

pub fn extract_dimensions_slice(buf: &[u8], mime_type: &str) -> Option<(u32, u32)> {
    match mime_type {
        "image/png" => {
            // CRITICAL: Guard explicit `IHDR` chunk signature before reading dimensions so
            // mock PNG buffers without IHDR pass (matching image-validation.ts:54).
            if buf.len() >= 24 && &buf[12..16] == b"IHDR" {
                let width = u32::from_be_bytes([buf[16], buf[17], buf[18], buf[19]]);
                let height = u32::from_be_bytes([buf[20], buf[21], buf[22], buf[23]]);
                return Some((width, height));
            }
            None
        }
        "image/jpeg" | "image/webp" => imagesize::blob_size(buf)
            .ok()
            .map(|sz| (sz.width as u32, sz.height as u32)),
        _ => None,
    }
}

#[napi]
pub fn extract_image_dimensions(buf: Buffer, mime_type: String) -> Option<ImageDimensions> {
    extract_dimensions_slice(buf.as_ref(), &mime_type)
        .map(|(width, height)| ImageDimensions { width, height })
}

pub fn validate_image_slice(
    buf: &[u8],
    declared_mime: &str,
    declared_size: Option<f64>,
) -> std::result::Result<ValidatedImageResult, napi::Error> {
    if buf.is_empty() || declared_size.is_some_and(|sz| sz.is_nan() || sz <= 0.0) {
        return Err(napi_http_error(
            400,
            "VALIDATION_ERROR",
            "Berkas foto kosong. Ambil ulang foto yang valid lalu unggah kembali.",
        ));
    }

    if buf.len() > MAX_IMAGE_UPLOAD_BYTES
        || declared_size.is_some_and(|sz| {
            (sz.is_infinite() && sz.is_sign_positive()) || sz > MAX_IMAGE_UPLOAD_BYTES as f64
        })
    {
        return Err(napi_http_error(
            413,
            "PAYLOAD_TOO_LARGE",
            "Ukuran foto melebihi batas maksimal 5 MB. Perkecil gambar lalu unggah kembali.",
        ));
    }

    let declared = declared_mime.trim().to_ascii_lowercase();
    if !matches!(
        declared.as_str(),
        "image/jpeg" | "image/jpg" | "image/png" | "image/webp"
    ) {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Format berkas foto belum didukung. Gunakan gambar berformat JPG, PNG, atau WEBP (maksimal 5 MB).",
        ));
    }

    let Some((detected_mime, detected_ext)) = detect_magic_bytes(buf) else {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Isi berkas bukan gambar JPG, PNG, atau WEBP yang valid.",
        ));
    };

    let normalized_declared = if declared == "image/jpg" {
        "image/jpeg"
    } else {
        declared.as_str()
    };

    if normalized_declared != detected_mime {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Tipe berkas tidak sesuai dengan format gambar sebenarnya.",
        ));
    }

    if has_polyglot_payload(buf) {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Berkas gambar ditolak karena mengandung muatan skrip atau markup berbahaya.",
        ));
    }

    let dims = extract_dimensions_slice(buf, detected_mime);
    if let Some((width, height)) = dims {
        let total_pixels = (width as u64).saturating_mul(height as u64);
        if width == 0
            || height == 0
            || width > MAX_IMAGE_DIMENSION_PX
            || height > MAX_IMAGE_DIMENSION_PX
            || total_pixels > MAX_IMAGE_TOTAL_PIXELS
        {
            return Err(napi_http_error(
                413,
                "PAYLOAD_TOO_LARGE",
                &format!(
                    "Resolusi piksel gambar ({}x{}) melebihi batas keamanan maksimal ({}x{} piksel).",
                    width, height, MAX_IMAGE_DIMENSION_PX, MAX_IMAGE_DIMENSION_PX
                ),
            ));
        }
    }

    Ok(ValidatedImageResult {
        mime_type: detected_mime.to_string(),
        ext: detected_ext.to_string(),
        width: dims.map(|(w, _)| w),
        height: dims.map(|(_, h)| h),
    })
}

#[napi]
pub fn validate_image_buffer(
    buf: Buffer,
    declared_mime: String,
    declared_size: Option<f64>,
) -> Result<ValidatedImageResult> {
    validate_image_slice(buf.as_ref(), &declared_mime, declared_size)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_jpeg(len: usize) -> Vec<u8> {
        let mut buf = vec![0xAAu8; len.max(4)];
        buf[0] = 0xff;
        buf[1] = 0xd8;
        buf[2] = 0xff;
        buf[3] = 0xe0;
        buf
    }

    fn mock_png_no_ihdr(len: usize) -> Vec<u8> {
        let mut buf = vec![0x11u8; len.max(24)];
        buf[0..8].copy_from_slice(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        buf
    }

    fn png_with_ihdr(width: u32, height: u32) -> Vec<u8> {
        let mut buf = vec![0u8; 32];
        buf[0..8].copy_from_slice(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        buf[8..12].copy_from_slice(&13u32.to_be_bytes());
        buf[12..16].copy_from_slice(b"IHDR");
        buf[16..20].copy_from_slice(&width.to_be_bytes());
        buf[20..24].copy_from_slice(&height.to_be_bytes());
        buf
    }

    fn mock_webp_no_chunks(len: usize) -> Vec<u8> {
        let mut buf = vec![0x22u8; len.max(24)];
        buf[0..4].copy_from_slice(b"RIFF");
        buf[8..12].copy_from_slice(b"WEBP");
        buf
    }

    #[test]
    fn validates_empty_oversize_and_mime_mismatch() {
        let err_empty = validate_image_slice(&[], "image/jpeg", None).unwrap_err();
        assert!(err_empty.reason.starts_with("NAPI_HTTP|400|VALIDATION_ERROR|"));

        let over = vec![0xffu8; MAX_IMAGE_UPLOAD_BYTES + 1];
        let err_over = validate_image_slice(&over, "image/jpeg", None).unwrap_err();
        assert!(err_over.reason.starts_with("NAPI_HTTP|413|PAYLOAD_TOO_LARGE|"));

        let exact = mock_jpeg(MAX_IMAGE_UPLOAD_BYTES);
        let ok = validate_image_slice(&exact, "image/jpg", None).unwrap();
        assert_eq!(ok.mime_type, "image/jpeg");
        assert_eq!(ok.ext, "jpg");

        let svg = b"<svg xmlns='http://www.w3.org/2000/svg'></svg>";
        let err_svg = validate_image_slice(svg, "image/jpeg", None).unwrap_err();
        assert!(err_svg
            .reason
            .starts_with("NAPI_HTTP|415|UNSUPPORTED_MEDIA_TYPE|"));

        let err_mismatch = validate_image_slice(&mock_jpeg(64), "image/png", None).unwrap_err();
        assert!(err_mismatch
            .reason
            .starts_with("NAPI_HTTP|415|UNSUPPORTED_MEDIA_TYPE|"));
    }

    #[test]
    fn mock_png_and_mock_webp_without_dimension_chunks_pass_while_png_bombs_fail() {
        let ok_png = validate_image_slice(&mock_png_no_ihdr(2048), "image/png", None).unwrap();
        assert_eq!(ok_png.mime_type, "image/png");
        assert_eq!(ok_png.width, None);

        let ok_webp = validate_image_slice(&mock_webp_no_chunks(2048), "image/webp", None).unwrap();
        assert_eq!(ok_webp.mime_type, "image/webp");
        assert_eq!(ok_webp.width, None);

        let bomb = png_with_ihdr(65_000, 65_000);
        let err_bomb = validate_image_slice(&bomb, "image/png", None).unwrap_err();
        assert!(err_bomb.reason.starts_with("NAPI_HTTP|413|PAYLOAD_TOO_LARGE|"));
        assert!(err_bomb.reason.contains("8192"));

        let too_many_pixels = png_with_ihdr(6000, 6000); // 36MP > 25MP
        let err_mp = validate_image_slice(&too_many_pixels, "image/png", None).unwrap_err();
        assert!(err_mp.reason.starts_with("NAPI_HTTP|413|PAYLOAD_TOO_LARGE|"));

        let valid_png = png_with_ihdr(1920, 1080);
        let ok_dims = validate_image_slice(&valid_png, "image/png", None).unwrap();
        assert_eq!(ok_dims.width, Some(1920));
        assert_eq!(ok_dims.height, Some(1080));
    }

    #[test]
    fn polyglot_detection_matches_regex_semantics_and_ignores_benign_words() {
        for payload in [
            b"<script>alert(1)</script>".as_slice(),
            b"<   SCRIPT>".as_slice(),
            b"<!DOCTYPE  html>".as_slice(),
            b"javascript :alert(1)".as_slice(),
            b"<?php echo 1; ?>".as_slice(),
            b"<svg onload=alert(1)>".as_slice(),
            b"<iframe src=x>".as_slice(),
        ] {
            let mut jpg = mock_jpeg(64);
            jpg.extend_from_slice(payload);
            let err = validate_image_slice(&jpg, "image/jpeg", None).unwrap_err();
            assert!(
                err.reason
                    .starts_with("NAPI_HTTP|415|UNSUPPORTED_MEDIA_TYPE|"),
                "failed to reject {:?}",
                String::from_utf8_lossy(payload)
            );
            assert!(err.reason.contains("skrip") || err.reason.contains("markup"));
        }

        // Benign `<scripture>` or `javascript` without `:` must pass
        let mut benign = mock_jpeg(64);
        benign.extend_from_slice(b"<scripture>hello</scripture> javascript is cool <!doctype xml>");
        assert!(validate_image_slice(&benign, "image/jpeg", None).is_ok());

        // Payload after 64KB scan window is not scanned (matches JS slice(0, 65536))
        let mut after_64k = mock_jpeg(65_540);
        after_64k.extend_from_slice(b"<script>alert(1)</script>");
        assert!(validate_image_slice(&after_64k, "image/jpeg", None).is_ok());
    }

    #[test]
    fn declared_size_rejects_u32_wraparound_non_finite_and_out_of_bounds_values() {
        let valid_jpeg = mock_jpeg(64);

        for invalid_empty in [0.0, -0.0, -1.0, f64::NAN, f64::NEG_INFINITY] {
            let err = validate_image_slice(&valid_jpeg, "image/jpeg", Some(invalid_empty))
                .unwrap_err();
            assert!(
                err.reason.starts_with("NAPI_HTTP|400|VALIDATION_ERROR|"),
                "expected 400 VALIDATION_ERROR for declared_size={invalid_empty:?}, got: {}",
                err.reason
            );
        }

        for oversized in [
            5_242_881.0,
            4_294_967_296.0,
            4_294_967_297.0,
            4_300_210_176.0,
            f64::INFINITY,
        ] {
            let err =
                validate_image_slice(&valid_jpeg, "image/jpeg", Some(oversized)).unwrap_err();
            assert!(
                err.reason.starts_with("NAPI_HTTP|413|PAYLOAD_TOO_LARGE|"),
                "expected 413 PAYLOAD_TOO_LARGE for declared_size={oversized:?}, got: {}",
                err.reason
            );
        }

        let ok_boundary =
            validate_image_slice(&valid_jpeg, "image/jpeg", Some(5_242_880.0)).unwrap();
        assert_eq!(ok_boundary.mime_type, "image/jpeg");
        assert_eq!(ok_boundary.ext, "jpg");
    }
}
