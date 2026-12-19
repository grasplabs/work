import { brainOf, personalBrainOf } from "@grasp-os/brain/contract";
import { waitingOf } from "@grasp-os/shared/chat";
import type { ChatMessage, ChatUpdate } from "@grasp-os/shared/chat";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { chatIdSchema, workflowResourceIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { chatAgentId } from "../src/agent-scope.ts";
import { WorkflowsApi } from "../src/agent-workflows.ts";
import { withheldResult } from "../src/agent.ts";
import { organizationId } from "../src/auth/auth.ts";
import { memberOf } from "../src/auth/identity.ts";
import {
  addSource,
  eraseSource,
  forgetAs,
  rememberAs,
  workBrain,
} from "../src/brain.ts";
import type { SourceReaders, SourceRef } from "../src/brain.ts";
import { channelThreadsOf } from "../src/channel-threads.ts";
import { ChatTranscript } from "../src/chat-transcript.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { teamMembers, teams } from "../src/db/core/schema.ts";
import {
  channelConversation,
  chatSession,
  inJurisdiction,
  workspace,
} from "../src/durable-objects.ts";
import { brainTeamVersionRead } from "../src/history-access.ts";
import { personOfWorkspace } from "../src/personal-workspace.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import {
  activeTurnIn,
  chatObjectOf,
  chatOf,
  codeStep,
  conversationIn,
  decidedHeld,
  decidedNotes,
  decidedTurnEnded,
  openTestRun,
  model,
  pausedReply,
  personalChatsOf,
  refusingCallsOf,
  restartObject,
  says,
  setObjectEnv,
  storedInChat,
  transcriptIn,
  waitingStep,
} from "./agent-chat.ts";
import type { WorkspaceStub } from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { finishedByTheClock } from "./brain-own-store.ts";
import { copyOfStore, killStore, restoreStore } from "./brain-store-copy.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import {
  followedChat,
  heldCallsOf,
  heldStartsIn,
  waitsOf,
} from "./chat-follow.ts";
import { openTab, settled } from "./chat-scenarios.ts";
import { declineUnreachable, heldFor, inboxHeld } from "./held-in-connect.ts";
import { mockIdp } from "./idp.ts";
import { greetingOf } from "./json-workflow-apps.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import type { ToolServer } from "./mail-server.ts";
import { answeringProvider, fakeProvider } from "./model-provider.ts";
import type { FakeProvider, ProviderReply } from "./model-provider.ts";
import { turnRecordsOf } from "./model-usage.ts";
import { noProducers } from "./no-producers.ts";
import {
  callOf,
  liveNotes,
  noteTitles,
  ownSource,
  word,
  writesNote,
} from "./notes-app.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { conversationTurn } from "./teams-door.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// What a chat keeps showing of what it read from the Brain (GRA-1807),
// through a person's own chats as they ask and open them: the Workspace,
// its ChatSession, the gateway, connect and the Brain are real; the model
// provider is the fake behind connect. Once the content a recall or a
// code step handed over is erased for good, the chat's own copy of it
// goes too, replaced by the line the model gets, checked when the chat is
// opened; what is only no longer readable (a narrowed source, a forgotten
// memory) keeps showing, as the person saw it while they could, and never
// reaches the model again. From the ways it can fail: the chat shows the
// erased text, keeps it in its object for a later read, or sends it to the
// model; a narrowed source or a forgotten memory vanishes from the chat as
// if erased; a Brain that can't be asked lets the text show unchecked.

const idp = mockIdp();

// Two distinct terms let automatic recall tell a deliberate match from
// an incidental word in a team memory.
const recallTopic = () => `${word()} ${word()}`;

/** Signing people in and whole turns take a while on CI. */
const slow = { timeout: 120_000 };

const owner = (personId: string): SourceReaders => ({
  kind: "owner",
  personId,
});

/** Adds `text` to the Brain as a new upload `readers` may read. */
const added = async (
  text: string,
  readers: SourceReaders
): Promise<SourceRef> => {
  const source: SourceRef = { producer: "upload", id: crypto.randomUUID() };
  await addSource(env, {
    source,
    change: crypto.randomUUID(),
    text,
    readers,
  });
  return source;
};

/** A new team with `people` in it. */
const teamOf = async (...people: string[]): Promise<string> => {
  const teamId = crypto.randomUUID();
  const db = drizzle(env.DB);
  await db.insert(teams).values({
    id: teamId,
    name: `Team ${unique()}`,
    organizationId,
    createdAt: new Date(),
  });
  await db.insert(teamMembers).values(
    people.map((userId) => ({
      id: crypto.randomUUID(),
      teamId,
      userId,
      createdAt: new Date(),
    }))
  );
  return teamId;
};

/**
 * Readers that are a new team of `personId`'s alone: what they add is
 * theirs, so no other test, nor a retry, reads it.
 */
const theirsAlone = async (personId: string): Promise<SourceReaders> => ({
  kind: "team",
  teamId: await teamOf(personId),
});

/**
 * A new member's own chats in Grasp's app, answered by `replies`; `chat`
 * is a new one of them.
 */
const recallingChats = async (...replies: ProviderReply[]) => {
  const person = await signedInApi(idp, "user");
  const chats = await personalChatsOf(person.userId, ...replies);
  const { chat, ask } = await chats.newChat();
  /** Whether the next turn's requests to the model carry `text`. */
  const sendsNext = async (text: string): Promise<boolean> => {
    const before = chats.provider.requests.length;
    await ask("Thanks, and what else is new?");
    return JSON.stringify(
      chats.provider.requests.slice(before).map(({ body }) => body)
    ).includes(text);
  };
  return { ...chats, person, chat, ask, sendsNext };
};

/**
 * The chat's messages as its person's page gets them when they open it:
 * the first update of a new watch.
 */
const opened = async (
  person: Awaited<ReturnType<typeof signedInApi>>,
  chatId: string
): Promise<ChatMessage[]> => {
  const messages: ChatMessage[] = [];
  const subscription = await person.api.chats.watch(chatId, null, (update) => {
    messages.push(...update.messages);
  });
  try {
    return await vi.waitFor(
      () => {
        expect(messages.at(-1)?.role).toBe("assistant");
        return messages;
      },
      { timeout: 10_000 }
    );
  } finally {
    subscription[Symbol.dispose]();
  }
};

/** What each step's result of `messages` says, in order. */
const resultsOf = (messages: readonly ChatMessage[]): string[] =>
  messages.flatMap((message) =>
    message.role === "result" ? [message.text] : []
  );

/**
 * Whether anything the object keeps (every table it has, pi's included,
 * and its key-value storage) holds `text`: its search text, its records
 * of what it read, what its scripts gave their calls, anything. But pi's
 * log (`pi_entries`) only `withLog`: its entries keep the original by
 * design, as the model's context and what the chat shows drop what an
 * erasure took (agent-conversation.ts `withholdErased`).
 */
const objectHolds = async (
  stub:
    | WorkspaceStub
    | ReturnType<typeof chatSession>
    | ReturnType<typeof channelConversation>,
  text: string,
  withLog = false
): Promise<boolean> =>
  await runInDurableObject(stub, (_instance, state) => {
    const { sql } = state.storage;
    const tables = sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table'"
      )
      .toArray()
      .filter(
        ({ name }) =>
          !name.startsWith("_cf_") && (withLog || name !== "pi_entries")
      );
    const rows = tables.map(({ name }) =>
      sql.exec(`SELECT * FROM "${name.replaceAll('"', '""')}"`).toArray()
    );
    return JSON.stringify([rows, [...state.storage.kv.list()]]).includes(text);
  });

/**
 * Whether a conversation's object holds `text` (`objectHolds`), or shows
 * it in its transcript from pi's log (`transcriptIn`).
 */
const conversationHolds = async (
  stub: ReturnType<typeof chatSession> | ReturnType<typeof channelConversation>,
  text: string
): Promise<boolean> =>
  (await objectHolds(stub, text)) ||
  JSON.stringify(await transcriptIn(stub)).includes(text);

/**
 * Whether anything the Workspace object `stub` or the own objects of its
 * chats keep holds `text` (`objectHolds`), or a chat shows it
 * (`conversationHolds`): its search text, its records of what it read,
 * anything.
 */
const chatsHold = async (
  stub: WorkspaceStub,
  text: string
): Promise<boolean> => {
  const ids = await runInDurableObject(stub, (_instance, state) =>
    state.storage.sql
      .exec<{ id: string }>("SELECT id FROM chats")
      .toArray()
      .map(({ id }) => id)
  );
  // And their conversations in chat apps, each its own object.
  const personId = personOfWorkspace(stub.id.name ?? "") ?? "";
  const channels = await channelThreadsOf(env, personId);
  const held = await Promise.all([
    objectHolds(stub, text),
    ...ids.map(
      async (id) => await conversationHolds(chatObjectOf(stub, id), text)
    ),
    ...channels.map(
      async (ref) =>
        await conversationHolds(channelConversation(env, ref), text)
    ),
  ]);
  return held.some(Boolean);
};

/**
 * `namespace` (the Brain's) with every object's `erasedOf` refused: the
 * Brain away as a chat is opened.
 */
const refusingErasedOf = (namespace: object): object =>
  refusingCallsOf(namespace, "erasedOf");

/**
 * A new member's Teams direct message whose first turn's code recalled a
 * marked source of a team of theirs alone: `ask` asks it again, `narrow`
 * narrows the source to a team they aren't in, `erase` erases it for
 * good; `before` is whether the Workspace object held the marker after
 * the first turn.
 */
const teamsDirect = async () => {
  const person = await signedInApi(idp, "user");
  const depot = word();
  const marker = word();
  const text = `${depot} ${marker}`;
  const readers = await theirsAlone(person.userId);
  const source = await added(text, readers);
  await brainWorkedNow();
  const asked = { question: depot, budget: { tokens: 800 } };
  await fakeProvider(
    codeStep(
      `const pack = await tools.brainRecall(${JSON.stringify(asked)}); return pack.items.map(({ text }) => text).join(" | ");`
    ),
    says("Noted."),
    says("Ok."),
    says("Ok.")
  );
  const stub = workspace(env, personalWorkspaceId(person.userId));
  const ask = async (question: string) =>
    await conversationTurn(person.userId, question, {
      kind: "direct",
    });
  // A question of no word runs no recall before it: only the code reads.
  await ask("?");
  const narrow = async () => {
    await brainOf(inJurisdiction(env, env.BRAIN_STORE)).addSource({
      source: `upload:${source.id}`,
      change: crypto.randomUUID(),
      text,
      access: { kind: "audience", group: `team:${crypto.randomUUID()}` },
    });
  };
  const erase = async () => {
    await eraseSource(env, { source, readers, reason: "deleted" });
  };
  return {
    stub,
    marker,
    ask,
    narrow,
    erase,
    before: await chatsHold(stub, marker),
  };
};

/** A row of a table. */
type Row = Record<string, SqlStorageValue>;

/** Tables another table of the store makes itself (the word indexes' pages). */
const madeByAnother = /^(?:sqlite_|(?:chunk|memory|skill)_(?:words|stems)_)/u;

/** Until `follow` was sent messages that read otherwise (`ChatUpdate.replaced`). */
const toldOfReplaced = async (follow: {
  frames: readonly ChatUpdate[];
}): Promise<void> => {
  await vi.waitFor(
    () => {
      expect(
        follow.frames.some(({ replaced }) => replaced !== undefined)
      ).toBeTruthy();
    },
    { timeout: 20_000, interval: 50 }
  );
};

/** Kills `stub`'s object, as a crash or a restore restarts it. */
const kill = async (stub: DurableObjectStub): Promise<void> => {
  try {
    await runInDurableObject(stub, (_instance, state) => {
      state.abort("Killed by the test");
    });
  } catch {
    // The kill ends the call it was made in.
  }
};

/**
 * `personId`'s own store's storage lost, its bucket and ledger kept, as
 * a lost Durable Object storage leaves it; `putBack` restores the copy
 * taken before, as a restore from a backup does.
 */
const ownStorageLost = async (personId: string) => {
  // A fresh stub for each call: one an object was killed through is broken.
  const stub = () =>
    inJurisdiction(env, env.BRAIN_STORE).getByName(`person:${personId}`);
  const copy = await runInDurableObject(stub(), async (_instance, state) => {
    const { sql } = state.storage;
    const tables = sql
      .exec<{ name: string; sql: string }>(
        `SELECT name, sql FROM sqlite_master WHERE type = 'table'
        AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'`
      )
      .toArray()
      .filter(({ name }) => !madeByAnother.test(name))
      .map(({ name, sql: created }) => ({
        name,
        created,
        rows: sql
          .exec<Row>(
            created.startsWith("CREATE VIRTUAL TABLE")
              ? `SELECT rowid AS rowid, * FROM "${name}"`
              : `SELECT * FROM "${name}"`
          )
          .toArray(),
      }));
    const others = sql
      .exec<{ sql: string | null }>(
        "SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') ORDER BY type"
      )
      .toArray()
      .flatMap(({ sql: created }) => (created === null ? [] : [created]));
    await state.storage.deleteAll();
    return { tables, others };
  });
  await kill(stub());
  const putBack = async (): Promise<void> => {
    await runInDurableObject(stub(), async (_instance, state) => {
      await state.storage.deleteAll();
      const { sql } = state.storage;
      state.storage.transactionSync(() => {
        sql.exec("PRAGMA defer_foreign_keys = ON");
        for (const { created } of copy.tables) {
          sql.exec(created);
        }
        for (const { name, rows } of copy.tables) {
          for (const row of rows) {
            const columns = Object.keys(row);
            sql.exec(
              `INSERT INTO "${name}" (${columns.map((column) => `"${column}"`).join(", ")})
              VALUES (${columns.map(() => "?").join(", ")})`,
              ...Object.values(row)
            );
          }
        }
        for (const created of copy.others) {
          sql.exec(created);
        }
      });
    });
    await kill(stub());
  };
  return { putBack };
};

/** A memory's basis on the first version of upload `source`, quoting `quote`. */
const on = (source: SourceRef, quote: string) =>
  ({
    kind: "source",
    source: `upload:${source.id}`,
    version: 1,
    quote,
  }) as const;

/** In the word of the member `person`. */
const saidBy = (person: string) => ({ kind: "internal", person }) as const;

/** Code that returns the card `tools.brainGetEntity` answers for `entity`. */
const cardCode = (entity: string) =>
  codeStep(
    `return await tools.brainGetEntity({ entity: ${JSON.stringify(entity)} });`
  );

