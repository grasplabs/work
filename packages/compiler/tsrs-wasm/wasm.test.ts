import { once } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import {
  makeRequest,
  memoryFileSystem,
  parseReply,
  runTsc,
} from "@tsrs/wasm/core";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { NodeModule } from "../pinned-wasm.ts";
import {
  checkMemoryCeiling,
  diagnosticsOfRun,
  kitTypesOf,
  pageTarget,
  typeCheck,
  typeCheckRequest,
} from "../src/type-check.ts";
import type { TscRun } from "../src/type-check.ts";
import { tsrsVersion } from "./release.ts";
import { tsrsWasm } from "./wasm.ts";

// The module the type checker runs (build.sh: tsrs's own build with a
// smaller stack and the patches of patches/) against the one tsrs
// publishes in the package of the catalog's version, whose JavaScript host
// runs both.

const ours = await tsrsWasm();
const theirs = new Uint8Array(
  readFileSync(fileURLToPath(import.meta.resolve("@tsrs/wasm/tsrs.wasm")))
);
const oursModule = new NodeModule(ours);

/** A MiB, in bytes. */
const mib = 2 ** 20;
const theirsModule = new NodeModule(theirs);

/** The stack's size: where `__stack_pointer` (the first mutable global) starts, as wasm-ld links it. */
const stackOf = (bytes: Uint8Array): number => {
  let at = 8;
  const unsigned = (): number => {
    let value = 0;
    let shift = 0;
    let byte = 0;
    do {
      byte = bytes[at] ?? 0;
      at += 1;
      value += (byte % 128) * 2 ** shift;
      shift += 7;
    } while (byte >= 128);
    return value;
  };
  while (at < bytes.length) {
    const id = bytes[at];
    at += 1;
    const size = unsigned();
    const end = at + size;
    if (id === 6) {
      const count = unsigned();
      for (let global = 0; global < count; global += 1) {
        const mutable = bytes[at + 1];
        at += 2;
        // An `i32.const` initializer: the stack pointer's, when mutable.
        if (bytes[at] === 0x41 && mutable === 1) {
          at += 1;
          return unsigned();
        }
        while (bytes[at] !== 0x0b) {
          at += 1;
        }
        at += 1;
      }
    }
    at = end;
  }
  throw new Error("no stack pointer");
};

/** The memory of a fresh instance of `module`, run nothing. */
const freshMemory = (module: WebAssembly.Module): WebAssembly.Memory => {
  const imports: Record<string, Record<string, () => number>> = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    imports[from] = { ...imports[from], [name]: () => 0 };
  }
  const { exports } = new WebAssembly.Instance(module, imports);
  const exported = exports.memory;
  if (!(exported instanceof WebAssembly.Memory)) {
    throw new TypeError("no memory");
  }
  return exported;
};

/** The memory an instance of `module` starts with: its stack and its data. */
const initialMemory = (module: WebAssembly.Module): number =>
  freshMemory(module).buffer.byteLength;

/** A WebAssembly page, in bytes. */
const page = 64 * 1024;

/**
 * Whether `module`'s memory reaches `bytes`, growing to it unless it
 * starts past it (tsrs's own module, with its 80 MiB stack, starts past
 * 90 MiB), and then grows by one page more.
 */
const growth = (module: WebAssembly.Module, bytes: number) => {
  const memory = freshMemory(module);
  const grows = (pages: number): boolean => {
    try {
      memory.grow(pages);
      return true;
    } catch {
      return false;
    }
  };
  return {
    to:
      memory.buffer.byteLength >= bytes ||
      grows((bytes - memory.buffer.byteLength) / page),
    past: grows(1),
  };
};

/** What `tsc` says to `args` with no files, on `module`. */
const said = (module: WebAssembly.Module, args: string[]): string => {
  const decoder = new TextDecoder();
  let stdout = "";
  runTsc(module, makeRequest(args, { cwd: "/" }), memoryFileSystem({}), {
    stdout: (chunk) => {
      stdout += decoder.decode(chunk, { stream: true });
    },
  });
  return stdout;
};

/** `1+1+…`: a left-deep tree, one level of every recursive walk per term. */
const sum = (terms: number): string =>
  `export const sum = ${Array.from({ length: terms }, () => "1").join("+")};\n`;

/**
 * Pages whose types take more memory than a check may use: each a map
 * from 90,000 keys of its own to themselves (just under TypeScript's
 * 100,000 members of a union), about 17 MiB each.
 */
