import { appErrors } from "@grasp-os/shared/apps";
import { draftErrors } from "@grasp-os/shared/drafts";
import { roleErrors } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { appDraftedAt, draftOf } from "../src/apps/drafts/drafted.ts";
import { draftOfObject } from "../src/apps/drafts/object-drafts.ts";
import {
  defineInOrder,
  draftDefinitionOf,
  idp,
  restyled,
  returned,
  setUp,
  tryEach,
  findApp,
} from "./agent-builds-harness.ts";
import {
  buildingApisIn,
  codeResults,
  codeStep,
  says,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { definedWith, redefined } from "./app-definitions.ts";
import { commitApp, published, release, requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdpWith } from "./idp.ts";
import { restoredAndPublished } from "./live-version.ts";
import { notesFiles } from "./notes-client-app.ts";
import { calledAs } from "./sealed-apps.ts";
import { signedInApi } from "./sign-in.ts";

// the `build` API in a chat's code: the chat's agent building Apps for its
// person in a draft of its own, and repairing what its checks report.
// These tests start from the ways it can fail: the agent builds past what
// its person may do (an App they don't build, or any App for someone who
// doesn't build), or not at all for someone who does; the agent writes a
// workflow into an App, whose calls no admin approves binding by binding;
// the agent's draft and a builder's commits overwrite each other; a draft
// that doesn't pass reaches the App; and a repair loop that never ends.

mockIdpWith(idp);

/**
 * `builder`'s draft of App `app` over version `version`: that version
 * restored as the draft (its files and definition, over the version
 * live), and a change of their own written over it.
 */
const draftOver = async (
  builder: Awaited<ReturnType<typeof signedInApi>>,
  app: string,
  version: number
): Promise<void> => {
  const subject = { kind: "app", id: app } as const;
  const { revision } = await builder.api.drafts.get(subject);
  const restored = await builder.api.versions.restore(
    subject,
    version,
    revision
  );
  await builder.api.drafts.write(subject, restored.revision, {
    "notes.md": "Notes\n",
  });
};

/** Code that writes the App `app`'s draft, and calls an App's function it doesn't have. */
const writeAndCall = (app: string): string =>
  tryEach({
    write: `(await tools.buildWrite({ app: ${JSON.stringify(app)}, changes: { "notes.md": "new" }, revision: (await tools.buildFiles({ app: ${JSON.stringify(app)} })).revision })).changed`,
    call: `await tools.buildCall({ app: "app_refused", method: "count" })`,
  });

/** What `call` returns, or the message of what it throws. */
const settled = async (call: () => Promise<unknown>): Promise<unknown> => {
  try {
    return await call();
  } catch (error) {
    return error instanceof Error ? error.message : error;
  }
};

describe("building Apps from a chat", { timeout: 120_000 }, () => {
  it("changes a definition whose table holds records, says what each change does to them, and records each change", async () => {
    // Version 1: the Notes App, current, with a note in its store, and an
    // answer its definition kept for a category it no longer has.
    const { builder, chat } = await setUp([
      codeStep(`const [app] = (await tools.appsList()).filter(({ name }) => name === "Notes");
        ${defineInOrder}
        const steps = {};
        // A field the released version has: renamed by its ID, its values
        // following it as the version is published, and back.
        const away = await define({ op: "renameField", table: "notes", field: "title", name: "heading" });
        const back = await define({ op: "renameField", table: "notes", field: "heading", name: "title" });
        steps.released = away.ok && back.ok && away.plan.refused.length === 0;
        // A field the note lacks: checked against it, answered or not.
        const unanswered = await define({ op: "addField", table: "notes", name: "category", type: "v.string()" });
        steps.unanswered = unanswered.ok && unanswered.plan.checks;
        const answered = await define({ op: "changeField", table: "notes", field: "category", type: "v.string()", answer: "general" });
        steps.answered = answered.ok && answered.plan.checks;
        // An answer belongs to the version it is committed with: the
        // draft starts with none of the released version's, and keeps its
        // own through a rename of its field, which this draft added.
        const renamed = await define({ op: "renameField", table: "notes", field: "category", name: "topic" });
        steps.renamed = renamed.ok && renamed.plan.checks;
        const sensitive = await define({ op: "setAccess", table: "notes", access: { read: "owner", write: "owner" }, sensitive: true });
        steps.sensitive = sensitive.ok && sensitive.plan.sensitiveTables;
        return steps;`),
      says("Defined."),
    ]);
    const { id: app } = await builder.api.apps.create({ name: "Notes" });
    await release(
      builder,
      app,
      redefined(notesFiles, (definition) => ({
        ...definition,
        answers: [
          {
            table: definition.tables[0]?.id ?? "",
            field: definition.tables[0]?.fields[0]?.id ?? "",
            value: "Untitled",
          },
        ],
      }))
    );
    await calledAs(
      await builder.api.whoami(),
      app,
      { name: "notes.create", kind: "mutation" },
      { title: "Plan" }
    );

    await chat.ask("Give the notes a category");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    const steps = z
      .object({ released: z.boolean() })
      .loose()
      .parse(returned(result?.text));
    const events = await allEvents();
    const defined = events.filter(
      ({ action, detail }) =>
        action === "agent.call" &&
        detail.chat === chat.chat.id &&
        detail.method === "build.define"
    );
    const { answers } = await draftDefinitionOf(app);
    expect({
      ...steps,
      answers: answers.map(({ value }) => value),
      audited: defined.map(({ detail }) => [detail.op, detail.table]),
    }).toStrictEqual({
      released: true,
      unanswered: [
        {
          table: "notes",
          field: "category",
          date: false,
          answer: null,
          answered: false,
          absent: true,
          nulls: false,
        },
      ],
      answered: [
        {
          table: "notes",
          field: "category",
          date: false,
          answer: "general",
          answered: true,
          absent: true,
          nulls: false,
        },
      ],
      renamed: [
        {
          table: "notes",
          field: "topic",
          date: false,
          answer: "general",
          answered: true,
          absent: true,
          nulls: false,
        },
      ],
      answers: ["general"],
      sensitive: ["notes"],
      audited: [
        ["renameField", "notes"],
        ["renameField", "notes"],
        ["addField", "notes"],
        ["changeField", "notes"],
        ["renameField", "notes"],
        ["setAccess", "notes"],
      ],
    });
  });

  it("makes several definition changes in one call, each checked as its own tool would, and saves all of them or none", async () => {
    const invoices = {
      op: "addTable",
      name: "invoices",
      fields: { amount: "v.number()" },
      access: { read: "appMembers", write: "appMembers" },
    };
    const due = {
      op: "addField",
      table: "invoices",
      name: "due",
      type: "v.timestamp().optional()",
    };
    // 36 characters each: six and the cut's mark fit in an identifier.
    const ledgers = Array.from(
      { length: 8 },
      (_, index) => `quarterly_ledger_entries_of_region_${index}`
    );
    const { chat, existing } = await setUp((app) => [
      // The last change names a table there isn't: none of them is made.
      toolStep("changeDefinition", {
        app,
        changes: [
          invoices,
          due,
          { op: "addBinding", binding: "people" },
          {
            op: "addField",
            table: "payments",
            name: "paid",
            type: "v.boolean()",
          },
        ],
      }),
      toolStep("changeDefinition", {
        app,
        changes: [
          invoices,
          due,
          {
            op: "addIndex",
            table: "invoices",
            name: "by_due",
            fields: ["due"],
          },
        ],
      }),
      // More names than an audit's list holds: none of these tables is there.
      toolStep("changeDefinition", {
        app,
        changes: ledgers.map((table) => ({
          op: "addField",
          table,
          name: "posted",
          type: "v.boolean()",
        })),
      }),
      says("Defined."),
    ]);

    await chat.ask("Track the invoices");

    const [refused, made] = await toolResults(chat.stub, chat.chat.id);
    const events = await allEvents();
    const defined = events.filter(
      ({ action, detail }) =>
        action === "agent.call" &&
        detail.chat === chat.chat.id &&
        detail.method === "build.define"
    );
    const { tables } = await draftDefinitionOf(existing);
    expect({
      refused: [
        refused?.text.includes('"ok":false'),
        refused?.text.includes("payments"),
      ],
      made: made?.text.includes('"ok":true'),
      tables: tables.map(({ name, fields }) => [
        name,
        fields.map((field) => field.name),
      ]),
      // One call each, of every change in it, in order.
      audited: defined.map(({ detail }) => [
        detail.changes,
        detail.op,
        detail.table,
        detail.alias,
        detail.ok,
      ]),
    }).toStrictEqual({
      refused: [true, true],
      made: true,
      tables: [["invoices", ["amount", "due"]]],
      audited: [
        [
          4,
          "addTable,addField,addBinding,addField",
          undefined,
          undefined,
          false,
        ],
        [
          3,
          "addTable,addField,addIndex",
          "invoices,invoices,invoices",
          null,
          true,
        ],
        // Even long batches record only operation names on refusal.
        [
          8,
          Array.from({ length: 8 }, () => "addField").join(","),
          undefined,
          undefined,
          false,
        ],
      ],
    });
  });

  it("changes the definition from code only over the revision it read, each change answering the revision the next goes over", async () => {
    const { chat, existing } = await setUp((app) => [
      codeStep(`const app = ${JSON.stringify(app)};
        const { revision } = await tools.buildFiles({ app });
        const defined = await tools.buildDefine({ app, changes: [{ op: "addTable", name: "invoices", fields: { amount: "v.number()" } }], revision });
        const written = await tools.buildWrite({ app, changes: { "notes.md": "Notes\\n" }, revision: defined.revision });
        const stale = await tools.buildDefine({ app, changes: [{ op: "addField", table: "invoices", name: "due", type: "v.timestamp().optional()" }], revision: defined.revision }).then(() => "ok", (error) => error.message);
        return { chained: written.revision === defined.revision + 1, stale };`),
      says("Defined."),
    ]);

    await chat.ask("Track the invoices");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    const steps = z
      .object({ chained: z.boolean(), stale: z.string() })
      .parse(returned(result?.text));
    const { tables } = await draftDefinitionOf(existing);
    expect({
      chained: steps.chained,
      stale: steps.stale.includes(draftErrors.create("draft.conflict").message),
      tables: tables.map(({ name, fields }) => [
        name,
        fields.map((field) => field.name),
      ]),
    }).toStrictEqual({
      chained: true,
      stale: true,
      tables: [["invoices", ["amount"]]],
    });
  });

  it("changes the definition only as it last knew the files the definition generates, never over a builder's change since, and again once it read them", async () => {
    const due = {
      table: "invoices",
      name: "due",
      type: "v.timestamp().optional()",
    };
    const { builder, existing, chat } = await setUp((app) => [
      toolStep("addField", {
        app,
        table: "invoices",
        name: "paid",
        type: "v.boolean().optional()",
      }),
      says("Added."),
      toolStep("addField", { app, ...due }),
      toolStep("readFile", { app, path: "grasp.config.ts" }),
      toolStep("readFile", { app, path: "server/schema.ts" }),
      toolStep("addField", { app, ...due }),
      says("Added."),
    ]);
    const subject = { kind: "app", id: existing } as const;
    const builderDefines = async (operation: Record<string, unknown>) => {
      const { revision } = await builder.api.drafts.get(subject);
      await builder.api.apps.define(existing, revision, operation);
    };
    await builderDefines({
      op: "addTable",
      name: "invoices",
      fields: { amount: "v.number()" },
    });
    await chat.ask("Track whether invoices are paid");
    // The builder changes the definition after the agent last saw it.
    await builderDefines({
      op: "addField",
      table: "invoices",
      name: "notes",
      type: "v.string().optional()",
    });

    await chat.ask("Give them a due date");

    const results = await toolResults(chat.stub, chat.chat.id);
    const [paid, refused] = results;
    const added = results.at(-1);
    const { tables } = await draftDefinitionOf(existing);
    expect({
      paid: [paid?.tool, paid?.isError],
      refused: [refused?.tool, refused?.isError],
      says: refused?.text.includes("changed in the draft since you last read"),
      added: [added?.tool, added?.isError],
      tables: tables.map(({ name, fields }) => [
        name,
        fields.map((field) => field.name),
      ]),
    }).toStrictEqual({
      paid: ["addField", false],
      refused: ["addField", true],
      says: true,
      added: ["addField", false],
      tables: [["invoices", ["amount", "paid", "notes", "due"]]],
    });
  });

  it("removes what the definition holds with the definition tools, recording each by its table or alias", async () => {
    const { builder, chat } = await setUp([
      codeStep(`const [app] = (await tools.appsList()).filter(({ name }) => name === "Notes");
        ${defineInOrder}
        const steps = [
          await define({ op: "addBinding", binding: "people" }),
          await define({ op: "removeIndex", table: "notes", name: "by_updated" }),
          await define({ op: "removeField", table: "notes", field: "body" }),
          await define({ op: "removeBinding", alias: "people" }),
          await define({ op: "removeTable", table: "notes" }),
        ].map((answered) => (answered.ok ? "ok" : answered.problem));
        const schema = (await tools.buildFiles({ app: app.id })).files["server/schema.ts"];
        return { steps, schema: schema.includes("notes") };`),
      says("Removed."),
    ]);
    const { id: app } = await builder.api.apps.create({ name: "Notes" });
    await release(builder, app, notesFiles);

    await chat.ask("Start the data model over");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    const events = await allEvents();
    const defined = events.filter(
      ({ action, detail }) =>
        action === "agent.call" &&
        detail.chat === chat.chat.id &&
        detail.method === "build.define"
    );
    const held = await draftDefinitionOf(app);
    expect({
      ...z.object({}).loose().parse(returned(result?.text)),
      definition: [held.tables.length, Object.keys(held.bindings).length],
      audited: defined.map(({ detail }) => [
        detail.op,
        detail.table,
        detail.alias,
      ]),
    }).toStrictEqual({
      steps: Array.from({ length: 5 }, () => "ok"),
      definition: [0, 0],
      schema: false,
      audited: [
        ["addBinding", null, "people"],
        ["removeIndex", "notes", null],
        ["removeField", "notes", null],
        ["removeBinding", null, "people"],
        ["removeTable", "notes", null],
      ],
    });
  });

  it("saves a new App's first write with the definition it gets, so its draft reads and previews whole", async () => {
    const { chat } = await setUp(
      [
        codeStep(`${findApp}
        const written = await tools.buildWrite({ app: app.id, changes: ${JSON.stringify({ "src/routes/index.tsx": restyled.replace(' className="rounded-full"', "") })}, revision: (await tools.buildFiles({ app: app.id })).revision });
        const draft = await tools.buildFiles({ app: app.id });
        return { changed: written.changed.toSorted(), files: Object.keys(draft.files).toSorted() };`),
        says("Written."),
      ],
      "builder",
      true
    );

    await chat.ask("Build a desk");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    const files = [
      "grasp.config.ts",
      "server/_generated/api.ts",
      "server/_generated/dataModel.ts",
      "server/_generated/internal.ts",
      "server/_generated/server.ts",
      "server/schema.ts",
      "src/routes/index.tsx",
    ];
    expect(returned(result?.text)).toStrictEqual({ changed: files, files });
  });

  it("plans a definition change from the version people use, with the answer a version restored as the draft brought", async () => {
    const { builder, chat } = await setUp([
      codeStep(`const [app] = (await tools.appsList()).filter(({ name }) => name === "Notes");
        ${defineInOrder}
        const indexed = await define({ op: "addIndex", table: "notes", name: "by_title", fields: ["title"] });
        const answered = await define({ op: "changeField", table: "notes", field: "category", type: "v.string()", answer: "general" });
        return { indexed: indexed.ok && indexed.plan.checks, answered: answered.ok && answered.plan.checks };`),
      says("Indexed."),
    ]);
    const { id: app } = await builder.api.apps.create({ name: "Notes" });
    // Version 1 runs; version 2 adds a category its notes lack, answered,
    // and isn't current yet.
    await release(builder, app, notesFiles);
    await commitApp(
      builder.api,
      app,
      definedWith(notesFiles, {
        op: "addField",
        table: "notes",
        name: "category",
        type: "v.string()",
        answer: "general",
      })
    );
    // A builder's draft over version 2: the agent changes what they
    // began.
    await draftOver(builder, app, 2);

    await chat.ask("Index the notes by title");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    // Released from version 1, the notes still lack the category: the
    // plan of that move checks them for it, with version 2's answer, which
    // came back with its definition when it was restored as the draft;
    // answered again, it is the draft's own.
    const { answers } = await draftDefinitionOf(app);
    expect({
      ...z.object({}).loose().parse(returned(result?.text)),
      answers: answers.length,
    }).toStrictEqual({
      indexed: [
        {
          table: "notes",
          field: "category",
          date: false,
          answer: "general",
          answered: true,
          absent: true,
          nulls: false,
        },
      ],
      answered: [
        {
          table: "notes",
          field: "category",
          date: false,
          answer: "general",
          answered: true,
          absent: true,
          nulls: false,
        },
      ],
      answers: 1,
    });
  });

  it("renames a field a version that ran had, after an older one without it was restored and published, by its stable ID", async () => {
    const { builder, chat } = await setUp([
      codeStep(`const [app] = (await tools.appsList()).filter(({ name }) => name === "Notes");
        ${defineInOrder}
        return await define({ op: "renameField", table: "notes", field: "nickname", name: "displayName" });`),
      says("Renamed."),
    ]);
    const { id: app } = await builder.api.apps.create({ name: "Notes" });
    // Version 2 ran with a nickname, which people may have filled in;
    // then version 1, which has none, was restored and published.
    await release(builder, app, notesFiles);
    await release(
      builder,
      app,
      definedWith(notesFiles, {
        op: "addField",
        table: "notes",
        name: "nickname",
        type: "v.string().optional()",
      })
    );
    await restoredAndPublished(env, await builder.api.whoami(), app, 1);
    // A builder's draft over version 2 still: the agent changes what they
    // began.
    await draftOver(builder, app, 2);

    await chat.ask("Call the nickname a display name");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    // Its values, kept by the store since, follow its ID.
    expect(returned(result?.text)).toMatchObject({
      ok: true,
      plan: { refused: [] },
    });
  });

  it("keeps a draft's answer for a field whose type the version people use doesn't have yet, whatever that version answered", async () => {
    const { builder, chat } = await setUp([
      codeStep(`const [app] = (await tools.appsList()).filter(({ name }) => name === "Notes");
        ${defineInOrder}
        const changed = await define({ op: "changeField", table: "notes", field: "category", type: 'v.string().default("general")', answer: "general" });
        const indexed = await define({ op: "addIndex", table: "notes", name: "by_title", fields: ["title"] });
        return { changed: changed.ok, checks: indexed.ok && indexed.plan.checks };`),
      says("Changed."),
    ]);
    const { id: app } = await builder.api.apps.create({ name: "Notes" });
    // The version people use: a category that may be null, answered null.
    await release(
      builder,
      app,
      definedWith(notesFiles, {
        op: "addField",
        table: "notes",
        name: "category",
        type: "v.string().nullable().default(null)",
        answer: null,
      })
    );

    await chat.ask("Make the category required");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    // The draft's own answer stays through a later change: the notes
    // holding null need it to fit the category that can't be null.
    const { answers } = await draftDefinitionOf(app);
    expect({
      ...z.object({}).loose().parse(returned(result?.text)),
      answers: answers.map(({ value }) => value),
    }).toStrictEqual({
      changed: true,
      // The notes may hold null in it, which it no longer takes.
      checks: [
        {
          table: "notes",
          field: "category",
          date: false,
          answer: "general",
          answered: true,
          absent: false,
          nulls: true,
        },
      ],
      answers: ["general"],
    });
  });

  it("commits a definition that renames a field a version has, its ID kept", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id: app } = await builder.api.apps.create({ name: "Notes" });
    const nicknamed = definedWith(notesFiles, {
      op: "addField",
      table: "notes",
      name: "nickname",
      type: "v.string().optional()",
    });
    await release(builder, app, nicknamed);
    // Its definition.json written by hand, as an export or a builder
    // would: the field's ID kept, its name changed.
    const renamed = redefined(nicknamed, (definition) => ({
      ...definition,
      tables: definition.tables.map((table) => ({
        ...table,
        fields: table.fields.map((field) =>
          field.name === "nickname" ? { ...field, name: "displayName" } : field
        ),
      })),
    }));

    await expect(commitApp(builder.api, app, renamed)).resolves.toMatchObject({
      version: 2,
    });
  });

  it("keeps no change that leaves a file as the base has it", async () => {
    const ledger = `const [app] = (await tools.appsList()).filter(({ name }) => name === "Ledger");`;
    const { existing, chat } = await setUp([
      codeStep(`${ledger}
        const steps = [];
        steps.push((await tools.buildWrite({ app: app.id, changes: { "notes.md": "new", "gone.md": null }, revision: (await tools.buildFiles({ app: app.id })).revision })).changed);
        // Back as the base has it, and a missing file deleted again.
        steps.push((await tools.buildWrite({ app: app.id, changes: { "notes.md": null, "AGENTS.md": "# Ledger\\n", "gone.md": null }, revision: (await tools.buildFiles({ app: app.id })).revision })).changed);
        return steps;`),
      says("Nothing changed."),
    ]);

    await chat.ask("Try some notes");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect(returned(result?.text)).toStrictEqual([["notes.md"], []]);
    await expect(draftOf(env, existing)).resolves.toMatchObject({
      changes: {},
      revision: 2,
    });
    // Its builders see it as changing nothing.
    await expect(
      draftOfObject(await appDraftedAt(env, existing))
    ).resolves.toMatchObject({
      changed: [],
      revision: 2,
    });
  });

  it("builds for whoever builds, as them, with no permission of its own, and never past what they may do", async () => {
    const notFound = appErrors.create("app.not_found").message;
    // An admin in a new deployment, whose agent was granted nothing: they
    // build every App, so the agent writes it, as them.
    const asAdmin = await setUp(
      (app) => [codeStep(writeAndCall(app)), says("Done.")],
      "admin"
    );
    await asAdmin.chat.ask("Build something");
    const [result] = await codeResults(asAdmin.chat.stub, asAdmin.chat.chat.id);
    // Every permission the agent could hold reaches no further than its
    // person: a member who doesn't build it writes nothing of it, through
    // the `build` API itself, which their turns aren't offered.
    const asUser = await setUp([], "user");
    // The most an agent could hold on the App: reading and writing it.
    await requestGranted(idp, asUser.admin, {
      subject: asUser.chat.agent,
      object: { type: "app", appId: asUser.existing },
      actions: ["read", "write"],
      binding: "LEDGER",
    });
    const { build } = await buildingApisIn(asUser.chat);

    expect({
      admin: returned(result?.text),
      user: {
        write: await settled(async () => {
          const { revision } = await build.files(asUser.existing);
          const { changed } = await build.write(
            asUser.existing,
            { "notes.md": "new" },
            { revision }
          );
          return changed;
        }),
        call: await settled(
          async () => await build.call("app_refused", "count")
        ),
      },
    }).toStrictEqual({
      admin: { write: ["notes.md"], call: notFound },
      user: { write: notFound, call: notFound },
    });
  });

  it("changes only the Apps its person builds", async () => {
    const other = await signedInApi(idp, "builder");
    const { id: shared } = await other.api.apps.create({ name: "Shared" });
    await published(shared);
    const { id: unshared } = await other.api.apps.create({ name: "Other" });
    await published(unshared);
    const { person, chat } = await setUp([
      codeStep(
        tryEach({
          shared: `await tools.buildWrite({ app: ${JSON.stringify(shared)}, changes: { "a.md": "a" }, revision: (await tools.buildFiles({ app: ${JSON.stringify(shared)} })).revision })`,
          unshared: `await tools.buildWrite({ app: ${JSON.stringify(unshared)}, changes: { "a.md": "a" }, revision: (await tools.buildFiles({ app: ${JSON.stringify(unshared)} })).revision })`,
          sharedCall: `await tools.buildCall({ app: ${JSON.stringify(shared)}, method: "count" })`,
          unsharedCall: `await tools.buildCall({ app: ${JSON.stringify(unshared)}, method: "count" })`,
        })
      ),
      says("No."),
    ]);
    // They use the shared App's pages, but don't build it.
    await other.api.apps.members.add(shared, {
      type: "person",
      id: person.userId,
      role: "user",
    });

    await chat.ask("Change the other Apps");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect(returned(result?.text)).toStrictEqual({
      shared: roleErrors.create("role.forbidden").message,
      unshared: appErrors.create("app.not_found").message,
      sharedCall: roleErrors.create("role.forbidden").message,
      unsharedCall: appErrors.create("app.not_found").message,
    });
  });
});
