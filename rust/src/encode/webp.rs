//! Animated WebP encoder.
//!
//! `image-webp` 0.2 only ships a still-image encoder (VP8L lossless). To get
//! an animated WebP we:
//!
//!   1. Encode each frame as a *still* WebP with `WebPEncoder`. That yields
//!      a tiny RIFF file whose interesting payload is one VP8L sub-chunk.
//!   2. Slice the VP8L sub-chunk out of that still file.
//!   3. Hand-assemble an animated WebP container: RIFF + WEBP + VP8X + ANIM
//!      + one ANMF chunk per frame (wrapping the VP8L sub-chunk).
//!
//! Container layout reference:
//! https://developers.google.com/speed/webp/docs/riff_container
//!
//! Limitations of this approach:
//!   - Lossless only (VP8L). Output may be significantly larger than a
//!     libwebp-encoded source that used lossy VP8.
//!   - No frame-diff optimization — every frame is a full-canvas key frame.
//!   - No global ICC/EXIF/XMP forwarding (we synthesize a minimal container).

use crate::error::{Error, Result};
use crate::frame::Frame;

/// WebP canvas hard-limit per spec — VP8X stores width/height as `value − 1` in 24 bits,
/// but the format limits the canvas to 2^14 (16384) per side.
const MAX_DIM: u32 = 16384;
/// Maximum per-frame duration the format can express (24-bit ms).
const MAX_DURATION_MS: u32 = 0xFF_FFFF;

/// Encode a stream of RGBA frames as an animated WebP.
///
/// Iterator-based input keeps peak memory bounded: at most one still-frame
/// scratch buffer plus the growing `out` Vec lives at a time.
pub fn encode<I>(width: u32, height: u32, frames: I, loop_forever: bool) -> Result<Vec<u8>>
where
    I: IntoIterator<Item = Result<Frame>>,
{
    if width == 0 || height == 0 || width > MAX_DIM || height > MAX_DIM {
        return Err(Error::InvalidParams(format!(
            "canvas dimensions out of range: {width}x{height} (max {MAX_DIM})"
        )));
    }

    // Assemble all chunks AFTER the RIFF/WEBP header into one Vec; once
    // everything is in, we prepend the RIFF header with the final size.
    let mut chunks: Vec<u8> = Vec::new();

    write_vp8x(&mut chunks, width, height);
    write_anim(&mut chunks, loop_forever);

    let expected_rgba_len = (width as usize) * (height as usize) * 4;

    for frame_result in frames {
        let frame = frame_result?;
        if frame.rgba.len() != expected_rgba_len {
            return Err(Error::Encode(format!(
                "frame buffer size mismatch: got {}, expected {expected_rgba_len}",
                frame.rgba.len()
            )));
        }
        let vp8l_subchunk = encode_frame_as_vp8l(&frame.rgba, width, height)?;
        let delay = frame.delay_ms.min(MAX_DURATION_MS);
        write_anmf(&mut chunks, width, height, delay, &vp8l_subchunk);
    }

    // Now prepend the outer RIFF header. Total size of everything after the
    // 8-byte RIFF header is: 4 bytes ("WEBP") + chunks.
    let mut out = Vec::with_capacity(12 + chunks.len());
    out.extend_from_slice(b"RIFF");
    let riff_size = (4 + chunks.len()) as u32;
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(&chunks);
    Ok(out)
}

// ---------------------------------------------------------------------------
// Chunk writers
// ---------------------------------------------------------------------------

/// `VP8X` chunk — extended file flags. We always declare animation + alpha.
/// Payload is exactly 10 bytes; chunk total on disk is 18 (4 header + 4 size + 10 payload).
fn write_vp8x(out: &mut Vec<u8>, width: u32, height: u32) {
    out.extend_from_slice(b"VP8X");
    out.extend_from_slice(&10u32.to_le_bytes());

    // Feature flags byte:
    //   bit 4 (= 0x10) → has animation
    //   bit 1 (= 0x02) → has alpha channel
    // Others (ICC, EXIF, XMP) we don't synthesize.
    let flags: u8 = 0x10 | 0x02;
    out.push(flags);
    out.extend_from_slice(&[0, 0, 0]); // reserved

    write_u24_le(out, width - 1);
    write_u24_le(out, height - 1);
    // Total payload = 1 + 3 + 3 + 3 = 10 bytes ✓ (matches size we wrote above)
}

/// `ANIM` chunk — background color (BGRA) + loop count (u16).
/// Payload is 6 bytes; chunk total on disk is 14.
fn write_anim(out: &mut Vec<u8>, loop_forever: bool) {
    out.extend_from_slice(b"ANIM");
    out.extend_from_slice(&6u32.to_le_bytes());

    // Background color is BGRA, used when a frame's ANMF says "dispose to background".
    // We pick fully transparent — our frames are full-canvas with their own alpha.
    out.extend_from_slice(&[0, 0, 0, 0]);

    let loop_count: u16 = if loop_forever { 0 } else { 1 };
    out.extend_from_slice(&loop_count.to_le_bytes());
}

