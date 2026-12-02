/**
 * Builds core's built-in blueprints, and its tests' own, with a release's
 * compiler, as its isolate runs it, under Node: the same V8 as workerd,
 * so a heap cap (`--max-heap-size`) holds the compiler to what an isolate
 * may use.
 * build-heap.test.ts runs it, in two processes:
 *
 * - `node build-heap.ts files <out.json> <blueprints>...` writes the files
 *   of each blueprint in the folders `<blueprints>`, with the modules
 *   the host generates for it
 *   (`server/_generated/`), as core's save does
 *   (apps/core/src/draft-references.ts), and those of `hello` grown to
 *   the App's limits (app-at-limits.ts, {@link atLimits}).
 *   It loads the SDK and the App's code, so it runs without the cap.
 * - `node --max-heap-size=<MB> build-heap.ts build <release> <files.json>`
 *   builds each blueprint's pages, its preview and its server code in
 *   one compiler, as a shared isolate builds them one after another,
 *   each then type-checked by the release's checker, as core has it
 *   check them (src/checked-build.ts), and prints each build's outcome
 *   and the heap after its compile, one JSON line each. It fails should
 *   a build fail, and V8 ends it should the heap pass the cap.
 * - `node build-heap.ts check <release> <answers>` type-checks each
 *   build in the release's checker, and prints what each check took: its
 *   time, the files it read, the heap and tsrs's WebAssembly memory.
 * - `node --expose-gc build-heap.ts loaded` makes the files of a check of
 *   2,000 files (`largeApp`) and prints the heap they leave, after a GC;
 *   `node --expose-gc --max-heap-size=<MB> build-heap.ts held <release>`
 *   makes the same files and checks them in the release's checker: V8
 *   ends it should the heap pass the cap.
 * - `node --wasm-max-mem-pages=<pages> build-heap.ts package <release>`
 *   stores two packages (`generatedPackages`) in the release's package
 *   builder, then builds them from what was stored, and prints what it
 *   built: esbuild's Go runtime can't grow its WebAssembly memory past the
 *   cap, and fails the build should it need more.
 * - `node build-heap.ts barrel <release>` stores a package whose entry
 *   re-exports 400 modules by `export *` and builds one name of it,
 *   answering reads only once the build asks for no more, and prints the
 *   most bytes its reads held waiting at once.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { deserialize, getHeapStatistics, serialize } from "node:v8";
import { gzipSync } from "node:zlib";

import { chunkBytes } from "@grasp-os/shared/chunks";
import { npmRegistryOrigin } from "@grasp-os/shared/dependencies";
import { sha512Integrity, toBase64 } from "@grasp-os/shared/encoding";
import { wholeEntry } from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageBuildAnswer,
  PackageBuildState,
  PackageBuildStep,
  PackageImports,
  PackageStoreAnswer,
  StoredPackage,
} from "@grasp-os/shared/packages";
import { packTar } from "modern-tar";
import { z } from "zod";

import { appAtLimits, atLimits } from "./app-at-limits.ts";
import { configPath, migrationsFolder, schemaPath } from "./src/app-code.ts";
import { withTypeCheck } from "./src/checked-build.ts";
import type { Unchecked } from "./src/checked-build.ts";
import type { TypeCheckAnswer } from "./src/checker.ts";
import type { Diagnostic } from "./src/diagnostic.ts";
import { compilerAssets, kitModule, typesModule } from "./src/kit.ts";
import { generatedTarget } from "./src/type-check.ts";
import type { TypeCheckRequest } from "./src/type-check.ts";
import type { CompileTarget } from "./src/worker.ts";

/** A module's namespace, as far as its default export. */
const defaultExport = z.looseObject({ default: z.unknown() });

/** A module's namespace, every export. */
const moduleSchema = z.record(z.string(), z.unknown());

const blueprintsSchema = z.record(z.string(), z.record(z.string(), z.string()));

/** The blueprint an App at its limits is made from (app-at-limits.ts). */
const limitsBase = "hello";

/**
 * Each blueprint's files, by path relative to the App, and the modules
 * the host generates for it, by its config and schema with the
 * functions its server modules export (`registerApp`, as the host's
 * entry registers them). Its server code imports
 * `@server/_generated/server`, which resolves to the blueprint's
 * committed `files/server/_generated/server.ts`, as its tsconfig maps it.
 */
