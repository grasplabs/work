import { appErrors } from "@grasp-os/shared/apps";
import { actorOf } from "@grasp-os/shared/audit";
import { appIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { draftOf, saveDraft } from "../src/apps/drafts/drafted.ts";
import { addSource } from "../src/brain/index.ts";
import { appPreview } from "../src/platform/durable-objects.ts";
import {
  createdApp,
  fixed,
  idp,
  intake,
  noWorkflows,
  restyled,
  returned,
  setUp,
  writing,
  findApp,
} from "./agent-builds-harness.ts";
import { chatOf, codeResults, codeStep, says } from "./agent-chat.ts";
import { mockIdpWith } from "./idp.ts";
import { defineNotes, notesCode } from "./notes-client-app.ts";
import { uniqueWord } from "./sign-in.ts";

// the `build` API in a chat's code: the chat's agent building Apps for its
// person in the App's shared draft, and repairing what its checks report,
// and a builder publishing what it wrote.
// These tests start from the ways it can fail: the agent builds past what
// its person may do (an App they don't build, or any App for someone who
// doesn't build), or not at all for someone who does; the agent writes a
// workflow into an App, whose calls no admin approves binding by binding;
// the agent's draft and a builder's commits overwrite each other; a draft
// that doesn't pass reaches the App; and a repair loop that never ends.

mockIdpWith(idp);

/** The refusal of an App's workflow files, naming `paths`. */
const naming = (...paths: string[]) =>
  `${noWorkflows} Take out: ${paths.map((path) => JSON.stringify(path)).join(", ")}.`;

const previewEcho = (word: string) =>
  codeStep(`${findApp}
        try {
          return await tools.buildCall({ app: app.id, method: "notes.echo", args: { word: ${JSON.stringify(word)} } });
        } catch (error) {
          return error.message;
        }`);

describe("building Apps from a chat", { timeout: 120_000 }, () => {
  it("publishes nothing that fails its checks", async () => {
    const { person, chat } = await setUp(
      [
        codeStep(`${findApp}
        await tools.buildWrite({ app: app.id, changes: ${JSON.stringify({ "src/routes/index.tsx": restyled })}, revision: (await tools.buildFiles({ app: app.id })).revision });
        return { passed: (await tools.buildCheck({ app: app.id })).passed };`),
        says("It doesn't pass yet."),
      ],
      "builder",
      true
    );

    await chat.ask("Build an invoice desk");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    const app = await createdApp(person.api);
    const { revision } = await person.api.drafts.get({
      kind: "app",
      id: app.id,
    });
    expect({
      checked: returned(result?.text),
      published: await person.api.drafts
        .publish({ kind: "app", id: app.id }, revision)
        .then(() => "published")
        .catch((error: unknown) => appErrors.codeOf(error)),
      app: await person.api.apps.get(app.id),
      versions: await person.api.versions.list({ kind: "app", id: app.id }),
    }).toMatchObject({
      checked: { passed: false },
      published: "app.draft_failed",
      app: { currentVersion: null, liveLabel: null },
      versions: [],
    });
  });

  it("type-checks a draft's server code as its seal would, with no preview open, and passes nothing that fails it", async () => {
    // Calls an internal function by its reference, typed as the seal's
    // generated references type it from the draft's own functions: what
    // it answers is typed, and a wrong call fails.
    const serverCode = `${(notesCode["server/notes.ts"] ?? "").replace(
      "import { action, doc, mutation, query }",
      'import { internal } from "@server/_generated/internal";\nimport { action, doc, internalQuery, mutation, query }'
    )}
export const listAll = internalQuery({
  args: {},
  returns: v.array(doc("notes")),
  handler: async (ctx) => await ctx.db.query("notes").take(100),
});

export const titles = action({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    const notes = await ctx.runQuery(internal.notes.listAll, {});
    return notes.map((note) => note.title);
  },
});
`;
    const wrongCall = serverCode.replace(
      "const notes = await ctx.runQuery(internal.notes.listAll, {});\n    return notes.map((note) => note.title);",
      "return await ctx.runQuery(internal.notes.missing, {});"
    );
    const sound = { ...notesCode, "server/notes.ts": serverCode };
    const mistyped = serverCode.replace(
      'import { noteFields } from "../values.ts";',
      'import { noteFields } from "../values.ts";\n\nexport const total: number = "seven";'
    );
    const { person, chat } = await setUp(
      [
        codeStep(`${findApp}
        ${defineNotes}
        // What the check says of the server code (its pages apart).
        const server = (check) => ({ errors: check.server.diagnostics.filter(({ severity }) => severity === "error").length, diagnostics: check.server.diagnostics.map(({ file, rule }) => ({ file, rule })) });
        await tools.buildWrite({ app: app.id, changes: ${JSON.stringify({ ...sound, "server/notes.ts": wrongCall })}, revision: (await tools.buildFiles({ app: app.id })).revision });
        const wrongCall = server(await tools.buildCheck({ app: app.id }));
        await tools.buildWrite({ app: app.id, changes: ${JSON.stringify({ "server/notes.ts": mistyped })}, revision: (await tools.buildFiles({ app: app.id })).revision });
        const checked = await tools.buildCheck({ app: app.id });
        const mistyped = server(checked);
        return { wrongCall, mistyped, checked: { passed: checked.passed, server: checked.server.status } };`),
        says("Checked."),
        says("The wrong call fails."),
      ],
      "builder",
      true
    );

    await chat.ask("Build a notes App");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect(returned(result?.text)).toMatchObject({
      wrongCall: {
        errors: 1,
        diagnostics: [{ file: "server/notes.ts", rule: "TS2339" }],
      },
      mistyped: {
        errors: 1,
        diagnostics: [{ file: "server/notes.ts", rule: "TS2322" }],
      },
      checked: { passed: false, server: "failed" },
    });
    const app = await createdApp(person.api);
    await expect(
      person.api.versions.list({ kind: "app", id: app.id })
    ).resolves.toStrictEqual([]);
  });

  it("builds and previews a draft with an unused import, and passes it once the lint's finding is fixed", async () => {
    // An unused name is a lint finding, never a type error: mid-edit, the
    // draft still builds, but its check refuses it, so its preview shows
    // nothing of it, and calls run nothing of it either: with no build of
    // the App yet, the call says what the check found.
    const unused = {
      ...notesCode,
      "server/notes.ts": (notesCode["server/notes.ts"] ?? "").replace(
        'import { noteFields } from "../values.ts";',
        'import { noteFields } from "../values.ts";\nimport { internal } from "@server/_generated/internal";'
      ),
      "src/routes/index.tsx": `import { Badge } from "@grasp-os/app-kit/components/badge";\n${notesCode["src/routes/index.tsx"] ?? ""}`,
    };
    const { chat } = await setUp(
      [
        codeStep(`${findApp}
        ${defineNotes}
        const written = await tools.buildWrite({ app: app.id, changes: ${JSON.stringify(unused)}, revision: (await tools.buildFiles({ app: app.id })).revision });
        const called = await tools.buildCall({ app: app.id, method: "notes.echo", args: { word: "hi" } });
        const refused = await tools.buildCheck({ app: app.id });
        const fixed = await tools.buildWrite({ app: app.id, changes: ${JSON.stringify(notesCode)}, revision: (await tools.buildFiles({ app: app.id })).revision });
        const passed = await tools.buildCheck({ app: app.id });
        const statuses = (check) => ({ passed: check.passed, pages: check.pages.status, server: check.server.status, lint: check.lint.status });
        return {
          written: written.errors,
          lint: refused.lint.diagnostics.map(({ file, rule, severity }) => ({ file, rule, severity })),
          called,
          refused: statuses(refused),
          fixed: fixed.errors,
          passed: passed.passed,
        };`),
        says("It passes once it was clean."),
      ],
      "builder",
      true
    );

    await chat.ask("Build a notes App");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect(returned(result?.text)).toStrictEqual({
      // Its check finds the two unused names: the write says so.
      written: 2,
      lint: [
        {
          file: "server/notes.ts",
          rule: "no-unused-vars",
          severity: "error",
        },
        {
          file: "src/routes/index.tsx",
          rule: "no-unused-vars",
          severity: "error",
        },
      ],
      called: {
        ok: false,
        code: "page.build_failed",
        message: [
          "This App's pages have errors. Ask Grasp in the chat to fix them.",
          "server/notes.ts:7: Identifier 'internal' is imported but never used.",
          "src/routes/index.tsx:1: Identifier 'Badge' is imported but never used.",
        ].join("\n"),
        testData: true,
      },
      refused: {
        passed: false,
        pages: "ok",
        server: "ok",
        lint: "failed",
      },
      fixed: 0,
      passed: true,
    });
  });

  it("reads members-only recall in builder and ordinary chats, marks privateRead, and allows preview calls without blocking", async () => {
    const topic = `Project ${uniqueWord()}`;
    const marker = uniqueWord();
    const { chat, person } = await setUp(
      [
        codeStep(`${findApp}
        ${defineNotes}
        return await tools.buildWrite({ app: app.id, changes: ${JSON.stringify(notesCode)}, revision: (await tools.buildFiles({ app: app.id })).revision });`),
        says("The draft is ready."),
        previewEcho("hi"),
        says("The preview works."),
      ],
      "builder",
      true
    );
    await chat.ask("Build a notes App");
    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: crypto.randomUUID(),
      text: `${topic} is led by ${marker}.`,
      readers: { kind: "members" },
    });
    const question = `Who leads ${topic}? Send it the answer.`;
    const next = chat.provider.requests.length;
    await chat.ask(question);
    expect(JSON.stringify(chat.provider.requests[next]?.body)).toContain(
      marker
    );
    const [, allowed] = await codeResults(chat.stub, chat.chat.id);
    expect(returned(allowed?.text)).toStrictEqual({
      ok: true,
      answer: "hi",
      testData: true,
    });
    // An ordinary chat of the same person also sees the answer and can run the preview.
    const ordinary = await chatOf(
      person.userId,
      previewEcho(marker),
      says("The preview works.")
    );
    await ordinary.ask(question);
    expect(JSON.stringify(ordinary.provider.requests[0]?.body)).toContain(
      marker
    );
    const [ordinaryResult] = await codeResults(ordinary.stub, ordinary.chat.id);
    expect(returned(ordinaryResult?.text)).toStrictEqual({
      ok: true,
      answer: marker,
      testData: true,
    });
  });

  it("marks every answer of a call that ran an older build than the draft's newest change, a function only that change adds among them", async () => {
    // The newest change adds a function, and its check refuses it (an
    // unused import): calls run the last build that passed, which lacks
    // that function.
    const added = {
      ...notesCode,
      "server/notes.ts": `${notesCode["server/notes.ts"] ?? ""}
export const shout = action({
  args: { word: v.string() },
  returns: v.string(),
  handler: (_ctx, args) => args.word.toUpperCase(),
});
`,
      "src/routes/index.tsx": `import { Badge } from "@grasp-os/app-kit/components/badge";\n${notesCode["src/routes/index.tsx"] ?? ""}`,
    };
    const { person, chat } = await setUp(
      [
        codeStep(`${findApp}
        ${defineNotes}
        await tools.buildWrite({ app: app.id, changes: ${JSON.stringify(notesCode)}, revision: (await tools.buildFiles({ app: app.id })).revision });
        const current = await tools.buildCall({ app: app.id, method: "notes.echo", args: { word: "hi" } });
        await tools.buildWrite({ app: app.id, changes: ${JSON.stringify(added)}, revision: (await tools.buildFiles({ app: app.id })).revision });
        const older = await tools.buildCall({ app: app.id, method: "notes.echo", args: { word: "hi" } });
        const missing = await tools.buildCall({ app: app.id, method: "notes.shout", args: { word: "hi" } });
        return { current, older, missing: { ok: missing.ok, code: missing.code, olderBuild: missing.olderBuild } };`),
        says("The newest change doesn't pass yet."),
      ],
      "builder",
      true
    );

    await chat.ask("Build a notes App");

    // The agent's own `buildCall` never counts as a viewer having the preview
    // open (apps/drafts/preview-reports.ts): a long-wait `reports` RPC returns
    // before a later `called` report lands on the same stub, with `seen:
    // false`.
    const app = await createdApp(person.api);
    const { revision } = await draftOf(env, app.id);
    const preview = appPreview(env, appIdSchema.parse(app.id));
    const checking = preview.reports(revision, 60 * 60 * 1000);
    await preview.called(revision, null);
    const checked = await checking;

    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect({
      calls: returned(result?.text),
      previewSeen: checked.seen,
    }).toStrictEqual({
      calls: {
        // Test data also where no sample was read: what it saved earlier is.
        current: { ok: true, answer: "hi", testData: true },
        older: { ok: true, answer: "hi", olderBuild: true, testData: true },
        missing: { ok: false, code: "function.not_found", olderBuild: true },
      },
      previewSeen: false,
    });
  });

  it("writes no workflow into an App, whatever the path or the company it keeps, and tells the agent which files", async () => {
    // The attack: code the agent writes under workflows/ would run as the
    // App's own workflow, its calls read from the code rather than from a
    // definition an admin approves binding by binding.
    const ledger = `const [app] = (await tools.appsList()).filter(({ name }) => name === "Ledger");`;
    const calls = {
      added: writing(
        Object.fromEntries(
          Object.entries(intake).map(([path, source]) => [
            path.replace("intake", "outtake"),
            source.replaceAll("intake", "outtake"),
          ])
        )
      ),
      imported: writing({
        "workflows/lib/take.ts": "export const take = 1;\n",
      }),
      alongside: writing({
        "src/routes/index.tsx": fixed,
        "workflows/intake.json": "{}\n",
      }),
    };
    const { chat } = await setUp([
      codeStep(`${ledger}
        const refusal = async (call) => {
          try {
            await call();
            return "done";
          } catch (error) {
            return error.message;
          }
        };
        const results = {};
        ${Object.entries(calls)
          .map(
            ([name, call]) =>
              `results[${JSON.stringify(name)}] = await refusal(async () => ${call});`
          )
          .join("\n        ")}
        results.unchanged = (await tools.buildFiles({ app: app.id })).changed;
        return results;`),
      says("Done."),
    ]);

    await chat.ask("Add an intake workflow to the ledger");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    // Each refusal names the files under workflows/, so the agent knows
    // what to take out.
    expect(returned(result?.text)).toStrictEqual({
      added: naming(
        ...Object.keys(intake)
          .map((path) => path.replace("intake", "outtake"))
          .toSorted()
      ),
      imported: naming("workflows/lib/take.ts"),
      // Refused as a whole: the page beside the workflow's file didn't
      // land either.
      alongside: naming("workflows/intake.json"),
      unchanged: [],
    });
  });

  it("publishes no draft saved with a workflow change before its writes were refused, committing nothing", async () => {
    // The same attack through a draft saved before this release refused
    // the write: publishing commits the saved draft, not a write.
    const { builder, existing } = await setUp([]);
    const draft = await draftOf(env, existing);
    await saveDraft(
      env,
      existing,
      { ...draft, base: 1 }.revision,
      {
        changes: {
          "workflows/intake.ts": "export default 1;\n",
          "notes.md": "the agent's",
        },
      },
      {
        by: {
          userId: builder.userId,
          role: "builder" as const,
          teams: [],
          staff: false,
          actor: actorOf({ userId: builder.userId, staff: false }),
        },
        detail: {},
      }
    );
    const { revision } = await builder.api.drafts.get({
      kind: "app",
      id: existing,
    });

    const refused = await builder.api.drafts
      .publish({ kind: "app", id: existing }, revision)
      .then(() => "published")
      .catch((error: unknown) => appErrors.codeOf(error));

    expect(refused).toBe("app.no_workflows");
    const versions = await builder.api.versions.list({
      kind: "app",
      id: existing,
    });
    expect(versions.map(({ version }) => version)).toStrictEqual([1]);
  });
});
