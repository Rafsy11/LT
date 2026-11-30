use napi_derive::napi;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const SOUTH_SUMATRA_MIN_LAT: f64 = -4.0;
pub const SOUTH_SUMATRA_MAX_LAT: f64 = -2.0;
pub const SOUTH_SUMATRA_MIN_LNG: f64 = 103.5;
pub const SOUTH_SUMATRA_MAX_LNG: f64 = 106.0;

const CLUSTER_PRIORITY: [&str; 4] = ["PLBHRAGA01", "PLBBSGGA01", "PLBKBNGR01", "PLBTKEGR01"];

#[napi(object, use_nullable)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawDatekRow {
    pub row_number: Option<u32>,
    pub sia: String,
    pub customer_name: String,
    pub raw_customer_coord: Option<String>,
    pub customer_lat: Option<f64>,
    pub customer_lng: Option<f64>,
    pub odp_name: Option<String>,
    pub raw_odp_coord: Option<String>,
    pub odp_lat: Option<f64>,
    pub odp_lng: Option<f64>,
    pub port: Option<i32>,
    pub gpon_node: String,
    pub ont_sn: Option<String>,
    pub olt_slot: Option<String>,
    pub redaman: Option<f64>,
    pub catatan: Option<String>,
}

#[napi(object)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedCoordinate {
    pub lat: f64,
    pub lng: f64,
    pub is_outlier: bool,
}

#[napi(object)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PalembangClusterData {
    pub cluster_code: String,
    pub name: String,
    pub center_lat: f64,
    pub center_lng: f64,
    pub is_active: bool,
}

#[napi(object, use_nullable)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PalembangSplitterData {
    pub splitter_code: String,
    pub cluster_code: String,
    pub name: Option<String>,
    pub notes: Option<String>,
    pub lat: f64,
    pub lng: f64,
    pub max_ports: u32,
    pub is_active: bool,
    pub coord_key: String,
}

#[napi(object, use_nullable)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PalembangCustomerData {
    pub sia_number: String,
    pub full_name: String,
    pub address: String,
    pub lat: Option<f64>,
    pub lng: Option<f64>,
    pub cluster_code: String,
    pub splitter_code: Option<String>,
    pub port_number: Option<i32>,
    pub current_attenuation: Option<f64>,
    pub status: String,
    pub gpon_node: Option<String>,
    pub olt_slot: Option<String>,
    pub ont_sn: Option<String>,
    pub notes: Option<String>,
}

#[napi(object)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PalembangTopologySummary {
    pub total_rows: u32,
    pub unique_sias: u32,
    pub unique_splitters: u32,
    pub clusters: u32,
    pub rows_without_odp: u32,
    pub duplicate_sias_merged: u32,
    pub comma_coordinates_normalized: u32,
    pub outliers_detected: u32,
}

#[napi(object)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateSiaAnomaly {
    pub sia: String,
    pub kept_row: u32,
    pub dropped_row: u32,
    pub reason: String,
}

#[napi(object)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlierAnomaly {
    pub sia: String,
    pub name: String,
    pub lat: f64,
    pub lng: f64,
    pub location_note: String,
}

#[napi(object)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoordinateFixAnomaly {
    pub row_number: u32,
    pub field: String,
    pub raw: String,
    pub parsed_lat: f64,
    pub parsed_lng: f64,
}

#[napi(object)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PalembangTopologyAnomalies {
    pub duplicate_sias: Vec<DuplicateSiaAnomaly>,
    pub outliers: Vec<OutlierAnomaly>,
    pub coordinate_fixes: Vec<CoordinateFixAnomaly>,
}

#[napi(object)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PalembangTopology {
    pub clusters: Vec<PalembangClusterData>,
    pub splitters: Vec<PalembangSplitterData>,
    pub customers: Vec<PalembangCustomerData>,
    pub summary: PalembangTopologySummary,
    pub anomalies: PalembangTopologyAnomalies,
}

