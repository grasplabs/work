import { describe, expect, it } from "vite-plus/test";

import { tsrsWasmModule } from "../tsrs-wasm/wasm.ts";
import {
  diagnosticsOfRun,
  kitTypesOf,
  pageTarget,
  typeCheck,
  typeCheckRequest,
} from "./type-check.ts";
import type { TypeTarget } from "./type-check.ts";

// The type check on its own: tsrs's WebAssembly, run in memory over a kit
// of two packages, one the App is given and one it isn't. Whatever syntax
// names a module, here an import inside an ambient module, which no import
// check collects, resolution alone decides. Builds hold every App file to
// it through the checker's isolate (apps/core/test/type-check-parity.test.ts).

// The module the checker's isolate runs (tsrs-wasm/), compiled as Node
// compiles it.
const tsrs = await tsrsWasmModule();

const encoder = new TextEncoder();

const kit = kitTypesOf(
  Object.fromEntries(
    Object.entries({
      "/node_modules/given/package.json":
        '{ "name": "given", "types": "index.d.ts" }',
      "/node_modules/given/index.d.ts":
        'import type { Hidden } from "hidden";\nexport type Given = 1;\nexport type Through = Hidden;\n',
      "/node_modules/hidden/package.json":
        '{ "name": "hidden", "types": "index.d.ts" }',
      // An error of the kit's own, which never counts.
      "/node_modules/hidden/index.d.ts":
        "export type Hidden = 2;\nexport const broken: Missing;\n",
    }).map(([file, text]) => [file, encoder.encode(text)])
  ),
  {
    given: "/node_modules/given/index.d.ts",
    hidden: "/node_modules/hidden/index.d.ts",
  }
);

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

/** What reading a run of `exitCode` that replied `diagnostics` and said `stderr` says, as `rule severity`. */
const read = (
  exitCode: number,
  diagnostics?: unknown[],
  stderr = ""
): string[] =>
  diagnosticsOfRun(
    {
      exitCode,
      reply:
        diagnostics === undefined
          ? new Uint8Array()
          : new TextEncoder().encode(JSON.stringify(diagnostics)),
      stderr,
    },
    { files: { "a.ts": new Uint8Array() }, root: "/.kit/node_modules/" }
  ).map(({ rule, severity }) => `${rule} ${severity}`);

describe("a run of tsc", () => {
  const kitError = {
    fileName: "/.kit/node_modules/hidden/index.d.ts",
    pos: 0,
    end: 1,
    code: 2304,
    category: 1,
    text: "Cannot find name 'Missing'.",
  };

  it("passes only a clean exit, or a failure some error explains, the kit's included, and says a run out of room is the App's limit", () => {
    expect({
      clean: read(0),
      failedEmpty: read(1),
      failedWarned: read(2, [{ ...kitError, category: 0 }]),
      failedOnTheKit: read(2, [kitError]),
      crashed: read(5),
      // tsrs's host's words for a trap (`@tsrs/wasm/core`), after Rust's
      // allocator's for memory past the module's ceiling.
      outOfMemory: read(
        5,
        undefined,
        "memory allocation of 4194304 bytes failed\nerror: tsrs.wasm trapped (RuntimeError: unreachable); a stack overflow on deeply nested code or running out of memory are the usual causes\n"
      ),
      outOfItsStack: read(
        5,
        undefined,
        "error: tsrs.wasm trapped (RuntimeError: memory access out of bounds); a stack overflow on deeply nested code or running out of memory are the usual causes\n"
      ),
      outOfTheEnginesStack: read(
        5,
        undefined,
        "error: tsrs.wasm trapped (RangeError: Maximum call stack size exceeded); a stack overflow on deeply nested code or running out of memory are the usual causes\n"
      ),
      trappedOtherwise: read(
        5,
        undefined,
        "error: tsrs.wasm trapped (RuntimeError: unreachable); a stack overflow on deeply nested code or running out of memory are the usual causes\n"
      ),
      invalidProject: read(3, [kitError]),
      unreadable: diagnosticsOfRun(
        { exitCode: 0, reply: new TextEncoder().encode("{"), stderr: "" },
        { files: {}, root: "/.kit/node_modules/" }
      ).map(({ rule, severity }) => `${rule} ${severity}`),
    }).toStrictEqual({
      clean: [],
      failedEmpty: ["check error"],
      failedWarned: ["check error"],
      // The kit's own error is never the App's; the failure has its cause.
      failedOnTheKit: [],
      crashed: ["check error"],
      outOfMemory: ["limits error"],
      outOfItsStack: ["limits error"],
      outOfTheEnginesStack: ["limits error"],
      trappedOtherwise: ["check error"],
      invalidProject: ["check error"],
      unreadable: ["check error"],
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
