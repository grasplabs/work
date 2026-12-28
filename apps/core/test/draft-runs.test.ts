import {
  applyOperation,
  definitionManifest,
} from "@grasp-os/runtime/definition";
import { schemaHash } from "@grasp-os/runtime/host";
import { storeIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { callDraftOn } from "../src/apps/drafts/runs.ts";
import { buildCachePrefix } from "../src/apps/versions/build-cache.ts";
import { keepThrowawayStore } from "../src/data-stores/data-stores.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { appOf, testApp, withFiles } from "./app-definitions.ts";
import type { AppSpec, TestApp } from "./app-definitions.ts";
import { mockIdp } from "./idp.ts";
import { enteredFrame, frameCall } from "./page-frames.ts";
import { nothingToUndo } from "./page-revocation.ts";
import { livePushes, notesFiles, previewDraftsOf } from "./preview-drafts.ts";
import {
  failedWith,
  outcome,
  previewCall,
  previewFrame,
  previewOf,
  previewStores,
  previewWatch,
  pushedBuild,
  requestFor,
  storeEmptied,
} from "./previews.ts";
import { withSandbox } from "./sandbox-holds.ts";
import { appWith } from "./sealed-apps.ts";
import { outcome as refusalOf, signedInApi } from "./sign-in.ts";
// An App's preview of its one shared draft (apps/drafts/runs.ts), from the
// page's side: the draft run through the normal runner on the path every
// page calls on, at the draft's own address with the build its preview
// opened, as whoever calls, on one throwaway store of test data its builders share, with no
// resources, and what it fails with kept for the next check of the draft.

const idp = mockIdp();
const { setUp } = previewDraftsOf(idp);

/**
 * What the preview of App `app`'s draft at `revision` reported, once it
 * reported `count` problems, as the agent's check finds it.
 */
const reportedOn = async (app: AppId, revision: number, count = 1) =>
  await vi.waitFor(async () => {
    const reports = await previewOf(app).reports(revision, 0);
    expect(reports.problems.length).toBeGreaterThanOrEqual(count);
    return reports;
  });

/**
 * Holds what every preview's calls report for the agent's check
 * (`AppPreview.called`) until `release`, counting the reports.
 */
const holdReports = async (app: AppId) => {
  const held = Promise.withResolvers<null>();
  const counted = { reports: 0 };
  let undo = nothingToUndo;
  await runInDurableObject(previewOf(app), (instance) => {
    // SAFETY: an object's prototype holds its methods.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const methods = Object.getPrototypeOf(instance) as {
      called: (...args: unknown[]) => unknown;
    };
    const original: unknown = Reflect.get(methods, "called");
    if (typeof original !== "function") {
      throw new TypeError("A preview keeps what its calls report");
    }
    methods.called = async function called(
      this: unknown,
      ...args: unknown[]
    ): Promise<unknown> {
      counted.reports += 1;
      await held.promise;
      return Reflect.apply(original, this, args);
    };
    undo = () => {
      Reflect.set(methods, "called", original);
    };
  });
  return {
    reports: () => counted.reports,
    release: () => {
      held.resolve(null);
    },
    undo: () => {
      held.resolve(null);
      undo();
    },
  };
};