pub fn palembang_clusters() -> Vec<PalembangClusterData> {
    vec![
        PalembangClusterData {
            cluster_code: "PLBHRAGA01".to_string(),
            name: "Palembang H. R. Agam".to_string(),
            center_lat: -2.974656,
            center_lng: 104.756455,
            is_active: true,
        },
        PalembangClusterData {
            cluster_code: "PLBBSGGA01".to_string(),
            name: "Palembang Basuki Rahmat".to_string(),
            center_lat: -2.976546,
            center_lng: 104.751214,
            is_active: true,
        },
        PalembangClusterData {
            cluster_code: "PLBKBNGR01".to_string(),
            name: "Palembang Kebun Bunga".to_string(),
            center_lat: -2.914267,
            center_lng: 104.723914,
            is_active: true,
        },
        PalembangClusterData {
            cluster_code: "PLBTKEGR01".to_string(),
            name: "Palembang Kenten".to_string(),
            center_lat: -2.954798,
            center_lng: 104.771168,
            is_active: true,
        },
    ]
}

#[napi]
pub fn calculate_haversine_distance(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    const R: f64 = 6_371_000.0;
    let d_lat = (lat2 - lat1).to_radians();
    let d_lon = (lon2 - lon1).to_radians();
    let r_lat1 = lat1.to_radians();
    let r_lat2 = lat2.to_radians();

    let sin_dlat = (d_lat / 2.0).sin();
    let sin_dlon = (d_lon / 2.0).sin();
    let a = sin_dlat * sin_dlat + r_lat1.cos() * r_lat2.cos() * sin_dlon * sin_dlon;
    let c = 2.0 * a.sqrt().atan2((1.0 - a).sqrt());
    R * c
}

#[napi]
pub fn has_comma_decimal(raw: Option<String>) -> bool {
    match raw {
        Some(ref s) => has_comma_decimal_str(s),
        None => false,
    }
}

/// Exact lookbehind-free equivalent of JS `/(?<!\.\d*)-?\d+,\d+/g`.
pub fn has_comma_decimal_str(s: &str) -> bool {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    while i < len {
        let start = i;
        let mut pos = i;
        if bytes[pos] == b'-' {
            pos += 1;
        }
        let digit_start = pos;
        while pos < len && bytes[pos].is_ascii_digit() {
            pos += 1;
        }
        if pos > digit_start && pos < len && bytes[pos] == b',' {
            let frac_start = pos + 1;
            let mut frac_end = frac_start;
            while frac_end < len && bytes[frac_end].is_ascii_digit() {
                frac_end += 1;
            }
            if frac_end > frac_start {
                // Check negative lookbehind `(?<!\.\d*)` before `start`
                let mut back = start;
                while back > 0 && bytes[back - 1].is_ascii_digit() {
                    back -= 1;
                }
                let preceded_by_dot_digits = back > 0 && bytes[back - 1] == b'.';
                if !preceded_by_dot_digits {
                    return true;
                }
            }
        }
        i += 1;
    }

    false
}

pub fn is_outside_sumatra_geofence(lat: f64, lng: f64) -> bool {
    !(SOUTH_SUMATRA_MIN_LAT..=SOUTH_SUMATRA_MAX_LAT).contains(&lat)
        || !(SOUTH_SUMATRA_MIN_LNG..=SOUTH_SUMATRA_MAX_LNG).contains(&lng)
}

#[napi]
pub fn parse_coordinate_pair(raw: Option<String>) -> Option<ParsedCoordinate> {
    parse_coordinate_pair_str(raw.as_deref())
}

pub fn parse_coordinate_pair_str(raw: Option<&str>) -> Option<ParsedCoordinate> {
    let raw_str = raw?;
    let s = raw_str.trim();
    if s.is_empty() || s == "-" || s.eq_ignore_ascii_case("null") || s.eq_ignore_ascii_case("none")
    {
        return None;
    }

    // Match JS `/-?\d+(?:[,\.]\d+)?/g`
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut numbers: Vec<f64> = Vec::with_capacity(2);
    let mut i = 0;

    while i < len {
        let start = i;
        if bytes[i] == b'-' {
            if i + 1 < len && bytes[i + 1].is_ascii_digit() {
                i += 1;
            } else {
                i += 1;
                continue;
            }
        }
        if bytes[i].is_ascii_digit() {
            while i < len && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i + 1 < len
                && (bytes[i] == b',' || bytes[i] == b'.')
                && bytes[i + 1].is_ascii_digit()
            {
                i += 1;
                while i < len && bytes[i].is_ascii_digit() {
                    i += 1;
                }
            }
            let token = &s[start..i];
            let normalized = token.replace(',', ".");
            if let Ok(val) = normalized.parse::<f64>() {
                numbers.push(val);
                if numbers.len() == 2 {
                    break;
                }
            }
        } else {
            i += 1;
        }
    }

    if numbers.len() < 2 {
        return None;
    }

    let lat = numbers[0];
    let lng = numbers[1];
    if !lat.is_finite() || !lng.is_finite() {
        return None;
    }
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lng) {
        return None;
    }

    Some(ParsedCoordinate {
        lat,
        lng,
        is_outlier: is_outside_sumatra_geofence(lat, lng),
    })
}