/// `ANMF` chunk wrapping a single frame's VP8L sub-chunk.
///
/// We emit each frame at (0,0), canvas-sized, with **blending disabled and no
/// dispose** — our decoder pipeline produces full-canvas RGBA per frame, so
/// each ANMF should fully replace the canvas with no compositing.
fn write_anmf(out: &mut Vec<u8>, width: u32, height: u32, delay_ms: u32, vp8l_subchunk: &[u8]) {
    // ANMF payload = 16-byte body + nested chunks. We only nest VP8L.
    let payload_size = 16 + vp8l_subchunk.len();
    out.extend_from_slice(b"ANMF");
    out.extend_from_slice(&(payload_size as u32).to_le_bytes());

    // --- 16-byte ANMF body ---
    write_u24_le(out, 0); // frame_x (in 2-pixel units; 0 → top-left aligned)
    write_u24_le(out, 0); // frame_y
    write_u24_le(out, width - 1); // width-1
    write_u24_le(out, height - 1); // height-1
    write_u24_le(out, delay_ms);

    // Flags byte (matches image-webp's reader: see decoder.rs read_frame()):
    //   bit 0 = dispose (1 → clear region to background after frame)
    //   bit 1 = NO blending (1 → frame REPLACES canvas; 0 → blend onto canvas)
    //
    // We want "replace canvas, then keep" → bit 1 set, bit 0 clear → 0b0000_0010.
    out.push(0b0000_0010);

    // --- nested VP8L sub-chunk (already includes its own 8-byte header + pad) ---
    out.extend_from_slice(vp8l_subchunk);

    // ANMF chunks themselves get a trailing pad byte if their payload size is odd.
    if (payload_size & 1) == 1 {
        out.push(0);
    }
}

#[inline]
fn write_u24_le(out: &mut Vec<u8>, v: u32) {
    // WebP stores width/height/duration as 24-bit little-endian ints.
    out.push((v & 0xFF) as u8);
    out.push(((v >> 8) & 0xFF) as u8);
    out.push(((v >> 16) & 0xFF) as u8);
}

// ---------------------------------------------------------------------------
// Frame → VP8L sub-chunk
// ---------------------------------------------------------------------------

/// Encode one RGBA frame as a still WebP via `image-webp`, then slice out its
/// VP8L sub-chunk (header + payload + optional pad byte) so we can embed it
/// inside an ANMF chunk.
///
/// A still WebP from `WebPEncoder::new(_)` with no metadata looks like:
/// ```text
///   [0..4]   "RIFF"
///   [4..8]   riff_size       (u32 LE; total bytes after this field)
///   [8..12]  "WEBP"
///   [12..16] "VP8L"          (4-char chunk header)
///   [16..20] vp8l_size       (u32 LE; size of vp8l data, not counting pad)
///   [20..]   vp8l data + optional 1-byte pad if vp8l_size is odd
/// ```
fn encode_frame_as_vp8l(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>> {
    let mut still = Vec::new();
    let encoder = image_webp::WebPEncoder::new(&mut still);
    encoder
        .encode(rgba, width, height, image_webp::ColorType::Rgba8)
        .map_err(|e| Error::Encode(format!("webp still encode: {e}")))?;

    if still.len() < 20 || &still[0..4] != b"RIFF" || &still[8..12] != b"WEBP" {
        return Err(Error::Encode(
            "webp still encoder produced non-RIFF output".into(),
        ));
    }
    if &still[12..16] != b"VP8L" {
        return Err(Error::Encode(format!(
            "webp still encoder produced unexpected chunk {:?} (want VP8L)",
            &still[12..16]
        )));
    }

    let vp8l_size = u32::from_le_bytes(still[16..20].try_into().unwrap()) as usize;
    let vp8l_padded = vp8l_size + (vp8l_size & 1);
    let end = 20 + vp8l_padded;
    if end > still.len() {
        return Err(Error::Encode(format!(
            "webp still encoder: vp8l_size={vp8l_size} extends past buffer {}",
            still.len()
        )));
    }
    // Return bytes [12..end] = the whole VP8L sub-chunk (8-byte header + payload + pad).
    Ok(still[12..end].to_vec())
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    fn solid_frame(w: u32, h: u32, color: [u8; 4], delay_ms: u32) -> Frame {
        let mut buf = Vec::with_capacity((w * h * 4) as usize);
        for _ in 0..(w * h) {
            buf.extend_from_slice(&color);
        }
        Frame {
            rgba: buf,
            delay_ms,
        }
    }

    /// Encode two trivial frames and assert the output is a well-formed
    /// animated WebP that we can decode back through `image-webp`.
    #[test]
    fn round_trip_two_frames() {
        let frames: Vec<Result<Frame>> = vec![
            Ok(solid_frame(8, 8, [255, 0, 0, 255], 100)),
            Ok(solid_frame(8, 8, [0, 255, 0, 255], 200)),
        ];
        let bytes = encode(8, 8, frames, true).expect("encode");

        let mut dec = image_webp::WebPDecoder::new(std::io::Cursor::new(&bytes))
            .expect("decode header");
        assert!(dec.is_animated(), "output should be animated");
        assert_eq!(dec.dimensions(), (8, 8));
        assert_eq!(dec.num_frames(), 2);

        let mut buf = vec![0u8; dec.output_buffer_size().unwrap()];
        let d1 = dec.read_frame(&mut buf).unwrap();
        assert_eq!(d1, 100);
        // Frame 1 should be red somewhere — first pixel.
        assert_eq!(&buf[0..4], &[255, 0, 0, 255]);

        let d2 = dec.read_frame(&mut buf).unwrap();
        assert_eq!(d2, 200);
        assert_eq!(&buf[0..4], &[0, 255, 0, 255]);
    }

    #[test]
    fn rejects_zero_dims() {
        let frames: Vec<Result<Frame>> = vec![];
        assert!(encode(0, 8, frames, true).is_err());
    }
}
