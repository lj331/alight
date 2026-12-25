use crate::logger;
use crate::settings;
use crate::util::{atomic_write_str, strip_utf8_bom, CREATE_NO_WINDOW};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

const FX_CACHE_TTL_MS: u64 = 12 * 3600 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FxRatesPayload {
    pub base: String,
    pub rates: BTreeMap<String, f64>,
    pub source: String,
    pub updated_at: u64,
}

pub struct FxState(pub RwLock<Option<FxRatesPayload>>);

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn load_fx_from_dir(dir: &Path) -> Option<FxRatesPayload> {
    let path = dir.join("fx-rates.json");
    let raw = fs::read_to_string(&path).ok()?;
    let payload = serde_json::from_str::<FxRatesPayload>(strip_utf8_bom(&raw)).ok()?;
    if validate_rates(&payload.rates).is_ok() {
        Some(payload)
    } else {
        None
    }
}

pub fn load_cached_fx(app: &AppHandle) -> Option<FxRatesPayload> {
    let dir = settings::config_dir(app).ok()?;
    load_fx_from_dir(&dir)
}

pub fn save_fx_file(path: &Path, payload: &FxRatesPayload) -> Result<(), String> {
    let json =
        serde_json::to_string_pretty(payload).map_err(|e| format!("序列化汇率缓存失败：{e}"))?;
    atomic_write_str(path, &json).map_err(|e| format!("保存汇率缓存失败：{e}"))
}

fn save_fx_cache(app: &AppHandle, payload: &FxRatesPayload) -> Result<(), String> {
    let dir = settings::config_dir(app)?;
    save_fx_file(&dir.join("fx-rates.json"), payload)
}

fn validate_rates(rates: &BTreeMap<String, f64>) -> Result<(), String> {
    for required in ["CNY", "EUR"] {
        match rates.get(required) {
            Some(v) if v.is_finite() && *v > 0.0 => {}
            _ => return Err(format!("汇率响应缺少有效的 {required} 汇率")),
        }
    }
    Ok(())
}

fn finalize_payload(
    mut rates: BTreeMap<String, f64>,
    source: &str,
    now_ms: u64,
) -> Result<FxRatesPayload, String> {
    rates.entry("USD".to_string()).or_insert(1.0);
    validate_rates(&rates)?;
    Ok(FxRatesPayload {
        base: "USD".to_string(),
        rates,
        source: source.to_string(),
        updated_at: now_ms,
    })
}

fn collect_numeric_rates(obj: &serde_json::Map<String, Value>) -> BTreeMap<String, f64> {
    let mut rates = BTreeMap::new();
    for (k, v) in obj {
        if let Some(num) = v.as_f64() {
            if num.is_finite() && num > 0.0 {
                rates.insert(k.trim().to_ascii_uppercase(), num);
            }
        }
    }
    rates
}

pub(crate) fn parse_open_er_api(raw: &str, now_ms: u64) -> Result<FxRatesPayload, String> {
    let val: Value =
        serde_json::from_str(raw).map_err(|e| format!("解析 open.er-api JSON 失败：{e}"))?;
    if val.get("result").and_then(|v| v.as_str()) != Some("success") {
        return Err("open.er-api 返回状态非 success".into());
    }
    let obj = val
        .get("rates")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "open.er-api 响应缺少 rates 字段".to_string())?;
    let rates = collect_numeric_rates(obj);
    finalize_payload(rates, "open.er-api.com", now_ms)
}

pub(crate) fn parse_frankfurter(raw: &str, now_ms: u64) -> Result<FxRatesPayload, String> {
    let val: Value =
        serde_json::from_str(raw).map_err(|e| format!("解析 frankfurter JSON 失败：{e}"))?;
    let obj = val
        .get("rates")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "frankfurter 响应缺少 rates 字段".to_string())?;
    let rates = collect_numeric_rates(obj);
    finalize_payload(rates, "frankfurter.dev", now_ms)
}

pub(crate) fn parse_jsdelivr_fx(raw: &str, now_ms: u64) -> Result<FxRatesPayload, String> {
    let val: Value =
        serde_json::from_str(raw).map_err(|e| format!("解析 jsdelivr-fx JSON 失败：{e}"))?;
    let obj = val
        .get("usd")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "jsdelivr-fx 响应缺少 usd 字段".to_string())?;
    let rates = collect_numeric_rates(obj);
    finalize_payload(rates, "jsdelivr-fx", now_ms)
}

