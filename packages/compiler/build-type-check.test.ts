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

import { baseline, versionIn } from "./build-harness.ts";
import { oxcWasmModule } from "./oxc-wasm/wasm.ts";
import { NodeModule } from "./pinned-wasm.ts";
import { routeTreePath } from "./src/inputs.ts";
import { compilerAssets } from "./src/kit.ts";
import { startOxc } from "./src/oxc.ts";
import { routeTree } from "./src/route-tree.ts";
import {
  appCodeTarget,
  checkFileSystem,
  kitTypesOf,
  pageTarget,
  tsrsEnvironment,
  typeCheck,
  typeCheckRequest,
} from "./src/type-check.ts";
import type {
  CompilerOptions,
  KitTypes,
  KitTypesIndex,
  TypeCheckRequest,
} from "./src/type-check.ts";
import { tsrsWasmModule } from "./tsrs-wasm/wasm.ts";

// The two ways the type check is faster than tsrs's defaults, each held to
// what it replaces, over the kit's types as a release ships them
// (`types.bin`, the shared release of these sources): the file system's
// index of the kit's files (`checkFileSystem`) answers as tsrs's own
// `memoryFileSystem` does, and lazy declaration parsing (`tsrsEnvironment`)
// finds what parsing every declaration file whole finds.

const tsrs = await tsrsWasmModule();
// The route tree's generator reads the pages' syntax with oxc, as the
// compiler's isolate starts it.
startOxc(await oxcWasmModule());
/** tsrs's own module, as its package ships it: what ours must check alike. */
const tsrsOwn = new NodeModule(
  readFileSync(fileURLToPath(import.meta.resolve("@tsrs/wasm/tsrs.wasm")))
);

let kit: KitTypes = kitTypesOf({}, {});

