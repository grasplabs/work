import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import {
  makeRequest,
  memoryFileSystem,
  NotFoundError,
  parseReply,
  runTsc,
} from "@tsrs/wasm/core";
import type { HostFileSystem } from "@tsrs/wasm/core";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { baseline, versionIn } from "./build-harness.ts";
import { NodeModule } from "./pinned-wasm.ts";
import { compilerAssets } from "./src/kit.ts";
import {
  appCodeTarget,
  checkFileSystem,
  kitTypesOf,
  pageTarget,
  pageTypeImports,
  tsrsEnvironment,
  typeCheck,
  typeCheckRequest,
} from "./src/type-check.ts";
import type {
  CompilerOptions,
  KitTypes,
  KitTypesIndex,
} from "./src/type-check.ts";
import { tsrsWasmModule } from "./tsrs-wasm/wasm.ts";

// The two ways the type check is faster than tsrs's defaults, each held to
// what it replaces, over the kit's types as a release ships them
// (`types.bin`, the shared release of these sources): the file system's
// index of the kit's files (`checkFileSystem`) answers as tsrs's own
// `memoryFileSystem` does, and lazy declaration parsing (`tsrsEnvironment`)
// finds what parsing every declaration file whole finds.

const tsrs = await tsrsWasmModule();
/** tsrs's own module, as its package ships it: what ours must check alike. */
const tsrsOwn = new NodeModule(
  readFileSync(fileURLToPath(import.meta.resolve("@tsrs/wasm/tsrs.wasm")))
);

/** The kit's types in their parts, the kit's first, as a release ships them. */
let kit: readonly KitTypes[] = [];

/** What App code may import of the kit (`Kit.imports`), as the release's `kit.json` has it. */
let kitImports: readonly string[] = [];

const kitSchema = z.looseObject({ imports: z.array(z.string()) });

/** Each file of `kit`'s parts, a view into its part's blob, by path, one part after another. */
const filesOf = (parts: readonly KitTypes[]): Record<string, Uint8Array> =>
  Object.fromEntries(
    parts.flatMap(({ blob, files }) =>
      Object.entries(files).map(([file, [offset, length]]) => [
        file,
        blob.subarray(offset, offset + length),
      ])
    )
  );

/**
 * The kit's catalog (its demos and examples), as pages of one App: all
 * but the data table's demo, which runs on the runtime's page modules, no
 * App page's.
 */
const catalog: Record<string, string> = {};
const catalogDir = path.join(import.meta.dirname, "../app-kit/test/catalog");
for (const folder of ["demos", "examples"]) {
  for (const file of readdirSync(path.join(catalogDir, folder))) {
    if (file === "data-table.tsx") {
      continue;
    }
    catalog[`src/${folder}/${file}`] = readFileSync(
      path.join(catalogDir, folder, file),
      "utf-8"
    );
  }
}

const encoder = new TextEncoder();

/**
 * Files no build gives, beside the kit's: a file and a directory of one
 * name, in both orders, and two names that differ by case alone.
 */
const kitEdges = Object.fromEntries(
  Object.entries({
    "/node_modules/@edge/both": "export {};\n",
    "/node_modules/@edge/both/inner.d.ts": "export {};\n",
    "/node_modules/@edge/later/inner.d.ts": "export {};\n",
    "/node_modules/@edge/later": "export {};\n",
    "/node_modules/@edge/Case.d.ts": "export type Upper = 1;\n",
    "/node_modules/@edge/case.d.ts": "export type Lower = 1;\n",
  }).map(([file, text]) => [file, encoder.encode(text)])
);

/** An App's files beside the catalog: names that are a prefix of another, a file beside a directory of its name. */
const appEdges = {
  "/src/note.ts": "export const note = 1;\n",
  "/src/notes.tsx": "export const notes = 2;\n",
  "/src/notes/list.tsx": "export const list = 3;\n",
  "/src/Notes.tsx": "export const upper = 4;\n",
  "/tsconfig.json": "{}",
};

/** Ways to name `file` and each directory above it, as tsrs may ask for them. */
const spellings = (file: string): string[] => {
  const names = file.split("/").slice(1);
  const at = names.map((_, index) => `/${names.slice(0, index + 1).join("/")}`);
  return at.flatMap((place) => {
    const parent = place.slice(0, place.lastIndexOf("/"));
    const name = place.slice(place.lastIndexOf("/") + 1);
    const up = parent.slice(parent.lastIndexOf("/") + 1);
    return [
      place,
      `${place}/`,
      `/${place}`,
      `${parent}//${name}`,
      `${parent}/./${name}`,
      up === "" ? `/../${name}` : `${parent}/../${up}/${name}`,
      place.toUpperCase(),
      place.slice(0, -1),
      `${place}x`,
      place.replaceAll("/", "\\"),
    ];
  });
};

const decoder = new TextDecoder();

