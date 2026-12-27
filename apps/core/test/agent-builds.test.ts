import { definitionText } from "@grasp-os/runtime/definition";
import { appIdSchema, chatIdSchema } from "@grasp-os/shared/ids";
import { pageErrors } from "@grasp-os/shared/pages";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { draftOf, saveDraft } from "../src/apps/drafts/drafted.ts";
import { ChatSession } from "../src/chat-session.ts";
import { appPreview } from "../src/platform/durable-objects.ts";
import {
  appName,
  findApp,
  fixed,
  idp,
  ledgerDefinition,
  restyled,
  returned,
  setUp,
  unclosed,
} from "./agent-builds-harness.ts";
import {
  chatObjectOf,
  codeResults,
  codeStep,
  connectBefore,
  model,
  pausedReply,
  says,
  setObjectEnv,
  toolResults,
  toolStep,
  transcript,
  turnChecks,
} from "./agent-chat.ts";
import { withFiles } from "./app-definitions.ts";
import { commitApp } from "./apps.ts";
import { workedOf } from "./chat-follow.ts";
import { agentWriting } from "./draft-writers.ts";
import { mockIdpWith } from "./idp.ts";
import { revisionOf } from "./live-version.ts";
import { defineNotes, notesCode, notesFiles } from "./notes-client-app.ts";
import { outcome } from "./sign-in.ts";

// the `build` API in a chat's code: the chat's agent building Apps for its
// person in a draft of its own, and repairing what its checks report.
// These tests start from the ways it can fail: the agent builds past what
// its person may do (an App they don't build, or any App for someone who
// doesn't build), or not at all for someone who does; the agent writes a
// workflow into an App, whose calls no admin approves binding by binding;
// the agent's draft and a builder's commits overwrite each other; a draft
// that doesn't pass reaches the App; and a repair loop that never ends.

mockIdpWith(idp);

// A count that is never a number, written anew each time.
const mistypedAt = (attempt: number) =>
  fixed.replace(
    "const Desk = () => (",
    `const count: number = "seven";\n\nconst Desk = () => (\n  // ${attempt}`
  );

const writeAttempt = (app: string, attempt: number) =>
  toolStep("writeFile", {
    app,
    files: { "src/routes/index.tsx": mistypedAt(attempt) },
  });

