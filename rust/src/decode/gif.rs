//! GIF decoder that yields fully-composited RGBA frames.
//!
//! The `gif` crate hands us subrect-sized buffers plus disposal metadata;
//! this module owns a canvas buffer and replays disposal rules so downstream
//! code sees a clean stream of full-canvas RGBA frames.
//!
//! Disposal semantics (GIF spec section 23.c.iv):
//!   - Any / Keep:   leave the canvas as-is after this frame
//!   - Background:   restore the frame's rect to the background (we treat as transparent)
//!   - Previous:     restore the canvas to its state *before* this frame painted

use std::io::Read;

use crate::error::{Error, Result};
use crate::frame::{Canvas, Frame};

pub struct GifDecoder<R: Read> {
    inner: gif::Decoder<R>,
    canvas: Vec<u8>,
    width: u32,
    height: u32,
    /// Disposal action to apply BEFORE reading the next frame (i.e. the
    /// previous frame's `dispose` field, deferred until we actually want
    /// to advance).
    pending: Option<PendingDispose>,
}

struct PendingDispose {
    method: gif::DisposalMethod,
    rect: (u32, u32, u32, u32), // x, y, w, h
    /// Snapshot of canvas taken before the previous frame was composited.
    /// Only populated when `method == Previous`.
    save: Option<Vec<u8>>,
}

impl<R: Read> GifDecoder<R> {
    pub fn new(reader: R) -> Result<Self> {
        let mut opts = gif::DecodeOptions::new();
        // RGBA output: the `gif` crate expands palette indices for us and
        // marks transparent pixels with alpha=0. That's exactly what we want
        // to feed `composite_rgba` below.
        opts.set_color_output(gif::ColorOutput::RGBA);

        let inner = opts
            .read_info(reader)
            .map_err(|e| Error::Decode(format!("gif read_info: {e}")))?;

        let width = inner.width() as u32;
        let height = inner.height() as u32;
        let canvas = vec![0u8; (width as usize) * (height as usize) * 4];

        Ok(Self {
            inner,
            canvas,
            width,
            height,
            pending: None,
        })
    }

    pub fn canvas(&self) -> Canvas {
        Canvas {
            width: self.width,
            height: self.height,
        }
    }
}

impl<R: Read> Iterator for GifDecoder<R> {
    type Item = Result<Frame>;

    fn next(&mut self) -> Option<Self::Item> {
        // (A) Apply pending disposal from the previously-yielded frame.
        //     We deferred it because we couldn't know if the user would call
        //     `next()` again; doing it here avoids wasted work if iteration stops.
        if let Some(p) = self.pending.take() {
            match p.method {
                gif::DisposalMethod::Background => {
                    clear_rect(&mut self.canvas, self.width, self.height, p.rect);
                }
                gif::DisposalMethod::Previous => {
                    if let Some(saved) = p.save {
                        self.canvas = saved;
                    }
                }
                // `Any` (== unspecified) and `Keep` both mean "leave the canvas".
                _ => {}
            }
        }

        // (B) Pull the next sub-rect frame from the underlying decoder.
        let frame = match self.inner.read_next_frame() {
            Ok(Some(f)) => f,
            Ok(None) => return None,
            Err(e) => return Some(Err(Error::Decode(format!("gif read_next_frame: {e}")))),
        };

        // Extract the bits we need before reborrowing self.
        let rect = (
            frame.left as u32,
            frame.top as u32,
            frame.width as u32,
            frame.height as u32,
        );
        let dispose = frame.dispose;
        let delay_centis = frame.delay as u32;
        // GIF stores delay in centiseconds. A reported `0` often means
        // "as fast as possible" in browsers; we forward verbatim and let
        // the encoder decide how to handle (it gets re-encoded in cs too).
        let delay_ms = delay_centis.saturating_mul(10);

        let frame_buffer = frame.buffer.clone();

        // (C) If this frame uses Previous-disposal, snapshot the canvas *now*
        //     (before we mutate it with the composite below).
        let save = matches!(dispose, gif::DisposalMethod::Previous).then(|| self.canvas.clone());

        // (D) Composite into the canvas. GIF has 1-bit alpha so we just
        //     copy non-transparent pixels.
        composite_rgba(
            &mut self.canvas,
            self.width,
            self.height,
            &frame_buffer,
            rect,
        );

        // (E) Snapshot the canvas for the caller. This clone is the price we
        //     pay for iterator ergonomics — callers can't safely hold a
        //     reference across `next()` since the canvas mutates.
        let out_rgba = self.canvas.clone();

        // (F) Remember disposal so step (A) of the next call can apply it.
        self.pending = Some(PendingDispose {
            method: dispose,
            rect,
            save,
        });

        Some(Ok(Frame {
            rgba: out_rgba,
            delay_ms,
        }))
    }
}

