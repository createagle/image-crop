"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  RiCropFill,
  RiDownload2Line,
  RiRefreshLine,
  RiCloseLine,
  RiLoader4Line,
} from "@remixicon/react";
import { UploadZone } from "@/components/upload-zone";
import {
  CropEditor,
  type Rect,
  type EditorLayout,
} from "@/components/crop-editor";
import { ControlPanel } from "@/components/control-panel";
import { DevPanel } from "@/components/dev-panel";
import { cn, detectFormat, formatBytes } from "@/lib/utils";
import { cropAnimated } from "@/lib/wasm-worker-client";

interface LoadedFile {
  file: File;
  url: string;
  format: ReturnType<typeof detectFormat>;
}

type ExportState =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "err"; message: string };

export default function Home() {
  const [loaded, setLoaded] = useState<LoadedFile | null>(null);
  const [imgDims, setImgDims] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [layout, setLayout] = useState<EditorLayout | null>(null);
  const [aspect, setAspect] = useState<number | null>(null);
  const [rotation, setRotation] = useState(0);
  const [scale, setScale] = useState(1);
  const [crop, setCrop] = useState<Rect | null>(null);
  const [exportState, setExportState] = useState<ExportState>({ kind: "idle" });

  const handleFile = useCallback((file: File) => {
    const url = URL.createObjectURL(file);
    setLoaded({ file, url, format: detectFormat(file) });
    setAspect(null);
    setRotation(0);
    setScale(1);
    setCrop(null);
    setImgDims(null);
    setLayout(null);
    setExportState({ kind: "idle" });
  }, []);

  useEffect(() => {
    return () => {
      if (loaded) URL.revokeObjectURL(loaded.url);
    };
  }, [loaded]);

  const handleClear = () => {
    if (loaded) URL.revokeObjectURL(loaded.url);
    setLoaded(null);
    setCrop(null);
    setImgDims(null);
    setLayout(null);
    setExportState({ kind: "idle" });
  };

  const handleReset = () => {
    setAspect(null);
    setRotation(0);
    setScale(1);
    setCrop(null);
  };

  // Output dimensions in *source* pixels — one output pixel per source pixel,
  // no needless up- or down-sampling. See WarpParams docs in Rust.
  const outputDims = useMemo(() => {
    if (!crop || !layout || layout.fit === 0) return null;
    const totalScale = layout.fit * scale;
    return {
      w: Math.max(1, Math.round(crop.w / totalScale)),
      h: Math.max(1, Math.round(crop.h / totalScale)),
    };
  }, [crop, layout, scale]);

  const canExport =
    (loaded?.format === "gif" || loaded?.format === "webp") &&
    !!crop &&
    !!layout &&
    !!imgDims &&
    !!outputDims &&
    exportState.kind !== "running";

  const handleExport = useCallback(async () => {
    if (
      !loaded ||
      !crop ||
      !layout ||
      !imgDims ||
      !outputDims ||
      (loaded.format !== "gif" && loaded.format !== "webp")
    ) {
      return;
    }
    setExportState({ kind: "running" });
    try {
      // arrayBuffer is transferred to the worker (detached after this call).
      const bytes = await loaded.file.arrayBuffer();
      const out = await cropAnimated(bytes, {
        src_w: imgDims.width,
        src_h: imgDims.height,
        rotation_rad: (rotation * Math.PI) / 180, // CSS deg → rad
        total_scale: layout.fit * scale,
        image_center_x: layout.imageCenterX,
        image_center_y: layout.imageCenterY,
        crop_x: crop.x,
        crop_y: crop.y,
        crop_w: crop.w,
        crop_h: crop.h,
        output_w: outputDims.w,
        output_h: outputDims.h,
      });
      const mime = loaded.format === "webp" ? "image/webp" : "image/gif";
      const blob = new Blob([out as BlobPart], { type: mime });
      // Trigger download
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = makeExportName(loaded.file.name, loaded.format);
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      // Defer revoke; some browsers race the click → revoke window otherwise.
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      setExportState({ kind: "idle" });
    } catch (e) {
      setExportState({
        kind: "err",
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }, [loaded, crop, layout, imgDims, outputDims, rotation, scale]);

  if (!loaded) {
    return (
      <div className="flex flex-1 min-h-screen flex-col">
        <UploadZone onFile={handleFile} />
      </div>
    );
  }

  return (
    <div className="flex flex-col flex-1 min-h-screen">
      {/* Top bar */}
      <header className="h-14 border-b bg-card/60 backdrop-blur flex items-center px-5 gap-4 shrink-0">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-md bg-foreground text-background flex items-center justify-center">
            <RiCropFill className="w-4 h-4" />
          </div>
          <span className="font-semibold text-sm">GifCrop</span>
        </div>

        <div className="h-5 w-px bg-border" />

        <div className="flex items-center gap-3 min-w-0">
          <span className="text-sm truncate max-w-[260px]" title={loaded.file.name}>
            {loaded.file.name}
          </span>
          <FormatBadge format={loaded.format} />
          {imgDims && (
            <span className="text-xs text-muted-foreground font-mono">
              {imgDims.width} × {imgDims.height}
            </span>
          )}
          <span className="text-xs text-muted-foreground">
            {formatBytes(loaded.file.size)}
          </span>
        </div>

        <div className="ml-auto flex items-center gap-2">
          {exportState.kind === "err" && (
            <span
              className="text-[11px] text-red-500 font-mono max-w-[260px] truncate"
              title={exportState.message}
            >
              {exportState.message}
            </span>
          )}
          <button
            onClick={handleReset}
            className="h-8 px-3 rounded-md border text-xs font-medium hover:bg-muted flex items-center gap-1.5 transition-colors"
          >
            <RiRefreshLine className="w-3.5 h-3.5" />
            重置
          </button>
          <button
            onClick={handleClear}
            className="h-8 w-8 rounded-md border text-xs font-medium hover:bg-muted flex items-center justify-center transition-colors"
            title="移除当前文件"
          >
            <RiCloseLine className="w-4 h-4" />
          </button>
          <button
            onClick={handleExport}
            disabled={!canExport}
            className={cn(
              "h-8 px-4 rounded-md text-xs font-medium flex items-center gap-1.5",
              "bg-foreground text-background hover:opacity-90 transition-opacity",
              "disabled:opacity-50 disabled:cursor-not-allowed",
            )}
            title={
              loaded.format !== "gif" && loaded.format !== "webp"
                ? "目前仅支持 GIF 和 WebP 动图"
                : undefined
            }
          >
            {exportState.kind === "running" ? (
              <RiLoader4Line className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RiDownload2Line className="w-3.5 h-3.5" />
            )}
            {exportState.kind === "running"
              ? "导出中…"
              : `导出 ${loaded.format.toUpperCase()}`}
          </button>
        </div>
      </header>

      {/* Editor + Panel */}
      <div className="flex flex-1 min-h-0">
        <main className="flex-1 min-w-0 relative">
          <CropEditor
            src={loaded.url}
            rotation={rotation}
            scale={scale}
            aspect={aspect}
            crop={crop}
            onCropChange={setCrop}
            onImageReady={setImgDims}
            onLayoutChange={setLayout}
          />
        </main>
        <ControlPanel
          aspect={aspect}
          rotation={rotation}
          scale={scale}
          outputDims={outputDims}
          onAspectChange={setAspect}
          onRotationChange={setRotation}
          onScaleChange={setScale}
          onReset={handleReset}
        />
      </div>

      <DevPanel file={loaded.file} sourceUrl={loaded.url} />
    </div>
  );
}

/// Suggest "foo-cropped.<ext>" matching the source format.
function makeExportName(original: string, format: string): string {
  const ext = format === "webp" ? "webp" : "gif";
  const dot = original.lastIndexOf(".");
  if (dot < 0) return `${original}-cropped.${ext}`;
  return `${original.slice(0, dot)}-cropped.${ext}`;
}

function FormatBadge({ format }: { format: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold uppercase",
        format === "gif"
          ? "bg-amber-500/15 text-amber-500 border border-amber-500/20"
          : format === "webp"
            ? "bg-emerald-500/15 text-emerald-500 border border-emerald-500/20"
            : "bg-muted text-muted-foreground border",
      )}
    >
      {format}
    </span>
  );
}