/** What `system` answers to `call` of `at`: the file's text for its bytes, or that it is missing. */
const answerOf = (
  system: HostFileSystem,
  call: "readFile" | "stat" | "readDir" | "realpath",
  at: string
): unknown => {
  try {
    const answer: unknown = system[call](at);
    return answer instanceof Uint8Array ? decoder.decode(answer) : answer;
  } catch (error) {
    return error instanceof NotFoundError ? "missing" : String(error);
  }
};

/** Each type check's App files, and the options it is held to. */
interface Fixture {
  readonly files: Readonly<Record<string, string>>;
  readonly options: CompilerOptions;
}

/** A page's check, the kit resolved by name. */
const page = (files: Record<string, string>): Fixture => ({
  files,
  options: pageTarget(new Set()).options,
});

/** Types an App augments: a module of the kit's (React's), and the global scope. */
const augmented = `import "react";

declare module "react" {
  interface CSSProperties {
    "--accent"?: string;
  }
}

declare global {
  interface Window {
    notes: readonly string[];
  }
}

export {};
`;

/** A page that gets the kit, the augmented types and its own types wrong. */
const mistaken = `import { Badge } from "@grasp-os/app-kit/components/badge";
import { Button } from "@grasp-os/app-kit/components/button";
import { Bar, BarChart, XAxis } from "recharts";
import { useState } from "react";
import type { CSSProperties } from "react";

const accent: CSSProperties = { "--accent": "red" };
const wrongAccent: CSSProperties = { "--accent": 1 };
const unknownProperty: CSSProperties = { "--missing": "red" };
const notes: readonly string[] = window.notes;
const count: number = window.notes;

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
const json: Json = { a: [1, { b: undefined }] };

type First = Second;
type Second = First;

// Without end, in pairs: one that grows a tuple 1,000 deep, until
// TypeScript stops it, takes 72 MiB and would leave a check no room
// (tsrs-wasm/patches/max-memory.patch).
type Counted<N extends number, Seen extends unknown[] = []> =
  Seen["length"] extends N ? Seen : Counted<N, [unknown, Seen]>;
type TooMany = Counted<5000>;

export function Mistaken() {
  const [shown, setShown] = useState(0);
  setShown("one");
  return (
    <div style={accent}>
      <Button variant="loud">{shown}</Button>
      <Badge variant="outline" size="huge" />
      <BarChart data={[{ value: 1 }]}>
        <Bar dataKey={1n} />
        <XAxis tickCount="many" />
      </BarChart>
      {notes.length}
    </div>
  );
}

export { count, json, unknownProperty, wrongAccent };
export type { TooMany };
`;

/** The `hello` blueprint's files, as they are: its server code, with `pages` its pages too. */
const helloFiles = (pages = false): Record<string, string> => {
  const dir = path.join(
    import.meta.dirname,
    "../../apps/core/test/fixtures/blueprints/hello/files"
  );
  const files: Record<string, string> = {};
  for (const file of readdirSync(dir, { recursive: true, encoding: "utf-8" })) {
    if (file.endsWith(".ts") || (pages && file.endsWith(".tsx"))) {
      files[file] = readFileSync(path.join(dir, file), "utf-8");
    }
  }
  return files;
};

/** The `hello` blueprint's server code, as its files have it. */
const helloServer = (): Record<string, string> => helloFiles();

/** Server code that gets the SDK's types wrong. */
const mistakenServer = `import { query } from "./_generated/server";

export const wrong = query({
  args: {},
  handler: async (ctx): Promise<number> => await ctx.db.query("nothing").collect(),
});
`;

/** What a check found and how many files it read, not the memory it took. */
const found = ({ diagnostics, files: read }: ReturnType<typeof typeCheck>) => ({
  diagnostics,
  read,
});

/** A page's check's App files, and those among them read for their types alone. */
type TypeCheckRequestOf = [
  files: Readonly<Record<string, string>>,
  unreported: readonly string[],
];

/** Each fixture: its name, its check, and the files it has errors in. */
const fixtures: [string, () => Fixture, string[]][] = [
  ["the kit's catalog, as one App's pages", () => page(catalog), []],
  [
    "pages with type errors, over types the App augments",
    () =>
      page({
        "src/augment.ts": augmented,
        "src/routes/mistaken.tsx": mistaken,
      }),
    ["/src/routes/mistaken.tsx"],
  ],
  [
    "the hello blueprint's server code, with a module of errors",
    () => ({
      files: { ...helloServer(), "server/wrong.ts": mistakenServer },
      options: appCodeTarget.options,
    }),
    ["/server/wrong.ts"],
  ],
];

/**
 * What tsrs says of `fixture`'s files over the kit, its declarations
 * parsed lazily or whole, on `module` (ours unless said).
 */
