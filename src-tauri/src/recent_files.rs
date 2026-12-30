use serde::Serialize;
use std::collections::HashSet;
use std::os::windows::fs::MetadataExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::UI::Shell::{
    FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, SHGetKnownFolderPath, KF_FLAG_DEFAULT,
};

const CACHE_TTL_SECS: u64 = 15;
const MIN_REFRESH_COOLDOWN_MS: u128 = 2500;
const MAX_SCAN_COLLECT_PER_DIR: usize = 4000;
const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
const FILE_ATTRIBUTE_OFFLINE: u32 = 0x1000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentFileEntry {
    pub name: String,
    pub path: String,
    pub folder: bool,
    pub source: String, // "recent" | "desktop" | "documents" | "downloads"
    pub modified_ms: u64,
    pub ext: String,
}

#[derive(Default)]
struct RecentCache {
    items: Vec<RecentFileEntry>,
    loaded_at: Option<Instant>,
    gen: u64,
}

#[derive(Default)]
pub struct RecentFilesState {
    cache: Mutex<RecentCache>,
    next_gen: AtomicU64,
}

fn is_transient_recent_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty() || lower.starts_with("~$") || lower.starts_with(".~") || lower.starts_with('.')
    {
        return true;
    }
    const BLOCKED_EXTS: &[&str] = &[
        ".dmp",
        ".bak",
        ".tmp",
        ".crdownload",
        ".partial",
        ".opdownload",
        ".download",
        ".part",
        ".msi",
        ".msix",
        ".msp",
        ".exe",
        ".appx",
        ".msixbundle",
        ".appxbundle",
    ];
    BLOCKED_EXTS.iter().any(|ext| lower.ends_with(ext))
}

fn is_supported_local_document(name: &str) -> bool {
    if name.starts_with(['.', '~']) {
        return false;
    }
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    if stem.is_empty() {
        return false;
    }
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "pdf"
            | "doc"
            | "docx"
            | "xlsx"
            | "xls"
            | "ppt"
            | "pptx"
            | "txt"
            | "md"
            | "csv"
            | "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "gif"
            | "svg"
            | "mp4"
            | "mov"
            | "mp3"
            | "wav"
            | "zip"
            | "rar"
            | "7z"
            | "json"
            | "toml"
            | "yaml"
            | "yml"
            | "rs"
            | "ts"
            | "tsx"
            | "js"
            | "py"
    )
}

fn looks_like_file(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(stem, ext)| {
        !stem.is_empty()
            && (1..=8).contains(&ext.len())
            && ext.chars().all(|c| c.is_ascii_alphanumeric())
    })
}

fn file_ext_lower(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((stem, ext))
            if !stem.is_empty()
                && (1..=8).contains(&ext.len())
                && ext.chars().all(|c| c.is_ascii_alphanumeric()) =>
        {
            format!(".{}", ext.to_ascii_lowercase())
        }
        _ => String::new(),
    }
}

fn modified_epoch_ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_unsafe_attrs(attrs: u32, block_reparse: bool) -> bool {
    let mut mask = FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM | FILE_ATTRIBUTE_OFFLINE;
    if block_reparse {
        mask |= FILE_ATTRIBUTE_REPARSE_POINT;
    }
    (attrs & mask) != 0
}

fn known_folder_path(folder_id: &windows::core::GUID) -> Option<PathBuf> {
    unsafe {
        let ptr = SHGetKnownFolderPath(folder_id, KF_FLAG_DEFAULT, None).ok()?;
        if ptr.is_null() {
            return None;
        }
        let res = ptr.to_string().ok().filter(|s| !s.is_empty()).map(PathBuf::from);
        CoTaskMemFree(Some(ptr.0 as *const _));
        res
    }
}

