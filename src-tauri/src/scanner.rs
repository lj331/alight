use crate::logger;
use crate::util::to_wide_null;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::Serialize;
use std::collections::HashSet;
use std::mem::size_of;
use std::path::{Path, PathBuf};
use std::time::Instant;
use windows::core::{Interface, HRESULT, PCWSTR};
use windows::Win32::Foundation::{ERROR_CANCELLED, GlobalFree, HANDLE};
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, DIB_RGB_COLORS,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ,
};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
};
use windows::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE,
};
use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
use windows::Win32::UI::Shell::{
    ExtractIconExW, FileOpenDialog, FileSaveDialog, IFileOpenDialog, IFileSaveDialog, IShellLinkW,
    SHGetFileInfoW, ShellExecuteW, ShellLink, FILEOPENDIALOGOPTIONS, FOS_FILEMUSTEXIST,
    FOS_NODEREFERENCELINKS, FOS_OVERWRITEPROMPT, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SHFILEINFOW,
    SHGFI_ICON, SHGFI_LARGEICON, SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO, SW_SHOWNORMAL};

const CF_UNICODETEXT_ID: u32 = 13;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppEntry {
    pub id: String,
    pub name: String,
    pub path: String,
    pub source: String, // "user" | "common"
    pub icon_data_url: Option<String>,
    #[serde(default)]
    pub icon_is_monochrome: bool,
}

fn is_filtered_name(name_lower: &str) -> bool {
    const BLOCKED: &[&str] = &[
        "uninstall",
        "uninst",
        "remove ",
        "卸载",
        "帮助",
        "readme",
        "documentation",
        "license",
        "changelog",
        "release notes",
        "website",
        "visit ",
        "用户手册",
        "更新日志",
        // Windows administrative / diagnostic clutter
        "administrative tools",
        "windows administrative",
        "管理工具",
        "narrator",
        "magnifier",
        "on-screen keyboard",
        "live captions",
        "voice access",
        "steps recorder",
        "character map",
        "odbc data sources",
        "iscsi initiator",
        "recovery drive",
        "defragment",
        "disk cleanup",
        "component services",
        "computer management",
        "event viewer",
        "performance monitor",
        "resource monitor",
        "system configuration",
        "system information",
        "task scheduler",
        "windows defender firewall",
        "windows memory diagnostic",
        "speech recognition",
    ];
    BLOCKED.iter().any(|kw| name_lower.contains(kw))
}

fn collect_lnk_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_lnk_files(&path, out);
        } else if path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("lnk"))
            .unwrap_or(false)
        {
            out.push(path);
        }
    }
}

fn expand_env_vars(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after_start = &rest[start + 1..];
        if let Some(end) = after_start.find('%') {
            let var_name = &after_start[..end];
            if !var_name.is_empty() {
                if let Ok(val) = std::env::var(var_name) {
                    out.push_str(&val);
                    rest = &after_start[end + 1..];
                    continue;
                }
            }
            out.push('%');
            out.push_str(var_name);
            out.push('%');
            rest = &after_start[end + 1..];
        } else {
            out.push('%');
            rest = after_start;
        }
    }
    out.push_str(rest);
    out
}

