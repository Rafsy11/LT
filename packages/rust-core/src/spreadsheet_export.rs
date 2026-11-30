use crate::napi_http_error;
use chrono::{DateTime, FixedOffset, NaiveDate, NaiveDateTime, Utc};
use napi::bindgen_prelude::*;
use napi::Task;
use napi_derive::napi;
use rust_xlsxwriter::{
    Color, DocProperties, Format, FormatAlign, FormatBorder, Workbook, Worksheet,
};
use serde::Deserialize;
use std::collections::HashMap;
use std::time::SystemTime;

const BRAND_HEADER_COLOR: u32 = 0x0E5B92;
const BRAND_SUBTITLE_COLOR: u32 = 0xF0F7FF;
const ZEBRA_ROW_COLOR: u32 = 0xF8FAFC;
const BORDER_COLOR: u32 = 0xDCE7F0;
const HEADER_TEXT_COLOR: u32 = 0xFFFFFF;
const DARK_TEXT_COLOR: u32 = 0x0F172A;
const MUTED_TEXT_COLOR: u32 = 0x475569;

const OVERVIEW_HEADERS: [&str; 14] = [
    "No",
    "No. Tiket",
    "Pelanggan",
    "Nomor SIA",
    "Tipe Pekerjaan",
    "Cluster",
    "ODP / Port",
    "Teknisi",
    "Status",
    "Prioritas",
    "Redaman (dBm)",
    "Klasifikasi Redaman",
    "Waktu Dibuat (WIB)",
    "Keterangan / Anomali",
];

