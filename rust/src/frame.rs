//! Format-agnostic intermediate representation of an animation frame.
//!
//! Every decoder produces these; every encoder consumes them. Keeping this
//! type free of format-specific fields is what lets us mix and match codecs
//! (GIF→GIF today, WebP→GIF tomorrow, WebP→WebP eventually) without rewiring.

/// A single fully-composited animation frame.
///
/// `rgba` is **canvas-sized**, not subrect-sized. GIF and animated WebP both
/// store frames as deltas against a canvas (with disposal/blend rules); our
/// decoders apply those rules and yield the full canvas every frame. The cost
/// is one canvas-sized buffer per frame, the payoff is that downstream
/// transforms / encoders never need to know about disposal.
#[derive(Clone)]
pub struct Frame {
    /// Tightly packed RGBA, row-major, length = `width * height * 4`.
    /// `width`/`height` come from the owning [`Canvas`], not stored here to
    /// avoid drift between buffer size and dimensions.
    pub rgba: Vec<u8>,
    /// Display duration in milliseconds. Both GIF and WebP report timing in
    /// hundredths of a second (centiseconds); we normalize to ms at decode.
    pub delay_ms: u32,
}

/// Canvas metadata shared across all frames in a sequence.
#[derive(Clone, Copy, Debug)]
pub struct Canvas {
    pub width: u32,
    pub height: u32,
}

impl Canvas {
    #[inline]
    pub fn pixel_count(self) -> usize {
        self.width as usize * self.height as usize
    }

    #[inline]
    pub fn byte_count(self) -> usize {
        self.pixel_count() * 4
    }
}

/// The source format we detected — informational, lets the public API report
/// it back to JS and lets encoders pick a sensible default output format.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Gif,
    Webp,
}

impl Format {
    pub fn as_str(self) -> &'static str {
        match self {
            Format::Gif => "gif",
            Format::Webp => "webp",
        }
    }
}
