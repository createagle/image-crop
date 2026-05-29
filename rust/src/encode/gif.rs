//! GIF encoder. Takes RGBA frames, quantizes each one with `imagequant`,
//! and writes them with the `gif` crate.
//!
//! M1 strategy (simple but correct):
//!   - Per-frame palette (no global palette deduplication yet).
//!   - DisposalMethod::Background for every frame, so the decoder side has
//!     a clean slate. This wastes bytes vs. delta-encoding identical pixels
//!     but is robust and easy to verify visually.
//!   - File size optimization (frame diff, global palette) is M7.

use std::borrow::Cow;

use crate::error::{Error, Result};
use crate::frame::Frame;

/// Maximum canvas size: GIF format uses u16 for width/height.
const MAX_DIM: u32 = u16::MAX as u32;

/// Encode a stream of RGBA frames as an animated GIF.
///
/// Iterator-based input so we never have all decoded frames in memory at once.
pub fn encode<I>(width: u32, height: u32, frames: I, loop_forever: bool) -> Result<Vec<u8>>
where
    I: IntoIterator<Item = Result<Frame>>,
{
    if width == 0 || height == 0 || width > MAX_DIM || height > MAX_DIM {
        return Err(Error::InvalidParams(format!(
            "canvas dimensions out of range: {width}x{height} (max {MAX_DIM})"
        )));
    }

    let mut out = Vec::new();
    {
        // Empty global palette — every frame carries its own local palette.
        let mut enc = gif::Encoder::new(&mut out, width as u16, height as u16, &[])
            .map_err(|e| Error::Encode(format!("encoder init: {e}")))?;

        // Must be set before the first frame.
        if loop_forever {
            enc.set_repeat(gif::Repeat::Infinite)
                .map_err(|e| Error::Encode(format!("set_repeat: {e}")))?;
        }

        for frame_result in frames {
            let frame = frame_result?;
            let gf = quantize_frame(&frame.rgba, width, height, frame.delay_ms)?;
            enc.write_frame(&gf)
                .map_err(|e| Error::Encode(format!("write_frame: {e}")))?;
        }
    }
    Ok(out)
}

/// Quantize a single canvas-sized RGBA buffer into a `gif::Frame`.
fn quantize_frame(
    rgba: &[u8],
    width: u32,
    height: u32,
    delay_ms: u32,
) -> Result<gif::Frame<'static>> {
    let expected = (width as usize) * (height as usize) * 4;
    if rgba.len() != expected {
        return Err(Error::Encode(format!(
            "rgba buffer size mismatch: got {}, expected {expected}",
            rgba.len()
        )));
    }

    let mut attrs = imagequant::Attributes::new();
    // 256 is the GIF palette ceiling.
    attrs
        .set_max_colors(256)
        .map_err(|e| Error::Quantize(format!("set_max_colors: {e:?}")))?;
    // Quality range: floor 50 keeps acceptable output even on tricky frames,
    // ceiling 100 lets clean frames stay sharp.
    attrs
        .set_quality(50, 100)
        .map_err(|e| Error::Quantize(format!("set_quality: {e:?}")))?;

    // Reinterpret &[u8] as &[RGBA]. `imagequant::RGBA` is `#[repr(C)] { r, g, b, a }`
    // — same memory layout as our RGBA8 bytes. SAFETY: rgba.len() == width*height*4,
    // alignment of u8 is 1 (compatible with RGBA which has align 1), and the
    // slice lives at least as long as `img` below.
    let rgba_pixels: &[imagequant::RGBA] = unsafe {
        std::slice::from_raw_parts(
            rgba.as_ptr() as *const imagequant::RGBA,
            (width as usize) * (height as usize),
        )
    };

    let mut img = attrs
        .new_image_borrowed(rgba_pixels, width as usize, height as usize, 0.0)
        .map_err(|e| Error::Quantize(format!("new_image: {e:?}")))?;

    let mut quant = attrs
        .quantize(&mut img)
        .map_err(|e| Error::Quantize(format!("quantize: {e:?}")))?;
    quant
        .set_dithering_level(1.0)
        .map_err(|e| Error::Quantize(format!("set_dithering: {e:?}")))?;

    let (palette, indexed) = quant
        .remapped(&mut img)
        .map_err(|e| Error::Quantize(format!("remapped: {e:?}")))?;

    // GIF can mark exactly one palette index as transparent (binary alpha).
    // Pick the first entry with alpha < 128. If none, the frame is opaque.
    let transparent_idx = palette.iter().position(|p| p.a < 128).map(|i| i as u8);

    // gif::Frame::palette is RGB-only (3 bytes per entry), so strip alpha.
    let mut rgb_palette = Vec::with_capacity(palette.len() * 3);
    for p in &palette {
        rgb_palette.push(p.r);
        rgb_palette.push(p.g);
        rgb_palette.push(p.b);
    }

    // GIF delay is in centiseconds (1/100 s). Round-to-nearest from ms.
    // Browsers historically clamp 0 and 1 cs to 10 cs (~100 ms) but that's a
    // playback-side concern; we preserve whatever the source gave us.
    let delay_cs = ((delay_ms + 5) / 10).min(u16::MAX as u32) as u16;

    Ok(gif::Frame {
        delay: delay_cs,
        dispose: gif::DisposalMethod::Background,
        transparent: transparent_idx,
        needs_user_input: false,
        top: 0,
        left: 0,
        width: width as u16,
        height: height as u16,
        interlaced: false,
        palette: Some(rgb_palette),
        buffer: Cow::Owned(indexed),
    })
}