describe("building Apps from a chat", { timeout: 120_000 }, () => {
  it("keeps the draft apart from what a builder commits meanwhile, both ways", async () => {
    const ledger = `const [app] = (await tools.appsList()).filter(({ name }) => name === "Ledger");`;
    const { builder, person, existing, chat } = await setUp([
      codeStep(`${ledger}
        await tools.buildWrite({ app: app.id, changes: { "notes.md": "the agent's" }, revision: (await tools.buildFiles({ app: app.id })).revision });
        return await tools.buildFiles({ app: app.id });`),
      says("Written."),
      codeStep(`${ledger}
        const draft = await tools.buildFiles({ app: app.id });
        return { notes: draft.files["notes.md"], builder: draft.files["builder.md"] ?? null };`),
      says("Still mine."),
    ]);

    await chat.ask("Add notes to the Ledger");
    // A builder commits meanwhile, the same file too.
    const { version } = await commitApp(builder.api, existing, {
      "notes.md": "the builder's",
      "builder.md": "mine",
    });
    await chat.ask("Are your notes still there?");

    const [draft, after] = await codeResults(chat.stub, chat.chat.id);
    expect(returned(draft?.text)).toStrictEqual({
      base: 1,
      revision: 1,
      changed: ["notes.md"],
      files: withFiles(ledgerDefinition, {
        "AGENTS.md": "# Ledger\n",
        "notes.md": "the agent's",
      }).files,
    });
    expect(returned(after?.text)).toStrictEqual({
      notes: "the agent's",
      builder: null,
    });
    await expect(
      builder.api.versions.files({ kind: "app", id: existing }, version)
    ).resolves.toStrictEqual(
      withFiles(ledgerDefinition, {
        "AGENTS.md": "# Ledger\n",
        "notes.md": "the builder's",
        "builder.md": "mine",
      }).files
    );
    // The chat's page lists what its agent worked on (drafts.test.ts
    // has who reads it).
    const listed = await workedOf(person.api.chats, chat.chat.id);
    // The draft names the code step that wrote it, where the thread shows
    // its preview: the first, not the later one that only read it.
    const messages = await transcript(chat.stub, chat.chat.id);
    const steps = messages.flatMap((message) =>
      message.role === "toolResult" && message.toolName === "codemode"
        ? [message.toolCallId]
        : []
    );
    expect(listed).toMatchObject([
      { kind: "app", id: existing, callId: steps[0] },
    ]);
    expect(steps).toHaveLength(2);
  });

  it("answers every write with what doesn't compile, however often the same error comes back, and never locks the agent out", async () => {
    const { chat } = await setUp(
      [
        codeStep(`${findApp}
        const errors = [];
        for (let attempt = 0; attempt < 8; attempt += 1) {
          const written = await tools.buildWrite({ app: app.id, changes: { "src/routes/index.tsx": ${JSON.stringify(unclosed)} + "// " + attempt + "\\n" }, revision: (await tools.buildFiles({ app: app.id })).revision });
          errors.push(written.errors);
        }
        return errors;`),
        says("The page still doesn't compile."),
        // What the turn's check found, the same.
        says("I'm stuck on it."),
        codeStep(`${findApp}
        const written = await tools.buildWrite({ app: app.id, changes: ${JSON.stringify({ "src/routes/index.tsx": fixed })}, revision: (await tools.buildFiles({ app: app.id })).revision });
        const checked = await tools.buildCheck({ app: app.id });
        return { errors: written.errors, passed: checked.passed };`),
        says("Fixed: it's ready to publish."),
      ],
      "builder",
      true
    );

    await chat.ask("Build an invoice desk");
    await chat.ask("Try once more");

    const results = await codeResults(chat.stub, chat.chat.id);
    expect(returned(results[0]?.text)).toStrictEqual(
      Array.from({ length: 8 }, () => 1)
    );
    expect(returned(results[1]?.text)).toStrictEqual({
      errors: 0,
      passed: true,
    });
  });

  it("checks the turn's drafts once it answers, a type error and a lint error together, by file, and the agent goes on in the same turn", async () => {
    const mistyped = restyled
      .replace(
        "const Desk = () => (",
        'const count: number = "seven";\n\nconst Desk = () => ('
      )
      .replace("    <Button", "    <p>{count}</p>\n    <Button");
    const { chat } = await setUp((app) => [
      toolStep("writeFile", {
        app,
        files: { "src/routes/index.tsx": mistyped },
      }),
      says("The desk is written."),
      says("Two things fail."),
    ]);

    const answered = await chat.ask("Add a desk page to the Ledger");

    const [written] = await toolResults(chat.stub, chat.chat.id);
    expect(written?.isError).toBeFalsy();
    // Its gate found both: the write says so, and the turn's check too.
    expect(returned(written?.text)).toMatchObject({
      outcome: "refused",
      errors: 2,
      leftOut: 0,
    });
    expect({
      checks: turnChecks(chat.provider),
      answer: answered.answer,
    }).toMatchObject({
      checks: [
        [
          {
            errors: 2,
            diagnostics: [
              { file: "src/routes/index.tsx", line: 4, rule: "TS2322" },
              {
                file: "src/routes/index.tsx",
                line: 9,
                rule: "design/no-restyle",
              },
            ],
            leftOut: 0,
          },
        ],
      ],
      answer: "Two things fail.",
    });
  });

  it("checks an App a turn wrote that an earlier turn wrote too, though the chat couldn't be told the write landed", async () => {
    const mistyped = fixed.replace(
      "const Desk = () => (",
      'const count: number = "seven";\n\nconst Desk = () => ('
    );
    const { chat } = await setUp((app) => [
      // The first turn writes the App, and its check passes.
      toolStep("writeFile", { app, files: { "src/routes/index.tsx": fixed } }),
      says("The desk is written."),
      // The next writes it again, wrongly.
      toolStep("writeFile", {
        app,
        files: { "src/routes/index.tsx": mistyped },
      }),
      says("The count is in."),
      says("Two things fail."),
    ]);
    await chat.ask("Add a desk page to the Ledger");
    // The chat can't be told the second write landed: the write stands.
    const told = vi
      .spyOn(ChatSession.prototype, "draftWritten")
      .mockRejectedValue(new Error("The chat's object is out of reach"));
    let answered: Awaited<ReturnType<typeof chat.ask>>;
    let tellings: number;
    try {
      answered = await chat.ask("Count the desks too");
    } finally {
      tellings = told.mock.calls.length;
      told.mockRestore();
    }

    expect({
      tellings,
      answer: answered.answer,
      // Its check ran for the App this turn wrote.
      checks: turnChecks(chat.provider),
    }).toMatchObject({
      tellings: 1,
      answer: "Two things fail.",
      checks: [[{ errors: 2 }]],
    });
  });

  it("checks the turn's drafts again each time it would answer having written, until they pass", async () => {
    const mistyped = fixed.replace(
      "const Desk = () => (",
      'const count: number = "seven";\n\nconst Desk = () => ('
    );
    const { chat } = await setUp((app) => [
      toolStep("writeFile", {
        app,
        files: { "src/routes/index.tsx": mistyped },
      }),
      says("The desk is written."),
      // The first check fails: the agent fixes it, in the same turn.
      toolStep("writeFile", {
        app,
        files: { "src/routes/index.tsx": fixed },
      }),
      says("Fixed the count."),
      says("Never asked: the second check passes."),
    ]);

    const answered = await chat.ask("Add a desk page to the Ledger");

    expect({
      answer: answered.answer,
      outcome: answered.outcome,
      // One check failed, then one passed, telling the agent nothing.
      checks: turnChecks(chat.provider),
      requests: chat.provider.requests.length,
    }).toMatchObject({
      answer: "Fixed the count.",
      outcome: "answered",
      checks: [
        [
          {
            // The mistyped count, which nothing reads either.
            errors: 2,
            diagnostics: [
              { file: "src/routes/index.tsx", rule: "TS2322" },
              { file: "src/routes/index.tsx", rule: "no-unused-vars" },
            ],
          },
        ],
      ],
      requests: 4,
    });
  });

  it("lists what a turn the person stopped wrote, and checks none of it at the next turn's answer", async () => {
    const mistyped = fixed.replace(
      "const Desk = () => (",
      'const count: number = "seven";\n\nconst Desk = () => ('
    );
    const { person, existing, chat } = await setUp((app) => [
      toolStep("writeFile", {
        app,
        files: { "src/routes/index.tsx": mistyped },
      }),
      // The turn's next step waits on the model until the person stops it.
      { hang: true },
      says("Hello again."),
    ]);

    const stopping = chat.ask("Add a desk page to the Ledger");
    await vi.waitFor(
      () => {
        expect(chat.provider.requests).toHaveLength(2);
      },
      { timeout: 30_000 }
    );
    const stopped = await person.api.chats.cancel(chat.chat.id);
    const asked = await stopping;
    const next = await chat.ask("Hi.");
    const worked = await workedOf(person.api.chats, chat.chat.id);
    const draft = await draftOf(env, existing);

    expect({
      stopped,
      outcome: asked.outcome,
      answer: next.answer,
      // Neither turn checked the mistyped page: the stopped one never
      // answered, and the next wrote nothing.
      checks: turnChecks(chat.provider),
      requests: chat.provider.requests.length,
      worked: worked.map(({ kind, id }) => ({ kind, id })),
      written: draft.changes["src/routes/index.tsx"],
    }).toStrictEqual({
      stopped: true,
      outcome: "cancelled",
      answer: "Hello again.",
      checks: [],
      requests: 3,
      worked: [{ kind: "app", id: existing }],
      written: mistyped,
    });
  });

  it("asks nothing more of a turn stopped after its answer, whose failed check waited on a message still being taken", async () => {
    const answer = pausedReply(says("The desk is written."), 3);
    const { person, chat } = await setUp((app) => [
      writeAttempt(app, 1),
      answer.reply,
      says("Never asked: the person stopped it."),
    ]);
    const { id } = chat.chat;
    const object = chatObjectOf(chat.stub, id);
    // Whose key pays for the message, read only once the test says.
    const payer = { held: false, asked: false };
    const restore = await setObjectEnv(object, {
      CONNECT: connectBefore("aiProviderKeys", async () => {
        payer.asked ||= payer.held;
        await vi.waitFor(
          () => {
            if (payer.held) {
              throw new Error("Not to be read yet");
            }
          },
          { timeout: 9000, interval: 5 }
        );
      }),
    });
    try {
      const asking = chat.ask("Add a desk page to the Ledger");
      await answer.reached;
      payer.held = true;
      const sending = outcome(
        person.api.chats.send(id, { text: "And a chair?", model })
      );
      await vi.waitFor(() => {
        expect(payer.asked).toBeTruthy();
      });
      // The answer ends: only the message keeps the turn from its check.
      answer.release();
      await vi.waitFor(
        async () => {
          const last = await transcript(chat.stub, id);
          expect(last.at(-1)).toMatchObject({ stopReason: "stop" });
        },
        { timeout: 5000, interval: 20 }
      );
      const stopping = outcome(person.api.chats.cancel(id));
      await vi.waitFor(async () => {
        const stops = await runInDurableObject(
          object,
          (_object, state) =>
            state.storage.sql
              .exec<{ rows: number }>(
                "SELECT count(*) AS rows FROM pi_documents WHERE json_extract(kind, '$') = 'grasp.stopped'"
              )
              .one().rows
        );
        expect(stops).toBe(1);
      });
      payer.held = false;
      const settled = [await sending, await stopping];
      const asked = await asking;
      const kept = await transcript(chat.stub, id);

      expect({
        settled,
        outcome: asked.outcome,
        answer: asked.answer,
        // The mistyped page's check never reached the model.
        checks: turnChecks(chat.provider),
        requests: chat.provider.requests.length,
        last: kept.at(-1)?.role,
      }).toStrictEqual({
        settled: ["ok", "ok"],
        outcome: "answered",
        answer: "The desk is written.",
        checks: [],
        requests: 2,
        last: "unanswered",
      });
    } finally {
      payer.held = false;
      answer.release();
      await restore();
    }
  });

  it("ends a turn that never fixes its drafts after three checks, telling it what failed twice", async () => {
    const { chat } = await setUp((app) => [
      writeAttempt(app, 1),
      says("The desk is written."),
      writeAttempt(app, 2),
      says("Fixed, I think."),
      writeAttempt(app, 3),
      says("Still broken."),
      says("Never asked: a third failed check ends the turn."),
    ]);

    const answered = await chat.ask("Add a desk page to the Ledger");

    expect({
      answer: answered.answer,
      outcome: answered.outcome,
      // Two notices, after the first and second checks; the third ends it.
      notices: turnChecks(chat.provider).length,
      requests: chat.provider.requests.length,
    }).toStrictEqual({
      answer: "Still broken.",
      outcome: "answered",
      notices: 2,
      requests: 6,
    });
  });

  it("reports server code that throws as it registers as one error at its line, not one per page", async () => {
    const serverCode = notesCode["server/notes.ts"] ?? "";
    const throwing = serverCode.replace(
      "\nexport const list = query({",
      '\nif (globalThis.Object === Object) throw new Error("No notes today");\nexport const list = query({'
    );
    const { chat } = await setUp(
      [
        codeStep(`${findApp}
        ${defineNotes}
        await tools.buildWrite({ app: app.id, changes: ${JSON.stringify({ ...notesCode, "server/notes.ts": throwing })}, revision: (await tools.buildFiles({ app: app.id })).revision });
        const checked = await tools.buildCheck({ app: app.id });
        const errorsOf = (check) => [check.pages, check.server].flatMap(({ diagnostics }) => diagnostics).filter(({ severity }) => severity === "error");
        // Then an serverCode file that doesn't parse, the throw gone.
        await tools.buildWrite({ app: app.id, changes: ${JSON.stringify({ "server/notes.ts": `${serverCode}\nexport const broken = query({ args: {` })}, revision: (await tools.buildFiles({ app: app.id })).revision });
        const unparsed = errorsOf(await tools.buildCheck({ app: app.id }));
        return {
          errors: errorsOf(checked).length,
          diagnostics: errorsOf(checked).map(({ file, line, rule, severity, message }) => ({ file, line, rule, severity, says: message.includes("No notes today") })),
          passed: checked.passed,
          unparsed: { errors: unparsed.length, files: [...new Set(unparsed.map(({ file }) => file))] },
        };`),
        says("The registration throws."),
        says("It still doesn't parse."),
      ],
      "builder",
      true
    );

    await chat.ask("Build a notes App");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    // Where the throw is: its file, whatever line the tidied write puts it on.
    expect(returned(result?.text)).toMatchObject({
      errors: 1,
      diagnostics: [
        {
          file: "server/notes.ts",
          rule: "server",
          severity: "error",
          says: true,
        },
      ],
      passed: false,
      // Its compile error, and nothing of the pages that import it.
      unparsed: { errors: 1, files: ["server/notes.ts"] },
    });
  });

  it("reports server code that replaces randomness as it loads at its file, as sealing refuses it", async () => {
    // Its functions' isolate locks randomness before any App module loads:
    // the check loads the code as that isolate will, never passing code
    // whose every call would fail.
    const serverCode = notesCode["server/notes.ts"] ?? "";
    const replacing = serverCode.replace(
      "\nexport const list = query({",
      "\nMath.random = () => 0.5;\nexport const list = query({"
    );
    const { chat } = await setUp(
      [
        codeStep(`${findApp}
        ${defineNotes}
        await tools.buildWrite({ app: app.id, changes: ${JSON.stringify({ ...notesCode, "server/notes.ts": replacing })}, revision: (await tools.buildFiles({ app: app.id })).revision });
        const checked = await tools.buildCheck({ app: app.id });
        const errors = [checked.pages, checked.server].flatMap(({ diagnostics }) => diagnostics).filter(({ severity }) => severity === "error");
        return {
          passed: checked.passed,
          diagnostics: errors.map(({ file, rule }) => ({ file, rule })),
          says: errors.some(({ message }) => message.includes("random")),
        };`),
        says("It replaces randomness."),
      ],
      "builder",
      true
    );

    await chat.ask("Build a notes App");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect(returned(result?.text)).toMatchObject({
      passed: false,
      diagnostics: [{ file: "server/notes.ts", rule: "server" }],
      says: true,
    });
  });

  it("never passes pages checked against stand-ins, while the sandbox ends the inspections of the server code they call", async () => {
    // The attack, under load: the sandbox ends the inspections of the
    // server code (their deadline), so the pages are built against the
    // permissive stand-ins. Passed then, a page with calls that don't
    // exist would be published. A stand-in check never passes, and the
    // gate's verdict says so to the check that looks it up.
    const { person, chat } = await setUp([
      codeStep(`${findApp}
        const checked = await tools.buildCheck({ app: app.id });
        return {
          passed: checked.passed,
          server: checked.server.status,
        };`),
      says("It doesn't pass yet."),
    ]);
    const { id: app } = await person.api.apps.create({ name: appName });
    const chatId = chatIdSchema.parse(chat.chat.id);
    // Never inspected before, so no kept registration serves it.
    const files = withFiles(notesFiles, {
      "server/notes.ts": `${notesFiles.files["server/notes.ts"] ?? ""}// ${crypto.randomUUID()}\n`,
    });
    // The sandbox ends every inspection, as their deadline would.
    const { LOADER: loader } = env;
    let inspections = 0;
    const ending: WorkerLoader = {
      // Unnamed: an isolate of the sandbox's, whose code is read when it
      // starts, wrapped (shared/quiet-loader.ts) around its own main.
      get: (name, code) =>
        loader.get(
          name,
          name === null
            ? async () => {
                const worker = await code();
                if (!Object.hasOwn(worker.modules, "grasp-inspect.js")) {
                  return worker;
                }
                inspections += 1;
                return {
                  ...worker,
                  modules: {
                    ...worker.modules,
                    "grasp-inspect.js":
                      'import { WorkerEntrypoint } from "cloudflare:workers";\nexport class Inspect extends WorkerEntrypoint { manifest() { throw new Error("The sandbox ended it: past its deadline."); } }\n',
                  },
                };
              }
            : code
        ),
      load: (code) => loader.load(code),
    };
    let written: Awaited<ReturnType<typeof saveDraft>>;
    try {
      env.LOADER = ending;
      written = await saveDraft(
        env,
        app,
        await revisionOf(app),
        {
          changes: files.files,
          definition: definitionText(files.definition),
        },
        await agentWriting(person, chatId)
      );
    } finally {
      env.LOADER = loader;
    }
    await chat.ask("Check the notes App");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect({
      inspected: inspections > 0,
      written: written.gate.outcome,
      checked: returned(result?.text),
    }).toStrictEqual({
      inspected: true,
      written: "refused",
      checked: { passed: false, server: "failed" },
    });
    await expect(
      person.api.versions.list({ kind: "app", id: app })
    ).resolves.toStrictEqual([]);
  });

  it("says a write's build couldn't run, and passes nothing then", async () => {
    // Never built before, so no build of it is in the cache to serve.
    const unbuilt = `${fixed}\n// ${crypto.randomUUID()}\n`;
    const { chat, person } = await setUp(
      [
        codeStep(`${findApp}
        const written = await tools.buildWrite({ app: app.id, changes: ${JSON.stringify({ "src/routes/index.tsx": unbuilt })}, revision: (await tools.buildFiles({ app: app.id })).revision });
        const checked = await tools.buildCheck({ app: app.id });
        return { errors: written.errors, notChecked: written.notChecked, passed: checked.passed };`),
        says("It couldn't be built now."),
      ],
      "builder",
      true
    );
    // The compiler can't start: no build can run now. (The build cache
    // being out is only a miss: the build runs, apps/versions/build-cache.ts.)
    const { LOADER: loader } = env;
    const down: WorkerLoader = {
      get: (name, code) => {
        if (name?.startsWith("compiler:") === true) {
          throw new Error("The compiler can't start");
        }
        return loader.get(name, code);
      },
      load: (code) => loader.load(code),
    };
    // In the App's object too, which builds its draft (apps/drafts/gate.ts).
    const apps = await person.api.apps.list();
    const made = apps.find(({ name }) => name === appName);
    const restore = await setObjectEnv(
      appPreview(env, appIdSchema.parse(made?.id)),
      { LOADER: down }
    );
    try {
      env.LOADER = down;
      await chat.ask("Build an invoice desk");
    } finally {
      env.LOADER = loader;
      await restore();
    }

    const results = await codeResults(chat.stub, chat.chat.id);
    // No error found, but not checked either: never passed. A later look
    // builds it again (app-gate.test.ts).
    // (Its server check couldn't either, unless kept from an earlier one.)
    expect(returned(results[0]?.text)).toMatchObject({
      errors: 0,
      notChecked: {
        pages: "The build couldn't run now. It runs again at the next check.",
      },
      passed: false,
    });
  });

  it("says a write's check didn't finish within its bound, and passes nothing", async () => {
    const { chat } = await setUp(
      [
        codeStep(`${findApp}
        const written = await tools.buildWrite({ app: app.id, changes: ${JSON.stringify({ "src/routes/index.tsx": fixed })}, revision: (await tools.buildFiles({ app: app.id })).revision });
        let checked;
        try {
          checked = await tools.buildCheck({ app: app.id });
        } catch (error) {
          checked = error.message;
        }
        return {
          written: { errors: written.errors, outcome: written.outcome },
          checked,
        };`),
        says("It couldn't be built in time."),
      ],
      "builder",
      true
    );
    // The build cache holds every build until the test ends: none finishes
    // within the bound, which the test shortens.
    const held = Promise.withResolvers<boolean>();
    const { FILES: files } = env;
    const holding = new Proxy(files, {
      get: (target, property) => {
        const value: unknown = Reflect.get(target, property);
        if (property === "get" && typeof value === "function") {
          return async (key: string, ...rest: unknown[]): Promise<unknown> => {
            if (key.startsWith("build-cache/")) {
              await held.promise;
            }
            return await Reflect.apply(value, target, [key, ...rest]);
          };
        }
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      },
    });
    try {
      env.FILES = holding;
      env.BUILD_WAIT_MS = "50";
      await chat.ask("Build an invoice desk");
    } finally {
      env.FILES = files;
      delete env.BUILD_WAIT_MS;
      held.resolve(true);
    }

    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect(returned(result?.text)).toStrictEqual({
      // Saved, and still being checked: the next check finds the verdict.
      written: { errors: 0, outcome: "pending" },
      checked: pageErrors.create("page.build_slow").message,
    });
  });
});
