import type { ChatMessage } from "@grasp-os/shared/chat";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { withheldResult } from "../src/agent.ts";
import { addSource, eraseSource } from "../src/brain-next.ts";
import type { SourceReaders, SourceRef } from "../src/brain-next.ts";
import { endedRunsKept } from "../src/chat-code-runs.ts";
import { codeLimits, cutMarker, utf8Bytes } from "../src/code-mode.ts";
import { chatSession } from "../src/durable-objects.ts";
import { chatOf, personalChatsOf, says, testRunOpening } from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInApi, signedInWithRole } from "./sign-in.ts";

// A chat's code runs in the chat's own object (chat-code-runs.ts): the
// behaviour its Workspace's runs have (agent-code-run-leases.test.ts,
// agent-code-output.test.ts, agent-code-runs-cut-short.test.ts,
// agent.test.ts, chat-history.test.ts, chat-erased-recall.test.ts),
// asserted again where they now live.

const idp = mockIdp();

/** Signing people in and whole turns take a while on CI. */
const slow = { timeout: 120_000 };

const chatFor = async () => {
  const { userId } = await signedInWithRole(idp, "user");
  const made = await chatOf(userId);
  const ref = {
    workspaceId: made.id,
    chatId: chatIdSchema.parse(made.chat.id),
  };
  const object = chatSession(env, ref);
  const open = async () =>
    await object.openCodeRun(userId, crypto.randomUUID(), testRunOpening);
  return { ...made, ref, userId, object, open };
};

/** The chat object's run records, oldest first. */
const runRecords = async (object: ReturnType<typeof chatSession>) =>
  await runInDurableObject(object, (_instance, state) =>
    state.storage.sql
      .exec<{ id: string; status: string }>(
        "SELECT id, status FROM code_runs ORDER BY started_at, rowid"
      )
      .toArray()
  );

