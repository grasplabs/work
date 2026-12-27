import {
  brainOf,
  listPageMax,
  recallBudgetMax,
} from "@grasp-os/brain/contract";
import type {
  Brain,
  RepeatedSourcesRequest,
  SourceErasure,
} from "@grasp-os/brain/contract";
import { oversizedChatQuestion } from "@grasp-os/brain/skills";
import {
  actorOf,
  auditOutboxTakeMax,
  createAuditEvent,
} from "@grasp-os/shared/audit";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatId } from "@grasp-os/shared/ids";
import type { ChatAbout } from "@grasp-os/shared/subject";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { and, eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { putVectorsIn } from "../../../packages/brain/test/vectors-in.ts";
import { drainObjectOutbox } from "../src/audit/outbox.ts";
import { organizationId } from "../src/auth/membership-sql.ts";
import {
  handOverNotes,
  loneNotesPerDrain,
} from "../src/brain/handover-notes.ts";
import {
  addSource,
  eraseSource,
  readSourceVersionAs,
  recallAs,
  sourceKeyOf,
  workBrain,
} from "../src/brain/index.ts";
import type { Producers, SourceRef } from "../src/brain/index.ts";
import {
  chatSource,
  chatTurnSource,
  uploadSource,
} from "../src/brain/origins.ts";
import {
  endHandOversOf,
  producersOf,
  relayHandOvers,
} from "../src/brain/source-producers.ts";
import { personalWorkspaceId } from "../src/chat/rpc.ts";
import { chatTurnOf } from "../src/chat/source-keys.ts";
import { Workspace } from "../src/chat/workspace.ts";
import { drainAuditOutboxes } from "../src/clock/audit-drains.ts";
import { brainHandOvers, teamMembers, teams } from "../src/db/core/schema.ts";
import { inJurisdiction, workspace } from "../src/platform/durable-objects.ts";
import {
  askIn,
  codeStep,
  model,
  returnedOf,
  says,
  storedInChat,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { allEvents, loggedEvents } from "./audit-events.ts";
import { parkedWithKeys } from "./brain-worked.ts";
import { deletesOf, finishDeletesNow } from "./chat-deletes.ts";
import { chatIn } from "./contexts.ts";
import { mockIdp } from "./idp.ts";
import { objectIn } from "./loaded-object.ts";
import { fakeProvider } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { refusingNotes } from "./refused-notes.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";
import { setup } from "./teammate-review.ts";
import { conversationTurn } from "./teams-webhook.ts";

// A person's chat turns in the new Brain (GRA-1805), through the real
// path: a turn answered in their Workspace, noted from its audit event as
// the Workspace's outbox drains, relayed to the Brain's queue and handed
// over by a tick, as core's clock does; and a chat deleted through `/rpc`.
// From the threat model on the issue, each way it can fail:
//
// - A turn lands where anyone but its person reads it (threats 1, 2).
// - Anything but the person's own question is kept: what the agent ran or
//   read, or an answer, which can quote it (this turn's step, an earlier
//   turn's, the recall, whatever the prompt held) and would outlive it
//   being erased or the person losing it (threat 2; review rounds 1, 2).
// - A chat platform's chat is handed over (threat 3).
// - A deleted chat's turns stay, or come back with a hand-over that lands
//   after the delete (threat 6).
// - A delete whose erasure failed lets the chat go (threat 7).
// - A turn whose note keeps failing holds up its Workspace's other events
//   on their way to the log (GRA-1875).

const idp = mockIdp();

/** A word nothing else holds. */
const word = (): string => `w${crypto.randomUUID().replaceAll("-", "")}`;

/** The queue's clock across this file: only forward, as core's clock goes. */
const clock = { at: Date.now() };

/** A tick's time, past the last one's (and never before now). */
const later = (aheadMs = 0): Date => {
  clock.at = Math.max(clock.at + 1, Date.now()) + aheadMs;
  return new Date(clock.at);
};

/**
 * Where `value` holds a function, by path, its symbol keys too: what
 * would cross to a caller as a stub of the call that answered it.
 */
const functionsIn = (value: unknown, path = "read"): string[] => {
  if (typeof value === "function") {
    return [path];
  }
  if (typeof value !== "object" || value === null) {
    return [];
  }
  return Reflect.ownKeys(value).flatMap((key) =>
    functionsIn(Reflect.get(value, key), `${path}.${String(key)}`)
  );
};

/** Past any backoff a failed hand-over waits out (the queue's, a few hours at most). */
const pastBackoffMs = 6 * 60 * 60 * 1000;

/** Hands over what changed, as core's clock does, with `producers`. */
const handOverNow = async (
  producers: Producers = producersOf(env)
): Promise<void> => {
  await drainAuditOutboxes(env);
  await relayHandOvers(env);
  await workBrain(env, later(), producers);
};

/** The sources `personId` recalls for `question`, reading their own store or not. */
const recalled = async (
  personId: string,
  question: string,
  personal = true
): Promise<SourceRef[]> => {
  const { items } = await recallAs(env, personId, {
    question,
    budget: { tokens: recallBudgetMax },
    personal,
  });
  return items.map(({ source }) => source);
};

/** Hands over until `personId` recalls `question`, within a bound. */
const handedTo = async (
  personId: string,
  question: string
): Promise<SourceRef[]> =>
  await vi.waitFor(
    async () => {
      await handOverNow();
      const found = await recalled(personId, question);
      expect(found, "the turn was never handed over").not.toStrictEqual([]);
      return found;
    },
    { timeout: 15_000, interval: 200 }
  );

/**
 * Hands over until `personId` recalls a chat's turn for `question`: that
 * turn, whatever else holds its words or comes back by meaning first.
 */
const handedTurnOf = async (
  personId: string,
  question: string
): Promise<SourceRef> =>
  await vi.waitFor(
    async () => {
      await handOverNow();
      const found = await recalled(personId, question);
      const turn = found.find(({ producer }) => producer === "chat");
      if (turn === undefined) {
        throw new Error("The turn was never handed over");
      }
      return turn;
    },
    { timeout: 15_000, interval: 200 }
  );

/** The text kept of the one turn `personId` recalls for `question`, once handed over. */
const keptTextOf = async (
  personId: string,
  question: string
): Promise<string | undefined> => {
  const source = await handedTurnOf(personId, question);
  const kept = await readSourceVersionAs(env, personId, { source, version: 1 });
  return kept?.text;
};

/** The hand-over events recorded for source `id`, in order. */
const outcomesFor = async (id: string): Promise<string[]> => {
  const logged = await allEvents();
  return logged
    .filter(
      ({ action, target }) =>
        action.startsWith("brain.source.") && target?.id === id
    )
    .map(({ action }) => action);
};

/** How the hand-over of source `id` ended in the log: each event, with its reason. */
const endingsFor = async (id: string): Promise<string[]> => {
  const logged = await allEvents();
  return logged
    .filter(
      ({ action, target }) =>
        action.startsWith("brain.source.") &&
        action !== "brain.source.handover_started" &&
        target?.id === id
    )
    .map(({ action, detail }) =>
      typeof detail?.reason === "string" ? `${action}:${detail.reason}` : action
    );
};

/** The events noting `personId`'s turns for their Brain, of chat `chatId` if given. */
const notedEvents = async (personId: string, chatId = "") => {
  const logged = await allEvents();
  return logged.filter(
    ({ action, target }) =>
      // A chat app conversation's turns are noted as its own producer's.
      (action === "chat.turn_noted" || action === "chat.channel_turn_noted") &&
      target?.id.startsWith(`${personId}/${chatId}`) === true
  );
};

/** Strings in a fixed order, for comparing sets. */
const byText = (a: string, b: string): number => a.localeCompare(b);

/** The chats each of `refs` is a turn of, each once. */
const chatsOf = (refs: readonly { id: string }[]): string[] =>
  [...new Set(refs.flatMap(({ id }) => chatTurnOf(id)?.chatId ?? []))].toSorted(
    byText
  );

/** A store binding out of reach: every store it names throws. */
const outOfReach = (): never => {
  throw new Error("The Brain is out of reach");
};

/** A Workspace object's env, as the test reaches into it. */
const envOf = (instance: object): object => {
  const objectEnv: unknown = Reflect.get(objectIn(instance), "env");
  if (typeof objectEnv !== "object" || objectEnv === null) {
    throw new TypeError("The Workspace object has no env");
  }
  return objectEnv;
};

/**
 * The Workspace object's `BRAIN_STORE` swapped for one out of reach until
 * the returned function puts it back.
 */
const brainOutOfReach = async (
  stub: ReturnType<typeof workspace>
): Promise<() => Promise<void>> => {
  const real: unknown = await runInDurableObject(stub, (instance) => {
    const objectEnv = envOf(instance);
    const was: unknown = Reflect.get(objectEnv, "BRAIN_STORE");
    Reflect.set(objectEnv, "BRAIN_STORE", {
      getByName: outOfReach,
      jurisdiction: () => ({ getByName: outOfReach }),
    });
    return was;
  });
  return async () => {
    await runInDurableObject(stub, (instance) => {
      Reflect.set(envOf(instance), "BRAIN_STORE", real);
    });
  };
};

/**
 * The Workspace object's audit log out of reach, so its outbox keeps what
 * it notes, until the returned function puts it back.
 */
const auditLogOutOfReach = async (
  stub: ReturnType<typeof workspace>
): Promise<() => Promise<void>> => {
  const real: unknown = await runInDurableObject(stub, (instance) => {
    const objectEnv = envOf(instance);
    const was: unknown = Reflect.get(objectEnv, "AUDIT_LOG");
    Reflect.set(objectEnv, "AUDIT_LOG", {
      getByName: outOfReach,
      jurisdiction: () => ({ getByName: outOfReach }),
    });
    return was;
  });
  return async () => {
    await runInDurableObject(stub, (instance) => {
      Reflect.set(envOf(instance), "AUDIT_LOG", real);
    });
  };
};

/** How many audit events the Workspace object's outbox still holds. */
const outboxLeft = async (stub: ReturnType<typeof workspace>) =>
  await runInDurableObject(stub, (_, state) => {
    const [row] = state.storage.sql
      .exec<{ count: number }>("SELECT count(*) AS count FROM audit_outbox")
      .toArray();
    return row?.count ?? 0;
  });

/** The hand-overs still open whose source names `personId`, by their ids. */
const openFor = async (personId: string): Promise<string[]> => {
  const rows = await drizzle(env.DB)
    .select({ sourceId: brainHandOvers.sourceId })
    .from(brainHandOvers)
    .where(
      and(
        eq(brainHandOvers.producer, "chat"),
        like(brainHandOvers.sourceId, `${personId}/%`)
      )
    );
  return rows.map(({ sourceId }) => sourceId);
};

/**
 * `count` questions of `personId`'s chat `chatId` noted, as their outbox's
 * drain notes them, none handed over yet: their sources' ids.
 */
const notedFor = async (
  personId: string,
  chatId: string,
  count: number
): Promise<string[]> => {
  const ids = Array.from(
    { length: count },
    (_, index) => `${personId}/${chatId}/${index + 1}`
  );
  const held = await handOverNotes(env, loneNotesPerDrain).required(
    ids.map((id) => ({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      source: "core",
      actor: { type: "system" },
      action: "chat.turn_noted",
      target: { type: "chat_turn", id },
      provenance: [],
      detail: {},
    }))
  );
  expect(held.ids, "the notes were refused").toStrictEqual([]);
  return ids;
};

/** Each distinct list of hand-over events with reasons the sources `ids` have, as JSON. */
const endingsOfAll = async (ids: readonly string[]): Promise<string[]> => {
  const logged = await allEvents();
  const endings = new Set(
    ids.map((id) =>
      JSON.stringify(
        logged
          .filter(
            ({ action, target }) =>
              action.startsWith("brain.source.") && target?.id === id
          )
          .map(({ action, detail }) => `${action}:${String(detail?.reason)}`)
      )
    )
  );
  return [...endings];
};

/**
 * `real`, whose next batch writes its first `statements` and then fails,
 * as a database failing part-way through: each later batch as `real`.
 */
const failsAfter = (real: D1Database, statements: number): D1Database => {
  let failed = false;
  return {
    prepare: (query) => real.prepare(query),
    batch: async <T>(list: D1PreparedStatement[]) => {
      if (failed) {
        return await real.batch<T>(list);
      }
      failed = true;
      await real.batch(list.slice(0, statements));
      throw new Error("D1 failed part-way");
    },
    exec: async (query) => await real.exec(query),
    // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
    dump: async () => await real.dump(),
    withSession: (constraint) => real.withSession(constraint),
  };
};

/**
 * The Workspace object's connect, which a delete asks to decline the
 * chat's held actions right after the Brain's part, failing until the
 * returned function puts it back.
 */
const connectOutOfReach = async (
  stub: ReturnType<typeof workspace>
): Promise<() => Promise<void>> => {
  const real: unknown = await runInDurableObject(stub, (instance) => {
    const objectEnv = envOf(instance);
    const was: unknown = Reflect.get(objectEnv, "CONNECT");
    Reflect.set(objectEnv, "CONNECT", {
      declineChatActions: async () => {
        await Promise.resolve();
        throw new Error("Connect is out of reach");
      },
    });
    return was;
  });
  return async () => {
    await runInDurableObject(stub, (instance) => {
      Reflect.set(envOf(instance), "CONNECT", real);
    });
  };
};

/** Whether `value` is the Brain stores' namespace, as an object's env binds it. */
const isNamespace = (value: unknown): value is Env["BRAIN_STORE"] =>
  typeof value === "object" && value !== null && "getByName" in value;

/** Where a held erase keeps its gate, on the Workspace object. */
const gateKey = Symbol("brain erase gate");

/** A held erase's gate, made inside the object it holds. */
interface Gate {
  reached: boolean;
  end: PromiseWithResolvers<"fail" | "go">;
}

/** The gate `holdBrainErase` put on `instance`. */
const gateOf = (instance: object): Gate => {
  const gate: unknown = Reflect.get(objectIn(instance), gateKey);
  if (typeof gate !== "object" || gate === null || !("end" in gate)) {
    throw new TypeError("No erase is held");
  }
  // SAFETY: only `holdBrainErase` sets it, as a `Gate`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return gate as Gate;
};

/**
 * The Workspace object's Brain stores with their `eraseSource` held until
 * `end` says whether it fails or goes ahead. The gate is made and opened
 * inside the object: what an object awaits must be its own.
 */
const holdBrainErase = async (stub: ReturnType<typeof workspace>) => {
  // The object's own env replaced, not changed: the test Worker's env,
  // which the clock's relay in the test uses, stays as it was.
  const before = await runInDurableObject(stub, (instance) => {
    const objectEnv = envOf(instance);
    const real: unknown = Reflect.get(objectEnv, "BRAIN_STORE");
    if (!isNamespace(real)) {
      throw new TypeError("The Workspace object has no Brain store");
    }
    const gate: Gate = {
      reached: false,
      end: Promise.withResolvers<"fail" | "go">(),
    };
    Reflect.set(objectIn(instance), gateKey, gate);
    const held = (store: Brain) => ({
      repeatedSources: async (request: RepeatedSourcesRequest) =>
        await store.repeatedSources(request),
      eraseSource: async (request: SourceErasure) => {
        gate.reached = true;
        if ((await gate.end.promise) === "fail") {
          throw new Error("The Brain is out of reach");
        }
        await store.eraseSource(request);
      },
    });
    Reflect.set(objectIn(instance), "env", {
      ...objectEnv,
      BRAIN_STORE: {
        getByName: (name: string) => held(real.getByName(name)),
        jurisdiction: (where: DurableObjectJurisdiction) => ({
          getByName: (name: string) =>
            held(real.jurisdiction(where).getByName(name)),
        }),
      },
    });
    return objectEnv;
  });
  return {
    reached: async () => {
      await vi.waitFor(
        async () => {
          await expect(
            runInDurableObject(stub, (instance) => gateOf(instance).reached)
          ).resolves.toBeTruthy();
        },
        { timeout: 10_000, interval: 20 }
      );
    },
    end: async (how: "fail" | "go") => {
      await runInDurableObject(stub, (instance) => {
        gateOf(instance).end.resolve(how);
      });
    },
    putBack: async () => {
      await runInDurableObject(stub, (instance) => {
        Reflect.set(objectIn(instance), "env", before);
      });
    },
  };
};

/** A member with a chat of their own in Grasp's app, answered by `replies`. */
const chatter = async (...replies: ProviderReply[]) => {
  const person = await signedInApi(idp, "user");
  const stub = workspace(env, personalWorkspaceId(person.userId));
  await fakeProvider(...replies);
  const made = await startedChat(person, "Questions");
  const chatId: ChatId = chatIdSchema.parse(made.id);
  const ask = async (text: string) =>
    await askIn(stub, chatId, { text, model });
  return { person, stub, chatId, ask };
};

/** The passages a recall told the model, with whom each was asked of. */
const askedSchema = z.object({
  evidence: z.array(
    z.object({ text: z.string(), askedOf: z.string().optional() })
  ),
});

/** That the recall before a question and the search alike name `soul` for the one asked of a Soul, and nobody for the other. */
const bothName = (soul: string) =>
  Array.from({ length: 2 }, () => [[soul], ["nobody named"]]);

describe("a person's chat turn", () => {
  it("is kept in their own store alone: recalled by them in their own chat, by nobody else, and never from the shared store", async () => {
    const marker = word();
    const { person, chatId, ask } = await chatter(says("It is noted."));
    const ben = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");

    await ask(`Is the codename ${marker}?`);
    const source = await handedTurnOf(person.userId, marker);

    const turn = chatTurnOf(source.id);
    expect({
      source: { ...turn, answerId: undefined },
      ben: await recalled(ben.userId, marker),
      admin: await recalled(admin.userId, marker),
      theirsOutsideTheirChat: await recalled(person.userId, marker, false),
      shared: await brainOf(inJurisdiction(env, env.BRAIN_STORE)).keyState(
        `chat:${source.id}`
      ),
    }).toStrictEqual({
      source: {
        personId: person.userId,
        chatId,
        answerId: undefined,
      },
      ben: [],
      admin: [],
      theirsOutsideTheirChat: [],
      shared: "free",
    });
  });

  // An answer can quote anything its prompt held, so none is kept
  // (GRA-1855 brings answers back); nor is the event any of the words.
  it("tells whom it was asked of wherever it is recalled: a Soul by the name it has now, one that is gone as out of reach, and Stephen by naming none", async () => {
    const marker = word();
    const person = await signedInApi(idp, "user");
    const { teammates } = person.api;
    const stub = workspace(env, personalWorkspaceId(person.userId));
    const soul = async (name: string) =>
      await teammates.create({ ...setup, name, key: crypto.randomUUID() });
    const walker = await soul("Walker");
    const scout = await soul("Scout");
    /** Asks `text` in a new chat, with Soul `teammateId` where given, answered by `replies`. */
    const asked = async (
      text: string,
      replies: ProviderReply[],
      teammateId?: string
    ) => {
      await fakeProvider(...replies);
      const id = crypto.randomUUID();
      const about: ChatAbout | undefined =
        teammateId === undefined
          ? undefined
          : { kind: "teammate", id: teammateId };
      await stub.startChat(id, person.userId, {
        key: crypto.randomUUID(),
        title: "Questions",
        about,
        by: actorOf({ userId: person.userId, staff: false }),
      });
      await askIn(stub, id, { text, model, about });
      return id;
    };
    /** Whom each question kept was asked of, as Scout's recall and its own search tell its model. */
    const told = async () => {
      const id = await asked(
        `Which depot is ${marker}? Tell me what the notes say.`,
        [
          toolStep("searchBrain", { question: `depot ${marker}` }),
          says("Read."),
        ],
        scout.teammateId
      );
      const results = [
        ...(await toolResults(stub, id, { recalls: true })),
        ...(await toolResults(stub, id)),
      ];
      return results.map(({ text }) => {
        const { evidence } = askedSchema.parse(returnedOf(text));
        return ["Count", "Open"].map((question) =>
          evidence.flatMap((passage) =>
            passage.text.startsWith(question)
              ? [passage.askedOf ?? "nobody named"]
              : []
          )
        );
      });
    };
    await asked(
      `Count depot ${marker} every weekday.`,
      [says("Noted.")],
      walker.teammateId
    );
    await asked(`Open depot ${marker} on Monday.`, [says("Noted.")]);
    await vi.waitFor(
      async () => {
        await handOverNow();
        await expect(recalled(person.userId, marker)).resolves.toHaveLength(2);
      },
      { timeout: 15_000, interval: 200 }
    );

    const named = await told();
    const renamed = await teammates.update({
      teammateId: walker.teammateId,
      generation: walker.generation,
      profile: {
        name: "Wendy",
        role: setup.role,
        hue: setup.hue,
        shape: setup.shape,
        variant: setup.variant,
        outsideMail: setup.outsideMail,
      },
    });
    const after = await told();
    await teammates.erase({
      teammateId: walker.teammateId,
      generation: renamed.generation,
    });
    const gone = await told();

    expect({ named, after, gone }).toStrictEqual({
      named: bothName("Walker"),
      after: bothName("Wendy"),
      gone: bothName("a Soul they can't reach now"),
    });
  }, 60_000);

  it("holds what was asked, never what was answered, and its event holds neither", async () => {
    const marker = word();
    const answered = word();
    const { person, chatId, ask } = await chatter(says(`Plainly ${answered}.`));

    await ask(`Say it for ${marker}?`);

    await expect(keptTextOf(person.userId, marker)).resolves.toBe(
      `Say it for ${marker}?`
    );
    await expect(recalled(person.userId, answered)).resolves.toStrictEqual([]);
    expect(
      JSON.stringify(await notedEvents(person.userId, chatId))
    ).not.toMatch(new RegExp(marker, "u"));
  });

  // The reviewer's probe A1 (round 2): an earlier turn's step, quoted by
  // a later turn that ran none.
  it("keeps nothing of what an earlier turn's step read, when a later turn quotes it", async () => {
    const secret = word();
    const topic = word();
    const { person, ask } = await chatter(
      codeStep(
        `console.log(${JSON.stringify(secret)}); return ${JSON.stringify(secret)};`
      ),
      says("Done."),
      says(`As the step showed: ${secret}.`)
    );

    await ask(`Run it for ${topic}?`);
    await ask(`And ${topic} again?`);
    await vi.waitFor(
      async () => {
        await handOverNow();
        await expect(recalled(person.userId, topic)).resolves.toHaveLength(2);
      },
      { timeout: 15_000, interval: 200 }
    );

    await expect(recalled(person.userId, secret)).resolves.toStrictEqual([]);
  });

  // The reviewer's probe C (round 2): two questions before one answer,
  // a step between them.
  it("keeps only the last question before an answer, never the answer or a step between", async () => {
    const secret = word();
    const { person, stub, chatId } = await chatter();
    const usage = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    const by = { api: "x", provider: "x", model: "x", usage };
    const rows = [
      {
        role: "user",
        content: [{ type: "text", text: "First?" }],
        timestamp: 1,
      },
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "c1", name: "codemode", arguments: {} },
        ],
        ...by,
        stopReason: "toolUse",
        timestamp: 2,
      },
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "codemode",
        content: [{ type: "text", text: secret }],
        isError: false,
        timestamp: 3,
      },
      {
        role: "user",
        content: [{ type: "text", text: "Second?" }],
        timestamp: 4,
      },
      {
        role: "assistant",
        content: [{ type: "text", text: `It said ${secret}.` }],
        ...by,
        stopReason: "stop",
        timestamp: 5,
      },
    ];

    const ids = await storedInChat(
      stub,
      chatId,
      person.userId,
      rows.map((message) => ({ message }))
    );
    const kept = await stub.turnForBrain(
      chatId,
      person.userId,
      ids.at(-1) ?? 0
    );

    expect(kept).toStrictEqual({ kind: "question", question: "Second?" });
  });

  // Read for the clock's hand-over: an answer that held the chat object's
  // call kept the Workspace's call open, and with it the clock's alarm,
  // until the clock's object restarted (staging, December 2026).
  it("is read for the Brain as data alone, holding nothing of the call to its chat's object", async () => {
    const { person, stub, chatId } = await chatter();
    const ids = await storedInChat(stub, chatId, person.userId, [
      {
        message: {
          role: "user",
          content: [{ type: "text", text: "What is due?" }],
          timestamp: 1,
        },
      },
      {
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Nothing." }],
          api: "x",
          provider: "x",
          model: "x",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          },
          stopReason: "stop",
          timestamp: 2,
        },
      },
    ]);

    // What the Workspace hands its caller, as it hands it: a function
    // anywhere in it, its symbol keys too, would cross as a stub of the
    // Workspace's call and hold that call open until the caller let go.
    const read = await runInDurableObject(stub, async (instance) => {
      const object = objectIn(instance);
      if (!(object instanceof Workspace)) {
        throw new TypeError("Not a Workspace");
      }
      return await object.turnForBrain(chatId, person.userId, ids.at(-1) ?? 0);
    });

    expect({ read, held: functionsIn(read) }).toStrictEqual({
      read: { kind: "question", question: "What is due?" },
      held: [],
    });
  });

  // The reviewer's probe (round 1): what the recall before the question
  // found, quoted in the answer, never outlives its source's erasure or
  // the person leaving the team that could read it.
  it("keeps nothing of a team's source the recall found, once it is erased and the person left the team", async () => {
    const topic = word();
    const marker = word();
    const person = await signedInApi(idp, "user");
    const stub = workspace(env, personalWorkspaceId(person.userId));
    const made = await chatIn(stub, "Questions", person.userId);
    const teamId = crypto.randomUUID();
    const db = drizzle(env.DB);
    await db.insert(teams).values({
      id: teamId,
      name: `Team ${teamId}`,
      organizationId,
      createdAt: new Date(),
    });
    await db.insert(teamMembers).values({
      id: crypto.randomUUID(),
      teamId,
      userId: person.userId,
      createdAt: new Date(),
    });
    const upload = uploadSource(crypto.randomUUID());
    const readers = { kind: "team", teamId } as const;
    await addSource(env, {
      source: upload,
      change: "1",
      text: `Board minutes on ${topic}: the board decided ${marker}.`,
      readers,
    });
    await fakeProvider(says(`On ${topic} the board decided ${marker}.`));

    await askIn(stub, made.id, { text: `What about ${topic}?`, model });
    await expect(keptTextOf(person.userId, topic)).resolves.toBe(
      `What about ${topic}?`
    );
    await eraseSource(env, { source: upload, readers, reason: "deleted" });
    await db
      .delete(teamMembers)
      .where(
        and(
          eq(teamMembers.teamId, teamId),
          eq(teamMembers.userId, person.userId)
        )
      );

    await expect(recalled(person.userId, marker)).resolves.toStrictEqual([]);
  });

  it("is handed over from their direct message on a chat app as from their chat in Grasp, and never from a thread others share", async () => {
    const marker = word();
    const { person, chatId, ask } = await chatter(
      says(`Direct ${marker}.`),
      says(`Shared ${marker}.`),
      says(`Asked ${marker}.`)
    );
    // Their direct message is their own chat (GRA-1821); a thread others
    // share is not, though its roster holds them alone.
    const direct = await conversationTurn(person.userId, `Direct ${marker}?`, {
      kind: "direct",
    });
    await conversationTurn(person.userId, `Shared ${marker}?`, {
      kind: "group",
      audience: { members: [person.userId], outsiders: false },
    });
    // A turn of their own chat after them, handed over as ever.
    await ask(`Asked ${marker}?`);
    const both = [direct.chatId, chatId].toSorted(byText);
    // Recalled by them from their own store, each once handed over.
    const found = await vi.waitFor(
      async () => {
        await handOverNow();
        const recalledNow = chatsOf(await recalled(person.userId, marker));
        expect(recalledNow, "a turn was never handed over").toStrictEqual(both);
        return recalledNow;
      },
      { timeout: 15_000, interval: 200 }
    );
    const kept = await notedEvents(person.userId);

    expect({
      found,
      noted: chatsOf(kept.flatMap(({ target }) => target ?? [])),
    }).toStrictEqual({ found: both, noted: both });
  });
});