const blueprintFiles = async (
  folders: readonly string[]
): Promise<z.infer<typeof blueprintsSchema>> => {
  registerHooks({
    resolve: (specifier, context, next) => {
      if (
        specifier !== "@server/_generated/server" ||
        context.parentURL === undefined
      ) {
        return next(specifier, context);
      }
      const parent = new URL(context.parentURL).pathname;
      const folder = parent.slice(0, parent.lastIndexOf("/files/"));
      return next(
        pathToFileURL(path.join(folder, "files/server/_generated/server.ts"))
          .href,
        context
      );
    },
  });
  const { generateModules, inspectApp, registerApp } =
    await import("@grasp-os/runtime/host");
  const { serverFunctionsIn } = await import("@grasp-os/runtime/definition");
  const { serverModuleOf } = await import("@grasp-os/runtime/server-modules");
  const all: z.infer<typeof blueprintsSchema> = {};
  const blueprints = folders
    .flatMap((folder) =>
      readdirSync(folder)
        .filter((name) =>
          existsSync(path.join(folder, name, "files", configPath))
        )
        .map((name) => ({ name, dir: path.join(folder, name, "files") }))
    )
    .toSorted((one, other) => one.name.localeCompare(other.name));
  /** A blueprint's file's default export, or undefined without the file. */
  const defaultOf = async (dir: string, file: string): Promise<unknown> =>
    existsSync(path.join(dir, file))
      ? defaultExport.parse(
          await import(pathToFileURL(path.join(dir, file)).href)
        ).default
      : undefined;
  for (const { name, dir } of blueprints) {
    const files: Record<string, string> = {};
    for (const file of readdirSync(dir, {
      recursive: true,
      encoding: "utf-8",
    })) {
      if (/\.tsx?$/u.test(file)) {
        files[file] = readFileSync(path.join(dir, file), "utf-8");
      }
    }
    const modules: Record<string, Record<string, unknown>> = {};
    for (const file of Object.keys(files).toSorted()) {
      const module = serverModuleOf(file);
      if (module !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- as above
        const namespace: unknown = await import(
          pathToFileURL(path.join(dir, file)).href
        );
        modules[module] = moduleSchema.parse(namespace);
      }
    }
    const migrations: unknown[] = [];
    for (const migrationFile of Object.keys(files)
      .filter((candidate) => migrationsFolder.isFile(candidate))
      .toSorted()) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      migrations.push(await defaultOf(dir, migrationFile));
    }
    // SAFETY: the App's parts, as its files export them; `registerApp`
    // refuses anything that isn't one.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const parts = {
      // oxlint-disable-next-line no-await-in-loop -- as above
      config: await defaultOf(dir, configPath),
      // oxlint-disable-next-line no-await-in-loop -- as above
      schema: await defaultOf(dir, schemaPath),
      modules,
      migrations,
    } as Parameters<typeof registerApp>[0];
    all[name] = {
      ...files,
      // oxlint-disable-next-line no-await-in-loop -- as above
      ...(await generateModules(
        inspectApp(registerApp(parts)).manifest,
        serverFunctionsIn(files)
      )),
    };
  }
  return all;
};

/** The compiler's entrypoint, as far as this builds with it. */
interface Compiler {
  build: (
    target: CompileTarget,
    files: Record<string, string>
  ) => Promise<Unchecked<{ ok: boolean; diagnostics?: Diagnostic[] }>>;
}

/** The type checker's entrypoint (src/checker.ts). */
interface Checker {
  check: (request: TypeCheckRequest) => TypeCheckAnswer;
}

/** The package builder's entrypoint (src/packages/worker.ts). */
interface PackageBuilder {
  store: (
    key: string,
    size: number,
    read: (name: string, offset: number) => Promise<unknown>,
    names: string[],
    begin: (blob: unknown) => Promise<unknown>,
    write: (piece: Uint8Array) => Promise<unknown>
  ) => Promise<PackageStoreAnswer>;
  build: (
    lock: GraspLock,
    stored: Record<string, StoredPackage>,
    read: (key: string, at: number, length: number) => Promise<unknown>,
    write: (file: string, piece: Uint8Array) => Promise<unknown>,
    target: "browser",
    imports: PackageImports,
    from: PackageBuildState | undefined
  ) => Promise<PackageBuildStep>;
}

