import { isolateArgumentDepth } from "@grasp-os/shared/stores";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  callsInto,
  askIn,
  chatObjectOf,
  codeResults,
  codeStep,
  model,
  personalChatsOf,
  returnedOf,
  says,
  toolResults,
  toolStep,
  turnChecks,
} from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// An App's own chat building the App from nothing, as a model that knows
// only what the chat gives it would: it reads how an App is written in
// the release's docs (agent-docs.test.ts), defines the board's table with
// the definition tools, writes its code, and repairs it by what the
// tools, the check and a call of the draft say. What could go wrong: the
// generated config is written by hand, past the definition; a tool, a
// check or a call answers only that something failed, never where or
// why; and an App that should pass never gets a draft with its page.

const idp = mockIdp();

/** The board's values: the columns a card may be in. */
const values = `export const columns = ["todo", "doing", "review", "done"] as const;
`;

/** The board's table, as `addTable` takes it: cards, each in one column. */
const cards = {
  name: "cards",
  fields: {
    title: "v.string().trim().min(1).max(200)",
    column: 'v.enum(["todo", "doing", "review", "done"])',
  },
  access: { read: "appMembers", write: "appMembers" },
};

/** The board's functions: list the cards, add one, move one on. */
const serverCode = `import { v } from "@grasp-os/sdk";
import { doc, mutation, query } from "@server/_generated/server";

import { columns } from "../values.ts";

export const list = query({
  args: {},
  returns: v.array(doc("cards")),
  handler: async (ctx) => await ctx.db.query("cards").take(100),
});

export const create = mutation({
  args: { title: v.string().trim().min(1).max(200) },
  returns: v.id("cards"),
  handler: async (ctx, args) =>
    await ctx.db.insert("cards", { title: args.title, column: "todo" }),
});

export const move = mutation({
  args: {
    id: v.id("cards"),
    column: v.enum(columns),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch(
      "cards",
      args.id,
      { column: args.column }
    );
    return null;
  },
});
`;

/** A config written by hand, as a model that guessed would write it. */
const handwritten = `import { defineApp } from "@grasp-os/sdk";

export default defineApp({ name: "Board" });
`;

/** The board's one page: four columns of cards. */
const page = `import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@grasp-os/sdk/react";
import { Button } from "@grasp-os/app-kit/components/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@grasp-os/app-kit/components/card";
import { api } from "@server/_generated/api";

const columns = [
  { id: "todo", title: "To do" },
  { id: "doing", title: "Doing" },
  { id: "review", title: "Review" },
  { id: "done", title: "Done" },
] as const;

const Board = () => {
  const cards = useQuery(api.cards.list, {});
  const create = useMutation(api.cards.create);
  const move = useMutation(api.cards.move);
  const handleAdd = async () => {
    await create({ title: "New card" });
  };
  if (cards === undefined) {
    return <output>Loading the board…</output>;
  }
  return (
    <main className="flex flex-col gap-4 p-6">
      <Button onClick={handleAdd}>Add a card</Button>
      <div className="grid grid-cols-4 gap-4">
        {columns.map((column, index) => {
          const next = columns[index + 1];
          return (
            <section key={column.id} className="flex flex-col gap-2">
              <h2 className="text-sm font-medium">{column.title}</h2>
              {cards
                .filter((card) => card.column === column.id)
                .map((card) => (
                  <Card key={card._id}>
                    <CardHeader>
                      <CardTitle>{card.title}</CardTitle>
                    </CardHeader>
                    <CardContent>
                      {next === undefined ? null : (
                        <Button
                          variant="outline"
                          onClick={async () => {
                            await move({
                              id: card._id,
                              column: next.id,
                            });
                          }}
                        >
                          Move to {next.title}
                        </Button>
                      )}
                    </CardContent>
                  </Card>
                ))}
            </section>
          );
        })}
      </div>
    </main>
  );
};

export const Route = createFileRoute("/")({ component: Board });
`;

/** The board's serverCode with a type error on their line 16. */
const mistyped = serverCode.replace('column: "todo" }', 'column: "later" }');

/** Code that calls the draft of `app`'s `cards.list`, and nothing more. */
const calling = (app: string) =>
  `export default async (self, env) => await env.buildCall({ app: ${JSON.stringify(app)}, method: "cards.list", args: {} });`;

/**
 * Code that adds two cards to the draft of `app`'s preview in one list of
 * calls, reading the cards after each, and calls a function there isn't:
 * each call's answer, the cards by title.
 */
const examples = (app: string) =>
  `export default async (self, env) => {
    const answers = await env.buildCalls({ app: ${JSON.stringify(app)}, calls: [
      { method: "cards.create", args: { title: "First" } },
      { method: "cards.list", args: {} },
      { method: "cards.create", args: { title: "Second" } },
      { method: "cards.list", args: {} },
      { method: "cards.list" },
      { method: "cards.missing" },
    ] });
    return answers.map((called) =>
      !called.ok ? called.code : Array.isArray(called.answer) ? called.answer.map(({ title }) => title) : typeof called.answer
    );
  };`;