/// Resolves a `.lnk` file to its target executable or icon resource so we extract clean icons without shortcut arrows.
fn resolve_lnk_icon_or_target(lnk_path: &Path) -> Option<(PathBuf, i32)> {
    let wide = to_wide_null(&lnk_path.to_string_lossy());
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let persist: IPersistFile = link.cast().ok()?;
        persist.Load(PCWSTR(wide.as_ptr()), STGM_READ).ok()?;

        // Check custom icon location first if it points to an existing file
        let mut icon_buf = [0u16; 1024];
        let mut icon_idx = 0i32;
        if link.GetIconLocation(&mut icon_buf, &mut icon_idx).is_ok() {
            let len = icon_buf.iter().position(|&c| c == 0).unwrap_or(icon_buf.len());
            if len > 0 {
                let icon_str = expand_env_vars(&String::from_utf16_lossy(&icon_buf[..len]));
                let p = PathBuf::from(icon_str);
                if p.exists()
                    && p.extension()
                        .and_then(|e| e.to_str())
                        .map(|e| {
                            e.eq_ignore_ascii_case("exe")
                                || e.eq_ignore_ascii_case("ico")
                                || e.eq_ignore_ascii_case("dll")
                        })
                        .unwrap_or(false)
                {
                    return Some((p, icon_idx));
                }
            }
        }

        let mut target_buf = [0u16; 1024];
        if link.GetPath(&mut target_buf, std::ptr::null_mut(), 0).is_ok() {
            let len = target_buf
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(target_buf.len());
            if len > 0 {
                let target_str = expand_env_vars(&String::from_utf16_lossy(&target_buf[..len]));
                let p = PathBuf::from(target_str);
                if p.exists() {
                    return Some((p, 0));
                }
            }
        }
        None
    }
}

/// Resolves a `.lnk` shortcut's actual filesystem target path (initializes COM if needed).
pub fn resolve_lnk_target(path: &Path) -> Option<PathBuf> {
    let wide = to_wide_null(&path.to_string_lossy());
    unsafe {
        let com_ok = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let res = (|| -> Option<PathBuf> {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
            let persist: IPersistFile = link.cast().ok()?;
            persist.Load(PCWSTR(wide.as_ptr()), STGM_READ).ok()?;
            let mut target_buf = [0u16; 1024];
            if link.GetPath(&mut target_buf, std::ptr::null_mut(), 0).is_ok() {
                let len = target_buf
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(target_buf.len());
                if len > 0 {
                    let target_str = expand_env_vars(&String::from_utf16_lossy(&target_buf[..len]));
                    let p = PathBuf::from(target_str);
                    if p.exists() {
                        return Some(p);
                    }
                }
            }
            None
        })();
        if com_ok {
            CoUninitialize();
        }
        res
    }
}

const ICON_NORMALIZE_SIZE: usize = 48;

