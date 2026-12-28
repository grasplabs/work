import {
  appCompilerName,
  isGeneratedPath,
  startAppCompiler,
  typeCheckerName,
} from "@grasp-os/compiler";
import type { Diagnostic } from "@grasp-os/compiler";
import { serverFunctionsIn } from "@grasp-os/runtime/definition";
import { generateModules } from "@grasp-os/runtime/host";
import type { AppManifest } from "@grasp-os/runtime/host";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { inspectDraft } from "../src/apps/drafts/references.ts";
import { buildPages, buildAppCode } from "../src/apps/versions/builds.ts";
import { loadBuiltinRelease } from "../src/builtins/builtins.ts";
import { callStub } from "../src/sandbox/host-client.ts";
import { withReferencesFrom } from "./page-references.ts";

// The type check is a gate: what it passes is sealed and run. These tests
// hold the checker to what the platform's previous one (TypeScript 6's
// compiler API) said of the same files, recorded as it said it: the
// tests' own built-in blueprint (test/fixtures/blueprints/hello), which
// passes every target, and a corpus of mistakes added to it, each in a
// file of its own so its lines don't move as the blueprint changes. A mistake that passes is the failure to
// prevent; one refused that passed before blocks a builder.

/**
 * What the server code of `files` registers, inspected as the seal
 * inspects it (`inspectDraft`): what the references a page builds with
 * and the server code's generated modules come from.
 */
const manifestOf = async (
  app: AppId,
  files: Readonly<Record<string, string>>
): Promise<AppManifest> => {
  const inspected = await inspectDraft(env, app, files);
  if (!("manifest" in inspected)) {
    throw inspected.failed;
  }
  return inspected.manifest;
};

/**
 * The tests' built-in's files, with `added` (server code among them),
 * with the references its pages build with, generated from what its
 * server code registers (`withReferencesFrom`), as the gate generates
 * them from its seal's.
 */
const blueprintApp = async (
  added: Readonly<Record<string, string>> = {}
): Promise<{
  app: AppId;
  files: Record<string, string>;
}> => {
  const id = "hello";
  const release = await loadBuiltinRelease();
  const blueprint = release.blueprints.find((found) => found.id === id);
  if (blueprint === undefined) {
    throw new Error("The global setup didn't embed the tests' built-in");
  }
  const app = appIdSchema.parse(crypto.randomUUID());
  const files = { ...blueprint.files, ...added };
  return {
    app,
    files: await withReferencesFrom(
      files,
      async () => await manifestOf(app, files)
    ),
  };
};

/** `files`' server code with the modules a seal generates for it. */
const sealedServer = async (
  app: AppId,
  files: Record<string, string>
): Promise<Record<string, string>> => {
  const code = Object.fromEntries(
    Object.entries(files).filter(([path]) => !isGeneratedPath(path))
  );
  return {
    ...code,
    ...(await generateModules(
      await manifestOf(app, code),
      serverFunctionsIn(code)
    )),
  };
};

/** A build's type diagnostics (`TS<code>`), as `file:line:column rule severity`, sorted. */
const typeDiagnostics = (
  built:
    | { ok: true; diagnostics?: Diagnostic[] }
    | { ok: false; diagnostics: Diagnostic[] }
): string[] =>
  (built.diagnostics ?? [])
    .filter(({ rule }) => rule.startsWith("TS"))
    .map(
      ({ file, line, column, rule, severity }) =>
        `${file ?? "(App)"}:${line ?? 0}:${column ?? 0} ${rule} ${severity}`
    )
    .toSorted();