// A request must never cross owners, count a channel, an old version or
// a duplicate, or let a stale click act on different or deleted evidence.
describe("repeated private requests", () => {
  it("counts distinct chats for the owner and dismisses only the evidence shown", async () => {
    const { person, stub, chatId, ask } = await chatter(
      says("One."),
      says("Two.")
    );
    const request = `Summarize this week's orders for ${word()}.`;
    const mine = person.api.brainMemories;
    await ask(request);
    const made = await startedChat(person, "Second");
    const second = chatIdSchema.parse(made.id);
    await askIn(stub, second, { text: request, model });
    const first = await vi.waitFor(
      async () => {
        await handOverNow();
        const shown = await mine.repeatedRequest();
        if (shown === null) {
          throw new Error("Waiting for both questions");
        }
        return shown;
      },
      { timeout: 15_000, interval: 200 }
    );
    const admin = await signedInApi(idp, "admin");
    const other = await signedInApi(idp, "user");
    await admin.api.brainMemories.dismissRequest(first.key);
    expect({
      shown: first,
      other: await other.api.brainMemories.repeatedRequest(),
      admin: await admin.api.brainMemories.repeatedRequest(),
      explored: await admin.api.brainMemories.exploreRequest(first.key),
    }).toStrictEqual({
      shown: { key: first.key, opening: request, chats: 2 },
      other: null,
      admin: null,
      explored: null,
    });
    expect([chatId, second]).toContain(await mine.exploreRequest(first.key));
    await mine.dismissRequest(first.key);
    const dismissed = await mine.repeatedRequest();
    const explored = await mine.exploreRequest(first.key);

    const add = async (id: string) =>
      await addSource(env, {
        source: chatTurnSource(person.userId, id, 100),
        group: chatSource(person.userId, id),
        change: "answer",
        text: request,
        readers: { kind: "owner", personId: person.userId },
      });
    await add(second);
    const duplicate = await mine.repeatedRequest();
    const third = await startedChat(person, "Third");
    await add(third.id);
    await mine.dismissRequest(first.key);
    const next = await mine.repeatedRequest();
    expect({ dismissed, explored, duplicate, next }).toMatchObject({
      dismissed: null,
      explored: null,
      duplicate: null,
      next: { opening: request, chats: 3 },
    });

    const held = await holdBrainErase(stub);
    const deleting = person.api.chats.remove(third.id);
    await held.reached();
    try {
      expect({
        explored: await mine.exploreRequest(next?.key ?? ""),
        shown: await mine.repeatedRequest(),
      }).toStrictEqual({ explored: null, shown: null });
    } finally {
      await held.end("go");
      await deleting;
      await held.putBack();
    }
    await expect(mine.repeatedRequest()).resolves.toBeNull();
  });

  it("offers a paraphrased request across live chats and ignores the hand-over placeholder", async () => {
    const person = await signedInApi(idp, "user");
    const mine = person.api.brainMemories;
    const store = inJurisdiction(env, env.BRAIN_STORE).getByName(
      `person:${person.userId}`
    );
    const ask = async (text: string) => {
      const chat = await startedChat(person, "Orders");
      const { source, version } = await addSource(env, {
        source: chatTurnSource(person.userId, chat.id, 1),
        group: chatSource(person.userId, chat.id),
        change: "answer",
        text,
        readers: { kind: "owner", personId: person.userId },
      });
      await putVectorsIn(store, {
        model: { name: "orders@1", centre: [0, 0] },
        vectors: [
          {
            chunk: { source: sourceKeyOf(source), version, position: 0 },
            vector: [1, 0],
          },
        ],
      });
      return chat.id;
    };
    const refunds = "What is our refund policy for EU customers?";
    const policy = "How do EU customer refunds work?";
    const first = await ask(refunds);
    await ask(oversizedChatQuestion);
    await expect(mine.repeatedRequest()).resolves.toBeNull();
    const second = await ask(policy);
    const shown = await mine.repeatedRequest();
    expect(shown?.chats).toBe(2);
    expect([refunds, policy]).toContain(shown?.opening);
    expect([first, second]).toContain(
      await mine.exploreRequest(shown?.key ?? "")
    );
  });

  it("matches the full current question only across private web chats", async () => {
    const person = await signedInApi(idp, "user");
    const first = await startedChat(person, "First");
    const second = await startedChat(person, "Second");
    const mine = person.api.brainMemories;
    const add = async (
      id: string,
      answer: number,
      text: string,
      producer: "chat" | "channel" = "chat"
    ) =>
      await addSource(env, {
        source: chatTurnSource(person.userId, id, answer, producer),
        group: chatSource(person.userId, id, producer),
        change: crypto.randomUUID(),
        text,
        readers: { kind: "owner", personId: person.userId },
      });
    const opening = "Compare these monthly invoices ".repeat(9);
    const request = `${opening}for April.`;
    await add(first.id, 1, request);
    await add(first.id, 2, request);
    await add(second.id, 1, request, "channel");
    await add(second.id, 2, `${opening}for May.`);
    await add(first.id, 3, "Yes, thanks!");
    await add(second.id, 3, "Yes, thanks!");
    await add(first.id, 4, oversizedChatQuestion);
    await add(second.id, 4, oversizedChatQuestion);
    await expect(mine.repeatedRequest()).resolves.toBeNull();
    // A higher-ranked request spans two pages but its chats are missing
    // from the Workspace. Continue to the live request behind it.
    for (let id = 0; id <= listPageMax; id += 1) {
      // oxlint-disable-next-line no-await-in-loop -- add one private turn per missing chat
      await add(`missing-${id}`, 1, "Compare last quarter's dispatches.");
    }
    await add(second.id, 2, request);
    const shown = await mine.repeatedRequest();
    expect(shown).toMatchObject({ chats: 2 });
    await add(second.id, 2, `${opening}for June.`);
    await expect(mine.exploreRequest(shown?.key ?? "")).resolves.toBeNull();
    await expect(mine.repeatedRequest()).resolves.toBeNull();
  });
});

