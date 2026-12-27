/**
 * Builds an immutable release: core bundled into modules as it uploads
 * them (apps/core/build-steps/bundle.ts), connect exactly as `wrangler
 * deploy` would upload it (a dry run into a directory), the frontend's static
 * files, every D1 migration, and the manifest that describes it all. Nothing
 * is uploaded or deployed.
 *
 * The output directory is laid out as the release is stored in R2
 * (upload-release.ts): `blobs/modules/<sha256>`, `blobs/migrations/<sha256>`,
 * `blobs/assets/<asset hash>`, then `manifest.json`, written last and
 * checked against every blob before the build succeeds. It also holds a
 * `.grasp-release` marker: an existing `--out` is replaced only when it's
 * empty or holds one.
 *
 * The manifest names the embedder's model files (`shippedModel` of the
 * embed package) by hash, but the build doesn't carry them: they are put
 * in the releases bucket once (upload-model-files.ts), and publishing
 * checks they are there.
 *
 * Usage: vp run release:build --out <dir> [--release-id <id>]
 */
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { modelFilesOf, shippedModel } from "@grasp-os/embed/model-files";
import { MAX_RELEASE_COMMITS, shortSubject } from "@grasp-os/shared/release";
import { z } from "zod";

import {
  bundleCore,
  mainModule as coreMainModule,
} from "../../apps/core/build-steps/bundle.ts";
import { parseJsonc } from "../jsonc.ts";
import { collectAssets, collectModules, collectSqlFiles } from "./hash-lib.ts";
import type { CollectedFile } from "./hash-lib.ts";
import {
  assertReleaseDir,
  generateManifest,
  parseWranglerConfig,
  verifyRelease,
  writeRelease,
} from "./manifest-lib.ts";
import type { WorkerBuild } from "./manifest-lib.ts";

const ROOT = path.join(import.meta.dirname, "../..");

// The Workers a client account runs, in deploy order: core binds connect.
// The frontend ships as core's static assets.
const RELEASED_APPS = ["connect", "core"] as const;
const FRONTEND = "web";

const run = (command: string, args: string[], cwd = ROOT): string =>
  execFileSync(command, args, { cwd, encoding: "utf-8" }).trim();

/**
 * Runs a build beside others, printing each line as it comes, prefixed
 * with whose it is (`[core] `), so a build that fails early or hangs
 * shows where, and two builds' lines stay told apart.
 */
const runBeside = async (
  name: string,
  command: string,
  args: string[],
  cwd = ROOT
): Promise<void> => {
  const label = `${path.relative(ROOT, cwd) || "."}$ ${command} ${args.join(" ")}`;
  console.info(`[${name}] ${label}`);
  const child = spawn(command, args, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on("line", (line) => {
      console.info(`[${name}] ${line}`);
    });
  }
  // Rejects with the spawn's error, if it couldn't start.
  await once(child, "close");
  if (child.exitCode !== 0) {
    throw new Error(
      `[${name}] ${label} exited with ${String(child.exitCode ?? child.signalCode)}`
    );
  }
};

const { values: args } = parseArgs({
  options: {
    out: { type: "string" },
    "release-id": { type: "string" },
  },
});
if (args.out === undefined) {
  throw new Error("--out <dir> is required");
}
const out = path.resolve(args.out);

const commit = process.env.GITHUB_SHA ?? run("git", ["rev-parse", "HEAD"]);

/**
 * The commits on main up to `head`, newest first, each with its subject:
 * the release's own and the merges before it, as many as
 * `MAX_RELEASE_COMMITS` (first parents: each a squash merge of one pull
 * request). As many as the checkout holds: CI fetches enough history
 * (ci.yml, `release`).
 */
const commitsUpTo = (head: string) =>
  run("git", [
    "log",
    "--first-parent",
    `--max-count=${MAX_RELEASE_COMMITS}`,
    "--format=%H%x1f%s",
    head,
  ])
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [sha = "", subject = ""] = line.split("\u001F");
      return { commit: sha, subject: shortSubject(subject) };
    });

