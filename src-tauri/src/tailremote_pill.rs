use crate::logger;
use std::ffi::c_void;
use std::mem::size_of;
use std::sync::{Mutex, OnceLock};
use std::thread;
use tauri::AppHandle;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject, DrawTextW,
    GetDC, ReleaseDC, SelectObject, SetBkMode, SetTextColor, AC_SRC_ALPHA, AC_SRC_OVER,
    ANTIALIASED_QUALITY, BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION,
    CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH, DIB_RGB_COLORS, DT_CENTER,
    DT_END_ELLIPSIS, DT_NOPREFIX, DT_SINGLELINE, DT_VCENTER, FF_DONTCARE, FW_MEDIUM, FW_NORMAL,
    FW_SEMIBOLD, HGDIOBJ, OUT_DEFAULT_PRECIS, TRANSPARENT,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
    GetWindowRect, KillTimer, LoadCursorW, PostMessageW, PostQuitMessage, RegisterClassW,
    SetCursor, SetTimer, SetWindowPos, TranslateMessage, UpdateLayeredWindow, HWND_TOPMOST,
    IDC_ARROW, IDC_HAND, MA_NOACTIVATE, MSG, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, ULW_ALPHA, WM_APP, WM_DESTROY, WM_LBUTTONDOWN,
    WM_LBUTTONUP, WM_MOUSEACTIVATE, WM_MOUSEMOVE, WM_SETCURSOR, WM_TIMER, WNDCLASSW,
    WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

const WM_MOUSELEAVE: u32 = 0x02A3;
const WM_PILL_UPDATE: u32 = WM_APP + 0x51;
const WM_PILL_HIDE: u32 = WM_APP + 0x52;
const WM_PILL_DESTROY: u32 = WM_APP + 0x53;
const WM_LOADING_UPDATE: u32 = WM_APP + 0x54;
const WM_LOADING_HIDE: u32 = WM_APP + 0x55;

const LOADING_TIMER_ID: usize = 0xA117;
const LOADING_TIMER_MS: u32 = 33;

const PILL_WIN_LOGICAL_W: f64 = 310.0;
const PILL_WIN_LOGICAL_H: f64 = 24.0;
const PILL_FS_LOGICAL_W: f64 = 324.0;
const PILL_FS_LOGICAL_H: f64 = 30.0;

const LOADING_LOGICAL_W: f64 = 340.0;
const LOADING_LOGICAL_H: f64 = 124.0;

const TITLEBAR_RIGHT_INSET: f64 = 150.0;
const TITLEBAR_LEFT_GUARD: f64 = 148.0;
const TITLEBAR_TOP_PAD: f64 = 4.0;
const FS_RIGHT_PAD: f64 = 14.0;
const FS_TOP_PAD: f64 = 8.0;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PillVisualState {
    pub device_id: String,
    pub captured: bool,
    pub stats_hud: bool,
    pub muted: bool,
    pub fullscreen: bool,
    pub always_on_top: bool,
    pub is_dark: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadingVisualState {
    pub device_id: String,
    pub name: String,
    pub host: String,
    pub is_dark: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PillButton {
    ToggleCapture,
    SendSas,
    ToggleFullscreen,
    ToggleStats,
    ToggleMute,
    TogglePip,
    Disconnect,
}

impl PillButton {
    fn action(self) -> &'static str {
        match self {
            Self::ToggleCapture => "toggle_capture",
            Self::SendSas => "send_sas",
            Self::ToggleFullscreen => "toggle_fullscreen",
            Self::ToggleStats => "toggle_stats",
            Self::ToggleMute => "toggle_mute",
            Self::TogglePip => "toggle_pip",
            Self::Disconnect => "disconnect",
        }
    }
}

#[derive(Clone, Copy)]
struct ButtonRect {
    btn: PillButton,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

impl ButtonRect {
    fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }
}

#[derive(Clone)]
struct PillUpdatePayload {
    app: AppHandle,
    state: PillVisualState,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    scale: f64,
}

#[derive(Clone)]
struct LoadingUpdatePayload {
    state: LoadingVisualState,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    scale: f64,
}

struct PillShared {
    hwnd_raw: isize,
    loading_hwnd_raw: isize,
    thread_started: bool,
    pending: Option<PillUpdatePayload>,
    visible: bool,
    last_rect: Option<(i32, i32, i32, i32)>,
    last_state: Option<PillVisualState>,
    loading_pending: Option<LoadingUpdatePayload>,
    loading_visible: bool,
    loading_device_id: Option<String>,
    loading_last_rect: Option<(i32, i32, i32, i32)>,
    loading_last_state: Option<LoadingVisualState>,
}

impl Default for PillShared {
    fn default() -> Self {
        Self {
            hwnd_raw: 0,
            loading_hwnd_raw: 0,
            thread_started: false,
            pending: None,
            visible: false,
            last_rect: None,
            last_state: None,
            loading_pending: None,
            loading_visible: false,
            loading_device_id: None,
            loading_last_rect: None,
            loading_last_state: None,
        }
    }
}

#[derive(Default)]
struct LoadingUiRuntime {
    state: Option<LoadingVisualState>,
    w: i32,
    h: i32,
    scale: f64,
    phase: f32,
    timer_running: bool,
    visible: bool,
}

#[derive(Default)]
struct PillUiRuntime {
    app: Option<AppHandle>,
    state: Option<PillVisualState>,
    buttons: Vec<ButtonRect>,
    seps: Vec<(i32, i32, i32)>, // (x, top, bottom)
    hovered: Option<PillButton>,
    pressed: Option<PillButton>,
    tracking_leave: bool,
    w: i32,
    h: i32,
    scale: f64,
}

static PILL_SHARED: OnceLock<Mutex<PillShared>> = OnceLock::new();

thread_local! {
    static PILL_RUNTIME: Mutex<PillUiRuntime> = Mutex::new(PillUiRuntime::default());
    static LOADING_RUNTIME: Mutex<LoadingUiRuntime> = Mutex::new(LoadingUiRuntime::default());
}

fn shared() -> &'static Mutex<PillShared> {
    PILL_SHARED.get_or_init(|| Mutex::new(PillShared::default()))
}

fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Computes the physical screen rect `(x, y, w, h)` for the floating pill.
/// - Windowed mode: sits inside the native titlebar right area, left of `− □ ×`,
///   never overlapping TailRemote's top-center HUD or blocking left/center dragging.
/// - Fullscreen mode: sits at top-right, clear of TailRemote's top-center HUD.
pub fn compute_pill_rect(
    viewer_rect: (i32, i32, i32, i32),
    scale: f64,
    fullscreen: bool,
) -> Option<(i32, i32, i32, i32)> {
    let (vr_left, vr_top, vr_right, vr_bottom) = viewer_rect;
    let s = scale.clamp(0.75, 4.0);
    if vr_right <= vr_left || vr_bottom <= vr_top {
        return None;
    }

    if fullscreen {
        let pill_w = (PILL_FS_LOGICAL_W * s).round() as i32;
        let pill_h = (PILL_FS_LOGICAL_H * s).round() as i32;
        let right_pad = (FS_RIGHT_PAD * s).round() as i32;
        let top_pad = (FS_TOP_PAD * s).round() as i32;
        if vr_right - vr_left < pill_w + right_pad * 2 {
            return None;
        }
        let x = vr_right - right_pad - pill_w;
        let y = vr_top + top_pad;
        Some((x, y, pill_w, pill_h))
    } else {
        let pill_w = (PILL_WIN_LOGICAL_W * s).round() as i32;
        let pill_h = (PILL_WIN_LOGICAL_H * s).round() as i32;
        let right_inset = (TITLEBAR_RIGHT_INSET * s).round() as i32;
        let left_guard = (TITLEBAR_LEFT_GUARD * s).round() as i32;
        let x = vr_right - right_inset - pill_w;
        if x < vr_left + left_guard {
            return None;
        }
        let y = vr_top + (TITLEBAR_TOP_PAD * s).round() as i32;
        Some((x, y, pill_w, pill_h))
    }
}

