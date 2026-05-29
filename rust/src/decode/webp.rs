//! Animated-WebP decoder that yields fully-composited RGBA frames.
//!
//! Unlike GIF, the `image-webp` crate handles disposal + alpha-blending of
//! ANMF sub-rects internally — `read_frame` always writes canvas-sized RGBA
//! and returns the frame's display duration in **milliseconds**. That means
//! this decoder is much shorter than the GIF one: we just adapt the API to
//! our [`Frame`] iterator shape.
//!
//! [`Frame`]: crate::frame::Frame

use std::io::{BufRead, Seek};

use crate::error::{Error, Result};
use crate::frame::{Canvas, Frame};

pub struct WebpDecoder<R: BufRead + Seek> {
    inner: image_webp::WebPDecoder<R>,
    width: u32,
    height: u32,
    /// `WebPDecoder::read_frame` requires the caller to pass a buffer sized
    /// exactly to `output_buffer_size()`. We allocate it once and reuse it.
    /// (The buffer is canvas-sized RGBA = width*height*4 in practice.)
    buf_size: usize,
    /// Number of frames already yielded. We compare against `num_frames` to
    /// know when to stop — image-webp returns NoMoreFrames if we over-read,
    /// but checking up front lets us avoid a wasted seek + chunk header parse.
    yielded: u32,
    total_frames: u32,
}

impl<R: BufRead + Seek> WebpDecoder<R> {
    pub fn new(reader: R) -> Result<Self> {
        let dec = image_webp::WebPDecoder::new(reader)
            .map_err(|e| Error::Decode(format!("webp new: {e}")))?;

        if !dec.is_animated() {
            return Err(Error::Decode(
                "WebP is not animated — single-frame WebP cropping not implemented yet".into(),
            ));
        }

        let (w, h) = dec.dimensions();
        let buf_size = dec.output_buffer_size().ok_or_else(|| {
            Error::Decode("webp decoder has no output buffer size — bad header?".into())
        })?;
        let total_frames = dec.num_frames();

        Ok(Self {
            inner: dec,
            width: w,
            height: h,
            buf_size,
            yielded: 0,
            total_frames,
        })
    }

    pub fn canvas(&self) -> Canvas {
        Canvas {
            width: self.width,
            height: self.height,
        }
    }

    /// True if the source WebP requests infinite looping. Used by the encoder
    /// to forward loop semantics to the output.
    pub fn loops_forever(&self) -> bool {
        matches!(self.inner.loop_count(), image_webp::LoopCount::Forever)
    }
}

impl<R: BufRead + Seek> Iterator for WebpDecoder<R> {
    type Item = Result<Frame>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.yielded >= self.total_frames {
            return None;
        }

        // Fresh buffer each call — yielding via clone (like the GIF decoder)
        // would just be an extra copy here. The caller takes ownership.
        let mut rgba = vec![0u8; self.buf_size];
        let duration_ms = match self.inner.read_frame(&mut rgba) {
            Ok(d) => d,
            Err(image_webp::DecodingError::NoMoreFrames) => return None,
            Err(e) => return Some(Err(Error::Decode(format!("webp read_frame: {e}")))),
        };

        self.yielded += 1;
        Some(Ok(Frame {
            rgba,
            delay_ms: duration_ms,
        }))
    }
}

/// Probe a WebP without doing pixel work: canvas dims + frame count.
/// Fails on non-animated WebPs because we don't support still-image cropping yet.
pub fn probe_info<R: BufRead + Seek>(reader: R) -> Result<(u32, u32, u32)> {
    let dec = image_webp::WebPDecoder::new(reader)
        .map_err(|e| Error::Decode(format!("webp new: {e}")))?;
    let (w, h) = dec.dimensions();
    let frames = if dec.is_animated() {
        dec.num_frames()
    } else {
        1
    };
    Ok((w, h, frames))
}