describe("a deleted chat", () => {
  it("takes every turn with it from its person's store, and refuses a turn handed over again after", async () => {
    const marker = word();
    const { person, chatId, ask } = await chatter(says("One."), says("Two."));
    await ask(`One ${marker}?`);
    await ask(`Two ${marker}?`);
    await vi.waitFor(
      async () => {
        await handOverNow();
        await expect(recalled(person.userId, marker)).resolves.toHaveLength(2);
      },
      { timeout: 15_000, interval: 200 }
    );
    const [event] = await notedEvents(person.userId, chatId);
    const turn = chatTurnOf(event?.target?.id ?? "");

    await person.api.chats.remove(chatId);
    // The turn noted again, as a drain cut short notes it.
    const held = await handOverNotes(env, loneNotesPerDrain).required(
      event === undefined ? [] : [event]
    );
    expect(held.ids, "the note was refused").toStrictEqual([]);
    await handOverNow();

    await expect(recalled(person.userId, marker)).resolves.toStrictEqual([]);
    // The note made again ends in why it is not kept.
    await expect(endingsFor(event?.target?.id ?? "")).resolves.toStrictEqual([
      "brain.source.handed_over",
      "brain.source.handover_skipped:deleted",
    ]);
    // Added after the delete by any path, it is refused for good.
    await expect(
      outcome(
        addSource(env, {
          source: { producer: "chat", id: event?.target?.id ?? "" },
          change: "answer",
          text: `Late ${marker}.`,
          readers: { kind: "owner", personId: person.userId },
          group: chatSource(person.userId, turn?.chatId ?? chatId),
        })
      )
    ).resolves.toBe("brain.source_erased");
  });

  it("refuses a turn read before its chat was deleted and added after", async () => {
    const marker = word();
    const { person, chatId, ask } = await chatter(says("Raced."));
    await ask(`Race ${marker}?`);
    await vi.waitFor(
      async () => {
        await expect(notedEvents(person.userId, chatId)).resolves.toHaveLength(
          1
        );
      },
      { timeout: 15_000, interval: 200 }
    );
    const core = producersOf(env);
    // The chat is deleted after its turn was read, before it is added.
    const racing: Producers = {
      attempt: async (sources) => {
        const page = await core.attempt(sources);
        if (sources.some(({ producer }) => producer === "chat")) {
          await person.api.chats.remove(chatId);
        }
        return page;
      },
    };

    await handOverNow(racing);

    const [event] = await notedEvents(person.userId, chatId);
    await expect(outcomesFor(event?.target?.id ?? "")).resolves.toStrictEqual([
      "brain.source.handover_started",
      "brain.source.handover_refused",
    ]);
    await expect(recalled(person.userId, marker)).resolves.toStrictEqual([]);
  });

  it("is gone at once when its turns can't be erased from the Brain yet, takes no question, and finishes by itself once they can", async () => {
    const marker = word();
    const { person, stub, chatId, ask } = await chatter(says("Kept."));
    await ask(`Keep ${marker}?`);
    await handedTo(person.userId, marker);
    const putBack = await brainOutOfReach(stub);

    const deleted = await outcome(person.api.chats.remove(chatId));
    const listed = await person.api.chats.list();
    const again = await outcome(ask(`Again ${marker}?`));
    const failing = await deletesOf(stub);
    await putBack();
    await finishDeletesNow(stub);

    expect({
      deleted,
      listed,
      again,
      failing,
      deletes: await deletesOf(stub),
      after: await recalled(person.userId, marker),
    }).toStrictEqual({
      deleted: "ok",
      listed: [],
      again: "agent.chat_not_found",
      failing: [{ chatId, attempts: 1 }],
      deletes: [],
      after: [],
    });
  });

  // A hand-over that meets the chat while its
  // deletion is under way is tried again, never recorded as deleted: it
  // ends as the deletion does, exactly once, the deletion finishing by
  // itself when its first try failed.
  it.each([
    {
      ending: "fail" as const,
      expected: {
        deleted: "ok",
        ended: ["brain.source.handover_skipped:deleted"],
        found: 0,
      },
    },
    {
      ending: "go" as const,
      expected: {
        deleted: "ok",
        ended: ["brain.source.handover_skipped:deleted"],
        found: 0,
      },
    },
  ])(
    "hands a question over that met its chat being deleted as the deletion ends ($ending)",
    async ({ ending, expected }) => {
      const marker = word();
      const { person, stub, chatId, ask } = await chatter(says("Noted."));
      await ask(`Hold ${marker}?`);
      await vi.waitFor(
        async () => {
          await expect(
            notedEvents(person.userId, chatId)
          ).resolves.toHaveLength(1);
        },
        { timeout: 15_000, interval: 200 }
      );
      const held = await holdBrainErase(stub);
      const deleting = outcome(person.api.chats.remove(chatId));
      await held.reached();

      await handOverNow();
      await held.end(ending);
      const deleted = await deleting;
      await held.putBack();
      await finishDeletesNow(stub);
      await drainAuditOutboxes(env);
      await workBrain(env, later(pastBackoffMs), producersOf(env));

      const [noted] = await notedEvents(person.userId, chatId);
      const found = await recalled(person.userId, marker);
      expect({
        deleted,
        ended: await endingsFor(noted?.target?.id ?? ""),
        found: found.length,
      }).toStrictEqual(expected);
    }
  );

  // The mirror (review round 3): the Brain's part done, a later step
  // failing. The chat is gone at once and takes no question; the alarm
  // finishes the deletion once the step works, with no second delete.
  it("is gone at once when a step after the Brain's erasure fails, takes no question, and finishes by itself once the step works", async () => {
    const marker = word();
    const { person, stub, chatId, ask } = await chatter(says("Kept."));
    await ask(`Keep ${marker}?`);
    await handedTo(person.userId, marker);
    const putBack = await connectOutOfReach(stub);

    const deleted = await outcome(person.api.chats.remove(chatId));
    const again = await outcome(ask(`Again ${marker}?`));
    const failing = await deletesOf(stub);
    await putBack();
    await finishDeletesNow(stub);

    expect({
      deleted,
      again,
      failing,
      deletes: await deletesOf(stub),
      found: await recalled(person.userId, marker),
      listed: await person.api.chats.list(),
    }).toStrictEqual({
      deleted: "ok",
      again: "agent.chat_not_found",
      failing: [{ chatId, attempts: 1 }],
      deletes: [],
      found: [],
      listed: [],
    });
  });

  it("notes every question of a chat whose outbox the log couldn't take for a while, however many at once", async () => {
    const marker = word();
    const asked = 27;
    const { person, stub, chatId, ask } = await chatter(
      ...Array.from({ length: asked }, () => says("Noted."))
    );
    const putBack = await auditLogOutOfReach(stub);
    for (let turn = 1; turn < asked; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after the other
      await ask(`Turn ${turn} ${marker}?`);
    }
    const held = await outboxLeft(stub);
    await putBack();
    // The next turn's drain takes them all at once.
    await ask(`Turn ${asked} ${marker}?`);
    await vi.waitFor(
      async () => {
        await expect(outboxLeft(stub)).resolves.toBe(0);
      },
      { timeout: 15_000, interval: 200 }
    );
    const noted = await notedEvents(person.userId, chatId);
    const open = await openFor(person.userId);

    expect({
      heldAtLeast: held >= asked - 1,
      noted: noted.length,
      open: open.length,
    }).toStrictEqual({ heldAtLeast: true, noted: asked, open: asked });
  });

  it("ends a question's hand-over the queue parked as erased when its person is erased, so no noting keeps their id", async () => {
    const marker = word();
    const { person, chatId, ask } = await chatter(says("Parked."));
    const admin = await signedInApi(idp, "admin");
    await ask(`Park ${marker}?`);
    await vi.waitFor(
      async () => {
        await expect(notedEvents(person.userId, chatId)).resolves.toHaveLength(
          1
        );
      },
      { timeout: 15_000, interval: 200 }
    );
    // The Brain's queue fails it until it parks it (5 attempts, its
    // backoff waited out each time).
    const failing: Producers = {
      attempt: async () => {
        await Promise.resolve();
        throw new Error("Core is out of reach");
      },
    };
    await handOverNow(failing);
    for (let attempt = 1; attempt < 5; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick after the other
      await workBrain(env, later(10 * 60_000), failing);
    }
    const [noted] = await notedEvents(person.userId, chatId);
    const key = `chat:${noted?.target?.id ?? ""}`;
    const overview = await brainOf(
      inJurisdiction(env, env.BRAIN_STORE)
    ).workOverview();
    const parked = await parkedWithKeys(overview);
    const wasParked = parked.some(
      (item) => item.kind === "source.handover" && item.key === key
    );
    const openBefore = await openFor(person.userId);

    await admin.api.members.remove(person.userId);
    const erased = await admin.api.members.erase(
      person.userId,
      String(person.person.name)
    );
    await handOverNow();

    expect({
      wasParked,
      openBefore: openBefore.length,
      completed: typeof erased.completedAt,
      open: await openFor(person.userId),
      ended: await endingsFor(noted?.target?.id ?? ""),
    }).toStrictEqual({
      wasParked: true,
      openBefore: 1,
      completed: "string",
      open: [],
      ended: ["brain.source.handover_refused:erased"],
    });
  });

  it("ends every hand-over still open of a person with hundreds of them in one erasure step, each in exactly one outcome", async () => {
    const { person, chatId } = await chatter();
    const admin = await signedInApi(idp, "admin");
    const ids = await notedFor(person.userId, chatId, 300);
    const openBefore = await openFor(person.userId);

    await admin.api.members.remove(person.userId);
    const erased = await admin.api.members.erase(
      person.userId,
      String(person.person.name)
    );

    expect({
      openBefore: openBefore.length,
      completed: typeof erased.completedAt,
      open: await openFor(person.userId),
      endings: await endingsOfAll(ids),
    }).toStrictEqual({
      openBefore: ids.length,
      completed: "string",
      open: [],
      endings: [JSON.stringify(["brain.source.handover_refused:erased"])],
    });
  });

  it("ends each of a person's hand-overs once when ending them failed part-way and is tried again", async () => {
    const { person, chatId } = await chatter();
    const admin = await signedInApi(idp, "admin");
    const ids = await notedFor(person.userId, chatId, 300);
    // The first 100 ended (their outcome and end, pair by pair), then the
    // database fails the rest.
    await expect(
      endHandOversOf({ ...env, DB: failsAfter(env.DB, 2 * 100) }, person.userId)
    ).rejects.toThrow("D1 failed part-way");
    const left = await openFor(person.userId);

    // The erasure's own step, tried again, ends what is left.
    await admin.api.members.remove(person.userId);
    const erased = await admin.api.members.erase(
      person.userId,
      String(person.person.name)
    );

    expect({
      left: left.length,
      completed: typeof erased.completedAt,
      open: await openFor(person.userId),
      endings: await endingsOfAll(ids),
    }).toStrictEqual({
      left: 200,
      completed: "string",
      open: [],
      endings: [JSON.stringify(["brain.source.handover_refused:erased"])],
    });
  });
});