/**
 * `builder`'s build of `lock`, every group of it in turn, as core calls
 * it (here in the one process): its answer.
 */
const builtAll = async (
  builder: PackageBuilder,
  lock: GraspLock,
  stored: Record<string, StoredPackage>,
  read: (key: string, at: number, length: number) => Promise<unknown>,
  write: (file: string, piece: Uint8Array) => Promise<unknown>,
  target: "browser",
  imports: PackageImports
): Promise<PackageBuildAnswer> => {
  let from: PackageBuildState | undefined;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one group after another
    const step = await builder.build(
      lock,
      stored,
      read,
      write,
      target,
      imports,
      from
    );
    if ("done" in step) {
      return step.done;
    }
    from = step.next;
  }
};

/** A module of the release's WebAssembly, compiled, as an isolate's module. */
const wasmStub = (release: string, file: string): string =>
  `import { readFileSync } from "node:fs";
export default new WebAssembly.Module(readFileSync(${JSON.stringify(path.join(release, file))}));`;

/** A data module of the release: its bytes, as an isolate's module has them. */
const dataStub = (release: string, file: string): string =>
  `import { readFileSync } from "node:fs";
export default new Uint8Array(readFileSync(${JSON.stringify(path.join(release, file))})).buffer;`;

/** The release's JSON modules, by the name its isolates import each by. */
const jsonModules: Readonly<Record<string, string>> = {
  [kitModule]: compilerAssets.kit,
  [typesModule]: compilerAssets.typesIndex,
};

/** The release module `file`'s default export, constructed as its isolate's entrypoint. */
const entrypointOf = async (
  release: string,
  file: string
): Promise<unknown> => {
  const loaded: unknown = await import(
    pathToFileURL(path.join(release, file)).href
  );
  const Entrypoint: unknown = defaultExport.parse(loaded).default;
  if (typeof Entrypoint !== "function") {
    throw new TypeError(`The release's ${file} exports no entrypoint`);
  }
  return Reflect.construct(Entrypoint, [{ props: {} }, {}]);
};

/**
 * Has the release's modules load as their isolates load them: the kit's
 * JSON and data modules, the WebAssembly compiled, and
 * `cloudflare:workers`, of which they use the entrypoint class alone.
 */
const hookRelease = (release: string): void => {
  const stubs: Record<string, string> = {
    "cloudflare:workers":
      "export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }",
    "./esbuild.wasm": wasmStub(release, compilerAssets.esbuildWasm),
    "./tsrs.wasm": wasmStub(release, compilerAssets.tsrsWasm),
    "./oxc.wasm": wasmStub(release, compilerAssets.oxcWasm),
    [`./${compilerAssets.types}`]: dataStub(release, compilerAssets.types),
  };
  registerHooks({
    resolve: (specifier, context, next) => {
      if (Object.hasOwn(stubs, specifier)) {
        return { url: `heap-stub:${specifier}`, shortCircuit: true };
      }
      const json = Object.hasOwn(jsonModules, specifier)
        ? jsonModules[specifier]
        : undefined;
      if (json !== undefined) {
        return {
          url: pathToFileURL(path.join(release, json)).href,
          importAttributes: { type: "json" },
          shortCircuit: true,
        };
      }
      return next(specifier, context);
    },
    load: (url, context, next) =>
      url.startsWith("heap-stub:")
        ? {
            format: "module",
            source: stubs[url.slice("heap-stub:".length)],
            shortCircuit: true,
          }
        : next(url, context),
  });
  // A Worker's global scope, which esbuild's browser build reads.
  Reflect.set(globalThis, "self", globalThis);
};

/**
 * What each blueprint builds, from all its files and every module the
 * host generates: each build picks what it reads (`buildFiles`,
 * `appCodeFiles`), as core's builds of a draft do.
 */
const targets: readonly CompileTarget[] = ["pages", "preview-pages", "app"];

const megabytes = (bytes: number): number => Math.round(bytes / 1e6);

/** The heap V8 holds once it has collected what it can, with --expose-gc. */
const heapUsed = (): number => {
  globalThis.gc?.();
  return getHeapStatistics().used_heap_size;
};

/** A build as the compiler answered it, kept for its check. */
const answerSchema = z.object({
  blueprint: z.string(),
  target: z.string(),
  answer: z.unknown(),
});

