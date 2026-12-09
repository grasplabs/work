/**
 * The builder's one way in, as a fetch handler: the same in its container
 * on Cloudflare (main.ts, one container per build behind the gateway's
 * `Builder` entrypoint) and as a process on-prem.
 *
 * - `POST /build` `{ contract, lock, target, imports }`: the entries
 *   `imports` takes of the lock, built.
 * - `POST /types` `{ contract, lock, types }`: the lock's types for the
 *   App's type check.
 * - `GET /health`: 200 once it serves.
 *
 * A 200's body is the answer file its build's process wrote (build.ts
 * `answerFile`, which says its format), streamed as it is.
 *
 * Refusals and unavailable are small JSON bodies.
 *
 * Every request names the contract it speaks (`packageBuilderContract`):
 * one naming another is refused, as a request that can't be read is.
 *
 * Each request is built by a process of its own (process.ts) in a folder
 * of its own, deleted once its answer has been read to its end, or its
 * reader went, one at a time (`turnOf`), at most
 * `waitingBuilds` waiting: like a build on a person's own computer, it
 * has the machine, its heap and Rolldown's threads pinned. What is past
 * the builder's own limits is refused as too large (`tooLargeToBuild`),
 * for good; what the machine stopped (its kernel killed the process, its
 * disk filled) as too large for now, and what runs past `buildMs` as too
 * long (`tookTooLong`), never for good: all 422.
 *
 * A request that can't be read is 400; anything else, 404. 503
 * (`unavailable`) answers only what may pass (the registry failed or
 * stalled, the waiting room full, a process stopped by the host), asked
 * again later. A build whose asker went (`request.signal`) is stopped, or
 * leaves the line at once, as is every build once the builder stops
 * (`stop`).
 *
 * Each answer carries its log record in `logHeader`, which the gateway
 * logs as its own (a container's own output doesn't reach Workers Logs);
 * the same line goes to the builder's output, its log on-prem.
 */
