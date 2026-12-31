use crate::logger;
use std::collections::VecDeque;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, AtomicU8, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CAPITAL};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetAncestor, GetForegroundWindow, GetMessageW,
    PostThreadMessageW, SetWindowsHookExW, TranslateMessage, UnhookWindowsHookEx, GA_ROOT,
    HHOOK, KBDLLHOOKSTRUCT, LLKHF_EXTENDED, LLKHF_INJECTED, MSG, WH_KEYBOARD_LL, WM_KEYDOWN,
    WM_KEYUP, WM_QUIT, WM_SYSKEYDOWN, WM_SYSKEYUP,
};

const VK_BACK: u32 = 0x08;
const VK_TAB: u32 = 0x09;
const VK_RETURN: u32 = 0x0D;
const VK_SHIFT: u32 = 0x10;
const VK_CONTROL: u32 = 0x11;
const VK_MENU: u32 = 0x12;
const VK_PAUSE: u32 = 0x13;
const VK_CAPITAL_U32: u32 = 0x14;
const VK_ESCAPE: u32 = 0x1B;
const VK_SPACE: u32 = 0x20;
const VK_PRIOR: u32 = 0x21;
const VK_NEXT: u32 = 0x22;
const VK_END: u32 = 0x23;
const VK_HOME: u32 = 0x24;
const VK_LEFT: u32 = 0x25;
const VK_UP: u32 = 0x26;
const VK_RIGHT: u32 = 0x27;
const VK_DOWN: u32 = 0x28;
const VK_SNAPSHOT: u32 = 0x2C;
const VK_INSERT: u32 = 0x2D;
const VK_DELETE: u32 = 0x2E;
const VK_LWIN: u32 = 0x5B;
const VK_RWIN: u32 = 0x5C;
const VK_APPS: u32 = 0x5D;
const VK_F4: u32 = 0x73;
const VK_F5: u32 = 0x74;
const VK_F11: u32 = 0x7A;
const VK_F12: u32 = 0x7B;
const VK_NUMLOCK: u32 = 0x90;
const VK_SCROLL: u32 = 0x91;
const VK_LSHIFT: u32 = 0xA0;
const VK_RSHIFT: u32 = 0xA1;
const VK_LCONTROL: u32 = 0xA2;
const VK_RCONTROL: u32 = 0xA3;
const VK_LMENU: u32 = 0xA4;
const VK_RMENU: u32 = 0xA5;

const ESCAPE_DOUBLE_TAP_MS: u64 = 400;
const ESCAPE_MODE_DOUBLE_RCTRL: u8 = 0;
const ESCAPE_MODE_DOUBLE_RALT: u8 = 1;

static ACTIVE_VIEWER_HWND: AtomicIsize = AtomicIsize::new(0);
static CAPTURE_ENABLED: AtomicBool = AtomicBool::new(false);
static ESCAPE_MODE: AtomicU8 = AtomicU8::new(ESCAPE_MODE_DOUBLE_RCTRL);

static LIFECYCLE_GEN: AtomicU64 = AtomicU64::new(0);
static LIFECYCLE_LOCK: Mutex<HookLifecycle> = Mutex::new(HookLifecycle {
    running: false,
    hook_tid: 0,
});

struct HookLifecycle {
    running: bool,
    hook_tid: u32,
}

static SWALLOWED_KEYS: [AtomicBool; 256] = [const { AtomicBool::new(false) }; 256];

static LWIN_HELD: AtomicBool = AtomicBool::new(false);
static RWIN_HELD: AtomicBool = AtomicBool::new(false);
static LCTRL_HELD: AtomicBool = AtomicBool::new(false);
static RCTRL_HELD: AtomicBool = AtomicBool::new(false);
static LALT_HELD: AtomicBool = AtomicBool::new(false);
static RALT_HELD: AtomicBool = AtomicBool::new(false);
static LSHIFT_HELD: AtomicBool = AtomicBool::new(false);
static RSHIFT_HELD: AtomicBool = AtomicBool::new(false);

static ESCAPE_DOWN: AtomicBool = AtomicBool::new(false);
static LAST_ESCAPE_TAP_MS: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy)]
struct ModSnapshot {
    shift: bool,
    ctrl: bool,
    alt: bool,
    meta: bool,
    caps_lock: bool,
}

#[derive(Debug, Clone)]
enum HookEvent {
    Key {
        hwnd: isize,
        down: bool,
        code: &'static str,
        key: &'static str,
        location: u8,
        mods: ModSnapshot,
    },
    EscapeTriggered {
        hwnd: isize,
    },
    RecaptureTriggered {
        hwnd: isize,
    },
    Stop(u64),
}

struct EventQueue {
    items: Mutex<VecDeque<HookEvent>>,
    notify: Condvar,
}

impl EventQueue {
    fn new() -> Self {
        Self {
            items: Mutex::new(VecDeque::with_capacity(64)),
            notify: Condvar::new(),
        }
    }

    fn try_push(&self, evt: HookEvent) {
        if let Ok(mut guard) = self.items.try_lock() {
            if guard.len() >= 512 {
                guard.pop_front();
            }
            guard.push_back(evt);
            drop(guard);
            self.notify.notify_one();
        }
    }

    fn push_blocking(&self, evt: HookEvent) {
        if let Ok(mut guard) = self.items.lock() {
            guard.push_back(evt);
            drop(guard);
            self.notify.notify_all();
        }
    }

    fn clear_all(&self) {
        if let Ok(mut guard) = self.items.lock() {
            guard.clear();
        }
    }

    fn pop_wait(&self) -> Option<HookEvent> {
        let mut guard = self.items.lock().ok()?;
        while guard.is_empty() {
            guard = self.notify.wait(guard).ok()?;
        }
        guard.pop_front()
    }
}

fn event_queue() -> &'static EventQueue {
    static QUEUE: OnceLock<EventQueue> = OnceLock::new();
    QUEUE.get_or_init(EventQueue::new)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EscapeKeyMode {
    DoubleRightCtrl,
    DoubleRightAlt,
}

impl EscapeKeyMode {
    pub fn from_config(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "double_ralt" => Self::DoubleRightAlt,
            _ => Self::DoubleRightCtrl,
        }
    }

    fn as_u8(self) -> u8 {
        match self {
            Self::DoubleRightCtrl => ESCAPE_MODE_DOUBLE_RCTRL,
            Self::DoubleRightAlt => ESCAPE_MODE_DOUBLE_RALT,
        }
    }

    fn vk(self) -> u32 {
        match self {
            Self::DoubleRightCtrl => VK_RCONTROL,
            Self::DoubleRightAlt => VK_RMENU,
        }
    }
}

pub fn current_escape_key_mode() -> EscapeKeyMode {
    if ESCAPE_MODE.load(Ordering::Relaxed) == ESCAPE_MODE_DOUBLE_RALT {
        EscapeKeyMode::DoubleRightAlt
    } else {
        EscapeKeyMode::DoubleRightCtrl
    }
}