/**
 * Code that sends a list of calls one of whose inputs is deeper than any
 * call of a run may carry, then makes a list longer than a list may be:
 * what each threw, and the cards by title then. The first is refused as
 * its text is read (code-mode.ts `ApiBridge`), before it is parsed and
 * any of its calls runs; the second by its capability's schema. Both are
 * recorded under the capability's name.
 */
const failing = (app: string) =>
  `export default async (self, env) => {
    let deep = {};
    for (let level = 0; level < 300; level += 1) {
      deep = { deep };
    }
    let refused;
    try {
      await env.buildCalls({ app: ${JSON.stringify(app)}, calls: [
        { method: "cards.create", args: { title: "Third" } },
        { method: "cards.list", args: deep },
        { method: "cards.create", args: { title: "Fourth" } },
        { method: "cards.list", args: {} },
      ] });
    } catch (error) {
      refused = {
        code: error.code ?? error.message,
        names: error.message.startsWith("Call 2 of the list (cards.list) failed"),
        call: error.details?.call,
        method: error.details?.method,
        answers: error.details?.answers?.map((answer) => answer.ok),
      };
    }
    let tooMany;
    try {
      await env.buildCalls({ app: ${JSON.stringify(app)}, calls: Array.from({ length: 21 }, () => ({ method: "cards.list" })) });
    } catch (error) {
      tooMany = error.code ?? error.message;
    }
    const listed = await env.buildCall({ app: ${JSON.stringify(app)}, method: "cards.list", args: {} });
    return { refused, tooMany, titles: listed.answer.map(({ title }) => title) };
  };`;

/** What a code step returned, as JSON. */
const returned = (text: string | undefined): unknown =>
  z.unknown().parse(returnedOf(text));

/** How many tool calls the long turn makes, one a step. */
const longTurnCalls = 40;

/**
 * The long turn's steps: a file written every tenth, and between them
 * the file read, by the tool, by code alone, and with the draft's files.
 */
const longTurn = (app: string) =>
  Array.from({ length: longTurnCalls }, (_, at) => {
    const path = `src/lib/note-${Math.floor(at / 10)}.ts`;
    if (at % 10 === 0) {
      return toolStep("writeFile", {
        app,
        files: { [path]: `export const note = ${at};\n` },
      });
    }
    if (at % 3 === 0) {
      return codeStep(
        `export default async (self, env) => (await env.buildFiles({ app: ${JSON.stringify(app)} })).files[${JSON.stringify(path)}];`
      );
    }
    if (at % 3 === 1) {
      return toolStep("readFile", { app, path });
    }
    return codeStep(
      `export default async (self, env) => Object.keys((await env.buildFiles({ app: ${JSON.stringify(app)} })).files).length;`
    );
  });

