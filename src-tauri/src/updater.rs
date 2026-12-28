use crate::hud;
use crate::logger;
use crate::settings;
use crate::SettingsState;
use serde::{Deserialize, Serialize};
use std::sync::RwLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, Url};
use tauri_plugin_updater::UpdaterExt;

const DEFAULT_ENDPOINT: &str =
    "https://github.com/lj331/alight/releases/latest/download/latest.json";
const STARTUP_CHECK_DELAY_SECS: u64 = 15;
const ONLINE_POLL_INTERVAL_SECS: u64 = 2 * 60 * 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub has_update: bool,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub error: Option<String>,
    pub checked_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct JustUpdatedInfo {
    pub version: String,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
}

#[derive(Default)]
pub struct UpdaterState {
    pub latest_status: RwLock<Option<UpdateCheckResult>>,
    pub notified_version: RwLock<Option<String>>,
    pub pending_just_updated: RwLock<Option<JustUpdatedInfo>>,
    pub op_busy: std::sync::atomic::AtomicBool,
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn build_endpoint_url(mirror_prefix: &str) -> String {
    let trimmed = mirror_prefix.trim();
    if trimmed.is_empty() {
        return DEFAULT_ENDPOINT.to_string();
    }
    let normalized = if trimmed.ends_with('/') {
        trimmed.to_string()
    } else {
        format!("{trimmed}/")
    };
    if normalized.starts_with("http://") || normalized.starts_with("https://") {
        format!("{normalized}{DEFAULT_ENDPOINT}")
    } else {
        DEFAULT_ENDPOINT.to_string()
    }
}

pub fn should_notify_update(
    latest_ver: &str,
    dismissed: Option<&str>,
    last_notified: Option<&str>,
) -> bool {
    let ver = latest_ver.trim();
    if ver.is_empty() {
        return false;
    }
    if dismissed.map(str::trim) == Some(ver) {
        return false;
    }
    if last_notified.map(str::trim) == Some(ver) {
        return false;
    }
    true
}

fn mirror_prefix_from_app(app: &AppHandle) -> String {
    app.try_state::<SettingsState>()
        .and_then(|s| {
            s.settings
                .read()
                .ok()
                .map(|g| g.core.general.update_mirror_prefix.trim().to_string())
        })
        .unwrap_or_default()
}

fn auto_check_enabled(app: &AppHandle) -> bool {
    app.try_state::<SettingsState>()
        .and_then(|s| {
            s.settings
                .read()
                .ok()
                .map(|g| g.core.general.update_check_auto)
        })
        .unwrap_or(false)
}

pub fn dismissed_version_from_app(app: &AppHandle) -> Option<String> {
    app.try_state::<SettingsState>().and_then(|s| {
        s.settings
            .read()
            .ok()
            .and_then(|g| g.core.general.dismissed_update_version.clone())
    })
}

fn persist_last_check(app: &AppHandle, ts: u64) {
    if let Some(state) = app.try_state::<SettingsState>() {
        if let Ok(mut guard) = state.settings.write() {
            guard.core.general.last_update_check_at = Some(ts);
            let snapshot = guard.clone();
            drop(guard);
            let _ = settings::save_settings(app, &snapshot);
        }
    }
}

fn store_status(app: &AppHandle, status: &UpdateCheckResult) {
    if let Some(state) = app.try_state::<UpdaterState>() {
        if let Ok(mut guard) = state.latest_status.write() {
            *guard = Some(status.clone());
        }
    }
}

pub fn get_cached_status(app: &AppHandle) -> Option<UpdateCheckResult> {
    app.try_state::<UpdaterState>()
        .and_then(|s| s.latest_status.read().ok().and_then(|g| g.clone()))
}

pub fn get_available_update_for_tray(app: &AppHandle) -> Option<String> {
    let status = get_cached_status(app)?;
    if !status.has_update {
        return None;
    }
    let ver = status.latest_version?.trim().to_string();
    if ver.is_empty() {
        return None;
    }
    let dismissed = dismissed_version_from_app(app);
    if dismissed.as_deref().map(str::trim) == Some(ver.as_str()) {
        return None;
    }
    Some(ver)
}

pub async fn check_for_update(app: &AppHandle, silent: bool) -> UpdateCheckResult {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let checked_at = now_unix_secs();
    let mirror = mirror_prefix_from_app(app);
    let mut builder = app.updater_builder().timeout(Duration::from_secs(12));
    if !mirror.trim().is_empty() {
        let endpoint_str = build_endpoint_url(&mirror);
        let endpoint_url = match Url::parse(&endpoint_str) {
            Ok(u) => u,
            Err(e) => {
                let res = UpdateCheckResult {
                    has_update: false,
                    current_version: current,
                    latest_version: None,
                    notes: None,
                    pub_date: None,
                    error: Some(format!("更新地址无效：{e}")),
                    checked_at,
                };
                if !silent {
                    store_status(app, &res);
                }
                return res;
            }
        };
        builder = match builder.endpoints(vec![endpoint_url]) {
            Ok(b) => b,
            Err(e) => {
                let res = UpdateCheckResult {
                    has_update: false,
                    current_version: current,
                    latest_version: None,
                    notes: None,
                    pub_date: None,
                    error: Some(format!("初始化更新器失败：{e}")),
                    checked_at,
                };
                if !silent {
                    store_status(app, &res);
                }
                return res;
            }
        };
    }

    let updater = match builder.build() {
        Ok(u) => u,
        Err(e) => {
            let res = UpdateCheckResult {
                has_update: false,
                current_version: current,
                latest_version: None,
                notes: None,
                pub_date: None,
                error: Some(format!("构建更新器失败：{e}")),
                checked_at,
            };
            if !silent {
                store_status(app, &res);
            }
            return res;
        }
    };

    match updater.check().await {
        Ok(Some(update)) => {
            let ver = update.version.clone();
            let res = UpdateCheckResult {
                has_update: true,
                current_version: current,
                latest_version: Some(ver.clone()),
                notes: update.body.clone(),
                pub_date: update.date.map(|d| d.to_string()),
                error: None,
                checked_at,
            };
            persist_last_check(app, checked_at);
            store_status(app, &res);
            let _ = app.emit("launcher://update-available", &res);

            if silent {
                let dismissed = dismissed_version_from_app(app);
                let mut should_hud = false;
                if let Some(state) = app.try_state::<UpdaterState>() {
                    if let Ok(mut notified) = state.notified_version.write() {
                        if should_notify_update(&ver, dismissed.as_deref(), notified.as_deref()) {
                            *notified = Some(ver.clone());
                            should_hud = true;
                        }
                    }
                }
                if should_hud {
                    hud::show(
                        app,
                        &format!("发现 Alight 新版本 v{ver}，可打开主搜索框或托盘查看更新"),
                        hud::HudKind::Info,
                    );
                }
            }

            logger::info("updater", &format!("new version available: {ver}"));
            res
        }
        Ok(None) => {
            let res = UpdateCheckResult {
                has_update: false,
                current_version: current,
                latest_version: None,
                notes: None,
                pub_date: None,
                error: None,
                checked_at,
            };
            persist_last_check(app, checked_at);
            store_status(app, &res);
            res
        }
        Err(e) => {
            let msg = format!("检查更新失败：{e}");
            if !silent {
                logger::warn("updater", &msg);
            }
            let res = UpdateCheckResult {
                has_update: false,
                current_version: current,
                latest_version: None,
                notes: None,
                pub_date: None,
                error: Some(msg),
                checked_at,
            };
            if !silent {
                store_status(app, &res);
            }
            res
        }
    }
}

pub async fn install_update(app: &AppHandle) -> Result<(), String> {
    if let Some(state) = app.try_state::<UpdaterState>() {
        if state
            .op_busy
            .compare_exchange(
                false,
                true,
                std::sync::atomic::Ordering::SeqCst,
                std::sync::atomic::Ordering::SeqCst,
            )
            .is_err()
        {
            return Err("正在执行更新操作，请稍候。".into());
        }
    }
    struct BusyGuard<'a>(&'a AppHandle);
    impl Drop for BusyGuard<'_> {
        fn drop(&mut self) {
            if let Some(st) = self.0.try_state::<UpdaterState>() {
                st.op_busy.store(false, std::sync::atomic::Ordering::SeqCst);
            }
        }
    }
    let _guard = BusyGuard(app);

    let mirror = mirror_prefix_from_app(app);
    let mut builder = app
        .updater_builder()
        .timeout(Duration::from_secs(60))
        .on_before_exit(move || {
            crate::signal_single_instance_shutdown();
        });
    if !mirror.trim().is_empty() {
        let endpoint_url =
            Url::parse(&build_endpoint_url(&mirror)).map_err(|e| format!("更新地址无效：{e}"))?;
        builder = builder
            .endpoints(vec![endpoint_url])
            .map_err(|e| format!("设置更新地址失败：{e}"))?;
    }
    let updater = builder
        .build()
        .map_err(|e| format!("构建更新器失败：{e}"))?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|e| format!("检查更新失败：{e}"))?
    else {
        return Err("当前已是最新版本。".into());
    };

    let app_for_progress = app.clone();
    let mut downloaded: u64 = 0;
    let bytes = update
        .download(
            move |chunk_len, content_len| {
                downloaded = downloaded.saturating_add(chunk_len as u64);
                let _ = app_for_progress.emit(
                    "launcher://update-progress",
                    serde_json::json!({
                        "downloaded": downloaded,
                        "total": content_len,
                        "stage": "downloading",
                    }),
                );
            },
            || {},
        )
        .await
        .map_err(|e| format!("下载更新包失败：{e}"))?;

    let _ = app.emit(
        "launcher://update-progress",
        serde_json::json!({
            "downloaded": downloaded,
            "total": Some(downloaded),
            "stage": "installing",
        }),
    );

    if let Some(marker) = just_updated_marker_path(app) {
        let info = JustUpdatedInfo {
            version: update.version.trim().to_string(),
            notes: update.body.clone(),
            pub_date: update.date.map(|d| d.to_string()),
        };
        let payload = serde_json::to_vec(&info)
            .unwrap_or_else(|_| info.version.as_bytes().to_vec());
        let _ = crate::util::atomic_write_bytes(&marker, &payload);
    }
    hud::show(
        app,
        &format!("下载完成，正在后台静默升级至 v{} 并自动重启…", update.version),
        hud::HudKind::Info,
    );
    std::thread::sleep(Duration::from_millis(350));

    update
        .install(bytes)
        .map_err(|e| format!("安装更新失败：{e}"))?;
    Ok(())
}