/** Code that returns each entity `tools.brainFindEntities` finds by `address`: its id and name. */
const findCode = (address: string) =>
  codeStep(
    `const { entities } = await tools.brainFindEntities({ identifier: { type: "email", value: ${JSON.stringify(address)} } }); return entities.map(({ id, name }) => id + " " + name);`
  );

/** Code that returns each entity of kind `kind` `tools.brainFindEntities` finds: its id and name. */
const kindCode = (kind: string) =>
  codeStep(
    `const { entities } = await tools.brainFindEntities({ kind: ${JSON.stringify(kind)} }); return entities.map(({ id, name }) => id + " " + name);`
  );

/** Code that pages through every entity named `name`, at most five pages: each one's id and name. */
const pagingCode = (name: string) =>
  codeStep(
    `const found = []; let after; for (let page = 0; page < 5; page += 1) { const { entities, next } = await tools.brainFindEntities({ name: ${JSON.stringify(name)}, ...(after === undefined ? {} : { after }) }); found.push(...entities.map(({ id, name }) => id + " " + name)); if (next === null) { break; } after = next; } return found;`
  );

/**
 * A new team of Ben's and Anna's, and Anna as a member Ben may read a
 * card of: her name and address, signed in.
 */
const benAndAnna = async (ben: string) => {
  const anna = await signedInApi(idp, "user");
  const teamId = await teamOf(ben, anna.userId);
  return {
    anna,
    teamId,
    team: { kind: "team", teamId } as const,
    group: `team:${teamId}`,
    name: String(anna.person.name),
    address: String(anna.person.email).toLowerCase(),
  };
};

/** The shared store of the Brain. */
const sharedStore = () =>
  inJurisdiction(env, env.BRAIN_STORE).getByName("brain");

/** How many memories people's erasures still hide in the shared store. */
const hiddenByErasures = async (): Promise<number> =>
  await runInDurableObject(
    sharedStore(),
    (_instance, state) =>
      state.storage.sql
        .exec<{ count: number }>(
          "SELECT count(*) AS count FROM person_erasure_memories"
        )
        .one().count
  );

/**
 * A restore of an export under way in the shared store, as its own run
 * records one, while `running`.
 */
const restoringShared = async (id: string, running: boolean) => {
  await runInDurableObject(sharedStore(), (_instance, state) => {
    state.storage.sql.exec(
      running
        ? `INSERT INTO restores (export, checked, part, restored, state, started_at)
          VALUES (?, 0, 0, 0, 'running', ?)`
        : "DELETE FROM restores WHERE export = ?",
      ...(running ? [id, Date.now()] : [id])
    );
  });
};

/** Erases the member `anna` as an admin does, the clock finishing it, and the tick deleting what it hid. */
const erasedByAdmin = async (
  admin: Awaited<ReturnType<typeof signedInApi>>,
  anna: Awaited<ReturnType<typeof signedInApi>>
): Promise<number> => {
  await admin.api.members.remove(anna.userId);
  await admin.api.members.erase(anna.userId, String(anna.person.name));
  await finishedByTheClock(anna.userId);
  for (let ticks = 0; ticks < 10; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    if ((await hiddenByErasures()) === 0) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await workBrain(env, new Date(), noProducers);
  }
  return await hiddenByErasures();
};

/** The memories `stub`'s person used, by id (`memory_uses`): what was handed to them. */
const usedIn = async (stub: WorkspaceStub): Promise<string[]> =>
  await runInDurableObject(stub, (_instance, state) =>
    state.storage.sql
      .exec<{ memory: string }>("SELECT memory FROM memory_uses")
      .toArray()
      .map(({ memory }) => memory)
  );

/** A result as the chat shows it, without what tells one call or moment from another. */
const shapeOf = (message: ChatMessage | undefined) =>
  message?.role === "result"
    ? { ...message, id: 0, callId: "", at: "" }
    : message;

/** Whether the provider's requests so far carried `text`. */
const sentSoFar = (provider: FakeProvider, text: string): boolean =>
  JSON.stringify(provider.requests.map(({ body }) => body)).includes(text);

const resultsSent = (updates: readonly ChatUpdate[]) =>
  resultsOf(updates.flatMap(({ messages }) => messages));

/**
 * A new member's own chat whose turn read a marked company source,
 * then held a mail to Ben quoting it, which its card lists
 * (`held`): read by the recall before the question (`recall`), or by the
 * turn's first code step, its second holding the mail (`step`), each a
 * run of its own. `read` is whether the model was sent the marker;
 * `narrow` restricts it to a team (by default one they aren't in), `erase` erases it
 * for good.
 */
const readThenHeld = async (by: "recall" | "step") => {
  const depot = word();
  const marker = word();
  const person = await signedInApi(idp, "user");
  const admin = await signedInApi(idp, "admin");
  const mail = await appConnection([], mailWithSearch, {
    audience: "everyone",
  });
  const asked = { question: depot, budget: { tokens: 800 } };
  const chats = await personalChatsOf(
    person.userId,
    ...(by === "step"
      ? [
          codeStep(
            `return (await tools.brainRecall(${JSON.stringify(asked)})).items.map(({ text }) => text).join(" ");`
          ),
        ]
      : []),
    codeStep(
      `return (await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: { to: "ben@acme.test", subject: ${JSON.stringify(`Code ${marker}`)} } })).pending?.id ?? null;`
    ),
    says("Answered.")
  );
  await requestGranted(idp, admin, {
    subject: chats.agent,
    object: { type: "connection", connectionId: mail.id },
    actions: ["mail.send"],
    binding: "MAIL",
  });
  const { chat, ask } = await chats.newChat();
  const readers: SourceReaders = { kind: "everyone" };
  const text = `Depot ${depot} keeps code ${marker} at the gate`;
  const source = await added(text, readers);
  await brainWorkedNow();
  // A question of no word runs no recall before it: only the code reads.
  await ask(by === "recall" ? `Where does depot ${depot} keep its code?` : "?");
  const {
    held: [held],
  } = await waitingStep(person, chat.id);
  if (held === undefined) {
    throw new Error("Expected a held change");
  }
  return {
    person,
    mail,
    stub: chats.stub,
    chat,
    held,
    read: sentSoFar(chats.provider, marker),
    object: () => chatObjectOf(chats.stub, chat.id),
    narrow: async (teamId: string = crypto.randomUUID()) => {
      await brainOf(inJurisdiction(env, env.BRAIN_STORE)).addSource({
        source: `upload:${source.id}`,
        change: crypto.randomUUID(),
        text,
        access: { kind: "audience", group: `team:${teamId}` },
      });
    },
    erase: async () => {
      await eraseSource(env, { source, readers, reason: "deleted" });
    },
  };
};

type ReadThenHeld = Awaited<ReturnType<typeof readThenHeld>>;

/** How `set`'s person's decision on its change ended on the chat's card, by its code. */
const decidedOn = async (
  set: ReadThenHeld,
  decision: "approve" | "decline"
): Promise<string> => {
  const { id, inputHash } = set.held;
  const {
    decided: [pressed],
  } = await set.person.api.chats.decide(set.chat.id, [
    decision === "approve" ? { id, decision, inputHash } : { id, decision },
  ]);
  if (pressed === undefined) {
    return "none";
  }
  return pressed.outcome === "refused" || pressed.outcome === "failed"
    ? pressed.reason
    : pressed.outcome;
};

/**
 * Approves `set`'s change as its person: on the chat's card
 * (`decidedOn`), or in their Inbox. How it ended, by its code.
 */
const approvedOn = async (
  set: ReadThenHeld,
  where: "card" | "inbox"
): Promise<string> =>
  where === "card"
    ? await decidedOn(set, "approve")
    : await outcome(
        set.person.api.pendingActions.confirm(set.held.id, set.held.inputHash)
      );

/** The IDs of the changes connect itself holds for `person` in Grasp. */
const connectHolds = async (
  person: Parameters<typeof heldFor>[0]
): Promise<string[]> => {
  const held = await heldFor(person, "grasp");
  return held.map(({ id }) => id);
};

/** Whether any of `texts` tells the agent its person declined a change. */
const toldDeclined = (texts: readonly string[]): boolean =>
  texts.some((text) => text.includes("the person declined it"));

/** How many calls reached `mail`'s send. */
const mailSent = async (mail: {
  did: () => Promise<{ calls: number }>;
}): Promise<number> => {
  const { calls } = await mail.did();
  return calls;
};