/** Mistakes in a page's files, each a component of its own. */
const pageMistakes: Record<string, string> = {
  "src/components/m-assign.tsx": 'export const wrong: number = "x";\n',
  "src/components/m-prop.tsx":
    'import { Button } from "@grasp-os/app-kit/components/button";\n\nexport const Wrong = () => <Button nope={1}>x</Button>;\n',
  "src/components/m-hook.tsx":
    'import { useQuery } from "@grasp-os/sdk/app/react";\n\nexport const wrong: number = useQuery;\n',
  "src/components/m-export.tsx":
    'import { notThere } from "@grasp-os/sdk/app/react";\n\nexport const wrong = notThere;\n',
  "src/components/m-implicit.tsx": "export const wrong = (x) => x;\n",
  "src/components/m-undefined.tsx":
    "export const wrong = (a?: { b: number }) => a.b;\n",
  "src/components/m-excess.tsx":
    "export const wrong: { a: number } = { a: 1, b: 2 };\n",
  "src/components/m-expected.tsx":
    "// @ts-expect-error\nexport const fine = 1;\n",
  "src/components/m-state.tsx":
    'import { useState } from "react";\n\nexport const Wrong = () => {\n  const [value, set] = useState(0);\n  set("x");\n  return value;\n};\n',
  "src/components/m-error.tsx":
    'import { GraspError } from "@grasp-os/sdk/app/react";\n\nexport const wrong: string = new GraspError("x").nope;\n',
  "src/components/m-dom.tsx":
    'export const wrong: HTMLInputElement = document.createElement("div");\n',
  "src/components/m-api.tsx":
    'import { useQuery } from "@grasp-os/sdk/app/react";\n\nimport { api } from "@server/_generated/api";\n\nexport const Wrong = () => useQuery(api, 42 as unknown as { nope: true });\n',
  "src/components/m-callback.tsx":
    'import { useCallback } from "react";\n\nexport const useWrong = () => useCallback((event) => event, []);\n',
  "src/components/m-null.tsx":
    'export const wrong = (): string => document.querySelector("a").href;\n',
  "src/components/m-utf16.tsx":
    'const face = "😀😀"; export const wrong: number = face;\n',
  "src/components/m-child.tsx":
    'import { Button } from "@grasp-os/app-kit/components/button";\n\nexport const Wrong = () => <Button>{{ a: 1 }}</Button>;\n',
  "src/components/m-declared.d.ts":
    "export interface Wrong {\n  field: Missing;\n}\n",
  // Modules the kit holds but doesn't give a page, by name and by path.
  "src/components/m-hidden.tsx":
    'import type { ZodType } from "zod";\n\nexport type Wrong = ZodType;\n',
  "src/components/m-hidden-path.tsx":
    'import type { useQuery } from "../node_modules/@grasp-os/sdk/src/react";\n\nexport type Wrong = typeof useQuery;\n',
};

/** Mistakes in an App's server code, each a server module of its own. */
const serverMistakes: Record<string, string> = {
  "server/m-assign.ts": 'export const wrong: number = "x";\n',
  "server/m-returns.ts":
    'import { v } from "@grasp-os/sdk/app";\nimport { query } from "@server/_generated/server";\n\nexport const wrong = query({ args: {}, returns: v.string(), handler: () => 1 });\n',
  "server/m-dom.ts": "export const wrong = (): string => document.title;\n",
  "server/m-implicit.ts": "export const wrong = (x) => x;\n",
  "server/m-undefined.ts": "export const wrong = (a?: { b: number }) => a.b;\n",
  // Modules the kit holds but doesn't give server code: a page's, a
  // library's, and the kit's files by path, relative, absolute and bare.
  "server/m-page-module.ts":
    'import type { useQuery } from "@grasp-os/sdk/app/react";\n\nexport type Wrong = typeof useQuery;\n',
  "server/m-react.ts":
    'import type { ReactNode } from "react";\n\nexport type Wrong = ReactNode;\n',
  "server/m-library.ts":
    'import type { ZodType } from "zod";\n\nexport type Wrong = ZodType;\n',
  "server/m-kit-path.ts":
    'import type { useQuery } from "../node_modules/@grasp-os/sdk/src/react.d.ts";\n\nexport type Wrong = typeof useQuery;\n',
  "server/m-kit-absolute.ts":
    'import type { useQuery } from "/node_modules/@grasp-os/sdk/src/react.d.ts";\n\nexport type Wrong = typeof useQuery;\n',
  "server/m-hidden-relative.ts":
    'import type { useQuery } from "../.kit/node_modules/@grasp-os/sdk/src/react.d.ts";\n\nexport type Wrong = typeof useQuery;\n',
  "server/m-hidden-absolute.ts":
    'import type { useQuery } from "/.kit/node_modules/@grasp-os/sdk/src/react.d.ts";\n\nexport type Wrong = typeof useQuery;\n',
  "server/m-hidden-bare.ts":
    'import type { useQuery } from ".kit/node_modules/@grasp-os/sdk/src/react.d.ts";\n\nexport type Wrong = typeof useQuery;\n',
};