describe("a draft's preview", { timeout: 180_000 }, () => {
  it("runs the draft's code on its own store, never the App's, and follows its live query", async () => {
    const { builder, app, revision } = await setUp();
    const at = { app, revision };
    const live = livePushes();
    await previewWatch(
      builder,
      app,
      await requestFor(at, "notes.titles"),
      live.push
    );
    const created = outcome(
      await previewCall(
        builder,
        app,
        await requestFor(at, "notes.create", { title: "Draft" })
      )
    );
    await live.until((latest) => {
      expect(latest?.result).toStrictEqual({ ok: true, value: ["Draft"] });
    });
    // The App's own page reads the App's store, which the draft never
    // wrote to.
    const real = outcome(
      await frameCall(
        await enteredFrame(await builder.api.pages.open(app)),
        await requestFor({ ...at, revision: { appVersion: 1 } }, "notes.titles")
      )
    );
    expect({ created: typeof created, real }).toStrictEqual({
      created: "string",
      real: [],
    });
  });

  it("reaches no outside system, which the agent's check reads as a warning, beside what the draft's code threw", async () => {
    const { builder, app, revision } = await setUp();
    const at = { app, revision };
    const consulted = outcome(
      await previewCall(builder, app, await requestFor(at, "notes.consult"))
    );
    await reportedOn(app, revision);
    // What a preview can't reach is no mistake in the code: the check passes.
    const { passed } = await builder.api.drafts.check({ kind: "app", id: app });
    // Asked again, as a page that renders again does: one warning of it.
    await previewCall(builder, app, await requestFor(at, "notes.consult"));
    const broken = outcome(
      await previewCall(builder, app, await requestFor(at, "notes.broken"))
    );
    // Kept behind the answer: there once the check looks.
    const reports = await reportedOn(app, revision, 2);
    expect({
      consulted,
      passed,
      broken,
      seen: reports.seen,
      problems: reports.problems
        .map(({ source, at: where, kind }) => ({ source, at: where, kind }))
        .toSorted((a, b) => a.at.localeCompare(b.at)),
    }).toStrictEqual({
      consulted: "app.preview_no_sample",
      passed: true,
      broken: "internal.unexpected",
      seen: true,
      problems: [
        { source: "server", at: "notes.broken", kind: "failed" },
        { source: "server", at: "notes.consult", kind: "warning" },
      ],
    });
  });

  it("answers a call before what it ran into is kept for the agent's check, which still gets it, woken as it lands", async () => {
    const { builder, app, revision } = await setUp();
    const at = { app, revision };
    const reports = await holdReports(app);
    try {
      const answered: { broken?: unknown } = {};
      const calling = previewCall(
        builder,
        app,
        await requestFor(at, "notes.broken")
      ).then((answer) => {
        answered.broken = outcome(answer);
      });
      // Its report is held, and its answer is in all the same.
      await vi.waitFor(() => {
        expect({
          reports: reports.reports(),
          broken: answered.broken,
        }).toStrictEqual({ reports: 1, broken: "internal.unexpected" });
      });
      // A check that would wait longer than this test runs, while the
      // preview is open: what ends its wait is the report landing. The
      // stub's next call answers once it began waiting.
      const preview = previewOf(app);
      const checking = preview.reports(revision, 60 * 60 * 1000);
      const before = await preview.reports(revision, 0);
      reports.release();
      await calling;
      const checked = await checking;
      expect({
        before: before.seen,
        seen: checked.seen,
        problems: checked.problems.map(({ source, at: where }) => ({
          source,
          at: where,
        })),
      }).toStrictEqual({
        before: false,
        seen: true,
        problems: [{ source: "server", at: "notes.broken" }],
      });
    } finally {
      reports.undo();
    }
  });

  it("ends a check's wait for the preview's reports once a newer revision's begin: nothing reports on its own any more", async () => {
    const { app, revision } = await setUp();
    const preview = previewOf(app);
    // Open, and nothing reported on the revision yet: a check would wait
    // longer than this test runs.
    await preview.opened();
    const checking = preview.reports(revision, 60 * 60 * 1000);
    await preview.logs(revision + 1, []);
    const checked = await checking;
    expect({ seen: checked.seen, problems: checked.problems }).toStrictEqual({
      seen: false,
      problems: [],
    });
  });

  it("runs an action under its key once, as a release's page does", async () => {
    const { builder, app, revision } = await setUp();
    const at = { app, revision };
    const keyed = JSON.stringify({
      ...JSON.parse(await requestFor(at, "notes.forgiving")),
      idempotencyKey: crypto.randomUUID(),
    });
    const [first, again] = [
      await previewCall(builder, app, keyed),
      await previewCall(builder, app, keyed),
    ];
    expect({ first: outcome(first), again: outcome(again) }).toStrictEqual({
      first: null,
      again: null,
    });
  });

  it("keeps the last build that passed while its server code doesn't build, its pages told why, its calls on that build's server code", async () => {
    const { builder, app, revision, write } = await setUp();
    // Opened once its server code built: its references are kept.
    await previewFrame(builder, app);
    const drafted = notesFiles("drafted");
    const broken = await write(
      {
        // A count that isn't a number: it fails its type check.
        "server/notes.ts": (drafted.files["server/notes.ts"] ?? "").replace(
          'ctx.db.query("notes").take(100)).map',
          'ctx.db.query("notes").take("all")).map'
        ),
        "src/routes/index.tsx": (
          drafted.files["src/routes/index.tsx"] ?? ""
        ).replace('"Loading"', '"Waiting"'),
      },
      revision
    );
    const update = failedWith(await pushedBuild(builder, app, broken));
    const titles = outcome(
      await previewCall(
        builder,
        app,
        JSON.stringify({
          reference: { name: "notes.titles", kind: "query" },
          args: {},
        })
      )
    );
    expect({ update, titles }).toStrictEqual({
      // Its gate refused it: the frame keeps what it shows, and hears why;
      // its calls run the server code that build was built against.
      update: "page.build_failed",
      titles: [],
    });
  });
});

/** The Notes App's tables, as its version has them. */
const notesTables = {
  notes: {
    fields: { title: "v.string().min(1).max(200)" },
    access: { read: "appMembers", write: "appMembers" },
  },
} as const;

/** The Notes App with `tables` in place of its own: a schema of its own. */
const notesWith = (tables: AppSpec["tables"]) =>
  testApp({
    tables,
    bindings: ["binding.model({ maxOutputTokens: 100 })"],
  });

/** The Notes App's tables, with `count` tables more. */
const withTablesSpec = (count: number): NonNullable<AppSpec["tables"]> => ({
  ...notesTables,
  ...Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `extra${index + 1}`,
      {
        fields: { name: "v.string()" },
        access: { read: "appMembers", write: "appMembers" },
      },
    ])
  ),
});

