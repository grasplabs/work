import { describe, expect, it } from "vite-plus/test";

import { tsrsWasmModule } from "../tsrs-wasm/wasm.ts";
import {
  diagnosticsOfRun,
  kitTypesOf,
  pageTarget,
  typeCheck,
  typeCheckRequest,
} from "./type-check.ts";
import type { KitTypes, TscRun, TypeTarget } from "./type-check.ts";

// The type check on its own: tsrs's WebAssembly, run in memory over a kit
// of two packages, one the App is given and one it isn't. Whatever syntax
// names a module, here an import inside an ambient module, which no import
// check collects, resolution alone decides. Builds hold every App file to
// it through the checker's isolate (apps/core/test/type-check-parity.test.ts).

// The module the checker's isolate runs (tsrs-wasm/), compiled as Node
// compiles it.
const tsrs = await tsrsWasmModule();

const encoder = new TextEncoder();

/** A part of a kit of `files`, by path, that resolves `resolved`. */
const kitPart = (
  files: Readonly<Record<string, string>>,
  resolved: Readonly<Record<string, string>>
): KitTypes =>
  kitTypesOf(
    Object.fromEntries(
      Object.entries(files).map(([file, text]) => [file, encoder.encode(text)])
    ),
    resolved
  );

// In two parts, as a release ships the kit's types: one's module reads
// the other's.
const kit = [
  kitPart(
    {
      "/node_modules/given/package.json":
        '{ "name": "given", "types": "index.d.ts" }',
      "/node_modules/given/index.d.ts":
        'import type { Hidden } from "hidden";\nexport type Given = 1;\nexport type Through = Hidden;\n',
    },
    { given: "/node_modules/given/index.d.ts" }
  ),
  kitPart(
    {
      "/node_modules/hidden/package.json":
        '{ "name": "hidden", "types": "index.d.ts" }',
      // An error of the kit's own, which never counts.
      "/node_modules/hidden/index.d.ts":
        "export type Hidden = 2;\nexport const broken: Missing;\n",
    },
    { hidden: "/node_modules/hidden/index.d.ts" }
  ),
];

const given = pageTarget(new Set(["given"]));

/** `files` checked for `target`, as `file:line:column rule`. */
const checked = (
  files: Record<string, string>,
  target?: TypeTarget
): string[] =>
  typeCheck(tsrs, kit, typeCheckRequest(files, target)).diagnostics.map(
    ({ file, line, column, rule }) =>
      `${file ?? "(App)"}:${line ?? 0}:${column ?? 0} ${rule}`
  );

const reaching = {
  "probe.d.ts": `declare module "probe" {
  import type { Hidden } from "hidden";
  import type { Given } from "given";
  export type Reached = [Hidden, Given];
}
`,
  "in-namespace.d.ts": `declare namespace Probe {
  type Hidden = typeof import("hidden");
}
`,
  // Paths into the kit's packages, where a check that resolves any of
  // them has them, and where one that resolves only some hides them.
  "by-path.ts": `import type { Hidden } from "./node_modules/hidden/index";
export type ByPath = Hidden;
`,
  "by-hidden-path.ts": `import type { Hidden } from "./.kit/node_modules/hidden/index";
export type ByHiddenPath = Hidden;
`,
  "by-bare-path.ts": `import type { Hidden } from ".kit/node_modules/hidden/index";
export type ByBarePath = Hidden;
`,
};

describe("what an App file's types resolve to", () => {
  it("is only the App's files and the modules it is given, by name, where its kit's own files resolve what they import", () => {
    expect({
      // A relative path to where the check hides the kit resolves: each
      // file's compile refuses a type's path that isn't an App file
      // (imports.ts `typeFileError`, `pageTypeImportError`), and a
      // compile error fails the build whatever the check says.
      given: checked(reaching, given),
      // Without the bound, TypeScript resolves all of the kit by name and
      // by path; never what is no file.
      unbounded: checked(reaching),
    }).toStrictEqual({
      given: [
        "by-bare-path.ts:1:29 TS2307",
        "by-path.ts:1:29 TS2307",
        "in-namespace.d.ts:2:31 TS2307",
        "probe.d.ts:2:31 TS2307",
      ],
      unbounded: [
        "by-bare-path.ts:1:29 TS2307",
        "by-hidden-path.ts:1:29 TS2307",
      ],
    });
  });

  it("reads a module it is given through the kit's own files, which resolve what it isn't", () => {
    expect(
      checked(
        {
          "uses.ts":
            'import type { Through } from "given";\nexport const wrong: Through = 3;\n',
        },
        given
      )
    ).toStrictEqual(["uses.ts:2:14 TS2322"]);
  });
});