/**
 * Server functions the calls below name: a nullable record, a union, and
 * one that declares no `returns`, which answers what its handler does.
 */
const callCases = `import { v } from "@grasp-os/sdk/app";
import { doc, query } from "@server/_generated/server";

export const one = query({
  args: { id: v.id("greetings") },
  returns: doc("greetings").nullable(),
  handler: async (ctx, args) => await ctx.db.get("greetings", args.id),
});

export const shape = query({
  args: { wide: v.boolean().default(false) },
  returns: v.union(
    v.object({ kind: v.literal("narrow"), size: v.number() }),
    v.object({ kind: v.literal("wide"), label: v.string().optional() })
  ),
  handler: (_ctx, args) =>
    args.wide ? { kind: "wide" as const } : { kind: "narrow" as const, size: 1 },
});

export const untyped = query({
  args: { name: v.string() },
  handler: (_ctx, args) => ({ name: args.name, length: args.name.length }),
});
`;

/** A page's calls of the App's functions and uses of its records, each mistake in a component of its own. */
const callMistakes: Record<string, string> = {
  "server/cases.ts": callCases,
  // A helper for any table, as Convex Apps write one.
  "server/lookups.ts": `import type { Doc, Id, QueryCtx, TableNames } from "@server/_generated/server";

export const getOrThrow = async <Table extends TableNames>(
  ctx: QueryCtx,
  table: Table,
  id: Id<Table>
): Promise<Doc<Table>> => {
  const record = await ctx.db.get(table, id);
  if (record === null) {
    throw new Error(\`No record \${id} in \${table}\`);
  }
  return record;
};
`,
  // Rows of any table, handing a row's ID on as that table's.
  "src/components/c-rows.tsx": `import type { Doc, Id, TableNames } from "@server/_generated/dataModel";

export const rowKey = <Table extends TableNames>(row: Doc<Table>): Id<Table> => row._id;

export const Rows = <Table extends TableNames>({
  rows,
  onPick,
}: {
  rows: Doc<Table>[];
  onPick: (id: Id<Table>) => void;
}) => (
  <ul>
    {rows.map((row) => (
      <li key={rowKey(row)}>
        <button onClick={() => onPick(row._id)} type="button">
          {row._createdAt}
        </button>
      </li>
    ))}
  </ul>
);
`,
  "src/components/c-fine.tsx": `import { useQuery } from "@grasp-os/sdk/app/react";
import type { Doc, Id } from "@server/_generated/dataModel";
import { api } from "@server/_generated/api";

export const useFine = (id: Id<"greetings">) => {
  const one: Doc<"greetings"> | null | undefined = useQuery(api.cases.one, { id });
  const shape = useQuery(api.cases.shape, {});
  const size = shape?.kind === "narrow" ? shape.size : shape?.label?.length;
  const untyped = useQuery(api.cases.untyped, { name: "x" });
  const page = useQuery(api.greeted.list, { pagination: {} });
  return [one?.name, size, untyped?.length, page?.items[0]?._id];
};
`,
  "src/components/c-argument.tsx": `import { useMutation } from "@grasp-os/sdk/app/react";
import { api } from "@server/_generated/api";

export const useWrong = () => {
  const hello = useMutation(api.greetings.hello);
  return hello({ nme: "x" });
};
`,
  "src/components/c-argument-type.tsx": `import { useQuery } from "@grasp-os/sdk/app/react";
import { api } from "@server/_generated/api";

export const useWrong = () => useQuery(api.cases.one, { id: 42 });
`,
  "src/components/c-result.tsx": `import { useQuery } from "@grasp-os/sdk/app/react";
import type { Id } from "@server/_generated/dataModel";
import { api } from "@server/_generated/api";

export const useWrong = (id: Id<"greetings">) => {
  const name: number | undefined = useQuery(api.cases.one, { id })?.name;
  return name;
};
`,
  "src/components/c-nullable.tsx": `import { useQuery } from "@grasp-os/sdk/app/react";
import type { Id } from "@server/_generated/dataModel";
import { api } from "@server/_generated/api";

export const useWrong = (id: Id<"greetings">) => {
  const one = useQuery(api.cases.one, { id });
  return one === undefined ? "" : one.name;
};
`,
  "src/components/c-union.tsx": `import { useQuery } from "@grasp-os/sdk/app/react";
import { api } from "@server/_generated/api";

export const useWrong = () => useQuery(api.cases.shape, { wide: true })?.size;
`,
  "src/components/c-paginated.tsx": `import { useQuery } from "@grasp-os/sdk/app/react";
import { api } from "@server/_generated/api";

export const useWrong = () => {
  const page = useQuery(api.greeted.list, { pagination: { pageSize: "50" } });
  return page?.items[0]?.nope;
};
`,
  "src/components/c-untyped.tsx": `import { useQuery } from "@grasp-os/sdk/app/react";
import { api } from "@server/_generated/api";

export const useWrong = () => {
  const length: string | undefined = useQuery(api.cases.untyped, { name: "x" })?.length;
  return [length, useQuery(api.cases.untyped, { nme: "x" })];
};
`,
  "src/components/c-doc.tsx": `import type { Doc } from "@server/_generated/dataModel";

export const rename = (record: Doc<"greetings">): number => {
  record._id = record._id;
  record.name = "renamed";
  return record.name;
};

export type Nope = Doc<"nope">;
`,
};