fn find_p1_split_index(trimmed: &str) -> Option<usize> {
    let lower = trimmed.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut pos = 0;
    while let Some(rel) = lower[pos..].find("p1") {
        let idx = pos + rel;
        let word_boundary_before =
            idx == 0 || !(bytes[idx - 1].is_ascii_alphanumeric() || bytes[idx - 1] == b'_');
        if word_boundary_before {
            let mut after = idx + 2;
            while after < bytes.len() && bytes[after].is_ascii_whitespace() {
                after += 1;
            }
            if after < bytes.len() && bytes[after] == b'=' {
                return Some(idx);
            }
        }
        pos = idx + 2;
    }
    None
}

pub fn clean_odp_name(raw_name: Option<&str>) -> (Option<String>, Option<String>) {
    let Some(raw) = raw_name else {
        return (None, None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return (None, None);
    }

    if let Some(split_idx) = find_p1_split_index(trimmed) {
        if split_idx > 0 {
            let base_name = trimmed[..split_idx].trim();
            let port_notes = trimmed[split_idx..].trim();
            let final_name = if !base_name.is_empty() {
                base_name.to_string()
            } else {
                trimmed.chars().take(100).collect()
            };
            return (Some(final_name), Some(port_notes.to_string()));
        }
    }

    if trimmed.chars().count() > 120 {
        let truncated: String = trimmed.chars().take(120).collect();
        return (Some(truncated.trim().to_string()), Some(trimmed.to_string()));
    }

    (Some(trimmed.to_string()), None)
}

fn format_coord_key(lat: f64, lng: f64) -> String {
    let clean_lat = if lat == 0.0 { 0.0 } else { lat };
    let clean_lng = if lng == 0.0 { 0.0 } else { lng };
    format!("{:.5},{:.5}", clean_lat, clean_lng)
}

struct OdpGroup {
    coord_key: String,
    lat: f64,
    lng: f64,
    names: Vec<String>,
    cluster_freq: HashMap<String, usize>,
}

#[napi]
pub fn build_palembang_topology(rows: Vec<RawDatekRow>) -> PalembangTopology {
    let clusters = palembang_clusters();
    let mut duplicate_sias: Vec<DuplicateSiaAnomaly> = Vec::new();
    let mut outliers: Vec<OutlierAnomaly> = Vec::new();
    let mut coordinate_fixes: Vec<CoordinateFixAnomaly> = Vec::new();
    let mut comma_coords_count: u32 = 0;

    // Track coordinate comma normalization
    for row in &rows {
        let row_num = row.row_number.unwrap_or(0);
        let mut row_has_comma_decimal = false;

        if let Some(ref raw_odp) = row.raw_odp_coord {
            if !raw_odp.is_empty() && has_comma_decimal_str(raw_odp) {
                row_has_comma_decimal = true;
                if let Some(parsed) = parse_coordinate_pair_str(Some(raw_odp)) {
                    coordinate_fixes.push(CoordinateFixAnomaly {
                        row_number: row_num,
                        field: "odp".to_string(),
                        raw: raw_odp.clone(),
                        parsed_lat: parsed.lat,
                        parsed_lng: parsed.lng,
                    });
                }
            }
        }

        if let Some(ref raw_cust) = row.raw_customer_coord {
            if !raw_cust.is_empty() && has_comma_decimal_str(raw_cust) {
                row_has_comma_decimal = true;
                if let Some(parsed) = parse_coordinate_pair_str(Some(raw_cust)) {
                    coordinate_fixes.push(CoordinateFixAnomaly {
                        row_number: row_num,
                        field: "customer".to_string(),
                        raw: raw_cust.clone(),
                        parsed_lat: parsed.lat,
                        parsed_lng: parsed.lng,
                    });
                }
            }
        }

        if row_has_comma_decimal {
            comma_coords_count += 1;
        }
    }

    // 1. Group physical ODP coordinates (keyed to 5 decimals) preserving insertion order
    let mut odp_groups: Vec<OdpGroup> = Vec::new();
    let mut odp_key_to_idx: HashMap<String, usize> = HashMap::new();

    for row in &rows {
        let parsed_odp = match (row.odp_lat, row.odp_lng) {
            (Some(lat), Some(lng)) => Some(ParsedCoordinate {
                lat,
                lng,
                is_outlier: false,
            }),
            _ => parse_coordinate_pair_str(row.raw_odp_coord.as_deref()),
        };

        if let Some(odp) = parsed_odp {
            let coord_key = format_coord_key(odp.lat, odp.lng);
            let idx = if let Some(&existing_idx) = odp_key_to_idx.get(&coord_key) {
                existing_idx
            } else {
                let new_idx = odp_groups.len();
                odp_groups.push(OdpGroup {
                    coord_key: coord_key.clone(),
                    lat: odp.lat,
                    lng: odp.lng,
                    names: Vec::new(),
                    cluster_freq: HashMap::new(),
                });
                odp_key_to_idx.insert(coord_key, new_idx);
                new_idx
            };

            let grp = &mut odp_groups[idx];
            if let Some(ref odp_name) = row.odp_name {
                if !odp_name.is_empty() && !grp.names.contains(odp_name) {
                    grp.names.push(odp_name.clone());
                }
            }
            let gpon = if row.gpon_node.is_empty() {
                "PLBHRAGA01".to_string()
            } else {
                row.gpon_node.clone()
            };
            *grp.cluster_freq.entry(gpon).or_insert(0) += 1;
        }
    }

    // Sort ODP groups deterministically: by latitude ascending, then longitude ascending
    let mut sorted_indices: Vec<usize> = (0..odp_groups.len()).collect();
    sorted_indices.sort_by(|&a, &b| {
        let grp_a = &odp_groups[a];
        let grp_b = &odp_groups[b];
        if (grp_a.lat - grp_b.lat).abs() > 0.000001 {
            grp_a.lat.total_cmp(&grp_b.lat)
        } else {
            grp_a.lng.total_cmp(&grp_b.lng)
        }
    });

    let mut splitters: Vec<PalembangSplitterData> = Vec::with_capacity(sorted_indices.len());
    let mut coord_key_to_splitter_code: HashMap<String, String> =
        HashMap::with_capacity(sorted_indices.len());

    for (order_idx, &grp_idx) in sorted_indices.iter().enumerate() {
        let grp = &odp_groups[grp_idx];
        let splitter_code = format!("ODP-PLB-{:03}", order_idx + 1);
        coord_key_to_splitter_code.insert(grp.coord_key.clone(), splitter_code.clone());

        let mut best_cluster = CLUSTER_PRIORITY[0];
        let mut max_count: isize = -1;
        for &cluster_code in &CLUSTER_PRIORITY {
            let count = *grp.cluster_freq.get(cluster_code).unwrap_or(&0) as isize;
            if count > max_count {
                max_count = count;
                best_cluster = cluster_code;
            }
        }

        let fallback_landmark = format!("ODP {}", splitter_code);
        let raw_landmark = grp
            .names
            .first()
            .map(|s| s.as_str())
            .unwrap_or(&fallback_landmark);
        let (cleaned_name, cleaned_notes) = clean_odp_name(Some(raw_landmark));

        splitters.push(PalembangSplitterData {
            splitter_code,
            cluster_code: best_cluster.to_string(),
            name: cleaned_name,
            notes: cleaned_notes,
            lat: grp.lat,
            lng: grp.lng,
            max_ports: 16,
            is_active: true,
            coord_key: grp.coord_key.clone(),
        });
    }

    // 2. Group and deduplicate Customers by SIA preserving insertion order
    let mut sia_groups: Vec<(String, Vec<&RawDatekRow>)> = Vec::new();
    let mut sia_to_idx: HashMap<String, usize> = HashMap::new();

    for row in &rows {
        let sia = row.sia.trim();
        if sia.is_empty() {
            continue;
        }
        if let Some(&idx) = sia_to_idx.get(sia) {
            sia_groups[idx].1.push(row);
        } else {
            let idx = sia_groups.len();
            sia_to_idx.insert(sia.to_string(), idx);
            sia_groups.push((sia.to_string(), vec![row]));
        }
    }

    let mut customers: Vec<PalembangCustomerData> = Vec::with_capacity(sia_groups.len());
    let mut duplicate_sias_merged_count: u32 = 0;

    for (sia, group) in &sia_groups {
        if group.len() > 1 {
            duplicate_sias_merged_count += (group.len() - 1) as u32;
        }

        let mut scored: Vec<(&RawDatekRow, u32)> = group
            .iter()
            .map(|&r| {
                let mut score = 0u32;
                if r.ont_sn.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                    score += 10;
                }
                if r.olt_slot.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                    score += 10;
                }
                if r.redaman.is_some_and(|v| !v.is_nan()) {
                    score += 10;
                }
                if r.port.is_some() {
                    score += 5;
                }
                if r.odp_lat.is_some()
                    || r.raw_odp_coord
                        .as_deref()
                        .is_some_and(|s| !s.trim().is_empty())
                {
                    score += 5;
                }
                (r, score)
            })
            .collect();

        scored.sort_by(|a, b| {
            b.1.cmp(&a.1)
                .then_with(|| a.0.row_number.unwrap_or(0).cmp(&b.0.row_number.unwrap_or(0)))
        });

        let (primary, primary_score) = scored[0];

        for &(dropped, dropped_score) in scored.iter().skip(1) {
            let kept_row = primary.row_number.unwrap_or(0);
            let dropped_row = dropped.row_number.unwrap_or(0);
            duplicate_sias.push(DuplicateSiaAnomaly {
                sia: sia.clone(),
                kept_row,
                dropped_row,
                reason: format!(
                    "Merged into row {} with higher technical completeness score ({} vs {})",
                    kept_row, primary_score, dropped_score
                ),
            });
        }

        let parsed_cust = match (primary.customer_lat, primary.customer_lng) {
            (Some(lat), Some(lng)) => Some(ParsedCoordinate {
                lat,
                lng,
                is_outlier: is_outside_sumatra_geofence(lat, lng),
            }),
            _ => parse_coordinate_pair_str(primary.raw_customer_coord.as_deref()),
        };

        if let Some(ref cust_coord) = parsed_cust {
            if cust_coord.is_outlier {
                let loc_note = if cust_coord.lat < -6.5 {
                    "Jawa Barat (Bandung)"
                } else if cust_coord.lat < -5.5 {
                    "Jabodetabek (Tangerang/Jakarta)"
                } else if cust_coord.lat < -4.5 {
                    "Lampung"
                } else {
                    "Outlier"
                };

                outliers.push(OutlierAnomaly {
                    sia: sia.clone(),
                    name: primary.customer_name.clone(),
                    lat: cust_coord.lat,
                    lng: cust_coord.lng,
                    location_note: loc_note.to_string(),
                });
            }
        }

        let parsed_odp = match (primary.odp_lat, primary.odp_lng) {
            (Some(lat), Some(lng)) => Some(ParsedCoordinate {
                lat,
                lng,
                is_outlier: false,
            }),
            _ => parse_coordinate_pair_str(primary.raw_odp_coord.as_deref()),
        };

        let assigned_splitter_code = parsed_odp.and_then(|odp| {
            let key = format_coord_key(odp.lat, odp.lng);
            coord_key_to_splitter_code.get(&key).cloned()
        });

        let mut notes_parts: Vec<String> = Vec::new();
        if let Some(ref catatan) = primary.catatan {
            let trimmed = catatan.trim();
            if !trimmed.is_empty() {
                notes_parts.push(trimmed.to_string());
            }
        }

        // Preserve original group order for secondary notes (matching palembang-datek.ts:488-501)
        if group.len() > 1 {
            for &alt in group.iter().skip(1) {
                if !alt.customer_name.is_empty() && alt.customer_name != primary.customer_name {
                    notes_parts.push(format!("Alias: {}", alt.customer_name));
                }
                if let Some(ref alt_odp) = alt.odp_name {
                    if !alt_odp.is_empty() && alt.odp_name != primary.odp_name {
                        notes_parts.push(format!("Ref ODP: {}", alt_odp));
                    }
                }
                if !alt.gpon_node.is_empty() && alt.gpon_node != primary.gpon_node {
                    notes_parts.push(format!("Alt GPON: {}", alt.gpon_node));
                }
            }
        }

        if parsed_cust.as_ref().is_some_and(|c| c.is_outlier) {
            notes_parts.push("[Koordinat Luar Sumsel]".to_string());
        }

        let cluster_code = if primary.gpon_node.is_empty() {
            "PLBHRAGA01".to_string()
        } else {
            primary.gpon_node.clone()
        };
        let cluster_name = clusters
            .iter()
            .find(|c| c.cluster_code == cluster_code)
            .map(|c| c.name.as_str())
            .unwrap_or("Palembang");

        let address = match primary.odp_name.as_deref() {
            Some(odp) if !odp.is_empty() => format!("Area {}, Palembang", odp),
            _ => format!("Area {}, Palembang", cluster_name),
        };

        let full_name = if primary.customer_name.is_empty() {
            format!("Pelanggan {}", sia)
        } else {
            primary.customer_name.clone()
        };

        customers.push(PalembangCustomerData {
            sia_number: sia.clone(),
            full_name,
            address,
            lat: parsed_cust.as_ref().map(|c| c.lat),
            lng: parsed_cust.as_ref().map(|c| c.lng),
            cluster_code,
            splitter_code: assigned_splitter_code.clone(),
            port_number: if assigned_splitter_code.is_some() {
                primary.port
            } else {
                None
            },
            current_attenuation: primary.redaman,
            status: if assigned_splitter_code.is_some() {
                "ACTIVE".to_string()
            } else {
                "PENDING_INSTALL".to_string()
            },
            gpon_node: if primary.gpon_node.is_empty() {
                None
            } else {
                Some(primary.gpon_node.clone())
            },
            olt_slot: primary
                .olt_slot
                .as_ref()
                .filter(|s| !s.is_empty())
                .cloned(),
            ont_sn: primary.ont_sn.as_ref().filter(|s| !s.is_empty()).cloned(),
            notes: if notes_parts.is_empty() {
                None
            } else {
                Some(notes_parts.join("; "))
            },
        });
    }

    let raw_rows_without_odp = rows
        .iter()
        .filter(|r| {
            r.odp_lat.is_none()
                && r.raw_odp_coord
                    .as_deref()
                    .is_none_or(|s| s.trim().is_empty())
        })
        .count() as u32;

    let summary = PalembangTopologySummary {
        total_rows: rows.len() as u32,
        unique_sias: customers.len() as u32,
        unique_splitters: splitters.len() as u32,
        clusters: clusters.len() as u32,
        rows_without_odp: raw_rows_without_odp,
        duplicate_sias_merged: duplicate_sias_merged_count,
        comma_coordinates_normalized: comma_coords_count,
        outliers_detected: outliers.len() as u32,
    };

    PalembangTopology {
        clusters,
        splitters,
        customers,
        summary,
        anomalies: PalembangTopologyAnomalies {
            duplicate_sias,
            outliers,
            coordinate_fixes,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn empty_row(row_number: u32, sia: &str) -> RawDatekRow {
        RawDatekRow {
            row_number: Some(row_number),
            sia: sia.to_string(),
            customer_name: format!("Customer {}", sia),
            raw_customer_coord: None,
            customer_lat: None,
            customer_lng: None,
            odp_name: None,
            raw_odp_coord: None,
            odp_lat: None,
            odp_lng: None,
            port: None,
            gpon_node: "PLBHRAGA01".to_string(),
            ont_sn: None,
            olt_slot: None,
            redaman: None,
            catatan: None,
        }
    }

    #[test]
    fn haversine_distance_matches_known_palembang_coords() {
        let same = calculate_haversine_distance(-2.974656, 104.756455, -2.974656, 104.756455);
        assert!(same.abs() < 1e-6);

        let d = calculate_haversine_distance(-2.974656, 104.756455, -2.976546, 104.751214);
        assert!((d - 619.0).abs() < 5.0, "got distance {}", d);
    }

    #[test]
    fn has_comma_decimal_parity_with_js_lookbehind() {
        assert!(!has_comma_decimal_str("-2.9833,104.7644"));
        assert!(!has_comma_decimal_str("-2.9833, 104.7644"));
        assert!(has_comma_decimal_str("-2,9833, 104,7644"));
        assert!(has_comma_decimal_str("-2,98424 104,75121"));
        assert!(has_comma_decimal_str("0,5, 104.5"));
        assert!(!has_comma_decimal_str(""));
    }

    #[test]
    fn parse_coordinate_pair_validates_geofence_and_commas() {
        let p = parse_coordinate_pair_str(Some("-2,974656, 104,756455")).unwrap();
        assert!((p.lat - -2.974656).abs() < 1e-6);
        assert!((p.lng - 104.756455).abs() < 1e-6);
        assert!(!p.is_outlier);

        let outlier = parse_coordinate_pair_str(Some("-6.9175, 107.6191")).unwrap();
        assert!(outlier.is_outlier);

        assert!(parse_coordinate_pair_str(Some("-")).is_none());
        assert!(parse_coordinate_pair_str(Some("null")).is_none());
        assert!(parse_coordinate_pair_str(Some("95.0, 104.7")).is_none());
    }

    #[test]
    fn clean_odp_name_handles_p1_and_utf8_truncation() {
        let (name, notes) = clean_odp_name(Some("Jl. Merdeka No.1 P1=SIA123 P2=SIA456"));
        assert_eq!(name.as_deref(), Some("Jl. Merdeka No.1"));
        assert_eq!(notes.as_deref(), Some("P1=SIA123 P2=SIA456"));

        let long = "é".repeat(125);
        let (trunc, full_notes) = clean_odp_name(Some(&long));
        assert_eq!(trunc.as_ref().unwrap().chars().count(), 120);
        assert_eq!(full_notes.as_deref(), Some(long.as_str()));
    }

    #[test]
    fn build_topology_deterministic_odp_naming_and_sia_dedup() {
        let mut r1 = empty_row(2, "SIA-001");
        r1.customer_name = "Budi Lengkap".to_string();
        r1.raw_odp_coord = Some("-2.98000, 104.74000".to_string());
        r1.odp_name = Some("ODP Selatan".to_string());
        r1.ont_sn = Some("ZTEG1234".to_string());
        r1.olt_slot = Some("1/2/3".to_string());
        r1.redaman = Some(-19.5);
        r1.port = Some(3);
        r1.gpon_node = "PLBBSGGA01".to_string();
        r1.catatan = Some("Primary note".to_string());

        let mut r2 = empty_row(3, "SIA-001");
        r2.customer_name = "Budi Alt".to_string();
        r2.raw_odp_coord = Some("-2.95000, 104.75000".to_string());
        r2.odp_name = Some("ODP Utara".to_string());
        r2.gpon_node = "PLBTKEGR01".to_string();

        let mut r3 = empty_row(4, "SIA-002");
        r3.raw_customer_coord = Some("-6.9175, 107.6191".to_string()); // Bandung outlier
        r3.raw_odp_coord = Some("-2,98000, 104,74000".to_string()); // same ODP coord with comma decimal
        r3.gpon_node = "PLBHRAGA01".to_string();

        let topo = build_palembang_topology(vec![r1, r2, r3]);

        // -2.98000 < -2.95000, so ODP Selatan is ODP-PLB-001 and ODP Utara is ODP-PLB-002
        assert_eq!(topo.splitters.len(), 2);
        assert_eq!(topo.splitters[0].splitter_code, "ODP-PLB-001");
        // Tie between PLBBSGGA01 (1) and PLBHRAGA01 (1) -> PLBHRAGA01 wins by CLUSTER_PRIORITY
        assert_eq!(topo.splitters[0].cluster_code, "PLBHRAGA01");
        assert_eq!(topo.splitters[1].splitter_code, "ODP-PLB-002");

        // SIA-001 merged keeping row 2 (score 40 vs 5)
        assert_eq!(topo.customers.len(), 2);
        assert_eq!(topo.customers[0].sia_number, "SIA-001");
        assert_eq!(topo.customers[0].full_name, "Budi Lengkap");
        assert_eq!(topo.customers[0].splitter_code.as_deref(), Some("ODP-PLB-001"));
        assert_eq!(topo.customers[0].port_number, Some(3));
        let notes = topo.customers[0].notes.as_deref().unwrap();
        assert!(notes.contains("Primary note"));
        assert!(notes.contains("Alias: Budi Alt"));
        assert!(notes.contains("Ref ODP: ODP Utara"));
        assert!(notes.contains("Alt GPON: PLBTKEGR01"));

        assert_eq!(topo.anomalies.duplicate_sias.len(), 1);
        assert_eq!(topo.anomalies.duplicate_sias[0].kept_row, 2);
        assert_eq!(topo.anomalies.duplicate_sias[0].dropped_row, 3);

        assert_eq!(topo.anomalies.outliers.len(), 1);
        assert_eq!(topo.anomalies.outliers[0].location_note, "Jawa Barat (Bandung)");
        assert_eq!(topo.summary.comma_coordinates_normalized, 1);
    }
}