const tooHeavy = (pages: number): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: pages }, (_, at) => [
      `src/routes/keys-${at}.ts`,
      `type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
export type Key${at} = \`k${at}_\${Digit}\${Digit}\${Digit}\${Digit}\${Exclude<Digit, "0">}\`;
export type Keys${at} = { [K in Key${at}]: K };
export const first${at} = (keys: Keys${at}): string => keys.k${at}_00001;
`,
    ])
  );

/** The finding of a check that needed more room than a check has, of `files` under `folder`. */
const tooHeavyFinding = (folder: string, files: string) => ({
  rule: "limits",
  severity: "error",
  message: `The type check of ${folder} (${files}) needs more memory than one check may use. A type that keeps expanding, one very large type these files share or code nested very deeply is the usual cause. Split the pages, or simplify the types they share.`,
});

/** A generated entity's field `k`: its type, and a value of it. */
const fieldType = (k: number) =>
  [
    "string",
    "number",
    "boolean",
    `{ a${k}: string; b: number[] }`,
    `"x${k}" | "y${k}" | "z"`,
  ][k % 5];
const fieldValue = (k: number) =>
  [
    "String(seed)",
    `seed + ${k}`,
    `seed > ${k}`,
    `{ a${k}: "v", b: [seed] }`,
    '"z"',
  ][k % 5];

/**
 * A program of `modules` modules whose checking takes the checker's arena
 * past 7 MiB, where our module's chunks (patches/max-chunk.patch: 4 MiB)
 * part from tsrs's own (doubling to 64 MiB): entities of 30 fields, each
 * expanded by a recursive mapped type and a template-literal union of 240
 * keys. Deterministic, so its memory is the same on every run.
 */
const arenaHeavy = (modules: number): Record<string, string> => {
  const fields = Array.from({ length: 30 }, (_, k) => k);
  const files: Record<string, string> = {};
  for (let i = 0; i < modules; i += 1) {
    const parent =
      i === 0 ? "" : `import type { Entity${i - 1} } from "./m${i - 1}";\n`;
    files[`src/m${i}.ts`] = `${parent}export interface Entity${i} {
${fields.map((k) => `  f${k}: ${fieldType(k) ?? ""};`).join("\n")}
${i === 0 ? "" : `  parent: Entity${i - 1};`}
}
export type Partial${i} = { [K in keyof Entity${i}]?: Entity${i}[K] };
export type Keys${i} = \`\${keyof Entity${i} & string}_\${"get" | "set"}\`;
export const make${i} = (seed: number): Entity${i} => ({
${fields.map((k) => `  f${k}: ${fieldValue(k) ?? ""},`).join("\n")}
${i === 0 ? "" : `  parent: {} as Entity${i - 1},`}
});
export const pick${i} = <K extends keyof Entity${i}>(e: Entity${i}, ...keys: K[]): Pick<Entity${i}, K> =>
  Object.fromEntries(keys.map((key) => [key, e[key]])) as Pick<Entity${i}, K>;
export const use${i} = pick${i}(make${i}(${i}), "f0", "f1", "f2");
type Deep${i}<T, N extends unknown[] = []> = N["length"] extends 4 ? T : { readonly [K in keyof T as \`\${K & string}\${N["length"]}\`]: Deep${i}<T[K], [...N, 0]> };
export const expanded${i} = (e: Deep${i}<Entity${i}>) => e;
export type Verbs${i} = \`\${"get" | "set" | "has" | "watch" | "clear" | "reset" | "load" | "save"}\${Capitalize<keyof Entity${i} & string>}\`;
export type Api${i} = { [V in Verbs${i}]: (value: V) => Promise<Partial${i}> };
export const api${i} = {} as Api${i};
export const call${i} = (verb: Verbs${i}) => (api${i}[verb] as (value: Verbs${i}) => Promise<Partial${i}>)(verb);
`;
  }
  return files;
};

/** What `files` are checked as: an App's pages (type-check.ts). */
const target = pageTarget(new Set());

/** `files` checked as App code is (type-check.ts), with nothing of the kit. */
const checked = (module: WebAssembly.Module, files: Record<string, string>) =>
  typeCheck(module, kitTypesOf({}, {}), typeCheckRequest(files, target))
    .diagnostics;

/**
 * The deepest the shadow stack goes for `files` (tsrs's own census: fill
 * it before the run, find the lowest byte changed after it).
 */