describe("what a check counts", () => {
  it("is the App's files' diagnostics, its declarations' among them, never the kit's", () => {
    expect({
      // The kit's own error, with an App declaration file and without.
      withDeclarations: checked(
        { "types.d.ts": "export interface Wrong {\n  field: Absent;\n}\n" },
        given
      ),
      without: checked({ "fine.ts": "export const fine = 1;\n" }, given),
    }).toStrictEqual({
      withDeclarations: ["types.d.ts:2:10 TS2304"],
      without: [],
    });
  });

  it("locates a diagnostic by UTF-16 column, as an editor does", () => {
    expect(
      checked({
        "face.ts": 'const face = "😀😀"; export const n: number = face;\n',
      })
    ).toStrictEqual(["face.ts:1:35 TS2322"]);
  });

  it("says a diagnostic's whole chain, and names the kit's modules where they were before it hid them", () => {
    const [diagnostic] = typeCheck(
      tsrs,
      kit,
      typeCheckRequest(
        {
          "chain.ts":
            'import * as given from "given";\nexport const wrong: { a: { b: string } } = { a: { b: 1 } };\nexport const named: number = given;\n',
        },
        given
      )
    ).diagnostics;
    expect(diagnostic?.message).toBe(
      "Type 'number' is not assignable to type 'string'."
    );
    expect(
      typeCheck(
        tsrs,
        kit,
        typeCheckRequest(
          {
            "named.ts":
              'import * as given from "given";\nexport const named: number = given;\n',
          },
          given
        )
      ).diagnostics.map(({ message }) => message)
    ).toStrictEqual([
      `Type 'typeof import("/node_modules/given/index")' is not assignable to type 'number'.`,
    ]);
  });

  it("fails on the program's own errors, its options' among them", () => {
    expect(
      typeCheck(
        tsrs,
        kit,
        typeCheckRequest(
          { "fine.ts": "export const fine = 1;\n" },
          { options: { ...given.options, strict: "yes" }, mapped: new Set() }
        )
      ).diagnostics.map(({ file, rule, severity }) => ({
        file,
        rule,
        severity,
      }))
    ).toStrictEqual([{ file: undefined, rule: "TS5024", severity: "error" }]);
  });

  it("refuses to read anything but the App's TypeScript, never a file where the kit or its own settings go", () => {
    const strays: Record<string, string>[] = [
      { "node_modules/given/index.d.ts": "export type Given = 2;\n" },
      { ".kit/node_modules/given/index.d.ts": "export type Given = 2;\n" },
      { "tsconfig.json": "{}" },
      { "/absolute.ts": "export {};\n" },
      // Paths that lead into the kit as its file system reads them.
      { "node_modules\\given\\index.d.ts": "export type Given = 2;\n" },
      { "src/../node_modules/given/index.d.ts": "export type Given = 2;\n" },
      { "./src/given.ts": "export type Given = 2;\n" },
    ];
    expect(
      strays.map((files) =>
        typeCheck(tsrs, kit, typeCheckRequest(files, given)).diagnostics.map(
          ({ rule, severity }) => `${rule} ${severity}`
        )
      )
    ).toStrictEqual(strays.map(() => ["check error"]));
  });
});

/** A run of `exitCode` that replied `diagnostics`, said nothing and grew to 32 MiB. */
const run = (exitCode: number, diagnostics?: unknown[]): TscRun => ({
  exitCode,
  reply:
    diagnostics === undefined
      ? new Uint8Array()
      : new TextEncoder().encode(JSON.stringify(diagnostics)),
  stderr: "",
  memoryBytes: 32 * 1024 * 1024,
});

