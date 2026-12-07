/**
 * Core's startup time, measured on a built release the same way every
 * time, and checked against `startupBudget`: core's modules, exactly as
 * the release ships them, served by plain workerd, timed from workerd's
 * launch to its first answer. That one request imports the Worker's main
 * module and answers once it has run: the parse and compile of core's
 * bundle, and everything its modules do at import, the work Cloudflare
 * counts as startup and checks against its 1 s limit on every upload
 * (https://developers.cloudflare.com/workers/platform/limits/#worker-startup-time).
 * An empty Worker's time, workerd's own launch, is taken off. Core's
 * modules compile as they are first imported (`new_module_registry`,
 * apps/core/wrangler.jsonc), in workerd as on Cloudflare, so the chunks
 * core imports only when a request needs them (apps/core/bundle.ts) are
 * not in it: startup-size.ts holds what core imports as it starts.
 *
 * CI's runners aren't all one machine: one release's startup took 527 ms
 * on one and 733 ms on another (November 2026). So the budget is a
 * multiple of a reference Worker's startup on the same machine in the
 * same run: `referenceSource`, code that never changes, that is compiled
 * and run as it's imported as core's is. Runs alternate between the
 * three, so a machine that slows down slows all, and the median of `runs`
 * stands. A local figure, not Cloudflare's: the admin logs Cloudflare's
 * own for every upload (`deploy.startup_time`,
 * apps/deployer/src/hosting/operation.ts).
 *
 * Usage: vp run release:startup <release dir> (the `--out` of release:build)
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { nativeWorkerd } from "../workerd-sandbox.ts";
import { verifyRelease, writeWorkerModules } from "./manifest-lib.ts";

/**
 * The most core's startup may take, as a multiple of the reference
 * Worker's: what core measured once its modules compiled as first
 * imported (0.23 to 0.26 on an M5 Pro, December 2026, against 1.83 when
 * workerd compiled every module it was given, and 3.33 when the main
 * module imported all of core), with wide room until CI's runners have
 * shown their own figure, which the earlier ratio put above a laptop's and
 * loading the release's 470 files on a virtual runner may skew more: to be
 * tightened then. A change that makes core start much slower still fails
 * in the merge queue (release-checks in ci.yml). The job's log prints both
 * figures every run. Change it here, saying why in the pull request.
 */
export const startupBudget = 0.9;

/**
 * The reference Worker's one module: `referenceEntries` functions, each
 * compiled as the module is, and an entry each in a table built as it's
 * imported, objects, arrays and strings made as core's modules make
 * theirs. Never to change: the budget is a multiple of its startup.
 */
const referenceEntries = 20_000;
const referenceSource = (): string => {
  const lines = ["const table = new Map();"];
  for (let entry = 0; entry < referenceEntries; entry += 1) {
    lines.push(
      `function f${entry}(a, b) { const c = a + b * ${entry}; if (c > ${entry}) { return [c, String(a), { a, b }]; } return null; }`,
      `table.set("k${entry}", { at: ${entry}, run: f${entry}, words: "k${entry} of the table".split(" ") });`
    );
  }
  lines.push("export default table;");
  return `${lines.join("\n")}\n`;
};

/** How many times each Worker is started; the median counts. */
const runs = 9;

/** How long one start may take before the run gives up. */
const startTimeoutMs = 30_000;

/** How often a start that isn't answering yet is asked again. */
const pollMs = 2;

/** The Worker that imports `main` on its first request, and answers. */
const starter = (main: string): string => `export default {
  async fetch() {
    await import(${JSON.stringify(`./${main}`)});
    return new Response("started");
  },
};
`;

/** The capnp type of each module type a release carries. */
const capnpTypes = {
  esm: "esModule",
  wasm: "wasm",
  text: "text",
  data: "data",
} as const;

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

const config = (
  port: number,
  modules: readonly string[],
  compatibilityDate: string,
  compatibilityFlags: readonly string[]
): string => `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [(name = "main", worker = .worker)],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "main")],
);

const worker :Workerd.Worker = (
  modules = [${modules.join(", ")}],
  compatibilityDate = "${compatibilityDate}",
  compatibilityFlags = ${JSON.stringify(compatibilityFlags)},
);
`;

