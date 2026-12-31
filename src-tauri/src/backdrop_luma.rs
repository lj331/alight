use serde::Serialize;
use std::ffi::c_void;
use std::mem::size_of;
use std::time::Instant;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
    SelectObject, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    COLORONCOLOR, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, SRCCOPY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
};

#[derive(Debug, Clone, Copy, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackdropLumaPayload {
    pub top: f32,
    pub body: f32,
    pub bottom: f32,
    pub overall: f32,
    pub active: bool,
    pub elapsed_us: u64,
    #[serde(default)]
    pub snap: bool,
    #[serde(default)]
    pub show_gen: u64,
}

fn guard_weight(v: f32) -> f32 {
    let t = ((v - 0.30) / (0.76 - 0.30)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

pub fn differs_materially(
    prev: Option<BackdropLumaPayload>,
    next: BackdropLumaPayload,
) -> bool {
    let prev_w = match prev {
        Some(p) if p.active => (guard_weight(p.top), guard_weight(p.body), guard_weight(p.bottom)),
        _ => (0.0, 0.0, 0.0),
    };
    let next_w = if next.active {
        (
            guard_weight(next.top),
            guard_weight(next.body),
            guard_weight(next.bottom),
        )
    } else {
        (0.0, 0.0, 0.0)
    };
    (prev_w.0 - next_w.0).abs() >= 0.06
        || (prev_w.1 - next_w.1).abs() >= 0.06
        || (prev_w.2 - next_w.2).abs() >= 0.06
}

#[derive(Debug, Clone)]
pub struct MonitorLumaGrid {
    pub origin_x: i32,
    pub origin_y: i32,
    pub phys_w: i32,
    pub phys_h: i32,
    pub grid_w: usize,
    pub grid_h: usize,
    pub lumas: Vec<u8>,
}

impl MonitorLumaGrid {
    pub fn query_rect(&self, x: i32, y: i32, w: i32, h: i32) -> Option<BackdropLumaPayload> {
        if w <= 0 || h <= 0 || self.phys_w <= 0 || self.phys_h <= 0 {
            return None;
        }
        if self.grid_w == 0 || self.grid_h == 0 || self.lumas.len() < self.grid_w * self.grid_h {
            return None;
        }
        let ix0 = x.max(self.origin_x);
        let iy0 = y.max(self.origin_y);
        let ix1 = (x.saturating_add(w)).min(self.origin_x.saturating_add(self.phys_w));
        let iy1 = (y.saturating_add(h)).min(self.origin_y.saturating_add(self.phys_h));
        let iw = (ix1 - ix0).max(0) as i64;
        let ih = (iy1 - iy0).max(0) as i64;
        let total = (w as i64) * (h as i64);
        if total <= 0 || (iw * ih) * 10 < total * 7 {
            return None;
        }

        let gx0 = (((ix0 - self.origin_x) as f64 / self.phys_w as f64) * self.grid_w as f64)
            .floor()
            .clamp(0.0, (self.grid_w - 1) as f64) as usize;
        let gx1 = (((ix1 - self.origin_x) as f64 / self.phys_w as f64) * self.grid_w as f64)
            .ceil()
            .clamp((gx0 + 1) as f64, self.grid_w as f64) as usize;
        let gy0 = (((iy0 - self.origin_y) as f64 / self.phys_h as f64) * self.grid_h as f64)
            .floor()
            .clamp(0.0, (self.grid_h - 1) as f64) as usize;
        let gy1 = (((iy1 - self.origin_y) as f64 / self.phys_h as f64) * self.grid_h as f64)
            .ceil()
            .clamp((gy0 + 1) as f64, self.grid_h as f64) as usize;

        let started = Instant::now();
        let sub_w = gx1 - gx0;
        let sub_h = gy1 - gy0;
        let mut sub = Vec::with_capacity(sub_w * sub_h);
        for row in gy0..gy1 {
            let base = row * self.grid_w;
            sub.extend_from_slice(&self.lumas[base + gx0..base + gx1]);
        }
        Some(build_payload_from_grid(
            &sub,
            sub_w,
            sub_h,
            started.elapsed().as_micros() as u64,
        ))
    }
}

pub fn virtual_screen_bounds() -> (i32, i32, i32, i32) {
    unsafe {
        let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        (vx, vy, vw, vh)
    }
}

pub fn aggregate_band_luma(values: &[f32]) -> f32 {
    if values.is_empty() {
        return 0.0;
    }
    let mut sum = 0.0f32;
    let mut sorted = Vec::with_capacity(values.len());
    for &v in values {
        let c = v.clamp(0.0, 1.0);
        sum += c;
        sorted.push(c);
    }
    sorted.sort_unstable_by(|a, b| a.total_cmp(b));
    let mean = sum / sorted.len() as f32;
    let p80 = sorted[(sorted.len() - 1) * 4 / 5];
    (0.55 * mean + 0.45 * p80).clamp(0.0, 1.0)
}

#[inline]
pub fn rgb_to_luma_u8(r: u8, g: u8, b: u8) -> u8 {
    ((77 * r as u32 + 150 * g as u32 + 29 * b as u32) >> 8) as u8
}

pub fn build_payload_from_grid(
    lumas: &[u8],
    w: usize,
    h: usize,
    elapsed_us: u64,
) -> BackdropLumaPayload {
    if w == 0 || h == 0 || lumas.len() < w * h {
        return BackdropLumaPayload::default();
    }
    let top_rows = (h * 3 / 16).max(1);
    let bottom_rows = (h * 3 / 16).max(1);
    let top_end = top_rows.min(h);
    let bottom_start = h.saturating_sub(bottom_rows).max(top_end);

    let mut top_vals = Vec::with_capacity(top_end * w);
    let mut body_vals = Vec::with_capacity((bottom_start - top_end) * w);
    let mut bottom_vals = Vec::with_capacity((h - bottom_start) * w);

    for row in 0..h {
        let start = row * w;
        let slice = &lumas[start..start + w];
        let target = if row < top_end {
            &mut top_vals
        } else if row >= bottom_start {
            &mut bottom_vals
        } else {
            &mut body_vals
        };
        for &px in slice {
            target.push(px as f32 / 255.0);
        }
    }

    let top = aggregate_band_luma(&top_vals);
    let body = if body_vals.is_empty() {
        (top + aggregate_band_luma(&bottom_vals)) * 0.5
    } else {
        aggregate_band_luma(&body_vals)
    };
    let bottom = if bottom_vals.is_empty() {
        body
    } else {
        aggregate_band_luma(&bottom_vals)
    };
    let overall = (top * 0.35 + body * 0.40 + bottom * 0.25)
        .max(top * 0.85)
        .max(bottom * 0.80)
        .max(body * 0.90)
        .clamp(0.0, 1.0);

    BackdropLumaPayload {
        top,
        body,
        bottom,
        overall,
        active: true,
        elapsed_us,
        snap: false,
        show_gen: 0,
    }
}

struct ScreenDcGuard(HDC);

impl ScreenDcGuard {
    fn acquire() -> Option<Self> {
        let dc = unsafe { GetDC(HWND::default()) };
        if dc.0.is_null() {
            None
        } else {
            Some(Self(dc))
        }
    }
}

impl Drop for ScreenDcGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = ReleaseDC(HWND::default(), self.0);
        }
    }
}