import { spawn } from "node:child_process";
import type { ChildProcess, ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:fs";
import type { ReadStream } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { Writable } from "node:stream";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import {
  answerFile,
  buildAnswerSchema,
  buildRequestSchema,
  typesRequestSchema,
} from "./build.ts";
import type { BuildAnswer, BuildTask } from "./build.ts";
import { tookTooLong, tooLargeToBuild } from "./settings.ts";
import type { BuilderLimits } from "./settings.ts";

/** Where a builder runs its builds and fetches their packages from. */
export interface BuilderPlace {
  /** Where each build's own folder is made, and deleted after its answer. */
  workDir: string;
  packagesUrl: string;
  limits: BuilderLimits;
}

/**
 * The header a request's answer carries its log record in, as JSON: the
 * gateway logs it as its own (apps/gateway/src/builder-instance.ts) and
 * takes it off the answer.
 */
export const logHeader = "x-builder-log";

/** A build's process: process.ts beside this module, or process.js in the image's bundle. */
const processFile = fileURLToPath(
  new URL(
    import.meta.url.endsWith(".ts") ? "./process.ts" : "./process.js",
    import.meta.url
  )
);

/** A build's log record: its level, its event and its fields, nothing of whose request it was. */
type LogRecord = Record<string, string | number> & {
  level: "info" | "warn" | "error";
  event: string;
};

/** `record` in the builder's own output (its log on-prem), one JSON line, and as the header an answer carries it in. */
const logged = (record: LogRecord): [string, string] => {
  const { level, ...line } = record;
  console[level](JSON.stringify(line));
  return [logHeader, JSON.stringify(record)];
};

/** How the answer file is opened: to read, never through a link, never waiting on a pipe. */
const answerFlags =
  // oxlint-disable-next-line no-bitwise -- open(2)'s flags, together
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/**
 * The answer file in build folder `dir` (build.ts `answerFile`), as a
 * stream read only as its reader takes it, failed once `stopping`
 * aborts: none where it isn't a regular file of the folder, never a
 * link out of it nor a pipe that would hold the line.
 */
const answerStream = async (
  dir: string,
  stopping: AbortSignal
): Promise<ReadStream | undefined> => {
  let file: FileHandle;
  try {
    file = await open(answerFile(dir), answerFlags);
  } catch {
    return undefined;
  }
  try {
    const stat = await file.stat();
    if (stat.isFile()) {
      return file.createReadStream({ signal: stopping });
    }
  } catch {
    // Not one to read: none.
  }
  await file.close();
  return undefined;
};

const json = (status: number, body: unknown, record: LogRecord): Response =>
  Response.json(body, { status, headers: [logged(record)] });

/** Why a build's process has no answer. */
type NoAnswer = "time" | "memory" | "killed" | "stopped";

/** What a build's process came to: its answer, or why it has none. */
interface Ran {
  answer?: BuildAnswer;
  why?: NoAnswer;
  stderrBytes: number;
}

/** A build's process, started within `limits` on this Node.js. */
const spawned = (limits: BuilderLimits) =>
  spawn(
    process.execPath,
    [
      // Its heap pinned, as V8 otherwise sizes it by the machine's memory.
      `--max-old-space-size=${limits.buildHeapMb}`,
      "--max-semi-space-size=8",
      processFile,
    ],
    {
      stdio: ["pipe", "pipe", "pipe"],
      // Nothing of the server's environment reaches the process that reads
      // the packages; Rolldown's threads (its parallel work's and its
      // runtime's) held to `buildThreads`, as its memory grows with them.
      env: {
        PATH: process.env.PATH ?? "",
        RAYON_NUM_THREADS: String(limits.buildThreads),
        ROLLDOWN_WORKER_THREADS: String(limits.buildThreads),
        TOKIO_WORKER_THREADS: String(limits.buildThreads),
      },
    }
  );

/** What `child`, handed `task`, came to (`run`). */
const ran = async (
  child: ChildProcessByStdio<Writable, Readable, Readable>,
  task: BuildTask,
  limits: BuilderLimits,
  signal: AbortSignal
): Promise<Ran> => {
  let out = "";
  let stderrBytes = 0;
  let heapFull = false;
  /** Killed here, for a reason of the server's own: never the machine's. */
  let stopped = false;
  const stop = (): void => {
    stopped = true;
    child.kill("SIGKILL");
  };
  signal.addEventListener("abort", stop, { once: true });
  child.stdout.setEncoding("utf-8");
  child.stdout.on("data", (text: string) => {
    out += text;
    // Its answer is one short line; a 200's body is on disk. More is not
    // an answer, never held.
    if (out.length > 64 * 1024) {
      out = "";
      stop();
    }
  });
  // Its own words stay out of the answer and the log (they may name
  // packages): only how much it said.
  child.stderr.setEncoding("utf-8");
  child.stderr.on("data", (text: string) => {
    stderrBytes += text.length;
    heapFull ||= /heap out of memory|Allocation failed/u.test(text);
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, limits.buildMs);
  // A process that dies before it reads its task: answered below.
  child.stdin.on("error", () => {
    // Its exit says what came of it.
  });
  let closed: unknown[];
  try {
    child.stdin.end(JSON.stringify(task));
    closed = await once(child, "close");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
  const [code, endedBy] = closed;
  if (timedOut) {
    return { why: "time", stderrBytes };
  }
  if (stopped) {
    return { why: "stopped", stderrBytes };
  }
  // Its heap full, and it ended without an answer for it: the builder's
  // own limit, the memory the build needs. What it printed of its heap
  // and then answered whole is no verdict.
  if (heapFull && code !== 0) {
    return { why: "memory", stderrBytes };
  }
  // Killed by something else (the kernel, as the machine ran out of
  // memory): no verdict on the packages.
  if (endedBy === "SIGKILL") {
    return { why: "killed", stderrBytes };
  }
  let printed: unknown = null;
  try {
    printed = code === 0 ? JSON.parse(out) : null;
  } catch {
    // Not an answer: stopped, below.
  }
  const answer = buildAnswerSchema.safeParse(printed);
  return answer.success
    ? { answer: answer.data, stderrBytes }
    : { why: "stopped", stderrBytes };
};

/**
 * `task` built by a process of its own, within `limits`, killed once
 * `signal` aborts; `started` is told the process, so it can be killed
 * with the server's own (`killOnExit`). A process that can't be started
 * is `stopped`: may pass.
 */
const run = async (
  task: BuildTask,
  limits: BuilderLimits,
  signal: AbortSignal,
  started: (child?: ChildProcess) => void
): Promise<Ran> => {
  // Stopped before it started (as its folder was made): no process.
  if (signal.aborted) {
    return { why: "stopped", stderrBytes: 0 };
  }
  let child: ReturnType<typeof spawned>;
  try {
    child = spawned(limits);
  } catch {
    return { why: "stopped", stderrBytes: 0 };
  }
  started(child);
  try {
    return await ran(child, task, limits, signal);
  } catch {
    // It couldn't be started after all (its `error`), or its pipes failed.
    child.kill("SIGKILL");
    return { why: "stopped", stderrBytes: 0 };
  } finally {
    started();
  }
};

/** What a build without an answer is answered: its status, body and outcome. */
const noAnswer: Record<
  NoAnswer,
  [number, Record<string, string | boolean>, string]
> = {
  // A busier moment may have caused it: never the packages' answer for good.
  time: [422, { refusal: tookTooLong, final: false }, "too long"],
  memory: [422, { refusal: tooLargeToBuild, final: true }, "too large"],
  killed: [422, { refusal: tooLargeToBuild, final: false }, "too large"],
  stopped: [503, { unavailable: true }, "unavailable"],
};

/**
 * The handler of the builder that runs its builds at `place`, one at a
 * time: on-prem, where it runs for good, no build's disk or memory is
 * another's, so a build too large for the machine is too large alone
 * (`WORK_DIR` on a volume of its own). Each build's folder is deleted
 * once its answer has been read, or its reader went, before the next
 * build starts.
 */
export const builderServer = (place: BuilderPlace) => {
  /** Whether a build runs now; the turns of those waiting behind it, first first. */
  let running = false;
  const waiting = new Set<() => void>();
  /** Told once no build runs any more, should the builder be stopping (`stop`). */
  let idle: PromiseWithResolvers<null> | undefined;
  /** The process of the build running now, if any (`kill`). */
  let child: ChildProcess | undefined;
  /** Aborted once the builder stops (`stop`). */
  const stopping = new AbortController();
  /**
   * The turn of a build whose asker may go (`gone`): at once, with none
   * running; else once the builds before it ended (true), or never, as
   * its asker went first (false), which leaves the line at once.
   */
  const turnOf = async (gone: AbortSignal): Promise<boolean> => {
    if (!running) {
      running = true;
      return true;
    }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const taken = new AbortController();
    const go = (): void => {
      taken.abort();
      resolve(true);
    };
    const leave = (): void => {
      waiting.delete(go);
      resolve(false);
    };
    waiting.add(go);
    gone.addEventListener("abort", leave, {
      once: true,
      signal: taken.signal,
    });
    return await promise;
  };
  /** The next build's turn, once one ended: the first waiting, else none runs. */
  const nextTurn = (): void => {
    const [go] = waiting;
    if (go === undefined) {
      running = false;
      idle?.resolve(null);
      idle = undefined;
    } else {
      waiting.delete(go);
      go();
    }
  };

  /** `request` built in a folder of its own, in its turn, unless `asker` went first. */
  const answered = async (
    request: BuildTask["request"],
    asker: AbortSignal
  ): Promise<Response> => {
    const log: LogRecord = {
      level: "info",
      event: "builder.built",
      kind: request.kind,
      versions: Object.keys(request.lock.packages).length,
      ms: 0,
    };
    const unavailable = (why: string, level: LogRecord["level"] = "warn") =>
      json(
        503,
        { unavailable: true },
        {
          ...log,
          level,
          outcome: "unavailable",
          why,
        }
      );
    const gone = AbortSignal.any([asker, stopping.signal]);
    if (
      gone.aborted ||
      (running && waiting.size >= place.limits.waitingBuilds)
    ) {
      return unavailable("full");
    }
    if (!(await turnOf(gone))) {
      return unavailable("gone");
    }
    const started = Date.now();
    let dir: string | undefined;
    /** The build's folder deleted, then the next build's turn. */
    const release = async (): Promise<void> => {
      try {
        if (dir !== undefined) {
          await rm(dir, { recursive: true, force: true });
        }
      } catch {
        // Left for the next start (work-dir.ts).
      }
      nextTurn();
    };
    /** The answer's stream, which releases the build as it closes once it streams. */
    let answerBody: ReadStream | undefined;
    let streaming = false;
    try {
      if (gone.aborted) {
        return unavailable("gone");
      }
      try {
        dir = await mkdtemp(path.join(place.workDir, "build-"));
      } catch {
        // A disk it can't write now: may pass.
      }
      if (dir === undefined) {
        return unavailable("no folder", "error");
      }
      const { answer, why, stderrBytes } = await run(
        { dir, packagesUrl: place.packagesUrl, limits: place.limits, request },
        place.limits,
        gone,
        (now) => {
          child = now;
        }
      );
      log.ms = Date.now() - started;
      log.stderrBytes = stderrBytes;
      if (answer === undefined) {
        const reason = why ?? "stopped";
        const [status, body, outcome] = noAnswer[reason];
        return json(status, body, {
          ...log,
          level: status === 503 ? "error" : "warn",
          outcome,
          why: reason,
        });
      }
      const { refetched, wrongLength } = answer.downloads;
      const record: LogRecord = {
        ...log,
        outcome: answer.outcome,
        refetched,
        wrongLength,
        ...(answer.why === undefined ? {} : { why: answer.why }),
        // A fault on the way in that a second download or a later
        // request hid, or a build too large: a warning, as a time-out's is.
        level:
          refetched + wrongLength > 0 || answer.outcome === "too large"
            ? "warn"
            : "info",
        ...(answer.status === 503 ? { level: "error" } : {}),
      };
      if (answer.status !== 200) {
        return json(answer.status, answer.body, record);
      }
      // Stopped as its process ended: no answer to stream.
      if (gone.aborted) {
        return unavailable("gone");
      }
      answerBody = await answerStream(dir, stopping.signal);
      if (answerBody === undefined) {
        return json(
          503,
          { unavailable: true },
          { ...record, level: "error", outcome: "unavailable", why: "answer" }
        );
      }
      // SAFETY: Node's web stream is the global one, which its types
      // declare apart.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      const web = Readable.toWeb(answerBody, {
        // Nothing read before its reader asks.
        strategy: { highWaterMark: 0 },
      }) as ReadableStream<Uint8Array>;
      const response = new Response(web, {
        headers: [["content-type", "application/octet-stream"], logged(record)],
      });
      answerBody.once("close", () => {
        void release();
      });
      streaming = true;
      return response;
    } finally {
      if (!streaming) {
        answerBody?.destroy();
        await release();
      }
    }
  };

  const handle = async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/health") {
      return new Response("ok");
    }
    if (
      request.method !== "POST" ||
      (pathname !== "/build" && pathname !== "/types")
    ) {
      return Response.json({ error: "Not found." }, { status: 404 });
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json(
        { error: "The request isn't JSON." },
        { status: 400 }
      );
    }
    if (pathname === "/build") {
      const parsed = buildRequestSchema.safeParse(body);
      return parsed.success
        ? await answered({ kind: "build", ...parsed.data }, request.signal)
        : Response.json(
            {
              error: `The request isn't a build: ${z.prettifyError(parsed.error)}`,
            },
            { status: 400 }
          );
    }
    const parsed = typesRequestSchema.safeParse(body);
    return parsed.success
      ? await answered({ kind: "types", ...parsed.data }, request.signal)
      : Response.json(
          {
            error: `The request isn't a types request: ${z.prettifyError(parsed.error)}`,
          },
          { status: 400 }
        );
  };
  return Object.assign(handle, {
    /** Stops the build under way and every one waiting, once each folder is gone. */
    stop: async (): Promise<void> => {
      stopping.abort();
      if (running) {
        idle ??= Promise.withResolvers();
        await idle.promise;
      }
    },
    /** Kills the build's process under way at once, as its server ends (`killOnExit`). */
    kill: (): void => {
      child?.kill("SIGKILL");
    },
  });
};

/** The signals that end a process unless it handles them. */
const endingSignals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Kills what `kill` kills (a builder's build under way, `builderServer`'s
 * `kill`) when this process ends: as it exits, and on a signal that ends
 * it, which then ends it as it would have. A build's process is never
 * left running without its server. The sandbox supervisor, which has a
 * way of its own for its pool, adds the builder to it instead
 * (scripts/workerd-sandbox.ts).
 */
export const killOnExit = (kill: () => void): void => {
  process.on("exit", kill);
  for (const signal of endingSignals) {
    process.once(signal, () => {
      kill();
      process.kill(process.pid, signal);
    });
  }
};