pub fn set_escape_key_mode(raw: &str) {
    let mode = EscapeKeyMode::from_config(raw);
    ESCAPE_MODE.store(mode.as_u8(), Ordering::SeqCst);
    ESCAPE_DOWN.store(false, Ordering::SeqCst);
    LAST_ESCAPE_TAP_MS.store(0, Ordering::SeqCst);
}

pub fn escape_key_hint() -> &'static str {
    match current_escape_key_mode() {
        EscapeKeyMode::DoubleRightCtrl => "双击右 Ctrl",
        EscapeKeyMode::DoubleRightAlt => "双击右 Alt",
    }
}

fn reset_tracked_modifiers() {
    LWIN_HELD.store(false, Ordering::SeqCst);
    RWIN_HELD.store(false, Ordering::SeqCst);
    LCTRL_HELD.store(false, Ordering::SeqCst);
    RCTRL_HELD.store(false, Ordering::SeqCst);
    LALT_HELD.store(false, Ordering::SeqCst);
    RALT_HELD.store(false, Ordering::SeqCst);
    LSHIFT_HELD.store(false, Ordering::SeqCst);
    RSHIFT_HELD.store(false, Ordering::SeqCst);
    ESCAPE_DOWN.store(false, Ordering::SeqCst);
    LAST_ESCAPE_TAP_MS.store(0, Ordering::SeqCst);
    for slot in &SWALLOWED_KEYS {
        slot.store(false, Ordering::SeqCst);
    }
}

pub fn set_active_viewer(hwnd: Option<isize>, captured: bool) {
    let next_hwnd = hwnd.unwrap_or(0);
    let next_cap = captured && next_hwnd != 0;
    let prev_hwnd = ACTIVE_VIEWER_HWND.swap(next_hwnd, Ordering::SeqCst);
    let prev_cap = CAPTURE_ENABLED.swap(next_cap, Ordering::SeqCst);
    if prev_hwnd != next_hwnd || prev_cap != next_cap {
        reset_tracked_modifiers();
    }
}

pub fn set_capture_enabled(hwnd: isize, captured: bool) {
    if hwnd == 0 {
        return;
    }
    if ACTIVE_VIEWER_HWND.load(Ordering::SeqCst) == hwnd {
        let prev = CAPTURE_ENABLED.swap(captured, Ordering::SeqCst);
        if prev != captured {
            reset_tracked_modifiers();
        }
    }
}

pub fn clear_active_viewer_if_matches(hwnd: isize) {
    if ACTIVE_VIEWER_HWND
        .compare_exchange(hwnd, 0, Ordering::SeqCst, Ordering::SeqCst)
        .is_ok()
    {
        CAPTURE_ENABLED.store(false, Ordering::SeqCst);
        reset_tracked_modifiers();
    }
}

fn update_modifier_state(vk: u32, down: bool) {
    match vk {
        VK_LWIN => LWIN_HELD.store(down, Ordering::SeqCst),
        VK_RWIN => RWIN_HELD.store(down, Ordering::SeqCst),
        VK_LCONTROL | VK_CONTROL => LCTRL_HELD.store(down, Ordering::SeqCst),
        VK_RCONTROL => RCTRL_HELD.store(down, Ordering::SeqCst),
        VK_LMENU | VK_MENU => LALT_HELD.store(down, Ordering::SeqCst),
        VK_RMENU => RALT_HELD.store(down, Ordering::SeqCst),
        VK_LSHIFT | VK_SHIFT => LSHIFT_HELD.store(down, Ordering::SeqCst),
        VK_RSHIFT => RSHIFT_HELD.store(down, Ordering::SeqCst),
        _ => {}
    }
}

fn current_mod_snapshot() -> ModSnapshot {
    let caps = unsafe { (GetKeyState(VK_CAPITAL.0 as i32) & 1) != 0 };
    ModSnapshot {
        shift: LSHIFT_HELD.load(Ordering::Relaxed) || RSHIFT_HELD.load(Ordering::Relaxed),
        ctrl: LCTRL_HELD.load(Ordering::Relaxed) || RCTRL_HELD.load(Ordering::Relaxed),
        alt: LALT_HELD.load(Ordering::Relaxed) || RALT_HELD.load(Ordering::Relaxed),
        meta: LWIN_HELD.load(Ordering::Relaxed) || RWIN_HELD.load(Ordering::Relaxed),
        caps_lock: caps,
    }
}

/// Pure double-tap escape detector (unit-testable).
/// Returns `true` when the configured escape key is pressed twice within `ESCAPE_DOUBLE_TAP_MS`
/// with no intervening non-escape key press.
pub fn evaluate_escape_tap(
    mode: EscapeKeyMode,
    vk: u32,
    down: bool,
    now_ms: u64,
    escape_down: &mut bool,
    last_tap_ms: &mut u64,
) -> bool {
    let target_vk = mode.vk();
    if vk == target_vk {
        if down {
            if *escape_down {
                // Auto-repeat while holding the key does not count as a second tap.
                return false;
            }
            *escape_down = true;
            if *last_tap_ms != 0 && now_ms.saturating_sub(*last_tap_ms) <= ESCAPE_DOUBLE_TAP_MS {
                *last_tap_ms = 0;
                return true;
            }
            *last_tap_ms = now_ms;
        } else {
            *escape_down = false;
        }
        return false;
    }

    if down {
        // Any other key pressed (e.g. RCtrl+C) cancels pending double-tap arming.
        *last_tap_ms = 0;
    }
    false
}

fn check_double_tap_escape(vk: u32, down: bool) -> bool {
    let mut esc_down = ESCAPE_DOWN.load(Ordering::Relaxed);
    let mut last_tap = LAST_ESCAPE_TAP_MS.load(Ordering::Relaxed);
    let triggered = evaluate_escape_tap(
        current_escape_key_mode(),
        vk,
        down,
        now_ms(),
        &mut esc_down,
        &mut last_tap,
    );
    ESCAPE_DOWN.store(esc_down, Ordering::SeqCst);
    LAST_ESCAPE_TAP_MS.store(last_tap, Ordering::SeqCst);
    triggered
}

/// Decides whether the key event should be swallowed locally and injected via DOM `KeyboardEvent`.
/// Ordinary typing keys and clipboard shortcuts (`Ctrl+C/V/X/A/Z`) pass through natively so
/// typing stays zero-latency and TailRemote's native `pasteCatcher` continues working.
pub fn should_intercept_key(vk: u32, win_held: bool, alt_held: bool, ctrl_held: bool) -> bool {
    // Always intercept Windows keys and every chord while Win is held (Win+D/E/R/L/Tab/1..9...)
    if vk == VK_LWIN || vk == VK_RWIN || win_held {
        return true;
    }
    // Always intercept Escape and PrintScreen
    if vk == VK_ESCAPE || vk == VK_SNAPSHOT {
        return true;
    }
    // Intercept Alt system shortcuts that Windows/WebView2 would consume locally
    if alt_held && matches!(vk, VK_TAB | VK_ESCAPE | VK_F4 | VK_SPACE) {
        return true;
    }
    // Intercept Ctrl+Esc (local Start menu)
    if ctrl_held && vk == VK_ESCAPE {
        return true;
    }
    // Double-guard browser shortcuts (alongside SetAreBrowserAcceleratorKeysEnabled(false))
    if ctrl_held
        && !alt_held
        && matches!(
            vk,
            0x57 // W
            | 0x54 // T
            | 0x4E // N
            | 0x52 // R
            | 0x46 // F
            | 0x50 // P
            | 0x4C // L
            | VK_TAB
        )
    {
        return true;
    }
    if matches!(vk, VK_F5 | VK_F11 | VK_F12) {
        return true;
    }
    false
}

