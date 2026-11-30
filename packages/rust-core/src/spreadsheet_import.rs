use crate::napi_http_error;
use crate::topology::RawDatekRow;
use calamine::{Data, Reader, Xlsx};
use flate2::read::DeflateDecoder;
use napi::bindgen_prelude::*;
use napi::Task;
use napi_derive::napi;
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};

pub const MAX_DATEK_ROWS: usize = 50_000;
pub const MAX_CSV_RECORD_BYTES: usize = 1024 * 1024;
pub const MAX_XLSX_ZIP_ENTRIES: usize = 256;
pub const MAX_XLSX_UNCOMPRESSED_BYTES: usize = 50 * 1024 * 1024;

const ZIP_MAGIC: [u8; 4] = [0x50, 0x4b, 0x03, 0x04];
const OLE2_MAGIC_4: [u8; 4] = [0xd0, 0xcf, 0x11, 0xe0];
const ZIP_EOCD_SIGNATURE: u32 = 0x0605_4b50;
const ZIP_CD_SIGNATURE: u32 = 0x0201_4b50;
const ZIP_LFH_SIGNATURE: u32 = 0x0403_4b50;

#[inline]
fn read_u16_le(buf: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([buf[offset], buf[offset + 1]])
}

#[inline]
fn read_u32_le(buf: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        buf[offset],
        buf[offset + 1],
        buf[offset + 2],
        buf[offset + 3],
    ])
}

fn is_dangerous_key(key: &str) -> bool {
    matches!(key, "__proto__" | "constructor" | "prototype")
}