fn curl_fetch(url: &str) -> Result<String, String> {
    let output = Command::new("curl.exe")
        .args([
            "--silent",
            "--show-error",
            "--location",
            "--max-time",
            "6",
            "--fail",
            url,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("启动 curl.exe 失败：{e}"))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if err.is_empty() {
            format!("HTTP 请求失败（退出码 {:?}）", output.status.code())
        } else {
            err
        });
    }

    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

fn fetch_live_fx_rates(now_ms: u64) -> Result<FxRatesPayload, String> {
    let providers: [(&str, fn(&str, u64) -> Result<FxRatesPayload, String>); 3] = [
        ("https://open.er-api.com/v6/latest/USD", parse_open_er_api),
        (
            "https://api.frankfurter.dev/v1/latest?base=USD",
            parse_frankfurter,
        ),
        (
            "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json",
            parse_jsdelivr_fx,
        ),
    ];

    let mut errors = Vec::new();
    for (url, parser) in providers {
        match curl_fetch(url).and_then(|body| parser(&body, now_ms)) {
            Ok(payload) => return Ok(payload),
            Err(err) => {
                logger::warn("fx", &format!("provider {url} failed: {err}"));
                errors.push(format!("{url}: {err}"));
            }
        }
    }

    Err(format!("所有汇率源均拉取失败：{}", errors.join(" | ")))
}

pub fn refresh_fx_rates_blocking(app: &AppHandle, force: bool) -> Result<FxRatesPayload, String> {
    let now_ms = now_epoch_ms();
    if !force {
        let cached = app
            .try_state::<FxState>()
            .and_then(|s| s.0.read().ok().and_then(|g| g.clone()))
            .or_else(|| load_cached_fx(app));
        if let Some(c) = cached {
            if now_ms.saturating_sub(c.updated_at) < FX_CACHE_TTL_MS {
                return Ok(c);
            }
        }
    }

    let payload = fetch_live_fx_rates(now_ms)?;

    if let Some(state) = app.try_state::<FxState>() {
        if let Ok(mut guard) = state.0.write() {
            *guard = Some(payload.clone());
        }
    }
    if let Err(e) = save_fx_cache(app, &payload) {
        logger::warn("fx", &format!("failed to persist fx-rates.json: {e}"));
    }
    let _ = app.emit("launcher://fx-rates-updated", &payload);
    Ok(payload)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_open_er_api_shape() {
        let json = r#"{
            "result": "success",
            "base_code": "USD",
            "rates": { "USD": 1, "CNY": 7.245, "EUR": 0.921, "JPY": 154.3 }
        }"#;
        let payload = parse_open_er_api(json, 1700000000000).unwrap();
        assert_eq!(payload.base, "USD");
        assert_eq!(payload.source, "open.er-api.com");
        assert_eq!(payload.updated_at, 1700000000000);
        assert!((payload.rates["USD"] - 1.0).abs() < 1e-9);
        assert!((payload.rates["CNY"] - 7.245).abs() < 1e-9);
        assert!((payload.rates["EUR"] - 0.921).abs() < 1e-9);

        let failed = r#"{"result": "error", "rates": {"CNY": 7.2, "EUR": 0.9}}"#;
        assert!(parse_open_er_api(failed, 1).is_err());
    }

    #[test]
    fn parses_frankfurter_shape() {
        let json = r#"{
            "amount": 1.0,
            "base": "USD",
            "date": "2026-12-22",
            "rates": { "CNY": 7.21, "EUR": 0.93, "GBP": 0.79 }
        }"#;
        let payload = parse_frankfurter(json, 1700000000100).unwrap();
        assert_eq!(payload.source, "frankfurter.dev");
        assert!((payload.rates["USD"] - 1.0).abs() < 1e-9);
        assert!((payload.rates["CNY"] - 7.21).abs() < 1e-9);
        assert!((payload.rates["EUR"] - 0.93).abs() < 1e-9);
    }

    #[test]
    fn parses_jsdelivr_fx_shape() {
        let json = r#"{
            "date": "2026-12-22",
            "usd": { "cny": 7.25, "eur": 0.918, "jpy": 153.8 }
        }"#;
        let payload = parse_jsdelivr_fx(json, 1700000000200).unwrap();
        assert_eq!(payload.source, "jsdelivr-fx");
        assert!((payload.rates["USD"] - 1.0).abs() < 1e-9);
        assert!((payload.rates["CNY"] - 7.25).abs() < 1e-9);
        assert!((payload.rates["EUR"] - 0.918).abs() < 1e-9);
        assert!((payload.rates["JPY"] - 153.8).abs() < 1e-9);

        let missing_eur = r#"{"usd": {"cny": 7.25}}"#;
        assert!(parse_jsdelivr_fx(missing_eur, 1).is_err());
    }
}