/**
 * A data model as heavy as a schema's types get: an enum of 50, a union
 * of shapes, an object nested deep, a record and money, with a function
 * that answers its records and a page that names them, and mistakes.
 */
const heavyModel: Record<string, string> = {
  "server/schema.ts": `import { defineSchema, defineTable, v } from "@grasp-os/sdk/app";

const status = v.enum([${Array.from({ length: 50 }, (_, at) => `"s${at}"`).join(", ")}]);

const kind = v.union(${Array.from(
    { length: 8 },
    (_, at) =>
      `v.object({ type: v.literal("k${at}"), a${at}: v.number(), b${at}: v.string().optional() })`
  ).join(", ")});

const deep = v.object({ leaf: v.string().nullable() });
${Array.from({ length: 6 }, (_, at) => `const level${at} = v.object({ inner: ${at === 0 ? "deep" : `level${at - 1}`}, at${at}: v.number() });`).join("\n")}

export default defineSchema({
  greetings: defineTable({
    name: v.string().min(1).max(200),
  }).access({ read: "appMembers", write: "appMembers" }),
  heavy: defineTable({
    title: v.string(),
    status,
    kind,
    nested: level5,
    tags: v.array(v.object({ label: v.string(), weight: v.number().default(1) })),
    extra: v.record(v.string()),
    price: v.money().nullable(),
    note: v.string().optional(),
  }).access({ read: "appMembers", write: "appMembers" }),
});
`,
  "server/heavy.ts": `import { v } from "@grasp-os/sdk/app";
import { doc, query } from "@server/_generated/server";

export const all = query({
  args: { status: v.enum([${Array.from({ length: 50 }, (_, at) => `"s${at}"`).join(", ")}]).optional() },
  returns: v.array(doc("heavy")),
  handler: async (ctx) => await ctx.db.query("heavy").take(10),
});
`,
  "src/components/h-fine.tsx": `import { useQuery } from "@grasp-os/sdk/app/react";
import type { Doc } from "@server/_generated/dataModel";
import { api } from "@server/_generated/api";

export const useFine = (): Doc<"heavy">[] | undefined => useQuery(api.heavy.all, { status: "s7" });

export const depth = (record: Doc<"heavy">): string | null =>
  record.nested.inner.inner.inner.inner.inner.inner.leaf;

export const sizeOf = (record: Doc<"heavy">): number =>
  record.kind.type === "k3" ? record.kind.a3 : record.tags.length;
`,
  "src/components/h-status.tsx": `import type { Doc } from "@server/_generated/dataModel";

export const wrong: Doc<"heavy">["status"] = "s50";
`,
  "src/components/h-kind.tsx": `import type { Doc } from "@server/_generated/dataModel";

export const wrong = (record: Doc<"heavy">): number => record.kind.a3;
`,
  "src/components/h-deep.tsx": `import type { Doc } from "@server/_generated/dataModel";

export const wrong = (record: Doc<"heavy">): string =>
  record.nested.inner.inner.inner.inner.inner.inner.leaf;
`,
  "src/components/h-call.tsx": `import { useQuery } from "@grasp-os/sdk/app/react";
import { api } from "@server/_generated/api";

export const useWrong = () => useQuery(api.heavy.all, { status: "s99" })?.[0]?.price?.cents;
`,
};