/// Computes the centered physical screen rect `(x, y, w, h)` for the native loading card.
/// Slightly shifted down (`+12 * s`) so it sits visually centered below the native titlebar.
pub fn compute_loading_rect(
    viewer_rect: (i32, i32, i32, i32),
    scale: f64,
) -> Option<(i32, i32, i32, i32)> {
    let (vr_left, vr_top, vr_right, vr_bottom) = viewer_rect;
    let s = scale.clamp(0.75, 4.0);
    let vw = vr_right - vr_left;
    let vh = vr_bottom - vr_top;
    if vw <= 0 || vh <= 0 {
        return None;
    }
    let min_vw = ((LOADING_LOGICAL_W + 32.0) * s).round() as i32;
    let min_vh = ((LOADING_LOGICAL_H + 64.0) * s).round() as i32;
    if vw < min_vw || vh < min_vh {
        return None;
    }
    let w = (LOADING_LOGICAL_W * s).round() as i32;
    let h = (LOADING_LOGICAL_H * s).round() as i32;
    let x = vr_left + (vw - w) / 2;
    let y = vr_top + (vh - h) / 2 + (12.0 * s).round() as i32;
    Some((x, y, w, h))
}

fn rounded_rect_sdf(px: f32, py: f32, hw: f32, hh: f32, radius: f32) -> f32 {
    let qx = px.abs() - (hw - radius);
    let qy = py.abs() - (hh - radius);
    let outside = (qx.max(0.0) * qx.max(0.0) + qy.max(0.0) * qy.max(0.0)).sqrt();
    let inside = qx.max(qy).min(0.0);
    outside + inside - radius
}

fn dist_to_segment(px: f32, py: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let dx = bx - ax;
    let dy = by - ay;
    let len_sq = dx * dx + dy * dy;
    if len_sq <= 1e-6 {
        return ((px - ax).powi(2) + (py - ay).powi(2)).sqrt();
    }
    let t = (((px - ax) * dx + (py - ay) * dy) / len_sq).clamp(0.0, 1.0);
    let cx = ax + t * dx;
    let cy = ay + t * dy;
    ((px - cx).powi(2) + (py - cy).powi(2)).sqrt()
}

fn stroke_cov(dist: f32, half_width: f32) -> f32 {
    (half_width + 0.5 - dist).clamp(0.0, 1.0)
}

fn blend_rgba(dst: &mut [u8], idx: usize, sr: f32, sg: f32, sb: f32, sa: f32) {
    let a = sa.clamp(0.0, 1.0);
    if a <= 0.001 {
        return;
    }
    // Destination is stored premultiplied BGRA.
    let db = dst[idx] as f32 / 255.0;
    let dg = dst[idx + 1] as f32 / 255.0;
    let dr = dst[idx + 2] as f32 / 255.0;
    let da = dst[idx + 3] as f32 / 255.0;

    let out_a = a + da * (1.0 - a);
    let out_r = (sr / 255.0) * a + dr * (1.0 - a);
    let out_g = (sg / 255.0) * a + dg * (1.0 - a);
    let out_b = (sb / 255.0) * a + db * (1.0 - a);

    dst[idx] = (out_b.clamp(0.0, 1.0) * 255.0).round() as u8;
    dst[idx + 1] = (out_g.clamp(0.0, 1.0) * 255.0).round() as u8;
    dst[idx + 2] = (out_r.clamp(0.0, 1.0) * 255.0).round() as u8;
    dst[idx + 3] = (out_a.clamp(0.0, 1.0) * 255.0).round() as u8;
}

fn fill_round_rect(
    pixels: &mut [u8],
    buf_w: i32,
    buf_h: i32,
    left: f32,
    top: f32,
    right: f32,
    bottom: f32,
    radius: f32,
    r: f32,
    g: f32,
    b: f32,
    alpha: f32,
) {
    let cx = (left + right) * 0.5;
    let cy = (top + bottom) * 0.5;
    let hw = (right - left) * 0.5;
    let hh = (bottom - top) * 0.5;
    let rad = radius.min(hw).min(hh);
    let x0 = (left.floor() as i32 - 1).max(0);
    let x1 = (right.ceil() as i32 + 1).min(buf_w);
    let y0 = (top.floor() as i32 - 1).max(0);
    let y1 = (bottom.ceil() as i32 + 1).min(buf_h);

    for y in y0..y1 {
        let py = y as f32 + 0.5 - cy;
        for x in x0..x1 {
            let px = x as f32 + 0.5 - cx;
            let cov = (0.5 - rounded_rect_sdf(px, py, hw, hh, rad)).clamp(0.0, 1.0);
            if cov > 0.001 {
                let idx = ((y * buf_w + x) * 4) as usize;
                blend_rgba(pixels, idx, r, g, b, alpha * cov);
            }
        }
    }
}

fn draw_line_aa(
    pixels: &mut [u8],
    buf_w: i32,
    buf_h: i32,
    ax: f32,
    ay: f32,
    bx: f32,
    by: f32,
    thickness: f32,
    r: f32,
    g: f32,
    b: f32,
    alpha: f32,
) {
    let half = thickness * 0.5;
    let pad = half + 1.5;
    let x0 = (ax.min(bx) - pad).floor().max(0.0) as i32;
    let x1 = (ax.max(bx) + pad).ceil().min(buf_w as f32) as i32;
    let y0 = (ay.min(by) - pad).floor().max(0.0) as i32;
    let y1 = (ay.max(by) + pad).ceil().min(buf_h as f32) as i32;
    for y in y0..y1 {
        let py = y as f32 + 0.5;
        for x in x0..x1 {
            let px = x as f32 + 0.5;
            let d = dist_to_segment(px, py, ax, ay, bx, by);
            let cov = stroke_cov(d, half);
            if cov > 0.001 {
                let idx = ((y * buf_w + x) * 4) as usize;
                blend_rgba(pixels, idx, r, g, b, alpha * cov);
            }
        }
    }
}

fn draw_circle_aa(
    pixels: &mut [u8],
    buf_w: i32,
    buf_h: i32,
    cx: f32,
    cy: f32,
    radius: f32,
    r: f32,
    g: f32,
    b: f32,
    alpha: f32,
) {
    let x0 = (cx - radius - 1.5).floor().max(0.0) as i32;
    let x1 = (cx + radius + 1.5).ceil().min(buf_w as f32) as i32;
    let y0 = (cy - radius - 1.5).floor().max(0.0) as i32;
    let y1 = (cy + radius + 1.5).ceil().min(buf_h as f32) as i32;
    for y in y0..y1 {
        let py = y as f32 + 0.5 - cy;
        for x in x0..x1 {
            let px = x as f32 + 0.5 - cx;
            let d = (px * px + py * py).sqrt() - radius;
            let cov = (0.5 - d).clamp(0.0, 1.0);
            if cov > 0.001 {
                let idx = ((y * buf_w + x) * 4) as usize;
                blend_rgba(pixels, idx, r, g, b, alpha * cov);
            }
        }
    }
}

fn draw_icon_fullscreen(
    pixels: &mut [u8],
    w: i32,
    h: i32,
    cx: f32,
    cy: f32,
    s: f32,
    exit_mode: bool,
    rgb: (f32, f32, f32),
) {
    let half = 5.0 * s;
    let arm = 2.8 * s;
    let t = (1.35 * s).max(1.1);
    let (r, g, b) = rgb;
    if !exit_mode {
        // Outer corner brackets
        let l = cx - half;
        let ri = cx + half;
        let top = cy - half;
        let bot = cy + half;
        draw_line_aa(pixels, w, h, l, top, l + arm, top, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, l, top, l, top + arm, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, ri, top, ri - arm, top, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, ri, top, ri, top + arm, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, l, bot, l + arm, bot, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, l, bot, l, bot - arm, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, ri, bot, ri - arm, bot, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, ri, bot, ri, bot - arm, t, r, g, b, 1.0);
    } else {
        // Inward corners indicating exit fullscreen
        let inner = 2.0 * s;
        let outer = 5.2 * s;
        draw_line_aa(pixels, w, h, cx - inner, cy - inner, cx - outer, cy - inner, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, cx - inner, cy - inner, cx - inner, cy - outer, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, cx + inner, cy - inner, cx + outer, cy - inner, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, cx + inner, cy - inner, cx + inner, cy - outer, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, cx - inner, cy + inner, cx - outer, cy + inner, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, cx - inner, cy + inner, cx - inner, cy + outer, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, cx + inner, cy + inner, cx + outer, cy + inner, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, cx + inner, cy + inner, cx + inner, cy + outer, t, r, g, b, 1.0);
    }
}