/// Trims transparent padding, optically balances silhouette mass density, and
/// detects pure-white monochrome glyphs so light themes can invert them cleanly.
pub(crate) fn normalize_icon_rgba(src: &[u8], w: usize, h: usize) -> (Vec<u8>, u32, u32, bool) {
    let Some(expected_len) = w.checked_mul(h).and_then(|n| n.checked_mul(4)) else {
        return (src.to_vec(), w as u32, h as u32, false);
    };
    if w == 0 || h == 0 || src.len() < expected_len {
        return (src.to_vec(), w as u32, h as u32, false);
    }

    let mut left = w;
    let mut top = h;
    let mut right = 0usize;
    let mut bottom = 0usize;
    let mut mass = 0u64;
    let mut mono_samples = 0usize;
    let mut is_white_mono = true;

    for y in 0..h {
        for x in 0..w {
            let idx = (y * w + x) * 4;
            let r = src[idx];
            let g = src[idx + 1];
            let b = src[idx + 2];
            let a = src[idx + 3];
            if a >= 16 {
                left = left.min(x);
                top = top.min(y);
                right = right.max(x + 1);
                bottom = bottom.max(y + 1);
                mass += u64::from(a);
            }
            if a >= 160 {
                mono_samples += 1;
                let max_c = r.max(g).max(b);
                let min_c = r.min(g).min(b);
                if min_c < 225 || max_c - min_c > 22 {
                    is_white_mono = false;
                }
            }
        }
    }

    if mass == 0 || right <= left || bottom <= top {
        return (src.to_vec(), w as u32, h as u32, false);
    }
    let is_monochrome = is_white_mono && mono_samples >= 8;

    let side = (right - left).max(bottom - top) as f32;
    let density = (mass as f32 / 255.0).sqrt() / side;
    let ratio = (0.84 / (0.42 + 0.58 * density)).clamp(0.72, 0.96);

    let out = ICON_NORMALIZE_SIZE;
    let scale = (out as f32 * ratio) / side;
    let center_src_x = (left + right) as f32 * 0.5;
    let center_src_y = (top + bottom) as f32 * 0.5;
    let center_dst = out as f32 * 0.5;

    let sample_pm = |sx: i32, sy: i32| -> [f32; 4] {
        if sx < 0 || sy < 0 || sx >= w as i32 || sy >= h as i32 {
            return [0.0; 4];
        }
        let idx = (sy as usize * w + sx as usize) * 4;
        let a = src[idx + 3] as f32 / 255.0;
        [
            src[idx] as f32 * a,
            src[idx + 1] as f32 * a,
            src[idx + 2] as f32 * a,
            a,
        ]
    };

    let mut dst = vec![0u8; out * out * 4];
    for dy in 0..out {
        for dx in 0..out {
            let sx = center_src_x + ((dx as f32 + 0.5) - center_dst) / scale - 0.5;
            let sy = center_src_y + ((dy as f32 + 0.5) - center_dst) / scale - 0.5;
            let x0 = sx.floor() as i32;
            let y0 = sy.floor() as i32;
            let fx = sx - x0 as f32;
            let fy = sy - y0 as f32;

            let p00 = sample_pm(x0, y0);
            let p10 = sample_pm(x0 + 1, y0);
            let p01 = sample_pm(x0, y0 + 1);
            let p11 = sample_pm(x0 + 1, y0 + 1);

            let mut out_pm = [0.0f32; 4];
            for c in 0..4 {
                let top_v = p00[c] * (1.0 - fx) + p10[c] * fx;
                let bot_v = p01[c] * (1.0 - fx) + p11[c] * fx;
                out_pm[c] = top_v * (1.0 - fy) + bot_v * fy;
            }

            let out_idx = (dy * out + dx) * 4;
            let a = out_pm[3].clamp(0.0, 1.0);
            if a > 0.001 {
                dst[out_idx] = (out_pm[0] / a).round().clamp(0.0, 255.0) as u8;
                dst[out_idx + 1] = (out_pm[1] / a).round().clamp(0.0, 255.0) as u8;
                dst[out_idx + 2] = (out_pm[2] / a).round().clamp(0.0, 255.0) as u8;
                dst[out_idx + 3] = (a * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
    }

    (dst, out as u32, out as u32, is_monochrome)
}

unsafe fn hicon_to_png_data_url(hicon: HICON) -> Option<(String, bool)> {
    let mut info = ICONINFO::default();
    if GetIconInfo(hicon, &mut info).is_err() {
        let _ = DestroyIcon(hicon);
        return None;
    }

    let mut png_res = None;
    if !info.hbmColor.is_invalid() {
        let mut bm = BITMAP::default();
        let got = GetObjectW(
            info.hbmColor,
            size_of::<BITMAP>() as i32,
            Some(&mut bm as *mut _ as *mut _),
        );
        if got > 0 && bm.bmWidth > 0 && bm.bmHeight > 0 && bm.bmWidth <= 256 && bm.bmHeight <= 256 {
            let width = bm.bmWidth as usize;
            let height = bm.bmHeight as usize;
            let mut bi = BITMAPINFO::default();
            bi.bmiHeader = BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: bm.bmWidth,
                biHeight: -bm.bmHeight,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            };
            let mut buf = vec![0u8; width * height * 4];
            let hdc = GetDC(None);
            let lines = GetDIBits(
                hdc,
                info.hbmColor,
                0,
                height as u32,
                Some(buf.as_mut_ptr() as *mut _),
                &mut bi,
                DIB_RGB_COLORS,
            );

            if lines > 0 {
                let any_alpha = buf.chunks_exact(4).any(|p| p[3] != 0);
                let mut mask_buf: Option<Vec<u8>> = None;
                if !any_alpha && !info.hbmMask.is_invalid() {
                    let mut mb = vec![0u8; width * height * 4];
                    let mlines = GetDIBits(
                        hdc,
                        info.hbmMask,
                        0,
                        height as u32,
                        Some(mb.as_mut_ptr() as *mut _),
                        &mut bi,
                        DIB_RGB_COLORS,
                    );
                    if mlines > 0 {
                        mask_buf = Some(mb);
                    }
                }
                let _ = ReleaseDC(None, hdc);

                for (i, px) in buf.chunks_exact_mut(4).enumerate() {
                    px.swap(0, 2);
                    if !any_alpha {
                        if let Some(ref mb) = mask_buf {
                            let off = i * 4;
                            let is_white = mb[off] > 127 && mb[off + 1] > 127 && mb[off + 2] > 127;
                            px[3] = if is_white { 0 } else { 255 };
                        } else {
                            px[3] = 255;
                        }
                    }
                }

                let (norm_buf, out_w, out_h, is_mono) = normalize_icon_rgba(&buf, width, height);

                let mut encoded = Vec::new();
                let write_ok = {
                    let mut encoder = png::Encoder::new(&mut encoded, out_w, out_h);
                    encoder.set_color(png::ColorType::Rgba);
                    encoder.set_depth(png::BitDepth::Eight);
                    match encoder.write_header() {
                        Ok(mut writer) => writer.write_image_data(&norm_buf).is_ok(),
                        Err(_) => false,
                    }
                };
                if write_ok {
                    png_res = Some((
                        format!("data:image/png;base64,{}", BASE64.encode(&encoded)),
                        is_mono,
                    ));
                }
            } else {
                let _ = ReleaseDC(None, hdc);
            }
        }
    }

    if !info.hbmColor.is_invalid() {
        let _ = DeleteObject(info.hbmColor);
    }
    if !info.hbmMask.is_invalid() {
        let _ = DeleteObject(info.hbmMask);
    }
    let _ = DestroyIcon(hicon);

    png_res
}

fn extract_icon_from_path_index(path: &Path, icon_idx: i32) -> Option<(String, bool)> {
    let wide = to_wide_null(&path.to_string_lossy());
    unsafe {
        let mut large_icon = HICON::default();
        let extracted = ExtractIconExW(
            PCWSTR(wide.as_ptr()),
            icon_idx,
            Some(&mut large_icon),
            None,
            1,
        );
        if extracted > 0 && !large_icon.is_invalid() {
            return hicon_to_png_data_url(large_icon);
        }
    }
    None
}

fn extract_icon_from_path(path: &Path) -> Option<(String, bool)> {
    let wide = to_wide_null(&path.to_string_lossy());
    unsafe {
        let mut shfi = SHFILEINFOW::default();
        let res = SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL,
            Some(&mut shfi),
            size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        );
        if res == 0 || shfi.hIcon.is_invalid() {
            return None;
        }
        hicon_to_png_data_url(shfi.hIcon)
    }
}

fn extract_icon_data_url(lnk_path: &Path) -> Option<(String, bool)> {
    // Prefer resolved target (.exe / .ico / .dll) to avoid Windows shortcut overlay arrow
    if let Some((target, icon_idx)) = resolve_lnk_icon_or_target(lnk_path) {
        let is_dll = target
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("dll"))
            .unwrap_or(false);
        if icon_idx != 0 || is_dll {
            if let Some(res) = extract_icon_from_path_index(&target, icon_idx) {
                return Some(res);
            }
        }
        if let Some(res) = extract_icon_from_path(&target) {
            return Some(res);
        }
    }
    extract_icon_from_path(lnk_path)
}