const stackUsed = (
  module: WebAssembly.Module,
  files: Record<string, string>
): number => {
  const top = stackOf(ours);
  let used = 0;
  runTsc(
    module,
    makeRequest(["-p", "/tsconfig.json"], { cwd: "/", json: true }),
    memoryFileSystem({
      ...Object.fromEntries(
        Object.entries(files).map(([file, text]) => [`/${file}`, text])
      ),
      "/tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true, noEmit: true },
        files: Object.keys(files),
      }),
    }),
    {
      beforeRun: (memory) => {
        new Uint8Array(memory.buffer, 1024, top - 1024).fill(0xa5);
      },
      afterRun: (memory) => {
        const stack = new Uint8Array(memory.buffer, 0, top);
        let lowest = 1024;
        while (lowest < top && stack[lowest] === 0xa5) {
          lowest += 1;
        }
        used = top - lowest;
      },
    }
  );
  return used;
};

describe("tsrs.wasm", () => {
  it("is tsrs's own module of the catalog's version", () => {
    const version = said(oursModule, ["--version"]);
    expect(version).toContain(`tsrs ${tsrsVersion().split("-")[0] ?? ""}`);
    expect(version).toBe(said(theirsModule, ["--version"]));
  });

  it("has a stack of 4 MiB for its 80 and a table of source texts of 128 KiB for its 8 MiB, and starts with that much less memory", () => {
    expect([stackOf(ours), stackOf(theirs)]).toStrictEqual([4 * mib, 80 * mib]);
    expect(initialMemory(theirsModule) - initialMemory(oursModule)).toBe(
      76 * mib + 8 * mib - 128 * 1024
    );
  });

  it("grows its memory to the checker's ceiling, 90 MiB, and no further, where tsrs's own grows on", () => {
    expect({
      ours: growth(oursModule, checkMemoryCeiling),
      theirs: growth(theirsModule, checkMemoryCeiling),
    }).toStrictEqual({
      ours: { to: true, past: false },
      theirs: { to: true, past: true },
    });
  });

  it("checks a program past 7 MiB of arena as tsrs's own module does, in at least 16 MiB less memory", () => {
    // Below 7 MiB of arena (chunks of 1, 2 and 4 MiB) the two modules
    // take the same chunks, so only a program past it runs the capped
    // path: this one takes 46.8 MiB past the module's initial memory
    // with ours and 74.8 MiB with tsrs's own, which takes a chunk of 32
    // MiB where ours takes 4 (November 2026). Should a new tsrs end
    // nearer, see whether the patch still applies to where chunks are
    // sized.
    const files = arenaHeavy(250);
    const grown = (module: WebAssembly.Module) => {
      const run = typeCheck(
        module,
        kitTypesOf({}, {}),
        typeCheckRequest(files, target)
      );
      return {
        diagnostics: run.diagnostics,
        grew: run.memoryBytes - initialMemory(module),
      };
    };
    const [mine, own] = [grown(oursModule), grown(theirsModule)];
    expect(mine.diagnostics).toStrictEqual([]);
    expect(mine.diagnostics).toStrictEqual(own.diagnostics);
    expect(mine.grew).toBeLessThanOrEqual(own.grew - 16 * mib);
  });

  it("checks as tsrs's own module does", () => {
    const files = {
      "src/types.ts": [
        "type Count<N extends number, A extends unknown[] = []> = A['length'] extends N ? A : Count<N, [...A, unknown]>;",
        "export const deep: Count<900>['length'] = 900;",
        "type Loop<T> = { next: Loop<[T]> }['next'];",
        "export const loop: Loop<1> = 1;",
        "export const wrong: string = 1;",
        "export const missing = notDefined;",
      ].join("\n"),
      "src/sum.ts": sum(500),
    };
    expect(checked(oursModule, files)).toStrictEqual(
      checked(theirsModule, files)
    );
    expect(checked(oursModule, files).map(({ rule }) => rule)).toContain(
      "TS2322"
    );
  });

  it("checks more files than its table of source texts has slots as tsrs's own module does", () => {
    // 17,000 files and TypeScript's libraries: past the 16,384 slots
    // (patches/source-texts.patch), so the last files read, `last.ts`
    // among them, keep their identifiers' text themselves.
    const files: Record<string, string> = Object.fromEntries(
      Array.from({ length: 17_000 }, (_, at) => [
        `src/values/value-${at}.ts`,
        `export const value${at}: number = ${at};\n`,
      ])
    );
    files["src/last.ts"] =
      "export const wrong: string = 1;\nexport const missing = notDefinedAnywhere;\n";
    const run = typeCheck(
      oursModule,
      kitTypesOf({}, {}),
      typeCheckRequest(files, target)
    );
    expect(run.files).toBeGreaterThan(16_384);
    expect(run.diagnostics).toStrictEqual(checked(theirsModule, files));
    expect(
      run.diagnostics.map(({ file, rule, message }) => [file, rule, message])
    ).toStrictEqual([
      [
        "src/last.ts",
        "TS2322",
        "Type 'number' is not assignable to type 'string'.",
      ],
      ["src/last.ts", "TS2304", "Cannot find name 'notDefinedAnywhere'."],
    ]);
  });

  it("stops a check that needs more memory than one may use with the App's limit, and checks the next as before", () => {
    const heavy = tooHeavy(8);
    const stopped = typeCheck(
      oursModule,
      kitTypesOf({}, {}),
      typeCheckRequest(heavy, target)
    );
    expect(stopped.diagnostics).toStrictEqual([
      tooHeavyFinding("src/routes/", "8 files and what they import"),
    ]);
    expect(stopped.memoryBytes).toBeLessThanOrEqual(checkMemoryCeiling);
    // tsrs's own module, which grows on, passes the same pages.
    expect(checked(theirsModule, heavy)).toStrictEqual([]);
    // The same module checks the next as ever.
    expect(checked(oursModule, tooHeavy(2))).toStrictEqual([]);
  });

  it("checks the deepest code an isolate lets through within a quarter of its stack", () => {
    // 1,000 terms is about as deep as V8's own stack (about 1 MB, an
    // isolate's) lets a check go: 1,500 run it out.
    const deepest = { "src/sum.ts": sum(1000) };
    expect(checked(oursModule, deepest)).toStrictEqual([]);
    expect(stackUsed(oursModule, deepest)).toBeLessThan(mib);
  });

  it("stops past V8's stack with the plain build error, never a pass", () => {
    const [stopped, ...rest] = checked(oursModule, { "src/sum.ts": sum(5000) });
    expect(rest).toStrictEqual([]);
    expect(stopped?.rule).toBe("check");
    expect(stopped?.message).toMatch(
      /^The type check stopped before it finished: error: tsrs\.wasm trapped \(RangeError: Maximum call stack size exceeded\).*Simplify the App's types/u
    );
  });

  it("stops past its own stack with the plain build error, never a pass", async () => {
    // Only an engine stack far deeper than an isolate's reaches the
    // module's own: a worker of 256 MB, as tsrs's own tests run it. 20,000
    // terms take about 16 MB of it, past the module's 4 MiB.
    const files = {
      "/src/sum.ts": sum(20_000),
      "/tsconfig.json": JSON.stringify({
        compilerOptions: { noEmit: true },
        files: ["src/sum.ts"],
      }),
    };
    const worker = new Worker(
      `const { parentPort, workerData } = require("node:worker_threads");
      import(workerData.core).then(({ makeRequest, memoryFileSystem, runTsc }) => {
        const decoder = new TextDecoder();
        let stderr = "";
        const { exitCode, reply, memoryBytes } = runTsc(
          new WebAssembly.Module(workerData.bytes),
          makeRequest(["-p", "/tsconfig.json"], { cwd: "/", json: true }),
          memoryFileSystem(workerData.files),
          { stderr: (chunk) => { stderr += decoder.decode(chunk); } }
        );
        parentPort.postMessage({ exitCode, reply, stderr, memoryBytes });
      });`,
      {
        eval: true,
        workerData: {
          core: import.meta.resolve("@tsrs/wasm/core"),
          bytes: ours,
          files,
        },
        resourceLimits: { stackSizeMb: 256 },
      }
    );
    const received: unknown = await once(worker, "message");
    await worker.terminate();
    const run: TscRun = z
      .object({
        exitCode: z.number(),
        reply: z.instanceof(Uint8Array),
        stderr: z.string(),
        memoryBytes: z.number(),
      })
      .parse(z.tuple([z.unknown()]).parse(received)[0]);
    expect(run.stderr).toContain(
      "tsrs.wasm trapped (RuntimeError: memory access out of bounds)"
    );
    expect(parseReply(run.reply)).toStrictEqual([]);
    const [stopped, ...rest] = diagnosticsOfRun(run, {
      files: { "src/sum.ts": new Uint8Array() },
      root: "/node_modules/",
    });
    expect(rest).toStrictEqual([]);
    expect(stopped?.rule).toBe("check");
    expect(stopped?.message).toMatch(
      /^The type check stopped before it finished: error: tsrs\.wasm trapped \(RuntimeError: memory access out of bounds\).*Simplify the App's types/u
    );
  });
});
