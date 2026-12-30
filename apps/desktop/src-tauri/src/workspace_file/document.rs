//! Workspace document contracts shared by local storage, import and recovery.
//! Only validated, migrated storage envelopes cross back to file operations.

use std::{collections::HashSet, io};

pub(super) const WORKSPACE_EXPORT_FORMAT: &str = "linked-info-workspace";
pub(super) const CURRENT_WORKSPACE_STORAGE_VERSION: u64 = 6;
const MINIMUM_MANUAL_NODE_WIDTH: f64 = 220.0;
const MINIMUM_MANUAL_NODE_HEIGHT: f64 = 92.0;
const MAXIMUM_MANUAL_NODE_DIMENSION: f64 = 5_000.0;
const MAXIMUM_EXTENSION_COUNT: usize = 256;
const MAXIMUM_EXTENSION_METADATA_DEPTH: usize = 16;
const MAXIMUM_EXTENSION_METADATA_OBJECT_PROPERTIES: usize = 128;
const MAXIMUM_EXTENSION_METADATA_ARRAY_ITEMS: usize = 1_024;
const MAXIMUM_EXTENSION_METADATA_STRING_CHARACTERS: usize = 4_096;
const MAXIMUM_NODE_EXTENSION_METADATA_BYTES: usize = 16 * 1024;
const MAXIMUM_WORKSPACE_EXTENSION_METADATA_BYTES: usize = 64 * 1024;
const MAXIMUM_SINGLE_EXTENSION_METADATA_BYTES: usize = 4 * 1024 * 1024;
const MAXIMUM_TOTAL_EXTENSION_METADATA_BYTES: usize = 16 * 1024 * 1024;
const MAXIMUM_CANVAS_COUNT: usize = 256;
const MAXIMUM_CANVAS_NAME_CHARACTERS: usize = 128;
const MAXIMUM_CANVAS_BOOKMARK_COUNT: usize = 4_096;
const MAXIMUM_CANVAS_BOOKMARK_NAME_CHARACTERS: usize = 128;
const MAXIMUM_TOTAL_CANVAS_PLACEMENTS: usize = 1_000_000;
const MAXIMUM_TIMELINE_CAPTURE_MILLISECONDS: i64 = 253_402_300_799_999;
const MAXIMUM_TIMELINE_UTC_OFFSET_MINUTES: i64 = 840;
const DEFAULT_CANVAS_ID: &str = "00000000-0000-4000-8000-000000000001";
const DEFAULT_CANVAS_NAME: &str = "Main";
const MAXIMUM_EXACT_JSON_INTEGER: u64 = 9_007_199_254_740_991;