/**
 * Builds every blueprint's targets in one compiler, as its shared isolate
 * builds them, printing the heap after each, and keeps the answers in
 * `answersFile` for their checks (`checkAll`).
 */
const buildAll = async (
  release: string,
  filesJson: string,
  answersFile: string
): Promise<void> => {
  const all = blueprintsSchema.parse(
    JSON.parse(readFileSync(filesJson, "utf-8"))
  );
  hookRelease(release);
  // SAFETY: the release's compiler module is src/worker.ts built, whose
  // default export is the entrypoint of this shape.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const compiler = (await entrypointOf(
    release,
    compilerAssets.source
  )) as Compiler;
  const answers: z.infer<typeof answerSchema>[] = [];
  for (const [blueprint, files] of Object.entries(all)) {
    for (const target of targets) {
      // oxlint-disable-next-line no-await-in-loop -- one build at a time, as a shared isolate takes them
      const answer = await compiler.build(target, files);
      const used = heapUsed();
      const { total_heap_size: total } = getHeapStatistics();
      console.info(
        JSON.stringify({
          blueprint,
          target,
          ok: answer.built.ok,
          usedMb: megabytes(used),
          totalMb: megabytes(total),
        })
      );
      answers.push({ blueprint, target, answer });
    }
  }
  // As structured clones: a check's files are bytes, as they cross RPC.
  writeFileSync(answersFile, serialize(answers));
};

/**
 * Type-checks each kept answer in the release's checker alone, as its own
 * isolate does, and finishes its build as core does (`withTypeCheck`),
 * printing what the check took: V8's heap and tsrs's WebAssembly memory.
 */
const checkAll = async (
  release: string,
  answersFile: string
): Promise<void> => {
  const answers = z
    .array(answerSchema)
    .parse(deserialize(readFileSync(answersFile)));
  hookRelease(release);
  // SAFETY: the release's checker module is src/checker.ts built, whose
  // default export is the entrypoint of this shape.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const checker = (await entrypointOf(
    release,
    compilerAssets.checker
  )) as Checker;
  for (const { blueprint, target, answer } of answers) {
    // SAFETY: the compiler's own answer, as `buildAll` kept it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const unchecked = answer as Unchecked<{
      ok: boolean;
      diagnostics?: Diagnostic[];
    }>;
    const started = performance.now();
    // Each part one after another, as core checks them.
    const checked = (unchecked.typeCheck?.requests ?? []).map((request) =>
      checker.check(request)
    );
    const checkMs = Math.round(performance.now() - started);
    // What tsrs's WebAssembly memory held at its peak, the largest part's,
    // beside the heap.
    const wasm = Math.max(0, ...checked.map(({ memoryBytes }) => memoryBytes));
    const heap = heapUsed();
    const built = withTypeCheck(
      unchecked,
      checked.map(({ diagnostics }) => diagnostics)
    );
    const errors = (built.diagnostics ?? []).filter(
      ({ severity }) => severity === "error"
    );
    console.info(
      JSON.stringify({
        blueprint,
        target,
        ok: built.ok && errors.length === 0,
        heapMb: megabytes(heap),
        wasmMb: megabytes(wasm),
        totalMb: megabytes(heap + wasm),
        checkMs,
        parts: checked.length,
        files: checked.reduce((sum, { files }) => sum + files, 0),
      })
    );
    if (!built.ok || errors.length > 0) {
      throw new Error(
        `${blueprint} doesn't build its ${target}: ${JSON.stringify(errors.slice(0, 3))}`
      );
    }
  }
};

/**
 * An App's files as core hands them to the checker, for a check of the
 * size the 2,000-file measurement checked (findings: 2,000 files, about 3 M
 * characters): UTF-8 alone, each made from its text and the text let go.
 * Every file has a character past Latin-1 (V8 holds such a string at two
 * bytes a character), so a string of any file's text would take 6 MB in
 * all. One file reads React's types from the kit, so the check reads kit
 * files too. The same files every time: no randomness, no clock.
 */