/**
 * What TypeScript 6's compiler API said of each corpus, the platform's
 * check before tsrs (recorded 2026-11-04 on #1939's type chunks): every
 * error, by file, line, column and code. Messages aren't held: TypeScript
 * 7 prints a type's union members and properties in another order, and
 * its DOM lib is newer ("and 55 more" for "and 54 more").
 */
const said: Record<string, string[]> = {
  pages: [
    "src/components/m-api.tsx:5:37 TS2345 error",
    "src/components/m-assign.tsx:1:14 TS2322 error",
    "src/components/m-callback.tsx:3:44 TS7006 error",
    "src/components/m-child.tsx:3:39 TS2353 error",
    "src/components/m-declared.d.ts:2:10 TS2304 error",
    "src/components/m-dom.tsx:1:14 TS2740 error",
    "src/components/m-error.tsx:3:45 TS2345 error",
    "src/components/m-error.tsx:3:50 TS2339 error",
    "src/components/m-excess.tsx:1:45 TS2353 error",
    "src/components/m-expected.tsx:1:1 TS2578 error",
    "src/components/m-export.tsx:1:10 TS2305 error",
    "src/components/m-hook.tsx:3:14 TS2322 error",
    "src/components/m-implicit.tsx:1:23 TS7006 error",
    "src/components/m-null.tsx:1:36 TS2531 error",
    "src/components/m-prop.tsx:3:36 TS2322 error",
    "src/components/m-undefined.tsx:1:45 TS18048 error",
    "src/components/m-utf16.tsx:1:35 TS2322 error",
  ],
  server: [
    "server/m-assign.ts:1:14 TS2322 error",
    "server/m-dom.ts:1:36 TS2584 error",
    "server/m-hidden-absolute.ts:1:31 TS2307 error",
    "server/m-hidden-bare.ts:1:31 TS2307 error",
    "server/m-hidden-relative.ts:1:31 TS2307 error",
    "server/m-implicit.ts:1:23 TS7006 error",
    "server/m-kit-absolute.ts:1:31 TS2307 error",
    "server/m-kit-path.ts:1:31 TS2307 error",
    "server/m-library.ts:1:30 TS2307 error",
    "server/m-page-module.ts:1:31 TS2307 error",
    "server/m-react.ts:1:32 TS2307 error",
    "server/m-returns.ts:4:76 TS2322 error",
    "server/m-undefined.ts:1:45 TS18048 error",
  ],
};

/**
 * What the check said of the calls and records above
 * (`callMistakes`, `heavyModel`) when every reference was typed from its
 * function's code and the data model from the schema's types (recorded
 * 2026-11-30 on main, fd0c3ab82): typed from their descriptors, the
 * pages are checked as they were.
 */
const before: Record<string, string[]> = {
  calls: [
    "src/components/c-argument-type.tsx:4:57 TS2322 error",
    "src/components/c-argument.tsx:6:18 TS2561 error",
    "src/components/c-doc.tsx:4:10 TS2540 error",
    "src/components/c-doc.tsx:6:3 TS2322 error",
    "src/components/c-doc.tsx:9:24 TS2344 error",
    "src/components/c-nullable.tsx:7:35 TS18047 error",
    "src/components/c-paginated.tsx:5:59 TS2322 error",
    "src/components/c-paginated.tsx:6:26 TS2339 error",
    "src/components/c-result.tsx:6:9 TS2322 error",
    "src/components/c-union.tsx:4:74 TS2339 error",
    "src/components/c-untyped.tsx:5:9 TS2322 error",
    "src/components/c-untyped.tsx:6:49 TS2561 error",
  ],
  heavy: [
    "src/components/h-call.tsx:4:57 TS2322 error",
    "src/components/h-call.tsx:4:87 TS2339 error",
    "src/components/h-deep.tsx:4:3 TS2322 error",
    "src/components/h-kind.tsx:3:68 TS2339 error",
    "src/components/h-status.tsx:3:14 TS2322 error",
  ],
};

