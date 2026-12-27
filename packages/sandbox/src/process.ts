/** One workerd process serving the sandbox host: starting it, killing it, and how it died. */
import type { ChildProcess } from "node:child_process";
import { on, once } from "node:events";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import { z } from "zod";

import { abortOf } from "./socket.ts";

/** What workerd reports on its control descriptor once its socket listens. */
const listenEvent = z.object({
  event: z.literal("listen"),
  socket: z.literal("http"),
});

/** Whether workerd reports its socket listening on `control` before `signal`. */
export const listens = async (
  control: Readable,
  signal: AbortSignal
): Promise<boolean> => {
  const lines = createInterface({ input: control });
  try {
    for await (const [line] of on(lines, "line", {
      signal,
      close: ["close"],
    })) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(line));
      } catch {
        continue;
      }
      if (listenEvent.safeParse(parsed).success) {
        return true;
      }
    }
  } catch {
    // Aborted: it took too long.
  } finally {
    lines.close();
  }
  return false;
};

/** What a workerd process wrote to its error output, as far as it was read. */
interface ProcessOutput {
  /** Whether V8 said the process's heap reached its limit. */
  heapLimit: boolean;
  /** Settles once all of it was read: the process closed it. */
  read: Promise<void>;
}

/** One workerd process serving the sandbox host. */
export interface HostProcess {
  child: ChildProcess;
  pid: number;
  socket: string;
  /** Settles once it's gone, however it went. */
  exited: Promise<void>;
  gone: boolean;
  output: ProcessOutput;
  /**
   * The platform program it holds loaded, once a call of one ended well on
   * it (`sandboxProgramHeader`): from then on it serves that program's calls
   * alone, never another program's or untrusted code.
   */
  program?: string;
  /** How many calls it served. */
  calls: number;
  /** Its own folder, all of the disk its sandbox host reads: its call's package files. */
  folder: string;
  /** The package files linked into its folder, by SHA-256. */
  files: Set<string>;
  /** Lets it go once idle too long, while it waits for its program's next call. */
  idleTimer?: NodeJS.Timeout;
  /** Watches what an App release's kept process uses while idle, until taken or gone. */
  idleWatch?: AbortController;
}

/** Kills `pid`'s whole process group at once; never without a positive ID. */
export const killGroup = (pid: number): void => {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Gone already.
  }
};

/** Settles once `child` is gone, whether it exited or never started. */
export const exitOf = async (child: ChildProcess): Promise<void> => {
  try {
    await once(child, "exit");
  } catch {
    // It never started: `error` instead of `exit`.
  }
};

/**
 * The signals a process ends itself with: V8's abort (SIGABRT), or its
 * fatal error as a trap instruction (SIGTRAP, SIGILL).
 */
const ownSignals = new Set(["SIGABRT", "SIGTRAP", "SIGILL"]);

/** A shell's exit status for a child a signal ended: 128 + its number. */
const signalStatus = 128;

const ownSignalStatuses = new Set([
  signalStatus + 6,
  signalStatus + 5,
  signalStatus + 4,
]);

/**
 * The line workerd writes as V8 ends it at its heap limit, as
 * `workerd/jsg/setup.c++:38: fatal: V8 fatal error; location = Reached
 * heap limit; message = : allocation failed: JavaScript heap out of
 * memory`. V8 failing to get memory from the system says "process out of
 * memory" instead: the host's doing, not the heap's.
 */
const heapLimitLine =
  /fatal: V8 fatal error;.*(?:JavaScript heap out of memory|heap limit)/u;

/**
 * Reads what workerd writes to its error output, line by line, passing
 * each on to the supervisor's own (where it went before it was read
 * here), and notes V8's heap limit line among them.
 */
export const watchOutput = (stream: Readable | null): ProcessOutput => {
  const output: ProcessOutput = { heapLimit: false, read: Promise.resolve() };
  if (stream === null) {
    return output;
  }
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  lines.on("line", (line) => {
    process.stderr.write(`${line}\n`);
    if (heapLimitLine.test(line)) {
      output.heapLimit = true;
    }
  });
  output.read = (async () => {
    try {
      await once(lines, "close");
    } catch {
      // Closed by an error: read as far as it went.
    }
  })();
  return output;
};

/**
 * The longest to wait, once a process is gone, for the rest of what it
 * wrote: its pipe closes as it exits, so this is only a backstop.
 */
const outputReadMs = 1000;

/**
 * What a process that died during its one call says of it. `exited` when
 * it ended itself and V8 said its heap reached its limit: workerd exits
 * with a status of its own then (status 1 on the workerd built here), or
 * V8 aborts it, either way through nothing but the call it ran, so the
 * input's doing whatever the load. `crashed` otherwise: a signal from
 * outside killed it, above all SIGKILL from the kernel's OOM killer,
 * which a full cgroup sends to whichever process it picks; or it aborted
 * for a reason of the host's, V8 refused memory under strict overcommit
 * or workerd out of file descriptors. Either is the load's doing.
 */
const deathOf = (
  child: ChildProcess,
  output: Pick<ProcessOutput, "heapLimit">
): "exited" | "crashed" => {
  const { signalCode, exitCode } = child;
  const ownEnd =
    signalCode === null
      ? exitCode !== null &&
        exitCode !== 0 &&
        (exitCode < signalStatus || ownSignalStatuses.has(exitCode))
      : ownSignals.has(signalCode);
  return ownEnd && output.heapLimit ? "exited" : "crashed";
};

/** How `host` died during its call, once what it wrote has been read. */
export const hostDeathOf = async (
  host: HostProcess
): Promise<"exited" | "crashed"> => {
  await Promise.race([host.output.read, sleep(outputReadMs)]);
  return deathOf(host.child, host.output);
};

/** The least, and the most, a process whose call broke off gets to go. */
export const minExitWaitMs = 1000;

const maxExitWaitMs = 10_000;

/**
 * How long a process whose call broke off, or whose session its host
 * closed, gets to exit before it's taken as still running: what's left of
 * the call's deadline, which its caller waits for anyway, within
 * `minExitWaitMs` and `maxExitWaitMs`. A process V8 aborted at its heap
 * limit can take seconds to go (writing a core of gigabytes, on a loaded
 * machine): it's the App's crash all the same, never the sandbox failing.
 * Only a process still running past that, its connection broken, is.
 */
export const exitWaitMs = (endsAt: number): number =>
  Math.min(Math.max(endsAt - Date.now(), minExitWaitMs), maxExitWaitMs);

/**
 * Waits for `host` to exit, `ms` at most, or until `until` aborts (a bound
 * of its call that ends it first). Its timer never keeps the supervisor's
 * own process running once it's stopped.
 */
export const waitForExit = async (
  host: HostProcess,
  ms: number,
  until?: AbortSignal
): Promise<void> => {
  await Promise.race([
    host.exited,
    sleep(ms, undefined, { ref: false }),
    ...(until === undefined ? [] : [abortOf(until)]),
  ]);
};