pub fn extract_exe_icon_data_url(path: &Path) -> Option<String> {
    if !path.exists() {
        return None;
    }
    // ExtractIconExW returns None when an exe has no embedded icon resource,
    // avoiding Windows' generic white-window placeholder icon from SHGetFileInfoW.
    extract_icon_from_path_index(path, 0).map(|(url, _)| url)
}

fn open_file_dialog(
    title_text: &str,
    extra_opts: FILEOPENDIALOGOPTIONS,
    filters: &[(&str, &str)],
    kind_label: &str,
) -> Result<Option<String>, String> {
    unsafe {
        let com_ok = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let res = (|| -> Result<Option<String>, String> {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("初始化{kind_label}选择对话框失败：{e}"))?;

            let title = to_wide_null(title_text);
            let _ = dialog.SetTitle(PCWSTR(title.as_ptr()));

            let opts = dialog
                .GetOptions()
                .map_err(|e| format!("获取{kind_label}对话框选项失败：{e}"))?;
            dialog
                .SetOptions(opts | extra_opts)
                .map_err(|e| format!("设置{kind_label}对话框选项失败：{e}"))?;

            let wide_filters: Vec<(Vec<u16>, Vec<u16>)> = filters
                .iter()
                .map(|(name, spec)| (to_wide_null(name), to_wide_null(spec)))
                .collect();
            if !wide_filters.is_empty() {
                let specs: Vec<COMDLG_FILTERSPEC> = wide_filters
                    .iter()
                    .map(|(name, spec)| COMDLG_FILTERSPEC {
                        pszName: PCWSTR(name.as_ptr()),
                        pszSpec: PCWSTR(spec.as_ptr()),
                    })
                    .collect();
                let _ = dialog.SetFileTypes(&specs);
                let _ = dialog.SetFileTypeIndex(1);
            }

            match dialog.Show(None) {
                Ok(()) => {}
                Err(e) if e.code() == HRESULT::from_win32(ERROR_CANCELLED.0) => {
                    return Ok(None);
                }
                Err(e) => return Err(format!("打开{kind_label}选择对话框失败：{e}")),
            }

            let item = dialog
                .GetResult()
                .map_err(|e| format!("读取所选{kind_label}失败：{e}"))?;
            let pwstr = item
                .GetDisplayName(SIGDN_FILESYSPATH)
                .map_err(|e| format!("读取{kind_label}路径失败：{e}"))?;
            let path = pwstr
                .to_string()
                .map_err(|e| format!("解码{kind_label}路径失败：{e}"))?;
            CoTaskMemFree(Some(pwstr.0 as *const _));

            let trimmed = path.trim().to_string();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(trimmed))
            }
        })();

        if com_ok {
            CoUninitialize();
        }
        res
    }
}

