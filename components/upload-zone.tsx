"use client";

import { useCallback, useRef, useState } from "react";
import {
  RiUploadCloud2Line,
  RiImage2Line,
  RiSparkling2Line,
  RiShieldCheckLine,
  RiFlashlightLine,
} from "@remixicon/react";
import { cn, formatBytes } from "@/lib/utils";
import { WasmCheck } from "@/components/wasm-check";
import { DomDemo } from "@/components/dom-demo";

interface UploadZoneProps {
  onFile: (file: File) => void;
}

const ACCEPTED = ["image/gif", "image/webp"];
const MAX_BYTES = 50 * 1024 * 1024;

export function UploadZone({ onFile }: UploadZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFile = useCallback(
    (file: File | null | undefined) => {
      if (!file) return;
      const isAccepted =
        ACCEPTED.includes(file.type) ||
        /\.(gif|webp)$/i.test(file.name);
      if (!isAccepted) {
        setError("只支持 GIF / WebP 格式");
        return;
      }
      if (file.size > MAX_BYTES) {
        setError(`文件不能超过 ${formatBytes(MAX_BYTES)}`);
        return;
      }
      setError(null);
      onFile(file);
    },
    [onFile],
  );

  return (
    <div className="flex flex-1 items-center justify-center px-6 py-12">
      <div className="w-full max-w-2xl flex flex-col items-center gap-10">
        {/* Brand */}
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border bg-card/60 backdrop-blur text-xs text-muted-foreground">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-accent" />
            纯前端 · 不上传服务器
          </div>
          <h1 className="text-5xl font-semibold tracking-tight">
            <span className="shimmer-text">动图裁剪</span>
          </h1>
          <p className="text-base text-muted-foreground max-w-md leading-relaxed">
            保留 GIF / WebP 动图的所有帧，自由裁剪、旋转、缩放后仍是会动的图。
          </p>
        </div>

        {/* Drop zone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            handleFile(e.dataTransfer.files?.[0]);
          }}
          onClick={() => inputRef.current?.click()}
          className={cn(
            "group relative w-full cursor-pointer overflow-hidden",
            "rounded-2xl border-2 border-dashed transition-all duration-200",
            "px-6 py-14 flex flex-col items-center gap-5",
            "bg-card/40 backdrop-blur",
            dragging
              ? "border-accent bg-accent/10 scale-[1.01]"
              : "border-border hover:border-muted-foreground/40 hover:bg-card/80",
          )}
        >
          {/* gradient accent */}
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-500"
            style={{
              background:
                "radial-gradient(600px circle at 50% 0%, color-mix(in oklab, var(--accent) 12%, transparent), transparent 60%)",
            }}
          />

          <div
            className={cn(
              "relative flex items-center justify-center w-16 h-16 rounded-2xl",
              "border bg-background/60 backdrop-blur",
              "transition-transform duration-300",
              dragging ? "scale-110" : "group-hover:scale-105",
            )}
          >
            <RiUploadCloud2Line className="w-7 h-7 text-foreground" />
            <span className="absolute -inset-px rounded-2xl ring-1 ring-inset ring-white/5" />
          </div>

          <div className="flex flex-col items-center gap-1.5 text-center">
            <p className="text-base font-medium">
              {dragging ? "松开以上传" : "拖入文件，或点击选择"}
            </p>
            <p className="text-xs text-muted-foreground">
              支持 GIF / WebP · 最大 {formatBytes(MAX_BYTES)}
            </p>
          </div>

          <input
            ref={inputRef}
            type="file"
            accept=".gif,.webp,image/gif,image/webp"
            className="hidden"
            onChange={(e) => handleFile(e.target.files?.[0])}
          />
        </div>

        {error && (
          <div className="text-sm text-red-500 -mt-4">{error}</div>
        )}

        {/* Features */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 w-full">
          <FeatureCard
            icon={<RiImage2Line className="w-4 h-4" />}
            title="保留每一帧"
            desc="不会变成静态图"
          />
          <FeatureCard
            icon={<RiFlashlightLine className="w-4 h-4" />}
            title="Rust + WASM"
            desc="原生级处理速度"
          />
          <FeatureCard
            icon={<RiShieldCheckLine className="w-4 h-4" />}
            title="本地处理"
            desc="文件不离开浏览器"
          />
        </div>

        <WasmCheck />
        <DomDemo />
      </div>
    </div>
  );
}

function FeatureCard({
  icon,
  title,
  desc,
}: {
  icon: React.ReactNode;
  title: string;
  desc: string;
}) {
  return (
    <div className="flex items-start gap-3 rounded-xl border bg-card/40 px-4 py-3 backdrop-blur">
      <div className="flex items-center justify-center w-7 h-7 rounded-md bg-muted text-foreground shrink-0">
        {icon}
      </div>
      <div className="flex flex-col gap-0.5 min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-muted-foreground truncate">{desc}</p>
      </div>
    </div>
  );
}
