import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { parseJsonc } from "../../scripts/wrangler-config-rules.ts";
import { bundleCore } from "./bundle.ts";

// A local stack's own code in core: its routes under `/api/dev/`
// (src/onboarding/dev-reset.ts, which src/routes.ts imports), the
// router-secret check let off for this machine (src/router-secret.ts's
// `isLocalDevRequest`), and the onboarding store's shortcuts
// (src/onboarding/store.ts): whoever is signed in reaches the dev
// interview, no call has a rate limit, and the onboarding and today's
// voice start over. Each sits
// behind the build-time `import.meta.env.DEV` (src/env.d.ts), so a release
// holds none of it: no route, no handler, no read of the runtime flag
// `DEV_SKIP_ROUTER_SECRET`, and no variable set on a deployment can switch
// one on. The ways that fails, tried here: a route registered, or a module
// imported, outside that branch, which keeps its code in the bundle
// however unreachable; a shortcut read outside it; or core's wrangler.jsonc
// bundling a release as a development build. Core's own entry is bundled
// with core's own settings (define, minify, keep_names) as a release
// bundles it, into modules (bundle.ts), and once as `vp run dev` bundles
// it, by Wrangler itself, which holds them all, so a needle that was never
// there can't pass for one that was dropped.

const here = import.meta.dirname;
const wrangler = path.join(here, "node_modules/wrangler/bin/wrangler.js");
/**
 * How long the two bundles may take together: each bundles the whole of
 * core, one by a cold Wrangler CLI, several seconds on a busy CI shard.
 */
const bundlingTimeout = 120_000;

/**
 * What a local stack's code leaves in a bundle: its routes' paths, its
 * handlers' and its check's names (which `keep_names` keeps), the person
 * the store's interview link falls back on, and the flag every shortcut
 * reads.
 */
const devNeedles = [
  "/api/dev/",
  "devRoutes",
  "devResetResponse",
  "devInterviewResponse",
  "devVoiceBudgetResponse",
  "isLocalPost",
  "isLocalDevRequest",
  "noor@acme.test",
  "femke@hofstra.test",
  "simulateTeammateReply",
  "DEV_SKIP_ROUTER_SECRET",
] as const;

/**
 * The names a permission may never take (@grasp-os/shared/permissions),
 * which list the flag's name as data: no read of it.
 */
const reservedNames = "packages/shared/src/permissions.ts";

/** Runs Wrangler with `args` to its end, failing with its output if it fails. */
const wranglerRun = async (args: string[]): Promise<void> => {
  const child = spawn(process.execPath, [wrangler, ...args], {
    cwd: here,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
  });
  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, "close"),
  ]);
  if (child.exitCode !== 0) {
    throw new Error(`${stdout}${stderr}`);
  }
};

/** Core's wrangler.jsonc, as a release bundles it. */
const coreConfig = (): Record<string, unknown> => {
  const config = parseJsonc(
    readFileSync(path.join(here, "wrangler.jsonc"), "utf-8")
  );
  if (typeof config !== "object" || config === null) {
    throw new TypeError("core's wrangler.jsonc is not an object");
  }
  return Object.fromEntries(Object.entries(config));
};

/** The settings of core's config that shape the bundle's code. */
const bundling = [
  "compatibility_date",
  "compatibility_flags",
  "rules",
  "minify",
  "keep_names",
  "define",
  "upload_source_maps",
];

describe("a local stack's code, bundled as core ships", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "dev-shortcuts-bundle-"));

  /**
   * What core's build steps and the compiler's write into their dist/,
   * which this project (in Node, with nothing built) doesn't have: data,
   * no part of what is tried here.
   */
  const builtModule = path.join(dir, "built.js");
  writeFileSync(
    builtModule,
    'export const version = "dev-shortcuts";\nexport default "";\n'
  );
  const built = [
    "#version",
    "#blueprints",
    "#blueprints-digest",
    "#agent-docs",
    "#seal-code",
    "#frame-bootstrap",
  ];

  const alias = Object.fromEntries(built.map((key) => [key, builtModule]));

  /** Core bundled into `<dir>/release/out`, as a release bundles it. */
  const releaseBundle = async (): Promise<void> => {
    await bundleCore(path.join(dir, "release", "out"), { alias });
  };

  /** Core bundled into `<dir>/dev/out`, as `vp run dev` bundles it. */
  const devBundle = async (): Promise<void> => {
    const name = "dev";
    const config = coreConfig();
    writeFileSync(
      path.join(dir, `${name}.jsonc`),
      JSON.stringify({
        ...Object.fromEntries(bundling.map((key) => [key, config[key]])),
        main: path.join(here, String(config.main)),
        name: "dev-shortcuts-bundle",
        alias,
      })
    );
    await wranglerRun([
      "deploy",
      "--dry-run",
      "--outdir",
      path.join(dir, name, "out"),
      "--config",
      path.join(dir, `${name}.jsonc`),
      "--define",
      "import.meta.env.DEV:true",
    ]);
  };

  /**
   * Where each needle sits in the bundle `name`, in any of its modules: the
   * source files, by each module's source map, of every place it is
   * found, but the reserved names'.
   */
  const needlesIn = (name: string): Record<string, string[]> => {
    const out = path.join(dir, name, "out");
    const root = path.join(here, "../..");
    const modules = readdirSync(out)
      .filter((file) => file.endsWith(".js"))
      .map((file) => {
        const map = new TraceMap(
          readFileSync(path.join(out, `${file}.map`), "utf-8")
        );
        return {
          lines: readFileSync(path.join(out, file), "utf-8").split("\n"),
          sourceAt: (line: number, column: number): string => {
            const { source } = originalPositionFor(map, { line, column });
            return source === null
              ? "(no source)"
              : path
                  .relative(root, path.resolve(out, source))
                  .split(path.sep)
                  .join("/");
          },
        };
      });
    return Object.fromEntries(
      devNeedles.map((needle) => {
        const sources = new Set<string>();
        for (const { lines, sourceAt } of modules) {
          for (const [index, line] of lines.entries()) {
            let column = line.indexOf(needle);
            while (column !== -1) {
              sources.add(sourceAt(index + 1, column));
              column = line.indexOf(needle, column + 1);
            }
          }
        }
        sources.delete(reservedNames);
        return [needle, [...sources].toSorted()];
      })
    );
  };

  beforeAll(async () => {
    const results = await Promise.allSettled([releaseBundle(), devBundle()]);
    const failed = results.find(({ status }) => status === "rejected");
    if (failed?.status === "rejected") {
      throw failed.reason;
    }
  }, bundlingTimeout);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("is absent from a release, and present in a local stack's build", () => {
    const local = needlesIn("dev");
    expect({
      release: needlesIn("release"),
      local: devNeedles.filter((needle) => local[needle]?.length === 0),
    }).toStrictEqual({
      release: Object.fromEntries(devNeedles.map((needle) => [needle, []])),
      local: [],
    });
  });
});