/** What reading `tsc` of the App's `paths` says, as `rule severity`. */
const read = (
  tsc: TscRun,
  paths: readonly string[] = ["a.ts"],
  unreported: readonly string[] = []
): string[] =>
  diagnosticsOfRun(tsc, {
    files: Object.fromEntries(paths.map((path) => [path, new Uint8Array()])),
    root: "/.kit/node_modules/",
    unreported,
  }).map(({ rule, severity }) => `${rule} ${severity}`);

/**
 * tsrs's host's words for a trap (`@tsrs/wasm/core`), after what the
 * module said before it: Rust's allocator's, for memory it couldn't have.
 */
const trapped = (cause: string, said = "") =>
  `${said}error: tsrs.wasm trapped (${cause}); a stack overflow on deeply nested code or running out of memory are the usual causes\n`;

/** A run that crashed as its allocator asked for 2,160,000 bytes more than it had grown to, `memoryBytes`. */
const allocationFailed = (memoryBytes: number): TscRun => ({
  ...run(5),
  stderr: trapped(
    "RuntimeError: unreachable",
    "memory allocation of 2160000 bytes failed\nnote: run with `RUST_BACKTRACE=1` environment variable to display a backtrace\n"
  ),
  memoryBytes,
});

/** As a check stopped at the ceiling grew (measured on the pinned module, November 2026). */
const atTheCeiling = allocationFailed(97_255_424);

/** An error of tsc's in `fileName`. */
const errorIn = (fileName: string) => ({
  fileName,
  pos: 0,
  end: 1,
  code: 2322,
  category: 1,
  text: "Type 'string' is not assignable to type 'number'.",
});

