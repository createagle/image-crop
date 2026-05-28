//! image_core — GIF/WebP animated image crop core.
//!
//! This crate compiles to WebAssembly via `wasm-pack` and is consumed
//! by the Next.js frontend through ES module imports.
//!
//! The functions below are stubs to verify the Rust → wasm → JS toolchain
//! end-to-end. Real decode / transform / encode work will replace them.

use wasm_bindgen::prelude::*;

/// Called by `wasm-pack`-generated glue right after instantiation.
/// Installs a panic hook so Rust panics surface as readable
/// `console.error` messages in the browser instead of `RuntimeError: unreachable`.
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

/// Reports the crate version baked in at compile time. Useful for
/// confirming the loaded wasm matches the source you think it does.
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

// ---------------------------------------------------------------------------
// Native-only tests (run with `cargo test`, NOT inside wasm).
// ---------------------------------------------------------------------------
#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    #[test]
    fn add_works() {
        assert_eq!(add(2, 3), 5);
    }

    #[test]
    fn version_non_empty() {
        assert!(!version().is_empty());
    }
}
