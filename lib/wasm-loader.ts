// Singleton loader for the Rust/WASM `image_core` module.
//
// Why a singleton:
//   - WebAssembly.Module instantiation is expensive (~tens of ms + network).
//   - The module holds the wasm linear memory; we want exactly one shared instance
//     across the React tree, not one per component.
//
// The dynamic `import()` lets Next.js code-split the wasm out of the main bundle,
// so the landing page stays small until something actually needs it.

type ImageCore = typeof import("./wasm/image_core");

let modulePromise: Promise<ImageCore> | null = null;

export function getImageCore(): Promise<ImageCore> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const mod = await import("./wasm/image_core");
      // `default` is the wasm-bindgen-generated initializer.
      // Must be awaited before any exported function can be called.
      await mod.default();
      return mod;
    })().catch((err) => {
      // Reset so a future retry can try again from scratch.
      modulePromise = null;
      throw err;
    });
  }
  return modulePromise;
}
