use std::path::Path;
use windows::core::PWSTR;
use windows::Win32::Foundation::{BOOL, CloseHandle, HWND, LPARAM};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetWindow, GetWindowLongPtrW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow, ShowWindow,
    GWL_EXSTYLE, GW_OWNER, SW_RESTORE, SW_SHOW, WS_EX_TOOLWINDOW,
};

fn is_wechat_exe_name(path: &str) -> bool {
    let name = path.rsplit(['\\', '/']).next().unwrap_or_default();
    matches!(name.to_ascii_lowercase().as_str(), "weixin.exe" | "wechat.exe")
}

pub fn is_wechat_client(spec: &str, resolved_exe: Option<&str>) -> bool {
    if let Some(exe) = resolved_exe.filter(|s| s.to_ascii_lowercase().ends_with(".exe")) {
        return is_wechat_exe_name(exe);
    }
    if is_wechat_exe_name(spec) {
        return true;
    }
    let lower = spec.to_lowercase();
    let leaf = lower.rsplit(['\\', '/']).next().unwrap_or_default();
    if matches!(
        leaf,
        "微信.lnk" | "微信（电脑版）.lnk" | "wechat.lnk" | "weixin.lnk"
    ) {
        return true;
    }
    if !lower.starts_with("shell:appsfolder\\") {
        return false;
    }
    matches!(
        leaf,
        "wechat" | "weixin" | "tencent.wechat" | "tencent.weixin" | "tencent.wechatapp"
    ) || leaf.starts_with("tencent.wechat_")
        || leaf.starts_with("tencent.weixin_")
}

fn window_class(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

fn window_title(hwnd: HWND) -> String {
    let mut buf = [0u16; 64];
    let n = unsafe { GetWindowTextW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
    }
    pid
}

fn process_image_path(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        if ok && len > 0 {
            Some(String::from_utf16_lossy(&buf[..len as usize]))
        } else {
            None
        }
    }
}

fn is_qt_main_class(cls: &str) -> bool {
    cls.starts_with("Qt") && cls.ends_with("QWindowIcon")
}

fn is_wechat_main_title(title: &str) -> bool {
    matches!(title, "微信" | "WeChat" | "Weixin")
}

/// Attempts to bring an existing single WeChat/Weixin window back to front.
/// Returns `false` if no unambiguous window was found or recalled, allowing
/// the caller to fall back to standard ShellExecute launch.
pub fn try_recall_wechat_window(spec: &str, resolved_exe: Option<&str>) -> bool {
    if !is_wechat_client(spec, resolved_exe) {
        return false;
    }

    unsafe extern "system" fn collect(hwnd: HWND, lp: LPARAM) -> BOOL {
        let list = &mut *(lp.0 as *mut Vec<HWND>);
        list.push(hwnd);
        true.into()
    }

    let mut handles = Vec::<HWND>::new();
    let enumerated = unsafe {
        EnumWindows(Some(collect), LPARAM(&mut handles as *mut _ as isize)).is_ok()
    };
    if !enumerated {
        return false;
    }

    let expected_exe = [resolved_exe, Some(spec)]
        .into_iter()
        .flatten()
        .find(|p| is_wechat_exe_name(p) && Path::new(p).is_absolute());

    let mut matched_pid = 0u32;
    let mut main_hwnd: Option<HWND> = None;

    for hwnd in handles {
        let cls = window_class(hwnd);
        let is_legacy = cls == "WeChatMainWndForPC";
        let is_qt = is_qt_main_class(&cls);
        if !is_legacy && !is_qt {
            continue;
        }
        if !is_legacy && !is_wechat_main_title(&window_title(hwnd)) {
            continue;
        }
        unsafe {
            if GetWindow(hwnd, GW_OWNER).is_ok_and(|o| !o.is_invalid()) {
                continue;
            }
            if (GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0) != 0 {
                continue;
            }
        }
        let pid = window_pid(hwnd);
        let Some(img_path) = process_image_path(pid) else {
            continue;
        };
        if !is_wechat_exe_name(&img_path) {
            continue;
        }
        if expected_exe.is_some_and(|exp| !exp.eq_ignore_ascii_case(&img_path)) {
            continue;
        }
        if matched_pid != 0 && matched_pid != pid {
            // Multiple WeChat instances detected: do not guess which one to activate
            return false;
        }
        matched_pid = pid;
        if main_hwnd.is_none() || unsafe { IsWindowVisible(hwnd).as_bool() } {
            main_hwnd = Some(hwnd);
        }
    }

    let Some(hwnd) = main_hwnd else {
        return false;
    };

    unsafe {
        if IsWindowVisible(hwnd).as_bool() {
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            }
            return SetForegroundWindow(hwnd).as_bool();
        }
        let _ = ShowWindow(hwnd, SW_SHOW);
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        if IsWindowVisible(hwnd).as_bool() {
            return SetForegroundWindow(hwnd).as_bool();
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_wechat_and_weixin_without_matching_wecom() {
        assert!(is_wechat_client(r"C:\Program Files\Tencent\Weixin\Weixin.exe", None));
        assert!(is_wechat_client("custom.lnk", Some(r"D:\Apps\WECHAT.EXE")));
        assert!(is_wechat_client("微信.lnk", None));
        assert!(is_wechat_client("微信（电脑版）.lnk", None));
        assert!(is_wechat_client(r"shell:AppsFolder\Tencent.WeChat_abcd!App", None));

        assert!(!is_wechat_client("企业微信.lnk", None));
        assert!(!is_wechat_client("微信.lnk", Some("WXWork.exe")));
        assert!(!is_wechat_client("WeChatAppEx.exe", None));
        assert!(!is_wechat_client("WeixinUpdate.exe", None));
        assert!(!is_wechat_client(r"shell:AppsFolder\Tencent.WeChatWork", None));
        assert!(is_qt_main_class("Qt51514QWindowIcon"));
        assert!(!is_qt_main_class("Qt51514QWindowToolSaveBits"));
        assert!(is_wechat_main_title("微信"));
        assert!(is_wechat_main_title("WeChat"));
        assert!(is_wechat_main_title("Weixin"));
        assert!(!is_wechat_main_title("企业微信"));
        assert!(!is_wechat_main_title("微信设置"));
        assert!(!is_wechat_main_title(""));
    }
}
