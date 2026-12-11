import { describe, expect, it } from "vite-plus/test";

import {
  entryDigests,
  lookupsOf,
  moduleRecordOf,
  pageIncrementKeys,
  pageSources,
  recordText,
  resolutionsOf,
} from "./increments.ts";
import type { Lookup } from "./increments.ts";
import { buildFiles } from "./inputs.ts";
import {
  bundledPackagesOf,
  packageModuleNames,
  packageModulesFile,
  pageDataModel,
} from "./kit.ts";

// What a pages build may reuse of earlier ones (increments.ts): pure
// logic. Whole builds reusing them, against core's cache, are core's
// tests (apps/core/test/page-increments.test.ts).

describe("records handed to a build", () => {
  it("are used only as their own file's, shaped as a record", () => {
    const module = {
      path: "src/components/card.tsx",
      code: "export {};",
      app: [],
      kit: [],
      icons: [],
      candidates: [],
      calls: [],
      classes: [],
      styles: [],
      resolved: [["import", "../lib/format", "src/lib/format.ts", null, null]],
    };
    expect({
      module: moduleRecordOf(module, "src/components/card.tsx")?.path,
      otherFile: moduleRecordOf(module, "src/routes/index.tsx"),
      badCode: moduleRecordOf(
        { ...module, code: 1 },
        "src/components/card.tsx"
      ),
      unresolved: moduleRecordOf(
        { ...module, resolved: undefined },
        "src/components/card.tsx"
      ),
      badResolution: moduleRecordOf(
        { ...module, resolved: [["import", "./x", 1]] },
        "src/components/card.tsx"
      ),
    }).toStrictEqual({
      module: "src/components/card.tsx",
      otherFile: undefined,
      badCode: undefined,
      unresolved: undefined,
      badResolution: undefined,
    });
  });
});

describe("a record as core keeps it", () => {
  it("holds a file's class and style sites as they were, far within a Durable Object's 8 MB row at the App's limits", () => {
    // A file of under 200,000 characters writes up to 99,000 classes on
    // one kit component: as objects, each naming the component, 11 MB.
    const button = {
      name: "Button",
      module: "@grasp-os/app-kit/components/button",
    };
    const record = {
      path: "src/components/b.tsx",
      code: "x".repeat(200_000),
      app: [],
      kit: [],
      icons: [],
      candidates: [],
      calls: [],
      classes: [
        ...Array.from({ length: 99_000 }, (_, at) => ({
          name: "q",
          line: 3,
          column: 100_000 + at,
          component: button,
        })),
        { name: "flex", line: 4, column: 1 },
      ],
      styles: [
        { line: 5, column: 9, component: button },
        {
          line: 6,
          column: 9,
          component: {
            name: "Badge",
            module: "@grasp-os/app-kit/components/badge",
          },
        },
      ],
      resolved: [],
    };
    const text = recordText(record);

    expect(moduleRecordOf(JSON.parse(text), record.path)).toStrictEqual(record);
    expect(new TextEncoder().encode(text).length).toBeLessThan(2_000_000);
  });
});

const card =
  "export const Card = ({ title }: { title: string }) => <h2>{title}</h2>;\n";
const badge = "export const Badge = () => <span>New</span>;\n";

/** A page, a component and a declaration; with a second component, `base`. */
const withoutBadge: Readonly<Record<string, string>> = {
  "src/routes/index.tsx": `import { Badge } from "../components/badge";
import { Card } from "../components/card";

export const Desk = () => <Card title="Desk" />;
export const Mark = () => <Badge />;
`,
  "src/components/card.tsx": card,
  "src/money.d.ts": "type Cents = number;\n",
};
const base: Readonly<Record<string, string>> = {
  ...withoutBadge,
  "src/components/badge.tsx": badge,
};

/**
 * `files` with an approved package set of `graphHash`, as core hands it
 * over, each entry's module `code`.
 */
