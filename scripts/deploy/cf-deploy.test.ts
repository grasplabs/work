/**
 * The Worker configs the deploy writes over the build's output
 * (cf-deploy.ts): its own, from the checkout's wrangler.jsonc with what it
 * looked up, never the build's. A build whose configs were changed (to
 * name production's Worker from a staging build, open workers.dev, bind
 * another stage's secret or answer on another route) deploys nothing.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { builtConfigs, writeDeployConfigs } from "./cf-deploy.ts";
import { deployedWorker } from "./cf-worker.ts";
import type { DeployInputs } from "./cf-worker.ts";

const deployerText = readFileSync(
  path.join(import.meta.dirname, "../../apps/deployer/wrangler.jsonc"),
  "utf-8"
);
const version = "2.0.0-rc.5";
const built = builtConfigs(deployerText, "staging", version);

/** `value` when it's an object, else an empty one. */
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
const builtEnv = record(built.worker.env);
const builtTriggers: unknown[] = Array.isArray(built.worker.triggers)
  ? built.worker.triggers
  : [];

/** Every secret and queue the staging deployer binds, as the deploy looks them up. */
const inputs: DeployInputs = {
  SECRETS_STORE_ID: "store-1",
  ROUTER_HOSTS_ID: "hosts-1",
  STORED_SECRETS: Object.values(builtEnv)
    .flatMap((binding) =>
      typeof binding === "object" &&
      binding !== null &&
      Reflect.get(binding, "type") === "secrets-store-secret"
        ? [String(Reflect.get(binding, "secretName"))]
        : []
    )
    .join(","),
  QUEUES: "grasp-release-manifests-staging",
};

const dirs: string[] = [];

const workerFile = ".cloudflare/output/v1/workers/default/worker.config.json";
const rootFile = ".cloudflare/output/v1/config.json";

/** An app directory whose build wrote `worker` and `root`. */
const appWith = (worker: unknown, root: unknown = built.root): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "cf-deploy-"));
  dirs.push(dir);
  mkdirSync(path.join(dir, path.dirname(workerFile)), { recursive: true });
  writeFileSync(path.join(dir, workerFile), JSON.stringify(worker));
  writeFileSync(path.join(dir, rootFile), JSON.stringify(root));
  return dir;
};

const readJson = (dir: string, file: string): unknown =>
  JSON.parse(readFileSync(path.join(dir, file), "utf-8"));

describe("the Worker config a deploy writes", () => {
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is the checkout's, with what the deploy looked up, over a build that wrote what it should", () => {
    const dir = appWith(built.worker);
    writeDeployConfigs(dir, deployerText, "staging", version, inputs);
    const worker = readJson(dir, workerFile);
    expect({
      worker,
      name: record(worker).name,
      root: readJson(dir, rootFile),
    }).toStrictEqual({
      worker: deployedWorker(built.worker, inputs),
      name: "grasp-deployer-staging",
      root: {
        producer: { name: "@cloudflare/vite-plugin", version },
        buildContext: { isPreview: false, mode: "staging" },
      },
    });
  });

  it.each([
    ["names production's Worker", { name: "grasp-deployer" }],
    ["opens workers.dev", { workersDev: true }],
    [
      "binds production's token",
      {
        env: {
          ...builtEnv,
          PRODUCTION_TOKEN: {
            type: "secrets-store-secret",
            storeId: "account-secrets-store",
            secretName: "DEPLOYER_API_TOKEN",
          },
        },
      },
    ],
    [
      "answers on another route",
      {
        triggers: [
          ...builtTriggers,
          {
            type: "fetch",
            pattern: "admin.joingrasp.app/*",
            zone: "joingrasp.app",
          },
        ],
      },
    ],
  ])(
    "deploys nothing from a staging build whose config %s",
    (_what, change) => {
      const tampered = { ...built.worker, ...change };
      const dir = appWith(tampered);
      expect(() => {
        writeDeployConfigs(dir, deployerText, "staging", version, inputs);
      }).toThrow("isn't what the staging build of this checkout writes");
      expect(readJson(dir, workerFile)).toStrictEqual(tampered);
    }
  );

  it("deploys nothing from a build made for the other stage", () => {
    const production = builtConfigs(deployerText, "production", version);
    const dir = appWith(production.worker, production.root);
    expect(() => {
      writeDeployConfigs(dir, deployerText, "staging", version, inputs);
    }).toThrow("isn't what the staging build of this checkout writes");
  });
});