fn just_updated_marker_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|d| d.join(".just_updated"))
}

pub fn parse_just_updated_marker(raw: &str) -> Option<JustUpdatedInfo> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(parsed) = serde_json::from_str::<JustUpdatedInfo>(trimmed) {
        let version = parsed.version.trim().to_string();
        if !version.is_empty() {
            return Some(JustUpdatedInfo {
                version,
                notes: parsed.notes,
                pub_date: parsed.pub_date,
            });
        }
    }
    Some(JustUpdatedInfo {
        version: trimmed.to_string(),
        notes: None,
        pub_date: None,
    })
}

pub fn consume_just_updated_info(app: &AppHandle) -> Option<JustUpdatedInfo> {
    let path = just_updated_marker_path(app)?;
    if !path.is_file() {
        return None;
    }
    let content = std::fs::read_to_string(&path).ok();
    let _ = std::fs::remove_file(&path);
    let info = content.as_deref().and_then(parse_just_updated_marker)?;
    if let Some(state) = app.try_state::<UpdaterState>() {
        if let Ok(mut guard) = state.pending_just_updated.write() {
            *guard = Some(info.clone());
        }
    }
    Some(info)
}

pub fn take_just_updated_info(app: &AppHandle) -> Option<JustUpdatedInfo> {
    app.try_state::<UpdaterState>()
        .and_then(|s| s.pending_just_updated.write().ok().and_then(|mut g| g.take()))
}