fn invalid_workspace_data(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

pub(super) fn canonical_workspace_node_id(value: &serde_json::Value) -> Option<String> {
    let value = value.as_str()?;
    let bytes = value.as_bytes();
    if bytes.len() != 36
        || bytes[8] != b'-'
        || bytes[13] != b'-'
        || bytes[18] != b'-'
        || bytes[23] != b'-'
        || !(b'1'..=b'8').contains(&bytes[14])
        || !matches!(bytes[19], b'8' | b'9' | b'a' | b'b' | b'A' | b'B')
        || bytes
            .iter()
            .enumerate()
            .any(|(index, byte)| !matches!(index, 8 | 13 | 18 | 23) && !byte.is_ascii_hexdigit())
    {
        return None;
    }
    uuid::Uuid::parse_str(value)
        .ok()
        .map(|id| id.hyphenated().to_string())
}

fn finite_json_number(value: Option<&serde_json::Value>) -> Option<f64> {
    value
        .and_then(serde_json::Value::as_f64)
        .filter(|value| value.is_finite())
}

fn valid_extension_identifier_segment(segment: &str) -> bool {
    let bytes = segment.as_bytes();
    bytes.first().is_some_and(u8::is_ascii_lowercase)
        && bytes.last().is_some_and(u8::is_ascii_alphanumeric)
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-')
}

fn valid_workspace_extension_id(extension_id: &str) -> bool {
    if extension_id.is_empty() || extension_id.len() > 128 || !extension_id.is_ascii() {
        return false;
    }
    let segments = extension_id.split('.').collect::<Vec<_>>();
    segments.len() >= 3 && segments.into_iter().all(valid_extension_identifier_segment)
}

fn valid_extension_metadata_property_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name.is_ascii()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn exact_extension_metadata_number(value: &serde_json::Value) -> Option<f64> {
    if let Some(number) = value.as_i64() {
        return (number.unsigned_abs() <= MAXIMUM_EXACT_JSON_INTEGER).then_some(number as f64);
    }
    if let Some(number) = value.as_u64() {
        return (number <= MAXIMUM_EXACT_JSON_INTEGER).then_some(number as f64);
    }
    let number = value.as_f64()?;
    (number.is_finite() && number.abs() <= MAXIMUM_EXACT_JSON_INTEGER as f64).then_some(number)
}

fn validate_extension_metadata_value(value: &serde_json::Value, depth: usize) -> io::Result<()> {
    if depth > MAXIMUM_EXTENSION_METADATA_DEPTH {
        return Err(invalid_workspace_data(
            "workspace extension metadata exceeds the depth limit",
        ));
    }
    match value {
        serde_json::Value::Null | serde_json::Value::Bool(_) => Ok(()),
        serde_json::Value::Number(_) => exact_extension_metadata_number(value)
            .map(|_| ())
            .ok_or_else(|| {
                invalid_workspace_data("workspace extension metadata number is invalid")
            }),
        serde_json::Value::String(value) => {
            if value.chars().count() > MAXIMUM_EXTENSION_METADATA_STRING_CHARACTERS {
                Err(invalid_workspace_data(
                    "workspace extension metadata string is too long",
                ))
            } else {
                Ok(())
            }
        }
        serde_json::Value::Array(values) => {
            if values.len() > MAXIMUM_EXTENSION_METADATA_ARRAY_ITEMS {
                return Err(invalid_workspace_data(
                    "workspace extension metadata array is too large",
                ));
            }
            for value in values {
                validate_extension_metadata_value(value, depth + 1)?;
            }
            Ok(())
        }
        serde_json::Value::Object(values) => {
            if values.len() > MAXIMUM_EXTENSION_METADATA_OBJECT_PROPERTIES
                || values
                    .keys()
                    .any(|key| !valid_extension_metadata_property_name(key))
            {
                return Err(invalid_workspace_data(
                    "workspace extension metadata object is invalid",
                ));
            }
            for value in values.values() {
                validate_extension_metadata_value(value, depth + 1)?;
            }
            Ok(())
        }
    }
}

fn validate_extension_metadata_payload(
    value: &serde_json::Value,
    maximum_bytes: usize,
) -> io::Result<()> {
    if !value.is_object() {
        return Err(invalid_workspace_data(
            "workspace extension metadata payload must be an object",
        ));
    }
    validate_extension_metadata_value(value, 1)?;
    let size = serde_json::to_vec(value)
        .map_err(|_| invalid_workspace_data("workspace extension metadata is not serializable"))?
        .len();
    if size > maximum_bytes {
        return Err(invalid_workspace_data(
            "workspace extension metadata payload is too large",
        ));
    }
    Ok(())
}

fn validate_workspace_extension_metadata(
    value: &serde_json::Value,
    node_ids: &HashSet<String>,
) -> io::Result<()> {
    let extensions = value
        .as_object()
        .ok_or_else(|| invalid_workspace_data("workspace extension metadata must be an object"))?;
    if extensions.len() > MAXIMUM_EXTENSION_COUNT {
        return Err(invalid_workspace_data(
            "workspace contains too many extension metadata namespaces",
        ));
    }
    for (extension_id, value) in extensions {
        if !valid_workspace_extension_id(extension_id) {
            return Err(invalid_workspace_data(
                "workspace extension metadata id is invalid",
            ));
        }
        let metadata = value.as_object().ok_or_else(|| {
            invalid_workspace_data("workspace extension metadata entry must be an object")
        })?;
        if metadata.len() != 3
            || !metadata.contains_key("schemaVersion")
            || !metadata.contains_key("workspace")
            || !metadata.contains_key("byNodeId")
        {
            return Err(invalid_workspace_data(
                "workspace extension metadata entry is invalid",
            ));
        }
        metadata
            .get("schemaVersion")
            .and_then(serde_json::Value::as_u64)
            .filter(|version| (1..=u32::MAX as u64).contains(version))
            .ok_or_else(|| {
                invalid_workspace_data("workspace extension metadata schema version is invalid")
            })?;
        validate_extension_metadata_payload(
            metadata
                .get("workspace")
                .expect("validated extension metadata field"),
            MAXIMUM_WORKSPACE_EXTENSION_METADATA_BYTES,
        )?;
        let by_node_id = metadata
            .get("byNodeId")
            .and_then(serde_json::Value::as_object)
            .ok_or_else(|| {
                invalid_workspace_data("workspace extension node metadata must be an object")
            })?;
        let mut metadata_node_ids = HashSet::with_capacity(by_node_id.len());
        for (node_id, payload) in by_node_id {
            let canonical_node_id =
                canonical_workspace_node_id(&serde_json::Value::String(node_id.to_owned()))
                    .ok_or_else(|| {
                        invalid_workspace_data("workspace extension metadata node id is invalid")
                    })?;
            if !node_ids.contains(&canonical_node_id)
                || !metadata_node_ids.insert(canonical_node_id)
            {
                return Err(invalid_workspace_data(
                    "workspace extension metadata node id is invalid",
                ));
            }
            validate_extension_metadata_payload(payload, MAXIMUM_NODE_EXTENSION_METADATA_BYTES)?;
        }
        let extension_size = serde_json::to_vec(value)
            .map_err(|_| {
                invalid_workspace_data("workspace extension metadata is not serializable")
            })?
            .len();
        if extension_size > MAXIMUM_SINGLE_EXTENSION_METADATA_BYTES {
            return Err(invalid_workspace_data(
                "workspace extension metadata namespace is too large",
            ));
        }
    }
    let total_size = serde_json::to_vec(value)
        .map_err(|_| invalid_workspace_data("workspace extension metadata is not serializable"))?
        .len();
    if total_size > MAXIMUM_TOTAL_EXTENSION_METADATA_BYTES {
        return Err(invalid_workspace_data(
            "workspace extension metadata is too large",
        ));
    }
    Ok(())
}

fn validate_workspace_viewport(value: Option<&serde_json::Value>) -> io::Result<()> {
    let Some(value) = value.filter(|value| !value.is_null()) else {
        return Ok(());
    };
    let viewport = value
        .as_object()
        .ok_or_else(|| invalid_workspace_data("workspace viewport must be an object"))?;
    finite_json_number(viewport.get("x"))
        .ok_or_else(|| invalid_workspace_data("workspace viewport x must be finite"))?;
    finite_json_number(viewport.get("y"))
        .ok_or_else(|| invalid_workspace_data("workspace viewport y must be finite"))?;
    let zoom = finite_json_number(viewport.get("zoom"))
        .ok_or_else(|| invalid_workspace_data("workspace viewport zoom must be finite"))?;
    if zoom <= 0.0 {
        return Err(invalid_workspace_data(
            "workspace viewport zoom must be positive",
        ));
    }
    Ok(())
}

fn validate_workspace_layout(
    value: Option<&serde_json::Value>,
    node_ids: &HashSet<String>,
    require_every_node: bool,
) -> io::Result<usize> {
    let layout = value
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| invalid_workspace_data("workspace layout must be an array"))?;
    if require_every_node && layout.len() != node_ids.len() {
        return Err(invalid_workspace_data(
            "workspace layout must contain every node exactly once",
        ));
    }
    let mut layout_node_ids = HashSet::with_capacity(layout.len());
    for item in layout {
        let item = item
            .as_object()
            .ok_or_else(|| invalid_workspace_data("workspace layout item must be an object"))?;
        let node_id = canonical_workspace_node_id(
            item.get("nodeId")
                .ok_or_else(|| invalid_workspace_data("workspace layout node id is missing"))?,
        )
        .ok_or_else(|| invalid_workspace_data("workspace layout node id is invalid"))?;
        if !node_ids.contains(&node_id) || !layout_node_ids.insert(node_id) {
            return Err(invalid_workspace_data(
                "workspace layout node id is invalid",
            ));
        }
        finite_json_number(item.get("x"))
            .ok_or_else(|| invalid_workspace_data("workspace layout x must be finite"))?;
        finite_json_number(item.get("y"))
            .ok_or_else(|| invalid_workspace_data("workspace layout y must be finite"))?;
        if let Some(width) = item.get("width") {
            let width = finite_json_number(Some(width))
                .ok_or_else(|| invalid_workspace_data("workspace layout width must be finite"))?;
            if !(MINIMUM_MANUAL_NODE_WIDTH..=MAXIMUM_MANUAL_NODE_DIMENSION).contains(&width) {
                return Err(invalid_workspace_data(
                    "workspace layout width is out of range",
                ));
            }
        }
        if let Some(height) = item.get("height") {
            let height = finite_json_number(Some(height))
                .ok_or_else(|| invalid_workspace_data("workspace layout height must be finite"))?;
            if !(MINIMUM_MANUAL_NODE_HEIGHT..=MAXIMUM_MANUAL_NODE_DIMENSION).contains(&height) {
                return Err(invalid_workspace_data(
                    "workspace layout height is out of range",
                ));
            }
        }
    }
    Ok(layout.len())
}

