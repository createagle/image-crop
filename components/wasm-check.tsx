"use client";

import { useState } from "react";
import { RiCpuLine, RiCheckLine, RiCloseCircleLine } from "@remixicon/react";
import { cn } from "@/lib/utils";
import { getImageCore } from "@/lib/wasm-loader";

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ok"; greeting: string; version: string; sum: number }
  | { kind: "err"; message: string };

export function WasmCheck() {
  const [state, setState] = useState<State>({ kind: "idle" });

  const run = async () => {
    setState({ kind: "loading" });
    try {
      const core = await getImageCore();
      const greeting = core.hello("Next.js");
      const version = core.version();
      const sum = core.add(2, 40);
      setState({ kind: "ok", greeting, version, sum });
    } catch (e) {
      setState({
        kind: "err",
        message: e instanceof Error ? e.message : String(e),
      });
    }
  };

  return (
    <div className="flex flex-col items-center gap-2 mt-2">
      <button
        onClick={run}
        disabled={state.kind === "loading"}
        className={cn(
          "inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-[11px] font-medium",
          "border bg-card/40 backdrop-blur hover:bg-muted transition-colors",
          "text-muted-foreground hover:text-foreground",
          "disabled:opacity-60 disabled:cursor-wait",
        )}
      >
        <RiCpuLine className="w-3 h-3" />
        {state.kind === "loading" ? "加载中…" : "WASM 自检"}
      </button>

      {state.kind === "ok" && (
        <div className="flex items-center gap-2 text-[11px] font-mono">
          <RiCheckLine className="w-3.5 h-3.5 text-emerald-500" />
          <span className="text-muted-foreground">
            {state.greeting} · v{state.version} · add(2,40)={state.sum}
          </span>
        </div>
      )}
      {state.kind === "err" && (
        <div className="flex items-center gap-2 text-[11px] font-mono text-red-500">
          <RiCloseCircleLine className="w-3.5 h-3.5" />
          {state.message}
        </div>
      )}
    </div>
  );
}
