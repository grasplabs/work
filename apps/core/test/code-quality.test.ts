import { lintKey, startUltracite } from "@grasp-os/compiler";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { createApp } from "../src/apps/apps.ts";
import { GateStore } from "../src/apps/drafts/gate.ts";
import { appPreview } from "../src/platform/durable-objects.ts";
import { savedVerdict } from "./draft-verdicts.ts";
import { person } from "./sealed-apps.ts";
import { stoppingUltracite } from "./ultracite-stops.ts";

// App code held to Ultracite, in the isolate of its own, by oxlint and
// oxfmt compiled to WebAssembly: what a write saves (`tidy`: fixed and
// formatted) and what it reports (`lint`).

const ultracite = () => startUltracite(quietLoader(env.LOADER), env.ASSETS);

/** An array nested `depth` deep. */
const deep = (depth: number): string =>
  `export const deep = ${"[".repeat(depth)}${"]".repeat(depth)};\n`;

/** Each of `linted`'s findings: its file, line, column and rule. */
const findings = (
  linted: Record<string, { line?: number; column?: number; rule: string }[]>
) =>
  Object.entries(linted).flatMap(([file, found]) =>
    found.map(({ line, column, rule }) => ({ file, line, column, rule }))
  );

describe("tidying App code", { timeout: 60_000 }, () => {
  it("formats TypeScript as Ultracite's oxfmt config does, and fixes what fixes itself", async () => {
    const tidied = await ultracite().tidy({
      "src/components/total.ts":
        "var rate = 2\nexport const total = (n: number) => { return n*rate }\n",
    });

    expect(tidied).toStrictEqual({
      // `var` that never changes is a `const` (no-var, prefer-const), a
      // body that only returns is the arrow's expression (arrow-body-style),
      // and the code is formatted: semicolons, spacing.
      "src/components/total.ts":
        "const rate = 2;\nexport const total = (n: number) => n * rate;\n",
    });
  });

  it("never makes a fix that could change what the code does", async () => {
    // A rejection's handler as `then`'s second argument isn't `catch`
    // before `then` (promise/prefer-catch): there, it would handle what
    // the first throws too. `isNaN("abc")` is true and `Number.isNaN`'s
    // false (unicorn/prefer-number-properties). A loose `==` isn't `===`
    // (eqeqeq). oxlint fixes none of them without `--fix-dangerously`.
    const source = [
      "export const settled = async (promise: Promise<number>) =>",
      "  await promise.then(",
      "    (value) => ({ value }),",
      "    (error: unknown) => ({ error })",
      "  );",
      "export const invalid = (text: string) => isNaN(text as never) || !isFinite(text as never);",
      "export const same = (a: unknown, b: unknown) => a == b;",
      "",
    ].join("\n");

    const tidied = await ultracite().tidy({
      "src/components/settle.ts": source,
    });

    expect(tidied["src/components/settle.ts"]).toMatch(
      /promise\.then\(\s*\(value\) => \(\{ value \}\),\s*\(error: unknown\) => \(\{ error \}\)\s*\)/u
    );
    expect(tidied["src/components/settle.ts"]).toContain(
      "isNaN(text as never) || !isFinite(text as never)"
    );
    expect(tidied["src/components/settle.ts"]).toContain("a == b");
  });

  it("makes no fix of a rule an inline config comment turns on, as the agent might write it", async () => {
    // oxlint doesn't read ESLint's inline config comments; were it to,
    // each turns on a rule whose fix it doesn't count as safe: `catch`
    // before `then` would handle what the first handler throws too;
    // `Number.isNaN` answers otherwise for a string.
    const source = [
      '/* eslint "promise/prefer-catch": "error", "unicorn/prefer-number-properties": "error" */',
      "export const settled = async (promise: Promise<number>) =>",
      "  await promise.then(",
      "    (value) => ({ value }),",
      "    (error: unknown) => ({ error })",
      "  );",
      "export const invalid = (text: string) => isNaN(text as never);",
      "",
    ].join("\n");

    const tidied = await ultracite().tidy({
      "src/components/inline.ts": source,
    });

    expect(tidied).toStrictEqual({ "src/components/inline.ts": source });
  });

  it("leaves what an oxlint disable comment turns off as it is, and keeps the comment as written", async () => {
    const source = [
      "// oxlint-disable-next-line no-var -- kept as written",
      "var kept = 1;",
      "/* oxlint-disable arrow-body-style */",
      "export const one = () => { return kept };",
      "/* oxlint-enable arrow-body-style */",
      "export const two = () => { return kept };",
      "/* oxlint-disable-line no-empty-function */ export const three = () => { return kept };",
      "",
    ].join("\n");

    const tidied = await ultracite().tidy({ "src/components/kept.ts": source });

    expect(tidied).toStrictEqual({
      "src/components/kept.ts": [
        "// oxlint-disable-next-line no-var -- kept as written",
        "var kept = 1;",
        "/* oxlint-disable arrow-body-style */",
        "export const one = () => {",
        "  return kept;",
        "};",
        "/* oxlint-enable arrow-body-style */",
        "export const two = () => kept;",
        "/* oxlint-disable-line no-empty-function */ export const three = () => kept;",
        "",
      ].join("\n"),
    });
  });

  it("leaves code that doesn't parse, and files that aren't TypeScript, as they are", async () => {
    const files = {
      "src/routes/index.tsx": "export const Broken = () => <div>\n",
      "app.json": '{"name":"Tickets"}',
      "server.d.ts": "export type  Id=string",
    };

    await expect(ultracite().tidy(files)).resolves.toStrictEqual(files);
  });
});

