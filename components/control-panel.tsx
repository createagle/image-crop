"use client";

import {
  RiAspectRatioLine,
  RiCropLine,
  RiRefreshLine,
  RiAnticlockwiseLine,
  RiClockwiseLine,
  RiArrowLeftRightLine,
  RiZoomInLine,
} from "@remixicon/react";
import { cn } from "@/lib/utils";

interface ControlPanelProps {
  aspect: number | null;
  rotation: number;
  scale: number;
  outputDims: { w: number; h: number } | null;
  onAspectChange: (a: number | null) => void;
  onRotationChange: (r: number) => void;
  onScaleChange: (s: number) => void;
  onReset: () => void;
}

const ASPECTS: { label: string; value: number | null }[] = [
  { label: "自由", value: null },
  { label: "1:1", value: 1 },
  { label: "4:3", value: 4 / 3 },
  { label: "3:4", value: 3 / 4 },
  { label: "16:9", value: 16 / 9 },
  { label: "9:16", value: 9 / 16 },
];

export function ControlPanel({
  aspect,
  rotation,
  scale,
  outputDims,
  onAspectChange,
  onRotationChange,
  onScaleChange,
  onReset,
}: ControlPanelProps) {
  return (
    <aside className="w-[320px] shrink-0 border-l bg-card/40 flex flex-col scrollbar-thin overflow-y-auto">
      <Section
        title="裁剪比例"
        icon={<RiAspectRatioLine className="w-3.5 h-3.5" />}
      >
        <div className="grid grid-cols-3 gap-1.5">
          {ASPECTS.map((a) => {
            const active = aspect === a.value;
            return (
              <button
                key={a.label}
                onClick={() => onAspectChange(a.value)}
                className={cn(
                  "h-9 rounded-md text-xs font-medium border transition-colors",
                  active
                    ? "bg-foreground text-background border-foreground"
                    : "bg-background/40 hover:bg-muted border-border text-foreground/80",
                )}
              >
                {a.label}
              </button>
            );
          })}
        </div>
      </Section>

      <Section
        title="旋转"
        icon={<RiArrowLeftRightLine className="w-3.5 h-3.5" />}
        rightSlot={
          <span className="text-xs text-muted-foreground font-mono">
            {rotation > 0 ? `+${rotation}` : rotation}°
          </span>
        }
      >
        <div className="flex items-center gap-1.5 mb-3">
          <IconBtn
            onClick={() => onRotationChange(rotation - 90)}
            label="逆时针 90°"
          >
            <RiAnticlockwiseLine className="w-4 h-4" />
          </IconBtn>
          <IconBtn
            onClick={() => onRotationChange(rotation + 90)}
            label="顺时针 90°"
          >
            <RiClockwiseLine className="w-4 h-4" />
          </IconBtn>
          <IconBtn
            onClick={() => onRotationChange(0)}
            label="重置旋转"
            className="ml-auto"
          >
            <RiRefreshLine className="w-4 h-4" />
          </IconBtn>
        </div>
        <Slider
          value={rotation}
          min={-180}
          max={180}
          step={1}
          onChange={onRotationChange}
        />
        <div className="flex justify-between text-[10px] text-muted-foreground mt-1 font-mono">
          <span>-180°</span>
          <span>0°</span>
          <span>+180°</span>
        </div>
      </Section>

      <Section
        title="缩放"
        icon={<RiZoomInLine className="w-3.5 h-3.5" />}
        rightSlot={
          <span className="text-xs text-muted-foreground font-mono">
            {scale.toFixed(2)}×
          </span>
        }
      >
        <Slider
          value={scale}
          min={0.25}
          max={3}
          step={0.01}
          onChange={onScaleChange}
        />
        <div className="flex justify-between text-[10px] text-muted-foreground mt-1 font-mono">
          <span>0.25×</span>
          <span>1×</span>
          <span>3×</span>
        </div>
      </Section>

      <Section
        title="输出"
        icon={<RiCropLine className="w-3.5 h-3.5" />}
      >
        <div className="flex items-center justify-between rounded-md border bg-background/40 px-3 py-2.5">
          <span className="text-xs text-muted-foreground">尺寸</span>
          <span className="text-sm font-mono">
            {outputDims
              ? `${outputDims.w} × ${outputDims.h}`
              : "—"}
          </span>
        </div>
      </Section>

      <div className="mt-auto p-4 border-t">
        <button
          onClick={onReset}
          className="w-full h-9 rounded-md border bg-background/40 hover:bg-muted text-xs font-medium text-foreground/80 transition-colors"
        >
          重置所有调整
        </button>
      </div>
    </aside>
  );
}

function Section({
  title,
  icon,
  children,
  rightSlot,
}: {
  title: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  rightSlot?: React.ReactNode;
}) {
  return (
    <div className="px-5 py-5 border-b">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-muted-foreground font-medium">
          {icon}
          {title}
        </div>
        {rightSlot}
      </div>
      {children}
    </div>
  );
}

function IconBtn({
  children,
  onClick,
  label,
  className,
}: {
  children: React.ReactNode;
  onClick: () => void;
  label: string;
  className?: string;
}) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      className={cn(
        "w-8 h-8 rounded-md border bg-background/40 hover:bg-muted flex items-center justify-center text-foreground/80 transition-colors",
        className,
      )}
    >
      {children}
    </button>
  );
}

function Slider({
  value,
  min,
  max,
  step,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className="relative h-5 flex items-center">
      <div className="absolute inset-x-0 h-1 rounded-full bg-muted" />
      <div
        className="absolute h-1 rounded-full bg-foreground"
        style={{
          left: `${Math.min(50, pct)}%`,
          right: `${100 - Math.max(50, pct)}%`,
        }}
      />
      <input
        type="range"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="absolute inset-0 w-full opacity-0 cursor-pointer"
      />
      <div
        className="absolute w-3.5 h-3.5 rounded-full bg-foreground border-2 border-background shadow pointer-events-none"
        style={{ left: `calc(${pct}% - 7px)` }}
      />
    </div>
  );
}
