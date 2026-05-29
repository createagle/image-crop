//! image_core — animated GIF/WebP crop core, compiled to WebAssembly.
//!
//! Module layout:
//!   - `frame`         — format-agnostic intermediate representation
//!   - `error`         — flat error enum, displayed to JS as strings
//!   - `decode::{gif}` — input parsers, all yielding `Iterator<Item = Frame>`
//!   - `encode::{gif}` — output writers, consuming the same iterators
//!
//! Public WASM API (this file):
//!   - `probe(bytes)`         — quick format/dimensions/frame-count read
//!   - `roundtripGif(bytes)`  — M1: decode a GIF and re-encode it, no transform
//!   - smoke tests (`hello`, `add`, `version`) kept for toolchain verification

use std::io::Cursor;

use wasm_bindgen::prelude::*;

mod decode;
mod encode;
mod error;
mod frame;
mod transform;

use crate::decode::gif::GifDecoder;
use crate::decode::webp::WebpDecoder;
use crate::frame::Format;
use crate::transform::{WarpParams, warp_frame};

// ---------------------------------------------------------------------------
// Init / smoke tests
// ---------------------------------------------------------------------------

/// Called by `wasm-pack`-generated glue right after instantiation. Installs a
/// panic hook so Rust panics surface as readable `console.error` messages in
/// the browser instead of `RuntimeError: unreachable`.
#[wasm_bindgen(start)]
pub fn __start() {
    #[cfg(feature = "console_error_panic_hook")]
    console_error_panic_hook::set_once();
}

/// Smoke test: pure-Rust string round-trip across the JS boundary.
#[wasm_bindgen]
pub fn hello(name: &str) -> String {
    format!("Hello from Rust, {name}!")
}

/// Smoke test: numeric round-trip.
#[wasm_bindgen]
pub fn add(left: u32, right: u32) -> u32 {
    left + right
}

/// Reports the crate version baked in at compile time. Useful for confirming
/// the loaded wasm matches the source you think it does.
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

// ---------------------------------------------------------------------------
// Demo: WASM directly manipulates a DOM element looked up by id.
//
// These functions exist purely as a talk-time demo. They reach into the host
// document via `web-sys` — NOT through JS glue — to prove that wasm has full
// DOM access on the main thread. See `docs/演讲demo-wasm操作dom.md` for the
// live-coding script.
//
// IMPORTANT: `window()` / `document()` only exist on the **main thread**.
// If you `postMessage` an instance of this wasm to a Web Worker and call
// these functions there, every lookup returns `None` and you get a clear
// error. That's the boundary line: compute → Worker, DOM → main thread.
// ---------------------------------------------------------------------------

use wasm_bindgen::JsCast;
use web_sys::HtmlElement;

/// Find `document.getElementById(id)` or return a readable error.
/// Shared by all three demo functions below.
fn get_element_by_id(id: &str) -> Result<web_sys::Element, JsError> {
    let doc = web_sys::window()
        .ok_or_else(|| JsError::new("no `window` — wasm must run on the main thread for DOM access"))?
        .document()
        .ok_or_else(|| JsError::new("no `document` on window"))?;
    doc.get_element_by_id(id)
        .ok_or_else(|| JsError::new(&format!("element #{id} not found")))
}

/// Set `textContent` of `#{id}`. Equivalent JS:
/// `document.getElementById(id).textContent = text`.
#[wasm_bindgen(js_name = setTextById)]
pub fn set_text_by_id(id: &str, text: &str) -> Result<(), JsError> {
    let el = get_element_by_id(id)?;
    el.set_text_content(Some(text));
    Ok(())
}

/// Add one or more CSS classes to `#{id}`. Accepts a space-separated list,
/// like `"ring-2 ring-emerald-500"`. We split on whitespace and call
/// `classList.add` once per token — the native `DOMTokenList.add()` throws
/// `InvalidCharacterError` if you hand it a string with spaces in it, so
/// this wrapper exists to make the JS-facing API forgiving.
#[wasm_bindgen(js_name = addClassById)]
pub fn add_class_by_id(id: &str, class_names: &str) -> Result<(), JsError> {
    let el = get_element_by_id(id)?;
    let list = el.class_list();
    for token in class_names.split_whitespace() {
        list.add_1(token)
            .map_err(|_| JsError::new(&format!("classList.add({token:?}) failed")))?;
    }
    Ok(())
}