const largeApp = (): Record<string, Uint8Array> => {
  const encoder = new TextEncoder();
  const files: Record<string, Uint8Array> = {
    "src/node.ts": encoder.encode(
      'import type { ReactNode } from "react";\n\n// → React\nexport type Node = ReactNode;\n'
    ),
  };
  for (let at = 0; at < 2000; at += 1) {
    const name = `value${String(at).padStart(4, "0")}`;
    const lines = [`// ${name} → its values\n`];
    for (let line = 0; line < 21; line += 1) {
      lines.push(
        `export const ${name}x${line}: string = ${JSON.stringify(`${name} ${line} → ${"x".repeat(14)}`)};\n`
      );
    }
    files[`src/values/${name}.ts`] = encoder.encode(lines.join(""));
  }
  return files;
};

/**
 * Type-checks `largeApp` in the release's checker alone, as its own
 * isolate does, and prints what it read and found: V8 ends it should the
 * heap pass its cap on the way.
 */
const checkHeld = async (release: string): Promise<void> => {
  const files = largeApp();
  hookRelease(release);
  // SAFETY: the release's checker module is src/checker.ts built, whose
  // default export is the entrypoint of this shape.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const checker = (await entrypointOf(
    release,
    compilerAssets.checker
  )) as Checker;
  const { diagnostics, files: read } = checker.check({
    files,
    options: generatedTarget.options,
  });
  console.info(
    JSON.stringify({
      files: Object.keys(files).length,
      bytes: Object.values(files).reduce((sum, { length }) => sum + length, 0),
      read,
      diagnostics: diagnostics.length,
    })
  );
};

/** How many packages `generatedPackages` has, of how many modules, of how many items each. */
const generatedEntries = 2;
const generatedModules = 600;
const generatedItems = 40;

/** A file of a package's tarball, as `packTar` takes it. */
const tarFile = (
  filePath: string,
  text: string
): { header: { name: string; size: number }; body: Uint8Array } => {
  const body = new TextEncoder().encode(text);
  return {
    header: { name: `package/${filePath}`, size: body.byteLength },
    body,
  };
};

/** Module `at` of a generated package: a table, a class and a function over it. */
const generatedModule = (at: number): string => {
  const items = Array.from(
    { length: generatedItems },
    (_, item) =>
      `  { id: ${at * generatedItems + item}, label: "item ${item} of module ${at}", tags: ["t${item % 7}", "m${at % 11}"], weight: ${(item * 31 + at) % 97} },\n`
  ).join("");
  return `export const items${at} = [\n${items}];\n\nexport class Module${at} {\n  constructor(options) {\n    this.options = { ...options, id: ${at} };\n  }\n  pick(tag) {\n    return items${at}.filter((item) => item.tags.includes(tag)).map((item) => \`\${item.label} (\${item.weight})\`);\n  }\n}\n\nexport function weigh${at}(values) {\n  let total = 0;\n  for (const value of values) {\n    total += value.weight * ${at + 1};\n  }\n  return total;\n}\n`;
};

/**
 * Packages of the same plain modules under their own names, each an entry
 * the App takes whole, as an App takes a few packages of many modules: the
 * package builder's esbuild parses, links and prints every module of each,
 * one entry after another in one esbuild. The same bytes every time: no
 * randomness, no clock.
 */
const generatedPackages = async (): Promise<{
  lock: GraspLock;
  tarballs: { key: string; tarball: Uint8Array }[];
  imports: PackageImports;
}> => {
  const version = "1.0.0";
  const names = Array.from(
    { length: generatedEntries },
    (_, at) => `generated-${at}`
  );
  const modules = Array.from({ length: generatedModules }, (_, at) =>
    tarFile(`lib/module${at}.js`, generatedModule(at))
  );
  const index = modules
    .map((_, at) => `export * from "./lib/module${at}.js";\n`)
    .join("");
  const tarballs: { key: string; tarball: Uint8Array }[] = [];
  const packages: GraspLock["packages"] = {};
  for (const name of names) {
    const tarball = new Uint8Array(
      gzipSync(
        // oxlint-disable-next-line no-await-in-loop -- one package at a time
        await packTar([
          tarFile(
            "package.json",
            JSON.stringify({
              name,
              version,
              type: "module",
              main: "index.js",
              license: "MIT",
            })
          ),
          tarFile("index.js", index),
          ...modules,
        ])
      )
    );
    const key = `${name}@${version}`;
    tarballs.push({ key, tarball });
    packages[key] = {
      name,
      version,
      // oxlint-disable-next-line no-await-in-loop -- one package at a time
      integrity: await sha512Integrity(tarball),
      license: "MIT",
      publishedAt: "2026-01-01T00:00:00.000Z",
      dependencies: {},
    };
  }
  return {
    lock: {
      lockfileVersion: 2,
      registry: npmRegistryOrigin,
      requested: Object.fromEntries(names.map((name) => [name, version])),
      direct: Object.fromEntries(names.map((name) => [name, version])),
      entries: names,
      packages,
    },
    tarballs,
    imports: Object.fromEntries(names.map((name) => [name, [wholeEntry]])),
  };
};