/// Maps Win32 virtual key codes to standard DOM KeyboardEvent `(code, key, location)`.
pub fn vk_to_dom_key(vk: u32, extended: bool) -> Option<(&'static str, &'static str, u8)> {
    let tuple = match vk {
        VK_BACK => ("Backspace", "Backspace", 0),
        VK_TAB => ("Tab", "Tab", 0),
        VK_RETURN => {
            if extended {
                ("NumpadEnter", "Enter", 3)
            } else {
                ("Enter", "Enter", 0)
            }
        }
        VK_SHIFT => ("ShiftLeft", "Shift", 1),
        VK_LSHIFT => ("ShiftLeft", "Shift", 1),
        VK_RSHIFT => ("ShiftRight", "Shift", 2),
        VK_CONTROL => {
            if extended {
                ("ControlRight", "Control", 2)
            } else {
                ("ControlLeft", "Control", 1)
            }
        }
        VK_LCONTROL => ("ControlLeft", "Control", 1),
        VK_RCONTROL => ("ControlRight", "Control", 2),
        VK_MENU => {
            if extended {
                ("AltRight", "Alt", 2)
            } else {
                ("AltLeft", "Alt", 1)
            }
        }
        VK_LMENU => ("AltLeft", "Alt", 1),
        VK_RMENU => ("AltRight", "Alt", 2),
        VK_LWIN => ("MetaLeft", "Meta", 1),
        VK_RWIN => ("MetaRight", "Meta", 2),
        VK_APPS => ("ContextMenu", "ContextMenu", 0),
        VK_PAUSE => ("Pause", "Pause", 0),
        VK_CAPITAL_U32 => ("CapsLock", "CapsLock", 0),
        VK_ESCAPE => ("Escape", "Escape", 0),
        VK_SPACE => ("Space", " ", 0),
        VK_PRIOR => ("PageUp", "PageUp", 0),
        VK_NEXT => ("PageDown", "PageDown", 0),
        VK_END => ("End", "End", 0),
        VK_HOME => ("Home", "Home", 0),
        VK_LEFT => ("ArrowLeft", "ArrowLeft", 0),
        VK_UP => ("ArrowUp", "ArrowUp", 0),
        VK_RIGHT => ("ArrowRight", "ArrowRight", 0),
        VK_DOWN => ("ArrowDown", "ArrowDown", 0),
        VK_SNAPSHOT => ("PrintScreen", "PrintScreen", 0),
        VK_INSERT => ("Insert", "Insert", 0),
        VK_DELETE => ("Delete", "Delete", 0),
        VK_NUMLOCK => ("NumLock", "NumLock", 0),
        VK_SCROLL => ("ScrollLock", "ScrollLock", 0),
        0x30 => ("Digit0", "0", 0),
        0x31 => ("Digit1", "1", 0),
        0x32 => ("Digit2", "2", 0),
        0x33 => ("Digit3", "3", 0),
        0x34 => ("Digit4", "4", 0),
        0x35 => ("Digit5", "5", 0),
        0x36 => ("Digit6", "6", 0),
        0x37 => ("Digit7", "7", 0),
        0x38 => ("Digit8", "8", 0),
        0x39 => ("Digit9", "9", 0),
        0x41 => ("KeyA", "a", 0),
        0x42 => ("KeyB", "b", 0),
        0x43 => ("KeyC", "c", 0),
        0x44 => ("KeyD", "d", 0),
        0x45 => ("KeyE", "e", 0),
        0x46 => ("KeyF", "f", 0),
        0x47 => ("KeyG", "g", 0),
        0x48 => ("KeyH", "h", 0),
        0x49 => ("KeyI", "i", 0),
        0x4A => ("KeyJ", "j", 0),
        0x4B => ("KeyK", "k", 0),
        0x4C => ("KeyL", "l", 0),
        0x4D => ("KeyM", "m", 0),
        0x4E => ("KeyN", "n", 0),
        0x4F => ("KeyO", "o", 0),
        0x50 => ("KeyP", "p", 0),
        0x51 => ("KeyQ", "q", 0),
        0x52 => ("KeyR", "r", 0),
        0x53 => ("KeyS", "s", 0),
        0x54 => ("KeyT", "t", 0),
        0x55 => ("KeyU", "u", 0),
        0x56 => ("KeyV", "v", 0),
        0x57 => ("KeyW", "w", 0),
        0x58 => ("KeyX", "x", 0),
        0x59 => ("KeyY", "y", 0),
        0x5A => ("KeyZ", "z", 0),
        0x70 => ("F1", "F1", 0),
        0x71 => ("F2", "F2", 0),
        0x72 => ("F3", "F3", 0),
        0x73 => ("F4", "F4", 0),
        0x74 => ("F5", "F5", 0),
        0x75 => ("F6", "F6", 0),
        0x76 => ("F7", "F7", 0),
        0x77 => ("F8", "F8", 0),
        0x78 => ("F9", "F9", 0),
        0x79 => ("F10", "F10", 0),
        0x7A => ("F11", "F11", 0),
        0x7B => ("F12", "F12", 0),
        0xBA => ("Semicolon", ";", 0),
        0xBB => ("Equal", "=", 0),
        0xBC => ("Comma", ",", 0),
        0xBD => ("Minus", "-", 0),
        0xBE => ("Period", ".", 0),
        0xBF => ("Slash", "/", 0),
        0xC0 => ("Backquote", "`", 0),
        0xDB => ("BracketLeft", "[", 0),
        0xDC => ("Backslash", "\\", 0),
        0xDD => ("BracketRight", "]", 0),
        0xDE => ("Quote", "'", 0),
        0x60 => ("Numpad0", "0", 3),
        0x61 => ("Numpad1", "1", 3),
        0x62 => ("Numpad2", "2", 3),
        0x63 => ("Numpad3", "3", 3),
        0x64 => ("Numpad4", "4", 3),
        0x65 => ("Numpad5", "5", 3),
        0x66 => ("Numpad6", "6", 3),
        0x67 => ("Numpad7", "7", 3),
        0x68 => ("Numpad8", "8", 3),
        0x69 => ("Numpad9", "9", 3),
        0x6A => ("NumpadMultiply", "*", 3),
        0x6B => ("NumpadAdd", "+", 3),
        0x6D => ("NumpadSubtract", "-", 3),
        0x6E => ("NumpadDecimal", ".", 3),
        0x6F => ("NumpadDivide", "/", 3),
        _ => return None,
    };
    Some(tuple)
}

