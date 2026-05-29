"use client";

// DOM-by-id demo — shows that wasm can reach into the document directly.
//
// Each button calls a Rust function that does
// `document.getElementById(TARGET_ID)` from inside wasm via `web-sys`.
// JS only passes the id string. The DOM mutation itself happens in Rust.
//
// Used in the live-coding section of the talk. See
// `docs/演讲demo-wasm操作dom.md` for the script.

import { useState } from "react";
import { RiCodeSSlashLine, RiCloseCircleLine } from "@remixicon/react";
import { cn } from "@/lib/utils";
import { getImageCore } from "@/lib/wasm-loader";

// The id is shared between the JSX below and every wasm call. Hardcoding it
// here keeps the demo readable; in real code you'd pass a ref.id around.
const TARGET_ID = "wasm-dom-target";

type ImageCore = Awaited<ReturnType<typeof getImageCore>>;

export function DomDemo() {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const call = async (fn: (core: ImageCore) => void) => {
    setErr(null);
    setBusy(true);
    try {
      const core = await getImageCore();
      fn(core);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col items-center gap-3 mt-2">
      {/* Header */}
      <div className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <RiCodeSSlashLine className="w-3 h-3" />
        WASM 直接操作 <code className="font-mono">#{TARGET_ID}</code>
      </div>

      {/* The target — Rust will mutate this element by id. */}
      <div
        id={TARGET_ID}
        className="px-4 py-2 rounded-md border bg-card/40 backdrop-blur text-sm font-mono transition-all"
      >
        等待 Rust 来改我…
      </div>

      {/* Triggers */}
      <div className="flex gap-2 flex-wrap justify-center">
        <DemoButton
          disabled={busy}
          onClick={() =>
            call((c) => c.setTextById(TARGET_ID, "Rust 改了文本 ✨"))
          }
        >
          setText
        </DemoButton>
        <DemoButton
          disabled={busy}
          onClick={() => call((c) => c.paintById(TARGET_ID, "#fde68a"))}
        >
          paint 黄色
        </DemoButton>
        <DemoButton
          disabled={busy}
          onClick={() => call((c) => c.paintById(TARGET_ID, "transparent"))}
        >
          清色
        </DemoButton>
        <DemoButton
          disabled={busy}
          onClick={() =>
            call((c) => c.addClassById(TARGET_ID, "ring-2 ring-emerald-500"))
          }
        >
          addClass
        </DemoButton>
      </div>

      {err && (
        <div className="flex items-center gap-1.5 text-[11px] font-mono text-red-500">
          <RiCloseCircleLine className="w-3.5 h-3.5" />
          {err}
        </div>
      )}
    </div>
  );
}

function DemoButton({
  children,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "h-7 px-3 rounded-full border bg-card/40 backdrop-blur",
        "text-[11px] font-medium text-muted-foreground hover:text-foreground",
        "hover:bg-muted transition-colors",
        "disabled:opacity-60 disabled:cursor-wait",
      )}
    >
      {children}
    </button>
  );
}