/** How many modules the barrel of `barrelPackage` re-exports, and how long each one's text is. */
const barrelModules = 400;
const barrelModuleText = 32 * 1024;

/**
 * Text that deflate can't shrink much, the same every time: base64 of a
 * linear congruential generator's bytes, from `seed`.
 */
const noiseOf = (seed: number, length: number): string => {
  const bytes = new Uint8Array(Math.ceil((length * 3) / 4));
  let state = seed;
  for (let at = 0; at < bytes.length; at += 1) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    // The high bits: a power-of-two modulus leaves the low ones periodic.
    bytes[at] = Math.floor(state / 65_536) % 256;
  }
  return toBase64(bytes).slice(0, length);
};

/**
 * A package whose entry re-exports `barrelModules` modules, each of
 * `barrelModuleText` of text deflate can't shrink much, by `export *`:
 * one name taken of it reads every module's export statements, ahead of
 * the walk that wants them.
 */
const barrelPackage = async (): Promise<{
  lock: GraspLock;
  key: string;
  tarball: Uint8Array;
}> => {
  const name = "barrel";
  const version = "1.0.0";
  const tarball = new Uint8Array(
    gzipSync(
      await packTar([
        tarFile(
          "package.json",
          JSON.stringify({
            name,
            version,
            type: "module",
            main: "index.js",
            license: "MIT",
            sideEffects: false,
          })
        ),
        tarFile(
          "index.js",
          Array.from(
            { length: barrelModules },
            (_, at) => `export * from "./m${at}.js";\n`
          ).join("")
        ),
        ...Array.from({ length: barrelModules }, (_, at) =>
          tarFile(
            `m${at}.js`,
            `export const v${at} = ${JSON.stringify(noiseOf(at + 1, barrelModuleText))};\n`
          )
        ),
      ])
    )
  );
  const key = `${name}@${version}`;
  return {
    key,
    tarball,
    lock: {
      lockfileVersion: 2,
      registry: npmRegistryOrigin,
      requested: { [name]: version },
      direct: { [name]: version },
      entries: [name],
      packages: {
        [key]: {
          name,
          version,
          integrity: await sha512Integrity(tarball),
          license: "MIT",
          publishedAt: "2026-01-01T00:00:00.000Z",
          dependencies: {},
        },
      },
    },
  };
};

/**
 * Stores `barrelPackage` in the release's package builder, then builds
 * one name of it, answering each read the build asks for only once it
 * asks for no more (the next turn of the event loop), and prints the most
 * bytes its reads asked for and not yet answered held at once: what the
 * builder had allocated for them, waiting.
 */
const barrelReads = async (release: string): Promise<void> => {
  const { lock, key, tarball } = await barrelPackage();
  hookRelease(release);
  // SAFETY: as in `buildPackages`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const builder = (await entrypointOf(
    release,
    compilerAssets.packageBuilder
  )) as PackageBuilder;
  const pieces: Uint8Array[] = [];
  const stored = await builder.store(
    key,
    tarball.byteLength,
    async (_, offset) =>
      await Promise.resolve(tarball.slice(offset, offset + chunkBytes)),
    [],
    async () => {
      await Promise.resolve();
    },
    async (piece) => {
      pieces.push(new Uint8Array(piece));
      await Promise.resolve();
    }
  );
  if (!stored.ok) {
    throw new Error(stored.refusals.join(" "));
  }
  const blob = new Uint8Array(await new Blob(pieces).arrayBuffer());
  const asked: { at: number; length: number; answer: () => void }[] = [];
  let waiting = 0;
  let most = 0;
  let answering = false;
  const answerAll = (): void => {
    answering = false;
    for (let read = asked.shift(); read !== undefined; read = asked.shift()) {
      waiting -= read.length;
      read.answer();
    }
  };
  const answer = await builtAll(
    builder,
    lock,
    { [key]: stored.index },
    async (_, at, length) => {
      const { promise, resolve } = Promise.withResolvers<Uint8Array>();
      asked.push({
        at,
        length,
        answer: () => {
          resolve(blob.slice(at, at + length));
        },
      });
      waiting += length;
      most = Math.max(most, waiting);
      if (!answering) {
        answering = true;
        setImmediate(answerAll);
      }
      return await promise;
    },
    async () => {
      await Promise.resolve();
    },
    "browser",
    { [lock.entries[0] ?? ""]: ["v7"] }
  );
  console.info(
    JSON.stringify({
      ok: answer.ok,
      modules: answer.ok ? Object.keys(answer.modules) : [],
      blobBytes: blob.byteLength,
      mostWaiting: most,
    })
  );
};