struct MemDcGuard(HDC);

impl MemDcGuard {
    fn create(compatible: HDC) -> Option<Self> {
        let dc = unsafe { CreateCompatibleDC(compatible) };
        if dc.0.is_null() {
            None
        } else {
            Some(Self(dc))
        }
    }
}

impl Drop for MemDcGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteDC(self.0);
        }
    }
}

struct DibGuard {
    dc: HDC,
    bmp: HBITMAP,
    old: HGDIOBJ,
    bits: *mut u8,
}

impl DibGuard {
    fn create(dc: HDC, width: usize, height: usize) -> Option<Self> {
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width as i32,
                biHeight: -(height as i32),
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
        let bmp = unsafe { CreateDIBSection(dc, &bmi, DIB_RGB_COLORS, &mut bits, None, 0) }.ok()?;
        if bmp.0.is_null() || bits.is_null() {
            unsafe {
                let _ = DeleteObject(HGDIOBJ(bmp.0));
            }
            return None;
        }
        let old = unsafe { SelectObject(dc, HGDIOBJ(bmp.0)) };
        Some(Self {
            dc,
            bmp,
            old,
            bits: bits as *mut u8,
        })
    }
}

impl Drop for DibGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = SelectObject(self.dc, self.old);
            let _ = DeleteObject(HGDIOBJ(self.bmp.0));
        }
    }
}