pub fn validate_xlsx_zip_bytes(buf: &[u8]) -> std::result::Result<(), napi::Error> {
    let len = buf.len();
    if len < 22 {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Struktur arsip OOXML (.xlsx) tidak valid atau terpotong.",
        ));
    }

    let min_eocd_offset = len.saturating_sub(22 + 0xffff);
    let mut eocd_offset: Option<usize> = None;
    for pos in (min_eocd_offset..=len - 22).rev() {
        if read_u32_le(buf, pos) == ZIP_EOCD_SIGNATURE {
            let comment_len = read_u16_le(buf, pos + 20) as usize;
            if pos + 22 + comment_len == len {
                eocd_offset = Some(pos);
                break;
            }
        }
    }

    let Some(eocd_offset) = eocd_offset else {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Struktur arsip OOXML (.xlsx) tidak valid atau rusak.",
        ));
    };

    let disk_number = read_u16_le(buf, eocd_offset + 4);
    let cd_start_disk = read_u16_le(buf, eocd_offset + 6);
    let entries_on_disk = read_u16_le(buf, eocd_offset + 8);
    let total_entries = read_u16_le(buf, eocd_offset + 10);
    let cd_size = read_u32_le(buf, eocd_offset + 12);
    let cd_offset = read_u32_le(buf, eocd_offset + 16);

    if disk_number != 0 || cd_start_disk != 0 || entries_on_disk != total_entries {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Arsip .xlsx multi-disk tidak didukung.",
        ));
    }

    if total_entries == 0xffff {
        return Err(napi_http_error(
            413,
            "PAYLOAD_TOO_LARGE",
            &format!(
                "Jumlah entri dalam arsip .xlsx melebihi batas maksimal {} entri.",
                MAX_XLSX_ZIP_ENTRIES
            ),
        ));
    }

    if cd_size == 0xffff_ffff || cd_offset == 0xffff_ffff {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Format arsip .xlsx ZIP64 tidak didukung.",
        ));
    }

    if total_entries == 0 {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Arsip .xlsx kosong atau tidak memiliki entri lembar kerja.",
        ));
    }

    if (total_entries as usize) > MAX_XLSX_ZIP_ENTRIES {
        return Err(napi_http_error(
            413,
            "PAYLOAD_TOO_LARGE",
            &format!(
                "Jumlah entri dalam arsip .xlsx melebihi batas maksimal {} entri.",
                MAX_XLSX_ZIP_ENTRIES
            ),
        ));
    }

    let cd_offset_usize = cd_offset as usize;
    let cd_size_usize = cd_size as usize;
    if cd_offset_usize > eocd_offset || cd_size_usize > eocd_offset - cd_offset_usize {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Direktori pusat arsip .xlsx tidak valid atau terpotong.",
        ));
    }

    let cd_end = cd_offset_usize + cd_size_usize;
    let mut cursor = cd_offset_usize;
    let mut entry_index: usize = 0;
    let mut total_uncompressed_bytes: usize = 0;

    while cursor < cd_end {
        entry_index += 1;
        if entry_index > MAX_XLSX_ZIP_ENTRIES {
            return Err(napi_http_error(
                413,
                "PAYLOAD_TOO_LARGE",
                &format!(
                    "Jumlah entri dalam arsip .xlsx melebihi batas maksimal {} entri.",
                    MAX_XLSX_ZIP_ENTRIES
                ),
            ));
        }

        if cursor + 46 > cd_end || read_u32_le(buf, cursor) != ZIP_CD_SIGNATURE {
            return Err(napi_http_error(
                415,
                "UNSUPPORTED_MEDIA_TYPE",
                "Header direktori arsip .xlsx rusak atau tidak valid.",
            ));
        }

        let flags = read_u16_le(buf, cursor + 8);
        let compression_method = read_u16_le(buf, cursor + 10);
        let cd_compressed_size = read_u32_le(buf, cursor + 20);
        let cd_uncompressed_size = read_u32_le(buf, cursor + 24);
        let file_name_len = read_u16_le(buf, cursor + 28) as usize;
        let extra_field_len = read_u16_le(buf, cursor + 30) as usize;
        let comment_len = read_u16_le(buf, cursor + 32) as usize;
        let local_header_offset = read_u32_le(buf, cursor + 42);

        let next_cursor = cursor
            .saturating_add(46)
            .saturating_add(file_name_len)
            .saturating_add(extra_field_len)
            .saturating_add(comment_len);
        if next_cursor > cd_end {
            return Err(napi_http_error(
                415,
                "UNSUPPORTED_MEDIA_TYPE",
                "Entri direktori arsip .xlsx terpotong atau tidak valid.",
            ));
        }

        if (flags & 0x0001) != 0 || (flags & 0x0040) != 0 {
            return Err(napi_http_error(
                415,
                "UNSUPPORTED_MEDIA_TYPE",
                "Berkas .xlsx terenkripsi atau dilindungi kata sandi tidak didukung.",
            ));
        }

        if compression_method != 0 && compression_method != 8 {
            return Err(napi_http_error(
                415,
                "UNSUPPORTED_MEDIA_TYPE",
                "Metode kompresi pada berkas .xlsx tidak didukung.",
            ));
        }

        if cd_uncompressed_size == 0xffff_ffff {
            return Err(napi_http_error(
                413,
                "PAYLOAD_TOO_LARGE",
                "Ukuran data terkompresi dalam berkas .xlsx melebihi batas maksimal 50 MB.",
            ));
        }

        if cd_compressed_size == 0xffff_ffff || local_header_offset == 0xffff_ffff {
            return Err(napi_http_error(
                415,
                "UNSUPPORTED_MEDIA_TYPE",
                "Format entri ZIP64 pada berkas .xlsx tidak didukung.",
            ));
        }

        let remaining_budget = MAX_XLSX_UNCOMPRESSED_BYTES - total_uncompressed_bytes;
        if (cd_uncompressed_size as usize) > remaining_budget {
            return Err(napi_http_error(
                413,
                "PAYLOAD_TOO_LARGE",
                "Ukuran data terkompresi dalam berkas .xlsx melebihi batas maksimal 50 MB.",
            ));
        }

        let lfh_offset = local_header_offset as usize;
        if lfh_offset + 30 > cd_offset_usize || read_u32_le(buf, lfh_offset) != ZIP_LFH_SIGNATURE {
            return Err(napi_http_error(
                415,
                "UNSUPPORTED_MEDIA_TYPE",
                "Header lokal entri pada arsip .xlsx rusak atau tidak valid.",
            ));
        }

        let lfh_flags = read_u16_le(buf, lfh_offset + 6);
        let lfh_method = read_u16_le(buf, lfh_offset + 8);
        let lfh_file_name_len = read_u16_le(buf, lfh_offset + 26) as usize;
        let lfh_extra_len = read_u16_le(buf, lfh_offset + 28) as usize;

        if (lfh_flags & 0x0001) != 0 || (lfh_flags & 0x0040) != 0 {
            return Err(napi_http_error(
                415,
                "UNSUPPORTED_MEDIA_TYPE",
                "Berkas .xlsx terenkripsi atau dilindungi kata sandi tidak didukung.",
            ));
        }

        if lfh_method != compression_method {
            return Err(napi_http_error(
                415,
                "UNSUPPORTED_MEDIA_TYPE",
                "Metadata kompresi pada arsip .xlsx tidak konsisten atau rusak.",
            ));
        }

        let data_start = lfh_offset
            .saturating_add(30)
            .saturating_add(lfh_file_name_len)
            .saturating_add(lfh_extra_len);
        let cd_comp_usize = cd_compressed_size as usize;
        if data_start > cd_offset_usize || cd_comp_usize > cd_offset_usize - data_start {
            return Err(napi_http_error(
                415,
                "UNSUPPORTED_MEDIA_TYPE",
                "Batas payload entri pada arsip .xlsx rusak atau terpotong.",
            ));
        }

        let compressed_slice = &buf[data_start..data_start + cd_comp_usize];

        if compression_method == 0 {
            if cd_uncompressed_size != cd_compressed_size {
                return Err(napi_http_error(
                    415,
                    "UNSUPPORTED_MEDIA_TYPE",
                    "Ukuran entri tersimpan pada arsip .xlsx tidak konsisten.",
                ));
            }
            if compressed_slice.len() > remaining_budget {
                return Err(napi_http_error(
                    413,
                    "PAYLOAD_TOO_LARGE",
                    "Ukuran data terkompresi dalam berkas .xlsx melebihi batas maksimal 50 MB.",
                ));
            }
            total_uncompressed_bytes += compressed_slice.len();
        } else {
            let take_limit = remaining_budget.saturating_add(1) as u64;
            let mut decoder = DeflateDecoder::new(compressed_slice).take(take_limit);
            let mut inflated = Vec::new();
            if decoder.read_to_end(&mut inflated).is_err() {
                return Err(napi_http_error(
                    415,
                    "UNSUPPORTED_MEDIA_TYPE",
                    "Berkas .xlsx mengandung aliran data kompresi yang rusak atau tidak valid.",
                ));
            }
            if inflated.len() > remaining_budget {
                return Err(napi_http_error(
                    413,
                    "PAYLOAD_TOO_LARGE",
                    "Ukuran data terkompresi dalam berkas .xlsx melebihi batas maksimal 50 MB.",
                ));
            }
            total_uncompressed_bytes += inflated.len();
        }

        cursor = next_cursor;
    }

    if entry_index != (total_entries as usize) {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Jumlah entri direktori pada arsip .xlsx tidak sesuai dengan header.",
        ));
    }

    Ok(())
}