pub fn pick_local_executable() -> Result<Option<String>, String> {
    open_file_dialog(
        "选择可执行文件或快捷方式",
        FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST | FOS_NODEREFERENCELINKS,
        &[
            ("可执行文件 / 快捷方式 (*.exe;*.lnk;*.bat;*.cmd)", "*.exe;*.lnk;*.bat;*.cmd"),
            ("所有文件 (*.*)", "*.*"),
        ],
        "文件",
    )
}

pub fn pick_local_folder() -> Result<Option<String>, String> {
    open_file_dialog(
        "选择备份同步目录",
        FOS_PICKFOLDERS | FOS_PATHMUSTEXIST,
        &[],
        "目录",
    )
}

pub fn pick_open_kitepack() -> Result<Option<String>, String> {
    open_file_dialog(
        "选择 Alight 备份包 (.alightpack / settings.json)",
        FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST,
        &[
            ("Alight 备份包 (*.alightpack;*.json)", "*.alightpack;*.json"),
            ("所有文件 (*.*)", "*.*"),
        ],
        "文件",
    )
}

pub fn pick_local_vhdx() -> Result<Option<String>, String> {
    open_file_dialog(
        "选择已有 BitLocker 虚拟盘 (.vhdx)",
        FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST,
        &[("BitLocker 虚拟盘 (*.vhdx)", "*.vhdx")],
        "虚拟盘文件",
    )
}

