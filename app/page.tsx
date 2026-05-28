"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  RiCropFill,
  RiDownload2Line,
  RiRefreshLine,
  RiCloseLine,
} from "@remixicon/react";
import { UploadZone } from "@/components/upload-zone";
import { CropEditor, type Rect } from "@/components/crop-editor";
import { ControlPanel } from "@/components/control-panel";
import { cn, detectFormat, formatBytes } from "@/lib/utils";

interface LoadedFile {
  file: File;
  url: string;
  format: ReturnType<typeof detectFormat>;
}

export default function Home() {
  const [loaded, setLoaded] = useState<LoadedFile | null>(null);
  const [imgDims, setImgDims] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [aspect, setAspect] = useState<number | null>(null);
  const [rotation, setRotation] = useState(0);
  const [scale, setScale] = useState(1);
  const [crop, setCrop] = useState<Rect | null>(null);

  const handleFile = useCallback((file: File) => {
    const url = URL.createObjectURL(file);
    setLoaded({ file, url, format: detectFormat(file) });
    setAspect(null);
    setRotation(0);
    setScale(1);
    setCrop(null);
    setImgDims(null);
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
  };

  const handleReset = () => {
    setAspect(null);
    setRotation(0);
    setScale(1);
    setCrop(null);
  };

  // Output dims = crop in source image pixels (approximate; ignores rotation/scale for now)
  const outputDims = useMemo(() => {
    if (!crop || !imgDims) return null;
    // crop is in container px; we don't have direct mapping without container size.
    // For UI display, just round crop dims — the WASM layer will compute exact source-pixel crop.
    return { w: Math.round(crop.w), h: Math.round(crop.h) };
  }, [crop, imgDims]);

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
            className={cn(
              "h-8 px-4 rounded-md text-xs font-medium flex items-center gap-1.5",
              "bg-foreground text-background hover:opacity-90 transition-opacity",
            )}
          >
            <RiDownload2Line className="w-3.5 h-3.5" />
            导出 {loaded.format.toUpperCase()}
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
    </div>
  );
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