/// Count frames in a GIF (and report canvas dimensions).
///
/// `read_next_frame` does decode pixel data, which feels wasteful for a probe,
/// but `next_frame_info` followed by `read_next_frame` advances the decoder
/// state ambiguously and was double-counting. Decoding-only-counts for a
/// 100-frame GIF takes ~10ms here so we keep the simple, correct version.
pub fn count_frames<R: Read>(reader: R) -> Result<(u32, u32, u32)> {
    let mut opts = gif::DecodeOptions::new();
    // Indexed output avoids the palette→RGBA expansion we don't need here.
    opts.set_color_output(gif::ColorOutput::Indexed);
    let mut dec = opts
        .read_info(reader)
        .map_err(|e| Error::Decode(format!("gif read_info: {e}")))?;
    let w = dec.width() as u32;
    let h = dec.height() as u32;

    let mut count = 0u32;
    while dec
        .read_next_frame()
        .map_err(|e| Error::Decode(format!("gif read_next_frame: {e}")))?
        .is_some()
    {
        count += 1;
    }
    Ok((w, h, count))
}

/// Copy a subrect of RGBA pixels onto the canvas, treating any pixel with
/// alpha == 0 as transparent (preserve canvas underneath).
fn composite_rgba(canvas: &mut [u8], cw: u32, ch: u32, src: &[u8], rect: (u32, u32, u32, u32)) {
    let (x0, y0, fw, fh) = rect;
    if fw == 0 || fh == 0 || x0 >= cw || y0 >= ch {
        return;
    }
    let x_end = (x0 + fw).min(cw);
    let y_end = (y0 + fh).min(ch);
    let cw_us = cw as usize;
    let fw_us = fw as usize;
    for y in y0..y_end {
        let sy = (y - y0) as usize;
        for x in x0..x_end {
            let sx = (x - x0) as usize;
            let si = (sy * fw_us + sx) * 4;
            let di = ((y as usize) * cw_us + (x as usize)) * 4;
            // GIF transparency is 1-bit: alpha is either 0 or 255.
            // gif crate already encodes that for us via the transparent index.
            if src[si + 3] != 0 {
                canvas[di] = src[si];
                canvas[di + 1] = src[si + 1];
                canvas[di + 2] = src[si + 2];
                canvas[di + 3] = src[si + 3];
            }
        }
    }
}

/// Fill a subrect with transparent pixels (RGBA 0,0,0,0). Used by Background-disposal.
fn clear_rect(canvas: &mut [u8], cw: u32, ch: u32, rect: (u32, u32, u32, u32)) {
    let (x0, y0, fw, fh) = rect;
    if fw == 0 || fh == 0 || x0 >= cw || y0 >= ch {
        return;
    }
    let x_end = (x0 + fw).min(cw);
    let y_end = (y0 + fh).min(ch);
    let cw_us = cw as usize;
    for y in y0..y_end {
        let row_start = ((y as usize) * cw_us + (x0 as usize)) * 4;
        let row_end = ((y as usize) * cw_us + (x_end as usize)) * 4;
        canvas[row_start..row_end].fill(0);
    }
}