pub fn pick_save_kitepack(default_name: &str) -> Result<Option<String>, String> {
    unsafe {
        let com_ok = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let res = (|| -> Result<Option<String>, String> {
            let dialog: IFileSaveDialog =
                CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("初始化保存对话框失败：{e}"))?;

            let title = to_wide_null("导出 Alight 备份包 (.alightpack)");
            let _ = dialog.SetTitle(PCWSTR(title.as_ptr()));

            let opts = dialog
                .GetOptions()
                .map_err(|e| format!("获取保存对话框选项失败：{e}"))?;
            dialog
                .SetOptions(opts | FOS_OVERWRITEPROMPT | FOS_PATHMUSTEXIST)
                .map_err(|e| format!("设置保存对话框选项失败：{e}"))?;

            let name_pack = to_wide_null("Alight 备份包 (*.alightpack)");
            let spec_pack = to_wide_null("*.alightpack");
            let filters = [COMDLG_FILTERSPEC {
                pszName: PCWSTR(name_pack.as_ptr()),
                pszSpec: PCWSTR(spec_pack.as_ptr()),
            }];
            let _ = dialog.SetFileTypes(&filters);
            let _ = dialog.SetFileTypeIndex(1);

            let def_ext = to_wide_null("alightpack");
            let _ = dialog.SetDefaultExtension(PCWSTR(def_ext.as_ptr()));
            let def_name = to_wide_null(default_name);
            let _ = dialog.SetFileName(PCWSTR(def_name.as_ptr()));

            match dialog.Show(None) {
                Ok(()) => {}
                Err(e) if e.code() == HRESULT::from_win32(ERROR_CANCELLED.0) => {
                    return Ok(None);
                }
                Err(e) => return Err(format!("打开保存对话框失败：{e}")),
            }

            let item = dialog
                .GetResult()
                .map_err(|e| format!("读取保存路径失败：{e}"))?;
            let pwstr = item
                .GetDisplayName(SIGDN_FILESYSPATH)
                .map_err(|e| format!("读取文件路径失败：{e}"))?;
            let path = pwstr
                .to_string()
                .map_err(|e| format!("解码文件路径失败：{e}"))?;
            CoTaskMemFree(Some(pwstr.0 as *const _));

            let trimmed = path.trim().to_string();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(trimmed))
            }
        })();

        if com_ok {
            CoUninitialize();
        }
        res
    }
}

/// Scans ONLY user and common Start Menu Programs folders (never full-disk crawl).
pub fn scan_start_menu_apps_with_dirs(extra_dirs: &[String]) -> Vec<AppEntry> {
    let started = Instant::now();
    let mut roots: Vec<(PathBuf, &str)> = Vec::new();
    if let Ok(appdata) = std::env::var("APPDATA") {
        roots.push((
            PathBuf::from(appdata)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
            "user",
        ));
    }
    if let Ok(programdata) = std::env::var("ProgramData") {
        roots.push((
            PathBuf::from(programdata)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
            "common",
        ));
    }
    for extra in extra_dirs {
        let trimmed = extra.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_dir() {
                roots.push((p, "custom"));
            }
        }
    }

    let mut seen_names = HashSet::new();
    let mut apps = Vec::new();

    let com_ok = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok() };

    for (root, source) in roots {
        let mut files = Vec::new();
        collect_lnk_files(&root, &mut files);
        for file in files {
            let Some(stem) = file.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let name = stem.trim().to_string();
            if name.is_empty() {
                continue;
            }
            let lower = name.to_lowercase();
            if is_filtered_name(&lower) {
                continue;
            }
            if !seen_names.insert(lower) {
                continue;
            }
            let path_str = file.to_string_lossy().to_string();
            let id = format!("{source}:{}", path_str.to_lowercase());
            let (icon_data_url, icon_is_monochrome) = match extract_icon_data_url(&file) {
                Some((url, mono)) => (Some(url), mono),
                None => (None, false),
            };
            apps.push(AppEntry {
                id,
                name,
                path: path_str,
                source: source.to_string(),
                icon_data_url,
                icon_is_monochrome,
            });
        }
    }

    if com_ok {
        unsafe {
            CoUninitialize();
        }
    }

    apps.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    logger::info(
        "scanner",
        &format!(
            "scanned {} apps in {}ms",
            apps.len(),
            started.elapsed().as_millis()
        ),
    );
    apps
}

