//! Crate error type. We keep one flat enum: errors cross the wasm boundary as
//! readable strings (via `Display`), so a deeply structured hierarchy buys nothing.

use std::fmt;

#[derive(Debug)]
pub enum Error {
    /// Bytes don't match any format we can decode (or magic check failed).
    UnknownFormat,
    /// Format-specific decode failure with a contextual message.
    Decode(String),
    /// Format-specific encode failure with a contextual message.
    Encode(String),
    /// Quantization failed (palette synthesis).
    Quantize(String),
    /// Crop rect / output size out of bounds, NaN rotation, etc.
    InvalidParams(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::UnknownFormat => write!(f, "unknown or unsupported image format"),
            Error::Decode(m) => write!(f, "decode error: {m}"),
            Error::Encode(m) => write!(f, "encode error: {m}"),
            Error::Quantize(m) => write!(f, "quantize error: {m}"),
            Error::InvalidParams(m) => write!(f, "invalid parameters: {m}"),
        }
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;