/// Set `style.backgroundColor` on `#{id}`. Equivalent JS:
/// `document.getElementById(id).style.backgroundColor = color`.
///
/// Demonstrates the `Element → HtmlElement` down-cast: `.style()` lives on
/// `HtmlElement`, not on the base `Element`, so we need `dyn_into`.
#[wasm_bindgen(js_name = paintById)]
pub fn paint_by_id(id: &str, color: &str) -> Result<(), JsError> {
    let el = get_element_by_id(id)?;
    let html_el: HtmlElement = el
        .dyn_into()
        .map_err(|_| JsError::new("element is not an HTMLElement"))?;
    html_el
        .style()
        .set_property("background-color", color)
        .map_err(|_| JsError::new("style.setProperty failed"))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Image probe
// ---------------------------------------------------------------------------

/// Lightweight metadata about an input file. JS gets each field via the
/// auto-generated getters listed below.
#[wasm_bindgen]
pub struct ImageInfo {
    width: u32,
    height: u32,
    frame_count: u32,
    format: String,
}

#[wasm_bindgen]
impl ImageInfo {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.width
    }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.height
    }
    #[wasm_bindgen(getter, js_name = frameCount)]
    pub fn frame_count(&self) -> u32 {
        self.frame_count
    }
    #[wasm_bindgen(getter)]
    pub fn format(&self) -> String {
        self.format.clone()
    }
}

/// Sniff format and report dimensions + frame count without doing full pixel
/// work. Both GIF and WebP probes parse only headers — no per-frame decode.
#[wasm_bindgen]
pub fn probe(bytes: &[u8]) -> Result<ImageInfo, JsError> {
    let fmt = decode::sniff(bytes).map_err(to_js)?;
    let (w, h, count) = match fmt {
        Format::Gif => decode::gif::count_frames(Cursor::new(bytes)).map_err(to_js)?,
        Format::Webp => decode::webp::probe_info(Cursor::new(bytes)).map_err(to_js)?,
    };
    Ok(ImageInfo {
        width: w,
        height: h,
        frame_count: count,
        format: fmt.as_str().to_string(),
    })
}

// ---------------------------------------------------------------------------
// M1: GIF → GIF round-trip (no transform)
// ---------------------------------------------------------------------------

/// Decode a GIF and re-encode it. Output bytes differ from input because we
/// re-quantize each frame independently, but the *animation* must look the same
/// (same dimensions, same frame count, same delays).
///
/// This is the milestone-1 smoke test for the decode → encode pipeline. Once
/// it works, M2 plugs a crop step between the two; M3 adds rotate/scale.
#[wasm_bindgen(js_name = roundtripGif)]
pub fn roundtrip_gif(bytes: &[u8]) -> Result<Vec<u8>, JsError> {
    let fmt = decode::sniff(bytes).map_err(to_js)?;
    if fmt != Format::Gif {
        return Err(JsError::new("roundtripGif: input is not a GIF"));
    }

    let decoder = GifDecoder::new(Cursor::new(bytes)).map_err(to_js)?;
    let canvas = decoder.canvas();

    encode::gif::encode(canvas.width, canvas.height, decoder, true).map_err(to_js)
}

// ---------------------------------------------------------------------------
// M3: crop + rotate + scale (GIF → GIF)
// ---------------------------------------------------------------------------

/// Parameters for a single export operation. Constructed on the JS side from
/// the editor's current state; see `transform::warp::WarpParams` for the
/// coordinate-space contract.
///
/// We keep this as a flat `#[wasm_bindgen]` struct (rather than passing a
/// `JsValue` and serde-deserializing) because the field set is small and
/// strongly typed — wasm-bindgen generates a TypeScript class with a
/// constructor that takes the same args, which is exactly what we want.
#[wasm_bindgen]
pub struct CropOptions {
    src_w: u32,
    src_h: u32,
    rotation_rad: f32,
    total_scale: f32,
    image_center_x: f32,
    image_center_y: f32,
    crop_x: f32,
    crop_y: f32,
    crop_w: f32,
    crop_h: f32,
    output_w: u32,
    output_h: u32,
}