describe("linting App code", { timeout: 60_000 }, () => {
  it("reports every Ultracite rule at its own level, by oxlint's names", async () => {
    const linted = await ultracite().lint({
      "src/components/flags.ts":
        "export const flags = (list: number[]) => list.filter((n) => n > 0).length > 0;\n",
      "src/components/sum.ts":
        "export const sum = (a: number, b: number) => a == b;\nexport const noop = () => {};\n",
    });

    expect(
      Object.values(linted)
        .flat()
        .map(({ file, rule, severity }) => ({ file, rule, severity }))
    ).toStrictEqual(
      expect.arrayContaining([
        // ESLint's own, by its own name.
        { file: "src/components/sum.ts", rule: "eqeqeq", severity: "error" },
        // A rule oxlint has under ESLint's name, as oxlint names it.
        {
          file: "src/components/sum.ts",
          rule: "no-empty-function",
          severity: "error",
        },
      ])
    );
  });

  it("reads oxlint's disable comments as oxlint does: every rule it knows, by any of its names", async () => {
    const source = [
      // A rule App code isn't held to, as an export's oxlint needs it.
      "// oxlint-disable-next-line oxc/no-barrel-file",
      "export const a = 1;",
      // oxlint's `eslint/` name of ESLint's own rule.
      "// oxlint-disable-next-line eslint/eqeqeq",
      "export const same = (x: number, y: number) => x == y;",
      // oxlint's bare name of a rule.
      "// oxlint-disable-next-line no-empty-function",
      "export const noop = () => {};",
      // A rule oxlint has under a plugin's name.
      "// oxlint-disable-next-line typescript/ban-types",
      "export type Loose = object;",
      // A range, in a line comment.
      "// oxlint-disable eqeqeq",
      "export const loosely = (x: number, y: number) => x == y;",
      "// oxlint-enable eqeqeq",
      // A disable comment's text in a string is a string.
      'export const text = "// oxlint-disable-next-line eqeqeq";',
      "export const loose = (x: number, y: number) => x == y;",
      // Before code on its line: what follows it is found where it is.
      "/* oxlint-disable-line no-empty-function */ export const looser = (x: number, y: number) => x == y;",
      "",
    ].join("\n");

    const linted = await ultracite().lint({
      "src/components/quiet.ts": source,
    });

    expect(findings(linted)).toStrictEqual([
      { file: "src/components/quiet.ts", line: 13, column: 50, rule: "eqeqeq" },
      { file: "src/components/quiet.ts", line: 14, column: 95, rule: "eqeqeq" },
    ]);
  });

  it("passes over a disable comment for a rule it doesn't know, as oxlint does", async () => {
    // A rule of a JS plugin an export's oxlint may run, and a typo.
    const source = [
      "// oxlint-disable-next-line react-doctor/no-danger",
      "export const a = 1;",
      "// eslint-disable-next-line github/array-foreach, promise-function-asyncc",
      "export const b = 2;",
      "",
    ].join("\n");

    const linted = await ultracite().lint({
      "src/components/plain.ts": source,
    });

    expect(linted).toStrictEqual({ "src/components/plain.ts": [] });
  });

  it("runs the rules only oxlint has: oxc's own, and vitest's on a test", async () => {
    const linted = await ultracite().lint({
      "src/components/merge.ts":
        "export const merge = (items: Record<string, number>[]) =>\n  items.reduce((all, item) => ({ ...all, ...item }), {});\n",
      "tests/count.test.ts":
        'import { describe, expect, it } from "vitest";\n\ndescribe("count", () => {\n  it("counts", () => {\n    expect([1].length).toBe(1);\n  });\n});\n',
    });

    expect(
      findings(linted).map(({ file, rule }) => `${file} ${rule}`)
    ).toStrictEqual(
      expect.arrayContaining([
        "src/components/merge.ts oxc/no-accumulating-spread",
        "tests/count.test.ts vitest/prefer-to-have-length",
      ])
    );
  });

  it("counts an App test's functions given to appTest as test blocks, and an expect outside any block still not", async () => {
    // The docs' testing guide's first suite, as written there, and an
    // `expect` at the top of a test file, which no runner runs.
    const suite = `import { appTest } from "@grasp-os/sdk/app/testing";
import { api } from "@server/_generated/api";
import { expect } from "vitest";

import schema from "../server/schema";

export default appTest(schema, {
  "a task added is listed until it's done": async (t) => {
    const ada = t.withIdentity({ name: "Ada" });
    const id = await ada.mutation(api.tasks.add, { title: "Call the bank" });
    const open = await ada.query(api.tasks.list, { done: false });
    expect(open).toMatchObject([{ _id: id, title: "Call the bank" }]);

    await ada.mutation(api.tasks.complete, { id });
    await expect(
      ada.query(api.tasks.list, { done: false })
    ).resolves.toStrictEqual([]);
  },
  "a task needs a title": async (t) => {
    const ada = t.withIdentity({ name: "Ada" });
    await expect(
      ada.mutation(api.tasks.add, { title: " " })
    ).rejects.toMatchObject({ code: "contract.invalid_args" });
  },
});
`;
    const linted = await ultracite().lint({
      "tests/tasks.test.ts": suite,
      "tests/loose.test.ts":
        'import { expect } from "vitest";\n\nexpect(1).toBe(1);\n',
    });

    expect(findings(linted)).toStrictEqual([
      {
        file: "tests/loose.test.ts",
        line: 3,
        column: 1,
        rule: "vitest/no-standalone-expect",
      },
    ]);
  });

  it("reports unused names as oxlint does, and a write keeps them, its fix not being safe", async () => {
    // An unused import, a local, a parameter after the last one used, and
    // one only a type predicate reads. Not a parameter before one used (a
    // handler's `ctx`), one starting with `_`, nor a name a type query
    // reads, which is used (as TypeScript and oxlint read it).
    const source = `import { Badge } from "@grasp-os/app-kit/components/badge";

const row = { id: 1 };
export type Row = typeof row;

export const total = (ctx: number, count: number, spare: number): number => {
  const left = 1;
  return count;
};

export const one = (_ignored: number): number => 1;

export const isNumber = (value: unknown, extra: unknown): extra is number =>
  typeof value === "number";
`;

    const tidied = await ultracite().tidy({
      "src/components/total.ts": source,
    });
    const linted = await ultracite().lint({
      "src/components/total.ts": source,
    });

    expect({
      kept: tidied["src/components/total.ts"] === source,
      found: findings(linted),
    }).toStrictEqual({
      kept: true,
      found: [
        {
          file: "src/components/total.ts",
          line: 1,
          column: 10,
          rule: "no-unused-vars",
        },
        {
          file: "src/components/total.ts",
          line: 6,
          column: 51,
          rule: "no-unused-vars",
        },
        {
          file: "src/components/total.ts",
          line: 7,
          column: 9,
          rule: "no-unused-vars",
        },
        {
          file: "src/components/total.ts",
          line: 13,
          column: 42,
          rule: "no-unused-vars",
        },
      ],
    });
  });

  it("says nothing of code that doesn't parse: the build says why", async () => {
    await expect(
      ultracite().lint({
        "src/routes/index.tsx": "export const Broken = () => <div>\n",
      })
    ).resolves.toStrictEqual({ "src/routes/index.tsx": [] });
  });

  it("fails only a file nested too deep for oxc, and lints and tidies the files after it, any App's", async () => {
    // Nested deeper than oxc's recursion has stack for: oxc.wasm traps on
    // it, in the isolate every App's lint shares.
    const tidied = await ultracite().tidy({
      "src/components/deep.ts": deep(5000),
      "src/components/after.ts": "export const after = 1\n",
    });
    const linted = await ultracite().lint({
      "src/components/deep.ts": deep(1000),
      "src/components/after.ts":
        "export const after = (a: number) => a == 1;\n",
    });

    // Another App's write and check, in the same isolate.
    expect({
      tidied,
      linted: findings(linted).map(({ file, rule }) => `${file} ${rule}`),
      other: await ultracite().lint({ "b/clean.ts": "export const a = 1;\n" }),
      tidiedOther: await ultracite().tidy({
        "b/clean.ts": "export const a = 1\n",
      }),
    }).toStrictEqual({
      // Saved as written.
      tidied: {
        "src/components/deep.ts": null,
        "src/components/after.ts": "export const after = 1;\n",
      },
      linted: ["src/components/deep.ts lint", "src/components/after.ts eqeqeq"],
      other: { "b/clean.ts": [] },
      tidiedOther: { "b/clean.ts": "export const a = 1;\n" },
    });
  });

  it("lints and tidies a flat page of a thousand rows, as native oxlint and oxfmt do", async () => {
    const table = `export const Table = () => (\n  <table>\n    <tbody>\n${"      <tr>\n        <td>Name</td>\n        <td>Value</td>\n      </tr>\n".repeat(1000)}    </tbody>\n  </table>\n);\n`;

    const linted = await ultracite().lint({ "src/routes/table.tsx": table });
    const tidied = await ultracite().tidy({ "src/routes/table.tsx": table });

    expect({
      linted: linted["src/routes/table.tsx"]?.map(({ rule }) => rule),
      tidied: typeof tidied["src/routes/table.tsx"],
    }).toStrictEqual({ linted: [], tidied: "string" });
  });

  it("keeps as written a file oxfmt would make larger than an App's file may be", async () => {
    // Formatted, each array nested 300 deep is a line a level, indented:
    // 180,000 characters, from 600 written.
    const grows = Array.from(
      { length: 3 },
      (_, at) =>
        `export const grows${at} = ${"[".repeat(300)}${"]".repeat(300)};`
    ).join("\n");

    await expect(
      ultracite().tidy({ "src/components/grows.ts": grows })
    ).resolves.toStrictEqual({ "src/components/grows.ts": null });
  });
});

