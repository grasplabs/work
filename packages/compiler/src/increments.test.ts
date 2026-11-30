import { sha256Hex } from "@grasp-os/shared/encoding";
import { describe, expect, it } from "vite-plus/test";

import {
  incrementSchema,
  moduleRecordOf,
  pageIncrementKeys,
  pageSources,
  recordText,
} from "./increments.ts";
import { buildFiles } from "./inputs.ts";
import {
  bundledPackagesOf,
  packageModulesByName,
  packageModulesFile,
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
      classes: [],
    };
    expect({
      module: moduleRecordOf(module, "src/components/card.tsx")?.path,
      otherFile: moduleRecordOf(module, "src/routes/index.tsx"),
      badCode: moduleRecordOf(
        { ...module, code: 1 },
        "src/components/card.tsx"
      ),
    }).toStrictEqual({
      module: "src/components/card.tsx",
      otherFile: undefined,
      badCode: undefined,
    });
  });
});

describe("a record as core keeps it", () => {
  it("holds a file's class sites as they were, far within a Durable Object's 8 MB row at the App's limits", () => {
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

/** `files` with an approved package set of `graphHash`, as core hands it over. */
const withPackages = (
  files: Readonly<Record<string, string>>,
  graphHash: string,
  entries: readonly string[]
): Record<string, string> => ({
  ...files,
  [packageModulesFile]: JSON.stringify({
    graphHash,
    modules: Object.fromEntries(
      entries.map((entry) => [entry, "export default 1;"])
    ),
  }),
});

/** Each kind of change to a build's inputs, and the build it makes. */
const builds: Readonly<
  Record<string, { files: Record<string, string>; preview: boolean }>
> = {
  base: { files: { ...base }, preview: false },
  // The same files in another order: the same build.
  reordered: {
    files: Object.fromEntries(Object.entries(base).toReversed()),
    preview: false,
  },
  edited: {
    files: {
      ...base,
      "src/components/card.tsx": card.replace("h2", "h3"),
    },
    preview: false,
  },
  added: {
    files: { ...base, "src/components/note.tsx": "export const Note = 1;\n" },
    preview: false,
  },
  removed: { files: { ...withoutBadge }, preview: false },
  renamed: {
    files: { ...withoutBadge, "src/components/label.tsx": badge },
    preview: false,
  },
  declarationAdded: {
    files: { ...base, "src/dates.d.ts": "type Day = string;\n" },
    preview: false,
  },
  declarationEdited: {
    files: { ...base, "src/money.d.ts": "type Cents = bigint;\n" },
    preview: false,
  },
  packages: {
    files: withPackages(base, "a".repeat(64), ["dayjs", "zod"]),
    preview: false,
  },
  // The same packages in another order: the same build.
  packagesReordered: {
    files: withPackages(base, "a".repeat(64), ["zod", "dayjs"]),
    preview: false,
  },
  packageRemoved: {
    files: withPackages(base, "a".repeat(64), ["dayjs"]),
    preview: false,
  },
  otherApproval: {
    files: withPackages(base, "b".repeat(64), ["dayjs", "zod"]),
    preview: false,
  },
  preview: { files: { ...base }, preview: true },
};

/** Each build's module keys, by path. */
const keysOf = async (): Promise<Record<string, Record<string, string>>> =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(builds).map(async ([name, { files, preview }]) => {
        const { modules } = await pageIncrementKeys(files, preview);
        return [name, modules] as const;
      })
    )
  );

/**
 * The keys as they were formed before each path list was hashed once:
 * the lists themselves, sorted, in every module's key. What the keys must
 * tell apart is just what these did.
 */
const listedKeysOf = async ({
  files,
  preview,
}: {
  files: Record<string, string>;
  preview: boolean;
}): Promise<Record<string, string>> => {
  const { [packageModulesFile]: bundled, ...given } = files;
  const { sources, known, typeFiles } = pageSources(
    buildFiles(given),
    packageModulesByName(bundledPackagesOf(bundled)).keys()
  );
  return Object.fromEntries(
    await Promise.all(
      sources.map(
        async ([path, source]) =>
          [
            path,
            await sha256Hex(
              JSON.stringify([
                incrementSchema,
                "module",
                preview,
                path,
                source,
                known.toSorted(),
                typeFiles.toSorted(),
              ])
            ),
          ] as const
      )
    )
  );
};

describe("a module's key", () => {
  it("is the same for the same inputs, and another for every change to them", async () => {
    const keys = await keysOf();
    const changed = (name: string): string[] =>
      Object.entries(keys[name] ?? {})
        .filter(([path, key]) => keys.base?.[path] !== key)
        .map(([path]) => path)
        .toSorted();
    const every = (name: string): string[] =>
      Object.keys(keys[name] ?? {}).toSorted();
    expect(
      Object.fromEntries(
        Object.keys(builds).map((name) => [name, changed(name)])
      )
    ).toStrictEqual({
      base: [],
      reordered: [],
      // Only the file itself: the others' paths are as they were.
      edited: ["src/components/card.tsx"],
      // Every module may import, or name a type of, what is added,
      // removed or renamed.
      added: every("added"),
      removed: every("removed"),
      renamed: every("renamed"),
      // Declarations are only types, never compiled: what a type may name.
      declarationAdded: every("declarationAdded"),
      declarationEdited: [],
      packages: every("packages"),
      packagesReordered: every("packagesReordered"),
      packageRemoved: every("packageRemoved"),
      otherApproval: every("otherApproval"),
      preview: every("preview"),
    });
    // Against the build with packages, too: each key changes with them.
    const againstPackages = (name: string): string[] =>
      Object.entries(keys[name] ?? {})
        .filter(([path, key]) => keys.packages?.[path] === key)
        .map(([path]) => path);
    expect({
      packagesReordered: keys.packagesReordered,
      packageRemoved: againstPackages("packageRemoved"),
      otherApproval: againstPackages("otherApproval"),
    }).toStrictEqual({
      packagesReordered: keys.packages,
      packageRemoved: [],
      otherApproval: [],
    });
  });

  it("tells apart exactly what a key holding the path lists themselves did", async () => {
    const keys = await keysOf();
    const listed = Object.fromEntries(
      await Promise.all(
        Object.entries(builds).map(
          async ([name, build]) => [name, await listedKeysOf(build)] as const
        )
      )
    );
    // Every module of every build, as one list in the same order for both.
    const modules = Object.keys(builds).flatMap((name) =>
      Object.keys(keys[name] ?? {}).map((path) => [name, path] as const)
    );
    const sameAs = (of: Record<string, Record<string, string>>): boolean[] =>
      modules.flatMap(([name, path]) =>
        modules.map(
          ([otherName, otherPath]) =>
            of[name]?.[path] === of[otherName]?.[otherPath]
        )
      );
    expect(sameAs(keys)).toStrictEqual(sameAs(listed));
  });
});
