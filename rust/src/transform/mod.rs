//! Geometric transforms applied per-frame, between decode and encode.
//!
//! Today: a single affine warp that folds crop + rotation + scale into one
//! inverse-mapped pass with bilinear sampling. The warp is format-agnostic — it
//! takes an RGBA [`Frame`] and returns an RGBA [`Frame`] — so the same path
//! will work for WebP input once that decoder lands.
//!
//! [`Frame`]: crate::frame::Frame

pub mod warp;

pub use warp::{WarpParams, warp_frame};