#[napi]
pub fn validate_xlsx_zip_buffer(buf: Buffer) -> Result<()> {
    validate_xlsx_zip_bytes(buf.as_ref())
}

fn normalize_row_keys(raw: &[(String, String)]) -> HashMap<String, &str> {
    let mut normalized = HashMap::with_capacity(raw.len());
    for (key, val) in raw {
        let trimmed_lower = key.trim().to_ascii_lowercase();
        if is_dangerous_key(&trimmed_lower) {
            continue;
        }
        let clean_key: String = trimmed_lower
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect();
        if !clean_key.is_empty() && !is_dangerous_key(&clean_key) {
            normalized.insert(clean_key, val.as_str());
        }
    }
    normalized
}

fn first_non_empty(norm: &HashMap<String, &str>, keys: &[&str]) -> Option<String> {
    for &k in keys {
        if let Some(&val) = norm.get(k) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn parse_js_int_positive(s: &str) -> Option<i32> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return None;
    }
    let bytes = trimmed.as_bytes();
    let mut pos = 0;
    let mut sign = 1i64;
    if bytes[pos] == b'-' {
        sign = -1;
        pos += 1;
    } else if bytes[pos] == b'+' {
        pos += 1;
    }
    let start = pos;
    while pos < bytes.len() && bytes[pos].is_ascii_digit() {
        pos += 1;
    }
    if pos == start {
        return None;
    }
    let num = trimmed[start..pos].parse::<i64>().ok()? * sign;
    if num > 0 && num <= (i32::MAX as i64) {
        Some(num as i32)
    } else {
        None
    }
}