/** The events in the Workspace object's outbox, in the order it stored them. */
const outboxOf = async (stub: ReturnType<typeof workspace>) =>
  await runInDurableObject(stub, (_, state) =>
    state.storage.sql
      .exec<{ id: string; event: string }>(
        "SELECT id, event FROM audit_outbox ORDER BY rowid"
      )
      .toArray()
      .map(({ id, event }) => {
        const parsed: unknown = JSON.parse(event);
        const target: unknown =
          typeof parsed === "object" && parsed !== null
            ? Reflect.get(parsed, "target")
            : undefined;
        const targetId: unknown =
          typeof target === "object" && target !== null
            ? Reflect.get(target, "id")
            : undefined;
        return {
          id,
          action: String(
            typeof parsed === "object" && parsed !== null
              ? Reflect.get(parsed, "action")
              : ""
          ),
          targetId: typeof targetId === "string" ? targetId : "",
        };
      })
  );

/** The IDs of the events in the Workspace object's outbox, in order. */
const outboxIdsOf = async (
  stub: ReturnType<typeof workspace>
): Promise<string[]> => {
  const rows = await outboxOf(stub);
  return rows.map(({ id }) => id);
};

/** The hand-overs still open whose source names `personId`, sorted. */
const openSortedFor = async (personId: string): Promise<string[]> => {
  const open = await openFor(personId);
  return open.toSorted();
};

