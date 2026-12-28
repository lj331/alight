use std::ffi::c_void;
use std::mem::size_of;
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Instant;
use tauri::AppHandle;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject, DrawTextW,
    GetDC, ReleaseDC, SelectObject, SetBkMode, SetTextColor, AC_SRC_ALPHA, AC_SRC_OVER,
    ANTIALIASED_QUALITY, BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION,
    CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH, DIB_RGB_COLORS, DT_CALCRECT,
    DT_EDITCONTROL, DT_END_ELLIPSIS, DT_LEFT, DT_NOPREFIX, DT_SINGLELINE, DT_WORDBREAK,
    FF_DONTCARE, FW_MEDIUM, HDC, HFONT, HGDIOBJ, OUT_DEFAULT_PRECIS, TRANSPARENT,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, KillTimer, PostMessageW,
    RegisterClassW, SetTimer, ShowWindow, TranslateMessage, UpdateLayeredWindow, MSG,
    SW_HIDE, SW_SHOWNOACTIVATE, ULW_ALPHA, WM_APP, WM_DESTROY, WM_TIMER, WNDCLASSW,
    WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
    WS_POPUP,
};

const WM_HUD_SHOW: u32 = WM_APP + 0x42;
const HUD_TIMER_ID: usize = 1;
const HUD_TIMER_MS: u32 = 16;

pub const HUD_FADE_IN_MS: u64 = 140;
pub const HUD_FADE_OUT_MS: u64 = 360;
pub const HUD_BASE_HOLD_MS: u64 = 1400;
pub const HUD_MAX_HOLD_MS: u64 = 4500;
pub const HUD_HOLD_END_MS: u64 = HUD_FADE_IN_MS + HUD_BASE_HOLD_MS;
pub const HUD_TOTAL_MS: u64 = HUD_HOLD_END_MS + HUD_FADE_OUT_MS;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HudKind {
    Success,
    Info,
    Warn,
}

impl HudKind {
    pub fn from_opt_str(raw: Option<&str>) -> Self {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("info") => Self::Info,
            Some("warn") | Some("warning") | Some("error") => Self::Warn,
            _ => Self::Success,
        }
    }

    fn glow_rgb(self) -> (f32, f32, f32) {
        match self {
            Self::Success => (45.0, 160.0, 110.0),
            Self::Info => (56.0, 189.0, 248.0),
            Self::Warn => (245.0, 158.0, 11.0),
        }
    }
}

/// Compute adaptive `(fade_in_ms, hold_end_ms, total_ms)` based on message length and severity.
pub fn compute_hud_timings(char_count: usize, kind: HudKind) -> (u64, u64, u64) {
    let extra_chars = char_count.saturating_sub(20) as u64;
    let mut hold_ms = HUD_BASE_HOLD_MS.saturating_add(extra_chars.saturating_mul(45));
    if kind == HudKind::Warn {
        hold_ms = hold_ms.saturating_add(600);
    }
    hold_ms = hold_ms.min(HUD_MAX_HOLD_MS);
    let fade_in_ms = HUD_FADE_IN_MS;
    let hold_end_ms = fade_in_ms + hold_ms;
    let total_ms = hold_end_ms + HUD_FADE_OUT_MS;
    (fade_in_ms, hold_end_ms, total_ms)
}

/// Pure animation curve with explicit phase boundaries.
pub fn compute_hud_alpha_for(
    elapsed_ms: u64,
    fade_in_ms: u64,
    hold_end_ms: u64,
    total_ms: u64,
) -> Option<u8> {
    if elapsed_ms >= total_ms {
        return None;
    }
    let ratio = if elapsed_ms < fade_in_ms && fade_in_ms > 0 {
        let t = (elapsed_ms as f64) / (fade_in_ms as f64);
        let inv = 1.0 - t;
        1.0 - inv * inv * inv
    } else if elapsed_ms < hold_end_ms {
        1.0
    } else {
        let fade_len = total_ms.saturating_sub(hold_end_ms).max(1) as f64;
        let t = ((elapsed_ms - hold_end_ms) as f64) / fade_len;
        let inv = (1.0 - t).max(0.0);
        inv * inv
    };
    Some((ratio.clamp(0.0, 1.0) * 255.0).round() as u8)
}