fn sample_screen_region_to_luma(
    src_x: i32,
    src_y: i32,
    src_w: i32,
    src_h: i32,
    dst_w: usize,
    dst_h: usize,
) -> Option<Vec<u8>> {
    if src_w <= 0 || src_h <= 0 || dst_w == 0 || dst_h == 0 {
        return None;
    }
    let screen_dc = ScreenDcGuard::acquire()?;
    let mem_dc = MemDcGuard::create(screen_dc.0)?;
    let dib = DibGuard::create(mem_dc.0, dst_w, dst_h)?;
    let ok = unsafe {
        SetStretchBltMode(mem_dc.0, COLORONCOLOR);
        StretchBlt(
            mem_dc.0,
            0,
            0,
            dst_w as i32,
            dst_h as i32,
            screen_dc.0,
            src_x,
            src_y,
            src_w,
            src_h,
            SRCCOPY,
        )
        .as_bool()
    };
    if !ok {
        return None;
    }
    let pixel_count = dst_w * dst_h;
    let mut lumas = Vec::with_capacity(pixel_count);
    unsafe {
        let bytes = std::slice::from_raw_parts(dib.bits, pixel_count * 4);
        for chunk in bytes.chunks_exact(4) {
            // BGRA memory order
            lumas.push(rgb_to_luma_u8(chunk[2], chunk[1], chunk[0]));
        }
    }
    Some(lumas)
}

pub fn sample_rect_luma(x: i32, y: i32, w: i32, h: i32) -> Option<BackdropLumaPayload> {
    if w <= 0 || h <= 0 {
        return None;
    }
    let started = Instant::now();
    let (dst_w, dst_h) = (24usize, 16usize);
    let lumas = sample_screen_region_to_luma(x, y, w, h, dst_w, dst_h)?;
    let elapsed_us = started.elapsed().as_micros() as u64;
    Some(build_payload_from_grid(&lumas, dst_w, dst_h, elapsed_us))
}

pub fn capture_monitor_luma_grid(
    mon_x: i32,
    mon_y: i32,
    mon_w: i32,
    mon_h: i32,
) -> Option<MonitorLumaGrid> {
    if mon_w <= 0 || mon_h <= 0 {
        return None;
    }
    let (grid_w, grid_h) = (96usize, 54usize);
    let lumas = sample_screen_region_to_luma(mon_x, mon_y, mon_w, mon_h, grid_w, grid_h)?;
    Some(MonitorLumaGrid {
        origin_x: mon_x,
        origin_y: mon_y,
        phys_w: mon_w,
        phys_h: mon_h,
        grid_w,
        grid_h,
        lumas,
    })
}