/**
 * Drains the Workspace object's outbox in the object, as its alarm does:
 * two at once when `twice`.
 */
const drainIn = async (
  stub: ReturnType<typeof workspace>,
  { twice = false }: { twice?: boolean } = {}
): Promise<void> => {
  await runInDurableObject(
    stub,
    async (_, state) =>
      await Promise.all(
        Array.from(
          { length: twice ? 2 : 1 },
          async () =>
            await drainObjectOutbox(env, state.storage.sql, loneNotesPerDrain)
        )
      )
  );
};

/**
 * How the log holds `ids`, read without draining: each one's count, and
 * whether those it holds are in the order of `ids`.
 */
const loggedOf = async (
  ids: readonly string[]
): Promise<{ counts: number[]; inOrder: boolean }> => {
  const events = await loggedEvents();
  const logged = events.map(({ id }) => id);
  const present = ids.map((id) => logged.indexOf(id)).filter((at) => at !== -1);
  return {
    counts: ids.map((id) => logged.filter((each) => each === id).length),
    inOrder: present.every(
      (at, index) => index === 0 || at > (present[index - 1] ?? at)
    ),
  };
};

/** Core's database out of reach: any use of it throws. */
const databaseDown = (): D1Database =>
  new Proxy(env.DB, {
    get: () => {
      throw new Error("D1 is out of reach");
    },
  });