/// Default animation curve for short success/info messages.
#[cfg(test)]
pub fn compute_hud_alpha(elapsed_ms: u64) -> Option<u8> {
    compute_hud_alpha_for(elapsed_ms, HUD_FADE_IN_MS, HUD_HOLD_END_MS, HUD_TOTAL_MS)
}

#[derive(Clone)]
struct HudPayload {
    message: String,
    kind: HudKind,
    is_dark: bool,
    work_x: i32,
    work_y: i32,
    work_w: i32,
    work_h: i32,
    scale: f64,
}

struct RenderedHud {
    width: i32,
    height: i32,
    x: i32,
    y: i32,
    fade_in_ms: u64,
    hold_end_ms: u64,
    total_ms: u64,
    /// Premultiplied BGRA pixels
    pixels: Vec<u8>,
}

struct HudRuntime {
    started_at: Option<Instant>,
    timer_active: bool,
    current_alpha: u8,
    fade_in_ms: u64,
    hold_end_ms: u64,
    total_ms: u64,
    rendered: Option<RenderedHud>,
}

impl HudRuntime {
    fn new() -> Self {
        Self {
            started_at: None,
            timer_active: false,
            current_alpha: 0,
            fade_in_ms: HUD_FADE_IN_MS,
            hold_end_ms: HUD_HOLD_END_MS,
            total_ms: HUD_TOTAL_MS,
            rendered: None,
        }
    }
}

struct HudSender {
    hwnd_raw: isize,
}

static PENDING_PAYLOAD: OnceLock<Mutex<Option<HudPayload>>> = OnceLock::new();
static HUD_SENDER: OnceLock<HudSender> = OnceLock::new();

thread_local! {
    static HUD_RUNTIME: Mutex<HudRuntime> = Mutex::new(HudRuntime::new());
}

fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn pending_slot() -> &'static Mutex<Option<HudPayload>> {
    PENDING_PAYLOAD.get_or_init(|| Mutex::new(None))
}

fn rounded_rect_sdf(px: f32, py: f32, hw: f32, hh: f32, radius: f32) -> f32 {
    let qx = px.abs() - (hw - radius);
    let qy = py.abs() - (hh - radius);
    let outside = (qx.max(0.0) * qx.max(0.0) + qy.max(0.0) * qy.max(0.0)).sqrt();
    let inside = qx.max(qy).min(0.0);
    outside + inside - radius
}

unsafe fn cleanup_hud_gdi(mem_dc: HDC, screen_dc: HDC, font: HFONT, old_font: HGDIOBJ) {
    if !font.0.is_null() {
        let _ = SelectObject(mem_dc, old_font);
        let _ = DeleteObject(HGDIOBJ(font.0));
    }
    let _ = DeleteDC(mem_dc);
    let _ = ReleaseDC(HWND::default(), screen_dc);
}

