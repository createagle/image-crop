"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";

export type Rect = { x: number; y: number; w: number; h: number };

/// Layout info the editor publishes upward so callers (page.tsx) can convert
/// the crop rectangle from container pixels into source-pixel space when
/// exporting. Everything is in *container coordinates* — the same coordinate
/// system the [`Rect`] passed in `onCropChange` uses.
export interface EditorLayout {
  /// Multiplier the source image was scaled by to fit the editor canvas.
  /// `source_pixel * fit` = container pixel (before any user rotate/scale).
  fit: number;
  /// Center of the displayed image rect, in container coords. CSS rotation /
  /// scale happen around this point.
  imageCenterX: number;
  imageCenterY: number;
}

interface CropEditorProps {
  src: string;
  rotation: number;
  scale: number;
  aspect: number | null;
  crop: Rect | null;
  onCropChange: (crop: Rect) => void;
  onImageReady: (dims: { width: number; height: number }) => void;
  onLayoutChange?: (layout: EditorLayout) => void;
}

type DragMode =
  | { kind: "move"; startX: number; startY: number; orig: Rect }
  | {
      kind: "resize";
      handle: Handle;
      startX: number;
      startY: number;
      orig: Rect;
    }
  | null;

type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const MIN_SIZE = 24;

export function CropEditor({
  src,
  rotation,
  scale,
  aspect,
  crop,
  onCropChange,
  onImageReady,
  onLayoutChange,
}: CropEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerSize, setContainerSize] = useState({ w: 0, h: 0 });
  const [imgNat, setImgNat] = useState<{ w: number; h: number } | null>(null);
  const [drag, setDrag] = useState<DragMode>(null);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setContainerSize({ w: r.width, h: r.height });
    });
    observer.observe(el);
    const r = el.getBoundingClientRect();
    setContainerSize({ w: r.width, h: r.height });
    return () => observer.disconnect();
  }, []);

  // Compute fit-to-container display rect for the image
  const fit = useMemo(() => {
    if (!imgNat || containerSize.w === 0 || containerSize.h === 0) return 0;
    return (
      Math.min(containerSize.w / imgNat.w, containerSize.h / imgNat.h) * 0.88
    );
  }, [imgNat, containerSize]);

  const displayW = imgNat ? imgNat.w * fit : 0;
  const displayH = imgNat ? imgNat.h * fit : 0;
  const imgLeft = (containerSize.w - displayW) / 2;
  const imgTop = (containerSize.h - displayH) / 2;

  // Publish current layout upward whenever it changes. This is what page.tsx
  // needs to convert container-space crop rectangles into source-pixel space
  // at export time.
  useEffect(() => {
    if (!onLayoutChange || !imgNat || fit === 0) return;
    onLayoutChange({
      fit,
      imageCenterX: imgLeft + displayW / 2,
      imageCenterY: imgTop + displayH / 2,
    });
  }, [onLayoutChange, imgNat, fit, imgLeft, imgTop, displayW, displayH]);

  // Initialize crop to image bounds once
  useEffect(() => {
    if (imgNat && containerSize.w > 0 && !crop) {
      onCropChange({
        x: imgLeft,
        y: imgTop,
        w: displayW,
        h: displayH,
      });
    }
  }, [
    imgNat,
    containerSize.w,
    crop,
    onCropChange,
    imgLeft,
    imgTop,
    displayW,
    displayH,
  ]);

  // Aspect ratio enforcement: when aspect changes, re-fit crop
  useEffect(() => {
    if (!crop || !aspect) return;
    const currentAspect = crop.w / crop.h;
    if (Math.abs(currentAspect - aspect) < 0.001) return;
    // adjust height based on width, keeping center
    const cx = crop.x + crop.w / 2;
    const cy = crop.y + crop.h / 2;
    let newW = crop.w;
    let newH = newW / aspect;
    if (newH > containerSize.h) {
      newH = containerSize.h;
      newW = newH * aspect;
    }
    onCropChange({
      x: cx - newW / 2,
      y: cy - newH / 2,
      w: newW,
      h: newH,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aspect]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent, mode: DragMode) => {
      e.preventDefault();
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
      setDrag(mode);
    },
    [],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!drag || !crop) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;

      if (drag.kind === "move") {
        const next: Rect = {
          x: drag.orig.x + dx,
          y: drag.orig.y + dy,
          w: drag.orig.w,
          h: drag.orig.h,
        };
        // clamp to container
        next.x = Math.max(0, Math.min(containerSize.w - next.w, next.x));
        next.y = Math.max(0, Math.min(containerSize.h - next.h, next.y));
        onCropChange(next);
      } else if (drag.kind === "resize") {
        const o = drag.orig;
        let x = o.x;
        let y = o.y;
        let w = o.w;
        let h = o.h;
        const h_ = drag.handle;
        if (h_.includes("e")) w = Math.max(MIN_SIZE, o.w + dx);
        if (h_.includes("s")) h = Math.max(MIN_SIZE, o.h + dy);
        if (h_.includes("w")) {
          const newW = Math.max(MIN_SIZE, o.w - dx);
          x = o.x + (o.w - newW);
          w = newW;
        }
        if (h_.includes("n")) {
          const newH = Math.max(MIN_SIZE, o.h - dy);
          y = o.y + (o.h - newH);
          h = newH;
        }

        // aspect enforcement
        if (aspect) {
          // adjust based on which axis moved most
          const drivenByX = /[ew]/.test(h_);
          if (drivenByX) {
            const newH = w / aspect;
            if (h_.includes("n")) y = o.y + (o.h - newH);
            h = newH;
          } else {
            const newW = h * aspect;
            if (h_.includes("w")) x = o.x + (o.w - newW);
            w = newW;
          }
        }

        // clamp to container bounds
        if (x < 0) {
          w += x;
          x = 0;
        }
        if (y < 0) {
          h += y;
          y = 0;
        }
        if (x + w > containerSize.w) w = containerSize.w - x;
        if (y + h > containerSize.h) h = containerSize.h - y;
        if (w < MIN_SIZE || h < MIN_SIZE) return;

        onCropChange({ x, y, w, h });
      }
    },
    [drag, crop, containerSize, aspect, onCropChange],
  );

  const handlePointerUp = useCallback(() => {
    setDrag(null);
  }, []);

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full checker overflow-hidden select-none"
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      {/* Image layer */}
      {imgNat && containerSize.w > 0 && (
        <div
          className="absolute pointer-events-none"
          style={{
            left: imgLeft,
            top: imgTop,
            width: displayW,
            height: displayH,
            transform: `rotate(${rotation}deg) scale(${scale})`,
            transformOrigin: "center center",
            transition: drag ? "none" : "transform 120ms ease-out",
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt="编辑中"
            className="w-full h-full block"
            draggable={false}
            style={{
              imageRendering: "auto",
              boxShadow: "0 20px 60px -20px rgba(0,0,0,0.5)",
            }}
          />
        </div>
      )}

      {/* Hidden loader for natural size */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt=""
        className="hidden"
        onLoad={(e) => {
          const img = e.currentTarget;
          const dims = { w: img.naturalWidth, h: img.naturalHeight };
          setImgNat(dims);
          onImageReady({ width: dims.w, height: dims.h });
        }}
      />

      {/* Crop overlay */}
      {crop && imgNat && (
        <>
          {/* Dark mask using SVG */}
          <svg
            className="absolute inset-0 pointer-events-none"
            width="100%"
            height="100%"
          >
            <defs>
              <mask id="crop-mask">
                <rect width="100%" height="100%" fill="white" />
                <rect
                  x={crop.x}
                  y={crop.y}
                  width={crop.w}
                  height={crop.h}
                  fill="black"
                />
              </mask>
            </defs>
            <rect
              width="100%"
              height="100%"
              fill="rgba(0,0,0,0.55)"
              mask="url(#crop-mask)"
            />
          </svg>

          {/* Crop frame + handles */}
          <div
            className="absolute"
            style={{
              left: crop.x,
              top: crop.y,
              width: crop.w,
              height: crop.h,
            }}
          >
            {/* Draggable interior */}
            <div
              onPointerDown={(e) =>
                handlePointerDown(e, {
                  kind: "move",
                  startX: e.clientX,
                  startY: e.clientY,
                  orig: crop,
                })
              }
              className="absolute inset-0 cursor-move"
            />

            {/* Border */}
            <div className="absolute inset-0 ring-1 ring-white/95 pointer-events-none" />

            {/* Grid lines (rule of thirds) */}
            <div className="absolute inset-0 pointer-events-none">
              <div className="absolute left-1/3 top-0 bottom-0 border-l border-white/30" />
              <div className="absolute left-2/3 top-0 bottom-0 border-l border-white/30" />
              <div className="absolute top-1/3 left-0 right-0 border-t border-white/30" />
              <div className="absolute top-2/3 left-0 right-0 border-t border-white/30" />
            </div>

            {/* Corner handles */}
            {(["nw", "ne", "sw", "se"] as Handle[]).map((h) => (
              <div
                key={h}
                onPointerDown={(e) =>
                  handlePointerDown(e, {
                    kind: "resize",
                    handle: h,
                    startX: e.clientX,
                    startY: e.clientY,
                    orig: crop,
                  })
                }
                className={cn(
                  "absolute w-3 h-3 bg-white rounded-[2px] shadow",
                  "border border-black/20",
                  handleCursor(h),
                )}
                style={handlePos(h)}
              />
            ))}

            {/* Edge handles */}
            {(["n", "s", "e", "w"] as Handle[]).map((h) => (
              <div
                key={h}
                onPointerDown={(e) =>
                  handlePointerDown(e, {
                    kind: "resize",
                    handle: h,
                    startX: e.clientX,
                    startY: e.clientY,
                    orig: crop,
                  })
                }
                className={cn(
                  "absolute bg-white/0",
                  handleCursor(h),
                  h === "n" || h === "s"
                    ? "left-1/2 -translate-x-1/2 w-6 h-2"
                    : "top-1/2 -translate-y-1/2 h-6 w-2",
                )}
                style={edgePos(h)}
              />
            ))}

            {/* Size label */}
            <div
              className={cn(
                "absolute -top-7 left-1/2 -translate-x-1/2",
                "px-2 py-0.5 rounded-md bg-foreground text-background",
                "text-[10px] font-mono whitespace-nowrap shadow",
                "pointer-events-none",
              )}
            >
              {Math.round(crop.w)} × {Math.round(crop.h)}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function handlePos(h: Handle): React.CSSProperties {
  const size = 12;
  const half = size / 2;
  const map: Record<string, React.CSSProperties> = {
    nw: { left: -half, top: -half },
    ne: { right: -half, top: -half },
    sw: { left: -half, bottom: -half },
    se: { right: -half, bottom: -half },
  };
  return map[h] ?? {};
}

function edgePos(h: Handle): React.CSSProperties {
  const map: Record<string, React.CSSProperties> = {
    n: { top: -4 },
    s: { bottom: -4 },
    e: { right: -4 },
    w: { left: -4 },
  };
  return map[h] ?? {};
}

function handleCursor(h: Handle) {
  return {
    n: "cursor-ns-resize",
    s: "cursor-ns-resize",
    e: "cursor-ew-resize",
    w: "cursor-ew-resize",
    ne: "cursor-nesw-resize",
    sw: "cursor-nesw-resize",
    nw: "cursor-nwse-resize",
    se: "cursor-nwse-resize",
  }[h];
}