/**
 * Where a build now refuses an import before its type check counts, which
 * TypeScript 6 refused by resolution alone: a type's path into the kit,
 * relative or absolute (imports.ts `typeFileError`). The type check hides
 * the kit from an App file's lookup by name, not from a path to it.
 */
const refusedFirst: Record<string, string[]> = {
  server: [
    "server/m-hidden-absolute.ts:1",
    "server/m-hidden-relative.ts:1",
    "server/m-kit-absolute.ts:1",
    "server/m-kit-path.ts:1",
  ],
};

/** The lines a build refuses an import on, as `file:line`. */
const importRefusals = (built: {
  ok: boolean;
  diagnostics?: Diagnostic[];
}): string[] =>
  (built.diagnostics ?? [])
    .filter(({ rule, severity }) => rule === "imports" && severity === "error")
    .map(({ file, line }) => `${file ?? "(App)"}:${line ?? 0}`)
    .toSorted();

/**
 * What `built` says of `corpus` (`found`), and what it must say to hold to
 * what TypeScript 6 said (`said`): every error it gave, at the same place
 * with the same code, but where the build refuses the line's import
 * first (`refusedFirst`), and none it didn't give.
 */
const parity = (
  corpus: string,
  built:
    | { ok: true; diagnostics?: Diagnostic[] }
    | { ok: false; diagnostics: Diagnostic[] }
) => {
  const refused = refusedFirst[corpus] ?? [];
  return {
    found: {
      ok: built.ok,
      checked: typeDiagnostics(built),
      refused: importRefusals(built).filter((line) => refused.includes(line)),
    },
    said: {
      ok: false,
      checked: (said[corpus] ?? []).filter(
        (diagnostic) =>
          !refused.some((line) => diagnostic.startsWith(`${line}:`))
      ),
      refused,
    },
  };
};