// A build's id until it's published: a timestamp, so every build is a
// release of its own. CI's publish gives it its id (`YY.MM.N`) from the
// bucket it's published to (upload-release.ts --assign-id); only the
// manifest's id changes then, never a blob.
const defaultReleaseId = (): string =>
  `dev-${Math.floor(Date.now() / 1000).toString(36)}`;

const packageJson = z.object({
  version: z.string().optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
});

const readPackageJson = (dir: string): z.infer<typeof packageJson> =>
  packageJson.parse(
    JSON.parse(readFileSync(path.join(dir, "package.json"), "utf-8"))
  );

// The installed version of every third-party runtime dependency the release
// is built from. Workspace packages have no version: the commit is theirs.
const packageVersions = (apps: readonly string[]): Record<string, string> => {
  const versions: Record<string, string> = {};
  for (const app of apps) {
    const dir = path.join(ROOT, "apps", app);
    for (const [name, spec] of Object.entries(
      readPackageJson(dir).dependencies ?? {}
    )) {
      if (spec.startsWith("workspace:")) {
        continue;
      }
      const { version } = readPackageJson(path.join(dir, "node_modules", name));
      if (version === undefined) {
        throw new Error(`${name} (a dependency of ${app}) has no version`);
      }
      versions[name] = version;
    }
  }
  return versions;
};

/** Every build's first failure, once all of them have ended. */
const allEnded = async <T>(builds: Promise<T>[]): Promise<T[]> => {
  const ended = await Promise.allSettled(builds);
  const failed = ended.find((build) => build.status === "rejected");
  if (failed !== undefined) {
    throw failed.reason;
  }
  return ended.flatMap((build) =>
    build.status === "fulfilled" ? [build.value] : []
  );
};

/**
 * Core's build beside the frontend's. Core's build adds its parts to the
 * frontend's output, which core serves (apps/core/build-steps/build-steps.ts:
 * the App compiler, the extractor and the SDK docs in `apps/web/dist`), and
 * the frontend's build empties its output when it writes. So the frontend
 * builds into a folder of its own, at the same time, and moves in once both
 * have ended: its files and core's parts share no name, and a name both wrote
 * fails the build before anything moves. Core's parts start from an empty
 * `apps/web/dist`, as they did after the frontend's build, so the release
 * carries only the compiler this build made, never one a build before left
 * there.
 */
const buildCoreBesideFrontend = async (bundleDir: string): Promise<void> => {
  const frontendDist = path.join(ROOT, "apps", FRONTEND, "dist");
  const frontendOut = path.join(bundleDir, FRONTEND);
  rmSync(frontendDist, { force: true, recursive: true });
  await allEnded([
    // The web app's `build` script (`vp build`, apps/web/package.json),
    // into its own folder: keep the two the same.
    runBeside(
      FRONTEND,
      "vp",
      ["build", "--outDir", frontendOut, "--emptyOutDir"],
      path.join(ROOT, "apps", FRONTEND)
    ),
    runBeside("core", "vp", ["run", "build"], path.join(ROOT, "apps/core")),
  ]);
  mkdirSync(frontendDist, { recursive: true });
  const files = readdirSync(frontendOut);
  const both = files.filter((file) =>
    existsSync(path.join(frontendDist, file))
  );
  if (both.length > 0) {
    throw new Error(
      `both the frontend and core wrote ${both.join(", ")} into apps/web/dist`
    );
  }
  for (const file of files) {
    renameSync(path.join(frontendOut, file), path.join(frontendDist, file));
  }
};