describe("a turn whose note keeps failing", () => {
  it("holds only its own event in its Workspace's outbox across drains, two at once, while the chat's events before and after it reach the log in order, and is noted, then handed over, once when it can be", async () => {
    const marker = word();
    const { person, stub, chatId, ask } = await chatter(
      says("One."),
      says("Two."),
      says("Three.")
    );
    const putBack = await auditLogOutOfReach(stub);
    await ask(`First ${marker}?`);
    await person.api.chats.rename(chatId, "Renamed once");
    await ask(`Second ${marker}?`);
    await person.api.chats.rename(chatId, "Renamed twice");
    await ask(`Third ${marker}?`);
    const stored = await vi.waitFor(
      async () => {
        const rows = await outboxOf(stub);
        expect(
          rows.filter(({ action }) => action === "chat.turn_noted"),
          "every turn noted in the outbox"
        ).toHaveLength(3);
        return rows;
      },
      { timeout: 15_000, interval: 100 }
    );
    const turns = stored.filter(({ action }) => action === "chat.turn_noted");
    const refused = turns[1] ?? { id: "", targetId: "" };
    const lift = await refusingNotes({ id: refused.targetId });
    await putBack();
    // Three times two drains at once while its note is refused.
    const left: string[][] = [];
    for (let drain = 0; drain < 3; drain += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one pair after another
      await drainIn(stub, { twice: true });
      // oxlint-disable-next-line no-await-in-loop -- read after each pair
      left.push(await outboxIdsOf(stub));
    }
    const ids = stored.map(({ id }) => id);
    const whileRefused = {
      left,
      logged: await loggedOf(ids),
      open: await openSortedFor(person.userId),
    };
    await lift();
    await drainIn(stub);
    await handOverNow();

    expect({
      whileRefused,
      after: {
        left: await outboxLeft(stub),
        logged: await loggedOf(ids),
        ended: await endingsFor(refused.targetId),
      },
    }).toStrictEqual({
      whileRefused: {
        left: [[refused.id], [refused.id], [refused.id]],
        logged: { counts: ids.map(() => 1), inOrder: true },
        open: turns
          .filter((_, index) => index !== 1)
          .map(({ targetId }) => targetId)
          .toSorted(),
      },
      after: {
        left: 0,
        logged: { counts: ids.map(() => 1), inOrder: true },
        ended: ["brain.source.handed_over"],
      },
    });
  });

  it("lets a newer event through past more held turns than a drain takes at once", async () => {
    const { person, stub, chatId } = await chatter();
    // A full batch of turns, and one more, whose notes are refused, ahead
    // of a rename: forged into the object's outbox, as its turns are kept.
    const turns = Array.from(
      { length: auditOutboxTakeMax + 1 },
      (_, index) => `${person.userId}/${chatId}/held-${index}`
    );
    const lift = await refusingNotes({
      prefix: `${person.userId}/${chatId}/held-`,
    });
    const forged = turns.map((id) =>
      createAuditEvent(
        {
          actor: { type: "system" },
          action: "chat.turn_noted",
          target: { type: "chat_turn", id },
        },
        "core"
      )
    );
    await runInDurableObject(stub, (_, state) => {
      for (const event of forged) {
        state.storage.sql.exec(
          "INSERT INTO audit_outbox (id, event, created_at) VALUES (?, ?, ?)",
          event.id,
          JSON.stringify(event),
          Date.now()
        );
      }
    });
    await person.api.chats.rename(chatId, "Renamed after");
    const waiting = await outboxOf(stub);
    const rename = waiting.find(({ action }) => action === "chat.renamed");

    await drainIn(stub);
    const whileRefused = {
      left: await outboxLeft(stub),
      rename: await loggedOf([rename?.id ?? ""]),
    };
    await lift();
    await drainIn(stub);

    expect({
      whileRefused,
      after: {
        left: await outboxLeft(stub),
        open: await openSortedFor(person.userId),
      },
    }).toStrictEqual({
      whileRefused: {
        left: turns.length,
        rename: { counts: [1], inOrder: true },
      },
      after: { left: 0, open: turns.toSorted() },
    });
  });

  it("holds every turn while core's database is out of reach, skips none, lets the chat's other events through, and notes each once it is back", async () => {
    const marker = word();
    const { person, stub, chatId, ask } = await chatter(
      says("One."),
      says("Two.")
    );
    const putBack = await auditLogOutOfReach(stub);
    await ask(`First ${marker}?`);
    await person.api.chats.rename(chatId, "Renamed");
    await ask(`Second ${marker}?`);
    const stored = await vi.waitFor(
      async () => {
        const rows = await outboxOf(stub);
        expect(
          rows.filter(({ action }) => action === "chat.turn_noted"),
          "every turn noted in the outbox"
        ).toHaveLength(2);
        return rows;
      },
      { timeout: 15_000, interval: 100 }
    );
    const turns = stored.filter(({ action }) => action === "chat.turn_noted");
    // Core's database out of reach (the object's env is the test's, so
    // for every writer), then the log back: the turns' notes are what
    // needs the database. Put back before anything else reads it.
    const realDb = await runInDurableObject(stub, (instance) => {
      const objectEnv = envOf(instance);
      const was: unknown = Reflect.get(objectEnv, "DB");
      Reflect.set(objectEnv, "DB", databaseDown());
      return was;
    });
    let leftWhileDown: string[];
    try {
      await putBack();
      await drainIn(stub);
      await drainIn(stub);
      leftWhileDown = await outboxIdsOf(stub);
    } finally {
      await runInDurableObject(stub, (instance) => {
        Reflect.set(envOf(instance), "DB", realDb);
      });
    }
    const ids = stored.map(({ id }) => id);
    const whileDown = {
      left: leftWhileDown,
      logged: await loggedOf(ids),
      open: await openFor(person.userId),
    };
    await drainIn(stub);

    expect({
      whileDown,
      after: {
        left: await outboxLeft(stub),
        logged: await loggedOf(ids),
        open: await openSortedFor(person.userId),
      },
    }).toStrictEqual({
      whileDown: {
        left: turns.map(({ id }) => id),
        logged: { counts: ids.map(() => 1), inOrder: true },
        open: [],
      },
      after: {
        left: 0,
        logged: { counts: ids.map(() => 1), inOrder: true },
        open: turns.map(({ targetId }) => targetId).toSorted(),
      },
    });
  });
});