fn workspace_timeline_day_number(value: &str) -> Option<i64> {
    let bytes = value.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes
            .iter()
            .enumerate()
            .any(|(index, byte)| !matches!(index, 4 | 7) && !byte.is_ascii_digit())
    {
        return None;
    }
    let year = value[..4].parse::<i64>().ok()?;
    let month = value[5..7].parse::<usize>().ok()?;
    let day = value[8..].parse::<i64>().ok()?;
    if !(1..=9_999).contains(&year) || !(1..=12).contains(&month) {
        return None;
    }
    let leap_year = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let month_lengths = [
        31,
        if leap_year { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if !(1..=month_lengths[month - 1]).contains(&day) {
        return None;
    }
    let previous_year = year - 1;
    let days_before_year =
        previous_year * 365 + previous_year / 4 - previous_year / 100 + previous_year / 400;
    let days_before_month: i64 = month_lengths[..month - 1].iter().sum();
    Some(days_before_year + days_before_month + day - 1 - 719_162)
}

fn bounded_workspace_integer(
    value: Option<&serde_json::Value>,
    minimum: i64,
    maximum: i64,
) -> Option<i64> {
    // JSON 1.0 与 1 在 TypeScript 边界都是整数，不能只依赖 serde 的整数表示。
    finite_json_number(value)
        .filter(|value| {
            value.fract() == 0.0 && *value >= minimum as f64 && *value <= maximum as f64
        })
        .map(|value| value as i64)
}

fn validate_workspace_timeline(
    value: &serde_json::Value,
    node_ids: &HashSet<String>,
    canvas_ids: &HashSet<String>,
) -> io::Result<()> {
    if value.is_null() {
        return Ok(());
    }
    let timeline = value
        .as_object()
        .ok_or_else(|| invalid_workspace_data("workspace timeline must be an object or null"))?;
    if timeline.len() != 3
        || !timeline.contains_key("canvasId")
        || !timeline.contains_key("days")
        || !timeline.contains_key("captures")
    {
        return Err(invalid_workspace_data("workspace timeline is invalid"));
    }
    let canvas_id = canonical_workspace_node_id(
        timeline
            .get("canvasId")
            .expect("validated timeline canvas id field"),
    )
    .ok_or_else(|| invalid_workspace_data("workspace timeline canvas id is invalid"))?;
    if !canvas_ids.contains(&canvas_id) {
        return Err(invalid_workspace_data(
            "workspace timeline canvas does not exist",
        ));
    }
    let days = timeline
        .get("days")
        .and_then(serde_json::Value::as_array)
        .filter(|days| days.len() <= node_ids.len())
        .ok_or_else(|| invalid_workspace_data("workspace timeline days are invalid"))?;
    let captures = timeline
        .get("captures")
        .and_then(serde_json::Value::as_array)
        .filter(|captures| captures.len() <= node_ids.len())
        .ok_or_else(|| invalid_workspace_data("workspace timeline captures are invalid"))?;
    if days.len() > node_ids.len() - captures.len() {
        return Err(invalid_workspace_data(
            "workspace contains too many timeline entries",
        ));
    }
    let mut dates = HashSet::with_capacity(days.len());
    let mut day_node_ids = HashSet::with_capacity(days.len());
    for day in days {
        let day = day
            .as_object()
            .ok_or_else(|| invalid_workspace_data("workspace timeline day must be an object"))?;
        if day.len() != 2 || !day.contains_key("date") || !day.contains_key("nodeId") {
            return Err(invalid_workspace_data("workspace timeline day is invalid"));
        }
        let date = day
            .get("date")
            .and_then(serde_json::Value::as_str)
            .filter(|date| workspace_timeline_day_number(date).is_some())
            .ok_or_else(|| invalid_workspace_data("workspace timeline date is invalid"))?;
        let node_id = canonical_workspace_node_id(
            day.get("nodeId")
                .expect("validated timeline day node id field"),
        )
        .ok_or_else(|| invalid_workspace_data("workspace timeline day node id is invalid"))?;
        if !node_ids.contains(&node_id) || !dates.insert(date) || !day_node_ids.insert(node_id) {
            return Err(invalid_workspace_data(
                "workspace timeline day identity is invalid",
            ));
        }
    }
    let mut capture_node_ids = HashSet::with_capacity(captures.len());
    for capture in captures {
        let capture = capture.as_object().ok_or_else(|| {
            invalid_workspace_data("workspace timeline capture must be an object")
        })?;
        if capture.len() != 4
            || !capture.contains_key("nodeId")
            || !capture.contains_key("capturedAtMs")
            || !capture.contains_key("utcOffsetMinutes")
            || !capture.contains_key("day")
        {
            return Err(invalid_workspace_data(
                "workspace timeline capture is invalid",
            ));
        }
        let node_id = canonical_workspace_node_id(
            capture
                .get("nodeId")
                .expect("validated timeline capture node id field"),
        )
        .ok_or_else(|| invalid_workspace_data("workspace timeline capture node id is invalid"))?;
        if !node_ids.contains(&node_id)
            || day_node_ids.contains(&node_id)
            || !capture_node_ids.insert(node_id)
        {
            return Err(invalid_workspace_data(
                "workspace timeline capture identity is invalid",
            ));
        }
        let captured_at_ms = bounded_workspace_integer(
            capture.get("capturedAtMs"),
            0,
            MAXIMUM_TIMELINE_CAPTURE_MILLISECONDS,
        )
        .ok_or_else(|| invalid_workspace_data("workspace timeline capture timestamp is invalid"))?;
        let utc_offset_minutes = bounded_workspace_integer(
            capture.get("utcOffsetMinutes"),
            -MAXIMUM_TIMELINE_UTC_OFFSET_MINUTES,
            MAXIMUM_TIMELINE_UTC_OFFSET_MINUTES,
        )
        .ok_or_else(|| {
            invalid_workspace_data("workspace timeline capture UTC offset is invalid")
        })?;
        let day = capture
            .get("day")
            .and_then(serde_json::Value::as_str)
            .filter(|day| dates.contains(day))
            .ok_or_else(|| {
                invalid_workspace_data("workspace timeline capture day does not exist")
            })?;
        let local_day = (captured_at_ms + utc_offset_minutes * 60_000).div_euclid(86_400_000);
        if workspace_timeline_day_number(day) != Some(local_day) {
            return Err(invalid_workspace_data(
                "workspace timeline capture day does not match timestamp",
            ));
        }
    }
    Ok(())
}

fn validate_workspace_snapshot(value: &serde_json::Value, version: u64) -> io::Result<()> {
    let workspace = value
        .as_object()
        .ok_or_else(|| invalid_workspace_data("workspace snapshot must be an object"))?;
    if workspace
        .get("version")
        .is_some_and(|value| finite_json_number(Some(value)) != Some(version as f64))
    {
        return Err(invalid_workspace_data(
            "workspace snapshot version does not match envelope version",
        ));
    }
    let allowed_fields: &[&str] = match version {
        1 => &["version", "nodes", "layout", "references", "viewport"],
        2 | 3 => &[
            "version",
            "nodes",
            "layout",
            "references",
            "viewport",
            "view",
        ],
        4 | 5 | CURRENT_WORKSPACE_STORAGE_VERSION => &["version", "nodes", "references", "view"],
        _ => return Err(invalid_workspace_data("workspace version is unsupported")),
    };
    if workspace
        .keys()
        .any(|field| !allowed_fields.contains(&field.as_str()))
    {
        return Err(invalid_workspace_data("workspace contains unknown fields"));
    }
    let nodes = workspace
        .get("nodes")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| invalid_workspace_data("workspace nodes must be an array"))?;
    let references = workspace
        .get("references")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| invalid_workspace_data("workspace references must be an array"))?;

    let mut node_ids = HashSet::with_capacity(nodes.len());
    let mut normalized_names = HashSet::new();
    for node in nodes {
        let node = node
            .as_object()
            .ok_or_else(|| invalid_workspace_data("workspace node must be an object"))?;
        let id = canonical_workspace_node_id(
            node.get("id")
                .ok_or_else(|| invalid_workspace_data("workspace node id is missing"))?,
        )
        .ok_or_else(|| invalid_workspace_data("workspace node id is invalid"))?;
        if !node_ids.insert(id) {
            return Err(invalid_workspace_data("workspace node ids must be unique"));
        }

        match node.get("name") {
            Some(value) if value.is_null() => {}
            Some(value) if value.is_string() => {
                let name = value.as_str().unwrap_or_default().trim();
                let normalized = name.to_lowercase();
                if normalized.is_empty() || !normalized_names.insert(normalized) {
                    return Err(invalid_workspace_data(
                        "workspace non-empty node names must be unique",
                    ));
                }
            }
            _ => return Err(invalid_workspace_data("workspace node name is invalid")),
        }
        if !matches!(node.get("content"), Some(value) if value.is_null() || value.is_string()) {
            return Err(invalid_workspace_data("workspace node content is invalid"));
        }
    }

    if version < 4 {
        validate_workspace_layout(workspace.get("layout"), &node_ids, true)?;
        validate_workspace_viewport(workspace.get("viewport"))?;
    }

    let mut reference_keys = HashSet::with_capacity(references.len());
    for reference in references {
        let reference = reference
            .as_object()
            .ok_or_else(|| invalid_workspace_data("workspace reference must be an object"))?;
        let source =
            canonical_workspace_node_id(reference.get("sourceNodeId").ok_or_else(|| {
                invalid_workspace_data("workspace reference source node id is missing")
            })?)
            .ok_or_else(|| {
                invalid_workspace_data("workspace reference source node id is invalid")
            })?;
        let target =
            canonical_workspace_node_id(reference.get("targetNodeId").ok_or_else(|| {
                invalid_workspace_data("workspace reference target node id is missing")
            })?)
            .ok_or_else(|| {
                invalid_workspace_data("workspace reference target node id is invalid")
            })?;
        if !node_ids.contains(&source)
            || !node_ids.contains(&target)
            || !reference_keys.insert((source, target))
        {
            return Err(invalid_workspace_data("workspace reference is invalid"));
        }
    }

    match workspace.get("view").filter(|_| version != 1) {
        Some(view) => {
            let view = view
                .as_object()
                .ok_or_else(|| invalid_workspace_data("workspace view metadata is invalid"))?;
            let expected_fields = match version {
                2 => 1,
                3 => 2,
                4 => 4,
                5 => 5,
                CURRENT_WORKSPACE_STORAGE_VERSION => 6,
                _ => 0,
            };
            if view.len() != expected_fields
                || (version == 2 && view.contains_key("extensionMetadata"))
            {
                return Err(invalid_workspace_data("workspace view metadata is invalid"));
            }
            if version >= 4 {
                let canvases = view
                    .get("canvases")
                    .and_then(serde_json::Value::as_array)
                    .filter(|canvases| {
                        !canvases.is_empty() && canvases.len() <= MAXIMUM_CANVAS_COUNT
                    })
                    .ok_or_else(|| invalid_workspace_data("workspace canvases are invalid"))?;
                let mut canvas_ids = HashSet::with_capacity(canvases.len());
                let mut normalized_canvas_names = HashSet::with_capacity(canvases.len());
                let mut total_placements = 0_usize;
                for canvas in canvases {
                    let canvas = canvas.as_object().ok_or_else(|| {
                        invalid_workspace_data("workspace canvas must be an object")
                    })?;
                    if canvas.len() != 4
                        || !canvas.contains_key("id")
                        || !canvas.contains_key("name")
                        || !canvas.contains_key("layout")
                        || !canvas.contains_key("viewport")
                    {
                        return Err(invalid_workspace_data("workspace canvas is invalid"));
                    }
                    let canvas_id = canonical_workspace_node_id(
                        canvas
                            .get("id")
                            .expect("validated workspace canvas id field"),
                    )
                    .ok_or_else(|| invalid_workspace_data("workspace canvas id is invalid"))?;
                    if !canvas_ids.insert(canvas_id) {
                        return Err(invalid_workspace_data(
                            "workspace canvas ids must be unique",
                        ));
                    }
                    let name = canvas
                        .get("name")
                        .and_then(serde_json::Value::as_str)
                        .map(str::trim)
                        .filter(|name| {
                            !name.is_empty()
                                && name.chars().count() <= MAXIMUM_CANVAS_NAME_CHARACTERS
                        })
                        .ok_or_else(|| {
                            invalid_workspace_data("workspace canvas name is invalid")
                        })?;
                    if !normalized_canvas_names.insert(name.to_lowercase()) {
                        return Err(invalid_workspace_data(
                            "workspace canvas names must be unique",
                        ));
                    }
                    let placements =
                        validate_workspace_layout(canvas.get("layout"), &node_ids, false)?;
                    total_placements = total_placements
                        .checked_add(placements)
                        .filter(|total| *total <= MAXIMUM_TOTAL_CANVAS_PLACEMENTS)
                        .ok_or_else(|| {
                            invalid_workspace_data("workspace contains too many canvas placements")
                        })?;
                    validate_workspace_viewport(canvas.get("viewport"))?;
                }
                let active_canvas_id =
                    canonical_workspace_node_id(view.get("activeCanvasId").ok_or_else(|| {
                        invalid_workspace_data("workspace active canvas id is missing")
                    })?)
                    .ok_or_else(|| {
                        invalid_workspace_data("workspace active canvas id is invalid")
                    })?;
                if !canvas_ids.contains(&active_canvas_id) {
                    return Err(invalid_workspace_data(
                        "workspace active canvas does not exist",
                    ));
                }
                if version >= 5 {
                    let bookmarks = view
                        .get("bookmarks")
                        .and_then(serde_json::Value::as_array)
                        .filter(|bookmarks| bookmarks.len() <= MAXIMUM_CANVAS_BOOKMARK_COUNT)
                        .ok_or_else(|| {
                            invalid_workspace_data("workspace canvas bookmarks are invalid")
                        })?;
                    let mut bookmark_ids = HashSet::with_capacity(bookmarks.len());
                    let mut bookmark_names = HashSet::with_capacity(bookmarks.len());
                    for bookmark in bookmarks {
                        let bookmark = bookmark.as_object().ok_or_else(|| {
                            invalid_workspace_data("workspace canvas bookmark must be an object")
                        })?;
                        if bookmark.len() != 6
                            || !bookmark.contains_key("id")
                            || !bookmark.contains_key("name")
                            || !bookmark.contains_key("canvasId")
                            || !bookmark.contains_key("x")
                            || !bookmark.contains_key("y")
                            || !bookmark.contains_key("zoom")
                        {
                            return Err(invalid_workspace_data(
                                "workspace canvas bookmark is invalid",
                            ));
                        }
                        let id = canonical_workspace_node_id(
                            bookmark.get("id").expect("validated bookmark id field"),
                        )
                        .ok_or_else(|| {
                            invalid_workspace_data("workspace canvas bookmark id is invalid")
                        })?;
                        let canvas_id = canonical_workspace_node_id(
                            bookmark
                                .get("canvasId")
                                .expect("validated bookmark canvas id field"),
                        )
                        .ok_or_else(|| {
                            invalid_workspace_data("workspace canvas bookmark canvas id is invalid")
                        })?;
                        let name = bookmark
                            .get("name")
                            .and_then(serde_json::Value::as_str)
                            .map(str::trim)
                            .filter(|name| {
                                !name.is_empty()
                                    && name.chars().count()
                                        <= MAXIMUM_CANVAS_BOOKMARK_NAME_CHARACTERS
                            })
                            .ok_or_else(|| {
                                invalid_workspace_data("workspace canvas bookmark name is invalid")
                            })?;
                        if !canvas_ids.contains(&canvas_id)
                            || !bookmark_ids.insert(id)
                            || !bookmark_names.insert(name.to_lowercase())
                        {
                            return Err(invalid_workspace_data(
                                "workspace canvas bookmark identity is invalid",
                            ));
                        }
                        finite_json_number(bookmark.get("x")).ok_or_else(|| {
                            invalid_workspace_data("workspace canvas bookmark x must be finite")
                        })?;
                        finite_json_number(bookmark.get("y")).ok_or_else(|| {
                            invalid_workspace_data("workspace canvas bookmark y must be finite")
                        })?;
                        let zoom = finite_json_number(bookmark.get("zoom")).ok_or_else(|| {
                            invalid_workspace_data("workspace canvas bookmark zoom must be finite")
                        })?;
                        if zoom <= 0.0 {
                            return Err(invalid_workspace_data(
                                "workspace canvas bookmark zoom must be positive",
                            ));
                        }
                    }
                }
                if version == CURRENT_WORKSPACE_STORAGE_VERSION {
                    validate_workspace_timeline(
                        view.get("timeline").ok_or_else(|| {
                            invalid_workspace_data("workspace timeline metadata is missing")
                        })?,
                        &node_ids,
                        &canvas_ids,
                    )?;
                }
            }
            let processors = view
                .get("contentProcessorByNodeId")
                .and_then(serde_json::Value::as_object)
                .ok_or_else(|| invalid_workspace_data("workspace view metadata is invalid"))?;
            let mut processor_node_ids = HashSet::with_capacity(processors.len());
            for (node_id, processor_id) in processors {
                let canonical_node_id =
                    canonical_workspace_node_id(&serde_json::Value::String(node_id.to_owned()))
                        .ok_or_else(|| {
                            invalid_workspace_data("workspace processor node id is invalid")
                        })?;
                let processor_id = processor_id.as_str().ok_or_else(|| {
                    invalid_workspace_data("workspace content processor id is invalid")
                })?;
                if !node_ids.contains(&canonical_node_id)
                    || !processor_node_ids.insert(canonical_node_id)
                    || processor_id == "text"
                    || processor_id.is_empty()
                    || processor_id.len() > 128
                    || !processor_id.bytes().enumerate().all(|(index, byte)| {
                        byte.is_ascii_lowercase()
                            || byte.is_ascii_digit()
                            || (index > 0 && matches!(byte, b'.' | b'_' | b'-'))
                    })
                {
                    return Err(invalid_workspace_data(
                        "workspace content processor selection is invalid",
                    ));
                }
            }
            if version >= 3 {
                validate_workspace_extension_metadata(
                    view.get("extensionMetadata").ok_or_else(|| {
                        invalid_workspace_data("workspace extension metadata is missing")
                    })?,
                    &node_ids,
                )?;
            }
        }
        None if version == 1 => {}
        None => return Err(invalid_workspace_data("workspace view metadata is missing")),
    }
    Ok(())
}

