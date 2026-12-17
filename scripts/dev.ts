/**
 * `vp run dev`: the frontend (localhost:5173) with core and connect behind
 * it (localhost:8787), and the fake IdP people sign in through, as the
 * client's Entra tenant (apps/core/test/idp-worker.ts), and the package
 * builder that builds an App's approved npm packages, a Node process on
 * 8789 (packages/builder/src/serve.ts) core reaches through its stand-in
 * Worker (apps/core/test/builder.wrangler.jsonc). Any email at
 * acme.test signs in; admin@acme.test joins as an admin. The page
 * compiler is built again when the kit or the compiler changes
 * (packages/compiler/watch.ts), into the assets core serves, so App pages
 * follow `@grasp-os/app-kit` as the frontend does. When one of them stops, or
 * this script is stopped, all of them stop. `vp run seed` (scripts/seed.ts)
 * fills the stack with a demo company.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import {
  localAppsOrigin,
  localIdpPort,
  localSignIn,
} from "../apps/core/test/sign-in-config.ts";
import { withNoBackgroundCompile } from "../apps/core/workerd-v8-flags.ts";
import { coreDevVarArgs, coreDevVarsPath } from "./core-dev-vars.ts";
import { packageBin } from "./package-bin.ts";

const frontend = "http://localhost:5173";

/** Core, as the frontend's dev server proxies to it, and Apps' frames reach it. */
const core = "http://localhost:8787";

const signInVars = Object.entries({
  ...localSignIn(frontend),
  // Each App's address, its own origin below `localhost`, straight to core.
  APPS_ORIGIN: localAppsOrigin(core),
}).flatMap(([name, value]) => [
  "--var",
  `${name}:${typeof value === "string" ? value : JSON.stringify(value)}`,
]);

/**
 * Windows has no process groups, and no signal one process can send
 * another to catch: there a command and what it started are ended with
 * taskkill (`stop`). Ctrl+C reaches every process of the console itself.
 */
const windows = process.platform === "win32";

/**
 * Each command runs in a process group of its own, so stopping it stops
 * what it started too (wrangler's workerd, Vite's esbuild). On Windows it
 * shares this console, as a group of its own would get a console of its
 * own.
 */
const start = (
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env
): ChildProcess =>
  spawn(command, args, { stdio: "inherit", detached: !windows, env });

/** The package builder's port, which its stand-in's config names too. */
const builderPort = 8789;

interface Command {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

/**
 * What each one runs, worked out in full before any starts: what fails
 * here (wrangler not installed, say) leaves nothing running.
 */
const commands: Command[] = [
  // Core's workerd builds connectors in-process, a fresh isolate each, for
  // as long as the dev server runs (workerd-v8-flags.ts).
  {
    command: "vp",
    args: [
      "run",
      "--filter",
      "@grasp-os/core",
      "dev",
      ...signInVars,
      "--var",
      "MAIL_INBOX:noordkade@localhost.test",
      // The admin call secret, which wrangler doesn't load from .dev.vars.
      ...coreDevVarArgs(
        existsSync(coreDevVarsPath)
          ? readFileSync(coreDevVarsPath, "utf-8")
          : ""
      ),
    ],
    env: {
      ...process.env,
      MINIFLARE_WORKERD_V8_FLAGS: withNoBackgroundCompile(
        process.env.MINIFLARE_WORKERD_V8_FLAGS
      ),
    },
  },
  { command: "vp", args: ["run", "--filter", "@grasp-os/web", "dev"] },
  {
    command: process.execPath,
    args: [
      packageBin(import.meta.url, "wrangler"),
      "dev",
      "-c",
      "apps/core/test/idp.wrangler.jsonc",
      "--port",
      String(localIdpPort),
    ],
  },
  // The package builder, its builds in a fresh folder outside the
  // checkout, its packages from npm's registry.
  {
    command: process.execPath,
    args: ["packages/builder/src/serve.ts"],
    env: { ...process.env, PORT: String(builderPort) },
  },
  // Core's dev script builds the compiler once, into these assets.
  {
    command: process.execPath,
    args: ["packages/compiler/watch.ts", "apps/web/dist"],
  },
];

const children = commands.map(({ command, args, env }) =>
  start(command, args, env)
);

/** How long a stopped process group gets to finish before it's killed. */
const killAfterMs = 5000;

/** Set once everything is being stopped: exits from then on are expected. */
let stopping = false;
let killTimer: NodeJS.Timeout | undefined;
let running = children.length;

/**
 * Signals `child`'s group. On Windows it ends `child` and what it started
 * at once, whatever the signal, while it runs: once it has exited, its
 * number may be another process's. The taskkill isn't waited for, so every
 * child's starts before any has ended, and none is passed over for having
 * exited by then while what it started still runs.
 */
const stop = (child: ChildProcess, signal: NodeJS.Signals): void => {
  const { pid } = child;
  if (pid === undefined) {
    return;
  }
  if (windows) {
    if (child.exitCode === null && child.signalCode === null) {
      spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
        stdio: "ignore",
      }).on("error", () => {
        // No taskkill to ask: nothing more to do here than on POSIX below.
      });
    }
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is already gone.
  }
};

const signalAll = (signal: NodeJS.Signals): void => {
  for (const child of children) {
    stop(child, signal);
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
