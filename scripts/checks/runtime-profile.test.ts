/**
 * Code Mode's run record claims the CPU limit as enforced only where
 * `RUNTIME_PROFILE=cloudflare` (apps/core/src/chat/assistant/code-mode.ts).
 * These read the real configs: local dev and the on-prem smoke run on plain
 * workerd must say `workerd`, and core's wrangler.jsonc, which dev and tests
 * read too, must say nothing, so no unvouched run claims a limit. Core runs on
 * Cloudflare only as the admin deploys it, which sets `cloudflare`
 * (apps/deployer/src/deploy/core-config.ts, `clientRuntimeProfile`). An
 * App's v1 server keeps its tail, its error log's server lines, only where
 * it says `cloudflare` too (apps/core/src/apps/app.ts, GRA-919).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { wranglerDevArgs } from "../dev/core-dev.ts";
import { parseJsonc } from "../jsonc.ts";
import { smokeConfig } from "../workerd/workerd-smoke-config.ts";

const root = path.join(import.meta.dirname, "../..");
const read = (file: string): string =>
  readFileSync(path.join(root, file), "utf-8");

/**
 * The `--var NAME:value`s core's local dev server starts with: `dev:start`
 * (scripts/dev/core-dev.ts), which `dev` runs after building and migrating,
 * and the e2e stack runs on its own (playwright.config.ts).
 */
const localDevVars = (): Record<string, string> => {
  const args = wranglerDevArgs({});
  const vars: Record<string, string> = {};
  for (const [index, arg] of args.entries()) {
    const value = args[index + 1];
    if (arg === "--var" && value !== undefined) {
      const [name = "", ...rest] = value.split(":");
      vars[name] = rest.join(":");
    }
  }
  return vars;
};

describe("the runtime profile each deployment says", () => {
  it("is workerd in local dev", () => {
    expect(localDevVars().RUNTIME_PROFILE).toBe("workerd");
  });

  it("is workerd in the on-prem smoke run on plain workerd", () => {
    const config = smokeConfig({
      port: 8790,
      sandboxSocket: "/run/grasp-sandbox/supervisor.sock",
      builderSocket: "/run/grasp-sandbox/builder.sock",
      routerSecret: "s",
      capabilitySigningKey: "c",
      tokenEncryptionKey: "t",
      modules: [],
      connectModules: [],
      storage: "/tmp/storage",
      connectStorage: "/tmp/connect-storage",
      files: "/tmp/files",
    });
    const profiles = [
      ...config.matchAll(
        /name = "RUNTIME_PROFILE", text = "(?<value>[^"]*)"/gu
      ),
    ].map((match) => match.groups?.value);
    // Core's and connect's.
    expect(profiles).toStrictEqual(["workerd", "workerd"]);
  });

  // A deployed core's vars are exactly what the admin gives it, without
  // this one: apps/deployer/test/core-vars.test.ts.
  it("lets local dev run App code in core without a sandbox, and never core's wrangler.jsonc", () => {
    const { vars } = z
      .object({ vars: z.record(z.string(), z.unknown()).default({}) })
      .parse(parseJsonc(read("apps/core/wrangler.jsonc")));
    expect({
      dev: localDevVars().SANDBOX_IN_PROCESS,
      wrangler: vars.SANDBOX_IN_PROCESS,
    }).toStrictEqual({
      dev: "unbounded",
      wrangler: undefined,
    });
  });

  it("is never set in core's wrangler.jsonc, which dev and tests read", () => {
    const { vars } = z
      .object({ vars: z.record(z.string(), z.unknown()).default({}) })
      .parse(parseJsonc(read("apps/core/wrangler.jsonc")));
    expect(vars.RUNTIME_PROFILE).toBeUndefined();
  });
});
