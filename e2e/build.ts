/**
 * Builds the e2e stack once, for CI's parts to start
 * (`GRASP_E2E_PREBUILT=true`, playwright.config.ts): the release, built as
 * main builds it to publish (`release:build`,
 * scripts/release/build-release.ts, into `releaseDir`), core's modules as
 * that release ships them, with the Wrangler config that runs them
 * without bundling (`coreBundleDir`), and the stack's empty state with
 * every migration applied (`dev:migrate`, e2e/stack.ts's
 * `migratedStateDir`), which each stack starts from a copy of. Applying
 * them took about 12 s of each part's start (November 2026).
 *
 *   vp run e2e:build
 *
 * So the journeys run on the bytes a release ships: the frontend's static
 * files, the App compiler, the extractor and the SDK docs among them (an
 * App's chat reads the docs, e2e/app-built.e2e.ts), which the build
 * leaves in apps/web/dist, and core's bundle, minified and bundled as
 * Cloudflare gets it. Wrangler dev bundling core itself built it with
 * `NODE_ENV` development and wrapped it in middleware of its own. Connect
 * runs from its source, with Linear's fake beside it in its isolate
 * (e2e/connect-entry.ts), which no release carries; the release build
 * leaves its connectors built (apps/connect/dist). In the merge queue CI
 * keeps what the release ships (scripts/release/release-digest.ts,
 * e2e-build in ci.yml), and main publishes its own build of the commit
 * only if it ships the same.
 *
 * The release builds beside the migrations; the release build runs its
 * own builds at once (build-release.ts).
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { parseJsonc } from "../scripts/jsonc.ts";
import {
  verifyRelease,
  writeWorkerModules,
} from "../scripts/release/manifest-lib.ts";
import {
  connectConfig,
  coreBundleDir,
  coreConfig,
  migratedStateDir,
  releaseDir,
} from "./stack.ts";

const root = path.join(import.meta.dirname, "..");
const coreDir = path.join(root, "apps/core");

/** Core's npm scripts, which say how each part is built. */
const coreScripts = z
  .object({ scripts: z.record(z.string(), z.string()) })
  .parse(
    JSON.parse(readFileSync(path.join(coreDir, "package.json"), "utf-8"))
  ).scripts;

/** Runs `command` in core's folder through the shell, as its scripts run. */
const run = async (
  command: string,
  env: Record<string, string> = {}
): Promise<void> => {
  const child = spawn(command, {
    cwd: coreDir,
    shell: true,
    stdio: "inherit",
    env: {
      ...process.env,
      // The workspace's binaries, core's first, as its scripts find them.
      PATH: [
        path.join(coreDir, "node_modules/.bin"),
        path.join(root, "node_modules/.bin"),
        process.env.PATH ?? "",
      ].join(path.delimiter),
      ...env,
    },
  });
  const [code] = z
    .tuple([z.number().nullable()])
    .rest(z.unknown())
    .parse(await once(child, "exit"));
  if (code !== 0) {
    throw new Error(`${command} exited with ${code ?? "a signal"}`);
  }
};

/** The steps of one of core's scripts, as it runs them one after another. */
const stepsOf = (script: string): string[] => {
  const command = coreScripts[script];
  if (command === undefined) {
    throw new Error(`apps/core/package.json has no ${script} script`);
  }
  return command.split("&&").map((step) => step.trim());
};

/** `to` from core's folder, so no checkout's path goes into a shell command. */
const fromCore = (to: string): string => path.relative(coreDir, to);

/** `to` from the core bundle's config, where Wrangler reads its paths from. */
const fromBundle = (to: string): string => path.relative(coreBundleDir, to);

/**
 * Core's Wrangler config, the release's modules as its Worker: its own
 * (apps/core/wrangler.jsonc), with `main` the bundle's entry, nothing to
 * bundle, and every other module found beside it: its chunks, and the
 * modules of core's rules, which
 * Wrangler's own defaults (`.sql`, `.wasm`) don't then name a second time.
 * Paths relative to the config, so a part's checkout may be anywhere.
 */
const bundleConfig = (mainModule: string): Record<string, unknown> => {
  // SAFETY: core's own config, an object.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const config = parseJsonc(
    readFileSync(path.join(coreDir, "wrangler.jsonc"), "utf-8")
  ) as Record<string, unknown> & {
    rules: Record<string, unknown>[];
    assets: { directory: string };
    d1_databases: { migrations_dir: string }[];
  };
  return {
    ...config,
    $schema: undefined,
    main: mainModule,
    no_bundle: true,
    find_additional_modules: true,
    base_dir: ".",
    rules: [
      // The chunks `main` imports (apps/core/build-steps/bundle.ts).
      { type: "ESModule", globs: ["**/*.js"], fallthrough: false },
      ...config.rules.map((rule) => ({ ...rule, fallthrough: false })),
    ],
    assets: {
      ...config.assets,
      directory: fromBundle(path.join(coreDir, config.assets.directory)),
    },
    d1_databases: config.d1_databases.map((database) => ({
      ...database,
      migrations_dir: fromBundle(path.join(coreDir, database.migrations_dir)),
    })),
  };
};

if (import.meta.main) {
  for (const dir of [migratedStateDir, releaseDir, coreBundleDir]) {
    rmSync(dir, { recursive: true, force: true });
  }
  // From core's folder, as every step of core's scripts runs.
  await run("node ../../e2e/connect-config.ts");
  await Promise.all([
    // main's command (ci.yml's release job), from the repo's root.
    run(
      `vp -C ${fromCore(root)} run release:build --out ${path.relative(root, releaseDir)}`
    ),
    run(stepsOf("dev:migrate").join(" && "), {
      DEV_PERSIST_TO: migratedStateDir,
      CONNECT_WRANGLER_CONFIG: connectConfig,
    }),
  ]);
  const release = await verifyRelease(releaseDir);
  writeWorkerModules(release, "core", coreBundleDir);
  const { mainModule } = release.manifest.workers.core ?? {};
  if (mainModule === undefined) {
    throw new Error("the release has no core");
  }
  writeFileSync(
    coreConfig,
    `${JSON.stringify(bundleConfig(mainModule), null, 2)}\n`
  );
}