const checked = (
  { files, options }: Fixture,
  lazy: boolean,
  module: WebAssembly.Module = tsrs
) => {
  const app: Record<string, string> = {
    "/tsconfig.json": JSON.stringify({
      compilerOptions: { ...options, skipLibCheck: true },
      files: Object.keys(files).map((file) => `./${file}`),
    }),
  };
  for (const [file, text] of Object.entries(files)) {
    app[`/${file}`] = text;
  }
  const { exitCode, reply } = runTsc(
    module,
    makeRequest(["-p", "/tsconfig.json"], { cwd: "/", json: true }),
    checkFileSystem(kit, "/node_modules/", app),
    lazy ? { env: tsrsEnvironment } : {}
  );
  return { exitCode, diagnostics: parseReply(reply) };
};

describe(
  "the type check over the kit's types as a release ships them",
  { timeout: 300_000 },
  () => {
    beforeAll(() => {
      const { assets, versionModule } = baseline();
      const release = path.join(
        assets,
        compilerAssets.directory(versionIn(versionModule))
      );
      const part = (blob: string, index: string): KitTypes => ({
        // SAFETY: the release's own index, as build.ts writes it.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        ...(JSON.parse(
          readFileSync(path.join(release, index), "utf-8")
        ) as KitTypesIndex),
        blob: readFileSync(path.join(release, blob)),
      });
      kit = [
        part(compilerAssets.kitTypes, compilerAssets.kitTypesIndex),
        part(compilerAssets.types, compilerAssets.typesIndex),
      ];
      kitImports = kitSchema.parse(
        JSON.parse(
          readFileSync(path.join(release, compilerAssets.kit), "utf-8")
        )
      ).imports;
    }, 300_000);

    describe("its files", () => {
      it("are answered by the index of the kit's as tsrs's own in-memory file system answers them, every listing in its order", () => {
        const kitFiles = { ...filesOf(kit), ...kitEdges };
        const app = {
          ...Object.fromEntries(
            Object.entries(catalog).map(([file, text]) => [`/${file}`, text])
          ),
          ...appEdges,
        };
        const theirs = memoryFileSystem({ ...kitFiles, ...app });
        const ours = checkFileSystem(
          [...kit, kitTypesOf(kitEdges, {})],
          "/node_modules/",
          app
        );
        const asked = new Set([
          "",
          "/",
          "//",
          ".",
          "..",
          "/..",
          "/./",
          "/missing",
          "/node_modules/missing/index.d.ts",
          "node_modules/react/package.json",
          ...[...Object.keys(kitFiles), ...Object.keys(app)].flatMap(spellings),
        ]);
        const differing = [...asked].flatMap((at) =>
          (["readFile", "stat", "readDir", "realpath"] as const).flatMap(
            (call) => {
              const expected = answerOf(theirs, call, at);
              const answered = answerOf(ours, call, at);
              return isDeepStrictEqual(answered, expected)
                ? []
                : [{ call, at, expected, answered }];
            }
          )
        );

        expect({ asked: asked.size > 10_000, differing }).toStrictEqual({
          asked: true,
          differing: [],
        });
      });
    });

    describe("lazy declaration parsing", () => {
      it.each(fixtures)(
        "finds what parsing every declaration whole finds, errors only where they were made: %s",
        (_name, fixture, wrong) => {
          const files = fixture();
          const lazily = checked(files, true);

          expect({
            lazily,
            wrong: [
              ...new Set(lazily.diagnostics.map(({ fileName }) => fileName)),
            ],
          }).toStrictEqual({ lazily: checked(files, false), wrong });
        }
      );
    });

    describe("the kit's part", () => {
      // What a page's check reads is the kit's part alone, so an App's
      // pages can be checked against a kit version's part of its own.
      const pageChecks: [string, () => TypeCheckRequestOf][] = [
        ["the kit's catalog, as one App's pages", () => [catalog, []]],
        [
          "pages with type errors, over types the App augments",
          () => [
            {
              "src/augment.ts": augmented,
              "src/routes/mistaken.tsx": mistaken,
            },
            [],
          ],
        ],
        [
          "the hello blueprint's pages, its server code read for their types",
          () => {
            const files = helloFiles(true);
            return [
              files,
              Object.keys(files).filter((file) => !file.startsWith("src/")),
            ];
          },
        ],
      ];

      it.each(pageChecks)(
        "is all a page's check reads, which finds what it finds over both parts: %s",
        (_name, given) => {
          const [files, unreported] = given();
          const request = typeCheckRequest(
            files,
            pageTarget(pageTypeImports(kitImports)),
            unreported
          );
          const [kitPart] = kit;
          expect(
            found(
              typeCheck(tsrs, kitPart === undefined ? [] : [kitPart], request)
            )
          ).toStrictEqual(found(typeCheck(tsrs, kit, request)));
        }
      );
    });

    describe("the type checker's module (tsrs-wasm/)", () => {
      it.each(fixtures)(
        "finds what tsrs's own module finds, in the same order: %s",
        (_name, fixture) => {
          const files = fixture();
          expect(checked(files, true)).toStrictEqual(
            checked(files, true, tsrsOwn)
          );
        }
      );
    });
  }
);