/** The Notes App's definition with `count` tables more. */
const withTables = (count: number) => notesWith(withTablesSpec(count));

/**
 * The Notes App with its notes' `title` renamed `heading`, by its own ID,
 * as the data model's rename does, and its code reading it so.
 */
const renamedTitle = (): TestApp => {
  const before = notesWith(notesTables);
  return appOf(
    applyOperation(
      before.definition,
      { op: "renameField", table: "notes", field: "title", name: "heading" },
      () => {
        throw new Error("A rename makes no ID.");
      }
    ),
    {
      "server/notes.ts": (
        notesFiles("renamed").files["server/notes.ts"] ?? ""
      ).replaceAll(/\btitle\b/gu, "heading"),
    }
  );
};

/** The Notes App without a table, its code reading none. */
const withoutTables = (): TestApp =>
  testApp(
    { bindings: ["binding.model({ maxOutputTokens: 100 })"] },
    {
      "server/notes.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";

export const titles = query({
  args: {},
  returns: v.array(v.string()),
  handler: async () => await Promise.resolve([]),
});
`,
    }
  );

/**
 * `setUp`'s preview with a note written to its throwaway store, and that
 * store's ID, as the App's preview keeps it.
 */
const withNote = async () => {
  const drafted = await setUp();
  const { builder, app, revision } = drafted;
  const at = { app, revision };
  await previewCall(
    builder,
    app,
    await requestFor(at, "notes.create", { title: "Typed in" })
  );
  const [store] = await previewStores(app);
  if (store === undefined) {
    throw new Error("The preview kept no store.");
  }
  const titles = async (): Promise<unknown> =>
    outcome(
      await previewCall(builder, app, await requestFor(at, "notes.titles"))
    );
  return { ...drafted, storeId: store, titles };
};

describe("a draft preview's throwaway store", { timeout: 180_000 }, () => {
  it("is shared by every builder of the App, each calling as themselves", async () => {
    const { builder, app, revision, titles } = await withNote();
    const other = await signedInApi(idp, "builder");
    await builder.api.apps.members.add(app, {
      type: "person",
      id: other.userId,
      role: "builder",
    });
    const theirs = outcome(
      await previewCall(
        other,
        app,
        await requestFor({ app, revision }, "notes.titles")
      )
    );
    expect({ theirs, mine: await titles() }).toStrictEqual({
      theirs: ["Typed in"],
      mine: ["Typed in"],
    });
  });

  it("is emptied for good at once when a builder resets the test data, and the next call starts on an empty store", async () => {
    const { builder, app, storeId, titles } = await withNote();
    const before = await titles();
    await builder.api.apps.preview.resetData(app);
    const emptied = await storeEmptied(storeId);
    expect({ before, emptied, after: await titles() }).toStrictEqual({
      before: ["Typed in"],
      emptied: true,
      after: [],
    });
  });

  it("starts empty, and keeps what the preview wrote however long nobody uses it", async () => {
    const { builder, app, revision } = await setUp();
    const at = { app, revision };
    const titles = async (): Promise<unknown> =>
      outcome(
        await previewCall(builder, app, await requestFor(at, "notes.titles"))
      );
    const first = await titles();
    await previewCall(
      builder,
      app,
      await requestFor(at, "notes.create", { title: "Typed in" })
    );
    const [storeId] = await previewStores(app);
    if (storeId === undefined) {
      throw new Error("The preview kept no store.");
    }
    const stub = inJurisdiction(env, env.DATA_STORES).getByName(storeId);
    // Ten years on, the store wakes to its alarm.
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.now() + 10 * 365 * 24 * 60 * 60 * 1000,
    });
    try {
      await runInDurableObject(stub, async (_instance, state) => {
        await state.storage.setAlarm(Date.now());
      });
      await runDurableObjectAlarm(stub);
    } finally {
      vi.useRealTimers();
    }
    expect({
      first,
      later: await titles(),
      emptied: await storeEmptied(storeId),
    }).toStrictEqual({ first: [], later: ["Typed in"], emptied: false });
  });

  it("keeps its test data when the draft is discarded, for the next draft over the same schema", async () => {
    const { builder, app, write, storeId, titles } = await withNote();
    const { revision } = await builder.api.drafts.get({ kind: "app", id: app });
    await builder.api.drafts.discard({ kind: "app", id: app }, revision);
    await write(
      { "server/notes.ts": notesFiles("again").files["server/notes.ts"] ?? "" },
      revision + 1
    );
    expect({
      after: await titles(),
      emptied: await storeEmptied(storeId),
    }).toStrictEqual({ after: ["Typed in"], emptied: false });
  });

  it("forgets a person an admin erased, and keeps everyone else", async () => {
    const { storeId } = await withNote();
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "builder");
    const other = await signedInApi(idp, "builder");
    const store = inJurisdiction(env, env.DATA_STORES).getByName(
      storeIdSchema.parse(storeId)
    );
    // An import of each staged and never landed: its values are theirs.
    const stagedOf = async (who: string): Promise<number> =>
      await runInDurableObject(
        store,
        (_instance, state) =>
          state.storage.sql
            .exec<{ count: number }>(
              "SELECT count(*) AS count FROM sdk_import_rows WHERE principal = ?",
              who
            )
            .one().count
      );
    await runInDurableObject(store, (_instance, state) => {
      for (const who of [person.userId, other.userId]) {
        state.storage.sql.exec(
          "INSERT INTO sdk_import_rows (import_id, position, principal, table_name, record_id, value_json, staged_at) VALUES (?, 0, ?, 'notes', ?, '{\"title\":\"Staged\"}', ?)",
          `import-${who}`,
          who,
          `record-${who}`,
          Date.now()
        );
      }
    });
    await admin.api.members.remove(person.userId);
    await admin.api.members.erase(person.userId, String(person.person.name));
    expect({
      theirs: await stagedOf(person.userId),
      others: await stagedOf(other.userId),
    }).toStrictEqual({ theirs: 0, others: 1 });
  });

  it("refuses the commit of a call still under way when its test data is reset, and the next call starts empty", async () => {
    const { builder, app, revision } = await setUp();
    const at = { app, revision };
    // Writes once a wait is over.
    const late = previewCall(builder, app, await requestFor(at, "notes.late"));
    await vi.waitFor(
      async () => {
        await expect(previewStores(app)).resolves.toHaveLength(1);
      },
      { timeout: 10_000, interval: 100 }
    );
    await builder.api.apps.preview.resetData(app);
    const settled = outcome(await late);
    const titles = outcome(
      await previewCall(builder, app, await requestFor(at, "notes.titles"))
    );
    expect({ settled: typeof settled, titles }).toStrictEqual({
      // Refused, whatever the code: it wrote nothing anywhere.
      settled: "string",
      titles: [],
    });
  });

  it("refuses the commit of a call still under way once its caller no longer builds the App, though its start let them in", async () => {
    const { builder, app, revision } = await setUp();
    const other = await signedInApi(idp, "builder");
    await builder.api.apps.members.add(app, {
      type: "person",
      id: other.userId,
      role: "builder",
    });
    const at = { app, revision };
    // Let in as it starts; writes once a wait is over, checked again then.
    const late = previewCall(other, app, await requestFor(at, "notes.late"));
    await vi.waitFor(
      async () => {
        await expect(previewStores(app)).resolves.toHaveLength(1);
      },
      { timeout: 10_000, interval: 100 }
    );
    await builder.api.apps.members.remove(app, {
      type: "person",
      id: other.userId,
    });
    const settled = outcome(await late);
    const titles = outcome(
      await previewCall(builder, app, await requestFor(at, "notes.titles"))
    );
    expect({ settled: typeof settled, titles }).toStrictEqual({
      // Refused, whatever the code: it wrote nothing anywhere.
      settled: "string",
      titles: [],
    });
  });

  it("is emptied for good when its App is removed", async () => {
    const { builder, app, storeId } = await withNote();
    await builder.api.apps.archive(app);
    await builder.api.apps.delete(app);
    await expect(storeEmptied(storeId)).resolves.toBeTruthy();
  });

  it("is never kept again once emptied, by a call that was already under way", async () => {
    const { builder, app, storeId } = await withNote();
    await builder.api.apps.preview.resetData(app);
    const kept = await refusalOf(
      keepThrowawayStore(env, storeIdSchema.parse(storeId))
    );
    expect({ kept, emptied: await storeEmptied(storeId) }).toStrictEqual({
      kept: "data.fixture_discarded",
      emptied: true,
    });
  });

  it("builds the draft again in place of a build an earlier release kept, whose server code no longer loads: a call once it built answers", async () => {
    const { app, titles } = await withNote();
    // What a release before kept: an earlier format, naming none of its
    // packages' files, on a seal of its own format, which this release's
    // seals never read.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      const now = state.storage.kv.get<{
        run: Record<string, unknown>;
        packages?: unknown;
      }>("built");
      if (now === undefined) {
        throw new Error("The preview kept no build.");
      }
      const { packages: _packages, ...before } = now;
      state.storage.kv.put("built", {
        ...before,
        format: 7,
        run: {
          ...now.run,
          seal: `${buildCachePrefix}draft-seal/${app}/sealed-before.json`,
        },
      });
    });
    // The call asks for the build; one once it ended runs on it.
    await titles();
    await previewOf(app).prepare();
    await expect(titles()).resolves.toStrictEqual(["Typed in"]);
  });

  it("drops an unreadable kept server seal on a call without clobbering a concurrent newer build", async () => {
    const { builder, app, titles } = await withNote();
    const corruptSeal = `${buildCachePrefix}draft-seal/${app}/unreadable-seal.json`;
    await runInDurableObject(previewOf(app), (_instance, state) => {
      const now = state.storage.kv.get<{
        run: Record<string, unknown>;
      }>("built");
      if (now === undefined) {
        throw new Error("The preview kept no build.");
      }
      state.storage.kv.put("built", {
        ...now,
        run: { ...now.run, seal: corruptSeal },
      });
    });

    // The call refuses as outdated and clears the unreadable kept build so
    // the next open rebuilds cleanly.
    const refused = await refusalOf(titles());
    const afterRefusal = await runInDurableObject(
      previewOf(app),
      (_instance, state) => state.storage.kv.get("built")
    );
    const reopened = await builder.api.apps.preview.open(app);
    const recovered = await titles();

    // A stale invalidation for an older revision or different seal never
    // clobbers the newer kept build.
    const kept = await runInDurableObject(previewOf(app), (_instance, state) =>
      state.storage.kv.get<{ revision: number; run: { seal: string } }>("built")
    );
    if (kept === undefined) {
      throw new Error("Expected a kept build after reopen.");
    }
    await previewOf(app).dropUnreadableRun(kept.revision - 1, kept.run.seal);
    await previewOf(app).dropUnreadableRun(kept.revision, corruptSeal);
    const fast = await builder.api.apps.preview.open(app);

    expect({
      refused,
      afterRefusal,
      reopenedCold: reopened.cold,
      recovered,
      fastCold: fast.cold,
      fastArtifactMatches: fast.artifact === reopened.artifact,
    }).toStrictEqual({
      refused: "app.preview_outdated",
      afterRefusal: undefined,
      reopenedCold: true,
      recovered: ["Typed in"],
      fastCold: undefined,
      fastArtifactMatches: true,
    });
  });
});

/** The schema App `app`'s preview records its test store holding. */
const heldSchema = async (
  app: Parameters<typeof previewStores>[0]
): Promise<string> =>
  await runInDurableObject(
    previewOf(app),
    (_instance, state) =>
      state.storage.kv.get<{ schema: string }>("testStore")?.schema ?? ""
  );

/** The schema hash `files`' definition gives its store. */
const schemaOfApp = async (files: TestApp): Promise<string> =>
  await schemaHash(definitionManifest(files.definition).schema);

/**
 * A migration of the notes from `fromSchema` to `toSchema`, giving each a
 * category with `handler`.
 */
const categoryMigration = (
  fromSchema: string,
  toSchema: string,
  handler: string
): string => `import { defineMigration, v } from "@grasp-os/sdk/app";

export default defineMigration({
  name: "derive-category",
  table: "notes",
  fromSchema: ${JSON.stringify(fromSchema)},
  toSchema: ${JSON.stringify(toSchema)},
  input: v.object({ title: v.string().min(1).max(200) }),
  output: v.object({
    title: v.string().min(1).max(200),
    category: v.enum(["launch", "general"]).default("general"),
  }),
  fixtures: [{ row: { title: "Note" } }],
  handler: ${handler},
});
`;

/** `categoryMigration` that throws on the note "Typed in". */
const failingMigration = (fromSchema: string, toSchema: string): string =>
  categoryMigration(
    fromSchema,
    toSchema,
    `(ctx, row) => {
    if (row.title === "Typed in") {
      throw new Error("This note can't move.");
    }
    return { ...row, category: "general" as const };
  }`
  );

/** `categoryMigration` that gives every note the launch category. */
const derivingMigration = (fromSchema: string, toSchema: string): string =>
  categoryMigration(
    fromSchema,
    toSchema,
    `(ctx, row) => ({ ...row, category: "launch" as const })`
  );

/** How many test stores App `app`'s preview names. */
const storeCount = async (app: Parameters<typeof previewStores>[0]) => {
  const named = await previewStores(app);
  return named.length;
};

/** The test data's titles, read through the preview as it is now. */
const titlesOf = async (
  builder: Parameters<typeof previewCall>[0],
  app: Parameters<typeof requestFor>[0]["app"]
): Promise<unknown> =>
  outcome(
    await previewCall(
      builder,
      app,
      await requestFor({ app, revision: 0 }, "notes.titles")
    )
  );

describe(
  "a draft preview's test data as its data model changes",
  { timeout: 180_000 },
  () => {
    it("follows the build the preview shows: back to the App's version's data model while the draft's change of it is refused with nothing else kept, and on once a change of it passes", async () => {
      const { builder, app, revision, write, titles } = await withNote();
      const tableNames = async (): Promise<string[]> => {
        const tables = await builder.api.apps.preview.tables(app);
        return tables.map(({ name }) => name).toSorted();
      };
      const added = await write(withTables(1), revision);
      const withTable = { titles: await titles(), tables: await tableNames() };
      // Nothing kept (a deploy), so the refused change keeps the version.
      await runInDurableObject(previewOf(app), (_instance, state) => {
        state.storage.kv.delete("built");
      });
      const refused = await write(
        withFiles(withTables(1), {
          "src/routes/index.tsx": "export default function Desk( {",
        }),
        added
      );
      const onVersion = { titles: await titles(), tables: await tableNames() };
      // Its page fixed: the change of the data model passes.
      await write(
        withFiles(withTables(1), {
          "src/routes/index.tsx":
            notesFiles("drafted").files["src/routes/index.tsx"] ?? "",
        }),
        refused
      );
      const again = { titles: await titles(), tables: await tableNames() };
      expect({
        withTable,
        onVersion,
        again,
        stores: await storeCount(app),
      }).toStrictEqual({
        withTable: { titles: ["Typed in"], tables: ["extra1", "notes"] },
        // The table the version doesn't have went, with what it held.
        onVersion: { titles: ["Typed in"], tables: ["notes"] },
        again: { titles: ["Typed in"], tables: ["extra1", "notes"] },
        stores: 1,
      });
    });

    it("carries its records across a table added, a field added, a field renamed, and a table removed and added again", async () => {
      const { builder, app, revision, write } = await withNote();
      const added = await write(withTables(1), revision);
      const afterTable = await titlesOf(builder, app);
      const field = await write(
        notesWith({
          notes: {
            fields: {
              title: "v.string().min(1).max(200)",
              done: "v.boolean().optional()",
            },
            access: { read: "appMembers", write: "appMembers" },
          },
        }),
        added
      );
      const afterField = await titlesOf(builder, app);
      const renamed = await write(renamedTitle(), field);
      const afterRename = await titlesOf(builder, app);
      const removed = await write(withoutTables(), renamed);
      const whileRemoved = await titlesOf(builder, app);
      await write(notesWith(notesTables), removed);
      await write(
        {
          "server/notes.ts": notesFiles("back").files["server/notes.ts"] ?? "",
        },
        removed + 1
      );
      expect({
        afterTable,
        afterField,
        afterRename,
        whileRemoved,
        back: await titlesOf(builder, app),
        stores: await storeCount(app),
      }).toStrictEqual({
        afterTable: ["Typed in"],
        afterField: ["Typed in"],
        afterRename: ["Typed in"],
        // A draft with no table keeps the store, its records kept aside.
        whileRemoved: [],
        back: ["Typed in"],
        stores: 1,
      });
    });

    it("keeps one store across ten changes of the schema, every record in it", async () => {
      const { builder, app, write } = await setUp();
      let { revision } = await builder.api.drafts.get({ kind: "app", id: app });
      for (let change = 1; change <= 10; change += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one change after another
        revision = await write(withTables(change), revision);
        // oxlint-disable-next-line no-await-in-loop -- as above
        await previewCall(
          builder,
          app,
          // oxlint-disable-next-line no-await-in-loop -- as above
          await requestFor({ app, revision }, "notes.create", {
            title: `Change ${change}`,
          })
        );
      }
      expect({
        stores: await storeCount(app),
        titles: await titlesOf(builder, app),
      }).toStrictEqual({
        stores: 1,
        titles: Array.from(
          { length: 10 },
          (_, index) => `Change ${index + 1}`
        ).toSorted(),
      });
    });

    it("empties its test data as a reset does when the store can't take a change, and says which table to the builders and the agent", async () => {
      const { builder, app, revision, write, storeId } = await withNote();
      const before = await builder.api.apps.preview.testDataEmptied(app);
      // Narrower: the records it holds may not fit, and no migration says how.
      const narrowed = await write(
        notesWith({
          notes: {
            fields: { title: "v.string().max(5)" },
            access: { read: "appMembers", write: "appMembers" },
          },
        }),
        revision
      );
      const titles = await titlesOf(builder, app);
      const emptied = await builder.api.apps.preview.testDataEmptied(app);
      const reports = await previewOf(app).reports(narrowed, 0);
      await vi.waitFor(
        async () => {
          await expect(storeEmptied(storeId)).resolves.toBeTruthy();
        },
        { timeout: 10_000, interval: 100 }
      );
      // Test data added again: nothing is empty any more.
      await previewCall(
        builder,
        app,
        await requestFor({ app, revision: narrowed }, "notes.create", {
          title: "New",
        })
      );
      expect({
        before,
        titles,
        emptied: emptied?.tables,
        told: reports.problems.map(({ kind, message }) => ({ kind, message })),
        afterAdded: await builder.api.apps.preview.testDataEmptied(app),
      }).toStrictEqual({
        before: null,
        titles: [],
        emptied: ["notes"],
        told: [
          {
            kind: "warning",
            message:
              "The test data was emptied: the change to notes couldn't keep its records.",
          },
        ],
        afterAdded: null,
      });
    });

    it("lets a call that read the seed before a change emptied the test data go on, on the new store", async () => {
      const { builder, app, revision, write, storeId } = await withNote();
      const { seed } = await previewOf(app).run();
      const narrowed = await write(
        notesWith({
          notes: {
            fields: { title: "v.string().max(5)" },
            access: { read: "appMembers", write: "appMembers" },
          },
        }),
        revision
      );
      await titlesOf(builder, app);
      const held = await runInDurableObject(
        previewOf(app),
        (_instance, state) =>
          state.storage.kv.get<{ schema: string }>("testStore")?.schema ?? ""
      );
      const named = await previewOf(app).testStore({
        seed,
        revision: narrowed,
        schema: held,
      });
      await vi.waitFor(
        async () => {
          await expect(previewStores(app)).resolves.toStrictEqual([named]);
        },
        { timeout: 10_000, interval: 100 }
      );
      expect(named).not.toBe(storeId);
    });

    it("carries its records into a checkpoint restored with an earlier schema, as the draft's next revision", async () => {
      const { builder, app, revision, write } = await withNote();
      const subject = { kind: "app", id: app } as const;
      const [before] = await builder.api.drafts.checkpoints(subject);
      const changed = await write(withTables(1), revision);
      await previewCall(
        builder,
        app,
        await requestFor({ app, revision: changed }, "notes.create", {
          title: "Later",
        })
      );
      await builder.api.drafts.restore(subject, before?.number ?? 0, changed);
      expect({
        titles: await titlesOf(builder, app),
        stores: await storeCount(app),
      }).toStrictEqual({ titles: ["Later", "Typed in"], stores: 1 });
    });

    it("refuses a call that read the seed before its test data was reset, and never names that store again", async () => {
      const { builder, app, storeId } = await withNote();
      // A call under way read the seed, then the test data was reset.
      const { seed, shown } = await previewOf(app).run();
      await builder.api.apps.preview.resetData(app);
      const refused = await refusalOf(
        previewOf(app).testStore({
          seed,
          revision: shown.revision,
          schema: "any",
        })
      );
      expect({
        refused,
        emptied: await storeEmptied(storeId),
        named: await previewStores(app),
      }).toStrictEqual({
        refused: "app.preview_outdated",
        emptied: true,
        named: [],
      });
    });

    it("never brings the store back to an older schema for a call of an earlier revision", async () => {
      const { builder, app, revision, write } = await withNote();
      const { seed } = await previewOf(app).run();
      const changed = await write(withTables(1), revision);
      await titlesOf(builder, app);
      // A call of the earlier revision, sealed before the change, arrives late.
      const refused = await refusalOf(
        previewOf(app).testStore({ seed, revision, schema: "older" })
      );
      // And one of the newer revision once the draft moved on again.
      const again = await write(withTables(2), changed);
      await titlesOf(builder, app);
      const late = await refusalOf(
        previewOf(app).testStore({ seed, revision: changed, schema: "newer" })
      );
      expect({
        refused,
        late,
        again: again > changed,
        titles: await titlesOf(builder, app),
      }).toStrictEqual({
        refused: "app.preview_outdated",
        late: "app.preview_outdated",
        again: true,
        titles: ["Typed in"],
      });
    });

    it("moves the store again when its answer to a move never came, so the draft going back works", async () => {
      const { builder, app, revision, write } = await withNote();
      const atNotes = await heldSchema(app);
      const changed = await write(withTables(1), revision);
      await titlesOf(builder, app);
      const atMore = await heldSchema(app);
      // The store took the move, but its answer never came: the object
      // still records the schema before, and the move it began.
      await runInDurableObject(previewOf(app), (_instance, state) => {
        const now = state.storage.kv.get<Record<string, unknown>>("testStore");
        state.storage.kv.put("testStore", {
          ...now,
          schema: atNotes,
          moving: atMore,
        });
      });
      // The draft goes back to the schema the object recorded.
      await write(notesWith(notesTables), changed);
      await expect(titlesOf(builder, app)).resolves.toStrictEqual(["Typed in"]);
    });

    it("answers a call the store refuses as of an older schema as the preview's own refusal, never a publish's", async () => {
      const { builder, app, revision, write } = await withNote();
      const atNotes = await heldSchema(app);
      const changed = await write(withTables(1), revision);
      await titlesOf(builder, app);
      // The object records the earlier schema, with nothing under way, while
      // the store holds the newer one; the draft goes back to the earlier.
      await runInDurableObject(previewOf(app), (_instance, state) => {
        const now = state.storage.kv.get<Record<string, unknown>>("testStore");
        state.storage.kv.put("testStore", { ...now, schema: atNotes });
      });
      await write(notesWith(notesTables), changed);
      expect({
        call: await titlesOf(builder, app),
        data: await refusalOf(
          builder.api.apps.preview.records(app, "notes", null)
        ),
      }).toStrictEqual({
        call: "app.preview_outdated",
        data: "app.preview_outdated",
      });
    });

    it("empties its test data, naming the table, when the draft declares a migration from a schema the test data has moved on from", async () => {
      const { builder, app, revision, write } = await withNote();
      // An extra table first: the test data moves to that schema.
      const extra = await write(withTables(1), revision);
      await titlesOf(builder, app);
      // Then a field derived by a migration from the published schema.
      const derived = notesWith({
        ...withTablesSpec(1),
        notes: {
          fields: {
            title: "v.string().min(1).max(200)",
            category: 'v.enum(["launch", "general"]).default("general")',
          },
          access: { read: "appMembers", write: "appMembers" },
        },
      });
      await write(
        withFiles(derived, {
          "server/migrations/derive-category.ts": derivingMigration(
            await schemaOfApp(notesWith(notesTables)),
            await schemaOfApp(derived)
          ),
        }),
        extra
      );
      const titles = await titlesOf(builder, app);
      const emptied = await builder.api.apps.preview.testDataEmptied(app);
      expect({ titles, emptied: emptied?.tables }).toStrictEqual({
        // Never carried by the plain change, as the migration would have
        // made the live records differently.
        titles: [],
        emptied: ["notes"],
      });
    });

    it("resets its test data while a build of the draft is under way, both settling", async () => {
      const { builder, app, revision, write, storeId } = await withNote();
      // The write builds the draft as it lands; the reset comes meanwhile.
      const writing = write(withTables(1), revision);
      await builder.api.apps.preview.resetData(app);
      await writing;
      expect({
        titles: await titlesOf(builder, app),
        emptied: await storeEmptied(storeId),
      }).toStrictEqual({ titles: [], emptied: true });
    });

    it("empties every test store when its App is removed during a move of the store to a new schema", async () => {
      const { builder, app, revision, write, storeId } = await withNote();
      await write(withTables(1), revision);
      // The call moves the store to the new schema; the App goes meanwhile.
      const moving = titlesOf(builder, app).catch(() => null);
      await builder.api.apps.archive(app);
      await builder.api.apps.delete(app);
      await moving;
      await vi.waitFor(
        async () => {
          await expect(storeEmptied(storeId)).resolves.toBeTruthy();
        },
        { timeout: 10_000, interval: 100 }
      );
      await expect(previewStores(app)).resolves.toStrictEqual([]);
    });

    it("empties its test data when a migration fails on a test record, naming the table, nothing of it applied", async () => {
      const { builder, app, revision, write, storeId } = await withNote();
      const withCategory = notesWith({
        notes: {
          fields: {
            title: "v.string().min(1).max(200)",
            category: 'v.enum(["launch", "general"]).default("general")',
          },
          access: { read: "appMembers", write: "appMembers" },
        },
      });
      const migrated = withFiles(withCategory, {
        "server/migrations/derive-category.ts": failingMigration(
          await schemaOfApp(notesWith(notesTables)),
          await schemaOfApp(withCategory)
        ),
      });
      await write(migrated, revision);
      const titles = await titlesOf(builder, app);
      await vi.waitFor(
        async () => {
          await expect(storeEmptied(storeId)).resolves.toBeTruthy();
        },
        { timeout: 10_000, interval: 100 }
      );
      const emptied = await builder.api.apps.preview.testDataEmptied(app);
      expect({
        titles,
        emptied: emptied?.tables,
        stores: await storeCount(app),
      }).toStrictEqual({ titles: [], emptied: ["notes"], stores: 1 });
    });
  }
);

describe("a draft preview of an App with no page", { timeout: 180_000 }, () => {
  it("runs its calls on the draft as its gate passed it, with no frame kept to show", async () => {
    const { owner, app } = await appWith(withoutTables(), "Notes");
    // What the agent's write waits for: the gate of the draft as it is.
    await previewOf(app).prepare();

    const answer = await callDraftOn(
      env,
      owner,
      app,
      JSON.stringify({
        reference: { name: "notes.titles", kind: "query" },
        args: {},
      }),
      { deadline: Date.now() + 60_000, origin: "page" }
    );

    expect(outcome(answer)).toStrictEqual([]);
  });

  it("answers a call as still being prepared once the draft's seal was swept, sealing it again in the background, never within the call", async () => {
    const { owner, app } = await appWith(withoutTables(), "Notes");
    await previewOf(app).prepare();
    const titles = async () =>
      outcome(
        await callDraftOn(
          env,
          owner,
          app,
          JSON.stringify({
            reference: { name: "notes.titles", kind: "query" },
            args: {},
          }),
          { deadline: Date.now() + 60_000, origin: "page" }
        )
      );
    // Swept from R2, as the build cache's sweep takes what nobody holds.
    const sealed = await env.FILES.list({
      prefix: `${buildCachePrefix}draft-seal/${app}/`,
    });
    await env.FILES.delete(sealed.objects.map(({ key }) => key));

    const first = await withSandbox({ hold: "inspection" }, async (sandbox) => {
      const asked = titles();
      // Sealed again, held: the call answered all the same.
      await sandbox.reached();
      const answered = await asked;
      sandbox.release();
      return answered;
    });
    await vi.waitFor(
      async () => {
        await expect(titles()).resolves.toStrictEqual([]);
      },
      { timeout: 60_000, interval: 100 }
    );

    expect(first).toBe("page.build_slow");
  });
});