pub fn build_key_event_js(
    down: bool,
    code: &str,
    key: &str,
    location: u8,
    shift: bool,
    ctrl: bool,
    alt: bool,
    meta: bool,
    caps_lock: bool,
) -> String {
    let event_type = if down { "keydown" } else { "keyup" };
    let key_escaped = key.replace('\\', "\\\\").replace('\'', "\\'");
    let code_escaped = code.replace('\\', "\\\\").replace('\'', "\\'");
    format!(
        "(function(){{try{{const t=(document.activeElement&&document.activeElement!==document.body&&document.activeElement!==document.documentElement)?document.activeElement:window;t.dispatchEvent(new KeyboardEvent('{event_type}',{{key:'{key_escaped}',code:'{code_escaped}',location:{location},bubbles:true,cancelable:true,composed:true,shiftKey:{shift},ctrlKey:{ctrl},altKey:{alt},metaKey:{meta},modifierCapsLock:{caps_lock}}}));}}catch(_){{}}}})();"
    )
}

pub fn build_kb_gate_init_js() -> &'static str {
    "(function(){if(window.__alightKbGateInstalled)return;window.__alightKbGateInstalled=true;window.__alightKbPaused=false;window.__alightInternalDispatch=false;var block=function(e){if(window.__alightKbPaused&&!window.__alightInternalDispatch){e.stopImmediatePropagation();e.preventDefault();}};window.addEventListener('keydown',block,true);window.addEventListener('keyup',block,true);window.addEventListener('keypress',block,true);})();"
}

pub fn build_set_kb_paused_js(paused: bool) -> &'static str {
    if paused {
        "window.__alightKbPaused=true;"
    } else {
        "window.__alightKbPaused=false;"
    }
}