/** A new App of a builder's, with no version yet, and that builder. */
const newApp = async () => {
  const owner = await person("builder");
  const { id } = await createApp(env, owner, { name: "Lint" });
  return { owner, app: appIdSchema.parse(id) };
};

/**
 * The lint of `changes` as the gate of `app`'s draft lints it, once
 * `owner` wrote them into it as their own save (draft-verdicts.ts): what
 * the draft changes, with what the App's object keeps of earlier lints
 * (apps/drafts/gate.ts).
 */
const savedLint = async (
  { owner, app }: Awaited<ReturnType<typeof newApp>>,
  changes: Record<string, string>
) => {
  const { builds } = await savedVerdict(app, owner, changes);
  return builds.lint;
};

/** How many of `files`' lints App `app`'s object keeps. */
const lintsKept = async (
  app: AppId,
  files: Record<string, string>
): Promise<number> => {
  const keys = await Promise.all(
    Object.entries(files).map(async ([path, text]) => await lintKey(path, text))
  );
  return await runInDurableObject(
    appPreview(env, app),
    (_object, state) =>
      Object.keys(new GateStore(state).records("lint", keys)).length
  );
};

/** `count` files of an App, each with one finding (`eqeqeq`) and its own text. */
const manyFiles = (count: number): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: count }, (_, at) => [
      `src/components/file-${at}.ts`,
      `export const same${at} = (a: number, b: number) => a == b;\n// ${crypto.randomUUID()}\n`,
    ])
  );