fn draw_icon_stats(
    pixels: &mut [u8],
    w: i32,
    h: i32,
    cx: f32,
    cy: f32,
    s: f32,
    rgb: (f32, f32, f32),
) {
    let (r, g, b) = rgb;
    let t = (1.35 * s).max(1.1);
    let pts = [
        (cx - 5.2 * s, cy + 0.5 * s),
        (cx - 3.0 * s, cy + 0.5 * s),
        (cx - 1.7 * s, cy - 3.6 * s),
        (cx - 0.1 * s, cy + 4.0 * s),
        (cx + 1.5 * s, cy - 2.0 * s),
        (cx + 2.8 * s, cy + 0.5 * s),
        (cx + 5.2 * s, cy + 0.5 * s),
    ];
    for seg in pts.windows(2) {
        let (ax, ay) = seg[0];
        let (bx, by) = seg[1];
        draw_line_aa(pixels, w, h, ax, ay, bx, by, t, r, g, b, 1.0);
    }
}

fn draw_icon_speaker(
    pixels: &mut [u8],
    w: i32,
    h: i32,
    cx: f32,
    cy: f32,
    s: f32,
    muted: bool,
    rgb: (f32, f32, f32),
) {
    let (r, g, b) = rgb;
    let t = (1.35 * s).max(1.1);
    // Speaker body + cone
    fill_round_rect(pixels, w, h, cx - 5.2 * s, cy - 2.0 * s, cx - 2.4 * s, cy + 2.0 * s, 0.7 * s, r, g, b, 0.95);
    draw_line_aa(pixels, w, h, cx - 2.8 * s, cy - 1.8 * s, cx + 0.6 * s, cy - 4.6 * s, t, r, g, b, 1.0);
    draw_line_aa(pixels, w, h, cx - 2.8 * s, cy + 1.8 * s, cx + 0.6 * s, cy + 4.6 * s, t, r, g, b, 1.0);
    draw_line_aa(pixels, w, h, cx + 0.6 * s, cy - 4.6 * s, cx + 0.6 * s, cy + 4.6 * s, t, r, g, b, 1.0);
    if muted {
        draw_line_aa(pixels, w, h, cx + 2.5 * s, cy - 2.2 * s, cx + 5.7 * s, cy + 2.2 * s, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, cx + 5.7 * s, cy - 2.2 * s, cx + 2.5 * s, cy + 2.2 * s, t, r, g, b, 1.0);
    } else {
        draw_line_aa(pixels, w, h, cx + 2.8 * s, cy - 2.0 * s, cx + 3.4 * s, cy, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, cx + 3.4 * s, cy, cx + 2.8 * s, cy + 2.0 * s, t, r, g, b, 1.0);
        draw_line_aa(pixels, w, h, cx + 4.8 * s, cy - 3.6 * s, cx + 5.8 * s, cy, t, r, g, b, 0.85);
        draw_line_aa(pixels, w, h, cx + 5.8 * s, cy, cx + 4.8 * s, cy + 3.6 * s, t, r, g, b, 0.85);
    }
}

fn draw_icon_pin(
    pixels: &mut [u8],
    w: i32,
    h: i32,
    cx: f32,
    cy: f32,
    s: f32,
    rgb: (f32, f32, f32),
) {
    let (r, g, b) = rgb;
    let t = (1.35 * s).max(1.1);
    // Top cap
    draw_line_aa(pixels, w, h, cx - 2.6 * s, cy - 4.8 * s, cx + 2.6 * s, cy - 4.8 * s, t, r, g, b, 1.0);
    // Pin body sides
    draw_line_aa(pixels, w, h, cx - 1.8 * s, cy - 4.6 * s, cx - 2.2 * s, cy - 0.6 * s, t, r, g, b, 1.0);
    draw_line_aa(pixels, w, h, cx + 1.8 * s, cy - 4.6 * s, cx + 2.2 * s, cy - 0.6 * s, t, r, g, b, 1.0);
    // Shoulder bar
    draw_line_aa(pixels, w, h, cx - 4.0 * s, cy + 0.6 * s, cx + 4.0 * s, cy + 0.6 * s, t, r, g, b, 1.0);
    draw_line_aa(pixels, w, h, cx - 2.2 * s, cy - 0.6 * s, cx - 3.8 * s, cy + 0.6 * s, t, r, g, b, 1.0);
    draw_line_aa(pixels, w, h, cx + 2.2 * s, cy - 0.6 * s, cx + 3.8 * s, cy + 0.6 * s, t, r, g, b, 1.0);
    // Needle
    draw_line_aa(pixels, w, h, cx, cy + 0.8 * s, cx, cy + 5.2 * s, t, r, g, b, 1.0);
}

fn draw_icon_close(
    pixels: &mut [u8],
    w: i32,
    h: i32,
    cx: f32,
    cy: f32,
    s: f32,
    rgb: (f32, f32, f32),
) {
    let (r, g, b) = rgb;
    let d = 3.8 * s;
    let t = (1.45 * s).max(1.2);
    draw_line_aa(pixels, w, h, cx - d, cy - d, cx + d, cy + d, t, r, g, b, 1.0);
    draw_line_aa(pixels, w, h, cx + d, cy - d, cx - d, cy + d, t, r, g, b, 1.0);
}

fn compute_layout(w: i32, h: i32, scale: f64) -> (Vec<ButtonRect>, Vec<(i32, i32, i32)>) {
    let s = scale.clamp(0.75, 4.0);
    let pad_x = (4.0 * s).round() as f64;
    let pad_y = (2.0 * s).round() as i32;
    let top = pad_y.max(2);
    let bottom = (h - pad_y).max(top + 8);

    // Relative logical slot widths summing to 302 (with 4px outer padding each side = 310).
    let avail = (w as f64 - pad_x * 2.0).max(120.0);
    let unit = avail / 302.0;

    let mut cursor = pad_x;
    let mut take = |logical_w: f64| -> (i32, i32) {
        let l = cursor.round() as i32;
        cursor += logical_w * unit;
        let r = cursor.round() as i32;
        (l, r.max(l + 1))
    };

    let (cap_l, cap_r) = take(84.0);
    let (sep1_l, sep1_r) = take(7.0);
    let (sas_l, sas_r) = take(52.0);
    let _ = take(2.0);
    let (fs_l, fs_r) = take(28.0);
    let _ = take(2.0);
    let (stats_l, stats_r) = take(28.0);
    let _ = take(2.0);
    let (mute_l, mute_r) = take(28.0);
    let _ = take(2.0);
    let (pip_l, pip_r) = take(28.0);
    let (sep2_l, sep2_r) = take(7.0);
    let (cls_l, cls_r) = take(30.0);

    let buttons = vec![
        ButtonRect { btn: PillButton::ToggleCapture, left: cap_l, top, right: cap_r, bottom },
        ButtonRect { btn: PillButton::SendSas, left: sas_l, top, right: sas_r, bottom },
        ButtonRect { btn: PillButton::ToggleFullscreen, left: fs_l, top, right: fs_r, bottom },
        ButtonRect { btn: PillButton::ToggleStats, left: stats_l, top, right: stats_r, bottom },
        ButtonRect { btn: PillButton::ToggleMute, left: mute_l, top, right: mute_r, bottom },
        ButtonRect { btn: PillButton::TogglePip, left: pip_l, top, right: pip_r, bottom },
        ButtonRect { btn: PillButton::Disconnect, left: cls_l, top, right: cls_r, bottom },
    ];
    let sep_top = top + ((bottom - top) / 5).max(2);
    let sep_bot = bottom - ((bottom - top) / 5).max(2);
    let seps = vec![
        ((sep1_l + sep1_r) / 2, sep_top, sep_bot),
        ((sep2_l + sep2_r) / 2, sep_top, sep_bot),
    ];
    (buttons, seps)
}