#[wasm_bindgen]
impl CropOptions {
    // Positional constructor — JS calls `new CropOptions(src_w, src_h, ...)`.
    // The argument order matches the field order above; if you reorder fields,
    // update the JS call site too.
    #[allow(clippy::too_many_arguments)]
    #[wasm_bindgen(constructor)]
    pub fn new(
        src_w: u32,
        src_h: u32,
        rotation_rad: f32,
        total_scale: f32,
        image_center_x: f32,
        image_center_y: f32,
        crop_x: f32,
        crop_y: f32,
        crop_w: f32,
        crop_h: f32,
        output_w: u32,
        output_h: u32,
    ) -> Self {
        Self {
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
        }
    }
}

impl CropOptions {
    /// Internal: convert to the warp-layer struct.
    fn to_warp(&self) -> WarpParams {
        WarpParams {
            src_w: self.src_w,
            src_h: self.src_h,
            rotation_rad: self.rotation_rad,
            total_scale: self.total_scale,
            image_center_x: self.image_center_x,
            image_center_y: self.image_center_y,
            crop_x: self.crop_x,
            crop_y: self.crop_y,
            crop_w: self.crop_w,
            crop_h: self.crop_h,
            output_w: self.output_w,
            output_h: self.output_h,
        }
    }
}

/// Decode the input, apply [`CropOptions`] to every frame, re-encode in the
/// **same format** as the input. Dispatches by sniffing the file header.
///
/// Streaming over the decode iterator means peak memory stays bounded to
/// roughly two canvas buffers (current decode + current warp output) plus the
/// growing output `Vec`. We never collect frames.
#[wasm_bindgen(js_name = cropAnimated)]
pub fn crop_animated(bytes: &[u8], opts: &CropOptions) -> Result<Vec<u8>, JsError> {
    let fmt = decode::sniff(bytes).map_err(to_js)?;
    let warp = opts.to_warp();
    warp.validate().map_err(|e| JsError::new(&e))?;

    match fmt {
        Format::Gif => {
            let decoder = GifDecoder::new(Cursor::new(bytes)).map_err(to_js)?;
            check_src_dims("cropAnimated[gif]", decoder.canvas(), &warp)?;
            // Apply warp lazily; encoder consumes.
            let transformed =
                decoder.map(move |fr| fr.map(|f| warp_frame(&f, &warp)));
            encode::gif::encode(opts.output_w, opts.output_h, transformed, true)
                .map_err(to_js)
        }
        Format::Webp => {
            let decoder = WebpDecoder::new(Cursor::new(bytes)).map_err(to_js)?;
            check_src_dims("cropAnimated[webp]", decoder.canvas(), &warp)?;
            let loop_forever = decoder.loops_forever();
            let transformed =
                decoder.map(move |fr| fr.map(|f| warp_frame(&f, &warp)));
            encode::webp::encode(opts.output_w, opts.output_h, transformed, loop_forever)
                .map_err(to_js)
        }
    }
}

/// Backwards-compat alias: `cropGif` still works for callers that haven't
/// migrated yet. Routes through the new dispatcher; rejects non-GIF input.
#[wasm_bindgen(js_name = cropGif)]
pub fn crop_gif(bytes: &[u8], opts: &CropOptions) -> Result<Vec<u8>, JsError> {
    let fmt = decode::sniff(bytes).map_err(to_js)?;
    if fmt != Format::Gif {
        return Err(JsError::new("cropGif: input is not a GIF (use cropAnimated)"));
    }
    crop_animated(bytes, opts)
}

/// Cross-check the source dims the caller claimed against what the decoder
/// actually reports. Mismatch = wrong coordinate math on the JS side; better
/// to fail loud than produce a subtly wrong crop.
fn check_src_dims(
    ctx: &str,
    canvas: crate::frame::Canvas,
    warp: &WarpParams,
) -> Result<(), JsError> {
    if canvas.width != warp.src_w || canvas.height != warp.src_h {
        return Err(JsError::new(&format!(
            "{ctx}: source dims mismatch — opts say {}x{}, decoder reports {}x{}",
            warp.src_w, warp.src_h, canvas.width, canvas.height,
        )));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

#[inline]
fn to_js(e: error::Error) -> JsError {
    JsError::new(&e.to_string())
}

// ---------------------------------------------------------------------------
// Native-only tests
// ---------------------------------------------------------------------------
#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    #[test]
    fn add_works() {
        assert_eq!(add(2, 3), 5);
    }

    #[test]
    fn sniff_rejects_garbage() {
        assert!(decode::sniff(&[0; 32]).is_err());
    }

    #[test]
    fn version_non_empty() {
        assert!(!version().is_empty());
    }
}
