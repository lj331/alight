use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::mem::size_of;
use std::time::Duration;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::ProcessStatus::{
    K32EmptyWorkingSet, K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
    PROCESS_MEMORY_COUNTERS_EX,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentProcessId, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_SET_QUOTA,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryBreakdown {
    pub host_ws_mb: f64,
    pub webview_ws_mb: f64,
    pub total_ws_mb: f64,
    pub host_private_mb: f64,
    pub webview_private_mb: f64,
    pub total_private_mb: f64,
    pub webview_process_count: u32,
}

fn round_mb(bytes: usize) -> f64 {
    let mb = bytes as f64 / (1024.0 * 1024.0);
    (mb * 10.0).round() / 10.0
}

#[repr(C)]
#[derive(Default)]
struct ProcessMemoryCountersEx2 {
    cb: u32,
    page_fault_count: u32,
    peak_working_set_size: usize,
    working_set_size: usize,
    quota_peak_paged_pool_usage: usize,
    quota_paged_pool_usage: usize,
    quota_peak_non_paged_pool_usage: usize,
    quota_non_paged_pool_usage: usize,
    pagefile_usage: usize,
    peak_pagefile_usage: usize,
    private_usage: usize,
    private_working_set_size: usize,
    shared_commit_usage: u64,
}

fn read_process_memory(pid: Option<u32>) -> Option<(usize, usize)> {
    unsafe {
        let (handle, should_close) = match pid {
            Some(id) => {
                let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, id).ok()?;
                (h, true)
            }
            None => (GetCurrentProcess(), false),
        };

        let mut counters2 = ProcessMemoryCountersEx2::default();
        counters2.cb = size_of::<ProcessMemoryCountersEx2>() as u32;
        let ok2 = K32GetProcessMemoryInfo(
            handle,
            &mut counters2 as *mut _ as *mut PROCESS_MEMORY_COUNTERS,
            counters2.cb,
        )
        .as_bool();

        let result = if ok2 && counters2.private_working_set_size > 0 {
            Some((counters2.private_working_set_size, counters2.private_usage))
        } else {
            let mut counters = PROCESS_MEMORY_COUNTERS_EX::default();
            counters.cb = size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
            let ok = K32GetProcessMemoryInfo(
                handle,
                &mut counters as *mut _ as *mut PROCESS_MEMORY_COUNTERS,
                counters.cb,
            )
            .as_bool();
            if ok {
                let ws = if counters.PrivateUsage > 0 {
                    counters.WorkingSetSize.min(counters.PrivateUsage)
                } else {
                    counters.WorkingSetSize
                };
                Some((ws, counters.PrivateUsage))
            } else {
                None
            }
        };

        if should_close {
            let _ = CloseHandle(handle);
        }

        result
    }
}

fn collect_descendant_pids(root_pid: u32) -> Vec<(u32, bool)> {
    let mut children_map: HashMap<u32, Vec<(u32, bool)>> = HashMap::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return Vec::new();
        };
        let mut entry = PROCESSENTRY32W::default();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;

        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                let name_len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..name_len]);
                let is_webview = name.eq_ignore_ascii_case("msedgewebview2.exe");
                children_map
                    .entry(entry.th32ParentProcessID)
                    .or_default()
                    .push((entry.th32ProcessID, is_webview));

                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
    }

    let mut result = Vec::new();
    let mut visited = HashSet::new();
    let mut queue = VecDeque::new();
    visited.insert(root_pid);
    queue.push_back(root_pid);

    while let Some(pid) = queue.pop_front() {
        if let Some(kids) = children_map.get(&pid) {
            for &(child_pid, is_webview) in kids {
                if visited.insert(child_pid) {
                    result.push((child_pid, is_webview));
                    queue.push_back(child_pid);
                }
            }
        }
    }

    result
}

pub fn get_memory_breakdown() -> MemoryBreakdown {
    let (host_ws, host_priv) = read_process_memory(None).unwrap_or((0, 0));
    let root_pid = unsafe { GetCurrentProcessId() };
    let descendants = collect_descendant_pids(root_pid);

    let mut webview_ws_bytes: usize = 0;
    let mut webview_priv_bytes: usize = 0;
    let mut webview_count: u32 = 0;

    for (pid, is_webview) in descendants {
        if !is_webview {
            continue;
        }
        webview_count += 1;
        if let Some((ws_bytes, priv_bytes)) = read_process_memory(Some(pid)) {
            webview_ws_bytes += ws_bytes;
            webview_priv_bytes += priv_bytes;
        }
    }

    let total_ws_bytes = host_ws + webview_ws_bytes;
    let total_priv_bytes = host_priv + webview_priv_bytes;
    MemoryBreakdown {
        host_ws_mb: round_mb(host_ws),
        webview_ws_mb: round_mb(webview_ws_bytes),
        total_ws_mb: round_mb(total_ws_bytes),
        host_private_mb: round_mb(host_priv),
        webview_private_mb: round_mb(webview_priv_bytes),
        total_private_mb: round_mb(total_priv_bytes),
        webview_process_count: webview_count,
    }
}

pub fn get_process_memory_mb() -> f64 {
    let breakdown = get_memory_breakdown();
    if breakdown.total_ws_mb > 0.0 {
        breakdown.total_ws_mb
    } else {
        breakdown.host_ws_mb
    }
}

pub fn trim_process_tree_working_sets() {
    unsafe {
        let _ = K32EmptyWorkingSet(GetCurrentProcess());
        let root_pid = GetCurrentProcessId();
        for (pid, is_webview) in collect_descendant_pids(root_pid) {
            if !is_webview {
                continue;
            }
            if let Ok(handle) =
                OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA, false, pid)
            {
                let _ = K32EmptyWorkingSet(handle);
                let _ = CloseHandle(handle);
            }
        }
    }
}

pub fn trim_and_measure() -> MemoryBreakdown {
    trim_process_tree_working_sets();
    std::thread::sleep(Duration::from_millis(120));
    get_memory_breakdown()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_breakdown_reports_private_working_set_fields() {
        let mut raw_counters = PROCESS_MEMORY_COUNTERS_EX::default();
        raw_counters.cb = size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
        let ok = unsafe {
            K32GetProcessMemoryInfo(
                GetCurrentProcess(),
                &mut raw_counters as *mut _ as *mut PROCESS_MEMORY_COUNTERS,
                raw_counters.cb,
            )
            .as_bool()
        };
        assert!(ok);
        let (priv_ws, _priv_usage) = read_process_memory(None).expect("current process memory");
        assert!(priv_ws > 0);
        assert!(priv_ws <= raw_counters.WorkingSetSize);

        let bd = get_memory_breakdown();
        assert!(bd.host_ws_mb > 0.0);
        assert!(bd.total_ws_mb > 0.0);
        assert!(bd.total_ws_mb >= bd.host_ws_mb);
    }
}