unsafe fn render_and_apply(
    hwnd: HWND,
    state: &PillVisualState,
    buttons: &[ButtonRect],
    seps: &[(i32, i32, i32)],
    hovered: Option<PillButton>,
    pressed: Option<PillButton>,
    w: i32,
    h: i32,
    scale: f64,
) {
    if w <= 0 || h <= 0 {
        return;
    }
    let s = scale.clamp(0.75, 4.0) as f32;
    let byte_len = (w as usize) * (h as usize) * 4;
    let mut pixels = vec![0u8; byte_len];

    let (bg_r, bg_g, bg_b, bg_a, border_rgb, border_a, fg_rgb, active_bg, active_fg, hover_rgb, hover_a, sep_rgb, sep_a, danger_rgb, danger_bg) =
        if state.is_dark {
            (
                22.0_f32, 26.0_f32, 36.0_f32, 0.94_f32,
                (255.0_f32, 255.0_f32, 255.0_f32), 0.16_f32,
                (241.0_f32, 245.0_f32, 249.0_f32),
                (56.0_f32, 189.0_f32, 248.0_f32, 0.24_f32),
                (125.0_f32, 211.0_f32, 252.0_f32),
                (255.0_f32, 255.0_f32, 255.0_f32), 0.12_f32,
                (255.0_f32, 255.0_f32, 255.0_f32), 0.16_f32,
                (248.0_f32, 113.0_f32, 113.0_f32),
                (239.0_f32, 68.0_f32, 68.0_f32, 0.24_f32),
            )
        } else {
            (
                248.0_f32, 250.0_f32, 252.0_f32, 0.95_f32,
                (15.0_f32, 23.0_f32, 42.0_f32), 0.16_f32,
                (15.0_f32, 23.0_f32, 42.0_f32),
                (2.0_f32, 132.0_f32, 199.0_f32, 0.16_f32),
                (2.0_f32, 132.0_f32, 199.0_f32),
                (15.0_f32, 23.0_f32, 42.0_f32), 0.09_f32,
                (15.0_f32, 23.0_f32, 42.0_f32), 0.14_f32,
                (220.0_f32, 38.0_f32, 38.0_f32),
                (220.0_f32, 38.0_f32, 38.0_f32, 0.14_f32),
            )
        };

    // Capsule body & subtle 1px border
    let hw = w as f32 * 0.5;
    let hh = h as f32 * 0.5;
    let radius = (hh - 0.5).max(4.0);
    for y in 0..h {
        let py = y as f32 + 0.5 - hh;
        for x in 0..w {
            let px = x as f32 + 0.5 - hw;
            let dist = rounded_rect_sdf(px, py, hw - 0.5, hh - 0.5, radius);
            let outer_cov = (0.5 - dist).clamp(0.0, 1.0);
            if outer_cov <= 0.001 {
                continue;
            }
            let idx = ((y * w + x) * 4) as usize;
            blend_rgba(&mut pixels, idx, bg_r, bg_g, bg_b, bg_a * outer_cov);
            // 1px inner border ring
            let inner_cov = (0.5 - (dist + 1.0)).clamp(0.0, 1.0);
            let ring = (outer_cov - inner_cov).clamp(0.0, 1.0);
            if ring > 0.001 {
                blend_rgba(
                    &mut pixels,
                    idx,
                    border_rgb.0,
                    border_rgb.1,
                    border_rgb.2,
                    border_a * ring,
                );
            }
        }
    }

    // Separators
    for &(sx, sy0, sy1) in seps {
        if sx >= 0 && sx < w {
            for y in sy0.max(0)..sy1.min(h) {
                let idx = ((y * w + sx) * 4) as usize;
                blend_rgba(&mut pixels, idx, sep_rgb.0, sep_rgb.1, sep_rgb.2, sep_a);
            }
        }
    }

    // Button backgrounds
    for br in buttons {
        let is_on = match br.btn {
            PillButton::ToggleFullscreen => state.fullscreen,
            PillButton::ToggleStats => state.stats_hud,
            PillButton::ToggleMute => state.muted,
            PillButton::TogglePip => state.always_on_top,
            _ => false,
        };
        let is_hover = hovered == Some(br.btn);
        let is_press = pressed == Some(br.btn);
        let r = ((br.bottom - br.top) as f32) * 0.5;
        if br.btn == PillButton::Disconnect && (is_hover || is_press) {
            let a = if is_press { danger_bg.3 * 1.3 } else { danger_bg.3 };
            fill_round_rect(
                &mut pixels,
                w,
                h,
                br.left as f32,
                br.top as f32,
                br.right as f32,
                br.bottom as f32,
                r,
                danger_bg.0,
                danger_bg.1,
                danger_bg.2,
                a.min(0.45),
            );
        } else if is_on {
            let a = if is_press {
                active_bg.3 * 1.35
            } else if is_hover {
                active_bg.3 * 1.15
            } else {
                active_bg.3
            };
            fill_round_rect(
                &mut pixels,
                w,
                h,
                br.left as f32,
                br.top as f32,
                br.right as f32,
                br.bottom as f32,
                r,
                active_bg.0,
                active_bg.1,
                active_bg.2,
                a.min(0.45),
            );
        } else if is_hover || is_press {
            let a = if is_press { hover_a * 1.4 } else { hover_a };
            fill_round_rect(
                &mut pixels,
                w,
                h,
                br.left as f32,
                br.top as f32,
                br.right as f32,
                br.bottom as f32,
                r,
                hover_rgb.0,
                hover_rgb.1,
                hover_rgb.2,
                a.min(0.32),
            );
        }
    }

    // Status dot & vector icons
    for br in buttons {
        let cx = (br.left + br.right) as f32 * 0.5;
        let cy = (br.top + br.bottom) as f32 * 0.5;
        let icon_scale = (s * 0.88).clamp(0.75, 3.0);
        match br.btn {
            PillButton::ToggleCapture => {
                let dot_x = br.left as f32 + 12.0 * s;
                let dot_r = (3.3 * s).max(2.6);
                if state.captured {
                    draw_circle_aa(&mut pixels, w, h, dot_x, cy, dot_r + 1.8 * s, 34.0, 197.0, 94.0, 0.24);
                    draw_circle_aa(&mut pixels, w, h, dot_x, cy, dot_r, 34.0, 197.0, 94.0, 1.0);
                } else {
                    draw_circle_aa(&mut pixels, w, h, dot_x, cy, dot_r, 148.0, 163.0, 184.0, 1.0);
                }
            }
            PillButton::ToggleFullscreen => {
                let color = if state.fullscreen { active_fg } else { fg_rgb };
                draw_icon_fullscreen(&mut pixels, w, h, cx, cy, icon_scale, state.fullscreen, color);
            }
            PillButton::ToggleStats => {
                let color = if state.stats_hud { active_fg } else { fg_rgb };
                draw_icon_stats(&mut pixels, w, h, cx, cy, icon_scale, color);
            }
            PillButton::ToggleMute => {
                let color = if state.muted { active_fg } else { fg_rgb };
                draw_icon_speaker(&mut pixels, w, h, cx, cy, icon_scale, state.muted, color);
            }
            PillButton::TogglePip => {
                let color = if state.always_on_top { active_fg } else { fg_rgb };
                draw_icon_pin(&mut pixels, w, h, cx, cy, icon_scale, color);
            }
            PillButton::Disconnect => {
                let color = danger_rgb;
                draw_icon_close(&mut pixels, w, h, cx, cy, icon_scale, color);
            }
            PillButton::SendSas => {}
        }
    }

    // Text coverage mask for crisp anti-aliased Chinese text on premultiplied layered surface
    let screen_dc = GetDC(HWND::default());
    if screen_dc.0.is_null() {
        return;
    }
    let mem_dc = CreateCompatibleDC(screen_dc);
    if mem_dc.0.is_null() {
        let _ = ReleaseDC(HWND::default(), screen_dc);
        return;
    }

    let font_h = -((11.5 * s).round().max(10.0) as i32);
    let wide_font = to_wide_null("Microsoft YaHei UI");
    let font = CreateFontW(
        font_h,
        0,
        0,
        0,
        FW_MEDIUM.0 as i32,
        0,
        0,
        0,
        DEFAULT_CHARSET.0 as u32,
        OUT_DEFAULT_PRECIS.0 as u32,
        CLIP_DEFAULT_PRECIS.0 as u32,
        ANTIALIASED_QUALITY.0 as u32,
        DEFAULT_PITCH.0 as u32 | FF_DONTCARE.0 as u32,
        PCWSTR(wide_font.as_ptr()),
    );
    let old_font = if !font.0.is_null() {
        SelectObject(mem_dc, HGDIOBJ(font.0))
    } else {
        HGDIOBJ::default()
    };

    let bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            biSizeImage: 0,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
        },
        bmiColors: [Default::default()],
    };

    let mut text_bits: *mut c_void = std::ptr::null_mut();
    let text_bmp = match CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut text_bits, None, 0) {
        Ok(bmp) if !bmp.0.is_null() && !text_bits.is_null() => bmp,
        Ok(bmp) => {
            if !bmp.0.is_null() {
                let _ = DeleteObject(HGDIOBJ(bmp.0));
            }
            if !font.0.is_null() {
                let _ = SelectObject(mem_dc, old_font);
                let _ = DeleteObject(HGDIOBJ(font.0));
            }
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(HWND::default(), screen_dc);
            return;
        }
        Err(_) => {
            if !font.0.is_null() {
                let _ = SelectObject(mem_dc, old_font);
                let _ = DeleteObject(HGDIOBJ(font.0));
            }
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(HWND::default(), screen_dc);
            return;
        }
    };
    let old_bmp = SelectObject(mem_dc, HGDIOBJ(text_bmp.0));
    std::ptr::write_bytes(text_bits as *mut u8, 0, byte_len);

    let _ = SetBkMode(mem_dc, TRANSPARENT);
    let _ = SetTextColor(mem_dc, COLORREF(0x00FF_FFFF));

    for br in buttons {
        let (label, text_left) = match br.btn {
            PillButton::ToggleCapture => (
                if state.captured { "已捕获" } else { "本地模式" },
                br.left + (18.0 * s).round() as i32,
            ),
            PillButton::SendSas => ("安全键", br.left),
            _ => continue,
        };
        let mut wide = to_wide_null(label);
        let text_len = wide.len().saturating_sub(1);
        let mut rc = RECT {
            left: text_left,
            top: br.top,
            right: br.right - (2.0 * s).round() as i32,
            bottom: br.bottom,
        };
        let _ = DrawTextW(
            mem_dc,
            &mut wide[..text_len],
            &mut rc,
            DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX,
        );
    }

    let text_slice = std::slice::from_raw_parts(text_bits as *const u8, byte_len);
    for i in (0..byte_len).step_by(4) {
        let cov_byte = text_slice[i].max(text_slice[i + 1]).max(text_slice[i + 2]);
        if cov_byte > 0 {
            let cov = cov_byte as f32 / 255.0;
            blend_rgba(&mut pixels, i, fg_rgb.0, fg_rgb.1, fg_rgb.2, cov);
        }
    }

    // Blit final premultiplied BGRA onto the DIB and commit with UpdateLayeredWindow
    std::ptr::copy_nonoverlapping(pixels.as_ptr(), text_bits as *mut u8, byte_len);

    let pt_src = POINT { x: 0, y: 0 };
    let size = SIZE { cx: w, cy: h };
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };
    let _ = UpdateLayeredWindow(
        hwnd,
        screen_dc,
        None,
        Some(&size),
        mem_dc,
        Some(&pt_src),
        COLORREF(0),
        Some(&blend),
        ULW_ALPHA,
    );

    let _ = SelectObject(mem_dc, old_bmp);
    let _ = DeleteObject(HGDIOBJ(text_bmp.0));
    if !font.0.is_null() {
        let _ = SelectObject(mem_dc, old_font);
        let _ = DeleteObject(HGDIOBJ(font.0));
    }
    let _ = DeleteDC(mem_dc);
    let _ = ReleaseDC(HWND::default(), screen_dc);
}

