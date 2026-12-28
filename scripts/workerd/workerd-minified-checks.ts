/**
 * Checks that minifying core changes nothing it does, on bundles minified
 * as core's is (apps/core/build-steps/bundle.ts: `minify` and `keep_names`,
 * read from apps/core/wrangler.jsonc), run by `workerd test` on core's own
 * compatibility date and flags. The on-prem smoke run (workerd-smoke.ts) runs
 * it on the bundle it serves.
 *
 * - Names: core reads class names at run time (src/audit/staff-audit.ts names
 *   a staff audit entry's surface after its target's class), and so do its
 *   libraries. A worker imports core's shipped bundle, and its test fails
 *   naming every class or function core exports under a name other than
 *   its own: minifying without `keep_names` renames them all.
 * - A staff view's audit: a minified bundle renames every parameter, so
 *   the names a staff view is audited by come from their source
 *   (apps/core/typegen/generate-rpc-params.ts).
 *   apps/core/build-steps/minified-staff-audit.ts, bundled as core is, calls
 *   a real target's method and fails unless the view would be audited under
 *   its target's surface with the ID its parameter is named for.
 * - Every class: a worker binds every Durable Object class core's
 *   wrangler.jsonc binds, as the bundle exports it, and wakes one object of
 *   each on plain workerd, where each loads its own code as its first
 *   object is made (apps/core/src/platform/lazy-object.ts). Its test fails
 *   naming every class whose object didn't come up, with what it answered: a
 *   class whose code fails to load, or that waits for ever as it loads.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  bundleCore,
  coreBundling,
  isChunk,
} from "../../apps/core/build-steps/bundle.ts";
import { coreWranglerConfig } from "./workerd-smoke-config.ts";

const coreDir = path.dirname(coreWranglerConfig);

/** Core's date and flags, which its bundle runs on. */
const bundling = coreBundling();

/**
 * The modules core's bundle (apps/core/build-steps/bundle.ts) writes beside
 * its index.js in `dir`, as capnp module entries: its chunks, text (its
 * migrations, skills and the App kit's changelog) and WebAssembly
 * (oxc-parse.wasm, by the name Wrangler would give it), as core's rules make
 * them.
 */
export const bundledModules = (dir: string): string[] =>
  readdirSync(dir).flatMap((file) => {
    if (isChunk(file)) {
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
 * A test that wakes one object of each of `bindings` and calls a method
 * none has: each that answers so loaded its class and made its object,
 * within a deadline.
 */
const objectsTest = (
  bindings: readonly string[]
): string => `export * from "./index.js";

const bindings = ${JSON.stringify(bindings)};
/** How long one object may take to come up. */
const deadlineMs = 10_000;

export default {
  async test(_controller, env) {
    const failed = [];
    await Promise.all(
      bindings.map(async (binding) => {
        const answer = await Promise.race([
          env[binding].getByName("minified-check").noSuchMethod().then(
            () => "answered a method it doesn't have",
            (error) => String(error?.message ?? error)
          ),
          new Promise((resolve) => setTimeout(() => resolve("no answer in time"), deadlineMs)),
        ]);
        if (!answer.includes("does not implement the method")) {
          failed.push(\`\${binding}: \${answer}\`);
        }
      })
    );
    if (failed.length > 0) {
      throw new Error(\`core's bundle has objects that don't come up: \${failed.join("; ")}\`);
    }
  },
};
`;

/**
 * apps/core/build-steps/minified-staff-audit.ts bundled into `out`/bundle as
 * core is bundled (apps/core/build-steps/bundle.ts), with its settings.
 */
const bundleStaffAuditCheck = async (out: string): Promise<void> => {
  mkdirSync(out);
  await bundleCore(path.join(out, "bundle"), {
    entry: path.join(coreDir, "build-steps/minified-staff-audit.ts"),
  });
};

/**
 * Runs both checks: the names one on core's bundle in `out` (the
 * one the smoke run serves), the staff audit one on a bundle of its own,
 * built under `out`. Throws when either fails.
 */
export const checkMinified = async (out: string): Promise<void> => {
  writeFileSync(path.join(out, "names.test.js"), namesTest);
  const objects = bundling.durable_objects.bindings;
  writeFileSync(
    path.join(out, "objects.test.js"),
    objectsTest(objects.map(({ name }) => name))
  );
  mkdirSync(path.join(out, "objects-storage"), { recursive: true });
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
    (name = "objects", worker = .objects),
    (name = "objects-storage", disk = (path = "${path.join(out, "objects-storage")}", writable = true)),
  ],
);

const names :Workerd.Worker = ${worker([
      `(name = "names.test.js", esModule = embed "names.test.js")`,
      `(name = "index.js", esModule = embed "index.js")`,
      ...bundledModules(out),
    ])};

const objects :Workerd.Worker = (
  modules = [${[
    `(name = "objects.test.js", esModule = embed "objects.test.js")`,
    `(name = "index.js", esModule = embed "index.js")`,
    ...bundledModules(out),
  ].join(", ")}],
  compatibilityDate = "${bundling.compatibility_date}",
  compatibilityFlags = ${JSON.stringify(bundling.compatibility_flags)},
  durableObjectNamespaces = [${objects
    .map(
      ({ class_name: name }) =>
        `(className = "${name}", uniqueKey = "${name}", enableSql = true)`
    )
    .join(", ")}],
  durableObjectStorage = (localDisk = "objects-storage"),
  bindings = [${[
    ...objects.map(
      ({ name, class_name: className }) =>
        `(name = "${name}", durableObjectNamespace = "${className}")`
    ),
    `(name = "DURABLE_OBJECT_JURISDICTION", text = "none")`,
  ].join(", ")}],
);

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
