/**
 * Deploys the admin's or the deployer's Worker in the current directory:
 * the code and static files its build wrote (`.cloudflare/output`, built
 * for the stage by `vp build --mode <stage>` in a job without secrets, and
 * taken in by scripts/platform-artifact.ts), with the Worker's config the
 * deploy's own: from the checkout's wrangler.jsonc (`cfWorker`), with what
 * only the deploy can look up filled in from the environment
 * (`deployedWorker`, ./cf-worker.ts): SECRETS_STORE_ID and STORED_SECRETS,
 * and for the deployer ROUTER_HOSTS_ID, QUEUES and the alert mail's
 * ALERTS_MAIL_FROM and ALERTS_MAIL_TO.
 *
 * Nothing of the build's config is deployed: the build ran the
 * dependencies' code, and staging and production share one account and
 * one Secrets Store, so a config it wrote could name production's Worker
 * or bind production's secrets. The build's config is read only to see
 * that it is the one the build should have written: when cf's Vite plugin
 * changes what it writes, or something changed what the build wrote, the
 * deploy stops before anything is deployed.
 *
 * `--mode <stage>` names the stage, which must be the build's; the rest of
 * the arguments go to `cf deploy --prebuilt`, such as `--message` or
 * `--dry-run`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { cfWorker, deployedWorker } from "./cf-worker.ts";
import type { DeployInputs } from "./cf-worker.ts";

type Json = Record<string, unknown>;

/** The build's output, its config and its one Worker's (Build Output Specification v1). */
const rootConfigPath = ".cloudflare/output/v1/config.json";
const workerConfigPath =
  ".cloudflare/output/v1/workers/default/worker.config.json";

/** The Vite plugin's manifest for a bundle whose entry is `index.js`. */
const manifest = { type: "partial", mainModule: "index.js", modules: {} };

/** `value` with its keys in order, at every depth, so two that say the same print the same. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  return typeof value === "object" && value !== null
    ? Object.fromEntries(
        Object.entries(value)
          .toSorted(([a], [b]) => a.localeCompare(b))
          .map(([key, each]) => [key, canonical(each)])
      )
    : value;
};

const sameJson = (a: unknown, b: unknown): boolean =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** The configs the build should have written in `stage`, from `wranglerText` and the plugin's `version`. */
export const builtConfigs = (
  wranglerText: string,
  stage: "production" | "staging",
  version: string
): { root: Json; worker: Json } => {
  const { entrypoint: _entrypoint, ...worker } = cfWorker(wranglerText, stage);
  return {
    root: {
      producer: { name: "@cloudflare/vite-plugin", version },
      buildContext: { isPreview: false, mode: stage },
    },
    worker: structuredClone({ ...worker, manifest }),
  };
};

/**
 * Writes the deploy's configs into the build's output in `dir` (an app's
 * directory) for `stage`: the Worker's from `wranglerText` with `inputs`
 * filled in, never the build's. Stops, writing nothing, when the build's
 * configs aren't the ones it should have written.
 */
export const writeDeployConfigs = (
  dir: string,
  wranglerText: string,
  stage: "production" | "staging",
  version: string,
  inputs: DeployInputs
): void => {
  const expected = builtConfigs(wranglerText, stage, version);
  const read = (file: string): unknown =>
    JSON.parse(readFileSync(path.join(dir, file), "utf-8"));
  for (const [file, config] of [
    [rootConfigPath, expected.root],
    [workerConfigPath, expected.worker],
  ] as const) {
    if (!sameJson(read(file), config)) {
      throw new Error(
        `${path.join(dir, file)} isn't what the ${stage} build of this checkout writes, so nothing is deployed: either cf's Vite plugin now writes another config (make builtConfigs in scripts/cf-deploy.ts write the same), or the build's output was changed`
      );
    }
  }
  writeFileSync(
    path.join(dir, workerConfigPath),
    JSON.stringify(deployedWorker(expected.worker, inputs))
  );
  writeFileSync(path.join(dir, rootConfigPath), JSON.stringify(expected.root));
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  const modeAt = args.indexOf("--mode");
  const stage = args[modeAt + 1];
  if (modeAt === -1 || (stage !== "staging" && stage !== "production")) {
    throw new Error("--mode names staging or production");
  }
  const plugin: unknown = JSON.parse(
    readFileSync("node_modules/@cloudflare/vite-plugin/package.json", "utf-8")
  );
  const version: unknown =
    typeof plugin === "object" && plugin !== null
      ? Reflect.get(plugin, "version")
      : undefined;
  const { env } = process;
  writeDeployConfigs(
    ".",
    readFileSync("wrangler.jsonc", "utf-8"),
    stage,
    String(version),
    {
      SECRETS_STORE_ID: env.SECRETS_STORE_ID,
      ROUTER_HOSTS_ID: env.ROUTER_HOSTS_ID,
      STORED_SECRETS: env.STORED_SECRETS,
      QUEUES: env.QUEUES,
      ALERTS_MAIL_FROM: env.ALERTS_MAIL_FROM,
      ALERTS_MAIL_TO: env.ALERTS_MAIL_TO,
    }
  );
  execFileSync("cf", ["deploy", "--prebuilt", ...args], { stdio: "inherit" });
}
