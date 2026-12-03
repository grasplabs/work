/**
 * Checks that minifying core changes nothing it does, on bundles minified
 * as core's is (apps/core/bundle.ts: `minify` and `keep_names`, read from
 * apps/core/wrangler.jsonc), run by `workerd test` on core's own
 * compatibility date and flags. The on-prem smoke run (workerd-smoke.ts)
 * runs it on the bundle it serves.
 *
 * - Names: core reads class names at run time (src/staff-audit.ts names a
 *   staff audit entry's surface after its target's class), and so do its
 *   libraries. A worker imports core's shipped bundle, and its test fails
 *   naming every class or function core exports under a name other than
 *   its own: minifying without `keep_names` renames them all.
 * - A staff view's audit: a minified bundle renames every parameter, so
 *   the names a staff view is audited by come from their source
 *   (apps/core/build-rpc-params.ts). apps/core/minified-staff-audit.ts,
 *   bundled as core is, calls a real target's method and fails unless the
 *   view would be audited under its target's surface with the ID its
 *   parameter is named for.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { bundleCore, coreBundling } from "../apps/core/bundle.ts";
import { coreWranglerConfig } from "./workerd-smoke-config.ts";

const coreDir = path.dirname(coreWranglerConfig);

/** Core's date and flags, which its bundle runs on. */
const bundling = coreBundling();

/**
 * The modules core's bundle (apps/core/bundle.ts) writes beside its
 * index.js in `dir`, as capnp module entries: its chunks, text (its
 * migrations, skills and the App kit's changelog) and WebAssembly
 * (oxc-parse.wasm, by the name Wrangler would give it), as core's rules
 * make them.
 */
export const bundledModules = (dir: string): string[] =>
  readdirSync(dir).flatMap((file) => {
    if (/^chunk-[\w-]+\.js$/u.test(file)) {
      return [`(name = "${file}", esModule = embed "${file}")`];
    }
    if (/(?:\.sql|SKILL\.md|CHANGELOG\.md)$/u.test(file)) {
      return [`(name = "${file}", text = embed "${file}")`];
    }
    return file.endsWith(".wasm")
      ? [`(name = "${file}", wasm = embed "${file}")`]
      : [];
  });

/** A capnp worker of `modules`, the first its main, on core's date and flags. */
const worker = (modules: readonly string[]): string => `(
  modules = [${modules.join(", ")}],
  compatibilityDate = "${bundling.compatibility_date}",
  compatibilityFlags = ${JSON.stringify(bundling.compatibility_flags)},
)`;

const namesTest = `import * as core from "./index.js";

export default {
  test() {
    const renamed = Object.entries(core)
      .filter(([name, value]) => typeof value === "function" && value.name !== name)
      .map(([name, value]) => \`\${name} (named \${value.name})\`);
    if (renamed.length > 0) {
      throw new Error(\`core's bundle renamed what it exports: \${renamed.join(", ")}\`);
    }
  },
};
`;

/**
 * apps/core/minified-staff-audit.ts bundled into `out`/bundle as core is
 * bundled (apps/core/bundle.ts), with its settings.
 */
const bundleStaffAuditCheck = async (out: string): Promise<void> => {
  mkdirSync(out);
  await bundleCore(path.join(out, "bundle"), {
    entry: path.join(coreDir, "minified-staff-audit.ts"),
  });
};

/**
 * Runs both checks: the names one on core's bundle in `out` (the
 * one the smoke run serves), the staff audit one on a bundle of its own,
 * built under `out`. Throws when either fails.
 */
export const checkMinified = async (out: string): Promise<void> => {
  writeFileSync(path.join(out, "names.test.js"), namesTest);
  await bundleStaffAuditCheck(path.join(out, "staff-audit-check"));
  const auditDir = path.join(out, "staff-audit-check", "bundle");
  const capnp = path.join(out, "minified-checks.capnp");
  writeFileSync(
    capnp,
    `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "names", worker = .names),
    (name = "staff-audit", worker = .staffAudit),
  ],
);

const names :Workerd.Worker = ${worker([
      `(name = "names.test.js", esModule = embed "names.test.js")`,
      `(name = "index.js", esModule = embed "index.js")`,
      ...bundledModules(out),
    ])};

const staffAudit :Workerd.Worker = ${worker([
      `(name = "index.js", esModule = embed "staff-audit-check/bundle/index.js")`,
      ...bundledModules(auditDir).map((entry) =>
        entry.replace(/embed "/u, 'embed "staff-audit-check/bundle/')
      ),
    ])};
`
  );
  execFileSync("workerd", ["test", capnp], { stdio: "inherit" });
};