/// MIT-clean, W3C-standard `RTCPeerConnection.getStats()` observer and HUD overlay.
/// Zero coupling to any remote host DOM or source; completely idle (0 DOM, 0 timers) when off.
pub fn build_rtc_stats_init_js() -> &'static str {
    concat!(
        "(function(){",
        "if(window.__alightRtcStatsInstalled)return;",
        "window.__alightRtcStatsInstalled=true;",
        "var refs=[],seen=typeof WeakSet==='function'?new WeakSet():null,hasWeak=typeof WeakRef==='function';",
        "var track=function(pc){if(!pc)return;if(seen){if(seen.has(pc))return;seen.add(pc);}refs.push(hasWeak?new WeakRef(pc):pc);};",
        "try{",
        "var OrigPC=window.RTCPeerConnection;",
        "if(typeof OrigPC==='function'){",
        "var WrappedPC=new Proxy(OrigPC,{construct:function(target,args){var pc=Reflect.construct(target,args,target);try{track(pc);}catch(_){}return pc;}});",
        "window.RTCPeerConnection=WrappedPC;",
        "if(window.webkitRTCPeerConnection===OrigPC){window.webkitRTCPeerConnection=WrappedPC;}",
        "if(OrigPC.prototype&&typeof OrigPC.prototype.getStats==='function'){",
        "var origGetStats=OrigPC.prototype.getStats;",
        "OrigPC.prototype.getStats=function(){try{track(this);}catch(_){}return origGetStats.apply(this,arguments);};",
        "}",
        "}",
        "}catch(_){}",
        "var hudEl=null,dotEl=null,waitEl=null,gridEl=null,codecEl=null,resEl=null,div1=null,div2=null,fpsVal=null,fpsUnit=null,rttVal=null,rttUnit=null,mbpsVal=null,mbpsUnit=null,lossVal=null,lossUnit=null,routeEl=null,timer=null,prev=null,prevPc=null;",
        "var REST_OPACITY='0.68',NEAR_OPACITY='0.08',isNear=false;",
        "var tones={dot:'idle',rtt:'val',loss:'val',route:'meta'};",
        "var desired={enabled:false,isDark:true};",
        "var hostEl=function(){return document.fullscreenElement||document.body||document.documentElement;};",
        "var reparent=function(){if(!hudEl||!desired.enabled)return;var h=hostEl();if(h&&hudEl.parentNode!==h)h.appendChild(hudEl);};",
        "var getPal=function(isDark){return isDark?{bg:'rgba(15,18,25,0.68)',border:'1px solid rgba(255,255,255,0.08)',val:'rgba(232,238,246,0.92)',meta:'rgba(196,207,222,0.72)',unit:'rgba(148,163,184,0.66)',div:'rgba(255,255,255,0.12)',ok:'rgba(74,222,128,0.76)',warn:'#f59e0b',warnVal:'rgba(251,191,36,0.92)',bad:'#ef4444',badVal:'rgba(248,113,113,0.95)',idle:'rgba(148,163,184,0.7)'}:{bg:'rgba(248,250,252,0.72)',border:'1px solid rgba(15,23,42,0.09)',val:'rgba(15,23,42,0.88)',meta:'rgba(30,41,59,0.68)',unit:'rgba(71,85,105,0.66)',div:'rgba(15,23,42,0.12)',ok:'rgba(22,163,74,0.76)',warn:'#d97706',warnVal:'#b45309',bad:'#dc2626',badVal:'#b91c1c',idle:'rgba(100,116,139,0.7)'};};",
        "var setText=function(el,s){if(el&&el.textContent!==s)el.textContent=s;};",
        "var pickPc=function(){",
        "var next=[],best=null,fallback=null;",
        "for(var i=0;i<refs.length;i++){",
        "var pc=hasWeak?refs[i].deref():refs[i];",
        "if(!pc)continue;",
        "var st=pc.connectionState||'',ice=pc.iceConnectionState||'';",
        "if(st==='closed'||ice==='closed')continue;",
        "next.push(refs[i]);",
        "if(st==='connected'||ice==='connected'||ice==='completed')best=pc;",
        "else fallback=pc;",
        "}",
        "refs=next;",
        "return best||fallback;",
        "};",
        "var applyTones=function(){",
        "if(!hudEl)return;",
        "var p=getPal(desired.isDark);",
        "dotEl.style.background=p[tones.dot]||p.idle;",
        "rttVal.style.color=p[tones.rtt]||p.val;",
        "lossVal.style.color=p[tones.loss]||p.val;",
        "routeEl.style.color=p[tones.route]||p.meta;",
        "};",
        "var applyTheme=function(isDark){",
        "if(!hudEl)return;",
        "var p=getPal(isDark);",
        "hudEl.style.background=p.bg;",
        "hudEl.style.border=p.border;",
        "waitEl.style.color=p.unit;",
        "codecEl.style.color=p.meta;",
        "resEl.style.color=p.meta;",
        "div1.style.background=p.div;",
        "div2.style.background=p.div;",
        "fpsVal.style.color=p.val;",
        "mbpsVal.style.color=p.val;",
        "fpsUnit.style.color=p.unit;",
        "rttUnit.style.color=p.unit;",
        "mbpsUnit.style.color=p.unit;",
        "lossUnit.style.color=p.unit;",
        "applyTones();",
        "};",
        "var showWaiting=function(){",
        "if(waitEl.style.display!=='inline')waitEl.style.display='inline';",
        "if(gridEl.style.display!=='none')gridEl.style.display='none';",
        "tones.dot='idle';tones.rtt='val';tones.loss='val';tones.route='meta';",
        "applyTones();",
        "};",
        "var onMove=function(e){",
        "if(!hudEl)return;",
        "if(!isNear&&(e.clientX>520||e.clientY<window.innerHeight-90))return;",
        "var r=hudEl.getBoundingClientRect();",
        "var near=e.clientX>=r.left-18&&e.clientX<=r.right+18&&e.clientY>=r.top-18&&e.clientY<=r.bottom+18;",
        "if(near!==isNear){isNear=near;hudEl.style.opacity=near?NEAR_OPACITY:REST_OPACITY;}",
        "};",
        "var onLeave=function(){if(hudEl&&isNear){isNear=false;hudEl.style.opacity=REST_OPACITY;}};",
        "var fmtCodec=function(mime){",
        "if(!mime)return '';",
        "var raw=String(mime).split('/')[1]||'';",
        "var u=raw.toUpperCase();",
        "if(u==='HEVC'||u==='H.265'||u==='H265')return 'H265';",
        "if(u==='H.264'||u==='H264')return 'H264';",
        "return u;",
        "};",
        "var mkSpan=function(css,txt){var el=document.createElement('span');el.style.cssText=css;if(txt!==undefined)el.textContent=txt;return el;};",
        "var mkPair=function(valW,unitW,unitTxt,ml,unitMl){",
        "var wrap=document.createElement('span');",
        "wrap.style.cssText='display:inline-flex;align-items:baseline;flex:none;box-sizing:border-box;white-space:nowrap;'+(ml?'margin-left:'+ml+'px;':'');",
        "var v=mkSpan('display:inline-block;width:'+valW+'px;text-align:right;font-variant-numeric:tabular-nums;overflow:hidden;box-sizing:border-box;flex:none;white-space:nowrap;','--');",
        "var u=mkSpan('display:inline-block;width:'+unitW+'px;margin-left:'+unitMl+'px;font-size:10px;overflow:hidden;box-sizing:border-box;flex:none;white-space:nowrap;',unitTxt);",
        "wrap.appendChild(v);wrap.appendChild(u);",
        "return {wrap:wrap,val:v,unit:u};",
        "};",
        "var sample=function(){",
        "if(!desired.enabled||!gridEl||document.hidden)return;",
        "var pc=pickPc();",
        "if(!pc){prev=null;prevPc=null;showWaiting();return;}",
        "pc.getStats().then(function(report){",
        "if(!desired.enabled||!gridEl)return;",
        "var videoIn=null,activePair=null,transportPairId=null;",
        "report.forEach(function(s){",
        "if(s.type==='inbound-rtp'&&(s.kind==='video'||s.mediaType==='video'))videoIn=s;",
        "else if(s.type==='transport'&&s.selectedCandidatePairId)transportPairId=s.selectedCandidatePairId;",
        "});",
        "if(videoIn&&videoIn.transportId){var tr=report.get(videoIn.transportId);if(tr&&tr.selectedCandidatePairId)transportPairId=tr.selectedCandidatePairId;}",
        "if(transportPairId)activePair=report.get(transportPairId)||null;",
        "if(!activePair){report.forEach(function(s){if(s.type==='candidate-pair'&&(s.selected||(s.state==='succeeded'&&s.nominated)))activePair=s;});}",
        "if(!videoIn){prev=null;prevPc=pc;showWaiting();return;}",
        "var now=videoIn.timestamp||0,bytes=videoIn.bytesReceived||0,recv=videoIn.packetsReceived||0,lost=videoIn.packetsLost||0;",
        "var mbps=null,lossPct=0;",
        "if(prev&&prevPc===pc&&now>prev.now){",
        "var dt=(now-prev.now)/1000;",
        "if(dt>0)mbps=Math.max(0,((bytes-prev.bytes)*8)/(dt*1e6));",
        "var dRecv=Math.max(0,recv-prev.recv),dLost=Math.max(0,lost-prev.lost),tot=dRecv+dLost;",
        "lossPct=tot>0?(dLost*100)/tot:0;",
        "}",
        "prev={now:now,bytes:bytes,recv:recv,lost:lost};prevPc=pc;",
        "var codec=videoIn.codecId?fmtCodec((report.get(videoIn.codecId)||{}).mimeType):'';",
        "var res=(videoIn.frameWidth>0&&videoIn.frameHeight>0)?(videoIn.frameWidth+'×'+videoIn.frameHeight):'';",
        "var fps=Number.isFinite(videoIn.framesPerSecond)?String(Math.round(videoIn.framesPerSecond)):'--';",
        "var rtt=activePair&&Number.isFinite(activePair.currentRoundTripTime)?Math.round(activePair.currentRoundTripTime*1000):null;",
        "var rttStr=rtt===null?'--':(rtt>=1000?'999+':String(rtt));",
        "var mbpsStr=mbps===null?'--':(mbps>=100?String(Math.round(mbps)):mbps.toFixed(1));",
        "var lossStr=lossPct>=10?String(Math.round(lossPct)):lossPct.toFixed(1);",
        "var route='--';",
        "if(activePair){",
        "var lc=activePair.localCandidateId?report.get(activePair.localCandidateId):null;",
        "var rc=activePair.remoteCandidateId?report.get(activePair.remoteCandidateId):null;",
        "var isRelay=(lc&&lc.candidateType==='relay')||(rc&&rc.candidateType==='relay');",
        "route=isRelay?'中继':'直连';",
        "}",
        "if(waitEl.style.display!=='none')waitEl.style.display='none';",
        "if(gridEl.style.display!=='inline-flex')gridEl.style.display='inline-flex';",
        "setText(codecEl,codec||'--');",
        "setText(resEl,res||'--');",
        "setText(fpsVal,fps);",
        "setText(rttVal,rttStr);",
        "setText(mbpsVal,mbpsStr);",
        "setText(lossVal,lossStr);",
        "setText(routeEl,route);",
        "tones.dot=(rtt!==null&&rtt>=100)||lossPct>=3?'bad':((rtt!==null&&rtt>=40)||lossPct>=1?'warn':'ok');",
        "tones.rtt=(rtt!==null&&rtt>=100)?'badVal':((rtt!==null&&rtt>=40)?'warnVal':'val');",
        "tones.loss=lossPct>=3?'badVal':(lossPct>=1?'warnVal':'val');",
        "tones.route=route==='中继'?'warnVal':'meta';",
        "applyTones();",
        "}).catch(function(){});",
        "};",
        "var teardown=function(){",
        "if(timer){clearInterval(timer);timer=null;}",
        "window.removeEventListener('mousemove',onMove);",
        "document.removeEventListener('mouseleave',onLeave);",
        "document.removeEventListener('fullscreenchange',reparent);",
        "if(hudEl&&hudEl.parentNode)hudEl.parentNode.removeChild(hudEl);",
        "hudEl=null;dotEl=null;waitEl=null;gridEl=null;codecEl=null;resEl=null;div1=null;div2=null;fpsVal=null;fpsUnit=null;rttVal=null;rttUnit=null;mbpsVal=null;mbpsUnit=null;lossVal=null;lossUnit=null;routeEl=null;prev=null;prevPc=null;isNear=false;tones={dot:'idle',rtt:'val',loss:'val',route:'meta'};",
        "};",
        "var mount=function(){",
        "if(!desired.enabled)return;",
        "var host=hostEl();",
        "if(!host){document.addEventListener('DOMContentLoaded',mount,{once:true});return;}",
        "if(!hudEl){",
        "hudEl=document.createElement('div');",
        "hudEl.id='__alight_rtc_stats_hud';",
        "hudEl.setAttribute('aria-hidden','true');",
        "hudEl.style.cssText='position:fixed;left:10px;bottom:10px;z-index:2147483646;pointer-events:none;user-select:none;box-sizing:border-box;height:22px;padding:0 8px;border-radius:6px;white-space:nowrap;font:400 11px/1 \"Segoe UI Variable Text\",\"Segoe UI\",\"Microsoft YaHei UI\",sans-serif;font-variant-numeric:tabular-nums;letter-spacing:0;display:inline-flex;align-items:center;gap:0;opacity:'+REST_OPACITY+';transition:opacity 160ms ease;backdrop-filter:blur(8px);';",
        "dotEl=mkSpan('width:5px;height:5px;border-radius:999px;flex:none;margin-right:6px;');",
        "waitEl=mkSpan('display:inline;font-size:10.5px;white-space:nowrap;','等待视频流…');",
        "gridEl=document.createElement('span');",
        "gridEl.style.cssText='display:none;align-items:center;flex:none;box-sizing:border-box;white-space:nowrap;';",
        "codecEl=mkSpan('display:inline-block;width:34px;text-align:center;font-size:10.5px;flex:none;box-sizing:border-box;white-space:nowrap;overflow:hidden;','--');",
        "resEl=mkSpan('display:inline-block;width:62px;text-align:center;font-size:10.5px;margin-left:4px;flex:none;box-sizing:border-box;white-space:nowrap;overflow:hidden;','--');",
        "div1=mkSpan('display:inline-block;width:1px;height:9px;flex:none;margin:0 7px;');",
        "var fpsP=mkPair(22,17,'fps',0,2);",
        "var rttP=mkPair(28,16,'ms',7,2);",
        "var mbpsP=mkPair(28,29,'Mbps',7,2);",
        "var lossP=mkPair(24,34,'% 丢包',7,1);",
        "fpsVal=fpsP.val;fpsUnit=fpsP.unit;rttVal=rttP.val;rttUnit=rttP.unit;mbpsVal=mbpsP.val;mbpsUnit=mbpsP.unit;lossVal=lossP.val;lossUnit=lossP.unit;",
        "div2=mkSpan('display:inline-block;width:1px;height:9px;flex:none;margin:0 7px;');",
        "routeEl=mkSpan('display:inline-block;width:26px;text-align:center;font-size:10.5px;flex:none;box-sizing:border-box;white-space:nowrap;overflow:hidden;','--');",
        "gridEl.appendChild(codecEl);gridEl.appendChild(resEl);gridEl.appendChild(div1);",
        "gridEl.appendChild(fpsP.wrap);gridEl.appendChild(rttP.wrap);gridEl.appendChild(mbpsP.wrap);gridEl.appendChild(lossP.wrap);",
        "gridEl.appendChild(div2);gridEl.appendChild(routeEl);",
        "hudEl.appendChild(dotEl);hudEl.appendChild(waitEl);hudEl.appendChild(gridEl);",
        "host.appendChild(hudEl);",
        "window.addEventListener('mousemove',onMove);",
        "document.addEventListener('mouseleave',onLeave);",
        "document.addEventListener('fullscreenchange',reparent);",
        "}else{",
        "reparent();",
        "}",
        "applyTheme(desired.isDark);",
        "if(!timer){sample();timer=setInterval(sample,1000);}",
        "};",
        "window.__alightSetStatsHud=function(enabled,isDark){",
        "desired.enabled=Boolean(enabled);",
        "desired.isDark=Boolean(isDark);",
        "if(!desired.enabled){teardown();return;}",
        "mount();",
        "};",
        "})();"
    )
}