describe("what a chat shows of what it read from the Brain", () => {
  it(
    "replaces a recall's passage once its source is erased, as the chat is opened, keeps nothing of it in either of the chat's objects and never sends it again",
    slow,
    async () => {
      const depot = word();
      const marker = word();
      const chats = await recallingChats(says("Noted."), says("Ok."));
      const source = await added(
        `Depot ${depot} keeps code ${marker} at the gate`,
        owner(chats.person.userId)
      );
      await chats.ask(`Where does depot ${depot} keep its code?`);
      const before = {
        sent: sentSoFar(chats.provider, marker),
        shown: resultsOf(await opened(chats.person, chats.chat.id)).some(
          (text) => text.includes(marker)
        ),
        // Its person's object never keeps what the chat said or read.
        copied: await objectHolds(chats.stub, marker),
      };
      // An admin's hard delete of the upload: erased for good.
      await eraseSource(env, {
        source,
        readers: owner(chats.person.userId),
        reason: "deleted",
      });
      const shown = await opened(chats.person, chats.chat.id);
      const held = await chatsHold(chats.stub, marker);
      const sentAgain = await chats.sendsNext(marker);

      expect({
        before,
        results: resultsOf(shown),
        shown: JSON.stringify(shown).includes(marker),
        held,
        sentAgain,
      }).toStrictEqual({
        before: { sent: true, shown: true, copied: false },
        results: [withheldResult],
        shown: false,
        held: false,
        sentAgain: false,
      });
    }
  );

  it(
    "replaces a recall's passage once its source is erased on a page read back too, not only on the page the chat opens on",
    slow,
    async () => {
      const depot = word();
      const marker = word();
      const chats = await recallingChats(says("Noted."));
      const source = await added(
        `Depot ${depot} keeps code ${marker} at the gate`,
        owner(chats.person.userId)
      );
      await chats.ask(`Where does depot ${depot} keep its code?`);
      // More than a page of later turns, kept as the objects keep them,
      // and read as they came.
      await storedInChat(
        chats.stub,
        chats.chat.id,
        chats.person.userId,
        Array.from({ length: 30 }, (_, turn) =>
          (["user", "assistant"] as const).map((role) => ({
            message: {
              role,
              content: [{ type: "text", text: `${role} ${turn}` }],
              ...(role === "assistant"
                ? {
                    api: "grasp",
                    provider: "grasp",
                    model: "grasp",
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
                  }
                : {}),
              timestamp: Date.now(),
            },
          }))
        ).flat()
      );
      await chats.person.api.chats.markRead(chats.chat.id);
      await eraseSource(env, {
        source,
        readers: owner(chats.person.userId),
        reason: "deleted",
      });
      const first = await opened(chats.person, chats.chat.id);
      const pages: ChatMessage[] = [];
      for (
        let page = { messages: first, older: true };
        page.older && page.messages[0] !== undefined;
      ) {
        // oxlint-disable-next-line no-await-in-loop -- a page at a time, as the page reads them
        page = await chats.person.api.chats.history(
          chats.chat.id,
          page.messages[0].id
        );
        pages.unshift(...page.messages);
      }

      expect({
        onFirstPage: resultsOf(first),
        readBack: resultsOf(pages),
        shown: JSON.stringify(pages).includes(marker),
      }).toStrictEqual({
        onFirstPage: [],
        readBack: [withheldResult],
        shown: false,
      });
    }
  );

  it(
    "replaces a code step's output once a source its code recalled is erased, as the chat is opened, and never sends it again",
    slow,
    async () => {
      const depot = word();
      const marker = word();
      const asked = { question: depot, budget: { tokens: 800 } };
      const chats = await recallingChats(
        codeStep(
          `const pack = await tools.brainRecall(${JSON.stringify(asked)}); return pack.items.map(({ text }) => text).join(" | ");`
        ),
        says("Noted."),
        says("Ok.")
      );
      const readers = await theirsAlone(chats.person.userId);
      const source = await added(`${depot} ${marker}`, readers);
      await brainWorkedNow();
      // A question of no word runs no recall before it: only the code reads.
      await chats.ask("?");
      const before = resultsOf(await opened(chats.person, chats.chat.id)).some(
        (text) => text.includes(marker)
      );
      await eraseSource(env, { source, readers, reason: "deleted" });
      const shown = await opened(chats.person, chats.chat.id);

      expect({
        before,
        // The recall before the question found nothing: the code's is last.
        codeResult: resultsOf(shown).at(-1),
        shown: JSON.stringify(shown).includes(marker),
        held: await chatsHold(chats.stub, marker),
        sentAgain: await chats.sendsNext(marker),
      }).toStrictEqual({
        before: true,
        codeResult: withheldResult,
        shown: false,
        held: false,
        sentAgain: false,
      });
    }
  );

  it(
    "keeps nothing of an erased source's text that a code step gave a call, in any of the chat's tables",
    slow,
    async () => {
      const depot = word();
      const marker = word();
      const asked = { question: depot, budget: { tokens: 800 } };
      const chats = await recallingChats(
        codeStep(
          `const pack = await tools.brainRecall(${JSON.stringify(asked)}); const text = pack.items.map(({ text }) => text).join(" | "); try { await tools.connectionsCall({ connection: "NONE", action: "mail.search", input: { query: text } }); } catch {} return text;`
        ),
        says("Noted.")
      );
      const source = await added(`${depot} ${marker}`, { kind: "everyone" });
      // A question the recall before it finds nothing for: the code reads.
      await chats.ask("Please look that up.");
      const before = resultsOf(await opened(chats.person, chats.chat.id)).some(
        (text) => text.includes(marker)
      );
      await eraseSource(env, {
        source,
        readers: { kind: "everyone" },
        reason: "deleted",
      });
      await opened(chats.person, chats.chat.id);

      expect({
        before,
        held: await chatsHold(chats.stub, marker),
      }).toStrictEqual({ before: true, held: false });
    }
  );

  it(
    "replaces what a Teams direct message's code read of an erased source at its next turn, never opened in Grasp, also once it was withheld for being narrowed before, or the Brain couldn't be asked the turn before, which goes on with every run withheld",
    slow,
    async () => {
      const erased = await teamsDirect();
      await erased.erase();
      await erased.ask("Thanks, and what else is new?");
      const erasedAfter = await chatsHold(erased.stub, erased.marker);

      // Withheld for being narrowed first, which keeps it; erased after.
      const narrowed = await teamsDirect();
      await narrowed.narrow();
      await narrowed.ask("Thanks, and what else is new?");
      const narrowedAfter = await chatsHold(narrowed.stub, narrowed.marker);
      await narrowed.erase();
      await narrowed.ask("And anything else?");
      const narrowedErasedAfter = await chatsHold(
        narrowed.stub,
        narrowed.marker
      );

      // The Brain can't be asked what was erased at the first turn after:
      // the turn goes on with every run withheld, and the next replaces it.
      const away = await teamsDirect();
      await away.erase();
      const restore = await setObjectEnv(away.stub, {
        BRAIN_STORE: refusingErasedOf(env.BRAIN_STORE),
      });
      let awayAsked: string;
      try {
        const asked = await away.ask("Thanks, and what else is new?");
        awayAsked = asked.outcome;
      } finally {
        await restore();
      }
      const awayAfter = await chatsHold(away.stub, away.marker);
      await away.ask("And anything else?");
      const backAfter = await chatsHold(away.stub, away.marker);

      expect({
        before: [erased.before, narrowed.before, away.before],
        erasedAfter,
        narrowedAfter,
        narrowedErasedAfter,
        awayAsked,
        awayAfter,
        backAfter,
      }).toStrictEqual({
        before: [true, true, true],
        erasedAfter: false,
        narrowedAfter: true,
        narrowedErasedAfter: false,
        awayAsked: "answered",
        awayAfter: true,
        backAfter: false,
      });
    }
  );

  it.each([
    "alone",
    "beside another page, sent it first",
    "after the chat's object restarted",
  ])(
    "sends a page that follows again %s the result erased while it was away, withheld",
    async (way) => {
      const depot = word();
      const asked = { question: depot, budget: { tokens: 800 } };
      const { person, chat, ask, stub } = await recallingChats(
        says("Hi."),
        codeStep(
          `return (await tools.brainRecall(${JSON.stringify(asked)})).items.map(({ text }) => text).join(" ");`
        ),
        says("Noted.")
      );
      const source = await added(
        `${depot} ships on Fridays`,
        owner(person.userId)
      );
      await ask("Hello.");
      await ask(`What about ${depot}?`);
      // A fresh stub each time: one an object was killed through is broken.
      const object = () => chatObjectOf(stub, chat.id);
      const page = await followedChat(object(), person.userId);
      await vi.waitFor(
        () => {
          expect(
            resultsOf(page.messages()).some((text) => text.includes(depot))
          ).toBeTruthy();
        },
        { timeout: 20_000, interval: 50 }
      );
      const last = page.messages().at(-1)?.id ?? 0;
      const other =
        way === "alone"
          ? undefined
          : await followedChat(object(), person.userId);
      page.close();
      await eraseSource(env, {
        source,
        readers: owner(person.userId),
        reason: "deleted",
      });
      if (other !== undefined) {
        // Found by a check while it is away, and sent the other page.
        await person.api.chats.history(chat.id, Number.MAX_SAFE_INTEGER);
        await toldOfReplaced(other);
      }
      if (way === "after the chat's object restarted") {
        await kill(object());
      }
      const back = await followedChat(object(), person.userId, last);
      const first = await vi.waitFor(
        () => {
          const [update] = back.frames;
          expect(update).toBeDefined();
          return update;
        },
        { timeout: 20_000, interval: 50 }
      );

      expect({
        messages: first?.messages.length,
        replaced: resultsOf(first?.replaced ?? []),
      }).toStrictEqual({ messages: 0, replaced: [withheldResult] });
    },
    120_000
  );

  it(
    "sends a page that follows again a message larger than a frame alone, and the result erased meanwhile in the update after, never the newest window",
    slow,
    async () => {
      const depot = word();
      const asked = { question: depot, budget: { tokens: 800 } };
      const { person, chat, ask, stub } = await recallingChats(
        says("Hi."),
        codeStep(
          `return (await tools.brainRecall(${JSON.stringify(asked)})).items.map(({ text }) => text).join(" ");`
        ),
        says("Noted.")
      );
      const source = await added(
        `${depot} ships on Fridays`,
        owner(person.userId)
      );
      await ask("Hello.");
      await ask(`What about ${depot}?`);
      const page = await followedChat(
        chatObjectOf(stub, chat.id),
        person.userId
      );
      await vi.waitFor(
        () => {
          expect(
            resultsOf(page.messages()).some((text) => text.includes(depot))
          ).toBeTruthy();
        },
        { timeout: 20_000, interval: 50 }
      );
      const last = page.messages().at(-1)?.id ?? 0;
      page.close();
      await eraseSource(env, {
        source,
        readers: owner(person.userId),
        reason: "deleted",
      });
      // Small as a row, past a frame as JSON: each character escaped.
      const [large] = await storedInChat(stub, chat.id, person.userId, [
        {
          message: {
            role: "user",
            content: [{ type: "text", text: "\u0001".repeat(800_000) }],
            timestamp: Date.now(),
          },
        },
      ]);
      const back = await followedChat(
        chatObjectOf(stub, chat.id),
        person.userId,
        last
      );
      const [first, second] = await vi.waitFor(
        () => {
          expect(back.frames.length).toBeGreaterThan(1);
          return back.frames;
        },
        { timeout: 20_000, interval: 50 }
      );

      expect({
        first: {
          messages: first?.messages.map(({ id }) => id),
          replaced: first?.replaced,
        },
        second: {
          messages: second?.messages.length,
          replaced: resultsOf(second?.replaced ?? []),
        },
        windows: back.frames.filter(({ older }) => older !== undefined).length,
      }).toStrictEqual({
        first: { messages: [large], replaced: undefined },
        second: { messages: 0, replaced: [withheldResult] },
        windows: 0,
      });
    }
  );

  it(
    "sends a page that follows again the result it was shown withheld while the Brain couldn't say what was erased, as it reads once it can",
    slow,
    async () => {
      const depot = word();
      const marker = word();
      const asked = { question: depot, budget: { tokens: 800 } };
      const { person, chat, ask, stub } = await recallingChats(
        says("Hi."),
        codeStep(
          `return (await tools.brainRecall(${JSON.stringify(asked)})).items.map(({ text }) => text).join(" ");`
        ),
        says("Noted.")
      );
      await added(`${depot} ${marker}`, owner(person.userId));
      await ask("Hello.");
      await ask(`What about ${depot}?`);
      const object = chatObjectOf(stub, chat.id);
      const restore = await setObjectEnv(object, {
        BRAIN_STORE: refusingErasedOf(env.BRAIN_STORE),
      });
      let last: number;
      let away: string[];
      try {
        const page = await followedChat(object, person.userId);
        await vi.waitFor(
          () => {
            expect(resultsOf(page.messages())).toContain(withheldResult);
          },
          { timeout: 20_000, interval: 50 }
        );
        last = page.messages().at(-1)?.id ?? 0;
        away = resultsOf(page.messages());
        page.close();
      } finally {
        await restore();
      }
      const back = await followedChat(object, person.userId, last);
      const first = await vi.waitFor(
        () => {
          const [update] = back.frames;
          expect(update).toBeDefined();
          return update;
        },
        { timeout: 20_000, interval: 50 }
      );

      expect({
        away: away.some((text) => text.includes(marker)),
        messages: first?.messages.length,
        back: resultsOf(first?.replaced ?? []).some((text) =>
          text.includes(marker)
        ),
      }).toStrictEqual({ away: false, messages: 0, back: true });
    }
  );

  it(
    "sends every page following the chat the result an erasure replaced, in place of the one it has, never again among its new messages",
    slow,
    async () => {
      const depot = word();
      const derived = word();
      const asked = { question: depot, budget: { tokens: 800 } };
      const { person, chat, ask } = await recallingChats(
        says("Hi."),
        codeStep(
          `return (await tools.brainRecall(${JSON.stringify(asked)})).items.map(({ text }) => text).join(" ");`
        ),
        says(`It keeps ${derived}.`)
      );
      const source = await added(
        `${depot} ships on Fridays`,
        owner(person.userId)
      );
      await ask("Hello.");
      await ask(`What about ${depot}?`);
      // Two pages follow it: each update either gets, in order.
      const pages: ChatUpdate[][] = [[], []];
      const subscriptions = await Promise.all(
        pages.map(
          async (updates) =>
            await person.api.chats.watch(chat.id, null, (update) => {
              updates.push(update);
            })
        )
      );
      let since: ChatUpdate[][];
      try {
        await vi.waitFor(
          () => {
            for (const updates of pages) {
              expect(
                resultsSent(updates).some((text) => text.includes(depot))
              ).toBeTruthy();
            }
          },
          { timeout: 20_000, interval: 50 }
        );
        const from = pages.map((updates) => updates.length);
        await eraseSource(env, {
          source,
          readers: owner(person.userId),
          reason: "deleted",
        });
        // Found by the next check.
        await person.api.chats.history(chat.id, Number.MAX_SAFE_INTEGER);
        since = await vi.waitFor(
          () => {
            const later = pages.map((updates, at) => updates.slice(from[at]));
            for (const updates of later) {
              expect(
                updates.some(({ replaced }) => replaced !== undefined)
              ).toBeTruthy();
            }
            return later;
          },
          { timeout: 20_000, interval: 50 }
        );
      } finally {
        for (const subscription of subscriptions) {
          subscription[Symbol.dispose]();
        }
      }

      expect(
        since.map((updates) => ({
          replaced: resultsOf(
            updates.flatMap(({ replaced }) => replaced ?? [])
          ),
          again: resultsSent(updates),
        }))
      ).toStrictEqual([
        { replaced: [withheldResult], again: [] },
        { replaced: [withheldResult], again: [] },
      ]);
    }
  );

  it(
    "sends a page back after more than one update carries, and an erasure meanwhile, the newest window with the result as it reads now",
    slow,
    async () => {
      const depot = word();
      const derived = word();
      const asked = { question: depot, budget: { tokens: 800 } };
      const { person, chat, ask, stub } = await recallingChats(
        says("Hi."),
        codeStep(
          `return (await tools.brainRecall(${JSON.stringify(asked)})).items.map(({ text }) => text).join(" ");`
        ),
        says(`It keeps ${derived}.`)
      );
      const source = await added(
        `${depot} ships on Fridays`,
        owner(person.userId)
      );
      await ask("Hello.");
      const page = await followedChat(
        chatObjectOf(stub, chat.id),
        person.userId
      );
      await vi.waitFor(
        () => {
          expect(page.frames.length).toBeGreaterThan(0);
        },
        { timeout: 20_000, interval: 50 }
      );
      const last = page.messages().at(-1)?.id ?? 0;
      page.close();
      // While it is away: more than one update carries, then the turn that
      // read the source, which is erased.
      const filler = "x".repeat(1_500_000);
      await storedInChat(
        stub,
        chat.id,
        person.userId,
        Array.from({ length: 6 }, (_, at) => ({
          message: {
            role: "user",
            content: [{ type: "text", text: `Filler ${at} ${filler}` }],
            timestamp: Date.now(),
          },
        }))
      );
      await ask(`What about ${depot}?`);
      await eraseSource(env, {
        source,
        readers: owner(person.userId),
        reason: "deleted",
      });
      const back = await followedChat(
        chatObjectOf(stub, chat.id),
        person.userId,
        last
      );
      const window = await vi.waitFor(
        () => {
          const [first] = back.frames;
          expect(first).toBeDefined();
          return first;
        },
        { timeout: 20_000, interval: 50 }
      );
      const texts = (window?.messages ?? []).flatMap((message) =>
        "text" in message && typeof message.text === "string"
          ? [message.text]
          : []
      );

      expect({
        older: window?.older,
        newest: texts.at(-1),
        withheld: texts.includes(withheldResult),
        erased: texts.some(
          (text) => text.includes(depot) && text !== `What about ${depot}?`
        ),
      }).toStrictEqual({
        older: true,
        newest: `It keeps ${derived}.`,
        withheld: true,
        erased: false,
      });
    }
  );

  it(
    "shows a result its chat read withheld in a long chat's window while the Brain can't say what was erased, and as it read once it can",
    slow,
    async () => {
      const depot = word();
      const marker = word();
      const asked = { question: depot, budget: { tokens: 800 } };
      const { person, chat, ask, stub } = await recallingChats(
        says("Hi."),
        codeStep(
          `return (await tools.brainRecall(${JSON.stringify(asked)})).items.map(({ text }) => text).join(" ");`
        ),
        says("Noted.")
      );
      await added(`${depot} ${marker}`, owner(person.userId));
      await ask("Hello.");
      await person.api.chats.markRead(chat.id);
      // Unread since: answers of about 1.5 MB, more than one update
      // carries, then the turn that read it: the chat opens at its newest.
      const filler = "x".repeat(1_500_000);
      await storedInChat(
        stub,
        chat.id,
        person.userId,
        Array.from({ length: 6 }, (_, at) => [
          {
            message: {
              role: "user",
              content: [{ type: "text", text: `Question ${at}` }],
              timestamp: Date.now(),
            },
          },
          {
            message: {
              role: "assistant",
              content: [{ type: "text", text: `Answer ${at} ${filler}` }],
              api: "grasp",
              provider: "grasp",
              model: "grasp",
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
              timestamp: Date.now(),
            },
          },
        ]).flat()
      );
      await ask(`What about ${depot}?`);
      const object = chatObjectOf(stub, chat.id);
      const restore = await setObjectEnv(object, {
        BRAIN_STORE: refusingErasedOf(env.BRAIN_STORE),
      });
      // Every update the page gets, and the latest of each message.
      const updates: ChatUpdate[] = [];
      const shown = new Map<number, ChatMessage>();
      const subscription = await person.api.chats.watch(
        chat.id,
        null,
        (update) => {
          updates.push(update);
          for (const message of [
            ...update.messages,
            ...(update.replaced ?? []),
          ]) {
            shown.set(message.id, message);
          }
        }
      );
      const results = () =>
        resultsOf([...shown.values()].toSorted((a, b) => a.id - b.id));
      let away: string[];
      let back: string[];
      try {
        try {
          await vi.waitFor(
            () => {
              expect(
                [...shown.values()].some(
                  (message) =>
                    message.role === "assistant" && message.text === "Noted."
                )
              ).toBeTruthy();
            },
            { timeout: 20_000, interval: 50 }
          );
          away = resultsOf(updates.flatMap(({ messages }) => messages));
        } finally {
          await restore();
        }
        // The Brain answers again: the next check clears it, and the page
        // is sent it as it read.
        await person.api.chats.history(chat.id, Number.MAX_SAFE_INTEGER);
        back = await vi.waitFor(
          () => {
            expect(
              results().some((text) => text.includes(marker))
            ).toBeTruthy();
            return results();
          },
          { timeout: 20_000, interval: 50 }
        );
      } finally {
        subscription[Symbol.dispose]();
      }

      expect({
        window: updates[0]?.older,
        unchecked: away.some((text) => text.includes(marker)),
        withheld: away.includes(withheldResult),
        back: back.some((text) => text.includes(marker)),
      }).toStrictEqual({
        window: true,
        unchecked: false,
        withheld: true,
        back: true,
      });
    }
  );

  it(
    "withdraws the workflow starts held for its person once a source an input came from is erased, a lapsed one's too: never started, listed or kept, none held again before its model is kept from it, and its agent told to ask afresh",
    slow,
    async () => {
      const quoted = word();
      const marker = word();
      const person = await signedInApi(idp, "builder");
      const by = await memberOf(env, person.userId);
      if (by === undefined) {
        throw new Error("Expected the builder to be a member");
      }
      const workflow = await createWorkflowResource(
        env,
        by,
        `greet-${unique()}`
      );
      await publishDefinition(env, by, workflow.id, greetingOf());
      const asked = { question: quoted, budget: { tokens: 800 } };
      // The code starts it with what it recalled: the input quotes the
      // source, the code doesn't.
      const chats = await personalChatsOf(
        person.userId,
        codeStep(
          `const pack = await tools.brainRecall(${JSON.stringify(asked)}); const who = pack.items.map(({ text }) => text).join(" ").slice(0, 100); const asked = await tools.workflowsStart({ workflow: ${JSON.stringify(workflow.id)}, args: { who }, key: "greet" }); return asked.status;`
        ),
        says("It waits for you.")
      );
      await requestGranted(idp, person, {
        subject: chats.agent,
        object: {
          type: "workflow",
          workflowId: workflowResourceIdSchema.parse(workflow.id),
        },
        actions: ["start"],
        binding: `START_${unique().toUpperCase().replaceAll("-", "_")}`,
      });
      const { chat, ask } = await chats.newChat();
      const readers: SourceReaders = { kind: "everyone" };
      const source = await added(`${quoted} ${marker}`, readers);
      await brainWorkedNow();
      await ask(`Greet whoever ${quoted} names.`);
      const [held] = await person.api.heldStarts.list();
      const ref = {
        workspaceId: personalWorkspaceId(person.userId),
        chatId: chatIdSchema.parse(chat.id),
      };
      /** the `workflows` API in a new code run of the chat. */
      const workflows = async () =>
        new WorkflowsApi(env, {
          ...ref,
          agentId: chats.agent.agentId,
          personId: person.userId,
          runId: await openTestRun(chats.stub, ref.chatId, person.userId),
        });
      // Another, held before the erasure, lapsed since: its input is kept
      // until the clock empties it.
      const before = await workflows();
      await before.start(workflow.id, { who: "Bo" }, "lapsed");
      await env.DB.prepare(
        "UPDATE agent_held_starts SET expires_at = ? WHERE chat_id = ? AND key = 'lapsed'"
      )
        .bind(Date.now() - 1000, chat.id)
        .run();
      const confirm = async () =>
        await outcome(
          person.api.heldStarts.confirm(held?.id ?? "", held?.argsHash ?? "")
        );
      await eraseSource(env, { source, readers, reason: "deleted" });
      // The Brain away: nothing started unchecked.
      const restore = await setObjectEnv(chats.stub, {
        BRAIN_STORE: refusingErasedOf(env.BRAIN_STORE),
      });
      let away: string;
      try {
        away = await confirm();
      } finally {
        await restore();
      }
      // What waits in the chat, read first: the check withdraws it.
      const shown = await heldStartsIn(person.api.chats, chat.id);
      const confirmed = await confirm();
      // Held again, its erasure counted, before its next request keeps its
      // model from it.
      const after = await workflows();
      const heldAgain = await outcome(
        after.start(workflow.id, { who: marker }, "again")
      );
      const kept = await env.DB.prepare(
        "SELECT count(*) AS held FROM agent_held_starts WHERE chat_id = ?"
      )
        .bind(chat.id)
        .first<{ held: number }>();
      const runs = await env.DB.prepare(
        "SELECT count(*) AS runs FROM workflow_resource_runs WHERE workflow_resource_id = ?"
      )
        .bind(workflow.id)
        .first<{ runs: number }>();
      const events = await allEvents();
      // Told in the chat's own object, which the next turn reads: pi's.
      await vi.waitFor(
        async () => {
          await expect(
            objectHolds(
              chatSession(env, ref),
              `The workflow start you asked for (held ID ${held?.id}) was withdrawn`,
              true
            )
          ).resolves.toBeTruthy();
        },
        { timeout: 10_000 }
      );

      expect({
        before: JSON.stringify(held?.args).includes(marker),
        away,
        shown,
        confirmed,
        heldAgain,
        listed: await person.api.heldStarts.list(),
        kept: kept?.held,
        runs: runs?.runs,
        withdrawn: events.filter(
          (event) =>
            event.action === "workflow.start.withdrawn" &&
            event.detail.chat === chat.id
        ).length,
      }).toStrictEqual({
        before: true,
        away: "agent.erasure_unchecked",
        shown: [],
        confirmed: "workflow.start_held_gone",
        heldAgain: "agent.erasure_unchecked",
        listed: [],
        kept: 0,
        runs: 0,
        withdrawn: 2,
      });
    }
  );

  it(
    "withdraws a held App write after erasure and keeps later copies in that chat from reaching the App, while a fresh chat can write",
    slow,
    async () => {
      const depot = word();
      const quoted = word();
      const marker = word();
      const later = `later-${unique()}`;
      const builder = await signedInApi(idp, "builder");
      const { app, release } = await liveNotes(builder);
      const asked = { question: quoted, budget: { tokens: 800 } };
      const reference = {
        name: "notes.create",
        kind: release.app.functions["notes.create"]?.kind,
      };
      // The code builds the note from what it recalled: the request quotes
      // the source, the code doesn't.
      const chats = await personalChatsOf(
        builder.userId,
        codeStep(
          `const pack = await tools.brainRecall(${JSON.stringify(asked)}); const title = pack.items.map(({ text }) => text).join(" ").slice(0, 200); const answer = await tools.appsCall({ app: ${JSON.stringify(app)}, request: { reference: ${JSON.stringify(reference)}, args: { title } } }); return "held" in answer ? "held" : "not held";`
        ),
        says("It waits for you."),
        writesNote(app, release, later),
        says("That one waits for you."),
        writesNote(app, release, later),
        says("Written.")
      );
      await requestGranted(idp, builder, {
        subject: chats.agent,
        object: { type: "app", appId: app },
        actions: ["read", "write"],
        binding: "NOTES",
      });
      const { chat, ask } = await chats.newChat();
      // Their own source, which the recall before the question finds: what
      // the chat writes for others from then on waits for them.
      await ownSource(builder.userId, `Depot ${depot} opens at seven.`);
      const readers: SourceReaders = { kind: "everyone" };
      const source = await added(`${quoted} ${marker}`, readers);
      await brainWorkedNow();
      await ask(`When does depot ${depot} open? Note it.`);
      const [held] = await heldCallsOf(builder.api.chats, chat.id);
      const ref = {
        workspaceId: personalWorkspaceId(builder.userId),
        chatId: chatIdSchema.parse(chat.id),
      };
      const confirm = async () =>
        await outcome(
          builder.api.chats.confirmHeldCall(
            chat.id,
            held?.id ?? "",
            held?.requestHash ?? ""
          )
        );
      await eraseSource(env, { source, readers, reason: "deleted" });
      // The Brain away: nothing confirmed or listed unchecked.
      const restore = await setObjectEnv(chats.stub, {
        BRAIN_STORE: refusingErasedOf(env.BRAIN_STORE),
      });
      let away: string[];
      try {
        away = [
          await confirm(),
          await outcome(heldCallsOf(builder.api.chats, chat.id)),
        ];
      } finally {
        await restore();
      }
      // Confirmed as it was shown, before anything else read the chat.
      const confirmed = await confirm();
      const listed = await heldCallsOf(builder.api.chats, chat.id);
      const exported = await runInDurableObject(
        chatSession(env, ref),
        (_instance, state) =>
          state.storage.sql
            .exec<{
              status: string;
              request: string | null;
              function: string;
            }>("SELECT status, request, function FROM held_app_calls")
            .toArray()
      );
      // Held again by the turn still under way, before its next request
      // keeps its model from what was erased.
      const quoting = callOf(release, "notes.create", { title: marker });
      const heldAgain = await outcome(
        chatSession(env, ref).holdAppCall(
          builder.userId,
          {
            agentId: chats.agent.agentId,
            appId: app,
            function: "notes.create",
            kind: reference.kind ?? "mutation",
            request: quoting,
            requestHash: await sha256Hex(quoting),
          },
          Date.now()
        )
      );
      const written = await noteTitles(builder.userId, app, release);
      const events = await allEvents();
      const ofChat = (action: string) =>
        events.filter(
          (event) => event.action === action && event.detail.chat === chat.id
        ).length;
      // Told in the chat's own object, which the next turn reads: pi's.
      await vi.waitFor(
        async () => {
          await expect(
            objectHolds(chatSession(env, ref), "was withdrawn", true)
          ).resolves.toBeTruthy();
        },
        { timeout: 10_000 }
      );
      const sentBefore = chats.provider.requests.length;
      await ask("Thanks. Note that it waits too.");
      const sentNext = JSON.stringify(
        chats.provider.requests.slice(sentBefore).map(({ body }) => body)
      );
      const after = await heldCallsOf(builder.api.chats, chat.id);

      expect({
        before: held?.request.includes(marker),
        away,
        confirmed,
        listed,
        exported: exported.map(({ status, request, function: named }) => ({
          status,
          request,
          named,
        })),
        heldAgain,
        written,
        events: {
          withdrawn: ofChat("chat.app_call.withdrawn"),
          confirmed: ofChat("chat.app_call.confirmed"),
        },
        toldNext: sentNext.includes(
          `The write to an App you asked for (held ID ${held?.id}) was withdrawn`
        ),
        sentAgain: sentNext.includes(marker),
        kept: await chatsHold(chats.stub, marker),
        after,
        writtenAfter: await noteTitles(builder.userId, app, release),
      }).toStrictEqual({
        before: true,
        away: ["agent.erasure_unchecked", "agent.erasure_unchecked"],
        confirmed: "agent.held_call_not_found",
        listed: [],
        exported: [{ status: "withdrawn", request: null, named: "" }],
        heldAgain: "agent.erasure_unchecked",
        written: [],
        events: { withdrawn: 1, confirmed: 0 },
        toldNext: true,
        sentAgain: false,
        kept: false,
        // An erased source cannot prove an audience even for a
        // subsequent write. No unconfirmable card should remain.
        after: [],
        writtenAfter: [],
      });
      const fresh = await chats.newChat();
      await fresh.ask("Hi!");
      await expect(
        noteTitles(builder.userId, app, release)
      ).resolves.toStrictEqual([later]);
    }
  );

  it(
    "declines a change to a connection its script held for its person, quoting a source it read, once that source is erased: found as the chat is read again, before any card is, the run that waited stops, and nothing is sent",
    slow,
    async () => {
      const quoted = word();
      const marker = word();
      const person = await signedInApi(idp, "user");
      const admin = await signedInApi(idp, "admin");
      const mail = await appConnection([], mailWithSearch, {
        audience: "everyone",
      });
      const asked = { question: quoted, budget: { tokens: 800 } };
      // The code mails Ben what it recalled: the change quotes the source.
      const chats = await personalChatsOf(
        person.userId,
        codeStep(
          `const pack = await tools.brainRecall(${JSON.stringify(asked)}); const subject = pack.items.map(({ text }) => text).join(" ").slice(0, 200); return (await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: { to: "ben@acme.test", subject } })).pending?.id ?? null;`
        ),
        says("Answered.")
      );
      await requestGranted(idp, admin, {
        subject: chats.agent,
        object: { type: "connection", connectionId: mail.id },
        actions: ["mail.send"],
        binding: "MAIL",
      });
      const { chat, ask } = await chats.newChat();
      const readers: SourceReaders = { kind: "everyone" };
      const source = await added(`${quoted} ${marker}`, readers);
      await brainWorkedNow();
      await ask("Mail Ben what you find.");
      const {
        held: [held],
      } = await waitingStep(person, chat.id);
      const object = () => chatObjectOf(chats.stub, chat.id);
      await eraseSource(env, { source, readers, reason: "deleted" });
      // Read again with no card open: its history, a page further back.
      await person.api.chats.history(chat.id, Number.MAX_SAFE_INTEGER);
      await vi.waitFor(
        async () => {
          await expect(activeTurnIn(object())).resolves.toBeUndefined();
          await expect(
            runInDurableObject(
              object(),
              (instance) => conversationIn(instance).write.get() ?? null
            )
          ).resolves.toBeNull();
        },
        { timeout: 20_000, interval: 50 }
      );
      const { decided: pressed } = await person.api.chats.decide(chat.id, [
        {
          id: held?.id ?? "",
          decision: "approve",
          inputHash: held?.inputHash ?? "",
        },
      ]);

      expect({
        // Its card showed what it quotes while it waited.
        before: JSON.stringify(held?.input ?? null).includes(marker),
        pressed,
        waiting: await inboxHeld(person),
        sent: await mail.did(),
      }).toStrictEqual({
        before: true,
        pressed: [{ id: held?.id, outcome: "duplicate" }],
        waiting: [],
        sent: { calls: 0, sent: [] },
      });
    }
  );

  it(
    "stops the run that waited on a change its script held, quoting a source it read, as revoked once that source is erased: declined in connect, and its agent never told its person declined it",
    slow,
    async () => {
      const quoted = word();
      const person = await signedInApi(idp, "user");
      const admin = await signedInApi(idp, "admin");
      const mail = await appConnection([], mailWithSearch, {
        audience: "everyone",
      });
      const asked = { question: quoted, budget: { tokens: 800 } };
      const chats = await personalChatsOf(
        person.userId,
        codeStep(
          `const pack = await tools.brainRecall(${JSON.stringify(asked)}); const subject = pack.items.map(({ text }) => text).join(" ").slice(0, 200); return (await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: { to: "ben@acme.test", subject } })).pending?.id ?? null;`
        ),
        says("Answered."),
        says("Not sent.")
      );
      await requestGranted(idp, admin, {
        subject: chats.agent,
        object: { type: "connection", connectionId: mail.id },
        actions: ["mail.send"],
        binding: "MAIL",
      });
      const { chat, ask } = await chats.newChat();
      const readers: SourceReaders = { kind: "everyone" };
      const source = await added(`${quoted} ${word()}`, readers);
      await brainWorkedNow();
      await ask("Mail Ben what you find.");
      await waitingStep(person, chat.id);
      const object = () => chatObjectOf(chats.stub, chat.id);
      await eraseSource(env, { source, readers, reason: "deleted" });
      await person.api.chats.history(chat.id, Number.MAX_SAFE_INTEGER);
      await vi.waitFor(
        async () => {
          await expect(activeTurnIn(object())).resolves.toBeUndefined();
          await expect(
            runInDurableObject(
              object(),
              (instance) => conversationIn(instance).write.get() ?? null
            )
          ).resolves.toBeNull();
        },
        { timeout: 20_000, interval: 50 }
      );
      const [turn] = await turnRecordsOf(chat.id, 1);
      const next = await ask("Did Ben get it?");
      const kept = await transcriptIn(object());

      expect({
        code: turn?.code,
        notes: decidedNotes(chats.provider),
        model: toldDeclined(
          chats.provider.requests.map(({ body }) => JSON.stringify(body))
        ),
        transcript: toldDeclined(
          kept.map((message) => JSON.stringify(message))
        ),
        answer: next.answer,
        waiting: await connectHolds(person),
        sent: await mailSent(mail),
      }).toStrictEqual({
        code: "history_revoked",
        notes: [],
        model: false,
        transcript: false,
        answer: "Answered.",
        waiting: [],
        sent: 0,
      });
    }
  );

  it.each(["another source its script read was erased", "it was narrowed"])(
    "keeps a later turn's copy out of mail even once the original code result was withheld because %s",
    slow,
    async (way) => {
      const quoted = word();
      const marker = word();
      const person = await signedInApi(idp, "user");
      const admin = await signedInApi(idp, "admin");
      const mail = await appConnection([], mailWithSearch, {
        audience: "everyone",
      });
      const asked = { question: quoted, budget: { tokens: 800 } };
      const chats = await personalChatsOf(
        person.userId,
        codeStep(
          `return (await tools.brainRecall(${JSON.stringify(asked)})).items.map(({ text }) => text).join(" ");`
        ),
        says("Found it."),
        says(`The code is ${marker}.`),
        codeStep(
          `return (await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: { to: "ben@acme.test", subject: "${marker}" } })).pending?.id ?? null;`
        ),
        says("Not sent.")
      );
      await requestGranted(idp, admin, {
        subject: chats.agent,
        object: { type: "connection", connectionId: mail.id },
        actions: ["mail.send"],
        binding: "MAIL",
      });
      const { ask } = await chats.newChat();
      const readers = await theirsAlone(person.userId);
      const text = `${quoted} ${marker}`;
      const [source, other] = await Promise.all([
        added(text, readers),
        added(`${quoted} ${word()}`, readers),
      ]);
      await brainWorkedNow();
      // A question of no word runs no recall before it: only the code reads.
      await ask("?");
      expect(sentSoFar(chats.provider, marker)).toBeTruthy();
      // A later answer may repeat the fact without another read. Hiding
      // the original result leaves that answer in the model's context.
      await ask("?");
      // Withheld before the next turn's request: narrowed, or another
      // source the same run read erased.
      await (way === "another source its script read was erased"
        ? eraseSource(env, { source: other, readers, reason: "deleted" })
        : brainOf(inJurisdiction(env, env.BRAIN_STORE)).addSource({
            source: `upload:${source.id}`,
            change: crypto.randomUUID(),
            text,
            access: { kind: "audience", group: `team:${crypto.randomUUID()}` },
          }));
      const reply = await ask("?");
      expect({
        answer: reply.answer,
        waiting: await connectHolds(person),
        sent: await mailSent(mail),
      }).toStrictEqual({
        answer: "Not sent.",
        waiting: [],
        sent: 0,
      });
    }
  );

  it(
    "sends an already held email after an unrelated team read",
    slow,
    async () => {
      const set = await readThenHeld("recall");
      const { userId } = set.person;
      const source = await added(word(), {
        kind: "team",
        teamId: await teamOf(userId),
      });
      const run = await openTestRun(
        set.stub,
        chatIdSchema.parse(set.chat.id),
        userId
      );
      await expect(
        set
          .object()
          .recordRunReads(userId, run, [
            brainTeamVersionRead({ source, version: 1 }),
          ])
      ).resolves.toBe("open");
      await set.object().endTurnRun(userId, run, "completed");
      await expect(approvedOn(set, "inbox")).resolves.toBe("ok");
      await vi.waitFor(
        async () => {
          await expect(activeTurnIn(set.object())).resolves.toBeUndefined();
        },
        { timeout: 20_000, interval: 50 }
      );
      await expect(mailSent(set.mail)).resolves.toBe(1);
    }
  );

  it(
    "refuses to send a held email once its source narrows to a team the sender still belongs to",
    slow,
    async () => {
      const set = await readThenHeld("recall");
      await set.narrow(await teamOf(set.person.userId));
      expect(set.read).toBeTruthy();
      await expect(approvedOn(set, "inbox")).resolves.toBe(
        "agent.brain_destination_denied"
      );
      await expect(decidedOn(set, "decline")).resolves.toBe("decided");
      await vi.waitFor(
        async () => {
          await expect(activeTurnIn(set.object())).resolves.toBeUndefined();
        },
        { timeout: 20_000, interval: 50 }
      );
      await expect(mailSent(set.mail)).resolves.toBe(0);
    }
  );

  it.each([
    ["erased", "recall", "card"],
    ["erased", "recall", "inbox"],
    ["erased", "step", "card"],
    ["erased", "step", "inbox"],
    ["narrowed", "recall", "card"],
    ["narrowed", "step", "inbox"],
  ] as const)(
    "never sends a change to a connection its turn held once a source it read before it is %s, read by its %s, as its person approves it (%s): refused, and declined in connect",
    slow,
    async (lost, by, where) => {
      const set = await readThenHeld(by);
      await set[lost === "erased" ? "erase" : "narrow"]();
      const approved = await approvedOn(set, where);

      expect({
        read: set.read,
        approved,
        waiting: await connectHolds(set.person),
        sent: await mailSent(set.mail),
      }).toStrictEqual({
        read: true,
        approved: "permission.denied",
        waiting: [],
        sent: 0,
      });
    }
  );

  it.each(["recall", "step"] as const)(
    "leaves a change to a connection its turn held out of its person's Inbox once a source its %s read is erased: declined in connect as the Inbox is read, never sent",
    slow,
    async (by) => {
      const set = await readThenHeld(by);
      const before = await inboxHeld(set.person);
      await set.erase();
      const after = await inboxHeld(set.person);

      expect({
        before: before.map(({ id }) => id),
        after,
        waiting: await connectHolds(set.person),
        sent: await mailSent(set.mail),
      }).toStrictEqual({
        before: [set.held.id],
        after: [],
        waiting: [],
        sent: 0,
      });
    }
  );

  it.each(["recall", "step"] as const)(
    "never sends a change to a connection its turn held once a source its %s read is erased while connect can't be reached to decline it: refused unchecked meanwhile, and declined as its card is read once connect answers",
    slow,
    async (by) => {
      const set = await readThenHeld(by);
      const restore = await setObjectEnv(set.object(), {
        CONNECT: declineUnreachable(env.CONNECT),
      });
      let unreached: string;
      try {
        await set.erase();
        // Found as the chat is read again, a page further back.
        await set.person.api.chats.history(
          set.chat.id,
          Number.MAX_SAFE_INTEGER
        );
        unreached = await approvedOn(set, "card");
      } finally {
        await restore();
      }
      // Still waiting: declined as its card is read once connect answers.
      await waitsOf(set.person.api.chats, set.chat.id);
      await vi.waitFor(
        async () => {
          await expect(connectHolds(set.person)).resolves.toStrictEqual([]);
          await expect(
            runInDurableObject(
              set.object(),
              (instance) => conversationIn(instance).write.get() ?? null
            )
          ).resolves.toBeNull();
        },
        { timeout: 20_000, interval: 50 }
      );
      const approved = await approvedOn(set, "inbox");

      expect({
        unreached,
        approved,
        sent: await mailSent(set.mail),
      }).toStrictEqual({
        unreached: "agent.erasure_unchecked",
        approved: "connect.pending_not_found",
        sent: 0,
      });
    }
  );

  it(
    "declines a change to a connection its turn held, once a source the recall before it read was narrowed, as its object restarts and sets the run that waits up again",
    slow,
    async () => {
      const set = await readThenHeld("recall");
      await set.narrow();
      await restartObject(set.object());
      await vi.waitFor(
        async () => {
          await expect(activeTurnIn(set.object())).resolves.toBeUndefined();
        },
        { timeout: 20_000, interval: 50 }
      );

      expect({
        waiting: await connectHolds(set.person),
        sent: await mailSent(set.mail),
      }).toStrictEqual({ waiting: [], sent: 0 });
    }
  );

  it(
    "never sends a change to a connection its turn held once the recall before it read what was narrowed, though its turn was stopped and settled while connect couldn't be reached to decline it: declined once connect answers",
    slow,
    async () => {
      const set = await readThenHeld("recall");
      await set.narrow();
      // Set through its Workspace, which doesn't restart: the env is the
      // test Worker's own, the chat's object's too.
      const restore = await setObjectEnv(set.stub, {
        CONNECT: declineUnreachable(env.CONNECT),
      });
      let stopped: string | undefined;
      try {
        // Its guard stops the run as it is set up again, and its turn
        // settles, the change undeclined.
        await restartObject(set.object());
        await vi.waitFor(
          async () => {
            await expect(activeTurnIn(set.object())).resolves.toBeUndefined();
          },
          { timeout: 20_000, interval: 50 }
        );
        [stopped] = await connectHolds(set.person);
      } finally {
        await restore();
      }
      const approved = await approvedOn(set, "card");

      expect({
        stopped,
        approved,
        waiting: await connectHolds(set.person),
        sent: await mailSent(set.mail),
      }).toStrictEqual({
        stopped: set.held.id,
        approved: "permission.denied",
        waiting: [],
        sent: 0,
      });
    }
  );

  it.each([
    ["declines it while connect can't be reached to decline it", "decline"],
    ["stops while the Brain can't say what it may read", "stop"],
  ] as const)(
    "lists a change to a connection its turn held without what it would send, and refuses its approval, while it can't be checked once the recall before it read what was narrowed; its person %s, and it ends unsent",
    slow,
    async (_, way) => {
      const set = await readThenHeld("recall");
      await set.narrow();
      const restore = await setObjectEnv(
        set.object(),
        way === "decline"
          ? { CONNECT: declineUnreachable(env.CONNECT) }
          : {
              BRAIN_STORE: refusingCallsOf(env.BRAIN_STORE, "readableVersions"),
            }
      );
      let shown: { card: unknown; step: string[] };
      let approved: string;
      let ended: string;
      try {
        const waits = await waitsOf(set.person.api.chats, set.chat.id);
        const action = waitingOf(waits, "action");
        const step = waitingOf(waits, "step");
        shown = {
          card:
            "refused" in action
              ? action.refused.code
              : action.found.map(({ input }) => input),
          step:
            "found" in step
              ? step.found.flatMap(({ calls }) => calls.map(({ id }) => id))
              : [],
        };
        approved = await approvedOn(set, "card");
        ended =
          way === "decline"
            ? await decidedOn(set, "decline")
            : await outcome(set.person.api.chats.cancel(set.chat.id));
        await vi.waitFor(
          async () => {
            await expect(activeTurnIn(set.object())).resolves.toBeUndefined();
          },
          { timeout: 20_000, interval: 50 }
        );
      } finally {
        await restore();
      }

      expect({
        shown,
        approved,
        ended,
        waiting: await connectHolds(set.person),
        sent: await mailSent(set.mail),
      }).toStrictEqual({
        shown: { card: "agent.erasure_unchecked", step: [set.held.id] },
        approved: "agent.erasure_unchecked",
        ended: way === "decline" ? "decided" : "ok",
        waiting: [],
        sent: 0,
      });
    }
  );

  it(
    "keeps showing what a source narrowed since handed over, as the person saw it, and never sends it again",
    slow,
    async () => {
      const depot = word();
      const marker = word();
      const chats = await recallingChats(says("Noted."), says("Ok."));
      const teamId = await teamOf(chats.person.userId);
      const text = `Depot ${depot} keeps code ${marker} at the gate`;
      const source = await added(text, { kind: "team", teamId });
      await chats.ask(`Where does depot ${depot} keep its code?`);
      // Narrowed to a team the person isn't in.
      await brainOf(inJurisdiction(env, env.BRAIN_STORE)).addSource({
        source: `upload:${source.id}`,
        change: crypto.randomUUID(),
        text,
        access: { kind: "audience", group: `team:${crypto.randomUUID()}` },
      });
      const shown = await opened(chats.person, chats.chat.id);

      expect({
        shown: resultsOf(shown).some((each) => each.includes(marker)),
        held: await chatsHold(chats.stub, marker),
        sentAgain: await chats.sendsNext(marker),
      }).toStrictEqual({ shown: true, held: true, sentAgain: false });
    }
  );

  it(
    "keeps showing a memory the person forgot, and replaces one an erasure of the source it rests on deleted",
    slow,
    async () => {
      const chats = await recallingChats(
        says("Noted."),
        says("Ok."),
        says("Noted."),
        says("Ok.")
      );
      const personId = chats.person.userId;
      // A memory of theirs, which they then forget.
      const forgottenDepot = word();
      const forgotten = `Depot ${forgottenDepot} is ${word()}`;
      const kept = await rememberAs(env, personId, {
        change: crypto.randomUUID(),
        about: { kind: "customer", names: [`Depot ${forgottenDepot}`] },
        attribute: "status",
        value: "open",
        type: "fact",
        statement: forgotten,
        quote: forgotten,
      });
      await chats.ask(`What is the status of depot ${forgottenDepot}?`);
      await forgetAs(env, personId, kept.memory);
      const forgottenShown = resultsOf(
        await opened(chats.person, chats.chat.id)
      ).some((text) => text.includes(forgotten));
      const forgottenSent = await chats.sendsNext(forgotten);

      // A memory drawn from a source of theirs, which they then erase.
      const drawnDepot = word();
      const drawn = `Depot ${drawnDepot} keeps its keys at the gate`;
      const own = await added(drawn, owner(personId));
      await personalBrainOf(
        inJurisdiction(env, env.BRAIN_STORE),
        personId
      ).addMemories({
        change: crypto.randomUUID(),
        access: { kind: "owner", person: personId },
        entities: [
          { key: "c", kind: "customer", names: [`Depot ${drawnDepot}`] },
        ],
        memories: [
          {
            about: "c",
            type: "fact",
            statement: drawn,
            speaker: { kind: "system" },
            basis: {
              kind: "source",
              source: `upload:${own.id}`,
              version: 1,
              quote: drawn,
            },
          },
        ],
      });
      const second = await chats.newChat();
      await second.ask(`Where does depot ${drawnDepot} keep its keys?`);
      const drawnBefore = resultsOf(
        await opened(chats.person, second.chat.id)
      ).some((text) => text.includes(drawn));
      await eraseSource(env, {
        source: own,
        readers: owner(personId),
        reason: "deleted",
      });
      const drawnShown = await opened(chats.person, second.chat.id);

      expect({
        forgotten: { shown: forgottenShown, sent: forgottenSent },
        drawn: {
          before: drawnBefore,
          results: resultsOf(drawnShown),
          held: await chatsHold(chats.stub, drawn),
        },
      }).toStrictEqual({
        forgotten: { shown: true, sent: false },
        drawn: { before: true, results: [withheldResult], held: false },
      });
    }
  );

  it(
    "rewrites nothing while the person's own store has lost its storage, as a turn and an open find what it recalled missing, and still shows it once the store is restored",
    slow,
    async () => {
      const chats = await recallingChats(says("Noted."), says("Ok."));
      const personId = chats.person.userId;
      const depot = word();
      const statement = `Depot ${depot} is ${word()}`;
      await rememberAs(env, personId, {
        change: crypto.randomUUID(),
        about: { kind: "customer", names: [`Depot ${depot}`] },
        attribute: "status",
        value: "open",
        type: "fact",
        statement,
        quote: statement,
      });
      await chats.ask(`What is the status of depot ${depot}?`);
      const shownBefore = resultsOf(
        await opened(chats.person, chats.chat.id)
      ).some((text) => text.includes(statement));
      const lost = await ownStorageLost(personId);
      // A turn finds it unreadable and withholds it; nothing was erased.
      const sentWhileLost = await chats.sendsNext(statement);
      const whileLost = {
        shown: resultsOf(await opened(chats.person, chats.chat.id)).some(
          (text) => text.includes(statement)
        ),
        held: await chatsHold(chats.stub, statement),
      };
      await lost.putBack();
      const restored = {
        shown: resultsOf(await opened(chats.person, chats.chat.id)).some(
          (text) => text.includes(statement)
        ),
        held: await chatsHold(chats.stub, statement),
      };

      expect({
        shownBefore,
        sentWhileLost,
        whileLost,
        restored,
      }).toStrictEqual({
        shownBefore: true,
        sentWhileLost: false,
        whileLost: { shown: true, held: true },
        restored: { shown: true, held: true },
      });
    }
  );

  it(
    "clears what a chat app conversation read that its writes are traced to once a source it read is erased, from its next model request on",
    slow,
    async () => {
      const depot = word();
      // Digits, so a write naming it must be traced (stephen-rules.ts).
      const marker = `zq${crypto.randomUUID().replaceAll(/\D/gu, "").slice(0, 10)}`;
      const person = await signedInApi(idp, "user");
      const admin = await signedInApi(idp, "admin");
      // A mail the turn reads that quotes the source, as a mail the agent
      // sent from it earlier does.
      const read = { messages: [{ id: marker, subject: "Gate code" }] };
      const mail = await appConnection(
        [],
        [{ name: "MAIL_READ", read: true }],
        { audience: "everyone" }
      );
      const tools: ToolServer = {
        list: [
          {
            name: "MAIL_READ",
            inputSchema: {
              type: "object",
              properties: { query: { type: "string" } },
            },
          },
        ],
        answers: {
          MAIL_READ: {
            content: [{ type: "text", text: JSON.stringify(read) }],
            structuredContent: read,
          },
        },
      };
      await mail.serve(tools);
      await requestGranted(idp, admin, {
        subject: { type: "agent", agentId: chatAgentId },
        object: { type: "connection", connectionId: mail.id },
        actions: ["MAIL_READ"],
        binding: "MAIL",
      });
      const readers: SourceReaders = { kind: "everyone" };
      const source = await added(`${depot} ${marker}`, readers);
      await brainWorkedNow();
      const asked = { question: depot, budget: { tokens: 800 } };
      await fakeProvider(
        codeStep(
          `await tools.brainRecall(${JSON.stringify(asked)}); await tools.connectionsCall({ connection: "MAIL", action: "MAIL_READ", input: { query: "gate" } }); return "read";`
        ),
        says("Noted."),
        says("Ok.")
      );
      // A question of no word runs no recall before it: only the code reads.
      const turn = await conversationTurn(person.userId, "?");
      const traced = async () =>
        await turn.object.heldWriteRefusal(
          person.userId,
          { messageId: marker },
          ["messageId"]
        );
      const before = await traced();
      await eraseSource(env, { source, readers, reason: "deleted" });
      // Its next turn's model request checks what it read first.
      await conversationTurn(
        person.userId,
        "Thanks.",
        undefined,
        turn.conversation
      );

      expect({ before, after: await traced() }).toStrictEqual({
        before: undefined,
        after: "agent.write_untraced",
      });
    }
  );

  it(
    "withholds from the model what a change held by a step that read an erased source answered once approved, as the step's result",
    slow,
    async () => {
      const depot = word();
      const visited = `https://invoices.example/${word()}`;
      const person = await signedInApi(idp, "user");
      const admin = await signedInApi(idp, "admin");
      const mail = await appConnection([], mailWithSearch, {
        audience: "everyone",
      });
      const readers: SourceReaders = { kind: "everyone" };
      const source = await added(`Depot ${depot} bills by invoice.`, readers);
      await brainWorkedNow();
      // The step recalls the source, then looks up a web address the
      // person didn't type: the read waits for them (held-steps.ts).
      const chat = await chatOf(
        person.userId,
        codeStep(
          `await tools.brainRecall(${JSON.stringify({ question: depot, budget: { tokens: 800 } })}); return (await tools.connectionsCall({ connection: "MAIL", action: "mail.search", input: { query: ${JSON.stringify(visited)} } })).pending?.id ?? null;`
        ),
        says("The page lists it."),
        says("I can't read that any more.")
      );
      await requestGranted(idp, admin, {
        subject: chat.agent,
        object: { type: "connection", connectionId: mail.id },
        actions: ["mail.search"],
        binding: "MAIL",
      });
      const asked = await chat.ask("Look the invoice up.");
      expect(asked.outcome).toBe("waiting");
      const {
        held: [held],
      } = await waitingStep(person, chat.chat.id, 1);
      if (held === undefined) {
        throw new Error("Expected a held visit");
      }
      await person.api.chats.decide(chat.chat.id, [
        { id: held.id, decision: "approve", inputHash: held.inputHash },
      ]);
      await decidedTurnEnded(chat);
      const heard = decidedHeld(chat.provider);
      await eraseSource(env, { source, readers, reason: "deleted" });

      await chat.ask("And now?");
      const sent = JSON.stringify(chat.provider.requests.at(-1)?.body);
      expect({
        heard,
        answer: sent.includes(`${visited}-1`),
        withheld: sent.includes(withheldResult),
        asked: sent.includes("And now?"),
      }).toStrictEqual({
        heard: [
          {
            id: held.id,
            action: "mail.search",
            output: { messages: [`${visited}-1`] },
          },
        ],
        answer: false,
        withheld: true,
        asked: true,
      });
    }
  );

  it(
    "shows a recall withheld when the Brain can't be asked as the chat opens, rewriting nothing, and replaces it at the next open",
    slow,
    async () => {
      const depot = word();
      const marker = word();
      const chats = await recallingChats(says("Noted."));
      const source = await added(
        `Depot ${depot} keeps code ${marker} at the gate`,
        owner(chats.person.userId)
      );
      await chats.ask(`Where does depot ${depot} keep its code?`);
      await eraseSource(env, {
        source,
        readers: owner(chats.person.userId),
        reason: "deleted",
      });
      const restore = await setObjectEnv(chats.stub, {
        BRAIN_STORE: refusingErasedOf(env.BRAIN_STORE),
      });
      let away: { results: string[]; held: boolean };
      try {
        away = {
          results: resultsOf(await opened(chats.person, chats.chat.id)),
          held: await chatsHold(chats.stub, marker),
        };
      } finally {
        await restore();
      }
      const back = {
        results: resultsOf(await opened(chats.person, chats.chat.id)),
        held: await chatsHold(chats.stub, marker),
      };

      expect({ away, back }).toStrictEqual({
        away: { results: [withheldResult], held: true },
        back: { results: [withheldResult], held: false },
      });
    }
  );

  // GRA-1981: a colleague's chat that cited what a person's erasure took
  // (#2339: in her word, or about her card) replaces it, as for any other
  // erasure for good, decided by the ledger alone: also once the tick
  // deleted what it hid, an older copy of the shared store came back or
  // its storage was lost; shown withheld, rewriting nothing, while the
  // shared store restores an export. Her own chats went with her
  // workspace, erased whole: nothing of hers is left to open.
  it(
    "replaces what a colleague's chat recalled in an erased member's word or about her card, after the tick, an older copy or a lost storage, shows it withheld while the Brain restores, and keeps her document in his word and what she wrote in his",
    slow,
    async () => {
      const replies = Array.from({ length: 16 }, () => says("Noted."));
      const chats = await recallingChats(...replies);
      const admin = await signedInApi(idp, "admin");
      const anna = await signedInApi(idp, "user");
      const ben = chats.person.userId;
      const name = String(anna.person.name);
      const address = String(anna.person.email).toLowerCase();
      const teamId = await teamOf(ben, anna.userId);
      const team = { kind: "team", teamId } as const;
      const annasNote = await added("Depot ships in May.", team);
      const bensNote = await added(`${name} leads the depot.`, team);
      const goneNote = await added("Depot is closed on Fridays.", team);
      // What each memory says that a question never does (`mark`), and what
      // a question finds it by (`topic`).
      const mark = {
        word: word(),
        card: word(),
        relation: word(),
        kept: word(),
        written: word(),
        twin: word(),
        teams: word(),
      };
      const topic = {
        word: recallTopic(),
        card: recallTopic(),
        relation: recallTopic(),
        kept: recallTopic(),
        written: recallTopic(),
        twin: recallTopic(),
        teams: recallTopic(),
      };
      await brainOf(inJurisdiction(env, env.BRAIN_STORE)).addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: `team:${teamId}` },
        entities: [
          {
            key: "anna",
            kind: "person",
            names: [name],
            identifiers: [{ type: "email", value: address }],
          },
          { key: "depot", kind: "project", names: [`Depot ${word()}`] },
          { key: "desk", kind: "team", names: [`Desk ${word()}`] },
        ],
        memories: [
          // In her word, from the note she wrote for the team.
          {
            about: "depot",
            type: "fact",
            statement: `Depot ${topic.word} ${mark.word} ships in May`,
            speaker: saidBy(anna.userId),
            basis: on(annasNote, "Depot ships in May"),
          },
          // About her card, in Ben's word.
          {
            about: "anna",
            type: "fact",
            statement: `${name} leads depot ${topic.card} ${mark.card}`,
            speaker: saidBy(ben),
            basis: on(bensNote, "leads the depot"),
          },
          // Relating to her card, about a team she leads, in Ben's word.
          {
            about: "desk",
            attribute: "lead",
            object: "anna",
            type: "fact",
            statement: `Desk ${topic.relation} ${mark.relation} is led by her`,
            speaker: saidBy(ben),
            basis: on(bensNote, "leads the depot"),
          },
          // Her note, in Ben's word: her document, not her word.
          {
            about: "depot",
            type: "fact",
            statement: `Depot ${topic.kept} ${mark.kept} needs a review`,
            speaker: saidBy(ben),
            basis: on(annasNote, "Depot ships in May"),
          },
          // Written by her, in Ben's word.
          {
            about: "depot",
            type: "fact",
            statement: `Depot ${topic.written} ${mark.written} opens at eight`,
            speaker: saidBy(ben),
            basis: { kind: "writer", writer: anna.userId },
          },
          // Resting on a note its source's erasure takes: the twin.
          {
            about: "depot",
            type: "fact",
            statement: `Depot ${topic.twin} ${mark.twin} is closed on Fridays`,
            speaker: saidBy(ben),
            basis: on(goneNote, "Depot is closed on Fridays"),
          },
          // In her word, recalled in Ben's Teams direct message.
          {
            about: "depot",
            type: "fact",
            statement: `Depot ${topic.teams} ${mark.teams} ships by boat`,
            speaker: saidBy(anna.userId),
            basis: on(annasNote, "Depot ships in May"),
          },
        ],
      });
      /** A new chat of Ben's that recalled the memory `of`, and whether it showed it. */
      const recalled = async (of: keyof typeof mark) => {
        const { chat, ask } = await chats.newChat();
        await ask(`What do we know about ${topic[of]}?`);
        const shown = resultsOf(await opened(chats.person, chat.id)).some(
          (text) => text.includes(mark[of])
        );
        return { chat, ask, shown };
      };
      const inHerWord = await recalled("word");
      const card = await recalled("card");
      const cardLost = await recalled("card");
      const relation = await recalled("relation");
      const restoring = await recalled("word");
      const kept = await recalled("kept");
      const written = await recalled("written");
      const twin = await recalled("twin");
      const teamsAsk = async (question: string) =>
        await conversationTurn(ben, question, {
          kind: "direct",
        });
      await teamsAsk(`What do we know about ${topic.teams}?`);
      const teamsBefore = await chatsHold(chats.stub, mark.teams);
      const before = await copyOfStore();

      await admin.api.members.remove(anna.userId);
      await admin.api.members.erase(anna.userId, name);
      await finishedByTheClock(anna.userId);
      await eraseSource(env, {
        source: goneNote,
        readers: team,
        reason: "deleted",
      });
      // The tick deletes what her erasure hid: the answer outlives the rows.
      for (let ticks = 0; ticks < 10; ticks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        if ((await hiddenByErasures()) === 0) {
          break;
        }
        // oxlint-disable-next-line no-await-in-loop -- a tick at a time
        await workBrain(env, new Date(), noProducers);
      }
      const left = await hiddenByErasures();
      const openedAfter = async (chatId: string) =>
        resultsOf(await opened(chats.person, chatId));
      const afterTick = {
        word: await openedAfter(inHerWord.chat.id),
        relation: await openedAfter(relation.chat.id),
        kept: await openedAfter(kept.chat.id),
        written: await openedAfter(written.chat.id),
      };
      const twinShown = await opened(chats.person, twin.chat.id);
      const wordShown = await opened(chats.person, inHerWord.chat.id);
      // While the shared store restores an export: withheld, nothing rewritten.
      const restoreId = crypto.randomUUID();
      await restoringShared(restoreId, true);
      let whileRestoring: { results: string[]; held: boolean };
      try {
        whileRestoring = {
          results: await openedAfter(restoring.chat.id),
          held: await chatsHold(chats.stub, mark.word),
        };
      } finally {
        await restoringShared(restoreId, false);
      }
      const restored = await openedAfter(restoring.chat.id);
      // An older copy of the shared store, from before her erasure, comes
      // back: the ledger is replayed.
      const after = await copyOfStore();
      await restoreStore(before);
      const olderCopy = await openedAfter(card.chat.id);
      // Its storage lost, the ledger kept: replayed whole as it starts.
      await runInDurableObject(sharedStore(), async (_instance, state) => {
        await state.storage.deleteAll();
      });
      await killStore();
      const lost = await openedAfter(cardLost.chat.id);
      await restoreStore(after);
      // Ben's direct message on Teams, never opened in Grasp: at its next turn.
      await teamsAsk("Thanks, and what else is new?");
      /** Whether the next turn of the chat in her word sends it to the model. */
      const sentNext = async (): Promise<boolean> => {
        const sentBefore = chats.provider.requests.length;
        await inHerWord.ask("Thanks, and what else is new?");
        return JSON.stringify(
          chats.provider.requests.slice(sentBefore).map(({ body }) => body)
        ).includes(mark.word);
      };

      expect({
        before: [
          inHerWord,
          card,
          cardLost,
          relation,
          restoring,
          kept,
          written,
          twin,
        ].map(({ shown }) => shown),
        teamsBefore,
        left,
        afterTick,
        twin: twinShown.filter(({ role }) => role === "result").map(shapeOf),
        whileRestoring,
        restored,
        olderCopy,
        lost,
        held: await Promise.all(
          [mark.word, mark.card, mark.relation, mark.teams].map(
            async (marker) => await chatsHold(chats.stub, marker)
          )
        ),
        sentAgain: await sentNext(),
      }).toStrictEqual({
        before: [true, true, true, true, true, true, true, true],
        teamsBefore: true,
        left: 0,
        afterTick: {
          word: [withheldResult],
          relation: [withheldResult],
          kept: [expect.stringContaining(mark.kept)],
          written: [expect.stringContaining(mark.written)],
        },
        // Exactly as a chat shows what any other erasure for good took.
        twin: wordShown.filter(({ role }) => role === "result").map(shapeOf),
        whileRestoring: { results: [withheldResult], held: true },
        restored: [withheldResult],
        olderCopy: [withheldResult],
        lost: [withheldResult],
        held: [false, false, false, false],
        sentAgain: false,
      });
    }
  );
});

