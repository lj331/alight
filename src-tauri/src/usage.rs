use crate::logger;
use crate::settings;
use crate::util::{atomic_write_str, strip_utf8_bom};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppUsageEntry {
    pub last_used_at: u64,
    pub count: u32,
}

pub struct UsageState(pub RwLock<HashMap<String, AppUsageEntry>>);

pub struct PinsState(pub RwLock<Vec<String>>);

pub fn load_pins_from_dir(dir: &Path) -> Vec<String> {
    let path = dir.join("pins.json");
    let Ok(raw) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<Vec<String>>(strip_utf8_bom(&raw)) else {
        logger::warn("usage", "failed to parse pins.json, starting with empty pins");
        return Vec::new();
    };
    let mut out = Vec::with_capacity(parsed.len());
    for item in parsed {
        let norm = normalize_usage_key(&item);
        if !norm.is_empty() && !out.contains(&norm) {
            out.push(norm);
        }
    }
    out
}

pub fn load_pins(app: &AppHandle) -> Vec<String> {
    let Ok(dir) = settings::config_dir(app) else {
        return Vec::new();
    };
    load_pins_from_dir(&dir)
}

pub fn save_pins_file(path: &Path, pins: &[String]) -> Result<(), String> {
    let json =
        serde_json::to_string_pretty(pins).map_err(|e| format!("序列化置顶列表失败：{e}"))?;
    atomic_write_str(path, &json).map_err(|e| format!("保存置顶列表失败：{e}"))
}

pub fn save_pins(app: &AppHandle, pins: &[String]) -> Result<(), String> {
    let dir = settings::config_dir(app)?;
    save_pins_file(&dir.join("pins.json"), pins)
}

pub fn toggle_pin_item(app: &AppHandle, item_id: &str) -> Result<Vec<String>, String> {
    let key = normalize_usage_key(item_id);
    if key.is_empty() {
        return Err("置顶项标识不能为空。".into());
    }
    let snapshot = if let Some(state) = app.try_state::<PinsState>() {
        let mut guard = state.0.write().map_err(|_| "置顶状态锁异常。".to_string())?;
        let mut next = guard.clone();
        if let Some(pos) = next.iter().position(|p| p == &key) {
            next.remove(pos);
        } else {
            next.push(key);
        }
        save_pins(app, &next)?;
        *guard = next.clone();
        next
    } else {
        return Err("置顶状态未初始化。".into());
    };
    let _ = app.emit("launcher://pins-updated", &snapshot);
    Ok(snapshot)
}

pub fn normalize_usage_key(path: &str) -> String {
    path.trim().replace('/', "\\").to_lowercase()
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn load_usage_from_dir(dir: &Path) -> HashMap<String, AppUsageEntry> {
    let path = dir.join("usage.json");
    let Ok(raw) = fs::read_to_string(&path) else {
        return HashMap::new();
    };
    let Ok(parsed) = serde_json::from_str::<HashMap<String, AppUsageEntry>>(strip_utf8_bom(&raw)) else {
        logger::warn("usage", "failed to parse usage.json, starting with empty usage map");
        return HashMap::new();
    };
    let mut out: HashMap<String, AppUsageEntry> = HashMap::with_capacity(parsed.len());
    for (k, v) in parsed {
        let norm = normalize_usage_key(&k);
        if norm.is_empty() {
            continue;
        }
        out.entry(norm)
            .and_modify(|cur| {
                cur.last_used_at = cur.last_used_at.max(v.last_used_at);
                cur.count = cur.count.saturating_add(v.count);
            })
            .or_insert(v);
    }
    out
}

pub fn load_usage(app: &AppHandle) -> HashMap<String, AppUsageEntry> {
    let Ok(dir) = settings::config_dir(app) else {
        return HashMap::new();
    };
    load_usage_from_dir(&dir)
}

pub fn save_usage_file(path: &Path, map: &HashMap<String, AppUsageEntry>) -> Result<(), String> {
    let json =
        serde_json::to_string_pretty(map).map_err(|e| format!("序列化使用记录失败：{e}"))?;
    atomic_write_str(path, &json).map_err(|e| format!("保存使用记录失败：{e}"))
}

pub fn save_usage(app: &AppHandle, map: &HashMap<String, AppUsageEntry>) -> Result<(), String> {
    let dir = settings::config_dir(app)?;
    save_usage_file(&dir.join("usage.json"), map)
}

pub fn record_app_launch(app: &AppHandle, path: &str) {
    let key = normalize_usage_key(path);
    if key.is_empty() {
        return;
    }
    let ts = now_epoch_ms();
    let snapshot = if let Some(state) = app.try_state::<UsageState>() {
        match state.0.write() {
            Ok(mut guard) => {
                guard
                    .entry(key)
                    .and_modify(|entry| {
                        entry.last_used_at = ts;
                        entry.count = entry.count.saturating_add(1);
                    })
                    .or_insert(AppUsageEntry {
                        last_used_at: ts,
                        count: 1,
                    });
                Some(guard.clone())
            }
            Err(_) => None,
        }
    } else {
        None
    };

    if let Some(map) = snapshot {
        if let Err(e) = save_usage(app, &map) {
            logger::warn("usage", &format!("failed to persist usage.json: {e}"));
        }
        let _ = app.emit("launcher://usage-updated", &map);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("kite_usage_test_{tag}_{nanos}"));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn normalizes_paths_and_round_trips_atomically() {
        assert_eq!(
            normalize_usage_key("  C:/Program Files/WeChat/WeChat.exe "),
            r"c:\program files\wechat\wechat.exe"
        );

        let dir = temp_dir("roundtrip");
        let mut map = HashMap::new();
        map.insert(
            normalize_usage_key(r"C:\Apps\Foo.lnk"),
            AppUsageEntry {
                last_used_at: 1700000000000,
                count: 5,
            },
        );
        save_usage_file(&dir.join("usage.json"), &map).unwrap();
        let loaded = load_usage_from_dir(&dir);
        assert_eq!(loaded, map);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pins_round_trip_and_dedup() {
        let dir = temp_dir("pins");
        let pins = vec![
            normalize_usage_key(r"C:\Apps\WeChat.lnk"),
            normalize_usage_key(r"C:\Apps\Code.lnk"),
        ];
        save_pins_file(&dir.join("pins.json"), &pins).unwrap();
        let loaded = load_pins_from_dir(&dir);
        assert_eq!(loaded, pins);

        fs::write(
            dir.join("pins.json"),
            r#"["C:/Apps/Foo.lnk", "c:\\apps\\foo.lnk", "   "]"#,
        )
        .unwrap();
        assert_eq!(load_pins_from_dir(&dir), vec![r"c:\apps\foo.lnk".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }
}
