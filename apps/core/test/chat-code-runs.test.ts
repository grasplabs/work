import type { ChatMessage } from "@grasp-os/shared/chat";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { connectionRead } from "../src/agent-scope.ts";
import { withheldResult } from "../src/agent.ts";
import { addSource, eraseSource } from "../src/brain/index.ts";
import type { SourceReaders, SourceRef } from "../src/brain/index.ts";
import { endedRunsKept } from "../src/chat-code-runs.ts";
import { chatSession } from "../src/durable-objects.ts";
import {
  chatOf,
  conversationIn,
  personalChatsOf,
  restartObject,
  says,
  testRunOpening,
  transcriptIn,
} from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { followChat, openedChat } from "./chat-follow.ts";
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
    await chat.object.endTurnRun(chat.userId, ended, "wall_expired");
    // Revoked while open: refused as revoked, however it then ends.
    const revoked = await chat.open();
    await chat.object.revokeCodeRun(chat.userId, revoked);

    expect({
      first,
      afterEnd: await admitted(ended),
      afterRevoke: await admitted(revoked),
      unknownRun: await admitted(crypto.randomUUID()),
      ending: await chat.object
        .endTurnRun(chat.userId, revoked, "completed")
        .then(({ status }) => status),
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
    // Inside the object, one call of the test's: over its stub, each a
    // round trip of its own, they took up to two minutes on a busy runner.
    const late = await runInDurableObject(chat.object, async (instance) => {
      const ids: string[] = [];
      for (let run = 0; run < runs; run += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one run after another, as a turn's
        const id = await instance.openCodeRun(
          chat.userId,
          crypto.randomUUID(),
          testRunOpening
        );
        // oxlint-disable-next-line no-await-in-loop -- as above
        await instance.endTurnRun(chat.userId, id, "completed");
        ids.push(id);
      }
      // A late call of each: a closed lease kept answers its first as its
      // own (`first`); one forgotten answers as ended, unlogged.
      const calls = [];
      for (const id of ids) {
        // oxlint-disable-next-line no-await-in-loop -- one run after another
        calls.push(await instance.callFromCodeRun(chat.userId, id));
      }
      return calls;
    });

    expect({
      kept: late.filter(({ first }) => first).length,
      open: late.filter(({ call }) => call !== "ended").length,
      oldest: late[0],
      newest: late.at(-1),
    }).toStrictEqual({
      kept: endedRunsKept,
      open: 0,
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
      told: await chat.object.noteOutsideText(chat.userId, run, [
        { connectionId: "connection-1", told: "account" },
      ]),
      held: await chat.object.heldSourcesOf(),
    }).toStrictEqual({
      sources: "ended",
      reads: "ended",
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
      end: { status: "completed", readFrom: [told] },
      held: ["connection-1"],
      runOf: { turnId: turn, callId: "call_test" },
    });
  });

  it("holds future writes before handing over a web result without adding a connection", async () => {
    const chat = await chatFor();
    const run = await chat.open();
    await expect(chat.object.mustConfirmForOthers()).resolves.toBeFalsy();
    await chat.object.recordSources(chat.userId, run, [], ["web"]);
    await expect(chat.object.mustConfirmForOthers()).resolves.toBeTruthy();
    await expect(
      chat.object.endTurnRun(chat.userId, run, "completed")
    ).resolves.toStrictEqual({
      status: "completed",
      readFrom: [{ kind: "web" }],
    });
    await expect(chat.object.turnGuard(chat.userId)).resolves.toMatchObject({
      sources: [],
      withheld: [],
    });
    const next = await chat.open();
    await expect(chat.object.mustConfirmForOthers()).resolves.toBeTruthy();
    await chat.object.endTurnRun(chat.userId, next, "completed");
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
      // What a run shows reaches anyone only through a follow of the chat.
      follow: await followChat(chat.object, other).then((follow) =>
        "refused" in follow ? follow.refused : "followed"
      ),
    }).toStrictEqual({
      admit: "agent.chat_not_found",
      open: "agent.chat_not_found",
      follow: 404,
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
  const chats = await personalChatsOf(
    person.userId,
    says("Noted."),
    says("Thanks.")
  );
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
    JSON.stringify(await transcriptIn(object)).includes(marker);
  return { object, marker, held, erase, ask, userId: person.userId, ref };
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
      const { messages } = await openedChat(object, userId);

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
    "withdraws held App writes after erasure, blocks new holds until the next model check hides the erased read, and allows new holds after",
    slow,
    async () => {
      const { object, marker, erase, ask, userId, ref } = await recalled();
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
      // A bare readability check (`turnGuard`, e.g. from background compaction)
      // must NOT clear `#erasedUnseen` or `activeSources` before `withhold()`
      // actually commits the context edits.
      await object.turnGuard(userId);
      const stillUnseenAfterGuardOnly = await outcome(
        object.holdAppCall(userId, await heldWrite("Race"), now)
      );
      // Once the next turn commits `withhold()` + `markContextWithheld`, later
      // holds can proceed and remain confirmable (`holdReadable` checks active sources).
      await ask("Thanks.");
      const afterHold = await object.holdAppCall(
        userId,
        await heldWrite("Afresh"),
        now
      );
      const beforeReadable = await object.holdReadable(
        userId,
        `app:${before.id}`
      );
      const afterReadable = await object.holdReadable(
        userId,
        `app:${afterHold.id}`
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
        stillUnseenAfterGuardOnly,
        beforeReadable,
        afterReadable,
        waiting: waiting.map(({ request }) => request),
        withdrawn: withdrawn.map(({ detail }) => detail?.held),
      }).toStrictEqual({
        listed: [],
        stored: { status: "withdrawn", request: null, function: "" },
        unseen: "agent.erasure_unchecked",
        stillUnseenAfterGuardOnly: "agent.erasure_unchecked",
        beforeReadable: false,
        afterReadable: true,
        waiting: ["Afresh"],
        withdrawn: [before.id],
      });
    }
  );

  it("wakes legacy companyBrain chat DO facts cleanly without forcing privateRead", async () => {
    const { object, ref, userId } = await chatFor();
    await runInDurableObject(object, (_instance, state) => {
      state.storage.kv.put("chat", {
        personId: userId,
        via: "web",
        thread: null,
        companyBrain: true,
        privateRead: false,
      });
    });
    await restartObject(object);
    const reopened = await runInDurableObject(
      chatSession(env, ref),
      async (instance) => ({
        facts: conversationIn(instance).transcript.facts,
        privateRead: await conversationIn(instance).isPrivateRead(),
      })
    );
    expect(reopened).toStrictEqual({
      facts: {
        personId: userId,
        via: "web",
        thread: null,
        privateRead: false,
      },
      privateRead: false,
    });
  });

  it("pins earlier active sources onto a decided write run for withholding without polluting its readFrom", async () => {
    const { object, userId, open } = await chatFor();
    const connA = crypto.randomUUID();
    const connB = crypto.randomUUID();
    const readA = connectionRead(connA, "mail.search", null);
    const readB = connectionRead(connB, "mail.send", null);
    const run1 = await open();
    await object.recordSources(userId, run1, [connA], [readA]);
    await object.endTurnRun(userId, run1, "completed");

    const run2 = await open();
    const holdId = crypto.randomUUID();
    await expect(object.keepHeld(userId, run2, holdId, [readA])).resolves.toBe(
      "open"
    );

    const { readFrom, pinnedOnDecided } = await runInDurableObject(
      object,
      (instance) => {
        const { runs } = conversationIn(instance);
        const kept = runs.keepHeldAnswer(
          {
            id: holdId,
            turnId: crypto.randomUUID(),
            step: testRunOpening.toolCallId,
            runId: run2,
          },
          { connectionId: connB, action: "mail.send", read: readB }
        );
        const rows = runs
          .runSourceRows()
          .filter(({ runId }) => runId === kept.runId)
          .map(({ sourceId }) => sourceId)
          .toSorted();
        return { readFrom: kept.readFrom, pinnedOnDecided: rows };
      }
    );

    expect({ readFrom, pinnedOnDecided }).toStrictEqual({
      readFrom: [{ connectionId: connB, action: "mail.send" }],
      pinnedOnDecided: [readA, readB].toSorted(),
    });
  });
});
