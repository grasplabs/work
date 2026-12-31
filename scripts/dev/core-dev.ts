/**
 * Core's local dev steps, as apps/core's scripts run them from core's
 * folder:
 *
 *   node ../../scripts/dev/core-dev.ts migrate   (`dev:migrate`)
 *   node ../../scripts/dev/core-dev.ts start [<wrangler dev's arguments>...]   (`dev:start`)
 *
 * `migrate` applies the local D1 migrations of core and connect
 * (d1-local-migrations.ts) and puts the model core ships into the local
 * state (local-model-files.ts). `start` writes connect's local config
 * (wrangler-local-config.ts) and runs core and connect on `wrangler dev`,
 * with the arguments it is given after its own.
 *
 * Read from the environment, an empty one as unset:
 *
 * - `DEV_PERSIST_TO`: the local state (`.wrangler/state`);
 * - `CORE_WRANGLER_CONFIG`, `CONNECT_WRANGLER_CONFIG`,
 *   `BUILDER_WRANGLER_CONFIG`: the Workers' configs, which the e2e stack
 *   passes its own of (playwright.config.ts, e2e/build.ts);
 * - `DEV_AI_RELAY`: the relay core and connect reach the model provider
 *   through (scripts/dev/claude-bridge.ts);
 * - `PLATFORM_AI_USUAL_HOSTS`: passed on to core as its var.
 *
 * A Node script, not shell syntax in the scripts, which the Windows shell
 * doesn't read.
 */
import { spawn, spawnSync } from "node:child_process";
import { constants } from "node:os";
import path from "node:path";

import { packageBin } from "../package-bin.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** `name`'s value in `env`, or `fallback` when it is unset or empty. */
const setting = (env: Env, name: string, fallback: string): string => {
  const value = env[name];
  return value === undefined || value === "" ? fallback : value;
};

/** `name`'s value in `env`, undefined when it is unset or empty. */
const optional = (env: Env, name: string): string | undefined =>
  env[name] === "" ? undefined : env[name];

const persistTo = (env: Env): string =>
  setting(env, "DEV_PERSIST_TO", ".wrangler/state");

const connectConfig = (env: Env): string =>
  setting(env, "CONNECT_WRANGLER_CONFIG", "../connect/wrangler.jsonc");

/** The vars connect's local config adds (wrangler-local-config.ts). */
export const connectLocalVars = (env: Env): string[] => {
  const relay = optional(env, "DEV_AI_RELAY");
  return [
    "DURABLE_OBJECT_JURISDICTION:none",
    ...(relay === undefined
      ? []
      : [
          `AI_PROVIDER_ORIGIN:${relay}`,
          "AI_PRIVATE_HOSTS:127.0.0.1",
          "RUNTIME_PROFILE:workerd",
        ]),
  ];
};

/** `wrangler dev`'s own arguments, before those `start` is given. */
export const wranglerDevArgs = (env: Env): string[] => {
  const usualHosts = optional(env, "PLATFORM_AI_USUAL_HOSTS");
  return [
    "dev",
    "-c",
    setting(env, "CORE_WRANGLER_CONFIG", "wrangler.jsonc"),
    "-c",
    path.join(path.dirname(connectConfig(env)), "wrangler.local.jsonc"),
    "-c",
    setting(env, "BUILDER_WRANGLER_CONFIG", "test/builder.wrangler.jsonc"),
    "--persist-to",
    persistTo(env),
    "--define",
    "import.meta.env.DEV:true",
    "--var",
    "DEV_SKIP_ROUTER_SECRET:true",
    "--var",
    "DURABLE_OBJECT_JURISDICTION:none",
    "--var",
    "RUNTIME_PROFILE:workerd",
    "--var",
    "SANDBOX_IN_PROCESS:unbounded",
    ...(usualHosts === undefined
      ? []
      : ["--var", `PLATFORM_AI_USUAL_HOSTS:${usualHosts}`]),
  ];
};

const script = (name: string): string => path.join(import.meta.dirname, name);

/** A child's exit code; for a signal, 128 and its number, as a shell gives it. */
const exitCode = (code: number | null, signal: NodeJS.Signals | null): number =>
  code ?? (signal === null ? 1 : 128 + constants.signals[signal]);

/** Runs a script, by its path from this folder, with this Node, and stops on its failure. */
const runScript = (name: string, args: readonly string[]): void => {
  const { error, status, signal } = spawnSync(
    process.execPath,
    [script(name), ...args],
    { stdio: "inherit" }
  );
  if (error !== undefined) {
    throw error;
  }
  if (status !== 0) {
    console.error(`${name} failed: exit ${status ?? signal}`);
    process.exit(exitCode(status, signal));
  }
};

const migrate = (): void => {
  const { env } = process;
  runScript("d1-local-migrations.ts", [
    "--persist-to",
    persistTo(env),
    "-c",
    "wrangler.jsonc",
    "-c",
    connectConfig(env),
  ]);
  runScript("../local-model-files.ts", [
    "--persist-to",
    persistTo(env),
    "-c",
    "wrangler.jsonc",
  ]);
};

const start = (args: readonly string[]): void => {
  const { env } = process;
  runScript("wrangler-local-config.ts", [
    connectConfig(env),
    ...connectLocalVars(env),
  ]);
  const wrangler = spawn(
    process.execPath,
    [packageBin(import.meta.url, "wrangler"), ...wranglerDevArgs(env), ...args],
    { stdio: "inherit" }
  );
  // Passed on, as wrangler's own command passes them on to its CLI. Not on
  // Windows, where the console's Ctrl+C reaches wrangler itself and a
  // kill() would end its command at once, cutting it off from what it
  // started: there this waits for wrangler to exit.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (process.platform !== "win32") {
        wrangler.kill(signal);
      }
    });
  }
  wrangler.on("exit", (code, signal) => {
    process.exitCode = exitCode(code, signal);
  });
};

if (import.meta.main) {
  const [step, ...args] = process.argv.slice(2);
  if (step === "migrate" && args.length === 0) {
    migrate();
  } else if (step === "start") {
    start(args);
  } else {
    throw new Error(
      "Usage: node core-dev.ts migrate | node core-dev.ts start [<wrangler dev's arguments>...]"
    );
  }
}