pub(super) fn validate_storage_envelope(contents: &str) -> io::Result<()> {
    normalize_storage_envelope(contents).map(|_| ())
}

fn migrate_workspace_object_to_v6(
    workspace: &mut serde_json::Map<String, serde_json::Value>,
    version: u64,
) -> io::Result<()> {
    if version == CURRENT_WORKSPACE_STORAGE_VERSION {
        let timeline = workspace
            .get_mut("view")
            .and_then(|view| view.get_mut("timeline"))
            .expect("validated timeline metadata field");
        if let Some(timeline) = timeline.as_object_mut() {
            let canvas_id = canonical_workspace_node_id(
                timeline
                    .get("canvasId")
                    .expect("validated timeline canvas id field"),
            )
            .expect("validated timeline canvas id");
            timeline.insert("canvasId".to_owned(), serde_json::Value::String(canvas_id));
            for field in ["days", "captures"] {
                for entry in timeline
                    .get_mut(field)
                    .and_then(serde_json::Value::as_array_mut)
                    .expect("validated timeline entries")
                {
                    entry["nodeId"] = serde_json::Value::String(
                        canonical_workspace_node_id(&entry["nodeId"])
                            .expect("validated timeline node id"),
                    );
                }
            }
        }
        return Ok(());
    }
    if version >= 4 {
        let view = workspace
            .get_mut("view")
            .and_then(serde_json::Value::as_object_mut)
            .ok_or_else(|| invalid_workspace_data("workspace view metadata is invalid"))?;
        if version == 4 {
            view.insert("bookmarks".to_owned(), serde_json::json!([]));
        }
        view.insert("timeline".to_owned(), serde_json::Value::Null);
        return Ok(());
    }
    if version == 1 {
        workspace.insert(
            "view".to_owned(),
            serde_json::json!({
                "contentProcessorByNodeId": {},
                "extensionMetadata": {}
            }),
        );
    } else if version == 2 {
        workspace
            .get_mut("view")
            .and_then(serde_json::Value::as_object_mut)
            .expect("validated version 2 view metadata")
            .insert("extensionMetadata".to_owned(), serde_json::json!({}));
    }
    let layout = workspace
        .remove("layout")
        .ok_or_else(|| invalid_workspace_data("workspace layout is missing"))?;
    let viewport = workspace
        .remove("viewport")
        .unwrap_or(serde_json::Value::Null);
    let view = workspace
        .get_mut("view")
        .and_then(serde_json::Value::as_object_mut)
        .ok_or_else(|| invalid_workspace_data("workspace view metadata is invalid"))?;
    view.insert(
        "activeCanvasId".to_owned(),
        serde_json::Value::String(DEFAULT_CANVAS_ID.to_owned()),
    );
    view.insert(
        "canvases".to_owned(),
        serde_json::json!([{
            "id": DEFAULT_CANVAS_ID,
            "name": DEFAULT_CANVAS_NAME,
            "layout": layout,
            "viewport": viewport
        }]),
    );
    view.insert("bookmarks".to_owned(), serde_json::json!([]));
    view.insert("timeline".to_owned(), serde_json::Value::Null);
    Ok(())
}

