/**
 * Starts the e2e stack's core with its builds and App code on the sandbox
 * supervisor (scripts/workerd-sandbox.ts), as on-prem runs them: in
 * workerd processes of their own, never on core's thread. Plain workerd
 * runs every request of a process on one thread, so a build in core's own
 * process (a page compiled, packages built and type-checked) held every
 * other test's requests for as long, its page's assets and its
 * connection included, and failed tests that had nothing to do with it.
 * A deployment never builds there: Cloudflare builds in isolates of their
 * own, on-prem on its sandbox host.
 *
 * Starts the supervisor, writes core's wrangler config with `SANDBOX_HOST`
 * bound to its socket (`CORE_WRANGLER_CONFIG`, or core's own config, with
 * the binding added: e2e/sandbox-host-plugin.ts), then runs
 * `E2E_CORE_COMMAND`, which starts core on that config
 * (playwright.config.ts). Stops the supervisor, and its processes, once
 * core has stopped.
 *
 *   E2E_CORE_COMMAND='…' node e2e/sandboxed-core.ts
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { z } from "zod";

import { parseJsonc } from "../scripts/jsonc.ts";
import {
  nativeWorkerd,
  startSandboxSupervisor,
} from "../scripts/workerd-sandbox.ts";
import { sandboxHostPlugin } from "./sandbox-host-plugin.ts";

const root = path.join(import.meta.dirname, "..");

/**
 * The supervisor's log, one JSON line each (a process started, a call
 * killed at its deadline), beside core's in Playwright's output folder,
 * kept with the run's traces.
 */
const sandboxLog = path.join(root, "test-results/sandbox.log");

const command = z.string().min(1).parse(process.env.E2E_CORE_COMMAND);
const baseConfig = path.resolve(
  root,
  "apps/core",
  process.env.CORE_WRANGLER_CONFIG ?? "wrangler.jsonc"
);
/** Beside the config it adds to, so every path in it still holds. */
const sandboxedConfig = path.join(
  path.dirname(baseConfig),
  "wrangler.e2e.json"
);

mkdirSync(path.dirname(sandboxLog), { recursive: true });
const supervisor = await startSandboxSupervisor({
  workerd: nativeWorkerd,
  log: (event) => {
    appendFileSync(
      sandboxLog,
      `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`
    );
  },
});

const config = z
  .object({
    services: z.array(z.record(z.string(), z.unknown())).default([]),
  })
  .loose()
  .parse(parseJsonc(readFileSync(baseConfig, "utf-8")));
writeFileSync(
  sandboxedConfig,
  `${JSON.stringify(
    {
      ...config,
      services: [
        ...config.services,
        {
          binding: "SANDBOX_HOST",
          service: "grasp-sandbox-host",
          dev: {
            plugin: {
              package: path.join(import.meta.dirname, "sandbox-host-plugin.ts"),
              name: sandboxHostPlugin,
            },
            options: { socket: supervisor.socket },
          },
        },
      ],
    },
    null,
    2
  )}\n`
);

const core = spawn(command, {
  cwd: root,
  shell: true,
  stdio: "inherit",
  env: { ...process.env, CORE_WRANGLER_CONFIG: sandboxedConfig },
});
// Playwright stops the stack with a signal to this process's group, which
// core is in: it stops, then so does the supervisor.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    core.kill(signal);
  });
}
const [code] = z
  .tuple([z.number().nullable()])
  .rest(z.unknown())
  .parse(await once(core, "exit"));
await supervisor.stop();
process.exit(code ?? 1);
