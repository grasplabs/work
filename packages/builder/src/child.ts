/**
 * A process of a build (run.ts starts it, as the user its task is for,
 * and bounds its time and memory), doing its task (task.ts) and printing
 * one line of JSON: what it did, or why it can't, a refusal or, for what
 * may pass (the disk, the registry), unavailable.
 *
 * - `store`: the lock's versions fetched and unpacked, and the lock laid
 *   out (store.ts), as the store's user.
 * - `bundle`: one Rolldown build, as the build's user, of the entries an
 *   App takes of a lock laid out by the store, each built down to the
 *   names the App takes of it, the code they share split into chunks,
 *   written to `outDir`; or the names an entry turned out not to export,
 *   to build again without.
 * - `types`: the lock's types object (types.ts), written to `outFile`.
 *
 * Each entry starts from a module standing in for it that imports it and
 * re-exports the names the App takes (`entryModuleOf`), so Rolldown's own
 * tree shaking cuts the entry down; one taken whole is the entry itself,
 * or for a CommonJS one, its namespace as `"*"`.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { text as textFrom } from "node:stream/consumers";

import {
  entryLoads,
  kitPeers,
  packageFileName,
  wholeEntry,
} from "@grasp-os/shared/packages";
import { build } from "rolldown";
import type { Plugin } from "rolldown";
import { esmExternalRequirePlugin } from "rolldown/plugins";
import { parseSync } from "rolldown/utils";

import { graspPlugin } from "./plugin.ts";
import { conditionsOf } from "./settings.ts";
import { isSystemError, StoreError, storeAt } from "./store.ts";
import { childTaskSchema } from "./task.ts";
import type { ChildAnswer, ChildTask } from "./task.ts";
import { packageTypes } from "./types.ts";

/** The id of the module standing in for entry `entry`. */
const entryPrefix = "\0grasp-entry:";

const quoted = (text: string): string => JSON.stringify(text);

/** The module standing in for `entry`, taking `names` of it (CommonJS or not). */
const entryModuleOf = (
  entry: string,
  names: readonly string[],
  commonJs: boolean
): string => {
  const named = names.filter(
    (name) => name !== wholeEntry && name !== entryLoads
  );
  return [
    `import ${quoted(entry)};`,
    ...(named.length > 0
      ? [
          `export { ${named.map((name) => `${quoted(name)} as ${quoted(name)}`).join(", ")} } from ${quoted(entry)};`,
        ]
      : []),
    ...(names.includes(wholeEntry) && commonJs
      ? [`export * as ${quoted(wholeEntry)} from ${quoted(entry)};`]
      : []),
  ].join("\n");
};

/** `value[key]` where `value` is an object, else undefined. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

/**
 * Whether module `file` is CommonJS, as Rolldown tells (its
 * `ModuleInfo.inputFormat`): by its extension, then the nearest
 * package.json's `type`, then whether it has `import` or `export`
 * statements. A JSON file is an ES module's default export.
 */
const isCommonJs = (file: string): boolean => {
  if (/\.(?:cjs|cts)$/u.test(file)) {
    return true;
  }
  if (/\.(?:mjs|mts|json)$/u.test(file)) {
    return false;
  }
  for (
    let dir = path.dirname(file);
    dir !== path.dirname(dir);
    dir = path.dirname(dir)
  ) {
    const manifest = path.join(dir, "package.json");
    if (existsSync(manifest)) {
      const parsed: unknown = JSON.parse(readFileSync(manifest, "utf-8"));
      if (field(parsed, "type") === "module") {
        return false;
      }
      break;
    }
  }
  return !parseSync(file, readFileSync(file, "utf-8")).module.hasModuleSyntax;
};

/** `value[key]` where it is a string, else "". */
const textOf = (value: unknown, key: string): string => {
  const text = field(value, key);
  return typeof text === "string" ? text : "";
};