unsafe fn create_ui_font(logical_px: f32, s: f32, weight: i32) -> windows::Win32::Graphics::Gdi::HFONT {
    let font_h = -((logical_px * s).round().max(9.0) as i32);
    let wide_font = to_wide_null("Microsoft YaHei UI");
    CreateFontW(
        font_h,
        0,
        0,
        0,
        weight,
        0,
        0,
        0,
        DEFAULT_CHARSET.0 as u32,
        OUT_DEFAULT_PRECIS.0 as u32,
        CLIP_DEFAULT_PRECIS.0 as u32,
        ANTIALIASED_QUALITY.0 as u32,
        DEFAULT_PITCH.0 as u32 | FF_DONTCARE.0 as u32,
        PCWSTR(wide_font.as_ptr()),
    )
}

unsafe fn render_loading_and_apply(
    hwnd: HWND,
    state: &LoadingVisualState,
    w: i32,
    h: i32,
    scale: f64,
    phase: f32,
) {
    if w <= 0 || h <= 0 {
        return;
    }
    let s = scale.clamp(0.75, 4.0) as f32;
    let byte_len = (w as usize) * (h as usize) * 4;
    let mut pixels = vec![0u8; byte_len];

    let (bg_r, bg_g, bg_b, bg_a, border_rgb, border_a, title_rgb, muted_rgb, muted_a, track_rgb, track_a, accent_rgb) =
        if state.is_dark {
            (
                23.0_f32, 28.0_f32, 39.0_f32, 0.95_f32,
                (255.0_f32, 255.0_f32, 255.0_f32), 0.14_f32,
                (241.0_f32, 245.0_f32, 249.0_f32),
                (203.0_f32, 213.0_f32, 225.0_f32), 0.72_f32,
                (255.0_f32, 255.0_f32, 255.0_f32), 0.10_f32,
                (56.0_f32, 189.0_f32, 248.0_f32),
            )
        } else {
            (
                255.0_f32, 255.0_f32, 255.0_f32, 0.97_f32,
                (15.0_f32, 23.0_f32, 42.0_f32), 0.12_f32,
                (15.0_f32, 23.0_f32, 42.0_f32),
                (51.0_f32, 65.0_f32, 85.0_f32), 0.75_f32,
                (15.0_f32, 23.0_f32, 42.0_f32), 0.08_f32,
                (2.0_f32, 132.0_f32, 199.0_f32),
            )
        };

    // Rounded card background + 1px inner border
    let hw = w as f32 * 0.5;
    let hh = h as f32 * 0.5;
    let radius = (14.0 * s).min(hw).min(hh);
    for y in 0..h {
        let py = y as f32 + 0.5 - hh;
        for x in 0..w {
            let px = x as f32 + 0.5 - hw;
            let dist = rounded_rect_sdf(px, py, hw - 0.5, hh - 0.5, radius);
            let outer_cov = (0.5 - dist).clamp(0.0, 1.0);
            if outer_cov <= 0.001 {
                continue;
            }
            let idx = ((y * w + x) * 4) as usize;
            blend_rgba(&mut pixels, idx, bg_r, bg_g, bg_b, bg_a * outer_cov);
            let inner_cov = (0.5 - (dist + 1.0)).clamp(0.0, 1.0);
            let ring = (outer_cov - inner_cov).clamp(0.0, 1.0);
            if ring > 0.001 {
                blend_rgba(
                    &mut pixels,
                    idx,
                    border_rgb.0,
                    border_rgb.1,
                    border_rgb.2,
                    border_a * ring,
                );
            }
        }
    }

    // Indeterminate sliding progress bar
    let pad_x = 28.0 * s;
    let bar_l = pad_x;
    let bar_r = (w as f32 - pad_x).max(bar_l + 20.0);
    let bar_w = bar_r - bar_l;
    let bar_h = (4.0 * s).max(3.0);
    let bar_t = 76.0 * s;
    let bar_b = bar_t + bar_h;
    let bar_rad = bar_h * 0.5;
    fill_round_rect(
        &mut pixels,
        w,
        h,
        bar_l,
        bar_t,
        bar_r,
        bar_b,
        bar_rad,
        track_rgb.0,
        track_rgb.1,
        track_rgb.2,
        track_a,
    );

    let p = phase.rem_euclid(1.0);
    // Ease-in-out glide across track width
    let eased = p * p * (3.0 - 2.0 * p);
    let seg_w = bar_w * 0.36;
    let raw_l = bar_l - seg_w + (bar_w + seg_w) * eased;
    let seg_l = raw_l.max(bar_l);
    let seg_r = (raw_l + seg_w).min(bar_r);
    if seg_r > seg_l + 1.0 {
        fill_round_rect(
            &mut pixels,
            w,
            h,
            seg_l,
            bar_t,
            seg_r,
            bar_b,
            bar_rad,
            accent_rgb.0,
            accent_rgb.1,
            accent_rgb.2,
            0.98,
        );
    }

    let screen_dc = GetDC(HWND::default());
    if screen_dc.0.is_null() {
        return;
    }
    let mem_dc = CreateCompatibleDC(screen_dc);
    if mem_dc.0.is_null() {
        let _ = ReleaseDC(HWND::default(), screen_dc);
        return;
    }

    let bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            biSizeImage: 0,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
        },
        bmiColors: [Default::default()],
    };

    let mut text_bits: *mut c_void = std::ptr::null_mut();
    let text_bmp = match CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut text_bits, None, 0) {
        Ok(bmp) if !bmp.0.is_null() && !text_bits.is_null() => bmp,
        Ok(bmp) => {
            if !bmp.0.is_null() {
                let _ = DeleteObject(HGDIOBJ(bmp.0));
            }
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(HWND::default(), screen_dc);
            return;
        }
        Err(_) => {
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(HWND::default(), screen_dc);
            return;
        }
    };
    let old_bmp = SelectObject(mem_dc, HGDIOBJ(text_bmp.0));
    let _ = SetBkMode(mem_dc, TRANSPARENT);
    let _ = SetTextColor(mem_dc, COLORREF(0x00FF_FFFF));

    let text_l = (20.0 * s).round() as i32;
    let text_r = (w - text_l).max(text_l + 20);
    let draw_line = |text: &str,
                     top_lp: f32,
                     bot_lp: f32,
                     font_px: f32,
                     weight: i32,
                     rgb: (f32, f32, f32),
                     alpha: f32,
                     dst: &mut [u8]| {
        if text.is_empty() {
            return;
        }
        std::ptr::write_bytes(text_bits as *mut u8, 0, byte_len);
        let font = create_ui_font(font_px, s, weight);
        let old_font = if !font.0.is_null() {
            SelectObject(mem_dc, HGDIOBJ(font.0))
        } else {
            HGDIOBJ::default()
        };
        let mut wide = to_wide_null(text);
        let text_len = wide.len().saturating_sub(1);
        let mut rc = RECT {
            left: text_l,
            top: (top_lp * s).round() as i32,
            right: text_r,
            bottom: (bot_lp * s).round() as i32,
        };
        let _ = DrawTextW(
            mem_dc,
            &mut wide[..text_len],
            &mut rc,
            DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX | DT_END_ELLIPSIS,
        );
        let text_slice = std::slice::from_raw_parts(text_bits as *const u8, byte_len);
        let y0 = rc.top.max(0);
        let y1 = rc.bottom.min(h);
        for y in y0..y1 {
            let row_off = (y * w * 4) as usize;
            for x in text_l.max(0)..text_r.min(w) {
                let i = row_off + (x * 4) as usize;
                let cov_byte = text_slice[i].max(text_slice[i + 1]).max(text_slice[i + 2]);
                if cov_byte > 0 {
                    blend_rgba(dst, i, rgb.0, rgb.1, rgb.2, (cov_byte as f32 / 255.0) * alpha);
                }
            }
        }
        if !font.0.is_null() {
            let _ = SelectObject(mem_dc, old_font);
            let _ = DeleteObject(HGDIOBJ(font.0));
        }
    };

    let title = format!("正在连接 {}…", state.name);
    draw_line(&title, 20.0, 48.0, 14.5, FW_SEMIBOLD.0 as i32, title_rgb, 1.0, &mut pixels);
    draw_line(&state.host, 48.0, 68.0, 11.5, FW_NORMAL.0 as i32, muted_rgb, muted_a, &mut pixels);
    draw_line(
        "正在建立安全连接并加载远程桌面，请稍候",
        88.0,
        112.0,
        11.0,
        FW_NORMAL.0 as i32,
        muted_rgb,
        muted_a,
        &mut pixels,
    );

    std::ptr::copy_nonoverlapping(pixels.as_ptr(), text_bits as *mut u8, byte_len);

    let pt_src = POINT { x: 0, y: 0 };
    let size = SIZE { cx: w, cy: h };
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };
    let _ = UpdateLayeredWindow(
        hwnd,
        screen_dc,
        None,
        Some(&size),
        mem_dc,
        Some(&pt_src),
        COLORREF(0),
        Some(&blend),
        ULW_ALPHA,
    );

    let _ = SelectObject(mem_dc, old_bmp);
    let _ = DeleteObject(HGDIOBJ(text_bmp.0));
    let _ = DeleteDC(mem_dc);
    let _ = ReleaseDC(HWND::default(), screen_dc);
}