pub fn build_set_stats_hud_js(enabled: bool, is_dark: bool) -> String {
    if enabled {
        format!(
            "if(!window.__alightSetStatsHud){{{}}}if(window.__alightSetStatsHud){{window.__alightSetStatsHud(true,{is_dark});}}",
            build_rtc_stats_init_js()
        )
    } else {
        format!("if(window.__alightSetStatsHud){{window.__alightSetStatsHud(false,{is_dark});}}")
    }
}

pub fn build_release_modifiers_js() -> &'static str {
    "(function(){window.__alightInternalDispatch=true;try{const t=(document.activeElement&&document.activeElement!==document.body&&document.activeElement!==document.documentElement)?document.activeElement:window;const mods=[['ControlLeft','Control',1],['ControlRight','Control',2],['AltLeft','Alt',1],['AltRight','Alt',2],['ShiftLeft','Shift',1],['ShiftRight','Shift',2],['MetaLeft','Meta',1],['MetaRight','Meta',2]];for(const [code,key,location] of mods){t.dispatchEvent(new KeyboardEvent('keyup',{key,code,location,bubbles:true,cancelable:true,composed:true,shiftKey:false,ctrlKey:false,altKey:false,metaKey:false}));}}catch(_){}finally{window.__alightInternalDispatch=false;}})();"
}

pub fn build_send_sas_js() -> &'static str {
    "(function(){window.__alightInternalDispatch=true;try{const ae=document.activeElement;if(ae&&(ae.tagName==='BUTTON'||ae.tagName==='A')){try{ae.blur();}catch(_){}}const t=(document.activeElement&&document.activeElement!==document.body&&document.activeElement!==document.documentElement)?document.activeElement:window;const send=(type,code,key,location,ctrl,alt)=>t.dispatchEvent(new KeyboardEvent(type,{key,code,location,bubbles:true,cancelable:true,composed:true,shiftKey:false,ctrlKey:ctrl,altKey:alt,metaKey:false}));send('keydown','ControlLeft','Control',1,true,false);send('keydown','AltLeft','Alt',1,true,true);send('keydown','Delete','Delete',0,true,true);send('keyup','Delete','Delete',0,true,true);send('keyup','AltLeft','Alt',1,true,false);send('keyup','ControlLeft','Control',1,false,false);}catch(_){}finally{window.__alightInternalDispatch=false;}})();"
}

fn is_active_hwnd_foreground(active: isize) -> bool {
    if active == 0 {
        return false;
    }
    let target = HWND(active as *mut c_void);
    let fg = unsafe { GetForegroundWindow() };
    if fg.0.is_null() {
        return false;
    }
    fg == target || unsafe { GetAncestor(fg, GA_ROOT) } == target
}