/** Each of `diagnostics`' file and rule, sorted. */
const fileRules = (
  diagnostics: readonly { file?: string | null; rule?: string }[]
): string[] =>
  diagnostics.map(({ file, rule }) => `${file ?? ""} ${rule ?? ""}`).toSorted();

/** How many files of `diagnostics` have a finding. */
const filesFound = (diagnostics: readonly { file?: string | null }[]): number =>
  new Set(diagnostics.map(({ file }) => file)).size;

/** The lint can't start from now until `restore`, the rest of the Loader as it was. */
const lintUnable = () => {
  const { LOADER: loader } = env;
  env.LOADER = {
    get: (name, code) => {
      if (name?.startsWith("ultracite:") === true) {
        throw new Error("The lint can't start");
      }
      return loader.get(name, code);
    },
    load: (code) => loader.load(code),
  };
  return {
    restore: () => {
      env.LOADER = loader;
    },
  };
};

describe("a draft's lint", { timeout: 120_000 }, () => {
  it("lints a large App in batches, keeping each batch's results as it answers", async () => {
    const drafted = await newApp();
    // As many files as an App may have (`authoringFiles`), more than one
    // call takes (`ultraciteBatch`: 100): its code, and notes no lint reads.
    const files = manyFiles(platformLimits.authoringFiles - 1);
    const first = await savedLint(drafted, {
      ...files,
      "notes.md": "The first notes.\n",
    });

    // Every batch's results were kept: with the lint unable to start, the
    // next change, of the notes alone, finds them all.
    const unable = lintUnable();
    try {
      const kept = await savedLint(drafted, {
        "notes.md": "The next notes.\n",
      });
      expect({
        first: [first.status, filesFound(first.diagnostics)],
        kept: [kept.status, filesFound(kept.diagnostics)],
      }).toStrictEqual({
        first: ["failed", platformLimits.authoringFiles - 1],
        kept: ["failed", platformLimits.authoringFiles - 1],
      });
    } finally {
      unable.restore();
    }
  });

  it("splits a call stopped at its CPU time until the file that stops alone, and fails that file alone until a lint of it gets through", async () => {
    const drafted = await newApp();
    const files = manyFiles(6);
    const [marker = ""] = Object.keys(files);
    const { LOADER: loader } = env;
    env.LOADER = stoppingUltracite(loader, {
      marker,
      limit: "CPU time",
      fresh: true,
    });
    let stopped: Awaited<ReturnType<typeof savedLint>>;
    try {
      stopped = await savedLint(drafted, files);
    } finally {
      env.LOADER = loader;
    }
    // Never kept: the next change's lint lints it.
    const later = await savedLint(drafted, { "notes.md": "Later notes.\n" });

    const others = Object.keys(files)
      .filter((file) => file !== marker)
      .map((file) => `${file} eqeqeq`);
    expect({
      stopped: fileRules(stopped.diagnostics),
      unlinted: stopped.diagnostics.some(
        ({ file, message }) =>
          file === marker && message.includes("on this file alone")
      ),
      later: fileRules(later.diagnostics),
    }).toStrictEqual({
      stopped: [`${marker} lint`, ...others].toSorted(),
      unlinted: true,
      later: [`${marker} eqeqeq`, ...others].toSorted(),
    });
  });

  it("tries a memory stop in the isolate every App shares again in a fresh one, and blames a file only for its own", async () => {
    const { LOADER: loader } = env;
    /** The rule each of four files (the first stopping) is found breaking. */
    const lintedWith = async (fresh: boolean) => {
      const drafted = await newApp();
      // Text of their own, so no lint before has kept their results.
      const files = manyFiles(4);
      const [marker = ""] = Object.keys(files);
      env.LOADER = stoppingUltracite(loader, {
        marker,
        limit: "memory",
        fresh,
      });
      try {
        const { diagnostics } = await savedLint(drafted, files);
        return Object.keys(files).map(
          (file) => diagnostics.find((found) => found.file === file)?.rule
        );
      } finally {
        env.LOADER = loader;
      }
    };

    expect({
      // Another call's memory, as far as this one knows: the fresh
      // isolate lints every file.
      shared: await lintedWith(false),
      // Its own: the fresh isolate stops on it too.
      own: await lintedWith(true),
    }).toStrictEqual({
      shared: ["eqeqeq", "eqeqeq", "eqeqeq", "eqeqeq"],
      own: ["lint", "eqeqeq", "eqeqeq", "eqeqeq"],
    });
  });

  it("lints only the files that changed, keeping each file's result by its content", async () => {
    const drafted = await newApp();
    const files = {
      "src/components/same.ts": `export const same = (a: number, b: number) => a == b;\n// ${crypto.randomUUID()}\n`,
      "src/components/sum.ts": `export const sum = (a: number, b: number) => a + b;\n// ${crypto.randomUUID()}\n`,
    };
    const first = await savedLint(drafted, files);
    // Each file's lint kept as it answered.
    const kept = await lintsKept(drafted.app, files);

    // The lint can't start now: what was linted is kept, a new file isn't.
    const unable = lintUnable();
    try {
      const again = await savedLint(drafted, { "notes.md": "Notes.\n" });
      const changed = await savedLint(drafted, {
        "src/components/new.ts": "export const one = 1;\n",
      });
      expect({
        first: [first.status, first.diagnostics.map(({ rule }) => rule)],
        kept,
        again: [again.status, again.diagnostics.map(({ rule }) => rule)],
        changed: changed.status,
      }).toStrictEqual({
        first: ["failed", ["eqeqeq"]],
        kept: 2,
        again: ["failed", ["eqeqeq"]],
        changed: "error",
      });
    } finally {
      unable.restore();
    }
  });

  it("holds only the App's own code to the rules, never what the host generates", async () => {
    // An unused name in each: the host writes the route tree its pages
    // make, whatever a draft holds of it, and the agent can't change it.
    // (No write names `server/_generated/` or `.grasp/` at all.)
    const unused = `const spare = 1;\nexport const one = 1;\n// ${crypto.randomUUID()}\n`;

    const linted = await savedLint(await newApp(), {
      "src/routeTree.gen.ts": unused,
      "src/components/own.ts": unused,
    });

    expect({
      status: linted.status,
      found: linted.diagnostics.map(({ file, rule }) => ({ file, rule })),
    }).toStrictEqual({
      status: "failed",
      found: [{ file: "src/components/own.ts", rule: "no-unused-vars" }],
    });
  });
});
