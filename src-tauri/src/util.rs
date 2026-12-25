use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::Write;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use windows::core::PCWSTR;
use windows::Win32::Storage::FileSystem::{
    MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
};

pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[inline]
pub fn strip_utf8_bom(s: &str) -> &str {
    s.strip_prefix('\u{feff}').unwrap_or(s)
}

#[inline]
pub fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(Some(0)).collect()
}

/// Convert Unix epoch seconds to `(YYYYMMDD-HHMMSS, YYYY-MM-DDTHH:MM:SSZ)` UTC strings.
pub fn format_utc_stamp(epoch_secs: u64) -> (String, String) {
    let days = (epoch_secs / 86_400) as i64;
    let rem = epoch_secs % 86_400;
    let hour = rem / 3_600;
    let min = (rem % 3_600) / 60;
    let sec = rem % 60;

    // Howard Hinnant's civil_from_days algorithm
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    let compact = format!("{year:04}{m:02}{d:02}-{hour:02}{min:02}{sec:02}");
    let iso = format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}Z");
    (compact, iso)
}

/// Atomically write bytes to `path` using a unique temp file and Win32 `MoveFileExW`.
/// Never removes the target file before the replacement succeeds.
pub fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败：{e}"))?;
        }
    }

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("kite-file");
    let pid = std::process::id();
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = path.with_file_name(format!("{file_name}.{pid}.{seq}.tmp"));

    let write_res = (|| -> std::io::Result<()> {
        let mut f = File::create(&tmp_path)?;
        f.write_all(bytes)?;
        let _ = f.sync_all();
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("写入临时文件失败：{e}"));
    }

    let src_w = to_wide_null(&tmp_path.to_string_lossy());
    let dst_w = to_wide_null(&path.to_string_lossy());
    let move_res = unsafe {
        MoveFileExW(
            PCWSTR(src_w.as_ptr()),
            PCWSTR(dst_w.as_ptr()),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if let Err(e) = move_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("原子替换目标文件失败：{e}"));
    }
    Ok(())
}

#[inline]
pub fn atomic_write_str(path: &Path, content: &str) -> Result<(), String> {
    atomic_write_bytes(path, content.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_utf8_bom_removes_leading_bom_only() {
        assert_eq!(strip_utf8_bom("\u{feff}{\"a\":1}"), "{\"a\":1}");
        assert_eq!(strip_utf8_bom("{\"a\":1}"), "{\"a\":1}");
        assert_eq!(strip_utf8_bom("\u{feff}\u{feff}x"), "\u{feff}x");
    }

    #[test]
    fn format_utc_stamp_formats_epoch_and_known_date() {
        assert_eq!(
            format_utc_stamp(0),
            ("19700101-000000".into(), "1970-01-01T00:00:00Z".into())
        );
        // 2026-12-23T16:00:00Z
        let (compact, iso) = format_utc_stamp(1_798_041_600);
        assert_eq!(compact, "20261223-160000");
        assert_eq!(iso, "2026-12-23T16:00:00Z");
    }

    #[test]
    fn atomic_write_str_creates_and_replaces_without_leftover_tmp() {
        let dir = std::env::temp_dir().join(format!("kite-util-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let target = dir.join("sample.json");

        atomic_write_str(&target, "{\"v\":1}").expect("first write");
        assert_eq!(fs::read_to_string(&target).unwrap(), "{\"v\":1}");

        atomic_write_str(&target, "{\"v\":2}").expect("replace write");
        assert_eq!(fs::read_to_string(&target).unwrap(), "{\"v\":2}");

        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