/**
 * Stores `generatedPackages` in the release's package builder, then
 * builds them from what was stored, as its own isolate does, and prints
 * what it built.
 */
const buildPackages = async (release: string): Promise<void> => {
  const { lock, tarballs, imports } = await generatedPackages();
  hookRelease(release);
  // SAFETY: the release's package builder module is src/packages/worker.ts
  // built, whose default export is the entrypoint of this shape.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const builder = (await entrypointOf(
    release,
    compilerAssets.packageBuilder
  )) as PackageBuilder;
  const blobs = new Map<string, Uint8Array>();
  const stored: Record<string, StoredPackage> = {};
  for (const { key, tarball } of tarballs) {
    let blob = new Uint8Array(0);
    // oxlint-disable-next-line no-await-in-loop -- one package at a time
    const answer = await builder.store(
      key,
      tarball.byteLength,
      async (_, offset) =>
        await Promise.resolve(tarball.slice(offset, offset + chunkBytes)),
      Object.keys(lock.packages[key]?.dependencies ?? {}),
      async () => {
        await Promise.resolve();
      },
      async (piece) => {
        const grown = new Uint8Array(blob.byteLength + piece.byteLength);
        grown.set(blob);
        grown.set(piece, blob.byteLength);
        blob = grown;
        await Promise.resolve();
      }
    );
    if (!answer.ok) {
      throw new Error(answer.refusals.join(" "));
    }
    blobs.set(key, blob);
    stored[key] = answer.index;
  }
  const answer = await builtAll(
    builder,
    lock,
    stored,
    async (key, at, length) =>
      await Promise.resolve(blobs.get(key)?.slice(at, at + length)),
    async () => {
      await Promise.resolve();
    },
    "browser",
    imports
  );
  console.info(
    JSON.stringify(
      answer.ok
        ? {
            ok: true,
            modules: Object.keys(answer.modules),
            refused: answer.refused,
          }
        : answer
    )
  );
};

const [mode, ...args] = process.argv.slice(2);
if (mode === "loaded") {
  // The App's files alone, once made: what `held` adds the checker to.
  const files = largeApp();
  console.info(
    JSON.stringify({
      files: Object.keys(files).length,
      loadedMb: Math.round(heapUsed() / 1e5) / 10,
    })
  );
} else if (mode === "held") {
  const [release = ""] = args;
  await checkHeld(release);
} else if (mode === "files") {
  const [out = "", ...folders] = args;
  const all = await blueprintFiles(folders);
  const { [limitsBase]: base } = all;
  if (base === undefined) {
    throw new Error(
      `No ${limitsBase} blueprint to build an App at its limits from`
    );
  }
  writeFileSync(out, JSON.stringify({ ...all, [atLimits]: appAtLimits(base) }));
} else if (mode === "build") {
  const [release = "", files = "", answers = ""] = args;
  await buildAll(release, files, answers);
} else if (mode === "check") {
  const [release = "", answers = ""] = args;
  await checkAll(release, answers);
} else if (mode === "package") {
  const [release = ""] = args;
  await buildPackages(release);
} else if (mode === "barrel") {
  const [release = ""] = args;
  await barrelReads(release);
} else {
  throw new Error(
    "Usage: build-heap.ts files <out.json> <blueprints>... | build <release> <files.json> <answers> | check <release> <answers> | loaded | held <release> | package <release> | barrel <release>"
  );
}