/** Rolldown's text with its colours taken out. */
const plain = (text: string): string =>
  // oxlint-disable-next-line no-control-regex -- the escape that starts each colour
  text.replaceAll(/\u001B\[[0-9;]*m/gu, "");

const bundle = async (
  task: Extract<ChildTask, { mode: "bundle" }>
): Promise<ChildAnswer> => {
  const refusals: string[] = [];
  const commonJs = new Set<string>();
  const taken = new Map(task.entries);
  const importer = path.join(task.appDir, "app.js");
  const entries: Plugin = {
    name: "grasp-entries",
    resolveId: {
      order: "pre",
      async handler(source) {
        if (!source.startsWith(entryPrefix)) {
          return null;
        }
        const entry = source.slice(entryPrefix.length);
        const resolved = await this.resolve(entry, importer, {
          kind: "import-statement",
          skipSelf: true,
        });
        if (resolved === null) {
          return this.error(
            `${entry} can't be found among the App's packages.`
          );
        }
        const commonJsEntry =
          !resolved.id.startsWith("\0") && isCommonJs(resolved.id);
        if (commonJsEntry) {
          commonJs.add(entry);
        }
        // Taken whole, an ES module is its own entry: its namespace is the entry's.
        return (taken.get(entry) ?? []).includes(wholeEntry) && !commonJsEntry
          ? resolved
          : { id: source, moduleSideEffects: true };
      },
    },
    load(id) {
      if (!id.startsWith(entryPrefix)) {
        return null;
      }
      const entry = id.slice(entryPrefix.length);
      return entryModuleOf(entry, taken.get(entry) ?? [], commonJs.has(entry));
    },
  };
  try {
    await build({
      input: Object.fromEntries(
        task.entries.map(([entry]) => [
          packageFileName(entry).slice(0, -".js".length),
          `${entryPrefix}${entry}`,
        ])
      ),
      cwd: task.appDir,
      platform: "browser",
      // A package's own tsconfig.json says nothing of how it is bundled here.
      tsconfig: false,
      resolve: { conditionNames: conditionsOf[task.target] },
      transform: { define: { "process.env.NODE_ENV": '"production"' } },
      plugins: [
        entries,
        graspPlugin(path.dirname(task.appDir), task.target, refusals),
        // A page's React is the kit's, never bundled; a CommonJS require
        // of it becomes an import, as a page has no `require`.
        ...(task.target === "browser"
          ? [esmExternalRequirePlugin({ external: [...kitPeers] })]
          : []),
      ],
      // An import Rolldown can't resolve is an error, never left to fail
      // where the page runs; other warnings say nothing a person acts on.
      onLog: (level, log, handler) => {
        if (log.code === "UNRESOLVED_IMPORT") {
          handler("error", log);
        } else if (level !== "warn" && level !== "info" && level !== "debug") {
          handler(level, log);
        }
      },
      output: {
        dir: task.outDir,
        format: "esm",
        entryFileNames: "[name].js",
        chunkFileNames: "~[hash].js",
        hashCharacters: "base36",
        minify: true,
      },
      write: true,
    });
    return { ok: true, commonJs: [...commonJs].toSorted() };
  } catch (error) {
    if (isSystemError(error)) {
      return { ok: false, unavailable: String(field(error, "code")) };
    }
    const listed = field(error, "errors");
    const logs: unknown[] = Array.isArray(listed) ? listed : [error];
    const missing = logs.flatMap((log): [string, string][] => {
      const id = textOf(log, "id");
      const name = /^"(?<name>[^"]+)" is not exported by/u.exec(
        plain(textOf(log, "message"))
      )?.groups?.name;
      return field(log, "code") === "MISSING_EXPORT" &&
        id.startsWith(entryPrefix) &&
        name !== undefined
        ? [[id.slice(entryPrefix.length), name]]
        : [];
    });
    if (missing.length > 0 && missing.length === logs.length) {
      return { ok: false, missing };
    }
    const [first] = logs;
    return {
      ok: false,
      refusal:
        refusals[0] ??
        plain(first instanceof Error ? first.message : textOf(first, "message"))
          .split("\n")[0]
          ?.replace(/^\[[A-Z_]+\] /u, "")
          .slice(0, 500) ??
        "The packages can't be built.",
    };
  }
};

/** A failure answered as a refusal (the store's, the same every time) or as unavailable (anything else: the disk, the registry, a bug). */
const failed = (
  error: unknown
): { ok: false; refusal: string } | { ok: false; unavailable: string } => {
  if (error instanceof StoreError) {
    return error.kind === "refused"
      ? { ok: false, refusal: error.message }
      : { ok: false, unavailable: error.message };
  }
  return {
    ok: false,
    unavailable:
      error instanceof Error
        ? error.message.slice(0, 500)
        : "The build stopped.",
  };
};

/** `task` done, its failures answered as a refusal (the package's, or a limit's) or as unavailable (anything else: the disk, the registry, a bug). */
const run = async (task: ChildTask): Promise<ChildAnswer> => {
  if (task.mode === "store") {
    const store = storeAt(
      task.storeDir,
      task.packagesUrl,
      task.limits,
      task.work
    );
    const { downloads } = store;
    try {
      if (!task.layout) {
        await store.fetchedAll(task.lock, new Set(task.optional));
        return { ok: true, appDir: "", downloads };
      }
      return { ok: true, appDir: await store.laidOut(task.lock), downloads };
    } catch (error) {
      return { ...failed(error), downloads };
    }
  }
  try {
    if (task.mode === "bundle") {
      return await bundle(task);
    }
    const store = storeAt(task.storeDir, "", task.limits);
    const types = await packageTypes(
      store,
      task.lock,
      task.types,
      task.limits.typesBytes
    );
    await writeFile(task.outFile, types);
    return { ok: true, typesBytes: types.byteLength };
  } catch (error) {
    return failed(error);
  }
};

// The first the kernel kills when the host runs out of memory, never the
// server that answers for it (main.ts). Raising it takes no right.
try {
  writeFileSync("/proc/self/oom_score_adj", "1000");
} catch {
  // Not Linux.
}

// The task comes on standard input: no file of the server's to read.
const task = childTaskSchema.parse(JSON.parse(await textFrom(process.stdin)));
// Done once its answer is out: nothing left running (a stream it stopped
// reading, say) can turn the answer into a stopped process.
process.stdout.write(`${JSON.stringify(await run(task))}\n`, () => {
  process.exit(0);
});
