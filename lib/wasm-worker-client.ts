// Main-thread client for the image-processing worker.
//
// Wraps the postMessage protocol into typed Promises. Singleton worker —
// the wasm module is heavy to initialize, we want exactly one across the app.
//
// Inputs (file bytes) and outputs (encoded blobs) are sent as Transferable
// ArrayBuffers, so neither side pays a copy on the boundary. Callers should
// assume their input ArrayBuffer is detached after a call — pass a fresh one
// or a clone if you still need the original.

"use client";

import type {
  WorkerReq,
  WorkerRes,
} from "@/workers/image-worker";

export type ProbeResult = {
  width: number;
  height: number;
  frameCount: number;
  format: string;
};

export type CropOptsPlain = {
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

// ---------------------------------------------------------------------------
// Singleton worker + pending-request table.
// ---------------------------------------------------------------------------

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<
  number,
  { resolve: (v: unknown) => void; reject: (e: Error) => void }
>();

function getWorker(): Worker {
  if (worker) return worker;
  if (typeof window === "undefined") {
    throw new Error("wasm-worker-client used during SSR — call from a client component");
  }
  worker = new Worker(
    new URL("../workers/image-worker.ts", import.meta.url),
    { type: "module" },
  );
  worker.onmessage = (e: MessageEvent<WorkerRes>) => {
    const res = e.data;
    const p = pending.get(res.id);
    if (!p) return;
    pending.delete(res.id);
    if (res.kind === "ok") p.resolve(res.data);
    else p.reject(new Error(res.message));
  };
  worker.onerror = (e) => {
    // This catches load/parse errors before any specific request can fail;
    // we don't know which `id` to reject, so reject all in-flight.
    const msg = e.message || "worker error";
    for (const [, p] of pending) p.reject(new Error(msg));
    pending.clear();
  };
  return worker;
}

function request<T>(req: WorkerReq, transfer: Transferable[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    pending.set(req.id, {
      resolve: resolve as (v: unknown) => void,
      reject,
    });
    getWorker().postMessage(req, transfer);
  });
}

// ---------------------------------------------------------------------------
// Public API. Each function detaches its `bytes` ArrayBuffer.
// ---------------------------------------------------------------------------

export function probe(bytes: ArrayBuffer): Promise<ProbeResult> {
  const id = nextId++;
  return request<ProbeResult>({ id, kind: "probe", bytes }, [bytes]);
}

export async function roundtripGif(bytes: ArrayBuffer): Promise<Uint8Array> {
  const id = nextId++;
  const out = await request<ArrayBuffer>({ id, kind: "roundtripGif", bytes }, [
    bytes,
  ]);
  return new Uint8Array(out);
}

/// Crop + warp an animated image. Picks GIF or WebP encode automatically
/// based on the input bytes' magic — output mime/extension should match.
export async function cropAnimated(
  bytes: ArrayBuffer,
  opts: CropOptsPlain,
): Promise<Uint8Array> {
  const id = nextId++;
  const out = await request<ArrayBuffer>(
    { id, kind: "cropAnimated", bytes, opts },
    [bytes],
  );
  return new Uint8Array(out);
}
