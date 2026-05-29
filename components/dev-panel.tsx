"use client";

// Dev-only verification panel for the Rust/WASM pipeline.
// Shows probe() metadata and runs the M1 GIF round-trip end-to-end, displaying
// the result side-by-side with the source so we can visually confirm parity.
// Safe to delete once we have full UI integration of crop_animated().

import { useEffect, useState } from "react";
import {
  RiBugLine,
  RiPlayLine,
  RiCheckLine,
  RiCloseCircleLine,
  RiDownload2Line,
} from "@remixicon/react";
import { cn, formatBytes } from "@/lib/utils";
import { probe as probeInWorker, roundtripGif } from "@/lib/wasm-worker-client";

interface DevPanelProps {
  file: File | null;
  sourceUrl: string | null;
}

type ProbeResult = {
  width: number;
  height: number;
  frameCount: number;
  format: string;
};

type RoundtripState =
  | { kind: "idle" }
  | { kind: "running"; phase: string }
  | { kind: "ok"; url: string; bytes: number; ms: number }
  | { kind: "err"; message: string };

export function DevPanel({ file, sourceUrl }: DevPanelProps) {
  const [open, setOpen] = useState(true);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probeErr, setProbeErr] = useState<string | null>(null);
  const [rt, setRt] = useState<RoundtripState>({ kind: "idle" });

  // Run probe automatically when a file is loaded.
  useEffect(() => {
    if (!file) {
      setProbe(null);
      setProbeErr(null);
      setRt({ kind: "idle" });
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const bytes = await file.arrayBuffer();
        const info = await probeInWorker(bytes);
        if (cancelled) return;
        setProbe(info);
        setProbeErr(null);
      } catch (e) {
        if (cancelled) return;
        setProbeErr(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file]);

  // Revoke result blob URL on unmount / re-run.
  useEffect(() => {
    if (rt.kind === "ok") {
      return () => URL.revokeObjectURL(rt.url);
    }
  }, [rt]);

  const runRoundtrip = async () => {
    if (!file) return;
    setRt({ kind: "running", phase: "reading file" });
    try {
      const bytes = await file.arrayBuffer();
      setRt({ kind: "running", phase: "encoding (worker)" });
      const t0 = performance.now();
      const out = await roundtripGif(bytes);
      const ms = performance.now() - t0;
      const blob = new Blob([out as BlobPart], { type: "image/gif" });
      const url = URL.createObjectURL(blob);
      setRt({ kind: "ok", url, bytes: blob.size, ms });
    } catch (e) {
      setRt({
        kind: "err",
        message: e instanceof Error ? e.message : String(e),
      });
    }
  };

  if (!file) return null;

  return (
    <div className="fixed bottom-4 left-4 z-50 max-w-sm">
      <div
        className={cn(
          "rounded-lg border bg-card/95 backdrop-blur shadow-lg",
          "text-xs",
        )}
      >
        <button
          onClick={() => setOpen(!open)}
          className="w-full flex items-center gap-2 px-3 py-2 text-foreground/80 hover:text-foreground"
        >
          <RiBugLine className="w-3.5 h-3.5" />
          <span className="font-medium">调试面板</span>
          <span className="ml-auto text-muted-foreground">
            {open ? "−" : "+"}
          </span>
        </button>

        {open && (
          <div className="border-t px-3 py-3 flex flex-col gap-3">
            {/* Probe */}
            <section>
              <SectionLabel>probe()</SectionLabel>
              {probeErr ? (
                <div className="text-red-500 font-mono break-all">
                  {probeErr}
                </div>
              ) : probe ? (
                <div className="font-mono text-muted-foreground">
                  <KV k="format" v={probe.format} />
                  <KV k="size" v={`${probe.width} × ${probe.height}`} />
                  <KV k="frames" v={String(probe.frameCount)} />
                </div>
              ) : (
                <div className="text-muted-foreground">解析中…</div>
              )}
            </section>

            {/* Roundtrip */}
            <section className="flex flex-col gap-2">
              <SectionLabel>roundtripGif()</SectionLabel>
              <button
                onClick={runRoundtrip}
                disabled={rt.kind === "running" || !probe || probe.format !== "gif"}
                className={cn(
                  "inline-flex items-center justify-center gap-1.5",
                  "h-7 px-3 rounded-md border bg-background/60",
                  "hover:bg-muted transition-colors",
                  "disabled:opacity-50 disabled:cursor-not-allowed",
                )}
                title={
                  probe?.format !== "gif"
                    ? "M1 仅支持 GIF;请上传 .gif 文件"
                    : undefined
                }
              >
                <RiPlayLine className="w-3 h-3" />
                {rt.kind === "running" ? rt.phase : "运行 GIF 往返"}
              </button>

              {rt.kind === "ok" && (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-1.5 font-mono text-emerald-500">
                    <RiCheckLine className="w-3.5 h-3.5" />
                    {formatBytes(rt.bytes)} · {rt.ms.toFixed(0)} ms
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Thumb label="源" src={sourceUrl} />
                    <Thumb label="往返后" src={rt.url} />
                  </div>
                  <a
                    href={rt.url}
                    download={`roundtrip-${file.name}`}
                    className="inline-flex items-center justify-center gap-1 h-6 px-2 rounded-md border text-[10px] hover:bg-muted"
                  >
                    <RiDownload2Line className="w-3 h-3" />
                    下载结果
                  </a>
                </div>
              )}
              {rt.kind === "err" && (
                <div className="flex items-start gap-1.5 text-red-500 font-mono break-all">
                  <RiCloseCircleLine className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  {rt.message}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium mb-1">
      {children}
    </div>
  );
}

function KV({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-2 py-0.5">
      <span>{k}</span>
      <span className="text-foreground">{v}</span>
    </div>
  );
}

function Thumb({ label, src }: { label: string; src: string | null }) {
  return (
    <div className="flex flex-col items-center gap-1">
      <div className="text-[10px] text-muted-foreground">{label}</div>
      <div className="w-full aspect-square rounded border checker overflow-hidden">
        {src && (
           
          <img
            src={src}
            alt={label}
            className="w-full h-full object-contain"
          />
        )}
      </div>
    </div>
  );
}