fn parse_js_float_comma(s: &str) -> Option<f64> {
    let replaced = s.replacen(',', ".", 1);
    let trimmed = replaced.trim();
    if trimmed.is_empty() {
        return None;
    }
    let bytes = trimmed.as_bytes();
    let len = bytes.len();
    let mut pos = 0;
    if bytes[pos] == b'+' || bytes[pos] == b'-' {
        pos += 1;
    }
    let mut has_digits = false;
    while pos < len && bytes[pos].is_ascii_digit() {
        has_digits = true;
        pos += 1;
    }
    if pos < len && bytes[pos] == b'.' {
        pos += 1;
        while pos < len && bytes[pos].is_ascii_digit() {
            has_digits = true;
            pos += 1;
        }
    }
    if !has_digits {
        return None;
    }
    if pos < len && (bytes[pos] == b'e' || bytes[pos] == b'E') {
        let exp_pos = pos;
        pos += 1;
        if pos < len && (bytes[pos] == b'+' || bytes[pos] == b'-') {
            pos += 1;
        }
        let exp_digits_start = pos;
        while pos < len && bytes[pos].is_ascii_digit() {
            pos += 1;
        }
        if pos == exp_digits_start {
            pos = exp_pos;
        }
    }
    let parsed = trimmed[..pos].parse::<f64>().ok()?;
    if parsed.is_nan() {
        None
    } else {
        Some(parsed)
    }
}

fn map_to_raw_datek_row(raw: &[(String, String)], row_number: u32) -> Option<RawDatekRow> {
    let norm = normalize_row_keys(raw);
    let sia = first_non_empty(&norm, &["sia", "sianumber", "nomorsia"])?;

    let customer_name = first_non_empty(
        &norm,
        &["customername", "namapelanggan", "customer", "nama"],
    )
    .unwrap_or_else(|| format!("Pelanggan {}", sia));

    let raw_customer_coord = first_non_empty(
        &norm,
        &["laltogcustomer", "latlogcustomer", "koordinatcustomer"],
    );

    let odp_name = first_non_empty(&norm, &["lokasinamaodp", "namaodp", "odp"]);
    let raw_odp_coord = first_non_empty(&norm, &["latlogodp", "koordinatodp"]);

    let raw_port = first_non_empty(&norm, &["portdiodp", "portodp", "port"]);
    let port = raw_port.as_deref().and_then(parse_js_int_positive);

    let gpon_node = first_non_empty(&norm, &["nodeaksesgpon", "gponnode", "nodegpon"])
        .unwrap_or_else(|| "PLBHRAGA01".to_string())
        .to_ascii_uppercase();

    let ont_sn = first_non_empty(&norm, &["snmodemont", "ontsn"]);
    let olt_slot = first_non_empty(&norm, &["slotolt", "oltslot"]);

    let raw_redaman = first_non_empty(&norm, &["redaman", "attenuation"]);
    let redaman = raw_redaman.as_deref().and_then(parse_js_float_comma);

    let catatan = first_non_empty(&norm, &["catatan", "notes"]);

    Some(RawDatekRow {
        row_number: Some(row_number),
        sia,
        customer_name,
        raw_customer_coord,
        customer_lat: None,
        customer_lng: None,
        odp_name,
        raw_odp_coord,
        odp_lat: None,
        odp_lng: None,
        port,
        gpon_node,
        ont_sn,
        olt_slot,
        redaman,
        catatan,
    })
}

fn calamine_cell_to_string(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.clone(),
        Data::Float(f) => {
            if f.is_finite() && f.fract() == 0.0 && f.abs() < 9_007_199_254_740_991.0 {
                format!("{}", *f as i64)
            } else {
                f.to_string()
            }
        }
        Data::Int(i) => i.to_string(),
        Data::Bool(b) => {
            if *b {
                "true".to_string()
            } else {
                "false".to_string()
            }
        }
        Data::DateTime(dt) => match dt.as_datetime() {
            Some(ndt) => ndt.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string(),
            None => String::new(),
        },
        Data::DateTimeIso(s) => s.clone(),
        Data::DurationIso(s) => s.clone(),
        Data::Error(_) => String::new(),
    }
}