fn render_hud_bitmap(payload: &HudPayload) -> Option<RenderedHud> {
    let scale = payload.scale.clamp(0.75, 4.0) as f32;
    let single_line_h = (46.0 * scale).round().max(36.0) as i32;
    let pad_left = (22.0 * scale).round().max(16.0) as i32;
    let pad_right = (20.0 * scale).round().max(14.0) as i32;
    let pad_y = (13.0 * scale).round().max(10.0) as i32;
    let min_w = (180.0 * scale).round().max(140.0) as i32;
    let max_w = ((560.0 * scale).round() as i32).min((payload.work_w - 48).max(min_w));
    let max_h = (payload.work_h / 3).max(single_line_h);
    let font_h = -((14.0 * scale).round().max(12.0) as i32);

    let char_count = payload.message.chars().count();
    let (fade_in_ms, hold_end_ms, total_ms) = compute_hud_timings(char_count, payload.kind);

    let wide_font = to_wide_null("Microsoft YaHei UI");
    let wide_msg = to_wide_null(&payload.message);
    let text_len = wide_msg.len().saturating_sub(1) as i32;

    unsafe {
        let screen_dc = GetDC(HWND::default());
        if screen_dc.0.is_null() {
            return None;
        }
        let mem_dc = CreateCompatibleDC(screen_dc);
        if mem_dc.0.is_null() {
            let _ = ReleaseDC(HWND::default(), screen_dc);
            return None;
        }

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

        let mut single_rc = RECT::default();
        let mut msg_buf = wide_msg.clone();
        if text_len > 0 {
            let _ = DrawTextW(
                mem_dc,
                &mut msg_buf[..text_len as usize],
                &mut single_rc,
                DT_CALCRECT | DT_SINGLELINE | DT_NOPREFIX,
            );
        }
        let single_w = (single_rc.right - single_rc.left).max(0);
        let single_h = (single_rc.bottom - single_rc.top).max(0);

        let is_multiline = payload.message.contains('\n') || (single_w + pad_left + pad_right > max_w);
        let (width, height, text_left, text_top, text_right, text_bottom) = if !is_multiline {
            let w = (single_w + pad_left + pad_right).clamp(min_w, max_w);
            let h = single_line_h.max(single_h + pad_y * 2);
            let avail_w = (w - pad_left - pad_right).max(1);
            let left = pad_left + ((avail_w - single_w) / 2).max(0);
            let top = ((h - single_h) / 2).max(0);
            (w, h, left, top, (w - pad_right).max(left + 1), (top + single_h + 4).min(h))
        } else {
            let w = max_w;
            let text_box_w = (w - pad_left - pad_right).max(80);
            let mut wrap_rc = RECT {
                left: 0,
                top: 0,
                right: text_box_w,
                bottom: 0,
            };
            let mut wrap_buf = wide_msg.clone();
            if text_len > 0 {
                let _ = DrawTextW(
                    mem_dc,
                    &mut wrap_buf[..text_len as usize],
                    &mut wrap_rc,
                    DT_CALCRECT | DT_WORDBREAK | DT_EDITCONTROL | DT_NOPREFIX,
                );
            }
            let wrapped_h = (wrap_rc.bottom - wrap_rc.top).max(single_h);
            let h = (wrapped_h + pad_y * 2).clamp(single_line_h, max_h);
            let top = ((h - wrapped_h) / 2).max(pad_y / 2);
            let bottom = (h - pad_y / 2).max(top + 1);
            (w, h, pad_left, top, (w - pad_right).max(pad_left + 1), bottom)
        };

        // Render white text onto black 32-bit DIB to extract coverage alpha cleanly
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height, // top-down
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
        let text_bmp = match CreateDIBSection(
            mem_dc,
            &bmi,
            DIB_RGB_COLORS,
            &mut text_bits,
            None,
            0,
        ) {
            Ok(bmp) if !bmp.0.is_null() && !text_bits.is_null() => bmp,
            Ok(bmp) => {
                if !bmp.0.is_null() {
                    let _ = DeleteObject(HGDIOBJ(bmp.0));
                }
                cleanup_hud_gdi(mem_dc, screen_dc, font, old_font);
                return None;
            }
            Err(_) => {
                cleanup_hud_gdi(mem_dc, screen_dc, font, old_font);
                return None;
            }
        };
        let old_bmp = SelectObject(mem_dc, HGDIOBJ(text_bmp.0));

        let byte_len = (width as usize) * (height as usize) * 4;
        std::ptr::write_bytes(text_bits as *mut u8, 0, byte_len);

        let _ = SetBkMode(mem_dc, TRANSPARENT);
        let _ = SetTextColor(mem_dc, COLORREF(0x00FF_FFFF));
        let mut draw_rc = RECT {
            left: text_left,
            top: text_top,
            right: text_right,
            bottom: text_bottom,
        };
        let mut draw_buf = wide_msg.clone();
        if text_len > 0 {
            let draw_flags = if is_multiline {
                DT_LEFT | DT_WORDBREAK | DT_EDITCONTROL | DT_NOPREFIX | DT_END_ELLIPSIS
            } else {
                DT_LEFT | DT_SINGLELINE | DT_NOPREFIX
            };
            let _ = DrawTextW(
                mem_dc,
                &mut draw_buf[..text_len as usize],
                &mut draw_rc,
                draw_flags,
            );
        }

        let text_slice = std::slice::from_raw_parts(text_bits as *const u8, byte_len);
        let mut pixels = vec![0u8; byte_len];

        let hw = (width as f32) * 0.5;
        let hh = (height as f32) * 0.5;
        let radius = 10.0 * scale;
        let (gr, gg, gb) = payload.kind.glow_rgb();
        let glow_ry = (height as f32) * 0.92;
        let glow_rx = (width as f32) * 0.58;

        // Solid opaque surface (alpha = 1.0) so text behind never bleeds through.
        let (base_r, base_g, base_b, border_rgb, border_alpha, text_rgb, glow_weight) =
            if payload.is_dark {
                (22.0_f32, 26.0_f32, 35.0_f32, 255.0_f32, 0.22_f32, (248.0_f32, 250.0_f32, 252.0_f32), 0.12_f32)
            } else {
                (255.0_f32, 255.0_f32, 255.0_f32, 15.0_f32, 0.22_f32, (15.0_f32, 23.0_f32, 42.0_f32), 0.08_f32)
            };

        // Left vertical accent indicator bar (3.5px rounded pill)
        let bar_w = 3.5 * scale;
        let bar_pad_x = 8.5 * scale;
        let bar_pad_y = (10.0 * scale).min((height as f32) * 0.28);
        let bar_cx = bar_pad_x + bar_w * 0.5 - hw;
        let bar_hw = bar_w * 0.5;
        let bar_hh = ((height as f32) * 0.5 - bar_pad_y).max(bar_hw);
        let bar_r = bar_hw;

        for y in 0..height {
            let py = (y as f32) + 0.5 - hh;
            let dy_top = (y as f32) / glow_ry;
            for x in 0..width {
                let px = (x as f32) + 0.5 - hw;
                let dist = rounded_rect_sdf(px, py, hw - 0.5, hh - 0.5, radius);
                let shape_cov = (0.5 - dist).clamp(0.0, 1.0);
                if shape_cov <= 0.001 {
                    continue;
                }

                // Soft solid-blended top radial tint by severity (alpha remains 1.0)
                let dx_glow = px / glow_rx;
                let radial = (1.0 - (dx_glow * dx_glow + dy_top * dy_top).sqrt()).clamp(0.0, 1.0);
                let glow_strength = radial * radial * glow_weight;

                let mut r = base_r * (1.0 - glow_strength) + gr * glow_strength;
                let mut g = base_g * (1.0 - glow_strength) + gg * glow_strength;
                let mut b = base_b * (1.0 - glow_strength) + gb * glow_strength;

                // Crisp 1px inner border around outer perimeter
                let border_band = ((dist + 1.15).clamp(0.0, 1.0)) * ((-dist + 0.25).clamp(0.0, 1.0));
                if border_band > 0.0 {
                    let ba = border_alpha * border_band;
                    r = r * (1.0 - ba) + border_rgb * ba;
                    g = g * (1.0 - ba) + border_rgb * ba;
                    b = b * (1.0 - ba) + border_rgb * ba;
                }

                // Left severity indicator bar
                let bar_dist = rounded_rect_sdf(px - bar_cx, py, bar_hw, bar_hh, bar_r);
                let bar_cov = (0.5 - bar_dist).clamp(0.0, 1.0);
                if bar_cov > 0.0 {
                    r = r * (1.0 - bar_cov) + gr * bar_cov;
                    g = g * (1.0 - bar_cov) + gg * bar_cov;
                    b = b * (1.0 - bar_cov) + gb * bar_cov;
                }

                let idx = ((y * width + x) * 4) as usize;
                // Extract GDI anti-aliased text coverage from green channel
                let text_cov = (text_slice[idx + 1] as f32) / 255.0;
                if text_cov > 0.0 {
                    r = r * (1.0 - text_cov) + text_rgb.0 * text_cov;
                    g = g * (1.0 - text_cov) + text_rgb.1 * text_cov;
                    b = b * (1.0 - text_cov) + text_rgb.2 * text_cov;
                }

                let final_a = shape_cov.clamp(0.0, 1.0);
                pixels[idx] = (b * final_a).round().clamp(0.0, 255.0) as u8;
                pixels[idx + 1] = (g * final_a).round().clamp(0.0, 255.0) as u8;
                pixels[idx + 2] = (r * final_a).round().clamp(0.0, 255.0) as u8;
                pixels[idx + 3] = (final_a * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }

        let _ = SelectObject(mem_dc, old_bmp);
        let _ = DeleteObject(HGDIOBJ(text_bmp.0));
        cleanup_hud_gdi(mem_dc, screen_dc, font, old_font);

        let bottom_offset = (88.0 * scale).round() as i32;
        let x = (payload.work_x + (payload.work_w - width) / 2)
            .clamp(payload.work_x + 8, (payload.work_x + payload.work_w - width - 8).max(payload.work_x));
        let y = (payload.work_y + payload.work_h - height - bottom_offset)
            .clamp(payload.work_y + 8, (payload.work_y + payload.work_h - height - 8).max(payload.work_y));

        Some(RenderedHud {
            width,
            height,
            x,
            y,
            fade_in_ms,
            hold_end_ms,
            total_ms,
            pixels,
        })
    }
}

fn present_layered_hud(hwnd: HWND, rendered: &RenderedHud, global_alpha: u8) {
    unsafe {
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
                biWidth: rendered.width,
                biHeight: -rendered.height,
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
        let mut bits: *mut c_void = std::ptr::null_mut();
        let dib = CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut bits, None, 0);
        if let Ok(bmp) = dib {
            if !bits.is_null() {
                std::ptr::copy_nonoverlapping(
                    rendered.pixels.as_ptr(),
                    bits as *mut u8,
                    rendered.pixels.len(),
                );
            }
            let old_bmp = SelectObject(mem_dc, HGDIOBJ(bmp.0));
            let dst = POINT {
                x: rendered.x,
                y: rendered.y,
            };
            let size = SIZE {
                cx: rendered.width,
                cy: rendered.height,
            };
            let src = POINT { x: 0, y: 0 };
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                BlendFlags: 0,
                SourceConstantAlpha: global_alpha,
                AlphaFormat: AC_SRC_ALPHA as u8,
            };
            let _ = UpdateLayeredWindow(
                hwnd,
                screen_dc,
                Some(&dst),
                Some(&size),
                mem_dc,
                Some(&src),
                COLORREF(0),
                Some(&blend),
                ULW_ALPHA,
            );
            let _ = SelectObject(mem_dc, old_bmp);
            let _ = DeleteObject(HGDIOBJ(bmp.0));
        }

        let _ = DeleteDC(mem_dc);
        let _ = ReleaseDC(HWND::default(), screen_dc);
    }
}