describe("a turn delivered again", () => {
  it("is noted once however often its capture is delivered, before a drain or after it took the first", async () => {
    const { person, stub, chatId, ask } = await chatter(says("Noted."));
    const head = await allEvents();
    await ask(`Note this ${word()}?`);
    const [first] = await vi.waitFor(
      async () => {
        const noted = await notedEvents(person.userId, chatId);
        expect(noted, "the turn was noted").toHaveLength(1);
        return noted;
      },
      { timeout: 15_000, interval: 100 }
    );
    const answerId = Number(first?.target?.id.split("/").at(-1));
    const capture = {
      outcome: "answered",
      answerId,
      answeredAt: Date.parse(first?.at ?? ""),
    } as const;
    // Delivered again after the drain took the first, twice at once, as a
    // call retried and a capture whose retire failed deliver it.
    await Promise.all([
      stub.captureTurn(chatId, capture),
      stub.captureTurn(chatId, capture),
    ]);
    // And again while the log is out of reach: the outbox keeps it once.
    const putBack = await auditLogOutOfReach(stub);
    await stub.captureTurn(chatId, capture);
    await stub.captureTurn(chatId, capture);
    const outbox = await outboxOf(stub);
    const held = outbox.filter(
      ({ action }) => action === "chat.turn_noted"
    ).length;
    await putBack();
    await runInDurableObject(stub, async (_, state) => {
      await drainObjectOutbox(env, state.storage.sql, loneNotesPerDrain);
    });
    const after = await allEvents();

    expect({
      held,
      noted: await notedEvents(person.userId, chatId),
      gaps: after
        .slice(head.length)
        .filter(({ action }) => action === "audit.gap").length,
      left: await outboxLeft(stub),
    }).toStrictEqual({ held: 1, noted: [first], gaps: 0, left: 0 });
  });
});

