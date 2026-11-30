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
  diagnosticsOfRun,
  kitTypesOf,
  typeCheck,
  typeCheckRequest,
} from "../src/type-check.ts";
import type { TscRun } from "../src/type-check.ts";
import { tsrsVersion } from "./release.ts";
import { tsrsWasm } from "./wasm.ts";

// The module the type checker runs (build.sh: tsrs's own build with a
// smaller stack and smaller arena chunks) against the one tsrs publishes in the package of the
// catalog's version, whose JavaScript host runs both.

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

/** The memory an instance of `module` starts with: its stack and its data. */
const initialMemory = (module: WebAssembly.Module): number => {
  const imports: Record<string, Record<string, () => number>> = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    imports[from] = { ...imports[from], [name]: () => 0 };
  }
  const { exports } = new WebAssembly.Instance(module, imports);
  const exported = exports.memory;
  if (!(exported instanceof WebAssembly.Memory)) {
    throw new TypeError("no memory");
  }
  return exported.buffer.byteLength;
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
 * past 15 MiB, where our module's chunks (patches/max-chunk.patch: 8 MiB)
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

/** `files` checked as App code is (type-check.ts), with nothing of the kit. */
const checked = (module: WebAssembly.Module, files: Record<string, string>) =>
  typeCheck(module, kitTypesOf({}, {}), typeCheckRequest(files)).diagnostics;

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

  it("has a stack of 8 MiB for its 80, and starts with that much less memory", () => {
    expect([stackOf(ours), stackOf(theirs)]).toStrictEqual([8 * mib, 80 * mib]);
    expect(initialMemory(theirsModule) - initialMemory(oursModule)).toBe(
      72 * mib
    );
  });

  it("checks a program past 15 MiB of arena as tsrs's own module does, in at least 16 MiB less memory", () => {
    // Below 15 MiB of arena (chunks of 1, 2, 4 and 8 MiB) the two modules
    // take the same chunks, so only a program past it runs the capped
    // path: this one takes 50.8 MiB past the module's initial memory with
    // ours and 74.8 MiB with tsrs's own, which takes a chunk of 32 MiB
    // where ours takes 8 (November 2026). Should a new tsrs end nearer,
    // see whether the patch still applies to where chunks are sized.
    const files = arenaHeavy(250);
    const grown = (module: WebAssembly.Module) => {
      const run = typeCheck(
        module,
        kitTypesOf({}, {}),
        typeCheckRequest(files)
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

  it("checks the deepest code an isolate lets through within an eighth of its stack", () => {
    // 1,000 terms is about as deep as V8's own stack (about 1 MB, an
    // isolate's) lets a check go: 1,500 run it out.
    const deepest = { "src/sum.ts": sum(1000) };
    expect(checked(oursModule, deepest)).toStrictEqual([]);
    expect(stackUsed(oursModule, deepest)).toBeLessThan(mib);
  });

  it("stops past V8's stack with the plain build error, never a pass", () => {
    const [stopped, ...rest] = checked(oursModule, { "src/sum.ts": sum(5000) });
    expect(rest).toStrictEqual([]);
    expect(stopped?.message).toMatch(
      /^The type check stopped before it finished: error: tsrs\.wasm trapped \(RangeError: Maximum call stack size exceeded\).*Simplify the App's types/u
    );
  });

  it("stops past its own stack with the plain build error, never a pass", async () => {
    // Only an engine stack far deeper than an isolate's reaches the
    // module's own: a worker of 256 MB, as tsrs's own tests run it. 20,000
    // terms take about 16 MB of it.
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
        const { exitCode, reply } = runTsc(
          new WebAssembly.Module(workerData.bytes),
          makeRequest(["-p", "/tsconfig.json"], { cwd: "/", json: true }),
          memoryFileSystem(workerData.files),
          { stderr: (chunk) => { stderr += decoder.decode(chunk); } }
        );
        parentPort.postMessage({ exitCode, reply, stderr });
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
    expect(stopped?.message).toMatch(
      /^The type check stopped before it finished: error: tsrs\.wasm trapped \(RuntimeError: memory access out of bounds\).*Simplify the App's types/u
    );
  });
});