const ODP_HEADERS: [&str; 11] = [
    "Cluster",
    "Kode ODP",
    "Port",
    "Status Port",
    "Pelanggan",
    "Nomor SIA",
    "Redaman (dBm)",
    "Klasifikasi Redaman",
    "Terakhir Dicek (WIB)",
    "Teknisi",
    "Catatan Inspeksi",
];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportTicketInput {
    #[serde(default)]
    pub ticket_number: Option<String>,
    #[serde(default)]
    pub customer_name: Option<String>,
    #[serde(default)]
    pub sia_number: Option<String>,
    #[serde(default)]
    pub ticket_type: Option<String>,
    #[serde(default)]
    pub cluster: Option<String>,
    #[serde(default)]
    pub splitter_code: Option<String>,
    #[serde(default)]
    pub port_number: Option<f64>,
    #[serde(default)]
    pub assigned_tech: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub priority: Option<String>,
    #[serde(default)]
    pub current_attenuation: Option<f64>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub is_location_flagged: Option<bool>,
    #[serde(default)]
    pub distance_to_splitter_m: Option<f64>,
    #[serde(default)]
    pub complaint_summary: Option<String>,
    #[serde(default)]
    pub admin_notes: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewExportMeta {
    #[serde(default)]
    pub cluster_label: String,
    #[serde(default)]
    pub status_label: String,
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub exported_by: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewWorkbookInput {
    pub tickets: Vec<ExportTicketInput>,
    pub meta: OverviewExportMeta,
    #[serde(default)]
    pub generated_at_iso: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPortActivityInput {
    #[serde(default)]
    pub date: Option<String>,
    #[serde(default)]
    pub technician: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSplitterPortInput {
    pub port_number: f64,
    #[serde(default)]
    pub is_occupied: bool,
    #[serde(default)]
    pub customer_name: Option<String>,
    #[serde(default)]
    pub sia_number: Option<String>,
    #[serde(default)]
    pub attenuation: Option<f64>,
    #[serde(default)]
    pub last_activity: Option<ExportPortActivityInput>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSplitterInput {
    #[serde(default)]
    pub cluster_code: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub splitter_code: String,
    #[serde(default)]
    pub location_name: Option<String>,
    #[serde(default)]
    pub used_ports: u32,
    #[serde(default)]
    pub max_ports: u32,
    #[serde(default)]
    pub ports: Vec<ExportSplitterPortInput>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OdpExportMeta {
    #[serde(default)]
    pub exported_by: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OdpWorkbookInput {
    pub splitter: ExportSplitterInput,
    pub meta: OdpExportMeta,
    #[serde(default)]
    pub generated_at_iso: Option<String>,
}

#[derive(Debug, Clone)]
enum CellVal {
    Text(String),
    Number(f64),
}

impl CellVal {
    fn as_display_string(&self) -> String {
        match self {
            CellVal::Text(s) => s.clone(),
            CellVal::Number(n) => {
                if !n.is_finite() {
                    String::new()
                } else if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_991.0 {
                    format!("{}", *n as i64)
                } else {
                    n.to_string()
                }
            }
        }
    }

    fn as_str(&self) -> &str {
        match self {
            CellVal::Text(s) => s.as_str(),
            CellVal::Number(_) => "",
        }
    }
}

#[napi]
pub fn sanitize_export_filename_segment(segment: String) -> String {
    let trimmed = segment.trim();
    // 1. Replace /\.{2,}/g with '-'
    let mut step1 = String::with_capacity(trimmed.len());
    let chars: Vec<char> = trimmed.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '.' {
            let start = i;
            while i < chars.len() && chars[i] == '.' {
                i += 1;
            }
            if i - start >= 2 {
                step1.push('-');
            } else {
                step1.push('.');
            }
        } else {
            step1.push(chars[i]);
            i += 1;
        }
    }

    // 2. Replace /[^a-zA-Z0-9._-]+/g with '-'
    let mut step2 = String::with_capacity(step1.len());
    let mut in_bad = false;
    for ch in step1.chars() {
        if ch.is_ascii_alphanumeric() || ch == '.' || ch == '_' || ch == '-' {
            in_bad = false;
            step2.push(ch);
        } else if !in_bad {
            in_bad = true;
            step2.push('-');
        }
    }

    // 3. Replace /-{2,}/g with '-'
    let mut step3 = String::with_capacity(step2.len());
    let mut prev_dash = false;
    for ch in step2.chars() {
        if ch == '-' {
            if !prev_dash {
                step3.push('-');
                prev_dash = true;
            }
        } else {
            prev_dash = false;
            step3.push(ch);
        }
    }

    // 4. Trim single leading/trailing '-'
    let cleaned = step3.trim_matches('-');
    if cleaned.is_empty() {
        "report".to_string()
    } else {
        cleaned.to_string()
    }
}

pub fn neutralize_spreadsheet_text(raw: &str) -> String {
    let starts_formula = matches!(
        raw.as_bytes().first(),
        Some(b'\t' | b'\r' | b'=' | b'+' | b'-' | b'@')
    );
    let trimmed_starts_formula = matches!(
        raw.trim_start().as_bytes().first(),
        Some(b'=' | b'+' | b'-' | b'@' | b'\t' | b'\r')
    );
    if starts_formula || trimmed_starts_formula {
        format!("'{}", raw)
    } else {
        raw.to_string()
    }
}

fn sanitize_cell_val(cell: &CellVal) -> CellVal {
    match cell {
        CellVal::Number(n) => {
            if n.is_finite() {
                CellVal::Number(*n)
            } else {
                CellVal::Text(String::new())
            }
        }
        CellVal::Text(s) => CellVal::Text(neutralize_spreadsheet_text(s)),
    }
}

pub fn normalize_report_text(value: Option<&str>, empty_fallback: &str) -> String {
    let Some(raw) = value else {
        return empty_fallback.to_string();
    };
    let replaced: String = raw
        .chars()
        .map(|c| {
            if c == '\r' || c == '\n' || c == '\t' {
                ' '
            } else {
                c
            }
        })
        .collect();

    let mut collapsed = String::with_capacity(replaced.len());
    let mut prev_space = false;
    for ch in replaced.trim().chars() {
        if ch.is_whitespace() {
            if !prev_space {
                collapsed.push(' ');
                prev_space = true;
            }
        } else {
            prev_space = false;
            collapsed.push(ch);
        }
    }

    if collapsed.is_empty() || collapsed == "-" {
        empty_fallback.to_string()
    } else {
        collapsed
    }
}

fn parse_iso_datetime(s: &str) -> Option<DateTime<Utc>> {
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Some(dt.with_timezone(&Utc));
    }
    if let Ok(dt) = DateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f %z") {
        return Some(dt.with_timezone(&Utc));
    }
    if let Ok(ndt) = NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f") {
        return Some(ndt.and_utc());
    }
    if let Ok(ndt) = NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S") {
        return Some(ndt.and_utc());
    }
    if let Ok(nd) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return nd.and_hms_opt(0, 0, 0).map(|ndt| ndt.and_utc());
    }
    None
}

pub fn format_report_datetime_wib(value: Option<&str>) -> String {
    let clean = normalize_report_text(value, "");
    if clean.is_empty() {
        return String::new();
    }
    if let Some(dt_utc) = parse_iso_datetime(&clean) {
        let wib = FixedOffset::east_opt(7 * 3600).unwrap();
        let local = dt_utc.with_timezone(&wib);
        return local.format("%d/%m/%Y %H:%M WIB").to_string();
    }
    clean
}

fn is_attenuation_bad(v: f64) -> bool {
    v.is_finite() && !(-28.0..=-10.0).contains(&v)
}

fn format_report_attenuation(att: Option<f64>) -> (Option<f64>, &'static str) {
    let Some(v) = att else {
        return (None, "Belum Diukur");
    };
    if !v.is_finite() || v == 0.0 {
        return (None, "Belum Diukur");
    }
    let label = if !(-28.0..=-10.0).contains(&v) {
        "Kritis"
    } else if (-25.0..=-10.0).contains(&v) {
        "Normal"
    } else {
        "Peringatan"
    };
    let mut rounded = (v * 100.0).round() / 100.0;
    if rounded == 0.0 {
        rounded = 0.0;
    }
    (Some(rounded), label)
}

fn format_report_port_slot(port: Option<f64>) -> String {
    let Some(p) = port else {
        return String::new();
    };
    if !p.is_finite() || p <= 0.0 {
        return String::new();
    }
    format!("P{:02}", p.trunc() as i64)
}

fn status_badge_colors(label: &str) -> Option<(u32, u32)> {
    match label {
        "Normal" | "Selesai" => Some((0xDCFCE7, 0x056434)),
        "Siap PSB" | "Dalam proses" => Some((0xE0F2FE, 0x0369A1)),
        "Peringatan" | "Menunggu verifikasi" => Some((0xFEF3C7, 0x92400E)),
        "Menunggu" => Some((0xF1F5F9, 0x334155)),
        "Kritis" | "High" => Some((0xFEE2E2, 0x991B1B)),
        "Dibatalkan" => Some((0xF1F5F9, 0x64748B)),
        "Belum Diukur" => Some((0xF1F5F9, 0x475569)),
        _ => None,
    }
}

fn compute_column_widths(
    headers: &[&str],
    rows: &[Vec<CellVal>],
    min_widths: &[usize],
    max_widths: &[usize],
) -> Vec<usize> {
    let mut widths = Vec::with_capacity(headers.len());
    for (col_idx, hdr) in headers.iter().enumerate() {
        let mut max_len = hdr.chars().count();
        for row in rows {
            if let Some(cell) = row.get(col_idx) {
                let len = cell.as_display_string().chars().count();
                if len > max_len {
                    max_len = len;
                }
            }
        }
        let min_w = min_widths.get(col_idx).copied().unwrap_or(10);
        let max_w = max_widths.get(col_idx).copied().unwrap_or(40);
        widths.push((max_len + 4).min(max_w).max(min_w));
    }
    widths
}

fn calculate_wrapped_row_height(row_values: &[CellVal], col_widths: &[usize]) -> f64 {
    let mut max_lines: usize = 1;
    for (i, val) in row_values.iter().enumerate() {
        let text = val.as_display_string();
        if text.is_empty() {
            continue;
        }
        let col_w = col_widths.get(i).copied().unwrap_or(20);
        let effective_chars = col_w.saturating_sub(5).max(8);
        let mut total_lines: usize = 0;
        for seg in text.split('\n') {
            let clean_seg = seg.strip_suffix('\r').unwrap_or(seg);
            let seg_len = clean_seg.chars().count();
            let lines = if seg_len == 0 {
                1
            } else {
                seg_len.div_ceil(effective_chars)
            };
            total_lines += lines;
        }
        if total_lines > max_lines {
            max_lines = total_lines;
        }
    }
    (max_lines * 16 + 10).max(24) as f64
}

fn base_thin_border_format() -> Format {
    Format::new()
        .set_font_name("Calibri")
        .set_font_size(10)
        .set_font_color(Color::RGB(DARK_TEXT_COLOR))
        .set_border(FormatBorder::Thin)
        .set_border_color(Color::RGB(BORDER_COLOR))
}

fn apply_title_banner(
    sheet: &mut Worksheet,
    col_count: u16,
    title: &str,
    subtitle: &str,
    summary_text: &str,
) -> std::result::Result<(), rust_xlsxwriter::XlsxError> {
    let last_col = col_count - 1;

    let title_fmt = Format::new()
        .set_font_name("Calibri")
        .set_font_size(13)
        .set_bold()
        .set_font_color(Color::RGB(HEADER_TEXT_COLOR))
        .set_background_color(Color::RGB(BRAND_HEADER_COLOR))
        .set_align(FormatAlign::VerticalCenter)
        .set_align(FormatAlign::Left)
        .set_indent(1);
    sheet.merge_range(0, 0, 0, last_col, title, &title_fmt)?;
    sheet.set_row_height(0, 28.0)?;

    let sub_fmt = Format::new()
        .set_font_name("Calibri")
        .set_font_size(10)
        .set_font_color(Color::RGB(MUTED_TEXT_COLOR))
        .set_background_color(Color::RGB(BRAND_SUBTITLE_COLOR))
        .set_align(FormatAlign::VerticalCenter)
        .set_align(FormatAlign::Left)
        .set_indent(1);
    sheet.merge_range(1, 0, 1, last_col, subtitle, &sub_fmt)?;
    sheet.set_row_height(1, 20.0)?;

    let summary_fmt = Format::new()
        .set_font_name("Calibri")
        .set_font_size(10)
        .set_bold()
        .set_font_color(Color::RGB(DARK_TEXT_COLOR))
        .set_background_color(Color::RGB(BRAND_SUBTITLE_COLOR))
        .set_align(FormatAlign::VerticalCenter)
        .set_align(FormatAlign::Left)
        .set_indent(1)
        .set_border_bottom(FormatBorder::Medium)
        .set_border_bottom_color(Color::RGB(BRAND_HEADER_COLOR));
    sheet.merge_range(2, 0, 2, last_col, summary_text, &summary_fmt)?;
    sheet.set_row_height(2, 22.0)?;

    sheet.set_row_height(3, 8.0)?;
    Ok(())
}

fn apply_header_row(
    sheet: &mut Worksheet,
    headers: &[&str],
) -> std::result::Result<(), rust_xlsxwriter::XlsxError> {
    let header_fmt = Format::new()
        .set_font_name("Calibri")
        .set_font_size(10.5)
        .set_bold()
        .set_font_color(Color::RGB(HEADER_TEXT_COLOR))
        .set_background_color(Color::RGB(BRAND_HEADER_COLOR))
        .set_align(FormatAlign::VerticalCenter)
        .set_align(FormatAlign::Center)
        .set_text_wrap()
        .set_border(FormatBorder::Thin)
        .set_border_color(Color::RGB(BORDER_COLOR));

    sheet.set_row_height(4, 28.0)?;
    for (col_idx, hdr) in headers.iter().enumerate() {
        sheet.write_string_with_format(4, col_idx as u16, *hdr, &header_fmt)?;
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum CellStyleKind {
    CenterWrap,
    SiaText,
    AttenuationNum,
    AttenuationBlank,
    Center,
    LeftWrap,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct FormatCacheKey {
    kind: CellStyleKind,
    zebra: bool,
    badge: Option<(u32, u32)>,
}

fn get_or_build_format(
    cache: &mut HashMap<FormatCacheKey, Format>,
    key: FormatCacheKey,
) -> &Format {
    cache.entry(key).or_insert_with(|| {
        let mut fmt = base_thin_border_format();
        if let Some((bg, fg)) = key.badge {
            fmt = fmt
                .set_background_color(Color::RGB(bg))
                .set_font_color(Color::RGB(fg))
                .set_bold()
                .set_align(FormatAlign::VerticalCenter)
                .set_align(FormatAlign::Center)
                .set_text_wrap();
            return fmt;
        }

        if key.zebra {
            fmt = fmt.set_background_color(Color::RGB(ZEBRA_ROW_COLOR));
        }

        match key.kind {
            CellStyleKind::CenterWrap => fmt
                .set_align(FormatAlign::VerticalCenter)
                .set_align(FormatAlign::Center)
                .set_text_wrap(),
            CellStyleKind::SiaText => fmt
                .set_num_format("@")
                .set_align(FormatAlign::VerticalCenter)
                .set_align(FormatAlign::Left),
            CellStyleKind::AttenuationNum => fmt
                .set_num_format("0.00\" dBm\"")
                .set_align(FormatAlign::VerticalCenter)
                .set_align(FormatAlign::Right),
            CellStyleKind::AttenuationBlank => fmt
                .set_align(FormatAlign::VerticalCenter)
                .set_align(FormatAlign::Right),
            CellStyleKind::Center => fmt
                .set_align(FormatAlign::VerticalCenter)
                .set_align(FormatAlign::Center),
            CellStyleKind::LeftWrap => fmt
                .set_align(FormatAlign::VerticalCenter)
                .set_align(FormatAlign::Left)
                .set_text_wrap(),
        }
    })
}

fn current_utc_iso(override_iso: Option<&str>) -> String {
    if let Some(s) = override_iso {
        if !s.trim().is_empty() {
            return s.to_string();
        }
    }
    let dt: DateTime<Utc> = SystemTime::now().into();
    dt.to_rfc3339()
}

pub fn generate_overview_workbook_bytes(
    input_json: &str,
) -> std::result::Result<Vec<u8>, napi::Error> {
    let input: OverviewWorkbookInput = serde_json::from_str(input_json).map_err(|_| {
        napi_http_error(
            400,
            "VALIDATION_ERROR",
            "Format input ekspor laporan operasional tidak valid.",
        )
    })?;

    let mut workbook = Workbook::new();
    let props = DocProperties::new().set_author("FiberOps Lintasarta");
    workbook.set_properties(&props);

    let sheet = workbook.add_worksheet();
    sheet
        .set_name("Laporan Operasional")
        .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal membuat lembar kerja Excel."))?;
    sheet.set_default_row_height(20.0);
    sheet.set_landscape();
    sheet.set_print_fit_to_pages(1, 0);

    let mut raw_rows: Vec<Vec<CellVal>> = Vec::with_capacity(input.tickets.len());
    let mut completed_count = 0usize;
    let mut pending_verify_count = 0usize;
    let mut in_progress_count = 0usize;
    let mut critical_att_count = 0usize;
    let mut flagged_count = 0usize;

    for (idx, ticket) in input.tickets.iter().enumerate() {
        let status_str = ticket.status.as_deref().unwrap_or("");
        if status_str == "Selesai" {
            completed_count += 1;
        } else if status_str == "Menunggu verifikasi" {
            pending_verify_count += 1;
        } else if status_str == "Dalam proses" {
            in_progress_count += 1;
        }
        if let Some(att) = ticket.current_attenuation {
            if att.is_finite() && att != 0.0 && is_attenuation_bad(att) {
                critical_att_count += 1;
            }
        }
        if ticket.is_location_flagged.unwrap_or(false) {
            flagged_count += 1;
        }

        let (att_num, att_label) = format_report_attenuation(ticket.current_attenuation);
        let port_code = format_report_port_slot(ticket.port_number);
        let odp_display = match ticket
            .splitter_code
            .as_deref()
            .filter(|s| !s.is_empty())
        {
            Some(sc) if !port_code.is_empty() => format!("{} / {}", sc, port_code),
            Some(sc) => sc.to_string(),
            None => String::new(),
        };

        let mut note_parts: Vec<String> = Vec::new();
        if ticket.is_location_flagged.unwrap_or(false) {
            let dist = match ticket.distance_to_splitter_m {
                Some(d) if d.is_finite() => format!(" ({} m)", d.round() as i64),
                _ => String::new(),
            };
            note_parts.push(format!("Anomali Lokasi{}", dist));
        }
        let complaint = normalize_report_text(ticket.complaint_summary.as_deref(), "");
        if !complaint.is_empty() {
            note_parts.push(complaint);
        } else {
            let admin_note = normalize_report_text(ticket.admin_notes.as_deref(), "");
            if !admin_note.is_empty() {
                note_parts.push(admin_note);
            }
        }

        raw_rows.push(vec![
            CellVal::Number((idx + 1) as f64),
            CellVal::Text(normalize_report_text(ticket.ticket_number.as_deref(), "")),
            CellVal::Text(normalize_report_text(ticket.customer_name.as_deref(), "")),
            CellVal::Text(normalize_report_text(ticket.sia_number.as_deref(), "")),
            CellVal::Text(normalize_report_text(ticket.ticket_type.as_deref(), "")),
            CellVal::Text(normalize_report_text(ticket.cluster.as_deref(), "")),
            CellVal::Text(odp_display),
            CellVal::Text(normalize_report_text(
                ticket.assigned_tech.as_deref(),
                "Belum ditugaskan",
            )),
            CellVal::Text(normalize_report_text(ticket.status.as_deref(), "")),
            CellVal::Text(normalize_report_text(ticket.priority.as_deref(), "Normal")),
            match att_num {
                Some(n) => CellVal::Number(n),
                None => CellVal::Text(String::new()),
            },
            CellVal::Text(att_label.to_string()),
            CellVal::Text(format_report_datetime_wib(ticket.created_at.as_deref())),
            CellVal::Text(note_parts.join(" | ")),
        ]);
    }

    let now_iso = current_utc_iso(input.generated_at_iso.as_deref());
    let printed_at = format_report_datetime_wib(Some(&now_iso));
    let query_part = match input.meta.query.as_deref().map(str::trim) {
        Some(q) if !q.is_empty() => format!(
            "  |  Pencarian: \"{}\"",
            normalize_report_text(Some(q), "")
        ),
        _ => String::new(),
    };
    let subtitle = format!(
        "Cluster: {}  |  Status: {}{}  |  Dicetak: {} oleh {}",
        normalize_report_text(Some(&input.meta.cluster_label), "Semua cluster"),
        normalize_report_text(Some(&input.meta.status_label), "Semua"),
        query_part,
        printed_at,
        normalize_report_text(Some(&input.meta.exported_by), "Operator")
    );
    let summary_text = format!(
        "Ringkasan: Total {} Tiket  •  Selesai: {}  •  Dalam Proses: {}  •  Menunggu Verifikasi: {}  •  Redaman Buruk (> 28 dB): {}  •  Anomali Lokasi: {}",
        input.tickets.len(),
        completed_count,
        in_progress_count,
        pending_verify_count,
        critical_att_count,
        flagged_count
    );

    apply_title_banner(
        sheet,
        OVERVIEW_HEADERS.len() as u16,
        "LAPORAN OPERASIONAL TIKET & WORK ORDER — FIBEROPS LINTASARTA",
        &subtitle,
        &summary_text,
    )
    .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal menulis header laporan Excel."))?;

    let col_widths = compute_column_widths(
        &OVERVIEW_HEADERS,
        &raw_rows,
        &[6, 16, 22, 16, 15, 20, 18, 18, 18, 11, 15, 18, 22, 34],
        &[8, 22, 34, 22, 20, 28, 24, 24, 22, 14, 18, 22, 24, 58],
    );

    apply_header_row(sheet, &OVERVIEW_HEADERS)
        .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal menulis kolom laporan Excel."))?;

    let mut format_cache: HashMap<FormatCacheKey, Format> = HashMap::new();
    for (idx, raw_row) in raw_rows.iter().enumerate() {
        let excel_row_idx = (5 + idx) as u32;
        let safe_row: Vec<CellVal> = raw_row.iter().map(sanitize_cell_val).collect();
        let row_height = calculate_wrapped_row_height(&safe_row, &col_widths);
        sheet
            .set_row_height(excel_row_idx, row_height)
            .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal mengatur tinggi baris Excel."))?;

        let is_even = idx % 2 == 1;
        for (col_idx, safe_cell) in safe_row.iter().enumerate() {
            let col_num = col_idx + 1;
            let badge = if col_num == 9 {
                status_badge_colors(raw_row[8].as_str())
            } else if col_num == 10 && raw_row[9].as_str() == "High" {
                status_badge_colors("High")
            } else if col_num == 12 {
                status_badge_colors(raw_row[11].as_str())
            } else {
                None
            };

            let kind = match col_num {
                1 | 2 | 5 | 10 => CellStyleKind::CenterWrap,
                4 => CellStyleKind::SiaText,
                11 => match safe_cell {
                    CellVal::Number(_) => CellStyleKind::AttenuationNum,
                    CellVal::Text(_) => CellStyleKind::AttenuationBlank,
                },
                13 => CellStyleKind::Center,
                _ => CellStyleKind::LeftWrap,
            };

            let fmt = get_or_build_format(
                &mut format_cache,
                FormatCacheKey {
                    kind,
                    zebra: is_even,
                    badge,
                },
            );

            match safe_cell {
                CellVal::Number(n) => {
                    sheet
                        .write_number_with_format(excel_row_idx, col_idx as u16, *n, fmt)
                        .map_err(|_| {
                            napi_http_error(500, "INTERNAL_ERROR", "Gagal menulis sel angka Excel.")
                        })?;
                }
                CellVal::Text(s) => {
                    sheet
                        .write_string_with_format(excel_row_idx, col_idx as u16, s, fmt)
                        .map_err(|_| {
                            napi_http_error(500, "INTERNAL_ERROR", "Gagal menulis sel teks Excel.")
                        })?;
                }
            }
        }
    }

    let last_row = if raw_rows.is_empty() {
        4u32
    } else {
        (4 + raw_rows.len()) as u32
    };
    sheet
        .autofilter(4, 0, last_row, (OVERVIEW_HEADERS.len() - 1) as u16)
        .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal mengatur autoFilter Excel."))?;
    sheet
        .set_freeze_panes(5, 0)
        .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal mengatur freeze panes Excel."))?;

    for (col_idx, &w) in col_widths.iter().enumerate() {
        sheet
            .set_column_width(col_idx as u16, w as f64)
            .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal mengatur lebar kolom Excel."))?;
    }

    workbook
        .save_to_buffer()
        .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal menyerialisasi berkas Excel."))
}

pub fn generate_odp_inspection_workbook_bytes(
    input_json: &str,
) -> std::result::Result<Vec<u8>, napi::Error> {
    let input: OdpWorkbookInput = serde_json::from_str(input_json).map_err(|_| {
        napi_http_error(
            400,
            "VALIDATION_ERROR",
            "Format input ekspor inspeksi ODP tidak valid.",
        )
    })?;

    let mut workbook = Workbook::new();
    let props = DocProperties::new().set_author("FiberOps Lintasarta");
    workbook.set_properties(&props);

    let sheet = workbook.add_worksheet();
    sheet
        .set_name("Inspeksi ODP")
        .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal membuat lembar kerja Excel."))?;
    sheet.set_default_row_height(20.0);
    sheet.set_landscape();
    sheet.set_print_fit_to_pages(1, 0);

    let splitter = &input.splitter;
    let cluster_name_raw = if splitter.name.is_empty() {
        splitter.cluster_code.as_str()
    } else {
        splitter.name.as_str()
    };
    let cluster_name = normalize_report_text(Some(cluster_name_raw), "");
    let splitter_code = normalize_report_text(Some(&splitter.splitter_code), "");

    let mut raw_rows: Vec<Vec<CellVal>> = Vec::with_capacity(splitter.ports.len());
    let mut measured_sum = 0.0f64;
    let mut measured_count = 0usize;
    let mut bad_ports_count = 0usize;

    for port in &splitter.ports {
        if port.is_occupied {
            if let Some(att) = port.attenuation {
                if att.is_finite() && att != 0.0 {
                    measured_sum += att;
                    measured_count += 1;
                    if is_attenuation_bad(att) {
                        bad_ports_count += 1;
                    }
                }
            }
        }

        let (att_num, att_label) = format_report_attenuation(port.attenuation);
        let status_port = if port.is_occupied {
            "Terisi"
        } else {
            "Siap PSB"
        };
        let klasifikasi = if port.is_occupied {
            att_label
        } else {
            "Siap PSB"
        };

        raw_rows.push(vec![
            CellVal::Text(cluster_name.clone()),
            CellVal::Text(splitter_code.clone()),
            CellVal::Text(format_report_port_slot(Some(port.port_number))),
            CellVal::Text(status_port.to_string()),
            CellVal::Text(normalize_report_text(port.customer_name.as_deref(), "")),
            CellVal::Text(normalize_report_text(port.sia_number.as_deref(), "")),
            match att_num {
                Some(n) => CellVal::Number(n),
                None => CellVal::Text(String::new()),
            },
            CellVal::Text(klasifikasi.to_string()),
            CellVal::Text(format_report_datetime_wib(
                port.last_activity.as_ref().and_then(|a| a.date.as_deref()),
            )),
            CellVal::Text(normalize_report_text(
                port.last_activity
                    .as_ref()
                    .and_then(|a| a.technician.as_deref()),
                "",
            )),
            CellVal::Text(normalize_report_text(
                port.last_activity.as_ref().and_then(|a| a.notes.as_deref()),
                "",
            )),
        ]);
    }

    let now_iso = current_utc_iso(input.generated_at_iso.as_deref());
    let printed_at = format_report_datetime_wib(Some(&now_iso));
    let avg_dbm_str = if measured_count > 0 {
        format!("{:.2} dBm", measured_sum / (measured_count as f64))
    } else {
        "Belum diukur".to_string()
    };

    let title = format!(
        "LAPORAN INSPEKSI TEKNIS ODP {} — FIBEROPS LINTASARTA",
        splitter_code
    );
    let subtitle = format!(
        "Cluster: {}  |  Lokasi: {}  |  Dicetak: {} oleh {}",
        cluster_name,
        normalize_report_text(splitter.location_name.as_deref(), "Tidak tercatat"),
        printed_at,
        normalize_report_text(Some(&input.meta.exported_by), "Operator")
    );
    let ready_psb = splitter.max_ports.saturating_sub(splitter.used_ports);
    let summary_text = format!(
        "Ringkasan Port: Terisi {} / {}  •  Siap PSB: {}  •  Rata-rata Redaman: {}  •  Port > 28 dB: {}",
        splitter.used_ports,
        splitter.max_ports,
        ready_psb,
        avg_dbm_str,
        bad_ports_count
    );

    apply_title_banner(
        sheet,
        ODP_HEADERS.len() as u16,
        &title,
        &subtitle,
        &summary_text,
    )
    .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal menulis header laporan Excel."))?;

    let col_widths = compute_column_widths(
        &ODP_HEADERS,
        &raw_rows,
        &[18, 16, 8, 13, 22, 16, 15, 18, 22, 18, 34],
        &[28, 22, 10, 16, 34, 22, 18, 22, 24, 24, 58],
    );

    apply_header_row(sheet, &ODP_HEADERS)
        .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal menulis kolom laporan Excel."))?;

    let mut format_cache: HashMap<FormatCacheKey, Format> = HashMap::new();
    for (idx, raw_row) in raw_rows.iter().enumerate() {
        let excel_row_idx = (5 + idx) as u32;
        let safe_row: Vec<CellVal> = raw_row.iter().map(sanitize_cell_val).collect();
        let row_height = calculate_wrapped_row_height(&safe_row, &col_widths);
        sheet
            .set_row_height(excel_row_idx, row_height)
            .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal mengatur tinggi baris Excel."))?;

        let is_even = idx % 2 == 1;
        for (col_idx, safe_cell) in safe_row.iter().enumerate() {
            let col_num = col_idx + 1;
            let badge = if col_num == 4 {
                status_badge_colors(raw_row[3].as_str())
            } else if col_num == 8 {
                status_badge_colors(raw_row[7].as_str())
            } else {
                None
            };

            let kind = match col_num {
                2 | 3 | 4 | 9 => CellStyleKind::CenterWrap,
                6 => CellStyleKind::SiaText,
                7 => match safe_cell {
                    CellVal::Number(_) => CellStyleKind::AttenuationNum,
                    CellVal::Text(_) => CellStyleKind::AttenuationBlank,
                },
                _ => CellStyleKind::LeftWrap,
            };

            let fmt = get_or_build_format(
                &mut format_cache,
                FormatCacheKey {
                    kind,
                    zebra: is_even,
                    badge,
                },
            );

            match safe_cell {
                CellVal::Number(n) => {
                    sheet
                        .write_number_with_format(excel_row_idx, col_idx as u16, *n, fmt)
                        .map_err(|_| {
                            napi_http_error(500, "INTERNAL_ERROR", "Gagal menulis sel angka Excel.")
                        })?;
                }
                CellVal::Text(s) => {
                    sheet
                        .write_string_with_format(excel_row_idx, col_idx as u16, s, fmt)
                        .map_err(|_| {
                            napi_http_error(500, "INTERNAL_ERROR", "Gagal menulis sel teks Excel.")
                        })?;
                }
            }
        }
    }

    let last_row = if raw_rows.is_empty() {
        4u32
    } else {
        (4 + raw_rows.len()) as u32
    };
    sheet
        .autofilter(4, 0, last_row, (ODP_HEADERS.len() - 1) as u16)
        .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal mengatur autoFilter Excel."))?;
    sheet
        .set_freeze_panes(5, 0)
        .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal mengatur freeze panes Excel."))?;

    for (col_idx, &w) in col_widths.iter().enumerate() {
        sheet
            .set_column_width(col_idx as u16, w as f64)
            .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal mengatur lebar kolom Excel."))?;
    }

    workbook
        .save_to_buffer()
        .map_err(|_| napi_http_error(500, "INTERNAL_ERROR", "Gagal menyerialisasi berkas Excel."))
}

pub struct GenerateOverviewWorkbookTask {
    input_json: String,
}

impl Task for GenerateOverviewWorkbookTask {
    type Output = Vec<u8>;
    type JsValue = Buffer;

    fn compute(&mut self) -> Result<Self::Output> {
        generate_overview_workbook_bytes(&self.input_json)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output.into())
    }
}

pub struct GenerateOdpWorkbookTask {
    input_json: String,
}

impl Task for GenerateOdpWorkbookTask {
    type Output = Vec<u8>;
    type JsValue = Buffer;

    fn compute(&mut self) -> Result<Self::Output> {
        generate_odp_inspection_workbook_bytes(&self.input_json)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output.into())
    }
}

#[napi]
pub fn generate_overview_workbook(input_json: String) -> AsyncTask<GenerateOverviewWorkbookTask> {
    AsyncTask::new(GenerateOverviewWorkbookTask { input_json })
}

#[napi]
pub fn generate_odp_inspection_workbook(input_json: String) -> AsyncTask<GenerateOdpWorkbookTask> {
    AsyncTask::new(GenerateOdpWorkbookTask { input_json })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_filename_segment_matches_js() {
        assert_eq!(
            sanitize_export_filename_segment("ODP-PLB 01/A".to_string()),
            "ODP-PLB-01-A"
        );
        assert_eq!(
            sanitize_export_filename_segment("../../../etc/passwd".to_string()),
            "etc-passwd"
        );
        assert_eq!(sanitize_export_filename_segment("   ---   ".to_string()), "report");
    }

    #[test]
    fn cwe1236_neutralizes_formulas_and_leading_whitespace() {
        assert_eq!(neutralize_spreadsheet_text("=SUM(A1:A2)"), "'=SUM(A1:A2)");
        assert_eq!(neutralize_spreadsheet_text("  +CMD()"), "'  +CMD()");
        assert_eq!(neutralize_spreadsheet_text("\t@evil"), "'\t@evil");
        assert_eq!(neutralize_spreadsheet_text("Normal Text"), "Normal Text");
    }

    #[test]
    fn wib_formatter_converts_utc_to_jakarta() {
        assert_eq!(
            format_report_datetime_wib(Some("2026-11-23T05:30:00.000Z")),
            "23/11/2026 12:30 WIB"
        );
        assert_eq!(
            format_report_datetime_wib(Some("23/11/2026 12:30 WIB")),
            "23/11/2026 12:30 WIB"
        );
    }

    #[test]
    fn overview_and_odp_workbooks_produce_valid_xlsx_buffers() {
        let overview_json = r#"{
            "tickets": [
                {
                    "ticketNumber": "TKT-001",
                    "customerName": "=HYPERLINK(\"http://evil\",\"Click\")",
                    "siaNumber": "001234567890",
                    "ticketType": "Pasang baru",
                    "cluster": "PLBHRAGA01",
                    "splitterCode": "ODP-PLB-001",
                    "portNumber": 4,
                    "assignedTech": "Andi",
                    "status": "Selesai",
                    "priority": "High",
                    "currentAttenuation": -19.42,
                    "createdAt": "2026-11-23T05:30:00.000Z",
                    "isLocationFlagged": true,
                    "distanceToSplitterM": 152.4,
                    "complaintSummary": "Catatan panjang sekali untuk menguji pembungkusan teks otomatis pada sel Excel agar tinggi baris menyesuaikan"
                }
            ],
            "meta": {
                "clusterLabel": "Semua cluster",
                "statusLabel": "Semua",
                "exportedBy": "Admin"
            }
        }"#;
        let buf = generate_overview_workbook_bytes(overview_json).unwrap();
        assert!(buf.starts_with(&[0x50, 0x4b, 0x03, 0x04]));

        let odp_json = r#"{
            "splitter": {
                "clusterCode": "PLBHRAGA01",
                "name": "ODP Test",
                "splitterCode": "ODP-PLB-001",
                "locationName": "Jl. Merdeka",
                "usedPorts": 1,
                "maxPorts": 16,
                "ports": [
                    {
                        "portNumber": 1,
                        "isOccupied": true,
                        "customerName": "+CMD()",
                        "siaNumber": "SIA-001",
                        "attenuation": -29.5,
                        "lastActivity": {
                            "date": "2026-11-23T05:30:00.000Z",
                            "technician": "Budi",
                            "notes": "Redaman tinggi"
                        }
                    }
                ]
            },
            "meta": { "exportedBy": "Admin" }
        }"#;
        let odp_buf = generate_odp_inspection_workbook_bytes(odp_json).unwrap();
        assert!(odp_buf.starts_with(&[0x50, 0x4b, 0x03, 0x04]));
    }
}
