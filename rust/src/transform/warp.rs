//! Inverse-mapped affine warp with bilinear sampling.
//!
//! # Coordinate model
//!
//! The caller (JS) lives in *container coordinates* — CSS pixels in the
//! browser viewport. The image is rendered there at some fit-scale, the user
//! applied CSS `rotate(θ)` + `scale(s)` around the image's center, then drew a
//! crop rectangle in the same container space. The forward mapping from a
//! source pixel `S` to its container position `C` is therefore:
//!
//! ```text
//!   C = image_center + R(θ) · k · (S − source_center)
//!   where  k = total_scale = fit_scale · user_scale
//! ```
//!
//! Inverting:
//!
//! ```text
//!   S = source_center + (1/k) · R(−θ) · (C − image_center)
//! ```
//!
//! For each output pixel `(ox, oy)` we compute its container position `(cx, cy)`
//! inside the crop rect, run it through the inverse, and bilinear-sample the
//! source frame. Samples outside the source come back as transparent (0,0,0,0),
//! which is what we want — rotated images get clean transparent corners.
//!
//! # Why one pass instead of crop → rotate → scale
//!
//! Chaining three resamplings compounds bilinear blur. A single inverse-mapped
//! pass samples each output pixel once and is both faster and sharper.
//!
//! # Output alpha
//!
//! GIF has 1-bit alpha. Bilinear sampling produces soft edges (alpha 1..254)
//! around rotated boundaries; quantizing those to GIF would dither into ugly
//! speckles. We hard-threshold alpha at 128 here — closer pixels stay fully
//! opaque, the rest become fully transparent. The threshold is conservative
//! enough that the edge stays one pixel wide.

use crate::frame::Frame;

/// Parameters for a single warp. All container-space values are in CSS pixels
/// as observed by the browser; `src_w` / `src_h` are the source image's natural
/// pixel dimensions.
#[derive(Debug, Clone, Copy)]
pub struct WarpParams {
    pub src_w: u32,
    pub src_h: u32,

    /// Rotation in radians, CSS convention (positive = clockwise on screen).
    pub rotation_rad: f32,

    /// Combined source→container scale (`fit_scale * user_scale`). 1.0 means
    /// one source pixel maps to one container pixel.
    pub total_scale: f32,

    /// Where the source image's center landed in the container, after fit.
    /// (CSS rotation/scale rotate around this point — that's a layout invariant
    /// of how the editor places the `<img>` element.)
    pub image_center_x: f32,
    pub image_center_y: f32,

    /// Crop rectangle in container coordinates.
    pub crop_x: f32,
    pub crop_y: f32,
    pub crop_w: f32,
    pub crop_h: f32,

    /// Output buffer dimensions. The caller is expected to pick these so that
    /// `output_w ≈ crop_w / total_scale` (no needless up- or down-sampling),
    /// but the warp doesn't enforce a relationship — any positive size works.
    pub output_w: u32,
    pub output_h: u32,
}

impl WarpParams {
    /// Validate before any per-pixel work — gives a useful error message
    /// instead of producing a malformed frame or panicking on `Vec::with_capacity`.
    pub fn validate(&self) -> Result<(), String> {
        if self.src_w == 0 || self.src_h == 0 {
            return Err(format!(
                "source dimensions must be positive (got {}x{})",
                self.src_w, self.src_h
            ));
        }
        if self.output_w == 0 || self.output_h == 0 {
            return Err(format!(
                "output dimensions must be positive (got {}x{})",
                self.output_w, self.output_h
            ));
        }
        if self.crop_w <= 0.0 || self.crop_h <= 0.0 {
            return Err(format!(
                "crop dimensions must be positive (got {}x{})",
                self.crop_w, self.crop_h
            ));
        }
        if !self.total_scale.is_finite() || self.total_scale.abs() < 1e-6 {
            return Err(format!("total_scale must be non-zero (got {})", self.total_scale));
        }
        Ok(())
    }
}

/// Apply [`WarpParams`] to a single frame. Returns a new RGBA frame of size
/// `output_w × output_h`. Delay is forwarded unchanged.
pub fn warp_frame(frame: &Frame, params: &WarpParams) -> Frame {
    debug_assert!(params.validate().is_ok(), "warp params should be pre-validated");

    let WarpParams {
        src_w,
        src_h,
        rotation_rad,
        total_scale,
        image_center_x,
        image_center_y,
        crop_x,
        crop_y,
        crop_w,
        crop_h,
        output_w,
        output_h,
    } = *params;

    let mut out = vec![0u8; (output_w as usize) * (output_h as usize) * 4];

    // Pre-compute everything that's constant per pixel.
    let inv_scale = 1.0 / total_scale;
    let (sin_inv, cos_inv) = (-rotation_rad).sin_cos();
    let src_cx = src_w as f32 * 0.5;
    let src_cy = src_h as f32 * 0.5;

    // Pixel-center sampling: the +0.5 puts us at the middle of each output
    // pixel rather than its top-left corner. That avoids a half-pixel shift
    // when the crop rect is integer-aligned.
    let step_x = crop_w / output_w as f32;
    let step_y = crop_h / output_h as f32;

    for oy in 0..output_h {
        let cy = crop_y + (oy as f32 + 0.5) * step_y;
        let dy = cy - image_center_y;

        let row_base = (oy as usize) * (output_w as usize) * 4;
        for ox in 0..output_w {
            let cx = crop_x + (ox as f32 + 0.5) * step_x;
            let dx = cx - image_center_x;

            // R(-θ) · (dx, dy)
            let rx = cos_inv * dx - sin_inv * dy;
            let ry = sin_inv * dx + cos_inv * dy;

            let sx = src_cx + rx * inv_scale;
            let sy = src_cy + ry * inv_scale;

            let (r, g, b, a) = bilinear_sample(&frame.rgba, src_w, src_h, sx, sy);

            // Hard-threshold alpha — see module docs.
            let di = row_base + (ox as usize) * 4;
            if a >= 128 {
                out[di] = r;
                out[di + 1] = g;
                out[di + 2] = b;
                out[di + 3] = 255;
            }
            // else: leave (0,0,0,0) from the vec! initialization.
        }
    }

    Frame {
        rgba: out,
        delay_ms: frame.delay_ms,
    }
}