describe("a run of tsc", () => {
  const kitError = {
    fileName: "/.kit/node_modules/hidden/index.d.ts",
    pos: 0,
    end: 1,
    code: 2304,
    category: 1,
    text: "Cannot find name 'Missing'.",
  };

  it("passes only a clean exit, or a failure some error explains, the kit's included", () => {
    expect({
      clean: read(run(0)),
      failedEmpty: read(run(1)),
      failedWarned: read(run(2, [{ ...kitError, category: 0 }])),
      failedOnTheKit: read(run(2, [kitError])),
      crashed: read(run(5)),
      invalidProject: read(run(3, [kitError])),
      unreadable: diagnosticsOfRun(
        { ...run(0), reply: new TextEncoder().encode("{") },
        { files: {}, root: "/.kit/node_modules/" }
      ).map(({ rule, severity }) => `${rule} ${severity}`),
    }).toStrictEqual({
      clean: [],
      failedEmpty: ["check error"],
      failedWarned: ["check error"],
      // The kit's own error is never the App's; the failure has its cause.
      failedOnTheKit: [],
      crashed: ["check error"],
      invalidProject: ["check error"],
      unreadable: ["check error"],
    });
  });

  it("reports of a check of the App's declaration files alone only those files, and of any other check every App file", () => {
    const files = ["src/types.d.ts", "src/env.ts", "src/routes/a.tsx"];
    const tsc = run(2, [errorIn("/src/types.d.ts"), errorIn("/src/env.ts")]);
    const said = (part?: string[]) =>
      diagnosticsOfRun(tsc, {
        files: Object.fromEntries(
          files.map((path) => [path, new Uint8Array()])
        ),
        root: "/.kit/node_modules/",
        ...(part === undefined ? {} : { part }),
      }).map(({ file }) => file);
    expect({
      declarations: said(["src/types.d.ts"]),
      pages: said(["src/routes/a.tsx"]),
      whole: said(),
    }).toStrictEqual({
      // The script is read only as far as the declaration reaches: its
      // whole check reports it.
      declarations: ["src/types.d.ts"],
      pages: ["src/types.d.ts", "src/env.ts"],
      whole: ["src/types.d.ts", "src/env.ts"],
    });
  });

  it("says only a check of the App's own code that ran into the ceiling is past the App's limit, and every other crash a stop that's checked again", () => {
    const pages = ["src/routes/index.tsx"];
    expect({
      pagesAtTheCeiling: read(atTheCeiling, pages),
      serverCodeAtTheCeiling: read(atTheCeiling, [
        "server/deals.ts",
        "tests/deals.test.ts",
      ]),
      // The host refused memory well under the ceiling: not the App's.
      belowTheCeiling: read(allocationFailed(48 * 1024 * 1024), pages),
      // Whether V8's stack runs out depends on how far the isolate has
      // compiled the module, not on the files alone.
      outOfTheEnginesStack: read(
        {
          ...run(5),
          stderr: trapped("RangeError: Maximum call stack size exceeded"),
        },
        pages
      ),
      // Past the module's own stack, or a fault of tsrs's.
      outOfBounds: read(
        {
          ...run(5),
          stderr: trapped("RuntimeError: memory access out of bounds"),
        },
        pages
      ),
      trappedOtherwise: read(
        { ...run(5), stderr: trapped("RuntimeError: unreachable") },
        pages
      ),
      // The host's own code (a generated workflow's): its stops are tried
      // again, never a verdict.
      hostCodeAtTheCeiling: read(atTheCeiling, [".grasp/workflow.ts"]),
      // Only files whose diagnostics another check reports.
      othersAtTheCeiling: read(
        atTheCeiling,
        ["server/deals.ts"],
        ["server/deals.ts"]
      ),
    }).toStrictEqual({
      pagesAtTheCeiling: ["limits error"],
      serverCodeAtTheCeiling: ["limits error"],
      belowTheCeiling: ["check error"],
      outOfTheEnginesStack: ["check error"],
      outOfBounds: ["check error"],
      trappedOtherwise: ["check error"],
      hostCodeAtTheCeiling: ["check error"],
      othersAtTheCeiling: ["check error"],
    });
  });

  it("names what ran into the ceiling, and what to do, by what was checked", () => {
    const said = (
      paths: readonly string[],
      unreported: string[] = [],
      part?: string[]
    ) =>
      diagnosticsOfRun(atTheCeiling, {
        files: Object.fromEntries(
          paths.map((path) => [path, new Uint8Array()])
        ),
        root: "/.kit/node_modules/",
        unreported,
        ...(part === undefined ? {} : { part }),
      }).map(({ message }) => message);
    const cause =
      "needs more memory than one check may use. A type that keeps expanding, one very large type these files share or code nested very deeply is the usual cause.";
    expect({
      pages: said(
        [
          "src/routes/orders/index.tsx",
          "src/routes/orders/$id.tsx",
          "server/orders.ts",
          "server/_generated/api.ts",
        ],
        ["server/orders.ts"]
      ),
      onePage: said(["src/routes/index.tsx"]),
      serverCode: said(["server/orders.ts", "tests/orders.test.ts"]),
      // The App's whole check, its declaration files checked on their own:
      // by its folder, as any whole check.
      wholeWithDeclarations: said(
        ["src/routes/a.tsx", "src/routes/b.tsx", "src/types.d.ts"],
        [],
        ["src/routes/a.tsx", "src/routes/b.tsx"]
      ),
      // One part of the App's check (check-parts.ts): its own pages, by
      // name, as the other parts' pages share their folder.
      part: said(
        [
          "src/routes/orders.index.tsx",
          "src/routes/orders.$id.tsx",
          "src/routes/people.index.tsx",
          "src/lib/format.ts",
        ],
        ["src/routes/people.index.tsx"],
        ["src/routes/orders.$id.tsx", "src/routes/orders.index.tsx"]
      ),
    }).toStrictEqual({
      pages: [
        `The type check of src/routes/orders/ (2 files and what they import) ${cause} Split the pages, or simplify the types they share.`,
      ],
      onePage: [
        `The type check of src/routes/ (1 file and what it imports) ${cause} Split the pages, or simplify the types they share.`,
      ],
      serverCode: [
        `The type check of the App's server code (2 files and what they import) ${cause} Simplify the types the server code and its tests share.`,
      ],
      wholeWithDeclarations: [
        `The type check of src/ (3 files and what they import) ${cause} Split the pages, or simplify the types they share.`,
      ],
      part: [
        `The type check of src/routes/orders.$id.tsx and src/routes/orders.index.tsx (2 files and what they import) ${cause} Split the pages, or simplify the types they share.`,
      ],
    });
  });
});

