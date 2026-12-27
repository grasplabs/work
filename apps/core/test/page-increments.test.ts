import {
  buildFiles,
  packageModulesFile,
  pageIncrementKeys,
} from "@grasp-os/compiler";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { GateStore } from "../src/apps/drafts/gate.ts";
import { compiledPreview } from "../src/apps/versions/builds.ts";
import { appPreview } from "../src/platform/durable-objects.ts";
import { platformRunner } from "../src/sandbox/platform-sandbox.ts";

// What a draft's pages build reuses of earlier ones (GRA-958,
// apps/drafts/gate.ts and the compiler's increments.ts): each module's
// transform, and what each part of its type check found (the compiler's
// check-parts.ts), kept in the App's object, exactly the set the latest build
// used. From its threat model: a build that reuses what doesn't stand for its
// files (a stale transform, a file whose import changed shape passed, a check
// of files since changed), a record kept under another file's key or whose
// bytes changed, and an incremental build that differs from one from nothing.

/** Files of this test's own, so nothing else built them: a page and two components. */
const appFiles = (badge = "New", tag = crypto.randomUUID()) => ({
  "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { Badge } from "../components/badge";
import { Card } from "../components/card";

function Desk() {
  return (
    <main className="flex flex-col gap-2">
      <Card title="${tag}" />
      <Badge />
    </main>
  );
}
export const Route = createFileRoute("/")({ component: Desk });
`,
  // Each of its own: no other test's transforms stand for them.
  "src/components/card.tsx": `// ${tag}
export function Card({ title }: { title: string }) {
  return <h2 className="text-lg">{title}</h2>;
}
`,
  "src/components/badge.tsx": `// ${tag}
export function Badge() {
  return <span className="text-xs">${badge}</span>;
}
`,
});

/** The metrics each pages build logged while `build` ran. */
const metricsOf = async (build: () => Promise<unknown>) => {
  const info = vi.spyOn(console, "info");
  try {
    await build();
    return info.mock.calls
      .map(([logged]: unknown[]) => logged)
      .filter(
        (logged): logged is Record<string, unknown> =>
          typeof logged === "object" &&
          logged !== null &&
          "event" in logged &&
          logged.event === "build.compile"
      )
      .map(({ compiled, reused }) => ({ compiled, reused }));
  } finally {
    info.mockRestore();
  }
};

/** A new App's ID: one whose object keeps nothing yet. */
const newApp = (): AppId => appIdSchema.parse(crypto.randomUUID());

/**
 * `files`' pages built for App `app`'s preview as its gate builds them,
 * with the records its object keeps, type-checked.
 */
const gated = async (app: AppId, files: Record<string, string>) =>
  await runInDurableObject(appPreview(env, app), async (_object, state) => {
    const store = new GateStore(state);
    const compiled = await compiledPreview(
      env,
      app,
      files,
      store.previewRecords("module"),
      store.previewRecords("check")
    );
    return await compiled.check();
  });

/**
 * `files`' pages compiled for App `app`'s preview as its gate compiles
 * them, with the records its object keeps, not type-checked.
 */
const compiled = async (app: AppId, files: Record<string, string>) =>
  await runInDurableObject(appPreview(env, app), async (_object, state) => {
    const store = new GateStore(state);
    const { built } = await compiledPreview(
      env,
      app,
      files,
      store.previewRecords("module"),
      store.previewRecords("check")
    );
    return built;
  });

/**
 * How many checks of its type check's parts ran while `build` ran
 * (apps/versions/builds.ts `runTypeChecker`).
 */
const checksOf = async (build: () => Promise<unknown>) => {
  const info = vi.spyOn(console, "info");
  try {
    await build();
    return info.mock.calls
      .map(([logged]: unknown[]) => logged)
      .filter(
        (logged): logged is Record<string, unknown> =>
          typeof logged === "object" &&
          logged !== null &&
          "event" in logged &&
          logged.event === "build.type_check"
      ).length;
  } finally {
    info.mockRestore();
  }
};

/** A build of `files` from nothing: an App whose object keeps no record. */
const fromNothing = async (files: Record<string, string>) =>
  await gated(newApp(), files);

/** The key of the transform of each of `files`' modules, by path, as a preview's build gives them. */
const keysOf = async (
  files: Record<string, string>
): Promise<Record<string, string>> => {
  const { modules } = await pageIncrementKeys(buildFiles(files), true);
  return modules;
};

/** The records App `app`'s object keeps under `keys`, by key. */
const recordsOf = async (
  app: AppId,
  keys: readonly string[]
): Promise<Record<string, string>> =>
  await runInDurableObject(appPreview(env, app), (_object, state) =>
    new GateStore(state).records("module", keys)
  );

/**
 * Each of `steps`, in order, built by `build` reusing what the build
 * before it kept, and from nothing: whether the two are the same build,
 * and whether each passed.
 */
const againstNothing = async <Built>(
  steps: Readonly<Record<string, Record<string, string>>>,
  build: (
    app: AppId,
    files: Record<string, string>
  ) => Promise<Built & { ok: boolean }>
) => {
  const app = newApp();
  const found: Record<string, unknown> = {};
  for (const [step, files] of Object.entries(steps)) {
    // oxlint-disable-next-line no-await-in-loop -- each build reuses what the one before kept
    const incremental = await build(app, files);
    // oxlint-disable-next-line no-await-in-loop -- one build at a time
    const scratch = await build(newApp(), files);
    found[step] = {
      ok: incremental.ok,
      same: JSON.stringify(incremental) === JSON.stringify(scratch),
    };
  }
  return found;
};

/**
 * The records the compiler's builds of each App keep, as core keeps them
 * (apps/versions/builds.ts `compiledPreview`): by key, only a build's own
 * files' records under the keys it gives them, the set the latest build used.
 */
const keptRecords = new Map<AppId, Record<string, string>>();

/**
 * `files`, with an approved package set (`packageModulesFile`) of their
 * own, compiled for App `app`'s preview by the compiler as the gate calls
 * it, reusing and keeping records as the gate does (`keptRecords`).
 */
const compiledWithPackages = async (
  app: AppId,
  files: Record<string, string>
): Promise<{ ok: boolean }> => {
  const { [packageModulesFile]: bundled = "", ...given } = files;
  const handed = { ...buildFiles(given), [packageModulesFile]: bundled };
  const { modules: keyed } = await pageIncrementKeys(handed, true);
  const kept = keptRecords.get(app) ?? {};
  const answer: unknown = await platformRunner(env, app).run(
    "compiler",
    "buildIncrementally",
    ["preview-pages", handed, { modules: kept }]
  );
  const { built, fresh } = z
    .object({
      built: z.object({ built: z.object({ ok: z.boolean() }).loose() }),
      fresh: z.object({
        modules: z.record(
          z.string(),
          z.object({ path: z.string(), text: z.string() })
        ),
      }),
    })
    .parse(answer);
  const used = new Set(Object.values(keyed));
  keptRecords.set(app, {
    ...Object.fromEntries(
      Object.entries(kept).filter(([key]) => used.has(key))
    ),
    ...Object.fromEntries(
      Object.entries(fresh.modules).flatMap(([key, { path, text }]) =>
        keyed[path] === key ? [[key, text]] : []
      )
    ),
  });
  return built.built;
};

/** A stand-in for the address the builder names `entry`'s file by: its content, here its exports `names`. */
const addressOf = (entry: string, names: string[]): string =>
  [...new TextEncoder().encode(`${entry}:${names.join(",")}`)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .padEnd(64, "0")
    .slice(0, 64);

/**
 * An approved package set of `graphHash`, as core hands it to a build:
 * each entry built to one file of its own exporting `exports`, and why
 * those `refused` can't run in a page.
 */
const approved = (
  graphHash: string,
  exports: Record<string, string[]>,
  refused: Record<string, string[]> = {}
): string => {
  const built = Object.entries(exports).map(([entry, names]) => ({
    entry,
    names,
    address: addressOf(entry, names),
  }));
  return JSON.stringify({
    graphHash,
    manifest: {
      files: built.map(({ address }) => ({
        address,
        sha256: "0".repeat(64),
        size: 0,
        type: "js",
        imports: [],
        kit: [],
      })),
      entries: Object.fromEntries(
        built.map(({ entry, names, address }) => [
          entry,
          { file: address, exports: names, commonJs: false, whole: false },
        ])
      ),
      refused,
    },
  });
};

describe("a pages build reusing earlier ones", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("transforms again only what changed, and builds the same as from nothing", async () => {
    const app = newApp();
    const tag = crypto.randomUUID();
    const files = appFiles("New", tag);
    const first = await metricsOf(async () => await gated(app, files));
    const changed = {
      ...files,
      "src/components/badge.tsx": appFiles("Fresh", tag)[
        "src/components/badge.tsx"
      ],
    };
    let built: unknown;
    const second = await metricsOf(async () => {
      built = await gated(app, changed);
    });
    const scratch = await fromNothing(changed);

    expect({ first, second, same: built }).toStrictEqual({
      first: [{ compiled: 4, reused: 0 }],
      // The badge again; the page and the card stand.
      second: [{ compiled: 1, reused: 3 }],
      same: scratch,
    });
  });

  it("keeps exactly the records the latest build used", async () => {
    const app = newApp();
    const tag = crypto.randomUUID();
    const files = appFiles("New", tag);
    await gated(app, files);
    const before = await keysOf(files);
    const changed = {
      ...files,
      "src/components/badge.tsx": appFiles("Fresh", tag)[
        "src/components/badge.tsx"
      ],
    };
    await gated(app, changed);
    const after = await keysOf(changed);

    expect({
      gone: Object.keys(
        await recordsOf(app, [before["src/components/badge.tsx"] ?? ""])
      ),
      kept: Object.keys(await recordsOf(app, Object.values(after))).toSorted(),
    }).toStrictEqual({
      gone: [],
      kept: Object.values(after).toSorted(),
    });
  });

  it("fails a file whose import changed shape, though its own transform is reused", async () => {
    const app = newApp();
    const files = appFiles();
    await gated(app, files);
    const broken = await gated(app, {
      ...files,
      "src/components/card.tsx": `export function Card({ title, count }: { title: string; count: number }) {
  return <h2 className="text-lg">{title} {count}</h2>;
}
`,
    });

    expect(
      broken.ok
        ? []
        : broken.diagnostics
            .filter(({ severity }) => severity === "error")
            .map(({ file, rule }) => `${file ?? ""} ${rule}`)
    ).toStrictEqual(["src/routes/index.tsx TS2741"]);
  });

  it("transforms again a module whose key holds another file's record", async () => {
    const app = newApp();
    const files = appFiles();
    await gated(app, files);
    const keys = await keysOf(files);
    const deskKey = keys["src/routes/index.tsx"] ?? "";
    const cardKey = keys["src/components/card.tsx"] ?? "";
    const { [deskKey]: desk = "" } = await recordsOf(app, [deskKey]);
    // The card's key holding the page's record: the compiler checks each
    // record is of the file its key stands for.
    await runInDurableObject(appPreview(env, app), (_object, state) => {
      new GateStore(state).keep("module", { [cardKey]: desk });
    });
    let built: Awaited<ReturnType<typeof gated>> | undefined;
    const metrics = await metricsOf(async () => {
      built = await gated(app, files);
    });

    expect({ metrics, same: built }).toStrictEqual({
      metrics: [{ compiled: 1, reused: 3 }],
      same: await fromNothing(files),
    });
  });

  it("compiles again only the modules whose imports a file added, removed or renamed resolves otherwise", async () => {
    const app = newApp();
    const tag = crypto.randomUUID();
    const plain = appFiles("New", tag);
    const files: Record<string, string> = {
      ...plain,
      "src/routes/index.tsx": (plain["src/routes/index.tsx"] ?? "")
        .replace(
          'import { Card } from "../components/card";',
          'import { Card } from "../components/card";\nimport { label } from "../lib/format";'
        )
        .replace(`title="${tag}"`, `title={label("${tag}")}`),
      "src/lib/format/index.ts": `// ${tag}
export const label = (text: string): string => text.trim();
`,
    };
    const { "src/components/badge.tsx": badge = "", ...withoutBadge } = files;
    const { "src/components/card.tsx": card = "", ...withoutCard } = files;
    const steps: Record<string, Record<string, string>> = {
      first: files,
      // Nothing imports it.
      unrelated: {
        ...files,
        "src/components/note.tsx": "export const Note = 1;\n",
      },
      // `format.ts` before `format/index.ts`: the page's import resolves
      // to it now.
      shadowing: {
        ...files,
        "src/components/note.tsx": "export const Note = 1;\n",
        "src/lib/format.ts": `// ${tag}
export const label = (text: string): string => text.toUpperCase();
`,
      },
      removed: {
        ...withoutBadge,
        "src/components/note.tsx": "export const Note = 1;\n",
        "src/lib/format.ts": `// ${tag}
export const label = (text: string): string => text.toUpperCase();
`,
      },
      // The page's own transform, made while the badge was there, stands
      // again; the badge's went with the build that had none.
      restored: {
        ...files,
        "src/components/badge.tsx": badge,
        "src/components/note.tsx": "export const Note = 1;\n",
        "src/lib/format.ts": `// ${tag}
export const label = (text: string): string => text.toUpperCase();
`,
      },
      renamed: {
        ...withoutCard,
        "src/components/card-view.tsx": card,
        "src/components/note.tsx": "export const Note = 1;\n",
        "src/lib/format.ts": `// ${tag}
export const label = (text: string): string => text.toUpperCase();
`,
      },
    };
    const metrics: Record<string, unknown> = {};
    const builds: Record<string, Awaited<ReturnType<typeof compiled>>> = {};
    const scratch: Record<string, unknown> = {};
    for (const [step, stepFiles] of Object.entries(steps)) {
      // oxlint-disable-next-line no-await-in-loop -- each build reuses what the one before kept
      metrics[step] = await metricsOf(async () => {
        builds[step] = await compiled(app, stepFiles);
      });
      // oxlint-disable-next-line no-await-in-loop -- one build at a time
      scratch[step] = await compiled(newApp(), stepFiles);
    }

    expect({
      metrics,
      broken: Object.fromEntries(
        Object.entries(builds).map(([step, { diagnostics }]) => [
          step,
          diagnostics
            .filter(({ severity }) => severity === "error")
            .map(({ file, message }) => `${file ?? ""}: ${message}`),
        ])
      ),
      same: builds,
    }).toStrictEqual({
      metrics: {
        // The page, the card, the badge, `format/index.ts` and the
        // default root.
        first: [{ compiled: 5, reused: 0 }],
        // The note alone.
        unrelated: [{ compiled: 1, reused: 5 }],
        // `format.ts`, and the page, whose import names it now.
        shadowing: [{ compiled: 2, reused: 5 }],
        // Everything but the page, whose import of the badge names
        // nothing now: compiled again, it fails (`broken`), and a module
        // that fails counts as neither.
        removed: [{ compiled: 0, reused: 5 }],
        restored: [{ compiled: 1, reused: 6 }],
        // `card-view.tsx`; the page, whose import of the card names
        // nothing now, compiled again and failed.
        renamed: [{ compiled: 1, reused: 5 }],
      },
      broken: {
        first: [],
        unrelated: [],
        shadowing: [],
        removed: [
          'src/routes/index.tsx: "../components/badge" is not a file in this App.',
        ],
        restored: [],
        renamed: [
          'src/routes/index.tsx: "../components/card" is not a file in this App.',
        ],
      },
      same: scratch,
    });
  });

  it("builds the same as from nothing whatever the generator refused, and whatever a page's imports name", async () => {
    const tag = crypto.randomUUID();
    const index = `import { createFileRoute } from "@tanstack/react-router";
import { label } from "../lib/util";
import type { Row } from "../lib/types";

const row: Row = { title: "${tag}" };
function Desk() {
  return <main className="flex">{label(row.title)}</main>;
}
export const Route = createFileRoute("/")({ component: Desk });
`;
    // createFileRoute without its import, which the generator adds.
    const about = `// ${tag}
function About() {
  return <p>About</p>;
}
export const Route = createFileRoute("/about")({ component: About });
`;
    // A route ID that isn't a literal: the generator refuses the tree.
    const broken = `import { createFileRoute } from "@tanstack/react-router";
const at = "/broken";
function Broken() {
  return <p>Broken</p>;
}
export const Route = createFileRoute(at)({ component: Broken });
`;
    const files: Record<string, string> = {
      "src/routes/index.tsx": index,
      "src/lib/util/index.ts": `export const label = (text: string): string => text.trim(); // ${tag}\n`,
      "src/lib/types.ts": "export interface Row { title: string }\n",
    };
    const model = `import type { Doc } from "@server/_generated/dataModel";
export type Note = Doc<"notes">;
`;
    const steps: Record<string, Record<string, string>> = {
      first: files,
      refused: {
        ...files,
        "src/routes/about.tsx": about,
        "src/routes/broken.tsx": broken,
      },
      fixed: { ...files, "src/routes/about.tsx": about },
      refusedAgain: {
        ...files,
        "src/routes/about.tsx": about.replace("About</p>", "About!</p>"),
        "src/routes/broken.tsx": broken,
      },
      editedFix: {
        ...files,
        "src/routes/about.tsx": about.replace("About</p>", "About!</p>"),
        "src/routes/broken.tsx": broken.replace("(at)", '("/broken")'),
      },
      // A declaration before the folder's index: the page's value import
      // names it, and is refused, until it goes.
      declarationShadows: {
        ...files,
        "src/lib/util.d.ts":
          "export declare const label: (text: string) => string;\n",
      },
      declarationGone: files,
      // The type import, as a declaration in place of the module.
      typeDeclared: {
        ...files,
        "src/lib/types.ts": "",
        "src/lib/types.d.ts": "export interface Row { title: string }\n",
      },
      typeGone: Object.fromEntries(
        Object.entries(files).filter(([path]) => path !== "src/lib/types.ts")
      ),
      typeBack: files,
      // The data model named before the build has it, then had.
      modelNamed: { ...files, "src/lib/model.ts": model },
      modelHad: {
        ...files,
        "src/lib/model.ts": model,
        ".grasp/dataModel.ts":
          'export type Doc<T extends "notes"> = { _id: string; table: T };\n',
      },
    };
    delete steps.typeDeclared?.["src/lib/types.ts"];

    await expect(againstNothing(steps, compiled)).resolves.toStrictEqual({
      first: { ok: true, same: true },
      refused: { ok: false, same: true },
      fixed: { ok: true, same: true },
      refusedAgain: { ok: false, same: true },
      editedFix: { ok: true, same: true },
      declarationShadows: { ok: false, same: true },
      declarationGone: { ok: true, same: true },
      typeDeclared: { ok: true, same: true },
      typeGone: { ok: false, same: true },
      typeBack: { ok: true, same: true },
      modelNamed: { ok: false, same: true },
      modelHad: { ok: true, same: true },
    });
  });

  it("builds the same as from nothing as another module changes what an approved package's entry is built down to", async () => {
    const tag = crypto.randomUUID();
    const graph = "a".repeat(64);
    const files: Record<string, string> = {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { a } from "dayjs";

function Desk() {
  return <main>{a} ${tag}</main>;
}
export const Route = createFileRoute("/")({ component: Desk });
`,
      [packageModulesFile]: approved(graph, { dayjs: ["a"] }),
    };
    const other = `import { b } from "dayjs";\nexport const Other = () => <p>{b}</p>;\n`;
    const steps: Record<string, Record<string, string>> = {
      first: files,
      // Another module takes more of it: the entry is built wider.
      wider: {
        ...files,
        "src/components/other.tsx": other,
        [packageModulesFile]: approved(graph, { dayjs: ["a", "b"] }),
      },
      narrower: files,
      // Built down past what the page takes: the page is refused.
      withoutTheName: {
        ...files,
        [packageModulesFile]: approved(graph, { dayjs: ["b"] }),
      },
      back: files,
      // The entry can't run in a page any more.
      refused: {
        ...files,
        [packageModulesFile]: approved(graph, {}, { dayjs: ["needs node:fs"] }),
      },
      // Another approval of it: another module name.
      anotherGraph: {
        ...files,
        [packageModulesFile]: approved("b".repeat(64), { dayjs: ["a"] }),
      },
    };

    await expect(
      againstNothing(steps, compiledWithPackages)
    ).resolves.toStrictEqual({
      first: { ok: true, same: true },
      wider: { ok: true, same: true },
      narrower: { ok: true, same: true },
      withoutTheName: { ok: false, same: true },
      back: { ok: true, same: true },
      refused: { ok: false, same: true },
      anotherGraph: { ok: true, same: true },
    });
  });

  it("reuses every transform when only a declaration changes, which compiles to nothing", async () => {
    const app = newApp();
    const files = {
      ...appFiles(),
      "types.d.ts": `interface Probe { name: string }
`,
    };
    await gated(app, files);
    const again = await metricsOf(
      async () =>
        await gated(app, {
          ...files,
          "types.d.ts": "interface Probe { name: string; size: number }\n",
        })
    );

    expect(again).toStrictEqual([{ compiled: 0, reused: 4 }]);
  });

  it("checks again only the parts of the type check whose files changed, and finds the same as from nothing", async () => {
    const app = newApp();
    const tag = crypto.randomUUID();
    // Two parts: the pages, and the declaration files on their own.
    const files = {
      ...appFiles("New", tag),
      "src/types.d.ts": `// ${tag}\nexport interface Probe {\n  name: string;\n}\n`,
    };
    const first = await checksOf(async () => await gated(app, files));
    const changed = {
      ...files,
      "src/components/badge.tsx": appFiles("Fresh", tag)[
        "src/components/badge.tsx"
      ],
    };
    let built: unknown;
    const second = await checksOf(async () => {
      built = await gated(app, changed);
    });
    const third = await checksOf(async () => await gated(app, changed));
    const scratch = await fromNothing(changed);

    expect({ first, second, third, same: built }).toStrictEqual({
      first: 2,
      // The pages again: the declarations' part reads no file of theirs
      // but the route's own, which the badge isn't.
      second: 1,
      third: 0,
      same: scratch,
    });
  });
});