pub fn launch_lnk_path(path: &str) -> Result<(), String> {
    if !Path::new(path).exists() {
        logger::warn("scanner", &format!("launch target missing: {path}"));
        return Err("未找到目标快捷方式文件。".into());
    }
    let wide_path = to_wide_null(path);
    let wide_open = to_wide_null("open");
    let ret = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(wide_open.as_ptr()),
            PCWSTR(wide_path.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if (ret.0 as isize) <= 32 {
        let msg = format!("启动应用失败（错误码 {}）。", ret.0 as isize);
        logger::error("scanner", &format!("{msg} path={path}"));
        return Err(msg);
    }
    logger::info("scanner", &format!("launched: {path}"));
    Ok(())
}

pub fn open_http_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err("仅允许打开 http:// 或 https:// 网址。".into());
    }
    let wide_url = to_wide_null(trimmed);
    let wide_open = to_wide_null("open");
    let ret = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(wide_open.as_ptr()),
            PCWSTR(wide_url.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if (ret.0 as isize) <= 32 {
        let msg = format!("打开浏览器失败（错误码 {}）。", ret.0 as isize);
        logger::error("scanner", &format!("{msg} url={trimmed}"));
        return Err(msg);
    }
    logger::info("scanner", &format!("opened url: {trimmed}"));
    Ok(())
}

pub(crate) fn is_valid_ms_settings_uri(uri: &str) -> bool {
    let trimmed = uri.trim();
    let Some(rest) = trimmed.strip_prefix("ms-settings:") else {
        return false;
    };
    !rest.is_empty()
        && rest
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'+' | b':' | b'/'))
}