fn supported_version(value: &serde_json::Value) -> Option<u64> {
    value
        .get("version")
        .and_then(serde_json::Value::as_u64)
        .filter(|version| (1..=CURRENT_WORKSPACE_STORAGE_VERSION).contains(version))
}

fn normalize_snapshot(mut value: serde_json::Value, version: u64) -> io::Result<String> {
    validate_workspace_snapshot(&value, version)?;
    migrate_workspace_object_to_v6(
        value
            .as_object_mut()
            .ok_or_else(|| invalid_workspace_data("workspace snapshot must be an object"))?,
        version,
    )?;
    value["version"] = serde_json::Value::from(CURRENT_WORKSPACE_STORAGE_VERSION);
    serde_json::to_string(&value).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

pub(super) fn normalize_storage_envelope(contents: &str) -> io::Result<String> {
    let value: serde_json::Value = serde_json::from_str(contents)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    let version = supported_version(&value).ok_or_else(|| {
        invalid_workspace_data("workspace storage envelope version is unsupported")
    })?;
    normalize_snapshot(value, version)
}

pub(super) fn workspace_storage_from_export(contents: &str) -> io::Result<String> {
    let mut document: serde_json::Value = serde_json::from_str(contents)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    let version = supported_version(&document)
        .ok_or_else(|| invalid_workspace_data("workspace export envelope is invalid"))?;
    if document.get("format").and_then(serde_json::Value::as_str) != Some(WORKSPACE_EXPORT_FORMAT)
        || document
            .get("exportedAt")
            .and_then(serde_json::Value::as_str)
            .is_none_or(str::is_empty)
    {
        return Err(invalid_workspace_data(
            "workspace export envelope is invalid",
        ));
    }
    let workspace = document
        .get_mut("workspace")
        .ok_or_else(|| invalid_workspace_data("workspace export payload is missing"))?
        .take();
    normalize_snapshot(workspace, version)
}

#[cfg(test)]
pub(super) mod fixtures {
    use super::*;

    pub fn workspace(name: &str) -> String {
        serde_json::json!({
            "version": CURRENT_WORKSPACE_STORAGE_VERSION,
            "nodes": [{
                "id": "11111111-1111-4111-8111-111111111111",
                "name": name,
                "content": null
            }],
            "references": [],
            "view": {
                "activeCanvasId": DEFAULT_CANVAS_ID,
                "canvases": [{
                    "id": DEFAULT_CANVAS_ID,
                    "name": DEFAULT_CANVAS_NAME,
                    "layout": [{
                        "nodeId": "11111111-1111-4111-8111-111111111111",
                        "x": 10,
                        "y": 20
                    }],
                    "viewport": null
                }],
                "contentProcessorByNodeId": {},
                "extensionMetadata": {},
                "bookmarks": [],
                "timeline": null
            }
        })
        .to_string()
    }

    pub fn workspace_export(name: &str) -> String {
        let mut workspace: serde_json::Value =
            serde_json::from_str(&workspace(name)).expect("test workspace must be JSON");
        workspace
            .as_object_mut()
            .expect("test workspace must be an object")
            .remove("version");
        serde_json::json!({
            "format": WORKSPACE_EXPORT_FORMAT,
            "version": CURRENT_WORKSPACE_STORAGE_VERSION,
            "exportedAt": "2026-08-13T00:00:00.000Z",
            "workspace": workspace
        })
        .to_string()
    }

    pub fn timeline_workspace() -> serde_json::Value {
        let mut value: serde_json::Value =
            serde_json::from_str(&workspace("timeline day")).unwrap();
        value["nodes"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({
                "id": "22222222-2222-4222-8222-222222222222",
                "name": null,
                "content": "capture"
            }));
        value["view"]["canvases"][0]["layout"] = serde_json::json!([]);
        value["view"]["timeline"] = serde_json::json!({
            "canvasId": DEFAULT_CANVAS_ID,
            "days": [{
                "date": "1970-01-01",
                "nodeId": "11111111-1111-4111-8111-111111111111"
            }],
            "captures": [{
                "nodeId": "22222222-2222-4222-8222-222222222222",
                "capturedAtMs": 0,
                "utcOffsetMinutes": 0,
                "day": "1970-01-01"
            }]
        });
        value
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::{timeline_workspace, workspace, workspace_export};
    use super::*;

    #[test]
    fn timeline_dates_require_canonical_gregorian_days() {
        for (date, expected) in [
            ("0001-01-01", -719_162),
            ("1969-12-31", -1),
            ("1970-01-01", 0),
            ("2000-02-29", 11_016),
            ("9999-12-31", 2_932_896),
        ] {
            assert_eq!(
                workspace_timeline_day_number(date),
                Some(expected),
                "{date}"
            );
        }
        for date in [
            "0000-01-01",
            "10000-01-01",
            "1900-02-29",
            "2023-02-29",
            "2024-04-31",
            "2024-00-01",
            "2024-13-01",
            "2024-01-00",
            "2024-1-01",
            "2024-01-01 ",
            "２０２４-01-01",
        ] {
            assert_eq!(workspace_timeline_day_number(date), None, "{date}");
        }
    }

    #[test]
    fn timeline_capture_dates_use_recorded_offsets_without_requiring_layout_or_references() {
        for (timestamp, offset, day) in [
            (0, 0, "1970-01-01"),
            (0, -840, "1969-12-31"),
            (86_399_999, 840, "1970-01-02"),
            (MAXIMUM_TIMELINE_CAPTURE_MILLISECONDS, 0, "9999-12-31"),
            (MAXIMUM_TIMELINE_CAPTURE_MILLISECONDS, -840, "9999-12-31"),
        ] {
            let mut value = timeline_workspace();
            value["view"]["timeline"]["days"][0]["date"] = serde_json::json!(day);
            value["view"]["timeline"]["captures"][0] = serde_json::json!({
                "nodeId": "22222222-2222-4222-8222-222222222222",
                "capturedAtMs": timestamp,
                "utcOffsetMinutes": offset,
                "day": day
            });
            assert!(
                validate_storage_envelope(&value.to_string()).is_ok(),
                "{day}"
            );
        }

        let mut floating_integers = timeline_workspace();
        floating_integers["view"]["timeline"]["captures"][0]["capturedAtMs"] =
            serde_json::json!(1.0);
        floating_integers["view"]["timeline"]["captures"][0]["utcOffsetMinutes"] =
            serde_json::json!(-0.0);
        assert!(validate_storage_envelope(&floating_integers.to_string()).is_ok());

        for (field, invalid_number) in [
            ("capturedAtMs", serde_json::json!(-1)),
            ("capturedAtMs", serde_json::json!(0.5)),
            (
                "capturedAtMs",
                serde_json::json!(MAXIMUM_TIMELINE_CAPTURE_MILLISECONDS + 1),
            ),
            ("utcOffsetMinutes", serde_json::json!(-841)),
            ("utcOffsetMinutes", serde_json::json!(841)),
            ("utcOffsetMinutes", serde_json::json!(0.5)),
        ] {
            let mut value = timeline_workspace();
            value["view"]["timeline"]["captures"][0][field] = invalid_number;
            assert!(
                validate_storage_envelope(&value.to_string()).is_err(),
                "{field}"
            );
        }

        let mut mismatched_day = timeline_workspace();
        mismatched_day["view"]["timeline"]["captures"][0]["utcOffsetMinutes"] =
            serde_json::json!(-1);
        assert!(validate_storage_envelope(&mismatched_day.to_string()).is_err());
    }

    #[test]
    fn timeline_normalization_preserves_metadata_and_canonicalizes_ids() {
        let mut value = timeline_workspace();
        let canvas_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let day_node_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let capture_node_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        value["nodes"][0]["id"] = serde_json::json!(day_node_id);
        value["nodes"][1]["id"] = serde_json::json!(capture_node_id);
        value["view"]["activeCanvasId"] = serde_json::json!(canvas_id);
        value["view"]["canvases"][0]["id"] = serde_json::json!(canvas_id);
        value["view"]["timeline"]["canvasId"] = serde_json::json!(canvas_id.to_uppercase());
        value["view"]["timeline"]["days"][0]["nodeId"] =
            serde_json::json!(day_node_id.to_uppercase());
        value["view"]["timeline"]["captures"][0]["nodeId"] =
            serde_json::json!(capture_node_id.to_uppercase());

        let normalized = normalize_storage_envelope(&value.to_string()).unwrap();
        let normalized: serde_json::Value = serde_json::from_str(&normalized).unwrap();
        value["view"]["timeline"]["canvasId"] = serde_json::json!(canvas_id);
        value["view"]["timeline"]["days"][0]["nodeId"] = serde_json::json!(day_node_id);
        value["view"]["timeline"]["captures"][0]["nodeId"] = serde_json::json!(capture_node_id);
        assert_eq!(normalized, value);
    }

    #[test]
    fn legacy_workspaces_migrate_to_v6_without_creating_a_timeline() {
        for version in 1..=5 {
            let mut value: serde_json::Value = serde_json::from_str(&workspace("legacy")).unwrap();
            value["version"] = serde_json::json!(version);
            value["view"].as_object_mut().unwrap().remove("timeline");
            if version < 5 {
                value["view"].as_object_mut().unwrap().remove("bookmarks");
            }
            if version < 4 {
                value["layout"] = value["view"]["canvases"][0]["layout"].clone();
                value["viewport"] = serde_json::Value::Null;
                value["view"].as_object_mut().unwrap().remove("canvases");
                value["view"]
                    .as_object_mut()
                    .unwrap()
                    .remove("activeCanvasId");
            }
            if version < 3 {
                value["view"]
                    .as_object_mut()
                    .unwrap()
                    .remove("extensionMetadata");
            }
            if version == 1 {
                value.as_object_mut().unwrap().remove("view");
            }

            let normalized = normalize_storage_envelope(&value.to_string()).unwrap();
            let normalized: serde_json::Value = serde_json::from_str(&normalized).unwrap();
            assert_eq!(normalized["version"], CURRENT_WORKSPACE_STORAGE_VERSION);
            assert_eq!(
                normalized["view"].get("timeline"),
                Some(&serde_json::Value::Null)
            );
            assert_eq!(normalized["view"]["bookmarks"], serde_json::json!([]));
            assert!(validate_storage_envelope(&normalized.to_string()).is_ok());
        }
    }

    #[test]
    fn v5_still_requires_bookmarks_and_v6_requires_timeline() {
        let mut value: serde_json::Value = serde_json::from_str(&workspace("legacy")).unwrap();
        value["version"] = serde_json::json!(5);
        value["view"].as_object_mut().unwrap().remove("bookmarks");
        assert!(validate_storage_envelope(&value.to_string()).is_err());

        let mut value: serde_json::Value = serde_json::from_str(&workspace("current")).unwrap();
        value["view"].as_object_mut().unwrap().remove("timeline");
        assert!(validate_storage_envelope(&value.to_string()).is_err());
        value["view"]["unknown"] = serde_json::Value::Null;
        assert!(validate_storage_envelope(&value.to_string()).is_err());
    }

    #[test]
    fn storage_validation_rejects_semantically_invalid_graphs() {
        let mut duplicate_name: serde_json::Value =
            serde_json::from_str(&workspace("OpenAI")).unwrap();
        duplicate_name["nodes"] = serde_json::json!([
            {
                "id": "11111111-1111-4111-8111-111111111111",
                "name": "OpenAI",
                "content": null
            },
            {
                "id": "22222222-2222-4222-8222-222222222222",
                "name": " openai ",
                "content": null
            }
        ]);
        duplicate_name["view"]["canvases"][0]["layout"] = serde_json::json!([
            {
                "nodeId": "11111111-1111-4111-8111-111111111111",
                "x": 0,
                "y": 0
            },
            {
                "nodeId": "22222222-2222-4222-8222-222222222222",
                "x": 1,
                "y": 1
            }
        ]);
        assert!(validate_storage_envelope(&duplicate_name.to_string()).is_err());

        let mut dangling_reference: serde_json::Value =
            serde_json::from_str(&workspace("OpenAI")).unwrap();
        dangling_reference["references"] = serde_json::json!([{
            "sourceNodeId": "11111111-1111-4111-8111-111111111111",
            "targetNodeId": "22222222-2222-4222-8222-222222222222"
        }]);
        assert!(validate_storage_envelope(&dangling_reference.to_string()).is_err());

        let mut incomplete_layout: serde_json::Value =
            serde_json::from_str(&workspace("OpenAI")).unwrap();
        incomplete_layout["view"]["canvases"][0]["layout"] = serde_json::json!([]);
        assert!(validate_storage_envelope(&incomplete_layout.to_string()).is_ok());

        let mut missing_canvas: serde_json::Value =
            serde_json::from_str(&workspace("OpenAI")).unwrap();
        missing_canvas["view"]["canvases"] = serde_json::json!([]);
        assert!(validate_storage_envelope(&missing_canvas.to_string()).is_err());

        let mut partial_dimensions: serde_json::Value =
            serde_json::from_str(&workspace("OpenAI")).unwrap();
        partial_dimensions["view"]["canvases"][0]["layout"][0]["width"] = serde_json::json!(480);
        assert!(validate_storage_envelope(&partial_dimensions.to_string()).is_ok());

        let mut unsafe_dimensions: serde_json::Value =
            serde_json::from_str(&workspace("OpenAI")).unwrap();
        unsafe_dimensions["view"]["canvases"][0]["layout"][0]["height"] = serde_json::json!(91);
        assert!(validate_storage_envelope(&unsafe_dimensions.to_string()).is_err());

        let mut manual_dimensions: serde_json::Value =
            serde_json::from_str(&workspace("OpenAI")).unwrap();
        manual_dimensions["view"]["canvases"][0]["layout"][0]["width"] = serde_json::json!(480);
        manual_dimensions["view"]["canvases"][0]["layout"][0]["height"] = serde_json::json!(360);
        assert!(validate_storage_envelope(&manual_dimensions.to_string()).is_ok());
    }

    #[test]
    fn storage_validation_preserves_unknown_extension_metadata_within_limits() {
        let mut valid: serde_json::Value = serde_json::from_str(&workspace("OpenAI")).unwrap();
        valid["view"]["extensionMetadata"] = serde_json::json!({
            "dev.example.preview": {
                "schemaVersion": 3,
                "workspace": { "theme": "dark" },
                "byNodeId": {
                    "11111111-1111-4111-8111-111111111111": {
                        "collapsed": false,
                        "columns": ["name", "value"]
                    }
                }
            }
        });

        let normalized = normalize_storage_envelope(&valid.to_string()).unwrap();
        let normalized: serde_json::Value = serde_json::from_str(&normalized).unwrap();
        assert_eq!(
            normalized["view"]["extensionMetadata"],
            valid["view"]["extensionMetadata"]
        );

        let invalid_metadata = [
            serde_json::json!({
                "schemaVersion": 0,
                "workspace": {},
                "byNodeId": {}
            }),
            serde_json::json!({
                "schemaVersion": 1,
                "workspace": { "output": "x".repeat(4_097) },
                "byNodeId": {}
            }),
            serde_json::json!({
                "schemaVersion": 1,
                "workspace": { "unsafeNumber": 9_007_199_254_740_992_u64 },
                "byNodeId": {}
            }),
            serde_json::json!({
                "schemaVersion": 1,
                "workspace": {},
                "byNodeId": {
                    "11111111-1111-4111-8111-111111111111": {
                        "value0": "x".repeat(4_096),
                        "value1": "x".repeat(4_096),
                        "value2": "x".repeat(4_096),
                        "value3": "x".repeat(4_096),
                        "value4": "x".repeat(4_096)
                    }
                }
            }),
            serde_json::json!({
                "schemaVersion": 1,
                "workspace": {},
                "byNodeId": {
                    "22222222-2222-4222-8222-222222222222": {}
                }
            }),
        ];
        for metadata in invalid_metadata {
            let mut invalid = valid.clone();
            invalid["view"]["extensionMetadata"]["dev.example.preview"] = metadata;
            assert!(
                validate_storage_envelope(&invalid.to_string()).is_err(),
                "invalid extension metadata must fail closed"
            );
        }
    }

    #[test]
    fn shared_workspace_contract_matches_rust_validation() {
        let contract: serde_json::Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../fixtures/workspace-contract.json"
        )))
        .expect("shared workspace contract must be JSON");
        let cases = contract["cases"]
            .as_array()
            .expect("shared contract cases must be an array");

        for fixture in cases {
            let name = fixture["name"].as_str().expect("fixture name");
            let valid = fixture["valid"].as_bool().expect("fixture validity");
            let storage = serde_json::to_string(&fixture["storage"]).unwrap();
            let normalized = normalize_storage_envelope(&storage);
            assert_eq!(normalized.is_ok(), valid, "fixture {name}");
            let mut payload = fixture["storage"].clone();
            let version = payload.as_object_mut().unwrap().remove("version").unwrap();
            let export = serde_json::json!({
                "format": WORKSPACE_EXPORT_FORMAT,
                "version": version,
                "exportedAt": "2026-01-01T00:00:00.000Z",
                "workspace": payload,
            });
            let converted = workspace_storage_from_export(&export.to_string());
            assert_eq!(converted.is_ok(), valid, "export fixture {name}");
            if let Ok(normalized) = normalized {
                let normalized: serde_json::Value = serde_json::from_str(&normalized).unwrap();
                let exported: serde_json::Value =
                    serde_json::from_str(&converted.unwrap()).unwrap();
                assert_eq!(exported, normalized, "export fixture {name}");
                assert_eq!(
                    normalized["version"], CURRENT_WORKSPACE_STORAGE_VERSION,
                    "fixture {name} must migrate to the current version"
                );
                if fixture["storage"]["version"].as_u64().unwrap()
                    < CURRENT_WORKSPACE_STORAGE_VERSION
                {
                    assert_eq!(
                        normalized["view"].get("timeline"),
                        Some(&serde_json::Value::Null),
                        "fixture {name} must migrate without creating a timeline"
                    );
                }
            }
        }
    }

    #[test]
    fn export_conversion_extracts_a_valid_storage_envelope() {
        let export = workspace_export("restored-from-offsite");
        let storage = workspace_storage_from_export(&export).unwrap();
        let storage_value: serde_json::Value = serde_json::from_str(&storage).unwrap();

        validate_storage_envelope(&storage).unwrap();
        assert_eq!(storage_value["version"], CURRENT_WORKSPACE_STORAGE_VERSION);
        assert_eq!(storage_value["nodes"][0]["name"], "restored-from-offsite");
        assert!(validate_storage_envelope(&export).is_err());
    }

    #[test]
    fn export_conversion_rejects_mismatched_embedded_versions() {
        let mut export: serde_json::Value =
            serde_json::from_str(&workspace_export("embedded-version")).unwrap();
        for invalid_version in [
            serde_json::json!(5),
            serde_json::Value::Null,
            serde_json::json!("6"),
            serde_json::json!(7),
            serde_json::json!(6.5),
            serde_json::json!(true),
        ] {
            export["workspace"]["version"] = invalid_version;
            assert!(workspace_storage_from_export(&export.to_string()).is_err());
        }

        for valid_version in [serde_json::json!(6), serde_json::json!(6.0)] {
            export["workspace"]["version"] = valid_version;
            let storage = workspace_storage_from_export(&export.to_string()).unwrap();
            let storage: serde_json::Value = serde_json::from_str(&storage).unwrap();
            assert_eq!(storage["version"], CURRENT_WORKSPACE_STORAGE_VERSION);
        }
    }
}