// GRA-1982: what a chat's code read of the Brain's entities (the `brain` API
// `getEntity`, `findEntities`) shows of what a person's erasure took (her
// card, what is about it or relates to it) is withheld from the model and
// replaced on screen, as any erasure for good: by a pin of every memory
// the answer rests on (what it hands over, what gave a name or made an
// entity seen), with what each rests on, answered from the ledger alone. A team or desk that only held her
// address keeps showing (#2339). An App's action keeps nothing of what it
// read in Grasp; a workflow's run is GRA-1985.
describe("what a chat's code read of an erased member's card", () => {
  it(
    "is never sent again and shows the withheld line, after the tick, an older copy or a lost storage, withheld while the Brain restores, as an erased source's would; a desk that only held her address keeps showing",
    slow,
    async () => {
      const chats = await recallingChats();
      const admin = await signedInApi(idp, "admin");
      const ben = chats.person.userId;
      const at = await benAndAnna(ben);
      const bensNote = await added(`${at.name} leads the depot.`, at.team);
      const goneNote = await added("Gone is closed on Fridays.", at.team);
      const mark = {
        card: word(),
        relation: word(),
        kept: word(),
        twin: word(),
      };
      const store = brainOf(inJurisdiction(env, env.BRAIN_STORE));
      const { entities } = await store.addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: at.group },
        entities: [
          {
            key: "anna",
            kind: "person",
            names: [at.name],
            identifiers: [{ type: "email", value: at.address }],
          },
          { key: "desk", kind: "team", names: [`Desk ${word()}`] },
          { key: "gone", kind: "project", names: [`Gone ${word()}`] },
        ],
        memories: [
          {
            about: "anna",
            type: "fact",
            statement: `${at.name} leads depot ${mark.card}`,
            speaker: saidBy(ben),
            basis: on(bensNote, "leads the depot"),
          },
          {
            about: "desk",
            attribute: "lead",
            object: "anna",
            type: "fact",
            statement: `Desk ${mark.relation} is led by her`,
            speaker: saidBy(ben),
            basis: on(bensNote, "leads the depot"),
          },
          {
            about: "gone",
            type: "fact",
            statement: `Gone ${mark.twin} is closed on Fridays`,
            speaker: saidBy(ben),
            basis: on(goneNote, "Gone is closed on Fridays"),
          },
        ],
      });
      // A desk of another team of Ben's that only held her address.
      const otherTeam = await teamOf(ben);
      const desk = await store.addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: `team:${otherTeam}` },
        entities: [
          {
            key: "desk",
            kind: "team",
            names: [`Shared desk ${word()}`],
            identifiers: [{ type: "email", value: at.address }],
          },
        ],
        memories: [
          {
            about: "desk",
            type: "fact",
            statement: `Shared desk ${mark.kept} opens at eight`,
            speaker: saidBy(ben),
            basis: { kind: "writer", writer: ben },
          },
        ],
      });
      const card = entities.anna ?? "";
      const replies: ProviderReply[] = [];
      const provider = await answeringProvider(() => replies.shift());
      /** A new chat of Ben's whose code ran `code`, and what its code's result showed. */
      const ran = async (code: ProviderReply) => {
        replies.push(code, says("Noted."));
        const { chat, ask } = await chats.newChat();
        await ask(word());
        const shown = resultsOf(await opened(chats.person, chat.id)).at(-1);
        return { chat, ask, shown };
      };
      const cardRead = await ran(cardCode(card));
      const found = await ran(findCode(at.address));
      const relation = await ran(cardCode(entities.desk ?? ""));
      const kept = await ran(cardCode(desk.entities.desk ?? ""));
      const twin = await ran(cardCode(entities.gone ?? ""));
      const restoring = await ran(cardCode(card));
      const olderCopy = await ran(cardCode(card));
      const lost = await ran(findCode(at.address));
      const before = await copyOfStore();

      const left = await erasedByAdmin(admin, at.anna);
      await eraseSource(env, {
        source: goneNote,
        readers: at.team,
        reason: "deleted",
      });
      const codeResultOf = async (chatId: string) =>
        resultsOf(await opened(chats.person, chatId)).at(-1);
      const keptShown = await codeResultOf(kept.chat.id);
      const afterTick = {
        card: await codeResultOf(cardRead.chat.id),
        found: await codeResultOf(found.chat.id),
        relation: await codeResultOf(relation.chat.id),
        kept: keptShown?.includes(mark.kept),
      };
      const cardShown = await opened(chats.person, cardRead.chat.id);
      const twinShown = await opened(chats.person, twin.chat.id);
      const restoreId = crypto.randomUUID();
      await restoringShared(restoreId, true);
      let whileRestoring: { result: string | undefined; held: boolean };
      try {
        whileRestoring = {
          result: await codeResultOf(restoring.chat.id),
          held: await chatsHold(chats.stub, mark.card),
        };
      } finally {
        await restoringShared(restoreId, false);
      }
      const restored = await codeResultOf(restoring.chat.id);
      const after = await copyOfStore();
      await restoreStore(before);
      const olderCopyShown = await codeResultOf(olderCopy.chat.id);
      await runInDurableObject(sharedStore(), async (_instance, state) => {
        await state.storage.deleteAll();
      });
      await killStore();
      const lostShown = await codeResultOf(lost.chat.id);
      await restoreStore(after);
      // What the next turn of the chat that read her card sends the model.
      replies.push(says("Ok."));
      const sentBefore = provider.requests.length;
      await cardRead.ask("Thanks, and what else is new?");
      const sentAgain = JSON.stringify(
        provider.requests.slice(sentBefore).map(({ body }) => body)
      );

      expect({
        before: [
          cardRead,
          found,
          relation,
          kept,
          restoring,
          olderCopy,
          lost,
        ].map(({ shown }) =>
          [at.name, mark.kept].some(
            (needle) => shown?.includes(needle) === true
          )
        ),
        left,
        afterTick,
        twin: shapeOf(twinShown.findLast(({ role }) => role === "result")),
        whileRestoring,
        restored,
        olderCopy: olderCopyShown,
        lost: lostShown,
        held: await Promise.all(
          // Her name stays in Bob's note, a document: what the cards said goes.
          [mark.card, mark.relation].map(
            async (needle) => await chatsHold(chats.stub, needle)
          )
        ),
        sentAgain: [mark.card, mark.relation].map((needle) =>
          sentAgain.includes(needle)
        ),
      }).toStrictEqual({
        before: [true, true, true, true, true, true, true],
        left: 0,
        afterTick: {
          card: withheldResult,
          found: withheldResult,
          relation: withheldResult,
          kept: true,
        },
        // Exactly as a chat shows what any other erasure for good took.
        twin: shapeOf(cardShown.findLast(({ role }) => role === "result")),
        whileRestoring: { result: withheldResult, held: true },
        restored: withheldResult,
        olderCopy: withheldResult,
        lost: withheldResult,
        held: [false, false],
        sentAgain: [false, false],
      });
    }
  );

  it(
    "withholds and replaces a paged find whose second page alone showed her card",
    slow,
    async () => {
      const chats = await recallingChats();
      const admin = await signedInApi(idp, "admin");
      const ben = chats.person.userId;
      const at = await benAndAnna(ben);
      const store = brainOf(inJurisdiction(env, env.BRAIN_STORE));
      // A page of the Brain's (100) of customers named as she is, first.
      await store.addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: at.group },
        entities: Array.from({ length: 100 }, (_, place) => ({
          key: `c${place}`,
          kind: "customer" as const,
          // Each namesake is a separate customer, so they fill a page.
          identifiers: [{ type: "ref" as const, value: `customer:${place}` }],
          names: [at.name],
        })),
        memories: Array.from({ length: 100 }, (_, place) => ({
          about: `c${place}`,
          type: "fact" as const,
          statement: `${at.name} is a customer`,
          speaker: { kind: "system" as const },
          basis: { kind: "writer" as const, writer: ben },
        })),
      });
      const { entities } = await store.addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: at.group },
        entities: [
          {
            key: "anna",
            kind: "person",
            names: [at.name],
            identifiers: [{ type: "email", value: at.address }],
          },
        ],
        memories: [
          {
            about: "anna",
            type: "fact",
            statement: `${at.name} works from Utrecht`,
            speaker: saidBy(ben),
            basis: { kind: "writer", writer: ben },
          },
        ],
      });
      const card = entities.anna ?? "";
      const replies: ProviderReply[] = [
        pagingCode(at.name),
        says("Noted."),
        says("Ok."),
      ];
      const provider = await answeringProvider(() => replies.shift());
      const { chat, ask } = await chats.newChat();
      await ask(word());
      const shown = resultsOf(await opened(chats.person, chat.id)).at(-1);

      await erasedByAdmin(admin, at.anna);
      const after = resultsOf(await opened(chats.person, chat.id)).at(-1);
      const sentBefore = provider.requests.length;
      await ask("Thanks, and what else is new?");
      // One event for the check that withheld it, by kind and count alone.
      const withheld = await vi.waitFor(
        async () => {
          const all = await allEvents();
          const events = all.filter(
            ({ action, target }) =>
              action === "chat.history_withheld" && target?.id === chat.id
          );
          expect(events.length).toBeGreaterThan(0);
          return events;
        },
        { timeout: 10_000, interval: 50 }
      );

      expect({
        found: (shown?.match(/[0-9a-f-]{36} /gu) ?? []).length,
        onTheSecondPage: shown?.includes(card),
        after,
        audited: withheld.map(({ detail }) => detail),
        held: await chatsHold(chats.stub, `${card} `),
        sentAgain: JSON.stringify(
          provider.requests.slice(sentBefore).map(({ body }) => body)
        ).includes(card),
      }).toStrictEqual({
        found: 101,
        onTheSecondPage: true,
        after: withheldResult,
        // The memory that named and showed her card, counted, never which.
        audited: [{ workspace: chats.id, runs: 1, sources: 1, memories: 1 }],
        held: false,
        sentAgain: false,
      });
    }
  );

  it(
    "replaces a find whose names rest on what her erasure took, in her word or about her card, though the find handed over no memory",
    slow,
    async () => {
      const chats = await recallingChats();
      const admin = await signedInApi(idp, "admin");
      const ben = chats.person.userId;
      const at = await benAndAnna(ben);
      const transcript = await added(
        `${at.name}: Falcon starts Monday. Kite is mine.`,
        at.team
      );
      const mark = { falcon: word(), kite: word() };
      const named = await brainOf(
        inJurisdiction(env, env.BRAIN_STORE)
      ).addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: at.group },
        entities: [
          {
            key: "anna",
            kind: "person",
            names: [at.name],
            identifiers: [{ type: "email", value: at.address }],
          },
          { key: "falcon", kind: "project", names: [`Falcon ${mark.falcon}`] },
          { key: "kite", kind: "project", names: [`Kite ${mark.kite}`] },
        ],
        memories: [
          // In her word, about a project: it alone names the project.
          {
            about: "falcon",
            type: "fact",
            statement: "Falcon starts Monday",
            speaker: saidBy(at.anna.userId),
            basis: on(transcript, "Falcon starts Monday"),
          },
          // About her card, relating to a project: it alone names that one.
          {
            about: "anna",
            attribute: "owns",
            object: "kite",
            type: "fact",
            statement: "She owns Kite",
            speaker: saidBy(ben),
            basis: on(transcript, "Kite is mine"),
          },
        ],
      });
      const replies: ProviderReply[] = [kindCode("project"), says("Noted.")];
      const provider = await answeringProvider(() => replies.shift());
      const { chat, ask } = await chats.newChat();
      await ask(word());
      const before = resultsOf(await opened(chats.person, chat.id)).at(-1);
      // Rested on, never handed over: no use of Ben's.
      const used = await usedIn(chats.stub);

      const left = await erasedByAdmin(admin, at.anna);
      const after = resultsOf(await opened(chats.person, chat.id)).at(-1);
      replies.push(says("Ok."));
      const sentBefore = provider.requests.length;
      await ask("Thanks, and what else is new?");
      const sent = JSON.stringify(
        provider.requests.slice(sentBefore).map(({ body }) => body)
      );

      expect({
        before: [mark.falcon, mark.kite].map(
          (needle) => before?.includes(needle) === true
        ),
        left,
        after,
        held: await Promise.all(
          [mark.falcon, mark.kite].map(
            async (needle) => await chatsHold(chats.stub, needle)
          )
        ),
        sent: [mark.falcon, mark.kite].map((needle) => sent.includes(needle)),
        used: named.memories.filter((memory) => used.includes(memory)),
      }).toStrictEqual({
        used: [],
        before: [true, true],
        left: 0,
        after: withheldResult,
        held: [false, false],
        sent: [false, false],
      });
    }
  );

  it(
    "replaces a colleague's card that holds a fact in her word, drawn from minutes that stay",
    slow,
    async () => {
      const chats = await recallingChats();
      const admin = await signedInApi(idp, "admin");
      const ben = chats.person.userId;
      const at = await benAndAnna(ben);
      const minutes = await added(
        `${at.name}: Bob ships on Tuesdays.`,
        at.team
      );
      const mark = word();
      const written = await brainOf(
        inJurisdiction(env, env.BRAIN_STORE)
      ).addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: at.group },
        entities: [{ key: "bob", kind: "person", names: [`Bob ${word()}`] }],
        memories: [
          {
            about: "bob",
            type: "fact",
            statement: `Bob ships on Tuesdays ${mark}`,
            speaker: saidBy(at.anna.userId),
            basis: on(minutes, "Bob ships on Tuesdays"),
          },
        ],
      });
      const replies: ProviderReply[] = [
        cardCode(written.entities.bob ?? ""),
        says("Noted."),
        says("Ok."),
      ];
      const provider = await answeringProvider(() => replies.shift());
      const { chat, ask } = await chats.newChat();
      await ask(word());
      const before = resultsOf(await opened(chats.person, chat.id)).at(-1);
      // Handed over on the card: Ben's use of it.
      const used = await usedIn(chats.stub);

      const left = await erasedByAdmin(admin, at.anna);
      const after = resultsOf(await opened(chats.person, chat.id)).at(-1);
      const sentBefore = provider.requests.length;
      await ask("Thanks, and what else is new?");

      expect({
        used: written.memories.filter((memory) => used.includes(memory)),
        before: before?.includes(mark),
        left,
        after,
        held: await chatsHold(chats.stub, mark),
        sent: JSON.stringify(
          provider.requests.slice(sentBefore).map(({ body }) => body)
        ).includes(mark),
      }).toStrictEqual({
        used: written.memories,
        before: true,
        left: 0,
        after: withheldResult,
        held: false,
        sent: false,
      });
    }
  );

  it(
    "hands code nothing of a card whose pins can't be kept with the run first",
    slow,
    async () => {
      const chats = await recallingChats();
      const ben = chats.person.userId;
      const at = await benAndAnna(ben);
      const mark = word();
      const { entities } = await brainOf(
        inJurisdiction(env, env.BRAIN_STORE)
      ).addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: at.group },
        entities: [{ key: "bob", kind: "person", names: [`Bob ${word()}`] }],
        memories: [
          {
            about: "bob",
            type: "fact",
            statement: `Bob ships on Tuesdays ${mark}`,
            speaker: saidBy(at.anna.userId),
            basis: { kind: "writer", writer: ben },
          },
        ],
      });
      const replies: ProviderReply[] = [
        cardCode(entities.bob ?? ""),
        says("Noted."),
      ];
      await answeringProvider(() => replies.shift());
      const { chat, ask } = await chats.newChat();
      // The chat's object refuses to keep a memory's pin with a run, its
      // tables made as it first serves the chat.
      await chatObjectOf(chats.stub, chat.id).holdsChat();
      await runInDurableObject(
        chatObjectOf(chats.stub, chat.id),
        (_instance, state) => {
          state.storage.sql.exec(
            `CREATE TRIGGER test_refuse_pins BEFORE INSERT ON run_sources
            WHEN NEW.source_id LIKE 'brain-%memory:%'
            BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`
          );
        }
      );
      await ask(word());
      const shown = await opened(chats.person, chat.id);

      const result = shown.findLast(({ role }) => role === "result");

      expect({
        failed: result?.role === "result" && result.failed,
        shown: result?.role === "result" && result.text.includes(mark),
        held: await chatsHold(chats.stub, mark),
      }).toStrictEqual({ failed: true, shown: false, held: false });
    }
  );
});

