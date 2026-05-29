/// <reference lib="webworker" />
//
// Image-processing worker. Loads the Rust/WASM module in its own thread so the
// main UI thread never blocks during decode → warp → encode.
//
// Protocol: request/response with a numeric `id` so the client can correlate
// replies. Each `kind` defines its own payload shape; see Req / Res below.
//
// Transferable buffers:
//   - Incoming `bytes` is transferred from the main thread (zero-copy in)
//   - Outgoing `data` (cropped/round-tripped GIF) is transferred back
//
// Lifetime: created lazily by `wasm-worker-client.ts`; one Worker per app.

import * as core from "@/lib/wasm/image_core";

type CropOptsPlain = {
  src_w: number;
  src_h: number;
  rotation_rad: number;
  total_scale: number;
  image_center_x: number;
  image_center_y: number;
  crop_x: number;
  crop_y: number;
  crop_w: number;
  crop_h: number;
  output_w: number;
  output_h: number;
};

type ProbeResult = {
  width: number;
  height: number;
  frameCount: number;
  format: string;
};

export type WorkerReq =
  | { id: number; kind: "probe"; bytes: ArrayBuffer }
  | { id: number; kind: "roundtripGif"; bytes: ArrayBuffer }
  | { id: number; kind: "cropAnimated"; bytes: ArrayBuffer; opts: CropOptsPlain };

export type WorkerRes =
  | { id: number; kind: "ok"; data: ProbeResult | ArrayBuffer }
  | { id: number; kind: "err"; message: string };

// ---------------------------------------------------------------------------
// WASM init — lazy singleton.
// ---------------------------------------------------------------------------

let initPromise: Promise<typeof core> | null = null;

function getCore(): Promise<typeof core> {
  if (!initPromise) {
    initPromise = (async () => {
      await core.default();
      return core;
    })().catch((err) => {
      // Reset so the next request can retry from scratch.
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

// ---------------------------------------------------------------------------
// Message handler.
// ---------------------------------------------------------------------------

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (e: MessageEvent<WorkerReq>) => {
  const msg = e.data;
  try {
    const c = await getCore();

    if (msg.kind === "probe") {
      const info = c.probe(new Uint8Array(msg.bytes));
      const data: ProbeResult = {
        width: info.width,
        height: info.height,
        frameCount: info.frameCount,
        format: info.format,
      };
      ctx.postMessage({ id: msg.id, kind: "ok", data } satisfies WorkerRes);
      return;
    }

    if (msg.kind === "roundtripGif") {
      const out = c.roundtripGif(new Uint8Array(msg.bytes));
      const buf = toOwnedBuffer(out);
      ctx.postMessage(
        { id: msg.id, kind: "ok", data: buf } satisfies WorkerRes,
        [buf],
      );
      return;
    }

    if (msg.kind === "cropAnimated") {
      const o = msg.opts;
      // CropOptions lives in the worker's wasm instance, so we must construct
      // it here from the plain JS object the client sent.
      const opts = new c.CropOptions(
        o.src_w,
        o.src_h,
        o.rotation_rad,
        o.total_scale,
        o.image_center_x,
        o.image_center_y,
        o.crop_x,
        o.crop_y,
        o.crop_w,
        o.crop_h,
        o.output_w,
        o.output_h,
      );
      // cropAnimated picks GIF or WebP encode based on the input magic bytes.
      const out = c.cropAnimated(new Uint8Array(msg.bytes), opts);
      const buf = toOwnedBuffer(out);
      ctx.postMessage(
        { id: msg.id, kind: "ok", data: buf } satisfies WorkerRes,
        [buf],
      );
      return;
    }

    // Exhaustiveness — if a new kind is added to WorkerReq, TS will flag this.
    const _exhaustive: never = msg;
    void _exhaustive;
  } catch (err) {
    ctx.postMessage({
      id: msg.id,
      kind: "err",
      message: err instanceof Error ? err.message : String(err),
    } satisfies WorkerRes);
  }
};

/// Detach the Uint8Array from any wasm-memory backing and return an
/// ArrayBuffer we can hand to `postMessage` as a Transferable.
///
/// `wasm-bindgen` materializes `Vec<u8>` returns by copying from wasm memory
/// into a fresh JS-owned ArrayBuffer, so in practice `out.buffer` is already
/// transferable. We slice anyway because:
///   - it normalizes offset/length (some bindgen versions return a view)
///   - the result becomes a tightly-sized ArrayBuffer, which is what callers want
function toOwnedBuffer(out: Uint8Array): ArrayBuffer {
  return out.buffer.slice(
    out.byteOffset,
    out.byteOffset + out.byteLength,
  ) as ArrayBuffer;
}