describe("a chat's code runs in its own object", () => {
  it("admit no write of a run whose lease closed, whatever it writes", async () => {
    const chat = await chatFor();
    const admitted = async (runId: string) => {
      const { call } = await chat.object.admitFromCodeRun(chat.userId, runId);
      return call;
    };

    // Open: admitted. Ended (completed, cancelled, timed out): refused.
    const ended = await chat.open();
    const first = await admitted(ended);
    await chat.object.closeCodeRun(chat.userId, ended, "wall_expired");
    // Revoked while open: refused as revoked, however it then ends.
    const revoked = await chat.open();
    await chat.object.revokeCodeRun(chat.userId, revoked);

    expect({
      first,
      afterEnd: await admitted(ended),
      afterRevoke: await admitted(revoked),
      unknownRun: await admitted(crypto.randomUUID()),
      ending: await chat.object.closeCodeRun(chat.userId, revoked, "completed"),
    }).toStrictEqual({
      first: "open",
      afterEnd: "ended",
      afterRevoke: "revoked",
      unknownRun: "ended",
      ending: "revoked",
    });
    await expect(
      runRecords(chat.object).then((records) =>
        records.map(({ status }) => status)
      )
    ).resolves.toStrictEqual(["wall_expired", "revoked"]);
  });

  it("keep no more closed leases than they may, however many runs end", async () => {
    const chat = await chatFor();
    const runs = endedRunsKept + 50;
    const ids: string[] = [];
    for (let run = 0; run < runs; run += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one run after another, as a turn's
      const id = await chat.open();
      // oxlint-disable-next-line no-await-in-loop -- as above
      await chat.object.closeCodeRun(chat.userId, id, "completed");
      ids.push(id);
    }

    expect({
      retention: await runInDurableObject(chat.object, (instance) =>
        instance.codeRunRetention()
      ),
      // The oldest are forgotten, and answer as ended, unlogged.
      oldest: await chat.object.callFromCodeRun(chat.userId, ids[0] ?? ""),
      newest: await chat.object.callFromCodeRun(chat.userId, ids.at(-1) ?? ""),
    }).toStrictEqual({
      retention: { open: 0, closed: endedRunsKept, outputs: 0 },
      oldest: { call: "ended", first: false },
      newest: { call: "ended", first: true },
    });
  });

  it("end a run's lease a restart cuts short: its record says interrupted, and its later calls are refused", async () => {
    const chat = await chatFor();
    const run = await chat.open();
    await runInDurableObject(chat.object, (_instance, state) => {
      state.abort("restart");
    }).catch(() => "aborted");
    // The object as it wakes again.
    const woken = chatSession(env, chat.ref);

    const [record] = await runRecords(woken);
    expect({
      record,
      call: await woken.callFromCodeRun(chat.userId, run),
    }).toStrictEqual({
      record: { id: run, status: "interrupted" },
      call: { call: "ended", first: false },
    });
  });

  it("record nothing for a run that isn't open", async () => {
    const chat = await chatFor();
    const run = crypto.randomUUID();
    expect({
      sources: await chat.object.recordSources(chat.userId, run, [
        "connection-1",
      ]),
      reads: await chat.object.recordRunReads(chat.userId, run, ["handbook"]),
      read: await chat.object.keepRead(chat.userId, run, ["text"], {
        read: "record",
        where: "salesforce",
      }),
      told: await chat.object.noteOutsideText(chat.userId, run, [
        { connectionId: "connection-1", told: "account" },
      ]),
      held: await chat.object.heldSourcesOf(),
    }).toStrictEqual({
      sources: "ended",
      reads: "ended",
      read: "ended",
      told: "ended",
      held: [],
    });
  });

  it("keep each call under the code step that made it, from the run's own record, and what a closed run read from outside", async () => {
    const chat = await chatFor();
    const turn = crypto.randomUUID();
    const run = await chat.object.openCodeRun(
      chat.userId,
      turn,
      testRunOpening
    );
    const call = {
      method: "chat.info",
      target: null,
      summary: {},
      outcome: "ok",
      reason: null,
    };
    await chat.object.recordToolCall(chat.userId, run, call);
    // A run this object doesn't know keeps nothing.
    await chat.object.recordToolCall(chat.userId, crypto.randomUUID(), call);
    const told = { connectionId: "connection-1", told: "account" } as const;
    // Told twice, noted once.
    await chat.object.noteOutsideText(chat.userId, run, [told]);
    await chat.object.noteOutsideText(chat.userId, run, [told]);
    await chat.object.recordSources(chat.userId, run, ["connection-1"]);
    const end = await chat.object.endTurnRun(chat.userId, run, "completed");
    // As the chat's follow shows them: its calls, as it keeps them.
    const events = await runInDurableObject(chat.object, (_instance, state) =>
      state.storage.sql
        .exec<{ callId: string; method: string; outcome: string }>(
          "SELECT call_id AS callId, json_extract(event, '$.method') AS method, json_extract(event, '$.outcome') AS outcome FROM tool_events ORDER BY id"
        )
        .toArray()
    );

    expect({
      events: events.map((event) => ({
        callId: event.callId,
        method: event.method,
        outcome: event.outcome,
      })),
      end,
      held: await chat.object.heldSourcesOf(),
      runOf: await chat.object.codeRunOf(chat.userId, run, {
        kind: "app",
        id: "app-1",
      }),
    }).toStrictEqual({
      events: [{ callId: "call_test", method: "chat.info", outcome: "ok" }],
      end: { status: "completed", readFrom: [told], held: [] },
      held: ["connection-1"],
      runOf: { turnId: turn, callId: "call_test" },
    });
  });

  it("are refused anyone but the chat's person", async () => {
    const chat = await chatFor();
    const { userId: other } = await signedInWithRole(idp, "user");
    const run = await chat.open();
    expect({
      admit: await outcome(chat.object.admitFromCodeRun(other, run)),
      open: await outcome(
        chat.object.openCodeRun(other, crypto.randomUUID(), testRunOpening)
      ),
      output: await outcome(chat.object.runOutput(other)),
    }).toStrictEqual({
      admit: "agent.chat_not_found",
      open: "agent.chat_not_found",
      output: "agent.chat_not_found",
    });
  });
});