/** Milliseconds from launching workerd with `capnp` to its first answer. */
const timeStart = async (capnp: string, port: number): Promise<number> => {
  const startedAt = performance.now();
  const workerd = spawn(nativeWorkerd, ["serve", capnp], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  // Listened for from the start: a workerd that dies of a signal (V8 out
  // of memory, a crash) has no exit code, and its exit event fires once.
  const exited = once(workerd, "exit");
  const dead = (): boolean =>
    workerd.exitCode !== null || workerd.signalCode !== null;
  // What workerd says, shown only with a failure: it warns of core's
  // flags on every start.
  let said = "";
  workerd.stderr.setEncoding("utf-8").on("data", (chunk: string) => {
    said += chunk;
  });
  // The deadline holds the answer and its body too: a workerd that takes
  // the connection and stalls importing is given up on as well.
  const deadline = AbortSignal.timeout(startTimeoutMs);
  try {
    while (!deadline.aborted) {
      if (dead()) {
        throw new Error(
          `workerd exited with ${workerd.exitCode ?? workerd.signalCode}: ${said}`
        );
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- polled until it answers
        const response = await fetch(`http://127.0.0.1:${port}/`, {
          signal: deadline,
        });
        // oxlint-disable-next-line no-await-in-loop -- read once it answers
        const body = await response.text();
        if (body !== "started") {
          throw new Error(
            `the Worker failed to start: ${response.status} ${body} ${said}`
          );
        }
        return performance.now() - startedAt;
      } catch (error) {
        // Not a refused connection: the deadline, or a failed start.
        if (!(error instanceof TypeError) || deadline.aborted) {
          throw deadline.aborted
            ? new Error(`no answer within ${startTimeoutMs} ms: ${said}`)
            : error;
        }
        // Not listening yet.
        // oxlint-disable-next-line no-await-in-loop -- polled until it answers
        await sleep(pollMs);
      }
    }
    throw new Error(`no answer within ${startTimeoutMs} ms: ${said}`);
  } finally {
    if (!dead()) {
      workerd.kill();
    }
    await exited;
  }
};

const rounded = (values: readonly number[]): string =>
  values.map((value) => Math.round(value)).join(", ");

const median = (values: readonly number[]): number => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};

const { positionals } = parseArgs({ allowPositionals: true });
const [releaseDir] = positionals;
if (releaseDir === undefined) {
  throw new Error("usage: vp run release:startup <release dir>");
}

const release = await verifyRelease(path.resolve(releaseDir));
const { manifest } = release;
const { core } = manifest.workers;
if (core === undefined) {
  throw new Error("the release has no core");
}

const dir = mkdtempSync(path.join(tmpdir(), "grasp-os-startup-"));
try {
  const write = (name: string, bytes: Uint8Array | string): void => {
    const file = path.join(dir, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  };
  const coreModules = writeWorkerModules(
    release,
    "core",
    path.join(dir, "core")
  ).flatMap(({ name, type }) =>
    type === "sourcemap"
      ? []
      : [`(name = "${name}", ${capnpTypes[type]} = embed "core/${name}")`]
  );
  write("core/starter.js", starter(core.mainModule));
  write("empty/starter.js", starter("empty.js"));
  write("empty/empty.js", "export default {};\n");
  write("reference/starter.js", starter("reference.js"));
  write("reference/reference.js", referenceSource());

  const port = await freePort();
  const capnp = (worker: string, modules: readonly string[]): string => {
    const file = path.join(dir, `${worker}.capnp`);
    writeFileSync(
      file,
      config(
        port,
        [
          `(name = "starter.js", esModule = embed "${worker}/starter.js")`,
          ...modules,
        ],
        manifest.compatibilityDate,
        core.compatibilityFlags
      )
    );
    return file;
  };
  const emptyConfig = capnp("empty", [
    `(name = "empty.js", esModule = embed "empty/empty.js")`,
  ]);
  const referenceConfig = capnp("reference", [
    `(name = "reference.js", esModule = embed "reference/reference.js")`,
  ]);
  const coreConfig = capnp("core", coreModules);

  const empty: number[] = [];
  const reference: number[] = [];
  const started: number[] = [];
  for (let run = 0; run < runs; run += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one start at a time, or they'd share the CPU
    empty.push(await timeStart(emptyConfig, port));
    // oxlint-disable-next-line no-await-in-loop -- one start at a time, or they'd share the CPU
    reference.push(await timeStart(referenceConfig, port));
    // oxlint-disable-next-line no-await-in-loop -- one start at a time, or they'd share the CPU
    started.push(await timeStart(coreConfig, port));
  }
  const startupMs = median(started) - median(empty);
  const referenceMs = median(reference) - median(empty);
  const times = startupMs / referenceMs;
  console.info(
    `Core's startup: ${Math.round(startupMs)} ms, ${times.toFixed(2)} times the reference Worker's ${Math.round(referenceMs)} ms (budget ${startupBudget} times). First answers in ms, core: ${rounded(started)}; reference: ${rounded(reference)}; empty Worker: ${rounded(empty)}.`
  );
  if (times > startupBudget) {
    throw new Error(
      `Core's startup is ${times.toFixed(2)} times the reference Worker's, over its budget of ${startupBudget} (scripts/release/startup-time.ts)`
    );
  }
} finally {
  rmSync(dir, { force: true, recursive: true });
}
