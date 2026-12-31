import { appErrors } from "@grasp-os/shared/apps";
import { draftErrors } from "@grasp-os/shared/drafts";
import { appIdSchema, chatIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { draftOf, saveDraft } from "../src/apps/drafts/drafted.ts";
import {
  editing,
  fixed,
  gatedFilesDuring,
  idp,
  lines,
  rates,
  returned,
  setUp,
  tryEach,
} from "./agent-builds-harness.ts";
import type { FilesGate } from "./agent-builds-harness.ts";
import {
  buildingApisIn,
  chatOf,
  codeStep,
  says,
  toolResults,
  toolStep,
  turnChecks,
} from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { workedOf } from "./chat-follow.ts";
import { agentWriting } from "./draft-writers.ts";
import { mockIdpWith } from "./idp.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { stoppingUltracite } from "./ultracite-stops.ts";

// the `build` API in a chat's code: the chat's agent building Apps for its
// person in a draft of its own, and repairing what its checks report.
// These tests start from the ways it can fail: the agent builds past what
// its person may do (an App they don't build, or any App for someone who
// doesn't build), or not at all for someone who does; the agent writes a
// workflow into an App, whose calls no admin approves binding by binding;
// the agent's draft and a builder's commits overwrite each other; a draft
// that doesn't pass reaches the App; and a repair loop that never ends.

mockIdpWith(idp);

describe("building Apps from a chat", { timeout: 120_000 }, () => {
  it("writes and edits a draft's files with tools of their own, editing only a file it read, as its person's own build", async () => {
    const { person, chat, existing } = await setUp((app) => [
      editing(app),
      toolStep("readFile", { app, path: "AGENTS.md" }),
      editing(app),
      toolStep("writeFile", {
        app,
        files: { "src/routes/index.tsx": fixed, "notes.md": "Desk notes" },
      }),
      codeStep(`const { files } = await tools.buildFiles({ app: ${JSON.stringify(app)} });
        return { agents: files["AGENTS.md"], desk: files["src/routes/index.tsx"], notes: files["notes.md"] };`),
      says("Done."),
      // The next question's edit, which the person's discard overtakes.
      toolStep("editFile", {
        app,
        path: "AGENTS.md",
        oldText: "# Ledger desk",
        newText: "# Ledger book",
      }),
      says("It moved."),
    ]);

    await chat.ask("Name the desk, and add its page");

    const steps = await toolResults(chat.stub, chat.chat.id);
    const [unread, read, edited, written, draft] = steps;
    const events = await allEvents();
    const writes = events.filter(
      ({ action, detail }) =>
        action === "agent.call" &&
        detail.chat === chat.chat.id &&
        detail.method === "build.write"
    );
    // The read and the edit each read their one file alone, never the
    // whole draft.
    const reads = events
      .filter(
        ({ action, detail }) =>
          action === "agent.call" && detail.chat === chat.chat.id
      )
      .map(({ detail }) => detail.method)
      .filter((method) => method === "build.file" || method === "build.files");
    expect({
      unread: [unread?.tool, unread?.isError],
      unreadSays: unread?.text.includes("Read AGENTS.md with readFile"),
      read: [read?.tool, read?.isError, read?.text.includes("# Ledger")],
      edited: [edited?.tool, edited?.isError],
      written: [written?.tool, written?.isError],
      draft: returned(draft?.text),
      reads,
      // Each write the person's own, by the agent acting for them.
      writes: writes.map(({ actor, detail }) => [actor, detail.outcome]),
    }).toStrictEqual({
      unread: ["editFile", true],
      unreadSays: true,
      read: ["readFile", false, true],
      edited: ["editFile", false],
      written: ["writeFile", false],
      draft: { agents: "# Ledger desk\n", desk: fixed, notes: "Desk notes" },
      // readFile's and editFile's, then writeFile's check and the code's.
      reads: ["build.file", "build.file", "build.files", "build.files"],
      writes: Array.from({ length: 2 }, () => [
        {
          type: "agent",
          agentId: chat.agent.agentId,
          onBehalfOf: person.userId,
        },
        "ok",
      ]),
    });

    // The person discards the draft while an edit has read it and not
    // yet written: the edit is refused, and the discard stands.
    const chatId = chatIdSchema.parse(chat.chat.id);
    // The edit's write reads the App's files at this gate, after the edit
    // read the draft's revision and before the write lands.
    const gate: FilesGate = { reached: false, released: false };
    await gatedFilesDuring(
      (key) => key.startsWith(`apps/${existing}/trees/`),
      gate,
      async () => {
        const reply = chat.ask("Call it the Ledger book");
        await vi.waitFor(
          () => {
            expect(gate.reached).toBeTruthy();
          },
          { timeout: 15_000, interval: 20 }
        );
        const { revision } = await person.api.drafts.get({
          kind: "app",
          id: existing,
        });
        await person.api.drafts.discard(
          { kind: "app", id: existing },
          revision
        );
        gate.released = true;
        await reply;
      }
    );
    const results = await toolResults(chat.stub, chatId);
    const overtaken = results.at(-1);
    const { changes } = await draftOf(env, existing);
    expect({
      overtaken: [overtaken?.tool, overtaken?.isError],
      conflict: overtaken?.text.includes(
        draftErrors.create("draft.conflict").message
      ),
      draft: changes,
    }).toStrictEqual({
      overtaken: ["editFile", true],
      conflict: true,
      draft: {},
    });
  });

  it("writes nothing for an App archived while its edit was being prepared, checked again last", async () => {
    const { builder, chat, existing } = await setUp((app) => [
      toolStep("readFile", { app, path: "AGENTS.md" }),
      says("Read."),
      toolStep("editFile", {
        app,
        path: "AGENTS.md",
        oldText: "# Ledger",
        newText: "# Archived",
      }),
      says("Edited."),
    ]);
    await chat.ask("Read the notes");
    const chatId = chatIdSchema.parse(chat.chat.id);
    // The edit's write reads the App's files at this gate, past the
    // write's first check and before it lands.
    const gate: FilesGate = { reached: false, released: false };
    await gatedFilesDuring(
      (key) => key.startsWith(`apps/${existing}/trees/`),
      gate,
      async () => {
        const reply = chat.ask("Change the heading");
        await vi.waitFor(
          () => {
            expect(gate.reached).toBeTruthy();
          },
          { timeout: 15_000, interval: 20 }
        );
        await builder.api.apps.archive(existing);
        gate.released = true;
        await reply;
      }
    );
    const results = await toolResults(chat.stub, chatId);
    const edit = results.at(-1);
    const { changes } = await draftOf(env, existing);

    expect({
      edit: [edit?.tool, edit?.isError],
      archived: edit?.text.includes(appErrors.create("app.archived").message),
      changes,
    }).toStrictEqual({
      edit: ["editFile", true],
      archived: true,
      changes: {},
    });
  });

  it("replaces a file only as it last read it, never over another builder's change since, and again once it read that", async () => {
    const mine = { "AGENTS.md": "# Mine\n" };
    const { builder, existing, chat } = await setUp((app) => [
      toolStep("readFile", { app, path: "AGENTS.md" }),
      says("Read."),
      toolStep("writeFile", { app, files: mine }),
      toolStep("readFile", { app, path: "AGENTS.md" }),
      toolStep("writeFile", { app, files: mine }),
      says("Written."),
    ]);
    await chat.ask("Read the App's notes");
    // Another builder's chat changes the file after the agent read it.
    const draft = await draftOf(env, existing);
    await saveDraft(
      env,
      appIdSchema.parse(existing),
      { ...draft, base: 1 }.revision,
      { changes: { "AGENTS.md": "# Theirs\n" } },
      await agentWriting(builder, crypto.randomUUID())
    );

    await chat.ask("Rewrite them");

    const [, refused, read, written] = await toolResults(
      chat.stub,
      chat.chat.id
    );
    const { changes } = await draftOf(env, existing);
    expect({
      refused: [refused?.tool, refused?.isError],
      says: refused?.text.includes("changed in the draft since you last read"),
      read: [read?.tool, read?.text.includes("# Theirs")],
      written: [written?.tool, written?.isError],
      draft: changes,
    }).toStrictEqual({
      refused: ["writeFile", true],
      says: true,
      read: ["readFile", true],
      written: ["writeFile", false],
      draft: mine,
    });
  });

  it("writes a file again that the draft deleted, with nothing of it to read first", async () => {
    const again = { "AGENTS.md": "# Again\n" };
    const { builder, existing, chat } = await setUp((app) => [
      toolStep("writeFile", { app, files: again }),
      says("Written."),
    ]);
    const { revision } = await draftOf(env, existing);
    await saveDraft(
      env,
      appIdSchema.parse(existing),
      revision,
      { changes: { "AGENTS.md": null } },
      await agentWriting(builder, crypto.randomUUID())
    );

    await chat.ask("Write the App's notes again");

    const [written] = await toolResults(chat.stub, chat.chat.id);
    const { changes } = await draftOf(env, existing);
    expect({
      written: [written?.tool, written?.isError],
      draft: changes,
    }).toStrictEqual({ written: ["writeFile", false], draft: again });
  });

  it("edits a file only as it last read it, never over another builder's change since, and again once it read that", async () => {
    const edit = { oldText: "# Theirs", newText: "# Mine" };
    const { builder, existing, chat } = await setUp((app) => [
      toolStep("readFile", { app, path: "AGENTS.md" }),
      says("Read."),
      toolStep("editFile", { app, path: "AGENTS.md", ...edit }),
      toolStep("readFile", { app, path: "AGENTS.md" }),
      toolStep("editFile", { app, path: "AGENTS.md", ...edit }),
      says("Edited."),
    ]);
    await chat.ask("Read the App's notes");
    // Another builder's chat changes the file after the agent read it: the
    // text the edit replaces is there, but the agent never saw it.
    const draft = await draftOf(env, existing);
    await saveDraft(
      env,
      appIdSchema.parse(existing),
      { ...draft, base: 1 }.revision,
      { changes: { "AGENTS.md": "# Theirs\n" } },
      await agentWriting(builder, crypto.randomUUID())
    );

    await chat.ask("Edit them");

    const [, refused, read, edited] = await toolResults(
      chat.stub,
      chat.chat.id
    );
    const { changes } = await draftOf(env, existing);
    expect({
      refused: [refused?.tool, refused?.isError],
      says: refused?.text.includes("changed in the draft since you last read"),
      read: [read?.tool, read?.text.includes("# Theirs")],
      edited: [edited?.tool, edited?.isError],
      draft: changes,
    }).toStrictEqual({
      refused: ["editFile", true],
      says: true,
      read: ["readFile", true],
      edited: ["editFile", false],
      draft: { "AGENTS.md": "# Mine\n" },
    });
  });

  it("knows a file as its own write saved it, and still refuses an edit over another builder's change since", async () => {
    const { builder, existing, chat } = await setUp((app) => [
      // Edited after by what the write saved, unread since.
      toolStep("writeFile", { app, files: { "AGENTS.md": "# Mine\n" } }),
      toolStep("editFile", {
        app,
        path: "AGENTS.md",
        oldText: "# Mine",
        newText: "# Ours",
      }),
      says("Written."),
      toolStep("editFile", {
        app,
        path: "AGENTS.md",
        oldText: "# Theirs",
        newText: "# Ours",
      }),
      says("Stopped."),
    ]);
    await chat.ask("Name the notes");
    // Another builder's chat changes the file after the agent wrote it.
    const draft = await draftOf(env, existing);
    await saveDraft(
      env,
      appIdSchema.parse(existing),
      { ...draft, base: 1 }.revision,
      { changes: { "AGENTS.md": "# Theirs\n" } },
      await agentWriting(builder, crypto.randomUUID())
    );

    await chat.ask("Rename them");

    const [written, edited, refused] = await toolResults(
      chat.stub,
      chat.chat.id
    );
    const { changes } = await draftOf(env, existing);
    expect({
      written: [written?.tool, written?.isError],
      edited: [edited?.tool, edited?.isError],
      refused: [refused?.tool, refused?.isError],
      says: refused?.text.includes("changed in the draft since you last read"),
      draft: changes,
    }).toStrictEqual({
      written: ["writeFile", false],
      edited: ["editFile", false],
      refused: ["editFile", true],
      says: true,
      draft: { "AGENTS.md": "# Theirs\n" },
    });
  });

  it("hands the agent a file's text as it is, quotes, backslashes and all, and edits it by that same text", async () => {
    // Quotes, backslashes, a tab, accents and an emoji: what JSON escapes.
    const text =
      'const greeting = "Grüß dich 👋";\nconst path = "C:\\temp\\new";\nconst tab = "\t";\n';
    const oldText = 'const path = "C:\\temp\\new";';
    const newText = 'const path = "D:\\data\\ünï";';
    const { builder, existing, chat } = await setUp((app) => [
      toolStep("readFile", { app, path: "AGENTS.md" }),
      says("Read."),
      toolStep("readFile", { app, path: "notes.txt" }),
      toolStep("editFile", { app, path: "notes.txt", oldText, newText }),
      says("Edited."),
    ]);
    await chat.ask("Read the App's notes");
    const draft = await draftOf(env, existing);
    await saveDraft(
      env,
      appIdSchema.parse(existing),
      { ...draft, base: 1 }.revision,
      { changes: { "notes.txt": text } },
      await agentWriting(builder, crypto.randomUUID())
    );

    await chat.ask("Fix the path");

    const [, read, edited] = await toolResults(chat.stub, chat.chat.id);
    const { changes } = await draftOf(env, existing);
    expect({
      read: read?.text,
      edited: [edited?.tool, edited?.isError],
      saved: changes["notes.txt"],
    }).toStrictEqual({
      read: text,
      edited: ["editFile", false],
      saved: text.replace(oldText, newText),
    });
  });

  it("saves what it writes fixed and formatted, as Ultracite would, and reports what is left by file", async () => {
    // Formatted as oxfmt formats it, a `var` that never changes is a
    // `const` and a body that only returns is the arrow's: each fixes
    // itself. A loose `==` doesn't: oxlint's fix of it may change what the
    // code does, so it is reported, at its line.
    const { chat } = await setUp((app) => [
      toolStep("writeFile", {
        app,
        files: {
          "src/components/total.ts":
            "var rate = 2\nexport const total = (n: number) => { return n*rate }\nexport const same = (a: number, b: number) => a == b\n",
        },
      }),
      toolStep("readFile", { app, path: "src/components/total.ts" }),
      says("Written."),
      says("The comparison is loose."),
    ]);

    await chat.ask("Add a total");

    const [, read] = await toolResults(chat.stub, chat.chat.id);
    // The turn's one check, of its one draft.
    const [[found]] = z
      .tuple([z.tuple([z.unknown()])])
      .parse(turnChecks(chat.provider));
    const { diagnostics } = z
      .object({
        diagnostics: z.array(
          z.object({
            file: z.string().nullable(),
            line: z.number().nullable(),
            rule: z.string(),
          })
        ),
      })
      .parse(found);
    expect({
      written: diagnostics
        .filter(({ file }) => file === "src/components/total.ts")
        .map(({ line, rule }) => ({ line, rule })),
      read: read?.text,
    }).toStrictEqual({
      written: [{ line: 3, rule: "eqeqeq" }],
      read: "const rate = 2;\nexport const total = (n: number) => n * rate;\nexport const same = (a: number, b: number) => a == b;\n",
    });
  });

  it("tidies a write of more than one call of the lint takes, every file of it", async () => {
    // 50 files (as many as a write takes) of about 8,000 characters each:
    // more than one call's 250,000 (`ultraciteBatch`).
    const files = Object.fromEntries(
      Array.from({ length: 50 }, (_, at) => [
        `src/components/rate-${at}.ts`,
        `var rate${at} = ${at}\nexport const total${at} = (n: number) => { return n*rate${at} }\n${lines(at)}\n`,
      ])
    );
    const { chat } = await setUp((app) => [
      toolStep("writeFile", { app, files }),
      toolStep("readFile", { app, path: "src/components/rate-0.ts" }),
      toolStep("readFile", { app, path: "src/components/rate-49.ts" }),
      says("Written."),
    ]);

    await chat.ask("Add the rates");

    const [, first, last] = await toolResults(chat.stub, chat.chat.id);
    expect([first?.text, last?.text]).toStrictEqual([
      `const rate0 = 0;\nexport const total0 = (n: number) => n * rate0;\n${lines(0)}\n`,
      `const rate49 = 49;\nexport const total49 = (n: number) => n * rate49;\n${lines(49)}\n`,
    ]);
  });

  it("saves as written a file whose tidy stops at its isolate's limits by itself, and tidies the rest of the write", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 4 }, (_, at) => [
        `src/components/rate-${at}.ts`,
        rates(at),
      ])
    );
    const { chat } = await setUp((app) => [
      toolStep("writeFile", { app, files }),
      toolStep("readFile", { app, path: "src/components/rate-0.ts" }),
      toolStep("readFile", { app, path: "src/components/rate-3.ts" }),
      says("Written."),
    ]);

    const { LOADER: loader } = env;
    env.LOADER = stoppingUltracite(loader, {
      marker: "src/components/rate-0.ts",
      limit: "CPU time",
      fresh: true,
    });
    try {
      await chat.ask("Add the rates");
    } finally {
      env.LOADER = loader;
    }

    const [, stopped, tidied] = await toolResults(chat.stub, chat.chat.id);
    expect([stopped?.text, tidied?.text]).toStrictEqual([
      rates(0),
      "const rate3 = 3;\nexport const total3 = (n: number) => n * rate3;\n",
    ]);
  });

  it("searches a draft's files in a folder or all of them, ignoring case, up to a hundred lines and how many more", async () => {
    const many = Array.from({ length: 105 }, () => "an alpha line").join("\n");
    const { chat } = await setUp((app) => [
      toolStep("writeFile", {
        app,
        files: {
          "pages/a.md": "Alpha\nbeta\nalphabet",
          "pages/b.md": "ALPHA",
          "pagesaver.md": "alpha",
          "server/x.ts": "alpha",
          "many.md": many,
        },
      }),
      toolStep("searchFiles", { app, text: "aLpHa", path: "pages" }),
      toolStep("searchFiles", { app, text: "an alpha" }),
      toolStep("readFile", { app, path: "pages/a.md" }),
      toolStep("readFile", { app, path: "many.md", fromLine: 104 }),
      says("Found."),
    ]);

    await chat.ask("Where does alpha come up?");

    const [, inFolder, everywhere, whole, end] = await toolResults(
      chat.stub,
      chat.chat.id
    );
    const capped = z
      .object({ matches: z.array(z.string()), leftOut: z.number() })
      .parse(returned(everywhere?.text));
    expect({
      inFolder: returned(inFolder?.text),
      capped: [capped.matches.length, capped.leftOut, capped.matches[0]],
      // A file as its own text, whole or in part, saying which part.
      whole: whole?.text,
      end: end?.text,
    }).toStrictEqual({
      // Not `pagesaver.md`, which only starts like the folder.
      inFolder: {
        matches: [
          "pages/a.md:1:Alpha",
          "pages/a.md:3:alphabet",
          "pages/b.md:1:ALPHA",
        ],
      },
      capped: [100, 5, "many.md:1:an alpha line"],
      whole: "Alpha\nbeta\nalphabet",
      end: "an alpha line\nan alpha line\n\n[Lines 104 to 105 of 105. That is the end of the file.]",
    });
  });

  it("refuses a write of more files than one call takes in a few words, without its files", async () => {
    const content = "x".repeat(1000);
    const { chat, existing } = await setUp((app) => [
      toolStep("writeFile", {
        app,
        files: Object.fromEntries(
          Array.from({ length: 51 }, (_, at) => [`notes/${at}.md`, content])
        ),
      }),
      says("Too many."),
    ]);

    await chat.ask("Write fifty-one notes");

    const [refused] = await toolResults(chat.stub, chat.chat.id);
    const { changes } = await draftOf(env, existing);
    expect({
      refused: refused?.isError,
      short: (refused?.text.length ?? Infinity) < 500,
      quotes: refused?.text.includes(content),
      says: refused?.text.startsWith("writeFile refused its input:"),
      changes,
    }).toStrictEqual({
      refused: true,
      short: true,
      quotes: false,
      says: true,
      changes: {},
    });
  });

  it("refuses a file write for someone who doesn't build the App, as it refuses their code", async () => {
    // A builder, offered the file tools, with no role in the Ledger.
    const { existing } = await setUp([]);
    const stranger = await signedInApi(idp, "builder");
    const chat = await chatOf(
      stranger.userId,
      toolStep("writeFile", { app: existing, files: { "a.md": "a" } }),
      codeStep(
        tryEach({
          write: `await tools.buildWrite({ app: ${JSON.stringify(existing)}, changes: { "a.md": "a" }, revision: (await tools.buildFiles({ app: ${JSON.stringify(existing)} })).revision })`,
        })
      ),
      says("No.")
    );

    await chat.ask("Change the Ledger");

    const [tool, code] = await toolResults(chat.stub, chat.chat.id);
    const refused = appErrors.create("app.not_found").message;
    expect({
      tool: [tool?.isError, tool?.text.includes(refused)],
      code: returned(code?.text),
      // Refused before its turn and step are asked: not the chat's work.
      worked: await workedOf(stranger.api.chats, chat.chat.id),
    }).toStrictEqual({
      tool: [true, true],
      code: { write: refused },
      worked: [],
    });
  });

  it("offers no building to someone who doesn't build, and refuses their write all the same", async () => {
    const { chat, existing } = await setUp(
      (app) => [
        // A call of a tool the turn wasn't offered, as an old chat holds.
        toolStep("writeFile", { app, files: { "a.md": "a" } }),
        says("No."),
      ],
      "user"
    );

    await chat.ask("Change the Ledger");

    const [tool] = await toolResults(chat.stub, chat.chat.id);
    const { tools } = z
      .object({ tools: z.array(z.object({ name: z.string() })) })
      .parse(chat.provider.requests[0]?.body);
    // the `build` API itself, as code a model wrote anyway would reach it.
    const { build } = await buildingApisIn(chat);
    let write: unknown = "written";
    try {
      await build.write(existing, { "a.md": "a" }, { revision: 0 });
    } catch (error) {
      write = error instanceof Error ? error.message : error;
    }
    expect({
      offered: tools.some(({ name }) => name === "writeFile"),
      tool: tool?.isError,
      write,
    }).toStrictEqual({
      offered: false,
      tool: true,
      write: appErrors.create("app.not_found").message,
    });
  });

  it("reads one file only as it reads the whole draft, for whom it lets in, and says which files there are for a path longer than any a draft has", async () => {
    const theirs = await setUp([says("Hi.")], "user");
    const { build: stranger } = await buildingApisIn(theirs.chat);
    const { chat, builder, existing } = await setUp([says("Hi.")]);
    const { build } = await buildingApisIn(chat);
    const long = `${"folder/".repeat(40)}file.md`;
    const notThere = await build.file(existing, long);
    const { files } = await build.files(existing);
    await builder.api.apps.archive(existing);
    // Archived: read as the whole draft is, by the same check.
    const archivedFiles = await outcome(build.files(existing));

    expect({
      stranger: [
        await outcome(stranger.file(theirs.existing, "AGENTS.md")),
        await outcome(stranger.files(theirs.existing)),
      ],
      long: {
        length: long.length > 200,
        content: notThere.content,
        paths: notThere.paths,
      },
      archived: await outcome(build.file(existing, "AGENTS.md")),
    }).toStrictEqual({
      stranger: ["app.not_found", "app.not_found"],
      long: {
        length: true,
        content: null,
        paths: Object.keys(files).toSorted(),
      },
      archived: archivedFiles,
    });
  });

  it("never writes server/_generated/ for the agent, in any case or way, and generates it again from each write's code", async () => {
    const api = "server/_generated/api.ts";
    const forged = "export const api = { forged: { name: 'notes.secret' } };\n";
    const tasks = `import { query } from "@server/_generated/server";

export const list = query({ args: {}, handler: async () => [] });
`;
    const { chat, existing } = await setUp((app) => [
      toolStep("writeFile", { app, files: { [api]: forged } }),
      toolStep("writeFile", {
        app,
        files: { "Server/_Generated/api.ts": forged },
      }),
      toolStep("readFile", { app, path: api }),
      toolStep("editFile", {
        app,
        path: api,
        oldText: "export const api",
        newText: "export const forged",
      }),
      codeStep(
        tryEach({
          write: `await tools.buildWrite({ app: ${JSON.stringify(app)}, changes: { ${JSON.stringify(api)}: ${JSON.stringify(forged)} }, revision: (await tools.buildFiles({ app: ${JSON.stringify(app)} })).revision })`,
          remove: `await tools.buildWrite({ app: ${JSON.stringify(app)}, changes: { ${JSON.stringify(api)}: null }, revision: (await tools.buildFiles({ app: ${JSON.stringify(app)} })).revision })`,
        })
      ),
      toolStep("writeFile", { app, files: { "server/tasks.ts": tasks } }),
      codeStep(`const { files } = await tools.buildFiles({ app: ${JSON.stringify(app)} });
        return { api: files[${JSON.stringify(api)}] };`),
      says("Done."),
    ]);

    await chat.ask("Add a list of tasks");

    const [written, cased, read, edited, code, tasksWritten, after] =
      await toolResults(chat.stub, chat.chat.id);
    const { api: generated } = z
      .object({ api: z.string() })
      .parse(returned(after?.text));
    const draft = await draftOf(env, existing);
    const refusals = z
      .record(z.string(), z.string())
      .parse(returned(code?.text));
    expect({
      written: written?.isError,
      cased: cased?.isError,
      read: [read?.isError, read?.text.includes("export const api")],
      edited: edited?.isError,
      code: Object.keys(refusals).toSorted(),
      tasks: tasksWritten?.isError,
      generated: generated.includes('list: { name: "tasks.list" }'),
      forged: generated.includes("forged"),
      draftForged: Object.values(draft.changes).some(
        (content) => content?.includes("forged") === true
      ),
    }).toStrictEqual({
      written: true,
      cased: true,
      read: [false, true],
      edited: true,
      code: ["remove", "write"],
      tasks: false,
      generated: true,
      forged: false,
      draftForged: false,
    });
  });
});