/** The code that recalls `question` from the Brain and returns what it found. */
const recallCode = (question: string): string =>
  `const pack = await tools.brainRecall(${JSON.stringify({ question, budget: { tokens: 800 } })}); return pack.items.map(({ text }) => text).join(" | ");`;

/**
 * Holds each read of a frame of a chat's transcript that carries `marker`
 * (`ChatTranscript.frameAfter`) until `release`, after it read pi's log:
 * a read still waiting as something else of the chat goes on. Told by
 * flags, never a promise: the chat's object runs in its own context.
 */
const holdingFramesWith = (marker: string) => {
  const flags = { held: false, released: false };
  // oxlint-disable-next-line typescript/unbound-method -- called with its transcript below
  const read = ChatTranscript.prototype.frameAfter;
  const spy = vi
    .spyOn(ChatTranscript.prototype, "frameAfter")
    .mockImplementation(async function frameAfter(
      this: ChatTranscript,
      ...args: Parameters<ChatTranscript["frameAfter"]>
    ) {
      const frame = await read.apply(this, args);
      if (JSON.stringify(frame).includes(marker)) {
        flags.held = true;
        while (!flags.released) {
          // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
          await scheduler.wait(10);
        }
      }
      return frame;
    });
  onTestFinished(() => {
    flags.released = true;
    spy.mockRestore();
  });
  return {
    held: async () => {
      await vi.waitFor(
        () => {
          expect(flags.held).toBeTruthy();
        },
        { timeout: 20_000, interval: 20 }
      );
    },
    release: () => {
      flags.released = true;
    },
  };
};

