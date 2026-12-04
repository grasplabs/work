/**
 * Code Mode on plain workerd: bundles the executor core runs
 * (apps/core/src/code-mode.ts) into a small Worker
 * (apps/core/test/workerd/code-mode-worker.ts) with Wrangler's dry run,
 * builds the runner as core's build does (apps/core/build-code-runner.ts)
 * and serves it as the on-prem profile serves core's static assets, runs
 * it all on plain workerd with a Worker Loader (Wrangler only bundles; no
 * Wrangler dev server, no Miniflare), and checks every case ends as it
 * does in core: the module contract, its failures, the limits, the
 * interpreter's interrupt, cancellation, streamed output and the output
 * budget.
 *
 * Plain workerd enforces no CPU limit on a loaded Worker, and its runs
 * record `cpu_limit_unsupported`: a busy loop of the code's own ends at the
 * interpreter's interrupt, and nothing here runs a built-in that never
 * polls it, which only the runtime's or the sandbox's CPU limit ends.
 */
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { z } from "zod";

import {
  assetsBinding,
  assetsServices,
  writeAssetsService,
} from "./workerd-assets.ts";

const ATTEMPTS = 100;
/** Most lines a run may log (`codeLimits.logLines` in code-mode.ts). */
const LOG_LINES = 1000;
const RETRY_DELAY_MS = 100;
const core = path.join(import.meta.dirname, "../apps/core");
const worker = path.join(core, "test/workerd/code-mode-worker.ts");

const freePort = async (): Promise<number> => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  probe.close();
  await once(probe, "close");
  if (address === null || typeof address === "string") {
    throw new Error("no free port for workerd");
  }
  return address.port;
};
/** What each case must come to, and the runtime the run records. */
const expected = {
  runtime: {
    runtime: "workerd",
    cpuLimit: "cpu_limit_unsupported",
  },
  calls: 2,
  statuses: {
    complete: "completed",
    network: "threw",
    syntax: "load_failed",
    notAFunction: "load_failed",
    throwsAsItLoads: "load_failed",
    throws: "threw",
    oversized: "refused",
    neverSettles: "wall_expired",
    busy: "cpu_exceeded",
    waitsPastItsTime: "wall_expired",
    cancelled: "cancelled",
    manyLines: "completed",
    flood: "threw",
  },
};

/** What the Worker answers: the runtime, capability calls, each case. */
const answerSchema = z.object({
  runtime: z.record(z.string(), z.string()),
  calls: z.number(),
  results: z.record(
    z.string(),
    z.object({
      status: z.string(),
      text: z.string(),
      bytes: z.number(),
      cut: z.boolean(),
      ending: z.string(),
      ms: z.number(),
      streamed: z.number(),
    })
  ),
});

/** The longest the cases may take together, start to answer. */
const ANSWER_TIMEOUT_MS = 120_000;

/**
 * What the Worker answers, once workerd takes the request: a refused
 * connection (workerd still starting) is tried again, until it answers or
 * {@link ANSWER_TIMEOUT_MS} passes; anything else fails the run at once.
 */
const fetchResults = async (
  port: number,
  stopped: () => string | undefined
): Promise<z.infer<typeof answerSchema>> => {
  const until = Date.now() + ANSWER_TIMEOUT_MS;
  for (let attempt = 0; ; attempt += 1) {
    const why = stopped();
    if (why !== undefined) {
      throw new Error(`workerd ${why}`);
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- polled until workerd answers
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        signal: AbortSignal.timeout(Math.max(1, until - Date.now())),
      });
      if (!response.ok) {
        throw new Error(`the Worker answered ${response.status}`);
      }
      // oxlint-disable-next-line no-await-in-loop -- the one answer
      return answerSchema.parse(await response.json());
    } catch (error) {
      const refused =
        error instanceof TypeError &&
        error.cause instanceof Error &&
        "code" in error.cause &&
        error.cause.code === "ECONNREFUSED";
      // workerd may have died with the request: say how, not the reset.
      const died = stopped();
      if (died !== undefined) {
        throw new Error(`workerd ${died}`, { cause: error });
      }
      if (!refused || attempt >= ATTEMPTS || Date.now() >= until) {
        throw error;
      }
      // oxlint-disable-next-line no-await-in-loop -- polled until workerd answers
      await sleep(RETRY_DELAY_MS);
    }
  }
};