pub fn parse_datek_xlsx_bytes(buf: &[u8]) -> std::result::Result<Vec<RawDatekRow>, napi::Error> {
    if buf.starts_with(&OLE2_MAGIC_4) {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Berkas terdeteksi sebagai format biner Excel lama (.xls / OLE2) yang tidak didukung. Simpan ulang berkas ke format .xlsx atau .csv lalu unggah kembali.",
        ));
    }

    if !buf.starts_with(&ZIP_MAGIC) {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Konten berkas tidak sesuai dengan tanda tangan biner .xlsx (OOXML ZIP) yang valid.",
        ));
    }

    validate_xlsx_zip_bytes(buf)?;

    let mut workbook = Xlsx::new(Cursor::new(buf)).map_err(|_| {
        napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Berkas .xlsx tidak dapat dibaca atau rusak. Pastikan berkas berasal dari format Excel OOXML (.xlsx) yang valid.",
        )
    })?;

    let sheet_names = workbook.sheet_names().to_vec();
    if sheet_names.is_empty() {
        return Ok(Vec::new());
    }

    let selected_sheet = sheet_names
        .iter()
        .find(|n| n.to_ascii_lowercase().contains("gpon plb"))
        .or_else(|| {
            sheet_names
                .iter()
                .find(|n| n.to_ascii_lowercase().contains("gpon"))
        })
        .unwrap_or(&sheet_names[0])
        .clone();

    let range = workbook.worksheet_range(&selected_sheet).map_err(|_| {
        napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Berkas .xlsx tidak dapat dibaca atau rusak. Pastikan berkas berasal dari format Excel OOXML (.xlsx) yang valid.",
        )
    })?;

    if range.is_empty() {
        return Ok(Vec::new());
    }

    let Some((end_row, end_col)) = range.end() else {
        return Ok(Vec::new());
    };

    let row_count = (end_row as usize) + 1;
    if row_count > MAX_DATEK_ROWS {
        return Err(napi_http_error(
            413,
            "PAYLOAD_TOO_LARGE",
            &format!(
                "Jumlah baris lembar kerja melebihi batas maksimal {} baris.",
                MAX_DATEK_ROWS
            ),
        ));
    }

    let mut non_master_merged: HashSet<(u32, u32)> = HashSet::new();
    if let Ok(merges) = workbook.merge_cells_by_sheet_name(&selected_sheet) {
        for dim in merges {
            for r in dim.start.0..=dim.end.0 {
                for c in dim.start.1..=dim.end.1 {
                    if (r, c) != dim.start {
                        non_master_merged.insert((r, c));
                    }
                }
            }
        }
    }

    let mut headers: Vec<(u32, String)> = Vec::new();
    for c in 0..=end_col {
        if non_master_merged.contains(&(0, c)) {
            continue;
        }
        if let Some(cell) = range.get_value((0, c)) {
            let name = calamine_cell_to_string(cell).trim().to_string();
            if !name.is_empty() {
                headers.push((c, name));
            }
        }
    }

    if headers.is_empty() {
        return Ok(Vec::new());
    }

    let mut rows = Vec::new();
    for r in 1..=end_row {
        let mut record: Vec<(String, String)> = Vec::with_capacity(headers.len());
        let mut has_data = false;

        for (c, name) in &headers {
            let val = if non_master_merged.contains(&(r, *c)) {
                String::new()
            } else {
                range
                    .get_value((r, *c))
                    .map(calamine_cell_to_string)
                    .unwrap_or_default()
            };
            if !val.is_empty() {
                has_data = true;
            }
            record.push((name.clone(), val));
        }

        if !has_data {
            continue;
        }

        if let Some(mapped) = map_to_raw_datek_row(&record, r + 1) {
            rows.push(mapped);
        }
    }

    Ok(rows)
}

pub fn detect_csv_delimiter(sample_text: &str) -> u8 {
    let clean = sample_text.strip_prefix('\u{FEFF}').unwrap_or(sample_text);
    let bytes = clean.as_bytes();
    let len = bytes.len();

    let mut start_idx = 0;
    while start_idx < len {
        let mut line_end = start_idx;
        while line_end < len && bytes[line_end] != b'\r' && bytes[line_end] != b'\n' {
            line_end += 1;
        }
        if !clean[start_idx..line_end].trim().is_empty() {
            break;
        }
        start_idx = line_end;
        if start_idx < len && bytes[start_idx] == b'\r' {
            start_idx += 1;
        }
        if start_idx < len && bytes[start_idx] == b'\n' {
            start_idx += 1;
        }
    }

    let mut in_quotes = false;
    let mut comma_count = 0usize;
    let mut semicolon_count = 0usize;
    let mut tab_count = 0usize;
    let mut i = start_idx;

    while i < len {
        let ch = bytes[i];
        if ch == b'"' {
            if in_quotes && i + 1 < len && bytes[i + 1] == b'"' {
                i += 2;
                continue;
            }
            in_quotes = !in_quotes;
            i += 1;
            continue;
        }
        if !in_quotes && (ch == b'\r' || ch == b'\n') {
            break;
        }
        if !in_quotes {
            if ch == b',' {
                comma_count += 1;
            } else if ch == b';' {
                semicolon_count += 1;
            } else if ch == b'\t' {
                tab_count += 1;
            }
        }
        i += 1;
    }

    if semicolon_count > 0 && comma_count == 0 {
        return b';';
    }
    if tab_count > 0 && comma_count == 0 && semicolon_count == 0 {
        return b'\t';
    }
    if semicolon_count > comma_count && semicolon_count >= tab_count {
        return b';';
    }
    if tab_count > comma_count && tab_count > semicolon_count {
        return b'\t';
    }
    b','
}

