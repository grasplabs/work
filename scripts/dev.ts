/**
 * `vp run dev`: the frontend (localhost:5173) with core and connect behind
 * it (localhost:8787), and the fake IdP people sign in through, as the
 * client's Entra tenant (apps/core/test/idp-worker.ts). Any email at
 * acme.test signs in; admin@acme.test joins as an admin. Connect runs with
 * a fake outside API beside it, for an admin to approve as an HTTP
 * connection (apps/connect/test/dev-entry.ts). The page
 * compiler is built again when the kit or the compiler changes
 * (packages/compiler/watch.ts), into the assets core serves, so App pages
 * follow `@grasp-os/app-kit` as the frontend does. When one of them stops, or
 * this script is stopped, all of them stop. `vp run seed` (scripts/seed.ts)
 * fills the stack with a demo company.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { localIdpPort, localSignIn } from "../apps/core/test/sign-in-config.ts";
import { withNoBackgroundCompile } from "../apps/core/workerd-v8-flags.ts";
import { coreDevVarArgs, coreDevVarsPath } from "./core-dev-vars.ts";

const frontend = "http://localhost:5173";

const signInVars = Object.entries(localSignIn(frontend)).flatMap(
  ([name, value]) => [
    "--var",
    `${name}:${typeof value === "string" ? value : JSON.stringify(value)}`,
  ]
);

/**
 * Each command runs in a process group of its own, so stopping it stops
 * what it started too (wrangler's workerd, Vite's esbuild).
 */
const start = (
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env
): ChildProcess =>
  spawn(command, args, { stdio: "inherit", detached: true, env });

const children = [
  // Core's workerd builds packages in-process, a fresh isolate each, for
  // as long as the dev server runs (workerd-v8-flags.ts).
  start(
    "vp",
    [
      "run",
      "--filter",
      "@grasp-os/core",
      "dev",
      ...signInVars,
      // The admin call secret, which wrangler doesn't load from .dev.vars.
      ...coreDevVarArgs(
        existsSync(coreDevVarsPath)
          ? readFileSync(coreDevVarsPath, "utf-8")
          : ""
      ),
    ],
    {
      ...process.env,
      MINIFLARE_WORKERD_V8_FLAGS: withNoBackgroundCompile(
        process.env.MINIFLARE_WORKERD_V8_FLAGS
      ),
      // Connect with the fake outside API beside it, here alone
      // (scripts/wrangler-local-config.ts).
      CONNECT_DEV_MAIN: path.join(
        import.meta.dirname,
        "../apps/connect/test/dev-entry.ts"
      ),
    }
  ),
  start("vp", ["run", "--filter", "@grasp-os/web", "dev"]),
  start("wrangler", [
    "dev",
    "-c",
    "apps/core/test/idp.wrangler.jsonc",
    "--port",
    String(localIdpPort),
  ]),
  // Core's dev script builds the compiler once, into these assets.
  start(process.execPath, ["packages/compiler/watch.ts", "apps/web/dist"]),
];

/** How long a stopped process group gets to finish before it's killed. */
const killAfterMs = 5000;

/** Set once everything is being stopped: exits from then on are expected. */
let stopping = false;
let killTimer: NodeJS.Timeout | undefined;
let running = children.length;

const signalAll = (signal: NodeJS.Signals): void => {
  for (const { pid } of children) {
    if (pid !== undefined) {
      try {
        process.kill(-pid, signal);
      } catch {
        // The group is already gone.
      }
    }
  }
};

/** Kills whatever is left at once, grandchildren that outlived theirs too. */
const killAll = (): void => {
  clearTimeout(killTimer);
  signalAll("SIGKILL");
};

/** Asks every group to stop, and kills them if they haven't in time. */
const stopAll = (): void => {
  if (stopping) {
    return;
  }
  stopping = true;
  signalAll("SIGTERM");
  killTimer = setTimeout(killAll, killAfterMs);
};

/**
 * One that fails to start (not installed, say) takes the others down too,
 * so none is left holding its port.
 */
const failedToStart = (error: Error): void => {
  console.error(`A dev process failed to start: ${error.message}`);
  process.exitCode = 1;
  stopAll();
};

/**
 * One that stops by itself fails the whole with its code, or 1 when a
 * signal from elsewhere ended it; the rest, stopped here, don't count, so
 * a clean Ctrl+C exits 0.
 */
const exited = (code: number | null): void => {
  running -= 1;
  if (!stopping) {
    process.exitCode = code ?? 1;
  }
  stopAll();
  if (running === 0) {
    killAll();
  }
};

/** The first Ctrl+C stops everything; a second one kills it at once. */
const interrupted = (): void => {
  if (stopping) {
    killAll();
  } else {
    stopAll();
  }
};

for (const child of children) {
  child.on("error", failedToStart);
  child.on("exit", exited);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, interrupted);
}
