import type { JsonValue } from "@earendil-works/chord/json";
import { RemoteCodemodeSandbox } from "@earendil-works/pi-codemode/portable";
import type { StorageWrite, TaskRecord } from "@earendil-works/pi-durable";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { optionsRefused } from "../src/chat/assistant/agent.ts";
import { apisFor } from "../src/chat/assistant/apis.ts";
import { codeLimits } from "../src/chat/assistant/code-mode.ts";
import { scriptCallOf } from "../src/chat/assistant/tools.ts";
import { forgettingSettledCalls } from "../src/chat/held/settled-calls.ts";
import {
  codemodeRemote,
  exchangeRefusals,
} from "../src/codemode/sandbox-host.ts";
import {
  chatObjectOf,
  codeResults,
  codeStatuses,
  codeStep,
  readResult,
  says,
  setObjectEnv,
  stepDescription,
} from "./agent-chat.ts";
import { chatsWith, heldCall, runRecords } from "./agent-code-runs.ts";
import { withHostedHarness } from "./chat-harness-host.ts";
import { mockIdp } from "./idp.ts";

// A chat's scripts, through the Workspace object, in pi's code mode: the
// loop, pi's sandbox in a Dynamic Worker kept per person through the real
// Loader, and the model gateway, all real (agent-chat.ts). What a script
// can reach, what ends it, and whose sandbox it runs in.

const idp = mockIdp();

const { newChat, runStep, runEnded, heldChat } = chatsWith(idp);

/**
 * Whether anything the chat's own object keeps, pi's documents and log
 * included, holds `text`.
 */
const chatKeeps = async (
  chat: Awaited<ReturnType<typeof newChat>>,
  text: string
): Promise<boolean> =>
  await runInDurableObject(
    chatObjectOf(chat.stub, chat.chat.id),
    (_instance, state) => {
      const { sql } = state.storage;
      const tables = sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table'"
        )
        .toArray()
        .filter(({ name }) => !name.startsWith("_cf_"));
      const rows = tables.map(({ name }) =>
        sql.exec(`SELECT * FROM "${name.replaceAll('"', '""')}"`).toArray()
      );
      return JSON.stringify([rows, [...state.storage.kv.list()]]).includes(
        text
      );
    }
  );

/**
 * `sql`, skipping the blanking pi's storage does after a commit that
 * settled a script (chat/held/settled-calls.ts) while `skip` says so, as a
 * restart between that commit and the blanking does.
 */
const blankingSkipped =
  (skip: () => boolean) =>
  (sql: SqlStorage): SqlStorage =>
    new Proxy(sql, {
      get: (target, name): unknown => {
        const value: unknown = Reflect.get(target, name);
        if (name !== "exec" || typeof value !== "function") {
          return value;
        }
        return (query: string, ...bindings: unknown[]): unknown =>
          skip() && query.includes("json_each")
            ? undefined
            : Reflect.apply(value, target, [query, ...bindings]);
      },
    });

/** `env.LOADER`, recording the name of each isolate it is asked for. */
const namingLoader = (): { loader: WorkerLoader; names: string[] } => {
  const names: string[] = [];
  const loader: WorkerLoader = {
    get: (name, getCode) => {
      names.push(name ?? "");
      return env.LOADER.get(name, getCode);
    },
    load: (code) => env.LOADER.load(code),
  };
  return { loader, names };
};

/** Runs `code` as `personId`'s script, straight through pi's own sandbox API. */
const ranAs = async (loader: WorkerLoader, personId: string, code: string) => {
  const sandbox = new RemoteCodemodeSandbox({
    remote: () =>
      codemodeRemote({ ...env, LOADER: loader }, personId, async () => {
        await Promise.resolve();
      }),
  });
  try {
    return await sandbox.execute(code);
  } finally {
    await sandbox.close();
  }
};