describe("a chat's code output in its own object", () => {
  it("takes no more lines of a run than one may log, whatever is sent", async () => {
    const chat = await chatFor();
    const run = await chat.open();

    for (let line = 0; line < codeLimits.logLines + 500; line += 1) {
      // oxlint-disable-next-line no-await-in-loop -- in order, as a run sends them
      await chat.object.codeRunOutput(
        chat.userId,
        run,
        "call_test",
        `line ${line}`
      );
    }

    // Every line it may log, then the marker that more was cut.
    await vi.waitFor(
      async () => {
        const output = await chat.object.runOutput(chat.userId);
        const text = output?.text ?? "";
        expect(text.endsWith(cutMarker)).toBeTruthy();
        expect(text.slice(0, -cutMarker.length).split("\n")).toHaveLength(
          codeLimits.logLines
        );
      },
      { timeout: 10_000, interval: 100 }
    );
  });

  it.each([
    ["a character of three bytes", "漢".repeat(65_536)],
    ["a character of four bytes", "😀".repeat(40_000)],
  ])(
    "shows what fits of a line too large for its bytes, %s, never half a character, and says it was cut",
    async (_, line) => {
      const chat = await chatFor();
      const run = await chat.open();

      await chat.object.codeRunOutput(chat.userId, run, "call_test", line);
      await chat.object.codeRunOutput(
        chat.userId,
        run,
        "call_test",
        "after the cut"
      );

      const text = await vi.waitFor(
        async () => {
          const output = await chat.object.runOutput(chat.userId);
          const shown = output?.text ?? "";
          expect(shown.endsWith(cutMarker)).toBeTruthy();
          return shown;
        },
        { timeout: 10_000, interval: 100 }
      );
      const shown = text.slice(0, -cutMarker.length);
      expect({
        prefix: line.startsWith(shown),
        some: shown.length > 1000,
        loneSurrogate:
          /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
            shown
          ),
        within:
          utf8Bytes(text) <=
          codeLimits.outputBytes - codeLimits.diagnosticBytes,
        after: text.includes("after the cut"),
      }).toStrictEqual({
        prefix: true,
        some: true,
        loneSurrogate: false,
        within: true,
        after: false,
      });
    }
  );

  it("shows a line redacted once checked, and takes none that comes after its run closed", async () => {
    const chat = await chatFor();
    const run = await chat.open();
    await chat.object.codeRunOutput(
      chat.userId,
      run,
      "call_test",
      "key Bearer abcdefghijklmnopqrstuvwxyz0123"
    );
    const shown = await vi.waitFor(
      async () => {
        const output = await chat.object.runOutput(chat.userId);
        expect(output).not.toBeNull();
        return output;
      },
      { timeout: 10_000, interval: 50 }
    );
    await chat.object.endTurnRun(chat.userId, run, "completed");
    await chat.object.codeRunOutput(chat.userId, run, "call_test", "late");
    // Ended again: any check a line taken would have scheduled runs now,
    // as an end runs one (`#endCodeRun`), so nothing waits on its timer.
    await chat.object.endTurnRun(chat.userId, run, "completed");

    expect({
      shown,
      after: await chat.object.runOutput(chat.userId),
    }).toStrictEqual({
      shown: { callId: "call_test", text: "key [redacted]" },
      after: { callId: "call_test", text: "key [redacted]" },
    });
  });
});

// What a chat keeps showing of what it read from the Brain (GRA-1807), in
// its own object, for a chat taken over from its Workspace after its turn
// (chat-erased-recall.test.ts, where its Workspace shows it).

const owner = (personId: string): SourceReaders => ({
  kind: "owner",
  personId,
});

/** A word no other test's sources hold: letters only. */
const word = () =>
  `zq${crypto
    .randomUUID()
    .replaceAll(/[^a-f]/gu, "")
    .slice(0, 12)}`;

/** What each step's result of `messages` says, in order. */
const resultsOf = (messages: readonly ChatMessage[]): string[] =>
  messages.flatMap((message) =>
    message.role === "result" ? [message.text] : []
  );

/**
 * A chat asked in, recalling a source of its person's: `erase` erases the
 * source for good.
 */
const recalled = async () => {
  const depot = word();
  const marker = word();
  const person = await signedInApi(idp, "user");
  const chats = await personalChatsOf(person.userId, says("Noted."));
  const { chat, ask } = await chats.newChat();
  const source: SourceRef = { producer: "upload", id: crypto.randomUUID() };
  await addSource(env, {
    source,
    change: crypto.randomUUID(),
    text: `Depot ${depot} keeps code ${marker} at the gate`,
    readers: owner(person.userId),
  });
  await ask(`Where does depot ${depot} keep its code?`);
  // An admin's hard delete of the upload: erased for good.
  const erase = async () => {
    await eraseSource(env, {
      source,
      readers: owner(person.userId),
      reason: "deleted",
    });
  };
  const ref = {
    workspaceId: chats.id,
    chatId: chatIdSchema.parse(chat.id),
  };
  const object = chatSession(env, ref);
  /** Whether the chat's transcript in its object holds `marker`. */
  const held = async () =>
    await runInDurableObject(object, (_instance, state) =>
      state.storage.sql
        .exec<{ message: string }>("SELECT message FROM messages")
        .toArray()
        .some(({ message }) => message.includes(marker))
    );
  return { object, marker, held, erase, userId: person.userId, ref };
};