const buildWorker = async (
  app: string,
  bundleDir: string
): Promise<WorkerBuild> => {
  const dir = path.join(ROOT, "apps", app);
  const configFile = path.join(dir, "wrangler.jsonc");
  const config = parseWranglerConfig(
    path.relative(ROOT, configFile),
    parseJsonc(readFileSync(configFile, "utf-8"))
  );
  // Each app's own build step; core's with the frontend's.
  await (app === "core"
    ? buildCoreBesideFrontend(bundleDir)
    : runBeside(app, "vp", ["run", "build"], dir));
  const outDir = path.join(bundleDir, app);
  if (app === "core") {
    // Split into modules, which Wrangler doesn't bundle
    // (apps/core/build-steps/bundle.ts).
    console.info(`[${app}] bundling into modules`);
    await bundleCore(outDir);
  } else {
    await runBeside(
      app,
      "wrangler",
      ["deploy", "--dry-run", "--outdir", outDir],
      dir
    );
  }
  return {
    key: app,
    config,
    ...(await collectModules(outDir, {
      // Wrangler names a Worker's bundle after its entry.
      mainModule:
        app === "core" ? coreMainModule : `${path.parse(config.main).name}.js`,
      sourceMaps: config.upload_source_maps,
    })),
    d1Migrations: Object.fromEntries(
      await Promise.all(
        config.d1_databases.map(
          async (database): Promise<[string, CollectedFile[]]> => [
            database.binding,
            await collectSqlFiles(path.join(dir, database.migrations_dir)),
          ]
        )
      )
    ),
    ...(config.assets
      ? {
          assets: await collectAssets(path.join(dir, config.assets.directory)),
        }
      : {}),
  };
};

const releaseId = args["release-id"] ?? defaultReleaseId();
const wranglerVersion = readPackageJson(
  path.join(ROOT, "node_modules/wrangler")
).version;
if (wranglerVersion === undefined) {
  throw new Error("wrangler has no version");
}
console.info(`Building release ${releaseId} from ${commit}`);
// Refuses a mistyped --out before minutes of building, not after. Only a
// check: an earlier release in it stays until this one is built.
assertReleaseDir(out);

// Collecting reads every bundle into memory, so the dry-run output can go.
// The Workers build at once, each on its own CPUs: one after another, with
// the frontend, they took 80 to 100 s of the release job (November 2026).
// Core's builds beside the frontend's (`buildCoreBesideFrontend`): after
// it, core's steps waited 36 s more (December 2026). Every build ends
// before the bundles go and the first failure is thrown: none is left
// running, still writing into them or printing, behind a failed one.
const buildWorkers = async (): Promise<WorkerBuild[]> => {
  // The same directory every build, not a fresh temporary one: Wrangler
  // writes a source map's `sourceRoot` as the directory it bundles into, so
  // a fresh name made the source map, and so the bundle, of a Worker whose
  // code didn't change differ from the release before. The admin uploads a
  // Worker again only when what it sends changed (apps/admin's
  // src/deploy/upload.ts, `uploadFingerprint`). Inside the checkout, so
  // builds in other checkouts never share it; one build at a time in a
  // checkout, as CI runs it.
  const bundleDir = path.join(ROOT, "node_modules/.cache/grasp-os-release");
  rmSync(bundleDir, { force: true, recursive: true });
  try {
    return await allEnded(
      RELEASED_APPS.map(async (app) => await buildWorker(app, bundleDir))
    );
  } finally {
    rmSync(bundleDir, { force: true, recursive: true });
  }
};
const workers = await buildWorkers();

const modelFiles = modelFilesOf(shippedModel).map(
  ({ which, sha256, size }) => ({
    name: `${shippedModel.name}/${which}`,
    sha256,
    size,
  })
);

const manifest = generateManifest(
  {
    releaseId,
    commit,
    createdAt: new Date().toISOString(),
    notes: run("git", ["log", "-1", "--format=%s", commit]),
    commits: commitsUpTo(commit),
    wranglerVersion,
    packages: packageVersions([...RELEASED_APPS, FRONTEND]),
    modelFiles,
  },
  workers
);
writeRelease(out, manifest, workers);
await verifyRelease(out);

const moduleCount = workers.reduce((n, w) => n + w.modules.length, 0);
console.info(
  `Release ${releaseId}: ${workers.length} Workers, ${moduleCount} modules, ${Object.keys(manifest.assets).length} assets, verified, in ${out}`
);