fn resolve_known_dirs() -> Vec<(PathBuf, &'static str)> {
    let fallback_root = std::env::var_os("USERPROFILE").map(PathBuf::from);
    let specs: [(&windows::core::GUID, &str, &'static str); 3] = [
        (&FOLDERID_Desktop, "Desktop", "desktop"),
        (&FOLDERID_Documents, "Documents", "documents"),
        (&FOLDERID_Downloads, "Downloads", "downloads"),
    ];
    let mut out = Vec::with_capacity(3);
    let mut seen = HashSet::<String>::new();
    for (guid, fallback_name, tag) in specs {
        let resolved = known_folder_path(guid)
            .or_else(|| fallback_root.as_ref().map(|r| r.join(fallback_name)));
        if let Some(dir) = resolved {
            let norm = dir.to_string_lossy().to_ascii_lowercase();
            if seen.insert(norm) {
                out.push((dir, tag));
            }
        }
    }
    out
}

pub fn scan_recent_files() -> Vec<RecentFileEntry> {
    let mut entries: Vec<RecentFileEntry> = Vec::new();

    if let Some(appdata) = std::env::var_os("APPDATA") {
        let recent_dir = PathBuf::from(appdata).join(r"Microsoft\Windows\Recent");
        if let Ok(rd) = std::fs::read_dir(recent_dir) {
            let mut recent_items = Vec::new();
            for item in rd.flatten() {
                let p = item.path();
                if !p.extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk")) {
                    continue;
                }
                let Some(name) = p.file_stem().map(|s| s.to_string_lossy().into_owned()) else {
                    continue;
                };
                if is_transient_recent_name(&name) {
                    continue;
                }
                // Use symlink_metadata so we never traverse reparse points / offline cloud stubs
                let Ok(meta) = std::fs::symlink_metadata(&p) else {
                    continue;
                };
                if is_unsafe_attrs(meta.file_attributes(), true) {
                    continue;
                }
                let Ok(modified) = meta.modified() else {
                    continue;
                };
                let folder = !looks_like_file(&name);
                let ext = if folder {
                    String::new()
                } else {
                    file_ext_lower(&name)
                };
                recent_items.push(RecentFileEntry {
                    name,
                    path: p.to_string_lossy().into_owned(),
                    folder,
                    source: "recent".to_string(),
                    modified_ms: modified_epoch_ms(modified),
                    ext,
                });
                if recent_items.len() >= MAX_SCAN_COLLECT_PER_DIR {
                    break;
                }
            }
            recent_items.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
            recent_items.truncate(200);
            entries.extend(recent_items);
        }
    }

    for (dir, source_tag) in resolve_known_dirs() {
        let Ok(rd) = std::fs::read_dir(dir) else {
            continue;
        };
        let mut local = Vec::new();
        for item in rd.flatten() {
            let name = item.file_name().to_string_lossy().into_owned();
            if !is_supported_local_document(&name) {
                continue;
            }
            let p = item.path();
            // Never dereference symlinks/junctions or trigger offline network/cloud reads
            let Ok(meta) = std::fs::symlink_metadata(&p) else {
                continue;
            };
            if !meta.is_file() || is_unsafe_attrs(meta.file_attributes(), true) {
                continue;
            }
            let Ok(modified) = meta.modified() else {
                continue;
            };
            let ext = file_ext_lower(&name);
            local.push(RecentFileEntry {
                name,
                path: p.to_string_lossy().into_owned(),
                folder: false,
                source: source_tag.to_string(),
                modified_ms: modified_epoch_ms(modified),
                ext,
            });
            if local.len() >= MAX_SCAN_COLLECT_PER_DIR {
                break;
            }
        }
        local.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
        local.truncate(80);
        entries.extend(local);
    }

    entries.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    let mut seen_names = HashSet::new();
    let mut deduped = Vec::with_capacity(entries.len().min(250));
    for item in entries {
        let key = item.name.to_lowercase();
        if seen_names.insert(key) {
            deduped.push(item);
            if deduped.len() >= 250 {
                break;
            }
        }
    }
    deduped
}

pub fn get_cached_or_scan(state: &RecentFilesState, refresh: bool) -> Vec<RecentFileEntry> {
    if let Ok(guard) = state.cache.lock() {
        if let Some(loaded_at) = guard.loaded_at {
            let elapsed = loaded_at.elapsed();
            if (!refresh && elapsed.as_secs() < CACHE_TTL_SECS)
                || (refresh && elapsed.as_millis() < MIN_REFRESH_COOLDOWN_MS)
            {
                return guard.items.clone();
            }
        }
    }
    let gen = state.next_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let fresh = scan_recent_files();
    if let Ok(mut guard) = state.cache.lock() {
        if gen >= guard.gen {
            guard.items = fresh.clone();
            guard.loaded_at = Some(Instant::now());
            guard.gen = gen;
            return fresh;
        }
        return guard.items.clone();
    }
    fresh
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_transient_and_installer_files() {
        for bad in [
            "~$report.docx",
            ".~lock.pdf",
            "setup.exe",
            "installer.msi",
            "patch.msp",
            "partial.crdownload",
            "download.part",
            "notes.tmp",
            "dump.dmp",
            ".hidden.txt",
        ] {
            assert!(is_transient_recent_name(bad), "should block {bad}");
        }
        for good in ["季度报告.docx", "架构说明.pdf", "截图.png", "项目源码"] {
            assert!(!is_transient_recent_name(good), "should allow {good}");
        }
    }

    #[test]
    fn accepts_common_local_documents() {
        assert!(is_supported_local_document("说明.pdf"));
        assert!(is_supported_local_document("周报.DOCX"));
        assert!(is_supported_local_document("image.webp"));
        assert!(!is_supported_local_document("~$temp.docx"));
        assert!(!is_supported_local_document("setup.exe"));
        assert!(!is_supported_local_document("shortcut.lnk"));
        assert!(!is_supported_local_document("archive.tmp"));
    }

    #[test]
    fn detects_file_extensions_and_unsafe_attributes() {
        assert!(looks_like_file("readme.markdown"));
        assert_eq!(file_ext_lower("README.MARKDOWN"), ".markdown");
        assert!(looks_like_file("report.pdf"));
        assert!(!looks_like_file("项目源码"));
        assert!(!looks_like_file(".gitignore"));
        assert!(is_unsafe_attrs(FILE_ATTRIBUTE_REPARSE_POINT, true));
        assert!(is_unsafe_attrs(FILE_ATTRIBUTE_OFFLINE, true));
        assert!(is_unsafe_attrs(FILE_ATTRIBUTE_HIDDEN, true));
        assert!(!is_unsafe_attrs(0x20, true));
    }
}