describe("where a diagnostic is in a file", () => {
  // The App's files reach tsrs as UTF-8 (`typeCheckRequest`), and the web
  // shows a diagnostic at its line and its column in UTF-16 units, as
  // tsrs counts them. Each expectation is what the checker of the release
  // before files went as bytes, which handed tsrs the text, said of the
  // same files (November 2026).
  it("is where it was in the text, whatever its characters and line breaks", () => {
    expect(
      checked(
        {
          "src/bom.ts": '\uFEFFexport const bom: number = "x";\n',
          "src/crlf.ts":
            '// one\r\n// two\r\nexport const crlf: number = "x";\r\nexport const crlfToo: boolean = 1;\r\n',
          "src/wide.ts":
            '// é ü 中文 😀\nexport const wide: "a" = "é中😀"; export const after: boolean = 1;\n',
          // Half a surrogate pair, which UTF-8 can't hold, is U+FFFD there.
          "src/lone.ts":
            'export const lone: "a" = "\uD800"; export const loneAfter: number = "x";\nexport const pair: number = "\uD83D\uDE00\uDC00";\n',
          "src/separators.ts":
            '// a\u2028b\u2029c\nexport const separated: number = "x";\n',
          "src/mixed.ts":
            '\uFEFF// é\r\n/* 😀\u2028 */ export const mixed: number = "中";\r\n',
        },
        given
      )
    ).toStrictEqual([
      "src/bom.ts:1:14 TS2322",
      "src/crlf.ts:3:14 TS2322",
      "src/crlf.ts:4:14 TS2322",
      "src/lone.ts:1:14 TS2322",
      "src/lone.ts:1:44 TS2322",
      "src/lone.ts:2:14 TS2322",
      "src/mixed.ts:3:18 TS2322",
      "src/separators.ts:2:1 TS2304",
      "src/separators.ts:3:1 TS2304",
      "src/separators.ts:4:14 TS2322",
      "src/wide.ts:2:14 TS2322",
      "src/wide.ts:2:47 TS2322",
    ]);
  });

  it("is said with the characters it names", () => {
    expect(
      typeCheck(
        tsrs,
        kit,
        typeCheckRequest(
          {
            "src/wide.ts": 'export const wide: "a" = "é中😀";\n',
            "src/lone.ts": 'export const lone: "a" = "\uD800";\n',
          },
          given
        )
      ).diagnostics.map(({ message }) => message)
    ).toStrictEqual([
      `Type '"\uFFFD"' is not assignable to type '"a"'.`,
      `Type '"é中😀"' is not assignable to type '"a"'.`,
    ]);
  });

  it("is found in the file's text where tsrs gives only its offset", () => {
    const text = "\uFEFFé😀\r\n\uD800ab";
    const [found] = diagnosticsOfRun(
      {
        exitCode: 1,
        reply: new TextEncoder().encode(
          JSON.stringify([
            {
              fileName: "/a.ts",
              pos: text.indexOf("b"),
              end: text.indexOf("b") + 1,
              code: 2304,
              category: 1,
              text: "Cannot find name 'b'.",
            },
          ])
        ),
        stderr: "",
        memoryBytes: 32 * 1024 * 1024,
      },
      {
        files: { "a.ts": new TextEncoder().encode(text) },
        root: "/.kit/node_modules/",
      }
    );
    expect(found).toMatchObject({ file: "a.ts", line: 2, column: 3 });
  });
});

describe("unused names in App code", () => {
  it("are never type errors, so one mid-edit stops no build: the lint reports them", () => {
    const found = typeCheck(
      tsrs,
      kit,
      typeCheckRequest(
        {
          "src/components/total.ts": `import type { Given } from "given";

export const total = (ctx: number, row: number, spare: number): number => {
  const left = 1;
  return row;
};
`,
        },
        given
      )
    ).diagnostics;

    expect(found).toStrictEqual([]);
  });
});