unsafe extern "system" fn low_level_keyboard_proc(
    n_code: i32,
    w_param: WPARAM,
    l_param: LPARAM,
) -> LRESULT {
    if n_code < 0 {
        return CallNextHookEx(HHOOK::default(), n_code, w_param, l_param);
    }

    let kb = &*(l_param.0 as *const KBDLLHOOKSTRUCT);
    if (kb.flags.0 & LLKHF_INJECTED.0) != 0 {
        return CallNextHookEx(HHOOK::default(), n_code, w_param, l_param);
    }

    let msg = w_param.0 as u32;
    let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
    let up = msg == WM_KEYUP || msg == WM_SYSKEYUP;
    if !down && !up {
        return CallNextHookEx(HHOOK::default(), n_code, w_param, l_param);
    }

    let active = ACTIVE_VIEWER_HWND.load(Ordering::Relaxed);
    if active == 0 || !is_active_hwnd_foreground(active) {
        return CallNextHookEx(HHOOK::default(), n_code, w_param, l_param);
    }

    let vk = kb.vkCode;
    let extended = (kb.flags.0 & LLKHF_EXTENDED.0) != 0;

    if !CAPTURE_ENABLED.load(Ordering::Relaxed) {
        if check_double_tap_escape(vk, down) {
            CAPTURE_ENABLED.store(true, Ordering::SeqCst);
            reset_tracked_modifiers();
            event_queue().try_push(HookEvent::RecaptureTriggered { hwnd: active });
            return LRESULT(1);
        }
        return CallNextHookEx(HHOOK::default(), n_code, w_param, l_param);
    }

    if check_double_tap_escape(vk, down) {
        CAPTURE_ENABLED.store(false, Ordering::SeqCst);
        reset_tracked_modifiers();
        event_queue().try_push(HookEvent::EscapeTriggered { hwnd: active });
        return LRESULT(1);
    }

    let was_win = LWIN_HELD.load(Ordering::Relaxed) || RWIN_HELD.load(Ordering::Relaxed);
    let was_alt = LALT_HELD.load(Ordering::Relaxed) || RALT_HELD.load(Ordering::Relaxed);
    let was_ctrl = LCTRL_HELD.load(Ordering::Relaxed) || RCTRL_HELD.load(Ordering::Relaxed);

    update_modifier_state(vk, down);

    let vk_idx = (vk as usize) & 0xFF;
    let intercept = if down {
        let hit = should_intercept_key(vk, was_win, was_alt, was_ctrl);
        if hit {
            SWALLOWED_KEYS[vk_idx].store(true, Ordering::SeqCst);
        }
        hit
    } else {
        let was_swallowed = SWALLOWED_KEYS[vk_idx].swap(false, Ordering::SeqCst);
        was_swallowed || should_intercept_key(vk, was_win, was_alt, was_ctrl)
    };

    if intercept {
        if let Some((code, key, location)) = vk_to_dom_key(vk, extended) {
            let mods = current_mod_snapshot();
            event_queue().try_push(HookEvent::Key {
                hwnd: active,
                down,
                code,
                key,
                location,
                mods,
            });
        }
        return LRESULT(1);
    }

    CallNextHookEx(HHOOK::default(), n_code, w_param, l_param)
}