fn decode_csv_bytes(buf: &[u8]) -> std::result::Result<String, napi::Error> {
    if buf.starts_with(&ZIP_MAGIC) {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Konten berkas .csv tidak valid atau mengandung data biner yang tidak didukung.",
        ));
    }

    let has_utf16le_bom = buf.len() >= 2 && buf[0] == 0xff && buf[1] == 0xfe;
    if !has_utf16le_bom && buf.contains(&0u8) {
        return Err(napi_http_error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Konten berkas .csv tidak valid atau mengandung data biner yang tidak didukung.",
        ));
    }

    let decoded = if has_utf16le_bom {
        let body = &buf[2..];
        let mut units = Vec::with_capacity(body.len() / 2);
        for chunk in body.chunks_exact(2) {
            units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(buf).into_owned()
    };

    Ok(decoded.strip_prefix('\u{FEFF}').unwrap_or(&decoded).to_string())
}

pub fn parse_datek_csv_bytes(buf: &[u8]) -> std::result::Result<Vec<RawDatekRow>, napi::Error> {
    let text = decode_csv_bytes(buf)?;
    let sample: String = text.chars().take(8192).collect();
    let delimiter = detect_csv_delimiter(&sample);

    let mut rdr = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .flexible(true)
        .trim(csv::Trim::All)
        .has_headers(false)
        .from_reader(text.as_bytes());

    let mut headers: Option<Vec<String>> = None;
    let mut data_record_count: usize = 0;
    let mut rows: Vec<RawDatekRow> = Vec::new();
    let mut rec = csv::StringRecord::new();

    loop {
        let start_byte = rdr.position().byte() as usize;
        let has_next = rdr.read_record(&mut rec).map_err(|_| {
            napi_http_error(
                400,
                "VALIDATION_ERROR",
                "Berkas CSV tidak dapat diurai. Periksa format pemisah kolom dan tanda kutip.",
            )
        })?;
        if !has_next {
            break;
        }
        let end_byte = rdr.position().byte() as usize;
        let raw_record_bytes = end_byte
            .saturating_sub(start_byte)
            .max(rec.as_slice().len());
        if raw_record_bytes > MAX_CSV_RECORD_BYTES {
            return Err(napi_http_error(
                413,
                "PAYLOAD_TOO_LARGE",
                "Ukuran baris pada berkas CSV melebihi batas maksimal 1 MB per baris.",
            ));
        }

        // Skip whitespace-only / empty lines
        if rec.iter().all(|f| f.trim().is_empty()) {
            continue;
        }

        if headers.is_none() {
            let hdrs: Vec<String> = rec.iter().map(|f| f.trim().to_string()).collect();
            headers = Some(hdrs);
            continue;
        }

        data_record_count += 1;
        if data_record_count > MAX_DATEK_ROWS {
            return Err(napi_http_error(
                413,
                "PAYLOAD_TOO_LARGE",
                &format!(
                    "Jumlah baris CSV melebihi batas maksimal {} baris.",
                    MAX_DATEK_ROWS
                ),
            ));
        }

        let hdrs = headers.as_ref().unwrap();
        let mut pairs: Vec<(String, String)> = Vec::with_capacity(hdrs.len());
        for (col_idx, hdr) in hdrs.iter().enumerate() {
            if is_dangerous_key(&hdr.trim().to_ascii_lowercase()) {
                continue;
            }
            let val = rec.get(col_idx).unwrap_or("").trim().to_string();
            pairs.push((hdr.clone(), val));
        }

        let idx_0 = (data_record_count - 1) as u32;
        if let Some(mapped) = map_to_raw_datek_row(&pairs, idx_0 + 2) {
            rows.push(mapped);
        }
    }

    Ok(rows)
}

pub struct ParseDatekXlsxTask {
    data: Vec<u8>,
}

impl Task for ParseDatekXlsxTask {
    type Output = Vec<RawDatekRow>;
    type JsValue = Vec<RawDatekRow>;

