//! Encoders. Each module accepts a [`Frame`] iterator and writes a complete
//! file to a byte buffer.
//!
//! [`Frame`]: crate::frame::Frame

pub mod gif;
pub mod webp;