/// Checks for updates shortly after startup (when auto-check is enabled)
/// and continues polling periodically while the client remains online.
/// Offline or transient network errors are ignored silently until the next tick.
pub fn spawn_update_monitor(app: AppHandle) {
    std::thread::Builder::new()
        .name("alight-update-monitor".into())
        .spawn(move || {
            std::thread::sleep(Duration::from_secs(STARTUP_CHECK_DELAY_SECS));
            loop {
                if auto_check_enabled(&app) {
                    let handle = app.clone();
                    let _ = tauri::async_runtime::block_on(async move {
                        check_for_update(&handle, true).await
                    });
                }
                std::thread::sleep(Duration::from_secs(ONLINE_POLL_INTERVAL_SECS));
            }
        })
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_endpoint_url_with_optional_mirror() {
        assert_eq!(build_endpoint_url(""), DEFAULT_ENDPOINT);
        assert_eq!(build_endpoint_url("   "), DEFAULT_ENDPOINT);
        assert_eq!(
            build_endpoint_url("https://ghproxy.net"),
            format!("https://ghproxy.net/{DEFAULT_ENDPOINT}")
        );
        assert_eq!(
            build_endpoint_url("https://ghproxy.net/"),
            format!("https://ghproxy.net/{DEFAULT_ENDPOINT}")
        );
        assert_eq!(build_endpoint_url("invalid-prefix"), DEFAULT_ENDPOINT);
    }

    #[test]
    fn should_notify_update_respects_dismissed_and_notified_versions() {
        assert!(should_notify_update("0.2.2", None, None));
        assert!(!should_notify_update("", None, None));
        assert!(!should_notify_update("   ", None, None));
        assert!(!should_notify_update("0.2.2", Some("0.2.2"), None));
        assert!(should_notify_update("0.2.3", Some("0.2.2"), None));
        assert!(!should_notify_update("0.2.2", None, Some("0.2.2")));
        assert!(should_notify_update("0.2.3", None, Some("0.2.2")));
    }

    #[test]
    fn parses_just_updated_marker_json_and_plain_text() {
        let json = "{\"version\":\"0.2.3\",\"notes\":\"### 新增功能\\n- 演示\",\"pubDate\":\"2026-12-28T12:00:00Z\"}";
        let parsed = parse_just_updated_marker(json).expect("json marker");
        assert_eq!(parsed.version, "0.2.3");
        assert_eq!(parsed.notes.as_deref(), Some("### 新增功能\n- 演示"));
        assert_eq!(parsed.pub_date.as_deref(), Some("2026-12-28T12:00:00Z"));

        let plain = parse_just_updated_marker(" 0.2.3 \n").expect("plain marker");
        assert_eq!(plain.version, "0.2.3");
        assert!(plain.notes.is_none());
        assert!(plain.pub_date.is_none());

        assert!(parse_just_updated_marker("   ").is_none());
    }
}