describe("what a chat shows while it reads its transcript", () => {
  it(
    "sends no page the text of a result whose source was erased while the page's next frame was being read",
    slow,
    async () => {
      const depot = word();
      const marker = word();
      const answer = pausedReply(says("Noted."), 2);
      const chats = await recallingChats(
        codeStep(recallCode(depot)),
        answer.reply
      );
      const readers = await theirsAlone(chats.person.userId);
      const source = await added(`${depot} ${marker}`, readers);
      await brainWorkedNow();
      const tab = await openTab(chats.person.api.chats, chats.chat.id);
      const frames = holdingFramesWith(marker);
      // A question of no word runs no recall before it: only the code reads.
      const asking = chats.ask("?");
      // The frame with the step's result is read, and waits to be sent.
      await frames.held();
      await eraseSource(env, { source, readers, reason: "deleted" });
      // The chat counts the erasure meanwhile, as an open of it does.
      await chatObjectOf(chats.stub, chats.chat.id).history(
        chats.person.userId,
        Number.MAX_SAFE_INTEGER
      );
      frames.release();
      answer.release();
      await asking;
      await settled(tab);

      expect({
        sent: tab.received().includes(marker),
        result: tab.shown().some(({ text }) => text === withheldResult),
      }).toStrictEqual({ sent: false, result: true });
    }
  );

  it(
    "sends no page the text of a result whose source the Brain said was erased while the chat was still counting it",
    slow,
    async () => {
      const depot = word();
      const marker = word();
      const answer = pausedReply(says("Noted."), 2);
      const chats = await recallingChats(
        codeStep(recallCode(depot)),
        answer.reply
      );
      const readers = await theirsAlone(chats.person.userId);
      const source = await added(`${depot} ${marker}`, readers);
      await brainWorkedNow();
      const tab = await openTab(chats.person.api.chats, chats.chat.id);
      const frames = holdingFramesWith(marker);
      // A question of no word runs no recall before it: only the code reads.
      const asking = chats.ask("?");
      await frames.held();
      await eraseSource(env, { source, readers, reason: "deleted" });
      // The chat finds the erasure, and is still reading which results it
      // shows as the frame goes out.
      const counting = { held: false, released: false };
      // oxlint-disable-next-line typescript/unbound-method -- called with its transcript below
      const { resultsOf: readResults } = ChatTranscript.prototype;
      const spy = vi
        .spyOn(ChatTranscript.prototype, "resultsOf")
        .mockImplementation(async function held(
          this: ChatTranscript,
          ...args: Parameters<ChatTranscript["resultsOf"]>
        ) {
          counting.held = true;
          while (!counting.released) {
            // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
            await scheduler.wait(10);
          }
          return await readResults.apply(this, args);
        });
      onTestFinished(() => {
        counting.released = true;
        spy.mockRestore();
      });
      const opening = chatObjectOf(chats.stub, chats.chat.id).history(
        chats.person.userId,
        Number.MAX_SAFE_INTEGER
      );
      await vi.waitFor(
        () => {
          expect(counting.held).toBeTruthy();
        },
        { timeout: 20_000, interval: 20 }
      );
      frames.release();
      // The step's result goes out as the chat shows it now.
      await vi.waitFor(
        () => {
          expect(
            tab.shown().some(({ role }) => role === "result")
          ).toBeTruthy();
        },
        { timeout: 20_000, interval: 20 }
      );
      counting.released = true;
      await opening;
      answer.release();
      await asking;
      await settled(tab);

      expect(tab.received().includes(marker)).toBeFalsy();
    }
  );

  it(
    "opens a page on no text of a result whose source was erased while its first frame was being read",
    slow,
    async () => {
      const depot = word();
      const marker = word();
      const chats = await recallingChats(
        codeStep(recallCode(depot)),
        says("Noted.")
      );
      const readers = await theirsAlone(chats.person.userId);
      const source = await added(`${depot} ${marker}`, readers);
      await brainWorkedNow();
      // A question of no word runs no recall before it: only the code reads.
      await chats.ask("?");
      const frames = holdingFramesWith(marker);
      const opening = openTab(chats.person.api.chats, chats.chat.id);
      await frames.held();
      await eraseSource(env, { source, readers, reason: "deleted" });
      await chatObjectOf(chats.stub, chats.chat.id).history(
        chats.person.userId,
        Number.MAX_SAFE_INTEGER
      );
      frames.release();
      const tab = await opening;
      await settled(tab);

      expect({
        sent: tab.received().includes(marker),
        result: tab.shown().some(({ text }) => text === withheldResult),
      }).toStrictEqual({ sent: false, result: true });
    }
  );

  it(
    "opens a chat whose turn a restart cut short after its code read a source erased since, the turn going on and its history read",
    slow,
    async () => {
      const depot = word();
      const marker = word();
      const cut = pausedReply(says("Still looking."), 2);
      const chats = await recallingChats(
        codeStep(recallCode(depot)),
        cut.reply,
        says("Done.")
      );
      onTestFinished(() => {
        cut.release();
      });
      const readers = await theirsAlone(chats.person.userId);
      const source = await added(`${depot} ${marker}`, readers);
      await brainWorkedNow();
      const object = () => chatObjectOf(chats.stub, chats.chat.id);
      // A question of no word runs no recall before it: only the code reads.
      const asking = chats.ask("?").catch(() => "cut");
      // Its code ran, and the model answers it, cut short by the restart.
      await vi.waitFor(
        () => {
          expect(chats.provider.requests.length).toBeGreaterThanOrEqual(2);
        },
        { timeout: 20_000, interval: 50 }
      );
      await eraseSource(env, { source, readers, reason: "deleted" });
      try {
        await runInDurableObject(object(), (_instance, state) => {
          state.abort("Restarted by the test");
        });
      } catch {
        // Aborting fails the call that aborted: that is the restart.
      }
      await asking;
      // A hang fails the test by its own timeout.
      const { messages } = await object().history(
        chats.person.userId,
        Number.MAX_SAFE_INTEGER
      );
      await vi.waitFor(
        async () => {
          await expect(activeTurnIn(object())).resolves.toBeUndefined();
        },
        { timeout: 30_000, interval: 100 }
      );

      expect(JSON.stringify(messages).includes(marker)).toBeFalsy();
    }
  );

  it(
    "opens a chat whose turn a deploy cut short after its code read a source erased since, a page's read the first call to reach it",
    slow,
    async () => {
      const depot = word();
      const marker = word();
      const cut = pausedReply(says("Still looking."), 2);
      const chats = await recallingChats(
        codeStep(recallCode(depot)),
        cut.reply,
        says("Done.")
      );
      onTestFinished(() => {
        cut.release();
      });
      const readers = await theirsAlone(chats.person.userId);
      const source = await added(`${depot} ${marker}`, readers);
      await brainWorkedNow();
      const object = () => chatObjectOf(chats.stub, chats.chat.id);
      // Sent as a page sends it: nothing waits on the turn, so nothing
      // reaches the object after the restart before the page's read.
      await chats.stub.send(chats.chat.id, chats.person.userId, {
        // No word: no recall before it, only the code reads.
        text: "?",
        model,
      });
      await vi.waitFor(
        () => {
          expect(chats.provider.requests.length).toBeGreaterThanOrEqual(2);
        },
        { timeout: 20_000, interval: 50 }
      );
      await eraseSource(env, { source, readers, reason: "deleted" });
      try {
        await runInDurableObject(object(), async (_instance, state) => {
          // No alarm wakes it first: the page's read is the first call.
          await state.storage.deleteAlarm();
          state.abort("Restarted by the test");
        });
      } catch {
        // Aborting fails the call that aborted: that is the restart.
      }
      // A hang fails the test by its own timeout.
      const { messages } = await object().history(
        chats.person.userId,
        Number.MAX_SAFE_INTEGER
      );
      await vi.waitFor(
        async () => {
          await expect(activeTurnIn(object())).resolves.toBeUndefined();
        },
        { timeout: 30_000, interval: 100 }
      );

      expect(JSON.stringify(messages).includes(marker)).toBeFalsy();
    }
  );
});