/** Each of `kit`'s files, a view into its blob, by path. */
const filesOf = ({ blob, files }: KitTypes): Record<string, Uint8Array> =>
  Object.fromEntries(
    Object.entries(files).map(([file, [offset, length]]) => [
      file,
      blob.subarray(offset, offset + length),
    ])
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

/** The `hello` blueprint's server code, as its files have it. */
const helloServer = (): Record<string, string> => {
  const dir = path.join(
    import.meta.dirname,
    "../../apps/core/test/fixtures/blueprints/hello/files"
  );
  const files: Record<string, string> = {};
  for (const file of readdirSync(dir, { recursive: true, encoding: "utf-8" })) {
    if (file.endsWith(".ts")) {
      files[file] = readFileSync(path.join(dir, file), "utf-8");
    }
  }
  return files;
};

/** Server code that gets the SDK's types wrong. */
const mistakenServer = `import { query } from "./_generated/server";

export const wrong = query({
  args: {},
  handler: async (ctx): Promise<number> => await ctx.db.query("nothing").collect(),
});
`;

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

/** A pages check of `files`, every module of the kit resolved by name. */
const pagesRequest = (files: Record<string, string>): TypeCheckRequest =>
  typeCheckRequest(files, {
    options: pageTarget(new Set()).options,
    mapped: new Set(),
  });

/** A page of `area` that names the App's shared module, its data model and its references. */
const notePage = (
  area: string
): string => `import type { Doc } from "@server/_generated/dataModel";
import type { NoteList } from "@server/_generated/api";
import { formatSize } from "../lib/format";

const first = (notes: NoteList): Doc<"notes"> | undefined => notes[0];

function Notes${area}({ notes }: { notes: NoteList }) {
  const note = first(notes);
  const size: string = formatSize(note?.size ?? 0);
  return <p>{note?.title} {size}</p>;
}

export const Page${area.toUpperCase()} = () => <Notes${area} notes={[]} />;
`;

/**
 * An App's pages, as a pages check gets them: a shared module most pages
 * import, the host's data model and references, a page with errors over
 * types the App augments, and pages that import one another.
 */
const notesApp: Record<string, string> = {
  ".grasp/dataModel.ts": `export type TableNames = "notes";
export type Doc<T extends TableNames> = { notes: { _id: string; title: string; size: number } }[T];
`,
  "server/_generated/api.ts": `import type { Doc } from "../../.grasp/dataModel.ts";
export type NoteList = Doc<"notes">[];
`,
  "src/lib/format.ts": `export const formatSize = (size: number): string => \`\${size} KB\`;
`,
  "src/augment.ts": augmented,
  "src/routes/mistaken.tsx": mistaken,
  ...Object.fromEntries(
    ["a", "b", "c", "d"].map((area) => [
      `src/routes/${area}.tsx`,
      notePage(area),
    ])
  ),
};

/**
 * Each step of an App's pages, in order, with how many diagnostics a
 * whole check of them finds (12 of the page with errors, and the edit's
 * own): every kind of edit an incremental check must find what a whole
 * one finds after.
 */
const incrementalSteps = (): [
  string,
  Record<string, string>,
  number,
  boolean,
][] => {
  const steps: [string, Record<string, string>, number, boolean][] = [];
  const step = (
    name: string,
    errors: number,
    edit: (files: Record<string, string>) => Record<string, string>,
    fromState = steps.length > 0
  ) => {
    const before = steps.at(-1)?.[1] ?? notesApp;
    steps.push([name, edit({ ...before }), errors, fromState]);
  };
  step("first", 12, (files) => files);
  step("nothing changed", 12, (files) => files);
  step("a leaf page's body", 13, (files) => ({
    ...files,
    "src/routes/a.tsx": (files["src/routes/a.tsx"] ?? "").replace(
      "const size: string",
      "const size: number"
    ),
  }));
  step("the leaf page fixed", 12, (files) => ({
    ...files,
    "src/routes/a.tsx": notePage("a"),
  }));
  step("a widely imported module's exports", 16, (files) => ({
    ...files,
    "src/lib/format.ts":
      "export const formatSize = (size: number): number => size;\n",
  }));
  step("its exports back", 12, (files) => ({
    ...files,
    "src/lib/format.ts": notesApp["src/lib/format.ts"] ?? "",
  }));
  step("the data model", 16, (files) => ({
    ...files,
    ".grasp/dataModel.ts": (files[".grasp/dataModel.ts"] ?? "").replace(
      "size: number",
      "size: string"
    ),
  }));
  step("a function's returns", 16, (files) => ({
    ...files,
    ".grasp/dataModel.ts": notesApp[".grasp/dataModel.ts"] ?? "",
    "server/_generated/api.ts": (
      files["server/_generated/api.ts"] ?? ""
    ).replace('Doc<"notes">[]', 'Pick<Doc<"notes">, "title">[]'),
  }));
  step("a file added", 12, (files) => ({
    ...files,
    "server/_generated/api.ts": notesApp["server/_generated/api.ts"] ?? "",
    "src/routes/e.tsx": notePage("e"),
  }));
  step("a file an import names removed", 17, (files) => {
    const { "src/lib/format.ts": _format, ...rest } = files;
    return rest;
  });
  step("it added back", 12, (files) => ({
    ...files,
    "src/lib/format.ts": notesApp["src/lib/format.ts"] ?? "",
  }));
  step("a package imported before its approval", 13, (files) => ({
    ...files,
    "src/routes/b.tsx": `import dayjs from "dayjs";\n${files["src/routes/b.tsx"] ?? ""}export const today = dayjs();\n`,
  }));
  step(
    "the package approved",
    12,
    (files) => ({
      ...files,
      ".grasp/packages.d.ts": 'declare module "dayjs";\n',
    }),
    // An augmenting file changed (`augmenting`): whole.
    false
  );
  step("an App declaration file added", 12, (files) => ({
    ...files,
    "src/money.d.ts": "type Cents = number;\n",
  }));
  step("the page with errors removed", 0, (files) => {
    const {
      "src/routes/mistaken.tsx": _mistaken,
      "src/money.d.ts": _money,
      ...rest
    } = files;
    return rest;
  });
  return steps;
};

/**
 * Each of `steps` checked whole, and incrementally from the state the
 * check of the step before left: whether the two found the same, how many
 * diagnostics the whole check found, and whether a state was left.
 */
const againstWhole = (
  steps: readonly [string, Record<string, string>, number, boolean][]
) => {
  let state: Uint8Array | undefined;
  return steps.map(([step, files]) => {
    const request = pagesRequest(files);
    const whole = typeCheck(tsrs, kit, request);
    const incremental = typeCheck(tsrs, kit, {
      ...request,
      incremental: state === undefined ? {} : { state },
    });
    ({ state } = incremental);
    return {
      step,
      same: isDeepStrictEqual(incremental.diagnostics, whole.diagnostics),
      errors: whole.diagnostics.length,
      kept: incremental.state !== undefined,
      fromState: incremental.fromState === true,
    };
  });
};

/** What `againstWhole` finds of `steps` when every incremental check finds what a whole one does. */
const expectedOf = (
  steps: readonly [string, Record<string, string>, number, boolean][]
) =>
  steps.map(([step, , errors, fromState]) => ({
    step,
    same: true,
    errors,
    kept: true,
    fromState,
  }));

/** `files` with their route tree, as the compiler's pages build makes it (route-tree.ts). */
const routed = async (
  files: Record<string, string>
): Promise<Record<string, string>> => {
  const tree = await routeTree(files);
  return tree.source === undefined
    ? files
    : { ...files, ...tree.routes, [routeTreePath]: tree.source };
};

/** A page at `/${name}` linking to `/${to}`. */
const linkingPage = (
  name: string,
  to: string
): string => `import { createFileRoute, Link } from "@tanstack/react-router";

function Page${name.toUpperCase()}() {
  return <Link to="/${to}">On</Link>;
}

export const Route = createFileRoute("/${name}")({ component: Page${name.toUpperCase()} });
`;

/** A module that augments `./config` with `body`. */
const augment = (body: string): string =>
  `export {};\ndeclare module "./config" {\n  ${body}\n}\n`;

/**
 * Each step of pages in which one file augments another's module, the
 * route tree registers the routes with the router (an augmentation of it
 * too), and a global script declares what a page reads, with how many
 * diagnostics a whole check finds: what tsc's incremental state misses
 * should a check start from it (the augmented file keeps what it found).
 */
const augmentingSteps = async (): Promise<
  [string, Record<string, string>, number, boolean][]
> => {
  const config = `export interface Base { v: string }
export interface Other { v: number }
export interface Settings extends Base { theme: string }
export const defaults: Settings = { v: "1", theme: "dark", size: 1 };
`;
  const pages = {
    "src/lib/config.ts": config,
    "src/lib/use.ts": `import { defaults } from "./config";\nexport const theme: string = defaults.theme;\n`,
    "src/routes/__root.tsx": `import { createRootRoute, Outlet } from "@tanstack/react-router";\n\nexport const Route = createRootRoute({ component: Outlet });\n`,
    "src/routes/a.tsx": linkingPage("a", "b"),
    "src/globals.d.ts": "declare const APP_VERSION: string;\n",
    "src/lib/version.ts": "export const version: string = APP_VERSION;\n",
    "src/x.ts": "export const x = 1;\n",
  };
  const steps: [string, Record<string, string>, number, boolean][] = [];
  const step = async (
    name: string,
    errors: number,
    edit: (files: Record<string, string>) => Record<string, string>,
    fromState = steps.length > 0
  ) => {
    const before = steps.at(-1)?.[1] ?? pages;
    steps.push([name, await routed(edit({ ...before })), errors, fromState]);
  };
  await step(
    "first: an excess member, a link to no route",
    2,
    (files) => files
  );
  await step(
    "an augmentation supplies the member",
    1,
    (files) => ({
      ...files,
      "src/lib/augment.ts": augment("interface Settings { size: number }"),
    }),
    // An augmenting file changed (`augmenting`): whole.
    false
  );
  await step("an unrelated edit", 1, (files) => ({
    ...files,
    "src/x.ts": "export const x = 2;\n",
  }));
  await step(
    "the augmentation's member of another type",
    2,
    (files) => ({
      ...files,
      "src/lib/augment.ts": augment("interface Settings { size: string }"),
    }),
    // An augmenting file changed (`augmenting`): whole.
    false
  );
  await step(
    "the augmentation adds a member the value lacks",
    2,
    (files) => ({
      ...files,
      "src/lib/augment.ts": augment(
        "interface Settings { size: number; label: string }"
      ),
    }),
    // An augmenting file changed (`augmenting`): whole.
    false
  );
  await step(
    "the augmentation adds a conflicting base",
    2,
    (files) => ({
      ...files,
      "src/lib/augment.ts": augment(
        "interface Settings extends Other { size: number }"
      ),
    }),
    // An augmenting file changed (`augmenting`): whole.
    false
  );
  await step(
    "the augmentation removed",
    2,
    (files) => {
      const { "src/lib/augment.ts": _augment, ...rest } = files;
      return rest;
    },
    // An augmenting file changed (`augmenting`): whole.
    false
  );
  await step(
    "the route a page links to added",
    1,
    (files) => ({
      ...files,
      "src/routes/b.tsx": linkingPage("b", "a"),
    }),
    // An augmenting file changed (`augmenting`): whole.
    false
  );
  await step("a global script's declaration changed", 2, (files) => ({
    ...files,
    "src/globals.d.ts": "declare const APP_VERSION: number;\n",
  }));
  return steps;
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
      const index: unknown = JSON.parse(
        readFileSync(path.join(release, compilerAssets.typesIndex), "utf-8")
      );
      kit = {
        // SAFETY: the release's own index, as build.ts writes it.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        ...(index as KitTypesIndex),
        blob: readFileSync(path.join(release, compilerAssets.types)),
      };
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
          kitTypesOf(kitFiles, {}),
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

    describe("an incremental check", () => {
      it("finds what a whole check of the same files finds after every kind of edit, from the state the check before left", () => {
        const steps = incrementalSteps();
        expect(againstWhole(steps)).toStrictEqual(expectedOf(steps));
      });

      it("finds what a whole check finds as a file augments another module, the route tree included, or a global script changes", async () => {
        const steps = await augmentingSteps();
        expect(againstWhole(steps)).toStrictEqual(expectedOf(steps));
      });

      it("checks whole, and finds the same, from a state that isn't one or is another check's", () => {
        const [[, files] = ["", {}]] = incrementalSteps();
        const request = pagesRequest(files);
        const whole = typeCheck(tsrs, kit, request);
        const server = typeCheck(tsrs, kit, {
          ...typeCheckRequest(
            { ...helloServer(), "server/wrong.ts": mistakenServer },
            appCodeTarget
          ),
          incremental: {},
        });
        const from = (state: Uint8Array) =>
          typeCheck(tsrs, kit, { ...request, incremental: { state } })
            .diagnostics;

        expect({
          garbage: from(encoder.encode("{ not a state")),
          truncated: from(
            (
              typeCheck(tsrs, kit, { ...request, incremental: {} }).state ??
              new Uint8Array()
            ).subarray(0, 100)
          ),
          anotherCheck: from(server.state ?? new Uint8Array()),
        }).toStrictEqual({
          garbage: whole.diagnostics,
          truncated: whole.diagnostics,
          anotherCheck: whole.diagnostics,
        });
      });

      it("keeps nothing when it isn't asked to", () => {
        const [[, files] = ["", {}]] = incrementalSteps();
        expect(typeCheck(tsrs, kit, pagesRequest(files)).state).toBeUndefined();
      });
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
