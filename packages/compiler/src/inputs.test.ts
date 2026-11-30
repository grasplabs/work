import { pageDataModelStandIn } from "@grasp-os/runtime/host";
import { appLimits, appManifestMaxBytes } from "@grasp-os/shared/app-limits";
import { describe, expect, it } from "vite-plus/test";

import { appCodeLimitErrors, buildFiles } from "./inputs.ts";

// What a build of an App's server code takes, on its own: pure, so tested
// in isolation. The App's own files keep the App's limits; the modules
// the host generates (`.grasp/`) are held to a bound of their own: at
// most 8 of them, each at most 4 times the largest manifest the platform
// accepts, and 8 times it together.

const most = {
  files: 8,
  length: 4 * appManifestMaxBytes,
  total: 8 * appManifestMaxBytes,
};

/** The modules the host generates, `count` of them, each `length` long. */
const generated = (count: number, length: number): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: count }, (_unused, index) => [
      `.grasp/module-${index}.ts`,
      "x".repeat(length),
    ])
  );

/** Which files the diagnostics name, with no file as "build". */
const named = (files: Record<string, string>): string[] =>
  appCodeLimitErrors(files).map((diagnostic) => diagnostic.file ?? "build");

describe("the modules the host generates for a build", () => {
  it("are taken up to their own bound, on top of an App at its limits", () => {
    const own = Object.fromEntries(
      Array.from({ length: appLimits.files }, (_unused, index) => [
        `server/file-${index}.ts`,
        "x".repeat(appLimits.totalLength / appLimits.files),
      ])
    );
    expect(named({ ...own, ...generated(2, most.length) })).toStrictEqual([]);
  });

  it("are refused past their count", () => {
    expect(named(generated(most.files + 1, 1))).toStrictEqual(["build"]);
  });

  it("are refused when one is past its length", () => {
    expect(
      named({
        ...generated(1, 1),
        ".grasp/large.ts": "x".repeat(most.length + 1),
      })
    ).toStrictEqual([".grasp/large.ts"]);
  });

  it("are refused when together they are past their total", () => {
    const each = Math.floor(most.total / 3) + 1;
    expect(each).toBeLessThanOrEqual(most.length);
    expect(named(generated(3, each))).toStrictEqual(["build"]);
  });

  it("never lend the App's own files room past the App's limits", () => {
    const own = Object.fromEntries(
      Array.from({ length: appLimits.files + 1 }, (_unused, index) => [
        `server/file-${index}.ts`,
        "",
      ])
    );
    expect(named(own)).toStrictEqual(["build"]);
  });
});

// Which data model a pages check is given: the host's plain one, unless
// an App file the check reads may reach `DataModel`, which only the
// schema's own has.

/** The host's plain data model, as a build is handed it. */
const plain =
  '// The host\'s data model, as plain types.\nexport type TableNames = "notes";\n';

/** An App with a page that calls the references, beside `files`. */
const appWith = (files: Record<string, string>): Record<string, string> => ({
  "grasp.config.ts": "export default {};\n",
  "server/schema.ts": "export default {};\n",
  "server/notes.ts":
    'import type { Doc } from "@server/_generated/dataModel";\n\nexport type Note = Doc<"notes">;\n',
  "server/_generated/api.ts": "export const api = {};\n",
  ".grasp/dataModel.ts": plain,
  "src/routes/index.tsx": `import { api } from "@server/_generated/api";
import type { Doc, Id } from "@server/_generated/dataModel";
import { type TableNames } from "@server/_generated/dataModel";

export const calls = api;
export type Row = [Doc<"notes">, Id<"notes">, TableNames];
`,
  ...files,
});

/** The data model `files`' pages check is given: the host's or the schema's. */
const dataModelOf = (files: Record<string, string>): string => {
  const given = buildFiles(appWith(files))[".grasp/dataModel.ts"];
  if (given === plain) {
    return "host's";
  }
  return given === pageDataModelStandIn ? "schema's" : "neither";
};

describe("the data model a pages check is given", () => {
  it("is the host's plain one while App files import its other names by name", () => {
    expect(dataModelOf({})).toBe("host's");
  });

  it.each([
    [
      "a root declaration file names it, and a page only what it exports",
      {
        "types.d.ts":
          'import type { DataModel } from "@server/_generated/dataModel";\n\nexport type Tables = keyof DataModel;\n',
        "src/components/tables.ts":
          'import type { Tables } from "../../types";\n\nexport const table: Tables = "notes";\n',
      },
    ],
    [
      "server code a reference's type reads names it",
      {
        "server/model.ts":
          'import type { DataModel } from "@server/_generated/dataModel";\n\nexport type Tables = keyof DataModel;\n',
      },
    ],
    [
      "a file imports the module as a namespace",
      {
        "src/lib/model.ts":
          'import type * as model from "@server/_generated/dataModel";\n\nexport type Tables = keyof model.Data\\u004dodel;\n',
      },
    ],
    [
      "a file re-exports it",
      {
        "src/lib/model.ts":
          'export type { DataModel } from "@server/_generated/dataModel";\n',
      },
    ],
    [
      "a file re-exports the whole module",
      {
        "src/lib/model.ts": 'export * from "@server/_generated/dataModel";\n',
      },
    ],
    [
      "a file reads the module through an import() type",
      {
        "src/lib/model.ts":
          'export type Model = typeof import("@server/_generated/dataModel");\n',
      },
    ],
    [
      "a file imports a name written with an escape",
      {
        "src/lib/model.ts":
          'import type { Data\\u004dodel } from "@server/_generated/dataModel";\n',
      },
    ],
  ])("is the schema's own when %s", (_case, files) => {
    expect(dataModelOf(files)).toBe("schema's");
  });
});