describe("a chat's script", () => {
  it("reaches no network, none of core's bindings and no env: only its tools", async () => {
    const result = await runStep(
      'return { fetch: typeof fetch, connect: typeof connect, env: typeof env, process: typeof process, require: typeof require, caches: typeof caches, WebSocket: typeof WebSocket, importScripts: typeof importScripts, imports: await (async () => { try { await import("cloudflare:workers"); return "imported"; } catch { return "refused"; } })() };'
    );

    expect(readResult(result?.text).returned).toStrictEqual({
      fetch: "undefined",
      connect: "undefined",
      env: "undefined",
      process: "undefined",
      require: "undefined",
      caches: "undefined",
      WebSocket: "undefined",
      importScripts: "undefined",
      imports: "refused",
    });
  });

  it("is offered every capability its chat's code may call, and nothing else", async () => {
    const result = await runStep(
      "return ALL_TOOLS.map(({ name }) => name).toSorted();"
    );

    expect(readResult(result?.text).returned).toStrictEqual(
      // A person's own chat in Grasp, in a turn that builds nothing.
      [
        "appsCall",
        "appsFiles",
        "appsList",
        "appsVersions",
        "brainFindEntities",
        "brainGaps",
        "brainGetEntity",
        "brainRecall",
        "brainWhoKnows",
        "chatFiles",
        "chatInfo",
        "chatReadFile",
        "connectionsAvailable",
        "connectionsCall",
        "connectionsDescribe",
        "connectionsList",
        "connectionsSearch",
        "requestConnection",
        "skillsRead",
        "skillsSelect",
        "workflowsAskable",
        "workflowsIndependent",
        "workflowsIndependentRuns",
        "workflowsOffer",
        "workflowsStart",
      ]
    );
  });

  it("reads an API's own instructions from its namespace, as the model is told it may", async () => {
    const result = await runStep(
      'return { namespace: await describeNamespace("connections") };'
    );
    const connections = apisFor({
      shared: false,
      builds: false,

      channel: false,
    }).find(({ name }) => name === "connections");

    expect(JSON.stringify(readResult(result?.text).returned)).toContain(
      JSON.stringify(connections?.instructions ?? connections?.summary).slice(
        1,
        60
      )
    );
  });

  it("runs in a sandbox kept for its person alone: theirs again next time, never another person's", async () => {
    const { loader, names } = namingLoader();

    const ran = await Promise.all([
      ranAs(loader, "person-ann", "return 1 + 1;"),
      ranAs(loader, "person-ben", "return 2 + 2;"),
      ranAs(loader, "person-ann", "return 3 + 3;"),
    ]);

    const [ann, ben, annAgain] = names;
    expect({
      ran: ran.map((each) => (each.ok ? each.value : each.error.message)),
      ann: ann?.startsWith("codemode:person:person-ann\u0000"),
      ben: ben?.startsWith("codemode:person:person-ben\u0000"),
      apart: ann !== ben,
      again: annAgain === ann,
    }).toStrictEqual({
      ran: [2, 4, 6],
      ann: true,
      ben: true,
      apart: true,
      again: true,
    });
  });

  it("is ended when it computes without end, as one failed script, and the chat goes on", async () => {
    const { stub, chat, ask } = await newChat(
      // What it printed first changes nothing of how it ended.
      codeStep('console.log("Starting"); while (true) {}'),
      says("That didn't finish.")
    );

    const reply = await ask("Loop.");

    const [result] = await codeResults(stub, chat.id);
    expect({
      outcome: reply.outcome,
      failed: result?.isError,
      status: await codeStatuses(stub, chat.id),
    }).toStrictEqual({
      outcome: "answered",
      failed: true,
      // Stopped by the sandbox's interrupt budget, which pi reports as
      // the script running out of time.
      status: ["wall_expired"],
    });
  });

  it("is recorded as having thrown when it prints how pi tells a timeout, then throws", async () => {
    const ended = await runEnded(
      'console.log("Script error:\\nScript timed out: after 1 ms"); throw new Error("Script timed out: after 1 ms");'
    );

    expect({ failed: ended.isError, status: ended.status }).toStrictEqual({
      failed: true,
      status: "threw",
    });
  });

  it("fails at once when it waits on what can never settle", async () => {
    const ended = await runEnded(
      "await new Promise(() => {}); return 'never';"
    );

    expect({
      failed: ended.isError,
      status: ended.status,
    }).toStrictEqual({ failed: true, status: "threw" });
  });

  it("is refused past the source a script may have, before it runs", async () => {
    const ended = await runEnded(
      `return ${JSON.stringify("x".repeat(codeLimits.sourceChars))};`
    );

    expect(ended.isError).toBeTruthy();
    expect(ended.text).toContain(`${codeLimits.sourceChars}`);
  });

  it("is stopped past the most calls one run may make, though it catches each refusal, and no more of its calls are kept", async () => {
    const { stub, chat, ask } = await newChat(
      codeStep(
        "let answered = 0; let refused = 0; for (let i = 0; i < 150; i++) { try { await tools.chatInfo(); answered += 1; } catch { refused += 1; } } return { answered, refused };"
      ),
      says("Done.")
    );

    await ask("Run it.");

    const [result] = await codeResults(stub, chat.id);
    const kept = await runInDurableObject(
      chatObjectOf(stub, chat.id),
      (_instance, state) => ({
        tasks: state.storage.sql
          .exec<{ calls: number }>(
            "SELECT count(*) AS calls FROM pi_tasks WHERE json_extract(record, '$.input.kind') = 'nested'"
          )
          .one().calls,
        events: state.storage.sql
          .exec<{ calls: number }>("SELECT count(*) AS calls FROM tool_events")
          .one().calls,
      })
    );
    expect({
      failed: result?.isError,
      said: readResult(result?.text).error?.includes(exchangeRefusals.calls),
      tasks: kept.tasks,
      events: kept.events <= codeLimits.subRequests,
    }).toStrictEqual({
      failed: true,
      said: true,
      tasks: codeLimits.subRequests,
      events: true,
    });
  });

  it("is stopped past the output one run may send in all, before the chat holds more of it", async () => {
    const result = await runStep(
      `const line = "x".repeat(${String(codeLimits.outputChars / 4)}); for (let i = 0; i < 5; i++) { console.log(line); } return "all";`
    );

    expect({
      failed: result?.isError,
      said: readResult(result?.text).error?.includes(exchangeRefusals.output),
    }).toStrictEqual({ failed: true, said: true });
  });

  it("is stopped when what it returns is past the output one run may send, before the chat holds it", async () => {
    const result = await runStep(
      `return "x".repeat(${String(codeLimits.outputChars + 1024)});`
    );

    expect({
      failed: result?.isError,
      said: readResult(result?.text).error?.includes(exchangeRefusals.output),
    }).toStrictEqual({ failed: true, said: true });
  });

  it("is stopped when what it throws is past the output one run may send, before the chat holds it", async () => {
    const result = await runStep(
      `throw new Error("e".repeat(${String(codeLimits.outputChars + 1024)}));`
    );

    expect({
      failed: result?.isError,
      said: readResult(result?.text).error?.includes(exchangeRefusals.output),
    }).toStrictEqual({ failed: true, said: true });
  });

  it("is stopped past the output one run may send when it prints many empty items, each counted", async () => {
    const result = await runStep(
      'for (let i = 0; i < 50_000; i++) { text(""); } return "all";'
    );

    expect({
      failed: result?.isError,
      said: readResult(result?.text).error?.includes(exchangeRefusals.output),
    }).toStrictEqual({ failed: true, said: true });
  });

  it("is stopped when what it returns nests deeper than a call's input may, before anything reads it", async () => {
    const depth = String(codeLimits.inputDepth + 1);
    const result = await runStep(
      `return JSON.parse("[".repeat(${depth}) + "]".repeat(${depth}));`
    );

    expect({
      failed: result?.isError,
      said: readResult(result?.text).error?.includes(exchangeRefusals.nested),
    }).toStrictEqual({ failed: true, said: true });
  });

  it("is stopped when what it stores nests deeper than a call's input may, before anything reads it", async () => {
    const depth = String(codeLimits.inputDepth + 1);
    const result = await runStep(
      `store("deep", JSON.parse("[".repeat(${depth}) + "]".repeat(${depth}))); return "stored";`
    );

    expect({
      failed: result?.isError,
      said: readResult(result?.text).error?.includes(exchangeRefusals.nested),
    }).toStrictEqual({ failed: true, said: true });
  });

  it("keeps nothing a script stores: a later script loads nothing, and the chat keeps none of it", async () => {
    // Made in the script, so its source never holds it.
    const made = '["kept", "by", "store"].join("-")';
    const chat = await newChat(
      codeStep(`store("note", ${made}); return "stored";`),
      codeStep('return load("note") ?? "nothing";'),
      says("Done.")
    );

    await chat.ask("Keep it, then read it.");

    const results = await codeResults(chat.stub, chat.chat.id);
    expect({
      loaded: results.map(({ text }) => readResult(text).returned),
      kept: await chatKeeps(chat, "kept-by-store"),
    }).toStrictEqual({ loaded: ["stored", "nothing"], kept: false });
  });

  it("keeps none of a failed script's words but as its result tells them, redacted, nor what its failed calls were given", async () => {
    const key = '["AKIA", "Z".repeat(16)].join("")';
    const chat = await newChat(
      codeStep(
        `const key = ${key}; try { await tools.connectionsCall({ connection: "NONE", action: "mail.search", input: { query: key } }); } catch (error) { throw new Error("the key is " + key + ": " + String(error.message)); }`
      ),
      says("It failed.")
    );

    await chat.ask("Run it.");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect({
      failed: result?.isError,
      told: readResult(result?.text).error?.includes("[redacted]"),
      kept: await chatKeeps(chat, `AKIA${"Z".repeat(16)}`),
    }).toStrictEqual({ failed: true, told: true, kept: false });
  });

  it("keeps nothing of what a script built and gave its calls once its step settled, a call its input was refused for too", async () => {
    // Made in the script, so its source never holds it.
    const made = '["given", "at", "run"].join("-")';
    const chat = await newChat(
      codeStep(
        `const given = ${made}; const ended = []; for (const call of [() => tools.chatInfo({ given }), () => tools.connectionsCall({ connection: "NONE", action: "mail.search", input: { query: given } })]) { try { await call(); ended.push("answered"); } catch { ended.push("refused"); } } return ended;`
      ),
      says("Done.")
    );

    await chat.ask("Run it.");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect({
      ended: readResult(result?.text).returned,
      kept: await chatKeeps(chat, "given-at-run"),
    }).toStrictEqual({ ended: ["refused", "refused"], kept: false });
  });

  it("keeps what a script gave a call only until its step settles, where pi keeps it, and never in pi's log what the call answered", async () => {
    // Made in the script, so its source never holds it; the mail server
    // answers a search with the query in its answer (mail-server.ts).
    const chat = await heldChat(
      'const query = ["hold", "given", "at", "run"].join("-"); const { output } = await tools.connectionsCall({ connection: "HOLD", action: "mail.search", input: { query } }); return output.messages.length;'
    );
    const object = chatObjectOf(chat.stub, chat.chat.id);
    /**
     * How many of pi's tasks of a script's calls keep the marker in the
     * arguments they were given, where chat/held/settled-calls.ts blanks them:
     * a pi that keeps them elsewhere fails this test, rather than switch the
     * blanking off unseen.
     */
    const given = async (): Promise<number> =>
      await runInDurableObject(
        object,
        (_instance, state) =>
          state.storage.sql
            .exec<{ calls: number }>(
              "SELECT count(*) AS calls FROM pi_tasks WHERE json_extract(record, '$.input.kind') = 'nested' AND json_extract(record, '$.input.call.arguments') LIKE '%given-at-run%'"
            )
            .one().calls
      );

    const asked = chat.ask("Run it.");
    // The call is at the mail server: its arguments are pi's, as the
    // script may be taken up again.
    await chat.holding();
    const before = await given();
    await chat.release();
    await asked;
    const [result] = await codeResults(chat.stub, chat.chat.id);

    expect({
      returned: readResult(result?.text).returned,
      before,
      after: await given(),
      // Neither what it was given nor what it answered, anywhere: pi's log
      // and documents included.
      kept: await chatKeeps(chat, "given-at-run"),
    }).toStrictEqual({ returned: 1, before: 1, after: 0, kept: false });
  });

  it("keeps nothing of what a script gave its calls though the object restarted between the commit that settled it and the blanking after", async () => {
    const chat = await heldChat(
      'const query = ["given", "at", "rest"].join("-"); const { output } = await tools.connectionsCall({ connection: "HOLD", action: "mail.search", input: { query } }); return output.messages.length;'
    );
    let skipping = true;
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      { sql: blankingSkipped(() => skipping) },
      async (hosted) => {
        /** How many of pi's tasks of a script's calls keep what it gave them. */
        const given = (): number =>
          hosted.sql
            .exec<{ calls: number }>(
              "SELECT count(*) AS calls FROM pi_tasks WHERE json_extract(record, '$.input.kind') = 'nested' AND json_extract(record, '$.input.call.arguments') LIKE '%given-at-rest%'"
            )
            .one().calls;
        const end = await hosted.harness().run(await hosted.request("Run it."));
        await hosted.settled();
        // The commit that settled the script is stored; the blanking after
        // it never ran, as the object restarted between the two.
        const cut = given();
        skipping = false;
        await hosted.reopen();
        return { outcome: end.outcome, cut, after: given() };
      }
    );

    expect(seen).toStrictEqual({ outcome: "answered", cut: 1, after: 0 });
  });

  it("looks, as pi's storage opens, only at the tasks since the first an open before found unsettled, never at one settled before it", async () => {
    const chat = await heldChat(
      'const query = ["given", "at", "rest"].join("-"); const { output } = await tools.connectionsCall({ connection: "HOLD", action: "mail.search", input: { query } }); return output.messages.length;'
    );
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      {},
      async (hosted) => {
        /** How many of pi's tasks of a script's calls keep what it gave them. */
        const given = (): number =>
          hosted.sql
            .exec<{ calls: number }>(
              "SELECT count(*) AS calls FROM pi_tasks WHERE json_extract(record, '$.input.kind') = 'nested' AND json_extract(record, '$.input.call.arguments') LIKE '%given-at-rest%'"
            )
            .one().calls;
        await hosted.harness().run(await hosted.request("Run it."));
        await hosted.settled();
        // Opened again once every task settled: each was looked at.
        await hosted.reopen();
        const settled = given();
        // A call settled before then keeps its arguments again: no open
        // after reads it.
        hosted.sql.exec(
          `UPDATE pi_tasks SET record = json_set(record, '$.input.call.arguments', json('{"query":"given-at-rest"}')) WHERE json_extract(record, '$.input.kind') = 'nested'`
        );
        await hosted.reopen();
        return { settled, unread: given() };
      }
    );

    expect(seen).toStrictEqual({ settled: 0, unread: 1 });
  });

  it("keeps nothing of what a script gave a call whose commit settled it after the script itself had settled", async () => {
    const chat = await heldChat(
      // A query the mail server answers at once: one it held (`hold…`)
      // would keep the script until the run's wall clock ended it.
      'const query = ["given", "too", "late"].join("-"); const { output } = await tools.connectionsCall({ connection: "HOLD", action: "mail.search", input: { query } }); return output.messages.length;'
    );
    const seen = await withHostedHarness(
      chatObjectOf(chat.stub, chat.chat.id),
      chat.personId,
      {},
      async (hosted) => {
        /** How many of pi's tasks of a script's calls keep what it gave them. */
        const given = (): number =>
          hosted.sql
            .exec<{ calls: number }>(
              "SELECT count(*) AS calls FROM pi_tasks WHERE json_extract(record, '$.input.kind') = 'nested' AND json_extract(record, '$.input.call.arguments') LIKE '%given-too-late%'"
            )
            .one().calls;
        await hosted.harness().run(await hosted.request("Run it."));
        await hosted.settled();
        // The call as pi settled it, its arguments given back: as it stands
        // once its own commit is stored, had its script settled before it.
        const { id, record } = hosted.sql
          .exec<{ id: number; record: string }>(
            "SELECT id, record FROM pi_tasks WHERE json_extract(record, '$.input.kind') = 'nested'"
          )
          .one();
        hosted.sql.exec(
          `UPDATE pi_tasks SET record = json_set(record, '$.input.call.arguments', json('{"query":"given-too-late"}')) WHERE id = ?`,
          id
        );
        const before = given();
        // An open before found every task up to it settled: the open of
        // pi's storage below looks at none of them
        // (chat/held/settled-calls.ts).
        hosted.kv.put("settled-calls-from", id + 1);
        const stored: unknown = JSON.parse(record);
        // SAFETY: pi's own record of the call, as it stored it, settled.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        const task = stored as TaskRecord<JsonValue, JsonValue, JsonValue>;
        // The commit that settles that call, alone, through pi's storage as
        // the chat's object opens it (chat/held/settled-calls.ts).
        const settling = forgettingSettledCalls(
          {
            commit: async (batches: readonly (readonly StorageWrite[])[]) => {
              await Promise.resolve();
              return { kind: "stored" as const, stored: batches.length };
            },
          },
          { sql: hosted.sql, kv: hosted.kv }
        );
        await settling.commit([[{ type: "task", value: task }]]);
        return { before, after: given() };
      }
    );

    expect(seen).toStrictEqual({ before: 1, after: 0 });
  });

  it("ends a script at the chat's wall clock, whatever it printed before, and the chat goes on", async () => {
    const chat = await heldChat(
      `console.log("Waiting"); ${heldCall}; return "late";`,
      says("It ran out of time.")
    );
    const restore = await setObjectEnv(chatObjectOf(chat.stub, chat.chat.id), {
      CODE_RUN_TIMEOUT_MS: "1000",
    });
    let reply: { outcome: string };
    try {
      reply = await chat.ask("Wait for it.");
    } finally {
      await restore();
      await chat.release();
    }

    expect({
      outcome: reply.outcome,
      status: await codeStatuses(chat.stub, chat.chat.id),
    }).toStrictEqual({ outcome: "answered", status: ["wall_expired"] });
  });

  it("refuses a script that sets its own options, saying so plainly, and records the code the model wrote", async () => {
    const written = 'return "ran";';
    const { stub, chat, ask } = await newChat(
      codeStep(`// @options: {"max_output_tokens": 50000}\n${written}`),
      codeStep(written),
      says("Done.")
    );

    await ask("Run it.");

    const [refused, ran] = await codeResults(stub, chat.id);
    const records = await runRecords(stub, chat.id);
    expect({
      refused: refused?.isError,
      told: refused?.text.includes(optionsRefused),
      ran: readResult(ran?.text).returned,
      hashes: records.map(({ source_hash: hash }) => hash),
    }).toStrictEqual({
      refused: true,
      told: true,
      ran: "ran",
      hashes: [await sha256Hex(`// ${stepDescription}\n${written}`)],
    });
  });

  it("is stopped at a call whose input is longer than one may carry, before anything reads it", async () => {
    const chat = await newChat(
      codeStep(
        `return await tools.chatInfo({ long: "q".repeat(${String(codeLimits.inputChars)}) + "!" });`
      ),
      says("Done.")
    );

    await chat.ask("Run it.");

    const [result] = await codeResults(chat.stub, chat.chat.id);
    expect({
      failed: result?.isError,
      said: readResult(result?.text).error?.includes(exchangeRefusals.input),
      kept: await chatKeeps(chat, "q".repeat(10_000)),
    }).toStrictEqual({ failed: true, said: true, kept: false });
  });

  it("is stopped at a call whose input is past what one may carry, before anything reads it", async () => {
    const result = await runStep(
      `return await tools.chatInfo({ deep: JSON.parse("[".repeat(${String(codeLimits.inputDepth + 1)}) + "]".repeat(${String(codeLimits.inputDepth + 1)})) });`
    );

    expect({
      failed: result?.isError,
      said: readResult(result?.text).error?.includes(exchangeRefusals.input),
    }).toStrictEqual({ failed: true, said: true });
  });

  it("is stopped past the most look-ups of its tools one run may make, counted with its calls", async () => {
    const result = await runStep(
      `for (let i = 0; i <= ${String(codeLimits.subRequests)}; i++) { await describeTool("chatInfo"); } return "all";`
    );

    expect({
      failed: result?.isError,
      said: readResult(result?.text).error?.includes(exchangeRefusals.calls),
    }).toStrictEqual({ failed: true, said: true });
  });
});

