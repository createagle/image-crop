//! Decoders. Each submodule exposes an iterator-style API that yields
//! [`Frame`]s composited against the canvas, so callers never see disposal
//! or sub-rect placement.
//!
//! [`Frame`]: crate::frame::Frame

pub mod gif;
pub mod webp;

use crate::error::Error;
use crate::frame::Format;

/// Sniff the first few bytes to pick a decoder. We use magic numbers rather
/// than file extensions because the JS side hands us a raw `Uint8Array`.
pub fn sniff(bytes: &[u8]) -> Result<Format, Error> {
    // GIF: "GIF87a" or "GIF89a"
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Ok(Format::Gif);
    }
    // WebP: "RIFF" .... "WEBP"
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Ok(Format::Webp);
    }
    Err(Error::UnknownFormat)
}