/** As `recalled`, its source erased before the chat is opened. */
const recalledAndErased = async () => {
  const chat = await recalled();
  await chat.erase();
  return chat;
};

/** An App write the chat's agent asks to hold, as `request` says. */
const heldWrite = async (request: string) => ({
  agentId: crypto.randomUUID(),
  appId: crypto.randomUUID(),
  function: `notes.${request.split(" ")[0] ?? "create"}`,
  kind: "mutation",
  request,
  requestHash: await sha256Hex(request),
});

/** The held App call `id` as the chat's object keeps it. */
const heldRow = async (object: ReturnType<typeof chatSession>, id: string) =>
  await runInDurableObject(object, (_instance, state) =>
    state.storage.sql
      .exec<{ status: string; request: string | null; function: string }>(
        "SELECT status, request, function FROM held_app_calls WHERE id = ?",
        id
      )
      .one()
  );

describe("what a chat's own object shows of what it read from the Brain", () => {
  it(
    "replaces a recall's passage once its source is erased, as the chat is opened, and keeps nothing of it in its transcript",
    slow,
    async () => {
      const { object, marker, held, userId } = await recalledAndErased();
      const { messages } = await object.firstPage(userId, null);

      expect({
        results: resultsOf(messages),
        shown: JSON.stringify(messages).includes(marker),
        held: await held(),
      }).toStrictEqual({
        results: [withheldResult],
        shown: false,
        held: false,
      });
    }
  );

  it(
    "withdraws every App write held in the chat once a source it read is erased: emptied, audited and listed no more; holds none while its model may still have it, and holds one after",
    slow,
    async () => {
      const { object, marker, erase, userId, ref } = await recalled();
      const now = Date.now();
      // Held before the erasure.
      const before = await object.holdAppCall(
        userId,
        await heldWrite(`${marker} at the gate`),
        now
      );
      await erase();
      const listed = await object.heldAppCalls(userId, "web", now);
      const stored = await heldRow(object, before.id);
      const unseen = await outcome(
        object.holdAppCall(userId, await heldWrite("Again"), now)
      );
      // The next model request's check keeps the run from the model.
      await object.turnGuard(userId);
      const after = await object.holdAppCall(
        userId,
        await heldWrite("Afresh"),
        now
      );
      const withdrawn = await vi.waitFor(
        async () => {
          const all = await allEvents();
          const events = all.filter(
            ({ action, detail }) =>
              action === "chat.app_call.withdrawn" &&
              detail?.chat === ref.chatId
          );
          expect(events.length).toBeGreaterThan(0);
          return events;
        },
        { timeout: 10_000, interval: 100 }
      );

      const waiting = await object.heldAppCalls(userId, "web", now);

      expect({
        listed,
        stored,
        unseen,
        after: waiting.map(({ id }) => id),
        withdrawn: withdrawn.map(({ detail }) => detail?.held),
      }).toStrictEqual({
        listed: [],
        stored: { status: "withdrawn", request: null, function: "" },
        unseen: "agent.erasure_unchecked",
        after: [after.id],
        withdrawn: [before.id],
      });
    }
  );

  it(
    "drops what its chat read that its writes are traced to once a source it read is erased, and keeps no read landing after until its model is kept from it",
    slow,
    async () => {
      const { object, marker, erase, userId } = await recalled();
      const runId = await object.openCodeRun(
        userId,
        crypto.randomUUID(),
        testRunOpening
      );
      const check = { read: "record" as const, where: "notes" };
      const kept = await object.keepRead(
        userId,
        runId,
        [`Code ${marker}`],
        check
      );
      await erase();
      // Any check of what the chat read finds it, here the chat opened.
      await object.firstPage(userId, null);
      const late = await object.keepRead(userId, runId, [marker], check);
      const trace = await runInDurableObject(object, (_instance, state) =>
        state.storage.kv.get("trace")
      );

      expect({ kept, late, trace }).toStrictEqual({
        kept: "open",
        late: "revoked",
        trace: undefined,
      });
    }
  );
});