const withPackages = (
  files: Readonly<Record<string, string>>,
  graphHash: string,
  entries: readonly string[],
  /** Which build of the entries' files: another gives each another address. */
  build = "1"
): Record<string, string> => {
  // A stand-in for an address the builder names a file by its content.
  const addressOf = (entry: string): string =>
    [...new TextEncoder().encode(`${entry}:${build}`)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("")
      .padEnd(64, "0");
  return {
    ...files,
    [packageModulesFile]: JSON.stringify({
      graphHash,
      manifest: {
        files: entries.map((entry) => ({
          address: addressOf(entry),
          sha256: "0".repeat(64),
          size: 0,
          type: "js",
          imports: [],
          kit: [],
        })),
        entries: Object.fromEntries(
          entries.map((entry) => [
            entry,
            {
              file: addressOf(entry),
              exports: ["default"],
              commonJs: false,
              whole: false,
            },
          ])
        ),
        refused: {},
      },
    }),
  };
};

/** Each build's module keys, by path, for `files` as a preview's or not. */
const keysOf = async (
  files: Readonly<Record<string, string>>,
  preview = false
): Promise<Record<string, string>> => {
  const { modules } = await pageIncrementKeys(files, preview);
  return modules;
};

describe("a module's key", () => {
  it("is its own path and source, and whether it is a preview's: nothing else in the build", async () => {
    const before = await keysOf(base);
    const changed = async (
      files: Readonly<Record<string, string>>,
      preview = false
    ): Promise<string[]> =>
      Object.entries(await keysOf(files, preview))
        .filter(([path, key]) => before[path] !== key)
        .map(([path]) => path)
        .toSorted();

    expect({
      reordered: await changed(
        Object.fromEntries(Object.entries(base).toReversed())
      ),
      edited: await changed({
        ...base,
        "src/components/card.tsx": card.replace("h2", "h3"),
      }),
      added: await changed({
        ...base,
        "src/components/note.tsx": "export const Note = 1;\n",
      }),
      removed: await changed(withoutBadge),
      renamed: await changed({
        ...withoutBadge,
        "src/components/label.tsx": badge,
      }),
      declarationAdded: await changed({
        ...base,
        "src/dates.d.ts": "type Day = string;\n",
      }),
      packages: await changed(withPackages(base, "a".repeat(64), ["dayjs"])),
      preview: await changed(base, true),
    }).toStrictEqual({
      reordered: [],
      edited: ["src/components/card.tsx"],
      // What it names now resolves otherwise, each module's record says
      // (`resolutionsOf`): its key is the same.
      added: ["src/components/note.tsx"],
      removed: [],
      renamed: ["src/components/label.tsx"],
      declarationAdded: [],
      packages: [],
      preview: Object.keys(before).toSorted(),
    });
  });
});

/** The lookups of a pages build of `files`, as the compiler works them out. */
const lookupsFor = (files: Readonly<Record<string, string>>) => {
  const { [packageModulesFile]: bundled, ...given } = files;
  const approved = bundledPackagesOf(bundled);
  const { known, typeFiles } = pageSources(
    buildFiles(given),
    packageModuleNames(approved)
  );
  return lookupsOf(
    new Set(known),
    new Set(typeFiles),
    approved,
    entryDigests(approved)
  );
};

/** What each of `looked` resolves to from `path` in a build of `files`, each as its text. */
const answersOf = (
  files: Readonly<Record<string, string>>,
  path: string,
  looked: readonly Lookup[]
): string[] =>
  resolutionsOf(path, looked, lookupsFor(files)).map((each) =>
    JSON.stringify(each)
  );

/** What each of `looked` resolves to from `path` in a build of `files`, as one text. */
const resolved = (
  files: Readonly<Record<string, string>>,
  path: string,
  looked: readonly Lookup[]
): string => JSON.stringify(resolutionsOf(path, looked, lookupsFor(files)));

describe("what a module's lookups resolve to", () => {
  const page = "src/routes/index.tsx";

  it("changes with the file a relative import resolves to, and only then", () => {
    const util = [["import", "../lib/util"]] as const;
    const withIndex = { ...base, "src/lib/util/index.ts": "export {};\n" };
    const before = resolved(withIndex, page, util);

    expect({
      unrelated: resolved(
        { ...withIndex, "src/lib/other.ts": "export {};\n" },
        page,
        util
      ),
      // `util.ts` before `util/index.ts`, as the compile resolves it.
      shadowed: resolved(
        { ...withIndex, "src/lib/util.ts": "export {};\n" },
        page,
        util
      ),
      removed: resolved(base, page, util),
      // A declaration: what a type import, or a value import refused as
      // one, resolves to.
      declared: resolved(
        { ...base, "src/lib/util.d.ts": "export {};\n" },
        page,
        util
      ),
    }).toStrictEqual({
      unrelated: before,
      // Each answer as its suffix after the path the name joins to, and
      // one for all three, said once.
      shadowed: JSON.stringify([["import", "../lib/util", ".ts"]]),
      removed: JSON.stringify([["import", "../lib/util", null]]),
      declared: JSON.stringify([
        ["import", "../lib/util", null, ".d.ts", ".d.ts"],
      ]),
    });
    expect(before).toBe(
      JSON.stringify([["import", "../lib/util", "/index.ts"]])
    );
  });

  it("changes with an approved package's file, and only for its own entry: never with the approval alone, as a file is named by its content", () => {
    const looked = [
      ["import", "dayjs"],
      ["import", "zod"],
    ] as const;
    const approved = withPackages(base, "a".repeat(64), ["dayjs", "zod"]);
    const before = answersOf(approved, page, looked);
    const changedOf = (files: Readonly<Record<string, string>>) => {
      const answers = answersOf(files, page, looked);
      return answers.map((each, at) => each !== before[at]);
    };

    expect({
      same: changedOf(withPackages(base, "a".repeat(64), ["zod", "dayjs"])),
      revoked: changedOf(withPackages(base, "a".repeat(64), ["zod"])),
      otherApproval: changedOf(
        withPackages(base, "b".repeat(64), ["dayjs", "zod"])
      ),
      rebuilt: changedOf(
        withPackages(base, "a".repeat(64), ["dayjs", "zod"], "2")
      ),
    }).toStrictEqual({
      same: [false, false],
      revoked: [true, false],
      otherApproval: [false, false],
      rebuilt: [true, true],
    });
  });

  it("changes with whether the build has the data model a type names, and the file a reference names", () => {
    const looked = [
      ["import", pageDataModel.specifier],
      ["reference", "src/money.d.ts"],
    ] as const;
    // A front end that names the data model, so a build reads it.
    const typed: Record<string, string> = {
      ...base,
      "src/lib/rows.ts": `import type { Doc } from "${pageDataModel.specifier}";\nexport type Row = Doc<"rows">;\n`,
    };
    const before = resolved(typed, page, looked);
    const { "src/money.d.ts": _money, ...withoutMoney } = typed;

    expect({
      dataModel:
        resolved(
          { ...typed, [pageDataModel.path]: "export type Doc<T> = T;\n" },
          page,
          looked
        ) === before,
      reference: resolved(withoutMoney, page, looked) === before,
      unrelated:
        resolved(
          { ...typed, "src/components/note.tsx": "export {};\n" },
          page,
          looked
        ) === before,
    }).toStrictEqual({ dataModel: false, reference: false, unrelated: true });
  });
});