describe("an App's chat building its App", { timeout: 180_000 }, () => {
  it("reads the docs, defines the board's table with the tools, hears exactly what a guess got wrong, and drafts a board that passes", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await builder.api.apps.create({ name: `Board ${unique()}` });
    const code = {
      "values.ts": values,
      "server/cards.ts": mistyped,
      "src/routes/index.tsx": page,
    };
    const { stub, provider } = await personalChatsOf(
      builder.userId,
      toolStep("readDocs", { path: "/reference/server" }),
      toolStep("writeFile", {
        app: app.id,
        files: { "grasp.config.ts": handwritten },
      }),
      toolStep("addTable", {
        app: app.id,
        ...cards,
        fields: { ...cards.fields, column: "v.enumerate(columns)" },
      }),
      toolStep("addTable", { app: app.id, ...cards }),
      toolStep("addIndex", {
        app: app.id,
        table: "cards",
        name: "by_column",
        fields: ["column"],
      }),
      toolStep("writeFile", { app: app.id, files: code }),
      codeStep(calling(app.id)),
      toolStep("writeFile", {
        app: app.id,
        files: { "server/cards.ts": serverCode },
      }),
      codeStep(calling(app.id)),
      codeStep(examples(app.id)),
      codeStep(failing(app.id)),
      says("The board is drafted.")
    );
    const chat = await startedChat(builder, "App changes");

    await askIn(stub, chat.id, {
      text: "Build a kanban with four columns.",
      model,
    });

    const [docs, handwrittenConfig, guess, added, indexed] = await toolResults(
      stub,
      chat.id
    );
    const [typed, fixed, tried, failed] = await codeResults(stub, chat.id);
    // Each call of the draft, as the chat's steps show it: on the App, the
    // one that failed as failed, so a page knows when examples were added.
    const events = await runInDurableObject(
      chatObjectOf(stub, chat.id),
      (_instance, state) =>
        state.storage.sql
          .exec<{ event: string }>("SELECT event FROM tool_events ORDER BY id")
          .toArray()
          .map(({ event }) =>
            z
              .object({
                method: z.string(),
                target: z.unknown(),
                outcome: z.string(),
              })
              .parse(JSON.parse(event))
          )
    );
    const calls = events
      .filter(({ method }) => method === "build.call")
      .map(({ target, outcome }) => ({ target, outcome }));
    const drafts = [await builder.api.drafts.get({ kind: "app", id: app.id })];
    expect({
      docs: docs?.text.includes("# @grasp-os/sdk/server"),
      // The generated config is never written by hand: the refusal names
      // the tools.
      handwritten: {
        isError: handwrittenConfig?.isError,
        tools: handwrittenConfig?.text.includes("addTable"),
      },
      // A type that isn't one: the problem in words, nothing saved.
      guess: {
        ok: guess?.text.includes('"ok":false'),
        says: guess?.text.includes("enumerate"),
      },
      // Then the table, and what it does to the App's records.
      added: added?.text.includes('"addedTables":["cards"]'),
      indexed: indexed?.text.includes('"ok":true'),
    }).toStrictEqual({
      docs: true,
      handwritten: { isError: true, tools: true },
      guess: { ok: true, says: true },
      added: true,
      indexed: true,
    });
    // A type error, as the seal's build names it: its file and line.
    const typeError = z
      .object({ ok: z.literal(false), code: z.string(), message: z.string() })
      .parse(returned(typed?.text));
    expect({
      code: typeError.code,
      located: typeError.message
        .split("\n")
        .some((line) => line.startsWith("server/cards.ts:16: ")),
    }).toStrictEqual({ code: "page.build_failed", located: true });
    const onApp = (outcome: string) => ({
      target: { type: "app", id: app.id },
      outcome,
    });
    expect({
      // Input too deep to read, and a list longer than a list may be:
      // each refused as its input, and recorded as such, under the
      // capability's name.
      lists: events
        .filter(({ method }) => method === "buildCalls")
        .map(({ target, outcome }) => ({ target, outcome })),
      first: calls.slice(0, 2),
      // Each call of the list a call of its own, recorded as it ends.
      listed: calls
        .slice(2)
        .map(({ target, outcome }) => ({ target, outcome }))
        .toSorted((a, b) => a.outcome.localeCompare(b.outcome)),
    }).toStrictEqual({
      lists: [
        { target: null, outcome: "refused" },
        { target: null, outcome: "refused" },
      ],
      first: [onApp("failed"), onApp("ok")],
      listed: [
        onApp("failed"),
        ...Array.from({ length: 6 }, () => onApp("ok")),
      ],
    });
    expect({
      called: returned(fixed?.text),
      // In the order listed: each card added after the reads before it,
      // and read by every read after it.
      tried: returned(tried?.text),
      // The turn's check of the draft, as it answered, found nothing.
      failed: returned(failed?.text),
      checks: turnChecks(provider),
    }).toStrictEqual({
      called: { ok: true, answer: [] },
      failed: {
        // Refused whole as it arrived: none of its calls ran, its card
        // before the deep one added nothing.
        refused: {
          code: `buildCalls refused its input:\n- the input: its lists and objects nest more than ${isolateArgumentDepth} deep`,
          names: false,
        },
        tooMany:
          "buildCalls refused its input:\n- /calls: expected at most 20 items",
        titles: ["First", "Second"],
      },
      tried: [
        "string",
        ["First"],
        "string",
        ["First", "Second"],
        ["First", "Second"],
        "function.not_found",
      ],
      checks: [],
    });
    expect(
      drafts.map(({ subject, changed }) => ({ app: subject.id, changed }))
    ).toStrictEqual([
      {
        app: app.id,
        changed: [
          "grasp.config.ts",
          "server/_generated/api.ts",
          "server/_generated/dataModel.ts",
          "server/_generated/internal.ts",
          "server/_generated/server.ts",
          "server/cards.ts",
          "server/schema.ts",
          "src/routes/index.tsx",
          "values.ts",
        ],
      },
    ]);
  });

  it(`reads and writes its App's files through ${longTurnCalls} tool calls in one turn, and nothing it does enters the chat's own object`, async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await builder.api.apps.create({ name: `Notes ${unique()}` });
    const { stub } = await personalChatsOf(
      builder.userId,
      ...longTurn(app.id),
      says("The notes are written.")
    );
    const chat = await startedChat(builder, "App changes");
    // Each call into the chat's own object through a stub while the turn
    // runs. On Cloudflare each is a request of its own, into the object
    // that runs the turn, after which the turn's calls go one level
    // deeper: a turn whose calls enter it fails once enough of them have.
    const entered = await callsInto(stub.id.name ?? "", chat.id, async () => {
      await askIn(stub, chat.id, { text: "Write the notes.", model });
    });

    const results = await toolResults(stub, chat.id);
    expect({
      calls: results.length,
      failed: results.filter(({ isError }) => isError),
      // The one call that asked, from the chat's Workspace: none from the
      // turn's tools, its code runs or its model requests, however many.
      entered,
    }).toStrictEqual({ calls: longTurnCalls, failed: [], entered: ["send"] });
  });
});