    fn compute(&mut self) -> Result<Self::Output> {
        parse_datek_xlsx_bytes(&self.data)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct ParseDatekCsvTask {
    data: Vec<u8>,
}

impl Task for ParseDatekCsvTask {
    type Output = Vec<RawDatekRow>;
    type JsValue = Vec<RawDatekRow>;

    fn compute(&mut self) -> Result<Self::Output> {
        parse_datek_csv_bytes(&self.data)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
pub fn parse_datek_xlsx(buf: Buffer) -> AsyncTask<ParseDatekXlsxTask> {
    AsyncTask::new(ParseDatekXlsxTask {
        data: buf.to_vec(),
    })
}

#[napi]
pub fn parse_datek_csv(buf: Buffer) -> AsyncTask<ParseDatekCsvTask> {
    AsyncTask::new(ParseDatekCsvTask {
        data: buf.to_vec(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    fn make_raw_zip_entry(
        name: &[u8],
        method: u16,
        flags: u16,
        compressed: &[u8],
        declared_uncompressed: u32,
    ) -> Vec<u8> {
        let mut out = Vec::new();
        // LFH
        out.extend_from_slice(&ZIP_LFH_SIGNATURE.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&flags.to_le_bytes());
        out.extend_from_slice(&method.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // mod time
        out.extend_from_slice(&0u16.to_le_bytes()); // mod date
        out.extend_from_slice(&0u32.to_le_bytes()); // crc
        out.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
        out.extend_from_slice(&declared_uncompressed.to_le_bytes());
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(name);
        out.extend_from_slice(compressed);
        let cd_offset = out.len() as u32;

        // CD
        out.extend_from_slice(&ZIP_CD_SIGNATURE.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&flags.to_le_bytes());
        out.extend_from_slice(&method.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
        out.extend_from_slice(&declared_uncompressed.to_le_bytes());
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // LFH offset 0
        out.extend_from_slice(name);
        let cd_size = (out.len() as u32) - cd_offset;

        // EOCD
        out.extend_from_slice(&ZIP_EOCD_SIGNATURE.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    #[test]
    fn zip_guard_rejects_over_256_entries() {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zw = ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            for i in 0..257 {
                zw.start_file(format!("e{}.txt", i), opts).unwrap();
                zw.write_all(b"x").unwrap();
            }
            zw.finish().unwrap();
        }
        let err = validate_xlsx_zip_bytes(&cursor.into_inner()).unwrap_err();
        assert!(err.reason.starts_with("NAPI_HTTP|413|PAYLOAD_TOO_LARGE|"));
    }

    #[test]
    fn zip_guard_rejects_declared_over_50mb_and_actual_deflate_bomb() {
        // Declared > 50MB
        let declared_bomb = make_raw_zip_entry(b"a.xml", 0, 0, b"hi", 51 * 1024 * 1024);
        let err = validate_xlsx_zip_bytes(&declared_bomb).unwrap_err();
        assert!(err.reason.starts_with("NAPI_HTTP|413|PAYLOAD_TOO_LARGE|"));

        // Actual deflate stream exceeding 50MB despite small declared size
        let mut encoder =
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::best());
        let zeros = vec![0u8; 51 * 1024 * 1024];
        encoder.write_all(&zeros).unwrap();
        let compressed = encoder.finish().unwrap();
        let real_bomb = make_raw_zip_entry(b"xl/sheet1.xml", 8, 0, &compressed, 100);
        let err2 = validate_xlsx_zip_bytes(&real_bomb).unwrap_err();
        assert!(err2.reason.starts_with("NAPI_HTTP|413|PAYLOAD_TOO_LARGE|"));
    }

    #[test]
    fn zip_guard_rejects_zip64_encrypted_method_and_corrupt_deflate() {
        // Encrypted flag
        let enc = make_raw_zip_entry(b"a.xml", 0, 0x0001, b"abc", 3);
        assert!(validate_xlsx_zip_bytes(&enc)
            .unwrap_err()
            .reason
            .starts_with("NAPI_HTTP|415|UNSUPPORTED_MEDIA_TYPE|"));

        // Unsupported compression method 9
        let bad_method = make_raw_zip_entry(b"a.xml", 9, 0, b"abc", 3);
        assert!(validate_xlsx_zip_bytes(&bad_method)
            .unwrap_err()
            .reason
            .starts_with("NAPI_HTTP|415|UNSUPPORTED_MEDIA_TYPE|"));

        // Corrupt deflate
        let corrupt = make_raw_zip_entry(b"a.xml", 8, 0, &[0xff, 0xff, 0xff, 0xff], 10);
        assert!(validate_xlsx_zip_bytes(&corrupt)
            .unwrap_err()
            .reason
            .starts_with("NAPI_HTTP|415|UNSUPPORTED_MEDIA_TYPE|"));

        // ZIP64 sentinel
        let mut zip64 = make_raw_zip_entry(b"a.xml", 0, 0, b"abc", 3);
        let eocd_pos = zip64.len() - 22;
        zip64[eocd_pos + 12..eocd_pos + 16].copy_from_slice(&0xffff_ffffu32.to_le_bytes());
        assert!(validate_xlsx_zip_bytes(&zip64)
            .unwrap_err()
            .reason
            .starts_with("NAPI_HTTP|415|UNSUPPORTED_MEDIA_TYPE|"));
    }

    #[test]
    fn csv_parser_handles_utf16le_semicolon_aliases_and_proto_pollution() {
        let csv_text = "SIA;Nama Pelanggan;LALTOG CUSTOMER;Lokasi Nama ODP;LatLog ODP;Port Di ODP;Node Akses GPON;SN Modem ONT;Slot OLT;Redaman;Catatan;__proto__;constructor\r\n\
                        SIA-101;PT Maju;-2,974656, 104,756455;ODP Pasar;-2.974656, 104.756455;4;plbhraga01;ZTEG999;1/1/2;-19,42;Aman;polluted;evil\r\n";

        let mut utf16 = vec![0xffu8, 0xfeu8];
        for unit in csv_text.encode_utf16() {
            utf16.extend_from_slice(&unit.to_le_bytes());
        }

        let rows = parse_datek_csv_bytes(&utf16).unwrap();
        assert_eq!(rows.len(), 1);
        let r = &rows[0];
        assert_eq!(r.row_number, Some(2));
        assert_eq!(r.sia, "SIA-101");
        assert_eq!(r.customer_name, "PT Maju");
        assert_eq!(r.raw_customer_coord.as_deref(), Some("-2,974656, 104,756455"));
        assert_eq!(r.odp_name.as_deref(), Some("ODP Pasar"));
        assert_eq!(r.port, Some(4));
        assert_eq!(r.gpon_node, "PLBHRAGA01");
        assert_eq!(r.ont_sn.as_deref(), Some("ZTEG999"));
        assert_eq!(r.olt_slot.as_deref(), Some("1/1/2"));
        assert!((r.redaman.unwrap() - -19.42).abs() < 1e-6);
        assert_eq!(r.catatan.as_deref(), Some("Aman"));
    }

    #[test]
    fn csv_parser_rejects_over_50000_rows_and_1mb_record() {
        let mut big = String::from("sia,nama\n");
        for i in 1..=50_001 {
            big.push_str(&format!("SIA-{},Name\n", i));
        }
        let err = parse_datek_csv_bytes(big.as_bytes()).unwrap_err();
        assert!(err.reason.starts_with("NAPI_HTTP|413|PAYLOAD_TOO_LARGE|"));

        let huge_record = format!("sia,nama\nSIA-1,{}\n", "A".repeat(MAX_CSV_RECORD_BYTES + 16));
        let err2 = parse_datek_csv_bytes(huge_record.as_bytes()).unwrap_err();
        assert!(err2.reason.starts_with("NAPI_HTTP|413|PAYLOAD_TOO_LARGE|"));
    }

    #[test]
    fn xlsx_parser_reads_real_xlsx_generated_by_rust_xlsxwriter() {
        let mut wb = rust_xlsxwriter::Workbook::new();
        let ws = wb.add_worksheet();
        ws.set_name("GPON PLB Master").unwrap();
        ws.write_string(0, 0, "SIA").unwrap();
        ws.write_string(0, 1, "Nama Pelanggan").unwrap();
        ws.write_string(0, 2, "LALTOG CUSTOMER").unwrap();
        ws.write_string(0, 3, "Redaman").unwrap();
        ws.write_string(0, 4, "__proto__").unwrap();
        ws.write_string(1, 0, "SIA-XLSX-1").unwrap();
        ws.write_string(1, 1, "Andi Wijaya").unwrap();
        ws.write_string(1, 2, "-2.98, 104.75").unwrap();
        ws.write_number(1, 3, -21.5).unwrap();
        ws.write_string(1, 4, "hack").unwrap();

        let bytes = wb.save_to_buffer().unwrap();
        let rows = parse_datek_xlsx_bytes(&bytes).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].sia, "SIA-XLSX-1");
        assert_eq!(rows[0].customer_name, "Andi Wijaya");
        assert_eq!(rows[0].raw_customer_coord.as_deref(), Some("-2.98, 104.75"));
        assert!((rows[0].redaman.unwrap() - -21.5).abs() < 1e-6);
    }
}