describe("the code tool the model is offered", () => {
  it("tells of no store, no load and no options of a script's own", async () => {
    const chat = await newChat(says("Hello."));

    await chat.ask("Hi.");

    const descriptions = chat.provider.requests.flatMap(({ body }) => {
      const tools: unknown =
        typeof body === "object" && body !== null && "tools" in body
          ? body.tools
          : [];
      return Array.isArray(tools)
        ? tools.flatMap((tool: unknown) =>
            typeof tool === "object" &&
            tool !== null &&
            "name" in tool &&
            tool.name === "codemode" &&
            "description" in tool
              ? [String(tool.description)]
              : []
          )
        : [];
    });
    expect(descriptions.length).toBeGreaterThan(0);
    for (const description of descriptions) {
      expect(description).not.toMatch(/store\(|load\(|@options/u);
    }
  });
});

describe("a script's call, by its ID", () => {
  it("is in the code tool call pi names it under, whatever that call's ID holds, and no other ID is a script's", () => {
    expect({
      first: scriptCallOf("call_a/c1"),
      tenth: scriptCallOf("call_a/c10"),
      // A provider's call ID with a slash of its own.
      slashed: scriptCallOf("call/a/c2"),
      // Each of these as a script's call: none is.
      taken: ["a/cx", "a/c", "/c1", "a/c1/x", "a/c0", "call_a"].filter(
        (id) => scriptCallOf(id) !== undefined
      ),
    }).toStrictEqual({
      first: "call_a",
      tenth: "call_a",
      slashed: "call/a",
      taken: [],
    });
  });
});