describe(
  "the type check, against what TypeScript 6 said",
  { timeout: 300_000 },
  () => {
    it("passes a blueprint's pages and server code, as it did", async () => {
      const { app, files } = await blueprintApp();
      const pages = await buildPages(env, files, app);
      const server = await buildAppCode(
        env,
        await sealedServer(app, files),
        app
      );
      expect({ pages, server: server.ok }).toMatchObject({
        pages: { ok: true, diagnostics: [] },
        server: true,
      });
    });

    it("gives a page's mistakes, and refuses its paths into the kit before the check", async () => {
      const { app, files } = await blueprintApp();
      const built = await buildPages(env, { ...files, ...pageMistakes }, app);
      const { found, said: was } = parity("pages", built);
      expect(found).toStrictEqual(was);
      expect(
        importRefusals(built).filter((line) => line.includes("m-hidden"))
      ).toStrictEqual([
        "src/components/m-hidden-path.tsx:1",
        "src/components/m-hidden.tsx:1",
      ]);
    });

    it("checks a page's calls of the App's functions and uses of its records as it did", async () => {
      const { app, files } = await blueprintApp(callMistakes);
      const built = await buildPages(env, files, app);
      expect(typeDiagnostics(built)).toStrictEqual(before.calls);
    });

    it("passes server code that names a record of any table", async () => {
      const { app, files } = await blueprintApp(callMistakes);
      const server = await buildAppCode(
        env,
        await sealedServer(app, files),
        app
      );
      expect(typeDiagnostics(server)).toStrictEqual([]);
    });

    it.each([
      [
        "a declaration file at the App's root, which pages read too",
        {
          "types.d.ts":
            'import type { DataModel } from "@server/_generated/dataModel";\n\nexport type Tables = keyof DataModel;\n',
          "src/components/d-tables.tsx":
            'import type { Tables } from "../../types";\nimport { api } from "@server/_generated/api";\n\nexport const table: Tables = "greetings";\nexport const hello = api.greetings.hello;\n',
        },
        ["types.d.ts:1:15 TS2305"],
      ],
      [
        "a page, through the module as a namespace",
        {
          "src/components/d-tables.tsx":
            'import type * as model from "@server/_generated/dataModel";\nimport { api } from "@server/_generated/api";\n\nexport type Tables = keyof model.DataModel;\nexport const hello = api.greetings.hello;\n',
        },
        ["src/components/d-tables.tsx:4:34 TS2694"],
      ],
      [
        "a page's module that re-exports it",
        {
          "src/lib/model.ts":
            'export type { DataModel } from "@server/_generated/dataModel";\n',
          "src/components/d-tables.tsx":
            'import type { DataModel } from "../lib/model";\nimport { api } from "@server/_generated/api";\n\nexport type Tables = keyof DataModel;\nexport const hello = api.greetings.hello;\n',
        },
        ["src/lib/model.ts:1:15 TS2305"],
      ],
    ])(
      "tells %s that names DataModel what a page uses instead",
      async (_case, added, where) => {
        const { app, files } = await blueprintApp(added);
        const built = await buildPages(env, files, app);
        const told = (built.diagnostics ?? []).filter(({ rule }) =>
          rule.startsWith("TS")
        );
        expect({
          where: told.map(
            ({ file, line, column, rule }) =>
              `${file ?? "(App)"}:${line ?? 0}:${column ?? 0} ${rule}`
          ),
          told: told.every(({ message }) =>
            message.includes(
              'name a record with Doc<"table">, an ID with Id<"table">'
            )
          ),
        }).toStrictEqual({ where, told: true });
      }
    );

    it("checks a page's uses of a heavy data model as it did", async () => {
      const { app, files } = await blueprintApp(heavyModel);
      const built = await buildPages(env, files, app);
      expect(typeDiagnostics(built)).toStrictEqual(before.heavy);
    });

    it("refuses every triple-slash directive in a page's files but a reference path to one of the App's, however it is written", async () => {
      // TypeScript reads a directive's tag and attributes in any case and
      // order, so a gate that matched one spelling let the others reach
      // the kit the check hides, or a lib the page doesn't have.
      const kitFile = "../.kit/node_modules/@grasp-os/sdk/src/server.d.ts";
      const directives: Record<string, string> = {
        "src/components/d-upper.tsx": `/// <REFERENCE path="${kitFile}" />\nexport const a = 1;\n`,
        "src/components/d-upper-path.tsx": `/// <reference PATH="${kitFile}" />\nexport const b = 1;\n`,
        "src/components/d-reordered.tsx": `/// <reference preserve="true" path="${kitFile}" />\nexport const c = 1;\n`,
        "src/components/d-lib.tsx":
          '/// <reference lib="webworker" />\nexport const d = 1;\n',
        "src/components/d-types.tsx":
          '/// <reference types="node" />\nexport const e = 1;\n',
        "src/components/d-amd.tsx":
          '/// <amd-dependency path="x" />\nexport const f = 1;\n',
        "d-declared.d.ts": `/// <Reference Path="${kitFile}" />\nexport type G = 1;\n`,
        // The one directive a page's files may hold.
        "src/components/d-own.tsx":
          '/// <reference path="./d-own-types.d.ts" />\nexport const h: Own = 1;\n',
        "src/components/d-own-types.d.ts": "type Own = 1;\n",
      };
      const { app, files } = await blueprintApp();
      const built = await buildPages(env, { ...files, ...directives }, app);
      expect(
        importRefusals(built).filter((line) => /d-/u.test(line))
      ).toStrictEqual([
        "d-declared.d.ts:1",
        "src/components/d-amd.tsx:1",
        "src/components/d-lib.tsx:1",
        "src/components/d-reordered.tsx:1",
        "src/components/d-types.tsx:1",
        "src/components/d-upper-path.tsx:1",
        "src/components/d-upper.tsx:1",
      ]);
    });

    it("gives server code's mistakes, and refuses its paths into the kit before the check", async () => {
      const { app, files } = await blueprintApp();
      const { found, said: was } = parity(
        "server",
        await buildAppCode(
          env,
          { ...(await sealedServer(app, files)), ...serverMistakes },
          app
        )
      );
      expect(found).toStrictEqual(was);
    });
  }
);