/// Sample the source at (x, y) with bilinear interpolation. Out-of-bounds
/// queries return transparent — that's how we get clean corners on rotated
/// frames without padding the source buffer.
#[inline]
fn bilinear_sample(rgba: &[u8], w: u32, h: u32, x: f32, y: f32) -> (u8, u8, u8, u8) {
    // Strict bounds: exclude the half-pixel band along the far edge where
    // x1/y1 would clip. Cleaner than clamping silently.
    if !(x.is_finite() && y.is_finite()) || x < 0.0 || y < 0.0 || x >= w as f32 || y >= h as f32 {
        return (0, 0, 0, 0);
    }

    let x0 = x.floor() as i32;
    let y0 = y.floor() as i32;
    let x1 = (x0 + 1).min(w as i32 - 1);
    let y1 = (y0 + 1).min(h as i32 - 1);
    let fx = x - x0 as f32;
    let fy = y - y0 as f32;

    let w_us = w as usize;
    let idx = |xi: i32, yi: i32| -> usize { ((yi as usize) * w_us + xi as usize) * 4 };

    let i00 = idx(x0, y0);
    let i10 = idx(x1, y0);
    let i01 = idx(x0, y1);
    let i11 = idx(x1, y1);

    // Inline 4-tap lerp per channel — kept explicit instead of a helper to
    // avoid lambda overhead in debug builds.
    let mix = |c: usize| -> u8 {
        let top = rgba[i00 + c] as f32 * (1.0 - fx) + rgba[i10 + c] as f32 * fx;
        let bot = rgba[i01 + c] as f32 * (1.0 - fx) + rgba[i11 + c] as f32 * fx;
        let v = top * (1.0 - fy) + bot * fy;
        v.round().clamp(0.0, 255.0) as u8
    };

    (mix(0), mix(1), mix(2), mix(3))
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    fn solid(w: u32, h: u32, rgba: [u8; 4]) -> Frame {
        let mut buf = Vec::with_capacity((w * h * 4) as usize);
        for _ in 0..(w * h) {
            buf.extend_from_slice(&rgba);
        }
        Frame {
            rgba: buf,
            delay_ms: 0,
        }
    }

    /// Identity-ish warp: no rotation, no scale, crop matches image bounds.
    /// Should return a buffer with the same color values.
    #[test]
    fn identity_preserves_color() {
        let f = solid(10, 10, [200, 100, 50, 255]);
        let p = WarpParams {
            src_w: 10,
            src_h: 10,
            rotation_rad: 0.0,
            total_scale: 1.0,
            image_center_x: 5.0,
            image_center_y: 5.0,
            crop_x: 0.0,
            crop_y: 0.0,
            crop_w: 10.0,
            crop_h: 10.0,
            output_w: 10,
            output_h: 10,
        };
        let out = warp_frame(&f, &p);
        assert_eq!(out.rgba.len(), 400);
        // Center pixel should be solid color (no rotation, sampling is well within bounds).
        let i = (5 * 10 + 5) * 4;
        assert_eq!(&out.rgba[i..i + 4], &[200, 100, 50, 255]);
    }

    /// Crop rect outside the image returns fully-transparent output.
    #[test]
    fn out_of_bounds_is_transparent() {
        let f = solid(10, 10, [255, 255, 255, 255]);
        let p = WarpParams {
            src_w: 10,
            src_h: 10,
            rotation_rad: 0.0,
            total_scale: 1.0,
            image_center_x: 5.0,
            image_center_y: 5.0,
            crop_x: 100.0,
            crop_y: 100.0,
            crop_w: 5.0,
            crop_h: 5.0,
            output_w: 5,
            output_h: 5,
        };
        let out = warp_frame(&f, &p);
        assert!(out.rgba.iter().all(|&b| b == 0));
    }

    #[test]
    fn validate_rejects_zero_dims() {
        let p = WarpParams {
            src_w: 0,
            src_h: 10,
            rotation_rad: 0.0,
            total_scale: 1.0,
            image_center_x: 0.0,
            image_center_y: 0.0,
            crop_x: 0.0,
            crop_y: 0.0,
            crop_w: 1.0,
            crop_h: 1.0,
            output_w: 1,
            output_h: 1,
        };
        assert!(p.validate().is_err());
    }
}
