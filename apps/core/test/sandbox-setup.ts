import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { nativeWorkerd } from "../../../packages/sandbox/src/host-files.ts";
import { startSandboxSupervisor } from "../../../packages/sandbox/src/supervisor.ts";
import type { SandboxSupervisor } from "../../../packages/sandbox/src/supervisor.ts";
import { npmRegistryUrl } from "./package-builder-service.ts";
import { testRun } from "./test-run.ts";

/**
 * Where the on-prem project's config reads the sandbox supervisor's socket
 * (vite.on-prem.config.ts), which this setup writes once it listens: in
 * the run's own directory, so a run never binds another run's supervisor.
 */
export const sandboxSocketFile = path.join(testRun, "sandbox-socket");

/** Where it reads the package builder's socket beside it, likewise. */
export const builderSocketFile = path.join(testRun, "builder-socket");

declare global {
  var coreSandbox: Promise<SandboxSupervisor> | undefined;
}

/**
 * Before the on-prem project's tests: starts the sandbox supervisor, as
 * on-prem runs it beside core, and stops it after them. Core's tests then
 * run with `SANDBOX_HOST` bound to it, and `PACKAGE_BUILDER` to the
 * package builder it serves, its packages from the tests' npm registry
 * (test/package-builder-service.ts), as on-prem binds them.
 */
const setup = async (): Promise<() => Promise<void>> => {
  globalThis.coreSandbox ??= startSandboxSupervisor({
    workerd: nativeWorkerd,
    processes: 2,
    packagesUrl: await npmRegistryUrl(),
    log: () => {
      // Quiet: the tests say what they check.
    },
  });
  const supervisor = await globalThis.coreSandbox;
  mkdirSync(path.dirname(sandboxSocketFile), { recursive: true });
  writeFileSync(sandboxSocketFile, supervisor.socket);
  writeFileSync(builderSocketFile, supervisor.builderSocket);
  return async () => {
    // A watch run whose config changed sets up again: a new supervisor.
    globalThis.coreSandbox = undefined;
    await supervisor.stop();
  };
};

export default setup;
