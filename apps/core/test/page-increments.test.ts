import { buildFiles, pageIncrementKeys } from "@grasp-os/compiler";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { GateStore } from "../src/app-gate.ts";
import { appPreview } from "../src/durable-objects.ts";
import { compiledPreview } from "../src/pages.ts";

// What a draft's pages build reuses of earlier ones (GRA-958, app-gate.ts
// and the compiler's increments.ts): each module's transform, kept in the
// App's object, exactly the set the latest build used; the type check
// reads every file each build. From its threat model: a build that reuses
// what doesn't stand for its files (a stale transform, a file whose import
// changed shape passed), a record kept under another file's key or whose
// bytes changed, and an incremental build that differs from one from
// nothing.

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
    const compiled = await compiledPreview(
      env,
      app,
      files,
      new GateStore(state).previewRecords()
    );
    return await compiled.check();
  });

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
});