/** A person with a Soul each of their own and a colleague's, and one question asked of each kept. */
const scene = async (ownName: string, theirName: string) => {
  const marker = word();
  const person = await signedInApi(idp, "user");
  const colleague = await signedInApi(idp, "user");
  const stub = workspace(env, personalWorkspaceId(person.userId));
  const own = await person.api.teammates.create({
    ...setup,
    name: ownName,
    key: crypto.randomUUID(),
  });
  const theirs = await colleague.api.teammates.create({
    ...setup,
    name: theirName,
    key: crypto.randomUUID(),
  });
  const asked = async (
    text: string,
    replies: ProviderReply[],
    teammateId?: string
  ) => {
    await fakeProvider(...replies);
    const id = crypto.randomUUID();
    const about: ChatAbout | undefined =
      teammateId === undefined
        ? undefined
        : { kind: "teammate", id: teammateId };
    await stub.startChat(id, person.userId, {
      key: crypto.randomUUID(),
      title: "Questions",
      about,
      by: actorOf({ userId: person.userId, staff: false }),
    });
    await askIn(stub, id, { text, model, about });
    return { id };
  };
  await asked(
    `Count depot ${marker} every weekday.`,
    [says("Noted.")],
    own.teammateId
  );
  await asked(
    `Open depot ${marker} on Monday.`,
    [says("Noted.")],
    theirs.teammateId
  );
  await vi.waitFor(
    async () => {
      await handOverNow();
      await expect(recalled(person.userId, marker)).resolves.toHaveLength(2);
    },
    { timeout: 15_000, interval: 200 }
  );
  /** The recall and the model's own search in a new chat with `teammateId`. */
  const look = async (teammateId?: string) => {
    const { id } = await asked(
      `Which depot is ${marker}? Tell me what the notes say.`,
      [toolStep("searchBrain", { question: `depot ${marker}` }), says("Read.")],
      teammateId
    );
    const recall = await toolResults(stub, id, { recalls: true });
    const search = await toolResults(stub, id);
    return {
      recall: recall.map(({ text }) => text),
      search: search.map(({ text }) => text),
    };
  };
  return { own, theirs, look };
};
const askedOfs = (text: string | undefined) =>
  askedSchema
    .parse(returnedOf(text))
    .evidence.map(
      (passage) => `${passage.text.slice(0, 5)}: ${passage.askedOf ?? "-"}`
    )
    .toSorted();

describe("whom a recalled question was asked of", () => {
  it('says "you" for what was asked of the Soul itself, where another has its name', async () => {
    const { theirs, look } = await scene("Walker", "Walker");
    const { recall, search } = await look(theirs.teammateId);
    expect([askedOfs(recall[0]), askedOfs(search[0])]).toStrictEqual(
      Array.from({ length: 2 }, () => ["Count: Walker", "Open : you"])
    );
  }, 60_000);

  it.for([
    {
      how: "fails",
      teammatesOf: async () => await Promise.reject(new Error("Unavailable")),
    },
    {
      how: "never answers",
      teammatesOf: async () => await Promise.withResolvers<never>().promise,
    },
  ])(
    "keeps the evidence, and says nobody knows whom it was asked of, when the lookup of names $how",
    { timeout: 60_000 },
    async ({ teammatesOf }) => {
      const { own, look } = await scene("Walker", "Scout");
      const real: unknown = Reflect.get(Workspace.prototype, "teammatesOf");
      Reflect.set(Workspace.prototype, "teammatesOf", teammatesOf);
      onTestFinished(() => {
        Reflect.set(Workspace.prototype, "teammatesOf", real);
      });
      const { recall, search } = await look(own.teammateId);
      expect([askedOfs(recall[0]), askedOfs(search[0])]).toStrictEqual(
        Array.from({ length: 2 }, () => [
          "Count: not known now",
          "Open : not known now",
        ])
      );
    }
  );
});
