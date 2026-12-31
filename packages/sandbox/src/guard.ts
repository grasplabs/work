/** The bounds a call is held to while it runs: its time, its memory, its CPU time, and its caller. */
import type { HostProcess } from "./process.ts";
import type { Settings } from "./settings.ts";
import { watchUsage } from "./usage.ts";

/** Why a call's run was aborted, set before it is. */
type AbortReason = "deadline" | "memory" | "cpu" | "abandoned" | "unreadable";

/** A call's watch: aborted once a bound is passed or its caller left. */
export interface Guard {
  signal: AbortSignal;
  /** Why it was aborted, if it was. */
  reason: () => AbortReason | undefined;
  /** What couldn't be read, when the reason is `unreadable`. */
  unreadable: () => string;
  stop: () => void;
}

/**
 * Calls `over` once `host` passes its memory limit or CPU-time budget, or
 * its usage can't be read: never left unbounded.
 */
export const watchHost = async (
  { usageProbe, memoryPollMs }: Settings,
  host: HostProcess,
  signal: AbortSignal,
  {
    cpuLimitMs,
    memoryLimitBytes,
    pollMs = memoryPollMs,
  }: {
    cpuLimitMs: number | undefined;
    memoryLimitBytes: number;
    pollMs?: number;
  },
  over: (why: "memory" | "cpu" | "unreadable", detail: string) => void
): Promise<void> => {
  const watched = await watchUsage(
    usageProbe,
    host.pid,
    () => host.gone,
    {
      memoryLimitBytes,
      ...(cpuLimitMs === undefined ? {} : { cpuLimitMs }),
      pollMs,
    },
    signal
  );
  if (watched.kind === "unreadable") {
    over("unreadable", watched.why);
  } else if (watched.kind !== "ended") {
    over(watched.kind, "");
  }
};

/**
 * Watches a call on `host`: its wall-clock deadline, its memory and,
 * when given, its CPU time, and its caller. The returned signal aborts
 * at the first of them, with the reason kept.
 */
export const guardCall = (
  settings: Settings,
  host: HostProcess,
  {
    deadlineMs,
    cpuLimitMs,
    memoryLimitBytes = settings.memoryLimitBytes,
  }: { deadlineMs: number; cpuLimitMs?: number; memoryLimitBytes?: number },
  caller: AbortSignal
): Guard => {
  const run = new AbortController();
  let reason: AbortReason | undefined;
  let unreadable = "";
  const end = (why: AbortReason): void => {
    reason ??= why;
    run.abort();
  };
  const timer = setTimeout(() => {
    end("deadline");
  }, deadlineMs);
  const onCaller = (): void => {
    end("abandoned");
  };
  if (caller.aborted) {
    onCaller();
  }
  caller.addEventListener("abort", onCaller);
  void watchHost(
    settings,
    host,
    run.signal,
    { cpuLimitMs, memoryLimitBytes },
    (why, detail) => {
      unreadable = detail;
      end(why);
    }
  );
  return {
    signal: run.signal,
    reason: () => reason,
    unreadable: () => unreadable,
    stop: () => {
      clearTimeout(timer);
      caller.removeEventListener("abort", onCaller);
      run.abort();
    },
  };
};