pub fn sample_outer_ring_luma(
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    bounds: (i32, i32, i32, i32),
) -> Option<BackdropLumaPayload> {
    if w <= 0 || h <= 0 || bounds.2 <= 0 || bounds.3 <= 0 {
        return None;
    }
    let started = Instant::now();
    let band = 8i32;

    let bx0 = (x - band).max(bounds.0);
    let by0 = (y - band).max(bounds.1);
    let bx1 = x.saturating_add(w).saturating_add(band).min(bounds.0.saturating_add(bounds.2));
    let by1 = y.saturating_add(h).saturating_add(band).min(bounds.1.saturating_add(bounds.3));
    let bw = bx1 - bx0;
    let bh = by1 - by0;
    if bw <= 0 || bh <= 0 {
        return None;
    }

    let screen_dc = ScreenDcGuard::acquire()?;
    let mem_dc = MemDcGuard::create(screen_dc.0)?;
    let dib = DibGuard::create(mem_dc.0, bw as usize, bh as usize)?;
    let ok = unsafe {
        BitBlt(mem_dc.0, 0, 0, bw, bh, screen_dc.0, bx0, by0, SRCCOPY).is_ok()
    };
    if !ok {
        return None;
    }

    let stride_bytes = (bw as usize) * 4;
    let bytes = unsafe { std::slice::from_raw_parts(dib.bits, stride_bytes * (bh as usize)) };
    let read_luma = |row: i32, col: i32| -> f32 {
        let idx = (row as usize) * stride_bytes + (col as usize) * 4;
        rgb_to_luma_u8(bytes[idx + 2], bytes[idx + 1], bytes[idx]) as f32 / 255.0
    };

    let win_x0 = x;
    let win_x1 = x.saturating_add(w);
    let win_y0 = y;
    let win_y1 = y.saturating_add(h);
    let col_x0 = (win_x0 - bx0).max(0);
    let col_x1 = (win_x1 - bx0).min(bw);
    let side_top_y = win_y0 + (h / 5).max(1);
    let side_bot_y = win_y1 - (h / 5).max(1);

    let mut top_vals = Vec::new();
    let mut bottom_vals = Vec::new();
    let mut side_top = Vec::new();
    let mut side_body = Vec::new();
    let mut side_bottom = Vec::new();

    for row in 0..bh {
        let py = by0 + row;
        if py < win_y0 {
            if (row % 2) == 0 {
                let mut col = col_x0;
                while col < col_x1 {
                    top_vals.push(read_luma(row, col));
                    col += 4;
                }
            }
        } else if py >= win_y1 {
            if ((py - win_y1) % 2) == 0 {
                let mut col = col_x0;
                while col < col_x1 {
                    bottom_vals.push(read_luma(row, col));
                    col += 4;
                }
            }
        } else if ((py - win_y0) % 4) == 0 {
            let bucket = if py < side_top_y {
                &mut side_top
            } else if py >= side_bot_y {
                &mut side_bottom
            } else {
                &mut side_body
            };
            // Left outer strip
            let left_end = (win_x0 - bx0).min(bw);
            let mut col = 0;
            while col < left_end {
                bucket.push(read_luma(row, col));
                col += 2;
            }
            // Right outer strip
            let mut rcol = (win_x1 - bx0).max(0);
            while rcol < bw {
                bucket.push(read_luma(row, rcol));
                rcol += 2;
            }
        }
    }

    if top_vals.is_empty() {
        top_vals = side_top;
    }
    if bottom_vals.is_empty() {
        bottom_vals = side_bottom;
    }

    if top_vals.is_empty() && side_body.is_empty() && bottom_vals.is_empty() {
        return None;
    }

    let body = if !side_body.is_empty() {
        aggregate_band_luma(&side_body)
    } else {
        let mut fallback = Vec::with_capacity(top_vals.len() + bottom_vals.len());
        fallback.extend_from_slice(&top_vals);
        fallback.extend_from_slice(&bottom_vals);
        aggregate_band_luma(&fallback)
    };
    let top = if !top_vals.is_empty() {
        aggregate_band_luma(&top_vals)
    } else {
        body
    };
    let bottom = if !bottom_vals.is_empty() {
        aggregate_band_luma(&bottom_vals)
    } else {
        body
    };
    let overall = (top * 0.35 + body * 0.40 + bottom * 0.25)
        .max(top * 0.85)
        .max(bottom * 0.80)
        .max(body * 0.90)
        .clamp(0.0, 1.0);

    Some(BackdropLumaPayload {
        top,
        body,
        bottom,
        overall,
        active: true,
        elapsed_us: started.elapsed().as_micros() as u64,
        snap: false,
        show_gen: 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rgb_luma_matches_extremes() {
        assert_eq!(rgb_to_luma_u8(0, 0, 0), 0);
        assert_eq!(rgb_to_luma_u8(255, 255, 255), 255);
        assert!(rgb_to_luma_u8(0, 255, 0) > rgb_to_luma_u8(255, 0, 0));
        assert!(rgb_to_luma_u8(255, 0, 0) > rgb_to_luma_u8(0, 0, 255));
    }

    #[test]
    fn grid_payload_all_dark() {
        let grid = vec![12u8; 24 * 16];
        let p = build_payload_from_grid(&grid, 24, 16, 42);
        assert!(p.active);
        assert!(p.top < 0.15);
        assert!(p.body < 0.15);
        assert!(p.bottom < 0.15);
        assert!(p.overall < 0.15);
    }

    #[test]
    fn grid_payload_all_white() {
        let grid = vec![250u8; 24 * 16];
        let p = build_payload_from_grid(&grid, 24, 16, 42);
        assert!(p.active);
        assert!(p.top > 0.95);
        assert!(p.body > 0.95);
        assert!(p.bottom > 0.95);
        assert!(p.overall > 0.95);
    }

    #[test]
    fn grid_payload_mixed_white_bands_dark_center() {
        let (w, h) = (24usize, 16usize);
        let mut grid = vec![24u8; w * h];
        // Top 3 rows white, bottom 3 rows white, middle dark
        for row in 0..3 {
            for col in 0..w {
                grid[row * w + col] = 248;
            }
        }
        for row in (h - 3)..h {
            for col in 0..w {
                grid[row * w + col] = 244;
            }
        }
        let p = build_payload_from_grid(&grid, w, h, 100);
        assert!(p.top > 0.85, "top={}", p.top);
        assert!(p.body < 0.20, "body={}", p.body);
        assert!(p.bottom > 0.85, "bottom={}", p.bottom);
        assert!(p.overall > 0.70, "overall={}", p.overall);
    }

    #[test]
    fn monitor_grid_query_rect_bounds() {
        let (gw, gh) = (96usize, 54usize);
        let mut lumas = vec![15u8; gw * gh];
        // Paint right half bright white
        for row in 0..gh {
            for col in (gw / 2)..gw {
                lumas[row * gw + col] = 245;
            }
        }
        let grid = MonitorLumaGrid {
            origin_x: 0,
            origin_y: 0,
            phys_w: 1920,
            phys_h: 1080,
            grid_w: gw,
            grid_h: gh,
            lumas,
        };
        let dark = grid.query_rect(100, 100, 680, 446).expect("inside left");
        assert!(dark.overall < 0.15, "dark={:?}", dark);
        let bright = grid.query_rect(1100, 100, 680, 446).expect("inside right");
        assert!(bright.overall > 0.90, "bright={:?}", bright);
        assert!(grid.query_rect(2500, 100, 680, 446).is_none());
    }

    #[test]
    fn differs_materially_detects_backdrop_transitions() {
        let dark = BackdropLumaPayload {
            top: 0.08,
            body: 0.12,
            bottom: 0.09,
            overall: 0.11,
            active: true,
            ..Default::default()
        };
        let dark_near = BackdropLumaPayload {
            top: 0.10,
            body: 0.14,
            bottom: 0.11,
            overall: 0.13,
            active: true,
            ..Default::default()
        };
        let white_bands = BackdropLumaPayload {
            top: 0.85,
            body: 0.47,
            bottom: 0.99,
            overall: 0.80,
            active: true,
            ..Default::default()
        };
        assert!(!differs_materially(None, dark));
        assert!(differs_materially(None, white_bands));
        assert!(!differs_materially(Some(dark), dark_near));
        assert!(differs_materially(Some(dark), white_bands));
        assert!(differs_materially(Some(white_bands), dark));
        let inactive = BackdropLumaPayload::default();
        assert!(!differs_materially(Some(inactive), inactive));
        assert!(!differs_materially(Some(dark), inactive));
        assert!(differs_materially(Some(white_bands), inactive));
    }

    #[test]
    fn live_sampling_smoke_timing() {
        let bounds = virtual_screen_bounds();
        let sx = bounds.0 + 100;
        let sy = bounds.1 + 100;
        eprintln!("[backdrop_luma] virtual_bounds={bounds:?}");

        let mut rect_times = Vec::new();
        let mut last_rect = None;
        for _ in 0..5 {
            if let Some(p) = sample_rect_luma(sx, sy, 680, 446) {
                rect_times.push(p.elapsed_us);
                last_rect = Some(p);
            }
        }
        if let (Some(p), false) = (last_rect, rect_times.is_empty()) {
            let cold = rect_times[0];
            let warm = &rect_times[1..];
            let w_min = warm.iter().copied().min().unwrap_or(cold);
            let w_max = warm.iter().copied().max().unwrap_or(cold);
            let w_avg = if warm.is_empty() {
                cold
            } else {
                warm.iter().sum::<u64>() / warm.len() as u64
            };
            eprintln!(
                "[backdrop_luma] sample_rect_luma cold={}us ({:.2}ms) warm min/avg/max={}/{} /{}us ({:.2}/{:.2}/{:.2}ms) top={:.2} body={:.2} bottom={:.2} overall={:.2}",
                cold,
                cold as f64 / 1000.0,
                w_min,
                w_avg,
                w_max,
                w_min as f64 / 1000.0,
                w_avg as f64 / 1000.0,
                w_max as f64 / 1000.0,
                p.top,
                p.body,
                p.bottom,
                p.overall
            );
        } else {
            eprintln!("[backdrop_luma] sample_rect_luma returned None (headless session?)");
        }

        let mut ring_times = Vec::new();
        let mut last_ring = None;
        for _ in 0..5 {
            if let Some(p) = sample_outer_ring_luma(sx, sy, 680, 446, bounds) {
                ring_times.push(p.elapsed_us);
                last_ring = Some(p);
            }
        }
        if let (Some(p), false) = (last_ring, ring_times.is_empty()) {
            let cold = ring_times[0];
            let warm = &ring_times[1..];
            let w_min = warm.iter().copied().min().unwrap_or(cold);
            let w_max = warm.iter().copied().max().unwrap_or(cold);
            let w_avg = if warm.is_empty() {
                cold
            } else {
                warm.iter().sum::<u64>() / warm.len() as u64
            };
            eprintln!(
                "[backdrop_luma] sample_outer_ring_luma cold={}us ({:.2}ms) warm min/avg/max={}/{} /{}us ({:.2}/{:.2}/{:.2}ms) top={:.2} body={:.2} bottom={:.2} overall={:.2}",
                cold,
                cold as f64 / 1000.0,
                w_min,
                w_avg,
                w_max,
                w_min as f64 / 1000.0,
                w_avg as f64 / 1000.0,
                w_max as f64 / 1000.0,
                p.top,
                p.body,
                p.bottom,
                p.overall
            );
        } else {
            eprintln!("[backdrop_luma] sample_outer_ring_luma returned None (headless session?)");
        }
    }
}