unsafe extern "system" fn hud_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_HUD_SHOW => {
            let payload = pending_slot().lock().ok().and_then(|mut g| g.take());
            let Some(payload) = payload else {
                return LRESULT(0);
            };
            let Some(rendered) = render_hud_bitmap(&payload) else {
                return LRESULT(0);
            };

            let initial_alpha = HUD_RUNTIME.with(|cell| {
                let mut rt = cell.lock().unwrap_or_else(|e| e.into_inner());
                let was_visible = rt.timer_active && rt.current_alpha > 0;
                let fade_in_ms = rendered.fade_in_ms;
                let hold_end_ms = rendered.hold_end_ms;
                let total_ms = rendered.total_ms;
                // Keep visible smoothly when replacing an active HUD message
                let start_offset = if was_visible { fade_in_ms } else { 0 };
                rt.started_at = Some(
                    Instant::now()
                        .checked_sub(std::time::Duration::from_millis(start_offset))
                        .unwrap_or_else(Instant::now),
                );
                rt.fade_in_ms = fade_in_ms;
                rt.hold_end_ms = hold_end_ms;
                rt.total_ms = total_ms;
                let alpha = compute_hud_alpha_for(start_offset, fade_in_ms, hold_end_ms, total_ms)
                    .unwrap_or(255);
                rt.current_alpha = alpha;
                rt.rendered = Some(rendered);
                if !rt.timer_active {
                    let _ = SetTimer(hwnd, HUD_TIMER_ID, HUD_TIMER_MS, None);
                    rt.timer_active = true;
                }
                alpha
            });

            HUD_RUNTIME.with(|cell| {
                let rt = cell.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(ref r) = rt.rendered {
                    present_layered_hud(hwnd, r, initial_alpha);
                }
            });
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            LRESULT(0)
        }
        WM_TIMER => {
            if wparam.0 == HUD_TIMER_ID {
                let step = HUD_RUNTIME.with(|cell| {
                    let mut rt = cell.lock().unwrap_or_else(|e| e.into_inner());
                    let Some(started) = rt.started_at else {
                        return None;
                    };
                    let elapsed = started.elapsed().as_millis() as u64;
                    match compute_hud_alpha_for(elapsed, rt.fade_in_ms, rt.hold_end_ms, rt.total_ms) {
                        Some(alpha) => {
                            rt.current_alpha = alpha;
                            Some(alpha)
                        }
                        None => {
                            rt.started_at = None;
                            rt.current_alpha = 0;
                            rt.rendered = None;
                            if rt.timer_active {
                                let _ = KillTimer(hwnd, HUD_TIMER_ID);
                                rt.timer_active = false;
                            }
                            None
                        }
                    }
                });

                match step {
                    Some(alpha) => {
                        HUD_RUNTIME.with(|cell| {
                            let rt = cell.lock().unwrap_or_else(|e| e.into_inner());
                            if let Some(ref r) = rt.rendered {
                                present_layered_hud(hwnd, r, alpha);
                            }
                        });
                    }
                    None => {
                        let _ = ShowWindow(hwnd, SW_HIDE);
                    }
                }
            }
            LRESULT(0)
        }
        WM_DESTROY => LRESULT(0),
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn ensure_hud_window() -> Option<HWND> {
    if let Some(sender) = HUD_SENDER.get() {
        if sender.hwnd_raw != 0 {
            return Some(HWND(sender.hwnd_raw as *mut c_void));
        }
        return None;
    }

    let (tx, rx) = std::sync::mpsc::sync_channel::<isize>(1);
    thread::Builder::new()
        .name("kite-hud".into())
        .spawn(move || unsafe {
            let class_name = to_wide_null("KiteNativeHudWindow");
            let hinst = match GetModuleHandleW(None) {
                Ok(h) => HINSTANCE(h.0),
                Err(_) => HINSTANCE::default(),
            };
            let wc = WNDCLASSW {
                lpfnWndProc: Some(hud_wnd_proc),
                hInstance: hinst,
                lpszClassName: PCWSTR(class_name.as_ptr()),
                ..Default::default()
            };
            let _ = RegisterClassW(&wc);

            let hwnd = CreateWindowExW(
                WS_EX_LAYERED
                    | WS_EX_TRANSPARENT
                    | WS_EX_TOPMOST
                    | WS_EX_TOOLWINDOW
                    | WS_EX_NOACTIVATE,
                PCWSTR(class_name.as_ptr()),
                PCWSTR(class_name.as_ptr()),
                WS_POPUP,
                0,
                0,
                1,
                1,
                HWND::default(),
                None,
                hinst,
                None,
            );
            let Ok(hwnd) = hwnd else {
                let _ = tx.send(0);
                return;
            };
            let _ = tx.send(hwnd.0 as isize);

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        })
        .ok()?;

    let raw = rx.recv().ok()?;
    let _ = HUD_SENDER.set(HudSender { hwnd_raw: raw });
    if raw == 0 {
        None
    } else {
        Some(HWND(raw as *mut c_void))
    }
}