describe(
  "the release's functions in a pages check",
  { timeout: 120_000 },
  () => {
    it("reads what their module exports, never their descriptors, and types a page's import of them as their module does", async () => {
      // A page may not import them (only the route tree hands them on), but
      // the check still types such an import, as the module itself would.
      const { app, files } = await blueprintApp({
        "src/components/m-functions.tsx":
          'import { functions } from "../../.grasp/functions.ts";\n\nexport const wrong: string = functions;\n',
      });
      const descriptors = /JSON\.parse\((?<data>".+")\);/su.exec(
        files[".grasp/functions.ts"] ?? ""
      )?.groups?.data;
      const { requests } = z
        .object({
          typeCheck: z.object({
            requests: z.array(
              z.object({
                files: z.record(z.string(), z.instanceof(Uint8Array)),
              })
            ),
          }),
        })
        .parse(
          await callStub(
            startAppCompiler(quietLoader(env.LOADER), env.ASSETS),
            "build",
            ["pages", files]
          )
        ).typeCheck;
      const decoder = new TextDecoder();
      const built = await buildPages(env, files, app);

      expect(descriptors).toContain("greetings.hello");
      expect({
        functions: requests.some(({ files: read }) =>
          Object.hasOwn(read, ".grasp/functions.ts")
        ),
        descriptors: requests.some(({ files: read }) =>
          Object.values(read).some((bytes) =>
            decoder.decode(bytes).includes(descriptors ?? "")
          )
        ),
      }).toStrictEqual({ functions: true, descriptors: false });
      const found = built.diagnostics.filter(
        ({ file }) => file === "src/components/m-functions.tsx"
      );
      expect({
        rules: found.map(({ line, rule }) => `${line ?? 0} ${rule}`).toSorted(),
        typed: found
          .filter(({ rule }) => rule === "TS2322")
          .map(
            ({ line, column, message }) =>
              `${line ?? 0}:${column ?? 0} ${message}`
          ),
      }).toStrictEqual({
        rules: ["1 imports", "3 TS2322"],
        typed: ["3:14 Type 'unknown' is not assignable to type 'string'."],
      });
    });
  }
);

/** Isolates' names, each once, less what the quiet Loader adds after it. */
const released = (named: string[]): string[] => [
  ...new Set(named.map((name) => name.split("\u0000")[0] ?? "")),
];

describe("a build's isolates", { timeout: 120_000 }, () => {
  it("are the release's compiler and type checker, their names holding no App's ID and none of its code, whichever App builds", async () => {
    // Every name a build starts an isolate under, on Cloudflare: it bills
    // a Dynamic Worker per name a day, and a name that held an App's ID or
    // code would be one per App, or per change.
    const names: string[] = [];
    const loader: WorkerLoader = {
      get: (name, code) => {
        names.push(name ?? "(unnamed)");
        return env.LOADER.get(name, code);
      },
      load: (code) => {
        names.push("(unnamed)");
        return env.LOADER.load(code);
      },
    };
    const spied = { ...env, LOADER: loader, RUNTIME_PROFILE: "cloudflare" };
    const marks = [crypto.randomUUID(), crypto.randomUUID()];
    const apps: AppId[] = [];
    for (const mark of marks) {
      // oxlint-disable-next-line no-await-in-loop -- one App after another
      const { app, files } = await blueprintApp();
      apps.push(app);
      // oxlint-disable-next-line no-await-in-loop -- one App after another
      const built = await buildPages(
        spied,
        {
          ...files,
          "src/components/m-mark.tsx": `// ${mark}\nexport const wrong: number = "${mark}";\n`,
        },
        app
      );
      expect(built.ok).toBeFalsy();
    }
    const compilers = names.filter((name) => name.startsWith("compiler:"));
    const checks = names.filter((name) => name.startsWith("check:"));
    expect({
      // Each under the release's name.
      compilers: released(compilers),
      checks: released(checks),
      checked: checks.length,
      unnamed: names.includes("(unnamed)"),
      // Every App's, holding neither.
      leaked: [...compilers, ...checks].filter((name) =>
        [...marks, ...apps].some((secret) => name.includes(secret))
      ),
    }).toStrictEqual({
      compilers: [appCompilerName],
      checks: [typeCheckerName],
      checked: 2,
      unnamed: false,
      leaked: [],
    });
  });
});