pub fn ensure_started(app: &AppHandle) {
    let Ok(mut life) = LIFECYCLE_LOCK.lock() else {
        return;
    };
    if life.running {
        return;
    }

    let my_gen = LIFECYCLE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    event_queue().clear_all();
    life.running = true;
    life.hook_tid = 0;
    drop(life);

    let app_handle = app.clone();
    let dispatch_spawn = std::thread::Builder::new()
        .name("alight-tr-kb-dispatch".into())
        .spawn(move || {
            while LIFECYCLE_GEN.load(Ordering::SeqCst) == my_gen {
                let Some(evt) = event_queue().pop_wait() else {
                    break;
                };
                if LIFECYCLE_GEN.load(Ordering::SeqCst) != my_gen {
                    break;
                }
                match evt {
                    HookEvent::Key {
                        hwnd,
                        down,
                        code,
                        key,
                        location,
                        mods,
                    } => {
                        let script = build_key_event_js(
                            down,
                            code,
                            key,
                            location,
                            mods.shift,
                            mods.ctrl,
                            mods.alt,
                            mods.meta,
                            mods.caps_lock,
                        );
                        crate::tailremote_viewer::dispatch_script_to_hwnd(
                            &app_handle,
                            hwnd,
                            script,
                        );
                    }
                    HookEvent::EscapeTriggered { hwnd } => {
                        crate::tailremote_viewer::on_escape_key_triggered(&app_handle, hwnd);
                    }
                    HookEvent::RecaptureTriggered { hwnd } => {
                        crate::tailremote_viewer::on_recapture_key_triggered(&app_handle, hwnd);
                    }
                    HookEvent::Stop(stop_gen) => {
                        if stop_gen >= my_gen {
                            break;
                        }
                    }
                }
            }
        });

    let hook_spawn = std::thread::Builder::new()
        .name("alight-tr-kb-hook".into())
        .spawn(move || unsafe {
            let tid = GetCurrentThreadId();
            let stale_before_install = {
                if LIFECYCLE_GEN.load(Ordering::SeqCst) != my_gen {
                    true
                } else if let Ok(mut life) = LIFECYCLE_LOCK.lock() {
                    if LIFECYCLE_GEN.load(Ordering::SeqCst) != my_gen {
                        true
                    } else {
                        life.hook_tid = tid;
                        false
                    }
                } else {
                    true
                }
            };
            if stale_before_install {
                return;
            }

            let hook = match SetWindowsHookExW(
                WH_KEYBOARD_LL,
                Some(low_level_keyboard_proc),
                None,
                0,
            ) {
                Ok(h) => h,
                Err(e) => {
                    logger::error(
                        "tailremote-hook",
                        &format!("SetWindowsHookExW(WH_KEYBOARD_LL) failed: {e}"),
                    );
                    if let Ok(mut life) = LIFECYCLE_LOCK.lock() {
                        if LIFECYCLE_GEN.load(Ordering::SeqCst) == my_gen {
                            life.running = false;
                            life.hook_tid = 0;
                        }
                    }
                    return;
                }
            };

            if LIFECYCLE_GEN.load(Ordering::SeqCst) == my_gen {
                logger::info("tailremote-hook", "WH_KEYBOARD_LL hook installed");
                let mut msg = MSG::default();
                while LIFECYCLE_GEN.load(Ordering::SeqCst) == my_gen
                    && GetMessageW(&mut msg, None, 0, 0).as_bool()
                {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }

            let _ = UnhookWindowsHookEx(hook);
            if let Ok(mut life) = LIFECYCLE_LOCK.lock() {
                if LIFECYCLE_GEN.load(Ordering::SeqCst) == my_gen {
                    life.running = false;
                    life.hook_tid = 0;
                }
            }
            logger::info("tailremote-hook", "WH_KEYBOARD_LL hook uninstalled");
        });

    if dispatch_spawn.is_err() || hook_spawn.is_err() {
        if let Ok(mut life) = LIFECYCLE_LOCK.lock() {
            if LIFECYCLE_GEN.load(Ordering::SeqCst) == my_gen {
                life.running = false;
                life.hook_tid = 0;
            }
        }
        LIFECYCLE_GEN.fetch_add(1, Ordering::SeqCst);
        event_queue().push_blocking(HookEvent::Stop(my_gen + 1));
    }
}

pub fn stop_if_unused() {
    ACTIVE_VIEWER_HWND.store(0, Ordering::SeqCst);
    CAPTURE_ENABLED.store(false, Ordering::SeqCst);
    reset_tracked_modifiers();

    let (was_running, tid, stop_gen) = {
        let Ok(mut life) = LIFECYCLE_LOCK.lock() else {
            return;
        };
        if !life.running {
            return;
        }
        life.running = false;
        let old_tid = life.hook_tid;
        life.hook_tid = 0;
        let next_gen = LIFECYCLE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        (true, old_tid, next_gen)
    };

    if was_running {
        if tid != 0 {
            unsafe {
                let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }
        event_queue().push_blocking(HookEvent::Stop(stop_gen));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn double_tap_rctrl_triggers_within_window() {
        let mut down = false;
        let mut last = 0u64;
        assert!(!evaluate_escape_tap(
            EscapeKeyMode::DoubleRightCtrl,
            VK_RCONTROL,
            true,
            1000,
            &mut down,
            &mut last
        ));
        assert!(!evaluate_escape_tap(
            EscapeKeyMode::DoubleRightCtrl,
            VK_RCONTROL,
            false,
            1050,
            &mut down,
            &mut last
        ));
        assert!(evaluate_escape_tap(
            EscapeKeyMode::DoubleRightCtrl,
            VK_RCONTROL,
            true,
            1280,
            &mut down,
            &mut last
        ));
    }

    #[test]
    fn double_tap_ignores_timeout_repeat_and_intervening_key() {
        let mut down = false;
        let mut last = 0u64;
        // Timeout
        assert!(!evaluate_escape_tap(
            EscapeKeyMode::DoubleRightCtrl,
            VK_RCONTROL,
            true,
            1000,
            &mut down,
            &mut last
        ));
        assert!(!evaluate_escape_tap(
            EscapeKeyMode::DoubleRightCtrl,
            VK_RCONTROL,
            false,
            1050,
            &mut down,
            &mut last
        ));
        assert!(!evaluate_escape_tap(
            EscapeKeyMode::DoubleRightCtrl,
            VK_RCONTROL,
            true,
            1500,
            &mut down,
            &mut last
        ));
        // Auto-repeat while still held must not fire
        assert!(!evaluate_escape_tap(
            EscapeKeyMode::DoubleRightCtrl,
            VK_RCONTROL,
            true,
            1580,
            &mut down,
            &mut last
        ));
        assert!(!evaluate_escape_tap(
            EscapeKeyMode::DoubleRightCtrl,
            VK_RCONTROL,
            false,
            1620,
            &mut down,
            &mut last
        ));
        // Intervening key (e.g. RCtrl+C then RCtrl+V) cancels arming
        assert!(!evaluate_escape_tap(
            EscapeKeyMode::DoubleRightCtrl,
            0x43,
            true,
            1650,
            &mut down,
            &mut last
        ));
        assert!(!evaluate_escape_tap(
            EscapeKeyMode::DoubleRightCtrl,
            VK_RCONTROL,
            true,
            1700,
            &mut down,
            &mut last
        ));
    }

    #[test]
    fn intercept_rules_match_os_and_browser_hotkeys_only() {
        // Win chords
        assert!(should_intercept_key(VK_LWIN, false, false, false));
        assert!(should_intercept_key(0x44, true, false, false)); // Win+D
        assert!(should_intercept_key(0x4C, true, false, false)); // Win+L
        // Alt chords
        assert!(should_intercept_key(VK_TAB, false, true, false));
        assert!(should_intercept_key(VK_F4, false, true, false));
        assert!(should_intercept_key(VK_SPACE, false, true, false));
        // Browser hotkeys
        assert!(should_intercept_key(0x57, false, false, true)); // Ctrl+W
        assert!(should_intercept_key(0x54, false, false, true)); // Ctrl+T
        assert!(should_intercept_key(VK_F5, false, false, false));
        // Escape / PrtSc
        assert!(should_intercept_key(VK_ESCAPE, false, false, false));
        assert!(should_intercept_key(VK_SNAPSHOT, false, false, false));
        // Normal typing & clipboard pass through natively
        assert!(!should_intercept_key(0x41, false, false, false)); // A
        assert!(!should_intercept_key(0x56, false, false, true)); // Ctrl+V
        assert!(!should_intercept_key(0x43, false, false, true)); // Ctrl+C
        assert!(!should_intercept_key(VK_SPACE, false, false, false)); // Space
    }

    #[test]
    fn vk_mapping_and_js_builders() {
        assert_eq!(vk_to_dom_key(VK_LWIN, false), Some(("MetaLeft", "Meta", 1)));
        assert_eq!(vk_to_dom_key(0x44, false), Some(("KeyD", "d", 0)));
        assert_eq!(
            vk_to_dom_key(VK_RETURN, true),
            Some(("NumpadEnter", "Enter", 3))
        );
        let js = build_key_event_js(true, "KeyD", "d", 0, false, false, false, true, false);
        assert!(js.contains("KeyboardEvent('keydown'"));
        assert!(js.contains("metaKey:true"));
        assert!(build_release_modifiers_js().contains("MetaRight"));
        assert!(build_release_modifiers_js().contains("__alightInternalDispatch"));
        assert!(build_send_sas_js().contains("'Delete'"));
        assert!(build_send_sas_js().contains("__alightInternalDispatch"));
        assert!(build_send_sas_js().contains(".blur()"));
        assert!(build_kb_gate_init_js().contains("stopImmediatePropagation"));
        assert!(build_set_kb_paused_js(true).contains("true"));
        assert!(build_set_kb_paused_js(false).contains("false"));
    }

    #[test]
    fn swallowed_keys_reset_clears_sticky_flags() {
        SWALLOWED_KEYS[0x57].store(true, Ordering::SeqCst);
        assert!(SWALLOWED_KEYS[0x57].load(Ordering::SeqCst));
        reset_tracked_modifiers();
        assert!(!SWALLOWED_KEYS[0x57].load(Ordering::SeqCst));
    }

    #[test]
    fn rtc_stats_hud_script_is_w3c_clean_and_isolated() {
        let init_js = build_rtc_stats_init_js();
        assert!(init_js.contains("RTCPeerConnection"));
        assert!(init_js.contains("Proxy"));
        assert!(init_js.contains("fullscreenchange"));
        assert!(init_js.contains("__alightSetStatsHud"));
        assert!(init_js.contains("getStats"));
        assert!(init_js.contains("tabular-nums"));
        assert!(init_js.contains("text-align:right"));
        assert!(init_js.contains("box-sizing:border-box"));
        assert!(init_js.contains("0.68"));
        assert!(init_js.contains("0.08"));
        assert!(init_js.contains("% 丢包"));
        assert!(!init_js.contains("statsHud"));
        assert!(!init_js.contains("streamButton"));
        assert!(!init_js.to_ascii_lowercase().contains("tailremote"));
        let enable_js = build_set_stats_hud_js(true, true);
        assert!(enable_js.contains(init_js));
        assert!(enable_js.contains("window.__alightSetStatsHud(true,true)"));
        assert_eq!(
            build_set_stats_hud_js(false, true),
            "if(window.__alightSetStatsHud){window.__alightSetStatsHud(false,true);}"
        );
    }
}