pub fn show(app: &AppHandle, message: &str, kind: HudKind) {
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return;
    }
    let (work_x, work_y, work_w, work_h, scale) = crate::window::resolve_hud_monitor_rect(app);
    let is_dark = crate::window::current_effective_is_dark(app);
    let payload = HudPayload {
        message: trimmed.to_string(),
        kind,
        is_dark,
        work_x,
        work_y,
        work_w,
        work_h,
        scale,
    };
    if let Ok(mut slot) = pending_slot().lock() {
        *slot = Some(payload);
    }
    if let Some(hwnd) = ensure_hud_window() {
        unsafe {
            let _ = PostMessageW(hwnd, WM_HUD_SHOW, WPARAM(0), LPARAM(0));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hud_alpha_curve_fades_in_holds_and_fades_out() {
        assert_eq!(compute_hud_alpha(0), Some(0));
        let mid_in = compute_hud_alpha(70).unwrap();
        assert!(mid_in > 180 && mid_in < 255, "mid_in={mid_in}");
        assert_eq!(compute_hud_alpha(HUD_FADE_IN_MS), Some(255));
        assert_eq!(compute_hud_alpha(700), Some(255));
        assert_eq!(compute_hud_alpha(HUD_HOLD_END_MS - 1), Some(255));
        let mid_out = compute_hud_alpha(HUD_HOLD_END_MS + HUD_FADE_OUT_MS / 2).unwrap();
        assert!(mid_out > 40 && mid_out < 100, "mid_out={mid_out}");
        assert_eq!(compute_hud_alpha(HUD_TOTAL_MS), None);
        assert_eq!(compute_hud_alpha(2500), None);
    }

    #[test]
    fn hud_timings_scale_with_length_and_warn_kind() {
        let (fi_short, he_short, tot_short) = compute_hud_timings(8, HudKind::Success);
        assert_eq!(fi_short, HUD_FADE_IN_MS);
        assert_eq!(he_short - fi_short, HUD_BASE_HOLD_MS);
        assert_eq!(tot_short - he_short, HUD_FADE_OUT_MS);

        let (fi_warn, he_warn, tot_warn) = compute_hud_timings(60, HudKind::Warn);
        assert_eq!(fi_warn, HUD_FADE_IN_MS);
        let hold_warn = he_warn - fi_warn;
        // 1400 + 40*45 + 600 = 3800
        assert_eq!(hold_warn, 3800);
        assert_eq!(tot_warn, he_warn + HUD_FADE_OUT_MS);

        let (fi_huge, he_huge, _) = compute_hud_timings(300, HudKind::Warn);
        assert_eq!(he_huge - fi_huge, HUD_MAX_HOLD_MS);
    }

    #[test]
    fn hud_kind_parses_strings_safely() {
        assert_eq!(HudKind::from_opt_str(None), HudKind::Success);
        assert_eq!(HudKind::from_opt_str(Some("success")), HudKind::Success);
        assert_eq!(HudKind::from_opt_str(Some("info")), HudKind::Info);
        assert_eq!(HudKind::from_opt_str(Some("warn")), HudKind::Warn);
        assert_eq!(HudKind::from_opt_str(Some("error")), HudKind::Warn);
    }
}