pub fn open_ms_settings(uri: &str) -> Result<(), String> {
    let trimmed = uri.trim();
    if !is_valid_ms_settings_uri(trimmed) {
        return Err("设置页面地址格式无效。".into());
    }
    let wide_uri = to_wide_null(trimmed);
    let wide_open = to_wide_null("open");
    let ret = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(wide_open.as_ptr()),
            PCWSTR(wide_uri.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if (ret.0 as isize) <= 32 {
        let msg = format!("打开系统设置失败（错误码 {}）。", ret.0 as isize);
        logger::error("scanner", &format!("{msg} uri={trimmed}"));
        return Err(msg);
    }
    logger::info("scanner", &format!("opened ms-settings: {trimmed}"));
    Ok(())
}

pub fn open_path_in_explorer(dir: &Path) -> Result<(), String> {
    let wide_path = to_wide_null(&dir.to_string_lossy());
    let wide_open = to_wide_null("open");
    let ret = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(wide_open.as_ptr()),
            PCWSTR(wide_path.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if (ret.0 as isize) <= 32 {
        let msg = format!("打开目录失败（错误码 {}）。", ret.0 as isize);
        logger::error("scanner", &format!("{msg} dir={}", dir.display()));
        return Err(msg);
    }
    Ok(())
}

pub fn copy_text_to_clipboard(text: &str) -> Result<(), String> {
    let wide = to_wide_null(text);
    let byte_len = wide.len() * size_of::<u16>();

    unsafe {
        OpenClipboard(None).map_err(|_| "打开剪贴板失败。".to_string())?;
        let _ = EmptyClipboard();

        let hmem = match GlobalAlloc(GMEM_MOVEABLE, byte_len) {
            Ok(h) => h,
            Err(_) => {
                let _ = CloseClipboard();
                return Err("分配剪贴板内存失败。".into());
            }
        };

        let ptr = GlobalLock(hmem) as *mut u16;
        if ptr.is_null() {
            let _ = GlobalFree(hmem);
            let _ = CloseClipboard();
            return Err("锁定剪贴板内存失败。".into());
        }

        std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
        let _ = GlobalUnlock(hmem);

        if SetClipboardData(CF_UNICODETEXT_ID, HANDLE(hmem.0)).is_err() {
            let _ = GlobalFree(hmem);
            let _ = CloseClipboard();
            return Err("写入剪贴板失败。".into());
        }

        let _ = CloseClipboard();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_square(pad: usize, rgba: [u8; 4], hollow: bool) -> (Vec<u8>, usize) {
        let size = 32 + pad * 2;
        let mut buf = vec![0u8; size * size * 4];
        for y in 0..32 {
            for x in 0..32 {
                if hollow && (5..27).contains(&x) && (5..27).contains(&y) {
                    continue;
                }
                let idx = ((y + pad) * size + (x + pad)) * 4;
                buf[idx..idx + 4].copy_from_slice(&rgba);
            }
        }
        (buf, size)
    }

    fn visible_span(buf: &[u8], size: usize) -> usize {
        let mut min_x = size;
        let mut max_x = 0usize;
        for y in 0..size {
            for x in 0..size {
                if buf[(y * size + x) * 4 + 3] > 64 {
                    min_x = min_x.min(x);
                    max_x = max_x.max(x + 1);
                }
            }
        }
        max_x.saturating_sub(min_x)
    }

    #[test]
    fn normalize_icon_balances_padding_and_density() {
        let (solid, sw) = make_square(0, [20, 120, 220, 255], false);
        let (padded, pw) = make_square(12, [20, 120, 220, 255], false);
        let (hollow, hw) = make_square(8, [20, 120, 220, 255], true);

        let (solid_out, s_w, _, s_mono) = normalize_icon_rgba(&solid, sw, sw);
        let (padded_out, p_w, _, p_mono) = normalize_icon_rgba(&padded, pw, pw);
        let (hollow_out, h_w, _, _) = normalize_icon_rgba(&hollow, hw, hw);

        assert_eq!(s_w as usize, ICON_NORMALIZE_SIZE);
        assert_eq!(p_w as usize, ICON_NORMALIZE_SIZE);
        assert_eq!(h_w as usize, ICON_NORMALIZE_SIZE);
        assert!(!s_mono && !p_mono);

        let solid_span = visible_span(&solid_out, ICON_NORMALIZE_SIZE);
        let padded_span = visible_span(&padded_out, ICON_NORMALIZE_SIZE);
        let hollow_span = visible_span(&hollow_out, ICON_NORMALIZE_SIZE);
        assert!(solid_span.abs_diff(padded_span) <= 1);
        assert!(hollow_span > solid_span);
    }

    #[test]
    fn normalize_icon_detects_white_monochrome_glyphs() {
        let (white, ww) = make_square(6, [252, 252, 250, 255], true);
        let (color, cw) = make_square(6, [56, 189, 248, 255], true);
        let (_, _, _, white_mono) = normalize_icon_rgba(&white, ww, ww);
        let (_, _, _, color_mono) = normalize_icon_rgba(&color, cw, cw);
        assert!(white_mono);
        assert!(!color_mono);
    }

    #[test]
    fn validates_ms_settings_uri_whitelist() {
        assert!(is_valid_ms_settings_uri("ms-settings:bluetooth"));
        assert!(is_valid_ms_settings_uri("ms-settings:display"));
        assert!(is_valid_ms_settings_uri("ms-settings:network-wifi"));
        assert!(is_valid_ms_settings_uri("ms-settings:powersleep"));
        assert!(!is_valid_ms_settings_uri("ms-settings:"));
        assert!(!is_valid_ms_settings_uri("https://example.com"));
        assert!(!is_valid_ms_settings_uri("ms-settings:display;calc"));
        assert!(!is_valid_ms_settings_uri("ms-settings:display \"arg\""));
        assert!(!is_valid_ms_settings_uri("ms-settings:display extra"));
    }
}
