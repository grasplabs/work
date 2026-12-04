/**
 * The builder's one way in, as a fetch handler: the same in its container
 * on Cloudflare (main.ts, one container per build behind the gateway's
 * `Builder` entrypoint) and as a process on-prem.
 *
 * - `POST /build` `{ lock, target, imports }`: the entries `imports` takes
 *   of the lock, built, as `packageBuildAnswerSchema` says.
 * - `POST /types` `{ lock, types }`: the lock's types for the App's type
 *   check, as one object, at most `typesBytes`.
 * - `GET /health`: 200 once it serves.
 *
 * Each request is built by a process of its own (process.ts) in a folder
 * of its own, deleted after the answer: like a build on a person's own
 * computer, it has the machine, its heap and Rolldown's threads pinned so
 * it behaves the same on every machine. What doesn't fit (the disk, the
 * memory) or runs past `buildMs` is refused with one sentence
 * (`tooLargeToBuild`), 422, the same every time on the same machine.
 *
 * A request that can't be read is 400; anything else, 404. 503
 * (`unavailable`) answers only what may pass (the registry failed or
 * stalled, a process stopped by the host), asked again later.
 *
 * Each answer carries its log record in `logHeader`, which the gateway
 * logs as its own (a container's own output doesn't reach Workers Logs);
 * the same line goes to the builder's output, its log on-prem.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import {
  buildAnswerSchema,
  buildRequestSchema,
  typesFile,
  typesRequestSchema,
} from "./build.ts";
import type { BuildAnswer, BuildTask } from "./build.ts";
import { tooLargeToBuild } from "./settings.ts";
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

const json = (status: number, body: unknown, record: LogRecord): Response =>
  Response.json(body, { status, headers: [logged(record)] });

/** What a build's process came to. */
type Ran =
  | { kind: "answer"; answer: BuildAnswer }
  | { kind: "tooLarge"; why: "time" | "memory" }
  | { kind: "stopped" };

/** `task` built by a process of its own, within `limits`. */
const run = async (task: BuildTask, limits: BuilderLimits): Promise<Ran> => {
  const child = spawn(
    process.execPath,
    [
      // Its heap as on the container, whatever the machine's memory, which
      // V8 otherwise sizes it by.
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
  let out = "";
  let overflow = false;
  let heapFull = false;
  // An answer holds at most `outputBytes` of modules, with room for its
  // JSON and its refusals.
  const answerBytes = 2 * limits.outputBytes + 1024 * 1024;
  child.stdout.setEncoding("utf-8");
  child.stdout.on("data", (text: string) => {
    if (out.length + text.length > answerBytes) {
      overflow = true;
      child.kill("SIGKILL");
      return;
    }
    out += text;
  });
  child.stderr.setEncoding("utf-8");
  child.stderr.on("data", (text: string) => {
    heapFull ||= /heap out of memory|Allocation failed/u.test(text);
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, limits.buildMs);
  child.stdin.end(JSON.stringify(task));
  const closed: unknown[] = await once(child, "close");
  const [code, signal] = closed;
  clearTimeout(timer);
  if (timedOut) {
    return { kind: "tooLarge", why: "time" };
  }
  // Its heap full, or killed by the kernel as the machine ran out of
  // memory (no one else kills it): the memory the build needs.
  if (heapFull || (signal === "SIGKILL" && !overflow)) {
    return { kind: "tooLarge", why: "memory" };
  }
  let printed: unknown = null;
  try {
    printed = code === 0 && !overflow ? JSON.parse(out) : null;
  } catch {
    // Not an answer: stopped, below.
  }
  const answer = buildAnswerSchema.safeParse(printed);
  return answer.success
    ? { kind: "answer", answer: answer.data }
    : { kind: "stopped" };
};

/** `dir` deleted; what can't be now goes as the builder next starts (main.ts). */
const removed = async (dir: string): Promise<void> => {
  try {
    await rm(dir, { recursive: true, force: true });
  } catch {
    // Left for the next start.
  }
};

/** The handler of the builder that runs its builds at `place`. */
export const builderServer = (place: BuilderPlace) => {
  /** `request` built in a folder of its own, deleted after the answer. */
  const answered = async (request: BuildTask["request"]): Promise<Response> => {
    const started = Date.now();
    const log: LogRecord = {
      level: "info",
      event: "builder.built",
      kind: request.kind,
      versions: Object.keys(request.lock.packages).length,
      ms: 0,
    };
    let dir: string;
    try {
      dir = await mkdtemp(path.join(place.workDir, "build-"));
    } catch {
      // A disk it can't write now: may pass.
      return json(
        503,
        { unavailable: true },
        { ...log, level: "error", outcome: "no folder" }
      );
    }
    try {
      const ran = await run(
        { dir, packagesUrl: place.packagesUrl, limits: place.limits, request },
        place.limits
      );
      log.ms = Date.now() - started;
      if (ran.kind === "tooLarge") {
        return json(
          422,
          { refusal: tooLargeToBuild },
          { ...log, level: "warn", outcome: `too large (${ran.why})` }
        );
      }
      if (ran.kind === "stopped") {
        return json(
          503,
          { unavailable: true },
          { ...log, level: "error", outcome: "stopped" }
        );
      }
      const { answer } = ran;
      const counted: LogRecord = {
        ...log,
        refetched: answer.downloads.refetched,
        wrongLength: answer.downloads.wrongLength,
        // A fault on the way in that a second download or a later
        // request hid: a warning, to be counted.
        level:
          answer.downloads.refetched + answer.downloads.wrongLength > 0
            ? "warn"
            : "info",
      };
      if ("refusal" in answer) {
        return json(
          422,
          { refusal: answer.refusal },
          { ...counted, outcome: "refused" }
        );
      }
      // Why, in the builder's own words, stays here: it may name packages.
      if ("unavailable" in answer) {
        return json(
          503,
          { unavailable: true },
          { ...counted, level: "error", outcome: "unavailable" }
        );
      }
      if ("answer" in answer) {
        return json(200, answer.answer, { ...counted, outcome: "built" });
      }
      const object = await readFile(typesFile(dir));
      return new Response(object, {
        headers: [
          ["content-type", "application/octet-stream"],
          logged({ ...counted, outcome: "built" }),
        ],
      });
    } finally {
      // After the answer: a build that filled its disk takes a while to
      // delete, and the container it ran in goes anyway on Cloudflare.
      setImmediate(() => {
        void removed(dir);
      });
    }
  };

  return async (request: Request): Promise<Response> => {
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
        ? await answered({ kind: "build", ...parsed.data })
        : Response.json(
            {
              error: `The request isn't a build: ${z.prettifyError(parsed.error)}`,
            },
            { status: 400 }
          );
    }
    const parsed = typesRequestSchema.safeParse(body);
    return parsed.success
      ? await answered({ kind: "types", ...parsed.data })
      : Response.json(
          {
            error: `The request isn't a types request: ${z.prettifyError(parsed.error)}`,
          },
          { status: 400 }
        );
  };
};
