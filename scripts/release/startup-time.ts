/**
 * Core's startup time, measured on a built release the same way every
 * time, and checked against `startupBudgetMs`: core's modules, exactly as
 * the release ships them, served by plain workerd, timed from workerd's
 * launch to its first answer, against an empty Worker's served the same
 * way. Each serves one request, which imports the Worker's main module
 * and answers once it has run: the parse and compile of core's bundle,
 * and everything its modules do at import, the work Cloudflare counts as
 * startup and checks against its 1 s limit on every upload
 * (https://developers.cloudflare.com/workers/platform/limits/#worker-startup-time).
 * The empty Worker's time, workerd's own launch, is taken off.
 *
 * Runs alternate between the two, so a machine that slows down slows both,
 * and the median of `runs` stands. A local figure, not Cloudflare's: the
 * admin logs Cloudflare's own for every upload (`deploy.startup_time`,
 * apps/admin/src/hosting/operation.ts).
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

import { moduleKey } from "@grasp-os/shared/release";

import { nativeWorkerd } from "../workerd-sandbox.ts";
import { verifyRelease } from "./manifest-lib.ts";

/**
 * The most core's startup may take here, in milliseconds: what CI's
 * runner measured on the release job (581 ms, November 2026, its nine
 * starts within 2% of each other) with about 30% headroom, so a change
 * that makes core start much slower fails its pull request. The job's log prints the
 * figure every run. Change it here, saying why in the pull request.
 */
export const startupBudgetMs = 750;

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
  // What workerd says, shown only with a failure: it warns of core's
  // flags on every start.
  let said = "";
  workerd.stderr.setEncoding("utf-8").on("data", (chunk: string) => {
    said += chunk;
  });
  try {
    while (performance.now() - startedAt < startTimeoutMs) {
      if (workerd.exitCode !== null) {
        throw new Error(`workerd exited with ${workerd.exitCode}: ${said}`);
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- polled until it answers
        const response = await fetch(`http://127.0.0.1:${port}/`);
        // oxlint-disable-next-line no-await-in-loop -- read once it answers
        const body = await response.text();
        if (body !== "started") {
          throw new Error(
            `the Worker failed to start: ${response.status} ${body} ${said}`
          );
        }
        return performance.now() - startedAt;
      } catch (error) {
        if (!(error instanceof TypeError)) {
          throw error;
        }
        // Not listening yet.
        // oxlint-disable-next-line no-await-in-loop -- polled until it answers
        await sleep(pollMs);
      }
    }
    throw new Error(`no answer within ${startTimeoutMs} ms: ${said}`);
  } finally {
    if (workerd.exitCode === null) {
      workerd.kill();
      await once(workerd, "exit");
    }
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

const { manifest, blobs } = await verifyRelease(path.resolve(releaseDir));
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
  const coreModules: string[] = [];
  for (const { name, type, sha256 } of core.modules) {
    if (type === "sourcemap") {
      continue;
    }
    const bytes = blobs.get(moduleKey(sha256));
    if (bytes === undefined) {
      throw new Error(`the release lacks ${name}`);
    }
    write(`core/${name}`, bytes);
    coreModules.push(
      `(name = "${name}", ${capnpTypes[type]} = embed "core/${name}")`
    );
  }
  write("core/starter.js", starter(core.mainModule));
  write("empty/starter.js", starter("empty.js"));
  write("empty/empty.js", "export default {};\n");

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
  const coreConfig = capnp("core", coreModules);

  const empty: number[] = [];
  const started: number[] = [];
  for (let run = 0; run < runs; run += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one start at a time, or they'd share the CPU
    empty.push(await timeStart(emptyConfig, port));
    // oxlint-disable-next-line no-await-in-loop -- one start at a time, or they'd share the CPU
    started.push(await timeStart(coreConfig, port));
  }
  const startupMs = Math.round(median(started) - median(empty));
  console.info(
    `Core's startup: ${startupMs} ms (budget ${startupBudgetMs} ms). First answers in ms, core: ${rounded(started)}; empty Worker: ${rounded(empty)}.`
  );
  if (startupMs > startupBudgetMs) {
    throw new Error(
      `Core's startup, ${startupMs} ms, is over its budget of ${startupBudgetMs} ms (scripts/release/startup-time.ts)`
    );
  }
} finally {
  rmSync(dir, { force: true, recursive: true });
}