// Everything after the temporary folder is made runs inside the scope
// that removes it, and stops workerd, however the run ends: a bundle that
// fails leaves nothing behind.
const out = mkdtempSync(path.join(tmpdir(), "grasp-os-code-mode-"));
let server: ChildProcess | undefined;
/** How workerd stopped, once it has: its exit code or its signal. */
let stopped: string | undefined;
try {
  // Bundled by Wrangler's dry run, from a config of the Worker's own: a
  // Worker of its own, not core (whose bundle apps/core/bundle.ts makes), so
  // nothing but the frozen install is needed.
  const config = path.join(out, "wrangler.jsonc");
  writeFileSync(
    config,
    JSON.stringify({
      name: "code-mode-smoke",
      main: worker,
      compatibility_date: "2026-09-15",
    })
  );
  execFileSync(
    "wrangler",
    [
      "deploy",
      "--dry-run",
      "--outdir",
      path.join(out, "bundle"),
      "--config",
      config,
    ],
    { cwd: core, stdio: "inherit" }
  );

  // The runner and its interpreter, as core's build puts them among its
  // static assets.
  const assets = path.join(out, "assets");
  execFileSync("node", [path.join(core, "build-code-runner.ts"), assets], {
    cwd: core,
    stdio: "inherit",
  });
  writeAssetsService(out);

  const port = await freePort();
  writeFileSync(
    path.join(out, "config.capnp"),
    `using Workerd = import "/workerd/workerd.capnp";

  const config :Workerd.Config = (
    services = [(name = "main", worker = .main), ${assetsServices(assets).join(", ")}],
    sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "main")],
  );

  const main :Workerd.Worker = (
    modules = [(name = "worker.js", esModule = embed "bundle/code-mode-worker.js")],
    compatibilityDate = "2026-09-15",
    bindings = [(name = "LOADER", workerLoader = ()), ${assetsBinding("ASSETS")}],
  );
  `
  );

  server = spawn(
    "workerd",
    ["serve", "--experimental", path.join(out, "config.capnp")],
    { stdio: "inherit" }
  );
  // The exit code stays null when workerd dies from a signal: say which.
  server.once("exit", (code, signal) => {
    stopped =
      signal === null ? `exited with ${code}` : `was killed by ${signal}`;
  });

  const { runtime, calls, results } = await fetchResults(port, () => stopped);
  const problems: string[] = [];
  for (const [name, status] of Object.entries(expected.statuses)) {
    if (results[name]?.status !== status) {
      problems.push(
        `${name}: ${results[name]?.status ?? "missing"} (${results[name]?.text ?? ""}), expected ${status}`
      );
    }
  }
  if (calls !== expected.calls) {
    problems.push(`capability calls: ${calls}, expected ${expected.calls}`);
  }
  if (
    runtime.runtime !== expected.runtime.runtime ||
    runtime.cpuLimit !== expected.runtime.cpuLimit
  ) {
    problems.push(`runtime: ${JSON.stringify(runtime)}`);
  }
  const { complete, flood, throwsAsItLoads } = results;
  if (
    complete?.text !== '{"returned":{"self":null,"ctx":["waitUntil"],"sum":6}}'
  ) {
    problems.push(`complete: ${complete?.text}`);
  }
  if (!(throwsAsItLoads?.text.startsWith('{"logs":["loading') ?? false)) {
    problems.push(`throwsAsItLoads kept no log: ${throwsAsItLoads?.text}`);
  }
  if (
    flood === undefined ||
    flood.bytes > 64 * 1024 ||
    !flood.cut ||
    flood.streamed === 0 ||
    // Never more lines than a run may log, whatever it wrote.
    flood.streamed > LOG_LINES ||
    !flood.ending.includes('"status":"threw","error":"Error: the end')
  ) {
    problems.push(`flood: ${JSON.stringify(flood)}`);
  }
  const { manyLines, waitsPastItsTime } = results;
  // Five thousand lines written: never more streamed than a run may log.
  if (manyLines === undefined || manyLines.streamed !== LOG_LINES) {
    problems.push(`manyLines streamed ${manyLines?.streamed} lines`);
  }
  // Its limit is a second: let go at it, not at its minute-long wait.
  if ((waitsPastItsTime?.ms ?? Infinity) > 5000) {
    problems.push(`waitsPastItsTime took ${waitsPastItsTime?.ms} ms`);
  }
  if (problems.length > 0) {
    throw new Error(`Code Mode on plain workerd:\n${problems.join("\n")}`);
  }
  console.info(
    `Code Mode runs on plain workerd: ${Object.keys(expected.statuses).length} cases (${JSON.stringify(runtime)})`
  );
} finally {
  server?.kill();
  rmSync(out, { force: true, recursive: true });
}