unsafe extern "system" fn loading_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
        WM_LOADING_UPDATE => {
            let payload = shared().lock().ok().and_then(|mut g| g.loading_pending.take());
            let Some(p) = payload else {
                return LRESULT(0);
            };
            let (phase, start_timer) = LOADING_RUNTIME.with(|cell| {
                if let Ok(mut rt) = cell.lock() {
                    rt.state = Some(p.state.clone());
                    rt.w = p.w;
                    rt.h = p.h;
                    rt.scale = p.scale;
                    rt.visible = true;
                    let need = !rt.timer_running;
                    rt.timer_running = true;
                    (rt.phase, need)
                } else {
                    (0.0, false)
                }
            });
            render_loading_and_apply(hwnd, &p.state, p.w, p.h, p.scale, phase);
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                p.x,
                p.y,
                p.w,
                p.h,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
            if start_timer {
                let _ = SetTimer(hwnd, LOADING_TIMER_ID, LOADING_TIMER_MS, None);
            }
            if let Ok(mut g) = shared().lock() {
                g.loading_visible = true;
                g.loading_device_id = Some(p.state.device_id.clone());
                g.loading_last_rect = Some((p.x, p.y, p.w, p.h));
                g.loading_last_state = Some(p.state);
            }
            LRESULT(0)
        }
        WM_TIMER => {
            if wparam.0 == LOADING_TIMER_ID {
                let snap = LOADING_RUNTIME.with(|cell| {
                    let mut rt = cell.lock().ok()?;
                    if !rt.visible {
                        return None;
                    }
                    rt.phase = (rt.phase + 0.028) % 1.0;
                    let st = rt.state.clone()?;
                    Some((st, rt.w, rt.h, rt.scale, rt.phase))
                });
                if let Some((st, w, h, scale, phase)) = snap {
                    render_loading_and_apply(hwnd, &st, w, h, scale, phase);
                }
            }
            LRESULT(0)
        }
        WM_LOADING_HIDE => {
            let _ = KillTimer(hwnd, LOADING_TIMER_ID);
            LOADING_RUNTIME.with(|cell| {
                if let Ok(mut rt) = cell.lock() {
                    rt.visible = false;
                    rt.timer_running = false;
                }
            });
            let _ = SetWindowPos(
                hwnd,
                HWND::default(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_HIDEWINDOW,
            );
            if let Ok(mut g) = shared().lock() {
                g.loading_visible = false;
                g.loading_last_rect = None;
            }
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn hit_test_button(x: i32, y: i32, buttons: &[ButtonRect]) -> Option<PillButton> {
    buttons.iter().find(|b| b.contains(x, y)).map(|b| b.btn)
}

unsafe fn redraw_from_runtime(hwnd: HWND) {
    let snapshot = PILL_RUNTIME.with(|cell| {
        let rt = cell.lock().ok()?;
        let state = rt.state.clone()?;
        Some((state, rt.buttons.clone(), rt.seps.clone(), rt.hovered, rt.pressed, rt.w, rt.h, rt.scale))
    });
    if let Some((state, buttons, seps, hovered, pressed, w, h, scale)) = snapshot {
        render_and_apply(hwnd, &state, &buttons, &seps, hovered, pressed, w, h, scale);
    }
}

unsafe extern "system" fn pill_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
        WM_SETCURSOR => {
            let over_btn = PILL_RUNTIME
                .with(|cell| cell.lock().ok().and_then(|rt| rt.hovered))
                .is_some();
            let cursor_id = if over_btn { IDC_HAND } else { IDC_ARROW };
            if let Ok(cur) = LoadCursorW(None, cursor_id) {
                let _ = SetCursor(cur);
                return LRESULT(1);
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_MOUSEMOVE => {
            let lx = (lparam.0 & 0xFFFF) as i16 as i32;
            let ly = ((lparam.0 >> 16) & 0xFFFF) as i16 as i32;
            let (changed, need_track) = PILL_RUNTIME.with(|cell| {
                let Ok(mut rt) = cell.lock() else {
                    return (false, false);
                };
                let next_hover = hit_test_button(lx, ly, &rt.buttons);
                let changed = rt.hovered != next_hover;
                rt.hovered = next_hover;
                let need_track = !rt.tracking_leave;
                rt.tracking_leave = true;
                (changed, need_track)
            });
            if need_track {
                let mut tme = TRACKMOUSEEVENT {
                    cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE,
                    hwndTrack: hwnd,
                    dwHoverTime: 0,
                };
                let _ = TrackMouseEvent(&mut tme);
            }
            if changed {
                redraw_from_runtime(hwnd);
            }
            LRESULT(0)
        }
        WM_MOUSELEAVE => {
            let changed = PILL_RUNTIME.with(|cell| {
                let Ok(mut rt) = cell.lock() else {
                    return false;
                };
                rt.tracking_leave = false;
                let c = rt.hovered.is_some() || rt.pressed.is_some();
                rt.hovered = None;
                rt.pressed = None;
                c
            });
            if changed {
                redraw_from_runtime(hwnd);
            }
            LRESULT(0)
        }
        WM_LBUTTONDOWN => {
            let lx = (lparam.0 & 0xFFFF) as i16 as i32;
            let ly = ((lparam.0 >> 16) & 0xFFFF) as i16 as i32;
            let changed = PILL_RUNTIME.with(|cell| {
                let Ok(mut rt) = cell.lock() else {
                    return false;
                };
                let hit = hit_test_button(lx, ly, &rt.buttons);
                let c = rt.pressed != hit;
                rt.pressed = hit;
                c
            });
            if changed {
                redraw_from_runtime(hwnd);
            }
            LRESULT(0)
        }
        WM_LBUTTONUP => {
            let lx = (lparam.0 & 0xFFFF) as i16 as i32;
            let ly = ((lparam.0 >> 16) & 0xFFFF) as i16 as i32;
            let dispatch = PILL_RUNTIME.with(|cell| {
                let Ok(mut rt) = cell.lock() else {
                    return None;
                };
                let prev_pressed = rt.pressed.take();
                let hit = hit_test_button(lx, ly, &rt.buttons);
                let fire = prev_pressed.filter(|p| Some(*p) == hit);
                if let (Some(btn), Some(app), Some(st)) = (fire, rt.app.clone(), rt.state.clone()) {
                    Some((app, st.device_id, btn.action()))
                } else {
                    None
                }
            });
            redraw_from_runtime(hwnd);
            if let Some((app, device_id, action)) = dispatch {
                thread::spawn(move || {
                    let _ = crate::tailremote_viewer::execute_viewer_command(
                        &app, &device_id, action,
                    );
                });
            }
            LRESULT(0)
        }
        WM_PILL_UPDATE => {
            let payload = shared().lock().ok().and_then(|mut g| g.pending.take());
            let Some(p) = payload else {
                return LRESULT(0);
            };
            let (buttons, seps) = compute_layout(p.w, p.h, p.scale);
            let (hovered, pressed) = PILL_RUNTIME.with(|cell| {
                if let Ok(mut rt) = cell.lock() {
                    rt.app = Some(p.app);
                    rt.state = Some(p.state.clone());
                    rt.buttons = buttons.clone();
                    rt.seps = seps.clone();
                    rt.w = p.w;
                    rt.h = p.h;
                    rt.scale = p.scale;
                    (rt.hovered, rt.pressed)
                } else {
                    (None, None)
                }
            });
            render_and_apply(hwnd, &p.state, &buttons, &seps, hovered, pressed, p.w, p.h, p.scale);
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                p.x,
                p.y,
                p.w,
                p.h,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
            if let Ok(mut g) = shared().lock() {
                g.visible = true;
                g.last_rect = Some((p.x, p.y, p.w, p.h));
                g.last_state = Some(p.state);
            }
            LRESULT(0)
        }
        WM_PILL_HIDE => {
            PILL_RUNTIME.with(|cell| {
                if let Ok(mut rt) = cell.lock() {
                    rt.hovered = None;
                    rt.pressed = None;
                    rt.tracking_leave = false;
                }
            });
            let _ = SetWindowPos(
                hwnd,
                HWND::default(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_HIDEWINDOW,
            );
            if let Ok(mut g) = shared().lock() {
                g.visible = false;
                g.last_rect = None;
            }
            LRESULT(0)
        }
        WM_PILL_DESTROY => {
            let loading_raw = shared().lock().ok().map(|g| g.loading_hwnd_raw).unwrap_or(0);
            if loading_raw != 0 {
                let loading_hwnd = HWND(loading_raw as *mut c_void);
                let _ = KillTimer(loading_hwnd, LOADING_TIMER_ID);
                let _ = DestroyWindow(loading_hwnd);
            }
            let _ = DestroyWindow(hwnd);
            LRESULT(0)
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn ensure_pill_thread() {
    let should_spawn = shared()
        .lock()
        .map(|mut g| {
            if g.thread_started {
                false
            } else {
                g.thread_started = true;
                true
            }
        })
        .unwrap_or(false);
    if !should_spawn {
        return;
    }

    let spawned = thread::Builder::new()
        .name("alight-tr-pill-ui".into())
        .spawn(|| unsafe {
            let pill_class = to_wide_null("AlightTailremotePillWindow");
            let loading_class = to_wide_null("AlightTailremoteLoadingWindow");
            let hmodule = GetModuleHandleW(None).unwrap_or_default();
            let hinstance = HINSTANCE(hmodule.0);

            let wc_pill = WNDCLASSW {
                lpfnWndProc: Some(pill_wnd_proc),
                hInstance: hinstance,
                lpszClassName: PCWSTR(pill_class.as_ptr()),
                ..Default::default()
            };
            let _ = RegisterClassW(&wc_pill);

            let wc_loading = WNDCLASSW {
                lpfnWndProc: Some(loading_wnd_proc),
                hInstance: hinstance,
                lpszClassName: PCWSTR(loading_class.as_ptr()),
                ..Default::default()
            };
            let _ = RegisterClassW(&wc_loading);

            let hwnd = match CreateWindowExW(
                WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
                PCWSTR(pill_class.as_ptr()),
                PCWSTR(to_wide_null("Alight 远控控制条").as_ptr()),
                WS_POPUP,
                0,
                0,
                1,
                1,
                None,
                None,
                hinstance,
                None,
            ) {
                Ok(h) => h,
                Err(e) => {
                    logger::warn(
                        "tailremote-pill",
                        &format!("CreateWindowExW failed: {e}"),
                    );
                    if let Ok(mut g) = shared().lock() {
                        g.thread_started = false;
                        g.hwnd_raw = 0;
                        g.loading_hwnd_raw = 0;
                    }
                    return;
                }
            };

            let loading_hwnd = CreateWindowExW(
                WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
                PCWSTR(loading_class.as_ptr()),
                PCWSTR(to_wide_null("Alight 正在连接").as_ptr()),
                WS_POPUP,
                0,
                0,
                1,
                1,
                None,
                None,
                hinstance,
                None,
            )
            .ok();
            let loading_raw = loading_hwnd.map(|h| h.0 as isize).unwrap_or(0);

            let (flush_pill, flush_loading) = if let Ok(mut g) = shared().lock() {
                g.hwnd_raw = hwnd.0 as isize;
                g.loading_hwnd_raw = loading_raw;
                (g.pending.is_some(), g.loading_pending.is_some())
            } else {
                (false, false)
            };
            if flush_pill {
                let _ = PostMessageW(hwnd, WM_PILL_UPDATE, WPARAM(0), LPARAM(0));
            }
            if flush_loading && loading_raw != 0 {
                let _ = PostMessageW(
                    HWND(loading_raw as *mut c_void),
                    WM_LOADING_UPDATE,
                    WPARAM(0),
                    LPARAM(0),
                );
            }

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }

            if let Ok(mut g) = shared().lock() {
                if g.hwnd_raw == hwnd.0 as isize {
                    g.hwnd_raw = 0;
                    g.loading_hwnd_raw = 0;
                    g.thread_started = false;
                    g.visible = false;
                    g.last_rect = None;
                    g.last_state = None;
                    g.pending = None;
                    g.loading_visible = false;
                    g.loading_device_id = None;
                    g.loading_last_rect = None;
                    g.loading_last_state = None;
                    g.loading_pending = None;
                }
            }
        });

    if spawned.is_err() {
        if let Ok(mut g) = shared().lock() {
            g.thread_started = false;
        }
    }
}

pub fn show_or_update(
    app: &AppHandle,
    state: PillVisualState,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    scale: f64,
) {
    let rect = (x, y, w, h);
    let (hwnd_raw, unchanged) = match shared().lock() {
        Ok(mut g) => {
            let same = g.visible
                && g.last_rect == Some(rect)
                && g.last_state.as_ref() == Some(&state);
            if !same {
                g.pending = Some(PillUpdatePayload {
                    app: app.clone(),
                    state,
                    x,
                    y,
                    w,
                    h,
                    scale,
                });
            }
            (g.hwnd_raw, same)
        }
        Err(_) => return,
    };
    if unchanged {
        return;
    }
    ensure_pill_thread();
    if hwnd_raw != 0 {
        unsafe {
            let _ = PostMessageW(
                HWND(hwnd_raw as *mut c_void),
                WM_PILL_UPDATE,
                WPARAM(0),
                LPARAM(0),
            );
        }
    }
}

pub fn hide() {
    let hwnd_raw = match shared().lock() {
        Ok(mut g) => {
            g.pending = None;
            if !g.visible {
                return;
            }
            g.visible = false;
            g.last_rect = None;
            g.hwnd_raw
        }
        Err(_) => return,
    };
    if hwnd_raw != 0 {
        unsafe {
            let _ = PostMessageW(
                HWND(hwnd_raw as *mut c_void),
                WM_PILL_HIDE,
                WPARAM(0),
                LPARAM(0),
            );
        }
    }
}

pub fn show_loading(
    state: LoadingVisualState,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    scale: f64,
) {
    let rect = (x, y, w, h);
    let (loading_hwnd_raw, unchanged) = match shared().lock() {
        Ok(mut g) => {
            let same = g.loading_visible
                && g.loading_last_rect == Some(rect)
                && g.loading_last_state.as_ref() == Some(&state);
            if !same {
                g.loading_pending = Some(LoadingUpdatePayload {
                    state,
                    x,
                    y,
                    w,
                    h,
                    scale,
                });
            }
            (g.loading_hwnd_raw, same)
        }
        Err(_) => return,
    };
    if unchanged {
        return;
    }
    ensure_pill_thread();
    if loading_hwnd_raw != 0 {
        unsafe {
            let _ = PostMessageW(
                HWND(loading_hwnd_raw as *mut c_void),
                WM_LOADING_UPDATE,
                WPARAM(0),
                LPARAM(0),
            );
        }
    }
}

pub fn hide_loading(device_id: Option<&str>) {
    let loading_hwnd_raw = match shared().lock() {
        Ok(mut g) => {
            if let Some(target_dev) = device_id {
                let pending_matches = g
                    .loading_pending
                    .as_ref()
                    .is_some_and(|p| p.state.device_id == target_dev);
                let visible_matches = g.loading_device_id.as_deref() == Some(target_dev);
                if !pending_matches && !visible_matches {
                    return;
                }
            }
            g.loading_pending = None;
            if !g.loading_visible {
                return;
            }
            g.loading_visible = false;
            g.loading_last_rect = None;
            g.loading_hwnd_raw
        }
        Err(_) => return,
    };
    if loading_hwnd_raw != 0 {
        unsafe {
            let _ = PostMessageW(
                HWND(loading_hwnd_raw as *mut c_void),
                WM_LOADING_HIDE,
                WPARAM(0),
                LPARAM(0),
            );
        }
    }
}

pub fn destroy() {
    let hwnd_raw = match shared().lock() {
        Ok(mut g) => {
            g.pending = None;
            g.visible = false;
            g.last_rect = None;
            g.last_state = None;
            g.loading_pending = None;
            g.loading_visible = false;
            g.loading_device_id = None;
            g.loading_last_rect = None;
            g.loading_last_state = None;
            g.hwnd_raw
        }
        Err(_) => return,
    };
    if hwnd_raw != 0 {
        unsafe {
            let hwnd = HWND(hwnd_raw as *mut c_void);
            let _ = PostMessageW(hwnd, WM_PILL_DESTROY, WPARAM(0), LPARAM(0));
        }
    }
}

pub fn get_window_rect() -> Option<RECT> {
    let (hwnd_raw, visible) = shared()
        .lock()
        .ok()
        .map(|g| (g.hwnd_raw, g.visible))
        .unwrap_or((0, false));
    if !visible || hwnd_raw == 0 {
        return None;
    }
    let mut rc = RECT::default();
    unsafe { GetWindowRect(HWND(hwnd_raw as *mut c_void), &mut rc).ok()? };
    Some(rc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windowed_pill_docks_right_of_center_inside_titlebar() {
        let rect = compute_pill_rect((100, 80, 1380, 880), 1.0, false).expect("fits");
        let (x, y, w, h) = rect;
        assert_eq!(w, 310);
        assert_eq!(h, 24);
        assert_eq!(x, 1380 - 150 - 310);
        assert_eq!(y, 84);
        // Must stay strictly inside standard 31px titlebar height.
        assert!(y + h <= 80 + 31);
        // Must leave wide unobstructed titlebar area on the left for dragging.
        assert!(x - 100 >= 700);
    }

    #[test]
    fn windowed_pill_hides_when_window_too_narrow() {
        assert_eq!(compute_pill_rect((0, 0, 520, 400), 1.0, false), None);
    }

    #[test]
    fn windowed_pill_scales_on_hidpi() {
        let (x, y, w, h) = compute_pill_rect((0, 0, 1920, 1080), 1.5, false).expect("fits");
        assert_eq!(w, 465);
        assert_eq!(h, 36);
        assert_eq!(x, 1920 - 225 - 465);
        assert_eq!(y, 6);
    }

    #[test]
    fn fullscreen_pill_anchors_top_right() {
        let (x, y, w, h) = compute_pill_rect((0, 0, 1920, 1080), 1.0, true).expect("fits");
        assert_eq!(w, 324);
        assert_eq!(h, 30);
        assert_eq!(x, 1920 - 14 - 324);
        assert_eq!(y, 8);
    }

    #[test]
    fn layout_contains_toggle_stats_without_overlap() {
        let (buttons, _) = compute_layout(310, 24, 1.0);
        assert!(buttons.iter().any(|b| b.btn == PillButton::ToggleStats));
        for pair in buttons.windows(2) {
            assert!(pair[0].right <= pair[1].left);
            assert!(pair[0].right > pair[0].left);
        }
    }

    #[test]
    fn loading_rect_centers_scales_and_hides_when_too_small() {
        let (x, y, w, h) = compute_loading_rect((100, 80, 1380, 880), 1.0).expect("fits");
        assert_eq!(w, 340);
        assert_eq!(h, 124);
        assert_eq!(x, 100 + (1280 - 340) / 2);
        assert_eq!(y, 80 + (800 - 124) / 2 + 12);

        let (hx, hy, hw, hh) = compute_loading_rect((0, 0, 1920, 1080), 1.5).expect("hidpi fits");
        assert_eq!(hw, 510);
        assert_eq!(hh, 186);
        assert_eq!(hx, (1920 - 510) / 2);
        assert_eq!(hy, (1080 - 186) / 2 + 18);

        assert_eq!(compute_loading_rect((0, 0, 300, 300), 1.0), None);
        assert_eq!(compute_loading_rect((0, 0, 600, 150), 1.0), None);
    }
}
