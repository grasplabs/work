import { createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { appIdSchema, chatIdSchema } from "@grasp-os/shared/ids";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { chatAgentId } from "../src/agent-scope.ts";
import { appDraftedAt } from "../src/app-drafted.ts";
import { ChannelConversation } from "../src/channel-conversation.ts";
import { undoAction } from "../src/channels/cards.tsx";
import { inertOn } from "../src/channels/inert.ts";
import { channelConversation } from "../src/durable-objects.ts";
import { keepMadeInObject } from "../src/object-drafts.ts";
import {
  decideDependency,
  packagesDecidedNote,
} from "../src/packages/requests.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import { channelWorkspaceId } from "../src/personal-workspace.ts";
import { codeStep, model, pausedReply, says, toolStep } from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import {
  connectionRequestsOf,
  packageRequestsOf,
  workedOf,
} from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { objectIn } from "./loaded-object.ts";
import { appConnection } from "./mail-connection.ts";
import { fakeProvider, fakeProviderFor } from "./model-provider.ts";
import type { FakeProvider } from "./model-provider.ts";
import { named, plain, publish } from "./npm.ts";
import {
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  staffPerson,
  unique,
} from "./sign-in.ts";
import { startedThrough } from "./started-chats.ts";
import {
  conversationTurn,
  handOver,
  holdsBack,
  member,
  memberAnsweredBy,
  mentionIn,
  messageFrom,
  newGroup,
  onGroupRoster,
  post,
  reached,
  teamsConversationOf,
  turnOverIn,
  watched,
} from "./teams-door.ts";

// A conversation with the agent in a chat app is never a chat in Grasp
// (GRA-1919): it has its own object (src/channel-conversation.ts), and
// through the real Teams door, nothing a person, an admin or Grasp staff
// reads in Grasp lists, finds or opens it, and asked for by its ID it
// answers exactly as a chat that doesn't exist; it goes on in Teams with all it was told,
// compacted as any chat; and its person deletes it, and what was kept of
// it, from Settings › Chat apps (`channelAccounts.forgetConversations`).

const idp = mockIdp();

watched();

/** Signing people in, and several turns, can be slow on CI. */
const setUpTime = { timeout: 90_000 };

/** `userId`'s conversations in chat apps, as core's table of them holds them (channel-threads.ts). */
const conversationsOf = async (userId: string): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT chat_id AS id FROM channel_threads WHERE user_id = ? ORDER BY created_at"
  )
    .bind(userId)
    .all<{ id: string }>();
  return results.map(({ id }) => id);
};

/** `userId`'s conversation `chatId` in a chat app: its own object. */
const conversationObject = (userId: string, chatId: string) =>
  channelConversation(env, {
    workspaceId: channelWorkspaceId(userId),
    chatId: chatIdSchema.parse(chatId),
  });

type Api = Awaited<ReturnType<typeof signedInApi>>["api"];

/** Every character but the white space between them, in order. */
const ink = (text: string): string => text.replaceAll(/\s/gu, "");

/** A conversation's object's env, as the test reaches into it. */
const envOf = (instance: object): object => {
  const objectEnv: unknown = Reflect.get(objectIn(instance), "env");
  if (typeof objectEnv !== "object" || objectEnv === null) {
    throw new TypeError("The conversation's object has no env");
  }
  return objectEnv;
};

type ConversationStub = ReturnType<typeof conversationObject>;

/**
 * A conversation's object without connect, so forgetting it fails after
 * its Brain part, until the returned function puts it back.
 */
const connectOutOfReach = async (
  stub: ConversationStub
): Promise<() => Promise<void>> => {
  const real: unknown = await runInDurableObject(stub, (instance) => {
    const objectEnv = envOf(instance);
    const was: unknown = Reflect.get(objectEnv, "CONNECT");
    Reflect.set(objectEnv, "CONNECT", {
      declineChatActions: () => {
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

/**
 * `userId`'s conversation `chatId`'s object with connect answering its
 * forgetting's decline only once `open` is called, and everything else as
 * it does: forgetting under way for as long as a test needs. `at.reached`
 * counts the declines that reached it (set inside the object, read here:
 * plain memory, no I/O). `putBack` gives connect back, through a stub made
 * then, so also after a restart (the objects of a test share one env); the
 * test's end opens and puts back too, should it fail first.
 */
const connectWaiting = async (userId: string, chatId: string) => {
  const gate = Promise.withResolvers<boolean>();
  const at = { reached: 0 };
  const real: unknown = await runInDurableObject(
    conversationObject(userId, chatId),
    (instance) => {
      const objectEnv = envOf(instance);
      const was: unknown = Reflect.get(objectEnv, "CONNECT");
      if (typeof was !== "object" || was === null) {
        throw new TypeError("The object has no connect");
      }
      Reflect.set(
        objectEnv,
        "CONNECT",
        new Proxy(was, {
          get: (target, key): unknown =>
            key === "declineChatActions"
              ? async () => {
                  at.reached += 1;
                  await gate.promise;
                  return 0;
                }
              : Reflect.get(target, key),
        })
      );
      return was;
    }
  );
  const open = () => {
    gate.resolve(true);
  };
  const putBack = async () => {
    await runInDurableObject(conversationObject(userId, chatId), (instance) => {
      Reflect.set(envOf(instance), "CONNECT", real);
    });
  };
  onTestFinished(async () => {
    open();
    await putBack();
  });
  return { at, open, putBack };
};

/** What `userId` was recorded deleting of their chats, oldest first. */
const deletionsBy = async (userId: string) => {
  const events = await allEvents();
  return events
    .filter(
      ({ action, actor }) =>
        action.startsWith("chat.") &&
        action.includes("deleted") &&
        actor.type === "person" &&
        actor.userId === userId
    )
    .map(({ action, target, detail }) => ({
      action,
      target: target?.type ?? null,
      deleted: detail.deleted ?? null,
      failed: detail.failed ?? null,
    }));
};

/**
 * Each step of retiring `userId`'s memories, as the audit log has it,
 * oldest first: how it went, and why, when it wasn't their own act.
 */
const retirementsOf = async (userId: string) => {
  const events = await allEvents();
  return events.flatMap(({ action, detail }) =>
    action === "brain.memory.forgotten" && detail.onBehalfOf === userId
      ? [{ outcome: detail.outcome, cause: detail.cause }]
      : []
  );
};

/**
 * One retirement of a memory whose notice its person never saw, as the
 * audit log keeps it: its attempt, then how it went (brain-audited.ts).
 */
const retiredOnce = [
  { outcome: "attempted", cause: "no_asker" },
  { outcome: "done", cause: "no_asker" },
];

/**
 * A member whose Teams direct message saved a memory whose notice Teams
 * holds back for the rest of the test: still unseen when the conversation
 * is forgotten or erased, which retires it (channel-conversation.ts
 * `erasing`), each time its erase runs, recorded in the audit log.
 */
const savedUnseen = async () => {
  const statement = `Depot d${unique()} opens at nine`;
  const person = await member(
    idp,
    toolStep("remember", {
      about: { kind: "customer", name: "Depot" },
      type: "fact",
      statement,
      quote: statement,
    }),
    // The second check (agent-remember.ts): it is theirs.
    says(JSON.stringify({ theirs: true })),
    says("Noted.")
  );
  const thread = person.teams.conversation;
  const notice = await holdsBack(thread, undoAction);
  onTestFinished(notice.letGo);
  await handOver(
    messageFrom(person.teams, {
      text: `${statement} from now on, just so you know.`,
    })
  );
  // A whole turn: the save, its check, the answer and its posting, as
  // channels-held-app-writes.test.ts waits for one.
  await vi.waitFor(
    async () => {
      const { held } = await reached(thread);
      expect(held).toStrictEqual([undoAction]);
    },
    { timeout: 30_000, interval: 50 }
  );
  const [conversation = ""] = await conversationsOf(person.userId);
  const stub = conversationObject(person.userId, conversation);
  await turnOverIn(stub, async () => {
    await Promise.resolve();
  });
  return { ...person, conversation, stub };
};

/** What every request of the session API naming chat `chatId` answers. */
const answersFor = async (api: Api, chatId: string) => ({
  summary: await outcome(api.chats.summary(chatId)),
  watch: await outcome(
    api.chats.watch(chatId, null, () => {
      // Nothing is ever pushed for it.
    })
  ),
  send: await outcome(api.chats.send(chatId, { text: "Hello", model })),
  cancel: await outcome(api.chats.cancel(chatId)),
  rename: await outcome(api.chats.rename(chatId, "Mine now")),
  archive: await outcome(api.chats.archive(chatId)),
  unarchive: await outcome(api.chats.unarchive(chatId)),
  remove: await outcome(api.chats.remove(chatId)),
  attachFile: await outcome(
    api.chats.attachFile(chatId, {
      name: "notes.txt",
      bytes: new TextEncoder().encode("A note."),
    })
  ),
  removeFile: await outcome(api.chats.removeFile(chatId, "file")),
  worked: await outcome(workedOf(api.chats, chatId)),
  packageRequests: await outcome(packageRequestsOf(api.chats, chatId)),
  connectionRequests: await outcome(connectionRequestsOf(api.chats, chatId)),
  grantConnection: await outcome(
    api.chats.grantConnection(chatId, "permission")
  ),
  denyConnection: await outcome(api.chats.denyConnection(chatId, "permission")),
});

/** The titles of `api`'s person's chats, as their list shows them. */
const listedFor = async (api: Api): Promise<string[]> => {
  const listed = await api.chats.list();
  return listed.map(({ title }) => title);
};

/** The titles of `api`'s person's chats, and what a search for `word` finds. */
const shownTo = async (api: Api, word: string) => {
  const found = await api.chats.search(word);
  return {
    listed: await listedFor(api),
    found: found.map(({ chat }) => chat.title),
  };
};

/** The model requests that answered a message saying `text`, the person's own turns only. */
const answering = (provider: FakeProvider, text: string): string[] =>
  provider.requests
    .map(({ body }) => JSON.stringify(body))
    .filter(
      (body) =>
        body.includes(text) &&
        !body.includes("You sort one message a person sent to Stephen")
    );

describe("a conversation with the agent in Teams", setUpTime, () => {
  it("is no chat in Grasp for its person: no list or search shows it, and every address answers as for a chat that doesn't exist", async () => {
    const word = `zebrafish${unique()}`;
    const { api, userId, teams } = await member(idp, says("Noted."));
    await startedThrough(api.chats, "Leave plans");

    await post(messageFrom(teams, { text: `Remember ${word}, please.` }));

    const [conversation] = await conversationsOf(userId);
    if (conversation === undefined) {
      throw new Error("Expected the Teams conversation to be kept");
    }
    const hidden = await answersFor(api, conversation);
    const shown = await shownTo(api, word);
    expect({
      ...shown,
      summary: hidden.summary,
      hidden,
    }).toStrictEqual({
      listed: ["Leave plans"],
      found: [],
      summary: "agent.chat_not_found",
      hidden: await answersFor(api, crypto.randomUUID()),
    });
    // Nothing of it was changed by any of that: it is still there, once.
    await expect(conversationsOf(userId)).resolves.toStrictEqual([
      conversation,
    ]);
  });

  it("is no chat in Grasp for an admin or Grasp staff either", async () => {
    const word = `narwhal${unique()}`;
    const { userId, teams } = await member(idp, says("Noted."));
    const admin = await signedInApi(idp, "admin");
    const staffSession = await signedIn(idp, "grasp-staff", staffPerson());
    const { core } = await openRpc(staffSession);
    const staff = core.authenticate();

    await post(messageFrom(teams, { text: `Remember ${word}, please.` }));

    const [conversation] = await conversationsOf(userId);
    if (conversation === undefined) {
      throw new Error("Expected the Teams conversation to be kept");
    }
    const missing = crypto.randomUUID();
    expect({
      admin: {
        ...(await shownTo(admin.api, word)),
        hidden: await answersFor(admin.api, conversation),
      },
      staff: {
        found: await outcome(staff.chats.search(word)),
        hidden: await answersFor(staff, conversation),
      },
    }).toStrictEqual({
      admin: {
        listed: [],
        found: [],
        hidden: await answersFor(admin.api, missing),
      },
      staff: {
        found: await outcome(staff.chats.search(`${word}-nothing`)),
        hidden: await answersFor(staff, missing),
      },
    });
  });

  it("goes on with what was said before, and once its person deletes it from Settings, starts afresh, their chats in Grasp kept", async () => {
    const badge = `badge-${unique()}`;
    const question = `What is my badge? ${unique()}`;
    const { api, userId, teams, provider } = await member(
      idp,
      says("Noted."),
      says(`It's ${badge}.`),
      says("I don't know it.")
    );
    await startedThrough(api.chats, "Leave plans");

    await post(messageFrom(teams, { text: `My badge is ${badge}.` }));
    await post(messageFrom(teams, { text: question }));
    const [first] = await conversationsOf(userId);
    const remembered = answering(provider, question).every((body) =>
      body.includes(badge)
    );
    const forgot = await api.channelAccounts.forgetConversations();
    const before = answering(provider, question).length;
    await post(messageFrom(teams, { text: question }));
    const afterwards = answering(provider, question).slice(before);
    const now = await conversationsOf(userId);

    expect({
      remembered,
      forgot,
      // Asked again after: the model is told nothing of what went.
      askedAfter: afterwards.length > 0,
      toldAfter: afterwards.some((body) => body.includes(badge)),
      conversations: now.length,
      anew: now[0] !== first,
      listed: await listedFor(api),
      again: await api.channelAccounts.forgetConversations(),
      left: await conversationsOf(userId),
    }).toStrictEqual({
      remembered: true,
      forgot: 1,
      askedAfter: true,
      toldAfter: false,
      conversations: 1,
      anew: true,
      listed: ["Leave plans"],
      again: 1,
      left: [],
    });
  });

  it("gets an answer too long for one message whole and inert, over several, and no message links to a chat in Grasp", async () => {
    // Posted whole where nothing streams: a group chat's thread. Full of
    // what a card would read as a link, which each piece breaks.
    const sentence =
      "Tom & Jerry's <b>invoices</b> are at [the list](https://e.test). ";
    const answer = Array.from(
      { length: 30 },
      (_, at) => `${at}. ${sentence.repeat(40).trim()}`
    ).join("\n\n");
    const { teams } = await member(idp, says(answer));
    const group = newGroup();
    await onGroupRoster(group, [{ person: teams }]);

    await post(mentionIn(teams, group, "Tell me about the invoices."));

    const { activities } = await reached(group);
    const messages = activities.filter(({ type }) => type === "message");
    const said = JSON.stringify(messages);
    const shown = messages
      .flatMap(
        (message) =>
          JSON.stringify(message).match(/"text":"(?:[^"\\]|\\.)*"/gu) ?? []
      )
      .map(
        (field) =>
          z.object({ text: z.string() }).parse(JSON.parse(`{${field}}`)).text
      )
      .join("");
    expect({
      several: messages.length > 1,
      whole: ink(shown).includes(ink(inertOn("teams")(answer))),
      linkForm: shown.includes("]("),
      linksToChat: said.includes("?chat="),
    }).toStrictEqual({
      several: true,
      whole: true,
      linkForm: false,
      linksToChat: false,
    });
  });

  it("is deleted from Settings with every other in one action, recorded once with how many went, and a second click is an action of its own", async () => {
    const { api, userId, teams } = await member(
      idp,
      says("Noted."),
      says("Noted in the group.")
    );
    const group = newGroup();
    await onGroupRoster(group, [{ person: teams }]);
    await post(messageFrom(teams, { text: "Hello." }));
    await post(mentionIn(teams, group, "Hello, group."));
    await startedThrough(api.chats, "Leave plans");

    const counts = [
      await api.channelAccounts.forgetConversations(),
      await api.channelAccounts.forgetConversations(),
    ];

    await vi.waitFor(
      async () => {
        await expect(deletionsBy(userId)).resolves.toHaveLength(2);
      },
      { timeout: 15_000, interval: 200 }
    );
    expect({
      counts,
      left: await conversationsOf(userId),
      recorded: await deletionsBy(userId),
    }).toStrictEqual({
      counts: [2, 0],
      left: [],
      recorded: [
        {
          action: "chat.apps_deleted",
          target: "person",
          deleted: 2,
          failed: 0,
        },
        {
          action: "chat.apps_deleted",
          target: "person",
          deleted: 0,
          failed: 0,
        },
      ],
    });
  });

  it("is gone at once when a step after its Brain part fails, which the Forget says, and finishes by itself once the step works, its row going with the next Forget", async () => {
    const { api, userId, teams } = await member(idp, says("Noted."));
    await post(messageFrom(teams, { text: "Hello." }));
    const [first = ""] = await conversationsOf(userId);
    const stub = conversationObject(userId, first);
    const putBack = await connectOutOfReach(stub);
    let failed: string;
    let refused: string;
    try {
      failed = await outcome(api.channelAccounts.forgetConversations());
      // Gone for its person at once: it takes nothing more.
      refused = await outcome(
        stub.receive({
          personId: userId,
          messageId: `1729${unique()}`,
          text: "Still there?",
          locale: "en",
          request: false,
        })
      );
    } finally {
      await putBack();
    }
    // Its row stays, for its person's erasure to find, until it is done.
    const kept = await conversationsOf(userId);
    // Its alarm finishes it, and then has nothing more to do.
    const finished = await runDurableObjectAlarm(stub);
    const again = await runDurableObjectAlarm(stub);
    const forgotten = await api.channelAccounts.forgetConversations();

    await vi.waitFor(
      async () => {
        await expect(deletionsBy(userId)).resolves.toHaveLength(1);
      },
      { timeout: 15_000, interval: 200 }
    );
    const recorded = await deletionsBy(userId);
    expect({
      failed: failed !== "ok",
      refused,
      kept,
      finished,
      again,
      forgotten,
      left: await conversationsOf(userId),
      recorded: recorded.map(({ deleted, failed: notDeleted }) => ({
        deleted,
        failed: notDeleted,
      })),
    }).toStrictEqual({
      failed: true,
      refused: "agent.chat_not_found",
      kept: [first],
      finished: true,
      again: false,
      forgotten: 1,
      left: [],
      recorded: [{ deleted: 1, failed: 0 }],
    });
  });

  it("is forgotten once when asked again between two of its conversations: the one already erased is neither counted again nor keeps who asked", async () => {
    const { api, userId, teams } = await member(
      idp,
      says("Noted."),
      says("Noted in the group.")
    );
    const group = newGroup();
    await onGroupRoster(group, [{ person: teams }]);
    await post(messageFrom(teams, { text: "Hello." }));
    await post(mentionIn(teams, group, "Hello, group."));
    const conversations = await conversationsOf(userId);
    const gates = new Map(
      conversations.map((id) => [id, Promise.withResolvers<boolean>()])
    );
    // Set inside the conversations' objects, read here: plain memory, no
    // I/O. Each conversation as the first call reached it (its alarm may
    // reach it again).
    const reachedAt: string[] = [];
    // Connect answers each conversation's forgetting once its gate opens
    // (the objects of a test share one env).
    const real: unknown = await runInDurableObject(
      conversationObject(userId, conversations[0] ?? ""),
      (instance) => {
        const objectEnv = envOf(instance);
        const was: unknown = Reflect.get(objectEnv, "CONNECT");
        Reflect.set(objectEnv, "CONNECT", {
          declineChatActions: async ({ chatId }: { chatId: string }) => {
            if (!reachedAt.includes(chatId)) {
              reachedAt.push(chatId);
            }
            await gates.get(chatId)?.promise;
            return 0;
          },
        });
        return was;
      }
    );
    const reachedSoFar = async (count: number) => {
      await vi.waitFor(
        () => {
          expect(reachedAt).toHaveLength(count);
        },
        { timeout: 15_000, interval: 20 }
      );
    };

    const first = api.channelAccounts.forgetConversations();
    let second: unknown;
    let deleted: number;
    try {
      // The first call erased one conversation, and is at the other's connect.
      await reachedSoFar(1);
      gates.get(reachedAt[0] ?? "")?.resolve(true);
      await reachedSoFar(2);
      second = await outcome(api.channelAccounts.forgetConversations());
    } finally {
      for (const gate of gates.values()) {
        gate.resolve(true);
      }
      deleted = await first;
      await runInDurableObject(
        conversationObject(userId, conversations[0] ?? ""),
        (instance) => {
          Reflect.set(envOf(instance), "CONNECT", real);
        }
      );
    }

    const kept = await Promise.all(
      conversations.map(
        async (id) =>
          await runInDurableObject(
            conversationObject(userId, id),
            (_instance, state) => state.storage.kv.get("forget") ?? null
          )
      )
    );
    expect({
      second,
      deleted,
      kept,
      left: await conversationsOf(userId),
      recorded: await deletionsBy(userId),
    }).toStrictEqual({
      second: "agent.delete_under_way",
      deleted: 2,
      kept: [null, null],
      left: [],
      recorded: [
        {
          action: "chat.apps_deleted",
          target: "person",
          deleted: 2,
          failed: 0,
        },
      ],
    });
  });

  it("still forgets, and records, those it reached when another of them fails, which the next click forgets", async () => {
    const { api, userId, teams } = await member(
      idp,
      says("Noted."),
      says("Noted in the group.")
    );
    const group = newGroup();
    await onGroupRoster(group, [{ person: teams }]);
    await post(messageFrom(teams, { text: "Hello." }));
    await post(mentionIn(teams, group, "Hello, group."));
    const before = await conversationsOf(userId);
    // The second conversation reached fails to be forgotten. Counted
    // inside the conversations' objects, read here: plain memory, no I/O.
    const calls = { count: 0 };
    // oxlint-disable-next-line typescript/unbound-method -- called with its object below
    const forgetting = ChannelConversation.prototype.forget;
    const forget = vi
      .spyOn(ChannelConversation.prototype, "forget")
      .mockImplementation(async function forget(
        this: ChannelConversation,
        ...args
      ) {
        calls.count += 1;
        if (calls.count === 2) {
          throw new Error("The conversation's object is out of reach");
        }
        return await forgetting.apply(this, args);
      });
    let failed: string;
    let left: string[];
    try {
      failed = await outcome(api.channelAccounts.forgetConversations());
      left = await conversationsOf(userId);
    } finally {
      forget.mockRestore();
    }
    const again = await api.channelAccounts.forgetConversations();

    await vi.waitFor(
      async () => {
        await expect(deletionsBy(userId)).resolves.toHaveLength(2);
      },
      { timeout: 15_000, interval: 200 }
    );
    const recorded = await deletionsBy(userId);
    expect({
      failed: failed !== "ok",
      left: left.length,
      leftWasThere: before.includes(left[0] ?? ""),
      again,
      after: await conversationsOf(userId),
      recorded: recorded.map(({ deleted }) => deleted),
    }).toStrictEqual({
      failed: true,
      left: 1,
      leftWasThere: true,
      again: 1,
      after: [],
      recorded: [1, 1],
    });
  });

  it("is deleted once when asked again, or woken by its alarm, while its delete is under way: the second Forget says so, and its deletion and the retirement of what it saved unseen are each recorded once", async () => {
    const { api, userId, conversation, stub } = await savedUnseen();
    const connect = await connectWaiting(userId, conversation);
    // Set inside the conversation's object, read here: plain memory, no I/O.
    const at = { alarm: false };

    const first = api.channelAccounts.forgetConversations();
    // The first is at connect, past the Brain, before the second asks.
    await vi.waitFor(
      () => {
        expect(connect.at.reached).toBe(1);
      },
      { timeout: 15_000, interval: 20 }
    );
    const second = await outcome(api.channelAccounts.forgetConversations());
    // Its alarm fires while connect still holds the first, as it does a
    // minute on when the deletions outside it take that long: run here,
    // with no clock, and flagged once it has read its mark of the delete.
    const woken = runInDurableObject(stub, async (instance) => {
      const alarm = instance.alarm();
      at.alarm = true;
      await alarm;
    });
    await vi.waitFor(
      () => {
        expect(at.alarm).toBeTruthy();
      },
      { timeout: 15_000, interval: 20 }
    );
    connect.open();
    const deleted = await first;
    // The alarm's own run of the steps, had it started one, reached
    // connect before it could end.
    await woken;
    await connect.putBack();

    // Every outbox drained first (`allEvents`): a stray second event would
    // be in the log by now.
    const recorded = await deletionsBy(userId);
    expect({
      second,
      deleted,
      reached: connect.at.reached,
      recorded,
      retired: await retirementsOf(userId),
    }).toStrictEqual({
      second: "agent.delete_under_way",
      deleted: 1,
      reached: 1,
      recorded: [
        {
          action: "chat.apps_deleted",
          target: "person",
          deleted: 1,
          failed: 0,
        },
      ],
      retired: retiredOnce,
    });
  });

  it("is still deleted, once, when its object restarts while its delete is under way: its alarm finishes it, and the next Forget records it", async () => {
    const { api, userId, conversation, stub } = await savedUnseen();
    const connect = await connectWaiting(userId, conversation);

    const first = outcome(api.channelAccounts.forgetConversations());
    await vi.waitFor(
      () => {
        expect(connect.at.reached).toBe(1);
      },
      { timeout: 15_000, interval: 20 }
    );
    // Restarted where it is, as an eviction or a deploy does: the Forget
    // fails, and nothing in memory is left of its steps.
    await runInDurableObject(stub, (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    const failed = await first;
    connect.open();
    await connect.putBack();
    const again = conversationObject(userId, conversation);
    // Its row stays, for its person's erasure to find, until it is done.
    const kept = await conversationsOf(userId);
    // Its alarm finishes it, and then has nothing more to do.
    const finished = await runDurableObjectAlarm(again);
    const after = await runDurableObjectAlarm(again);
    const forgotten = await api.channelAccounts.forgetConversations();

    await vi.waitFor(
      async () => {
        await expect(deletionsBy(userId)).resolves.toHaveLength(1);
      },
      { timeout: 15_000, interval: 200 }
    );
    expect({
      failed: failed !== "ok",
      kept,
      finished,
      after,
      forgotten,
      left: await conversationsOf(userId),
      recorded: await deletionsBy(userId),
      retired: await retirementsOf(userId),
    }).toStrictEqual({
      failed: true,
      kept: [conversation],
      finished: true,
      after: false,
      forgotten: 1,
      left: [],
      recorded: [
        {
          action: "chat.apps_deleted",
          target: "person",
          deleted: 1,
          failed: 0,
        },
      ],
      retired: retiredOnce,
    });
  });

  it("is erased once when its person's erasure comes while its delete waits on connect, and the delete still finishes, recorded once, with nothing left to wake it", async () => {
    const { api, userId, conversation, stub } = await savedUnseen();
    const connect = await connectWaiting(userId, conversation);

    const first = api.channelAccounts.forgetConversations();
    await vi.waitFor(
      () => {
        expect(connect.at.reached).toBe(1);
      },
      { timeout: 15_000, interval: 20 }
    );
    // Their erasure (person-erasure.ts) erases it while the delete's steps
    // outside it still wait: the delete's own erase then finds it erased.
    await stub.eraseFor(userId);
    connect.open();
    const deleted = await first;
    await connect.putBack();
    const left = await runInDurableObject(stub, async (_instance, state) => ({
      mark: state.storage.kv.get("forget") ?? null,
      alarm: await state.storage.getAlarm(),
    }));

    const recorded = await deletionsBy(userId);
    expect({
      deleted,
      left,
      conversations: await conversationsOf(userId),
      recorded,
      retired: await retirementsOf(userId),
    }).toStrictEqual({
      deleted: 1,
      left: { mark: null, alarm: null },
      conversations: [],
      recorded: [
        {
          action: "chat.apps_deleted",
          target: "person",
          deleted: 1,
          failed: 0,
        },
      ],
      retired: retiredOnce,
    });
  });

  it("is erased once when its person's erasure is asked again while it erases: the second waits for the first, and what it saved unseen is retired once", async () => {
    const { userId, conversation, stub } = await savedUnseen();
    const event = createAuditEvent(
      {
        actor: { type: "system" },
        action: "chat.erase_waits",
        target: { type: "chat", id: conversation },
        detail: {},
      },
      "core"
    );
    const gate = Promise.withResolvers<boolean>();
    // Set inside the conversation's object, read here: plain memory, no I/O.
    const at = { drains: 0, second: false };
    /** The audit log, taking the waiting event only once the gate opens, counting each try. */
    const gated = (namespace: Env["AUDIT_LOG"]): Env["AUDIT_LOG"] =>
      new Proxy(namespace, {
        get: (target, key): unknown => {
          if (key === "jurisdiction") {
            return (name: DurableObjectJurisdiction) =>
              gated(target.jurisdiction(name));
          }
          if (key !== "getByName") {
            return Reflect.get(target, key);
          }
          return (name: string) => {
            const log = target.getByName(name);
            return new Proxy(log, {
              get: (inner, method): unknown =>
                method === "append"
                  ? async (events: AuditEvent[]) => {
                      if (events.some(({ id }) => id === event.id)) {
                        at.drains += 1;
                        await gate.promise;
                      }
                      return await inner.append(events);
                    }
                  : Reflect.get(inner, method),
            });
          };
        },
      });
    // An event of the conversation waits in its outbox, which its erase
    // hands to the log before anything of it goes: held there.
    const real: unknown = await runInDurableObject(stub, (instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO audit_outbox (id, event, created_at) VALUES (?, ?, ?)",
        event.id,
        JSON.stringify(event),
        Date.now()
      );
      const objectEnv = envOf(instance);
      const was: unknown = Reflect.get(objectEnv, "AUDIT_LOG");
      Reflect.set(objectEnv, "AUDIT_LOG", gated(env.AUDIT_LOG));
      return was;
    });
    const putBack = async () => {
      await runInDurableObject(
        conversationObject(userId, conversation),
        (instance) => {
          Reflect.set(envOf(instance), "AUDIT_LOG", real);
        }
      );
    };
    onTestFinished(async () => {
      gate.resolve(true);
      await putBack();
    });

    const first = outcome(stub.eraseFor(userId));
    await vi.waitFor(
      () => {
        expect(at.drains).toBe(1);
      },
      { timeout: 15_000, interval: 20 }
    );
    // Asked again while the first waits on the log inside its erase,
    // flagged once its erase was asked: an erase of its own would hand the
    // waiting event to the log in the same task, before the flag is read.
    const second = runInDurableObject(stub, async (instance) => {
      const erasing = outcome(instance.eraseFor(userId));
      at.second = true;
      return await erasing;
    });
    await vi.waitFor(
      () => {
        expect(at.second).toBeTruthy();
      },
      { timeout: 15_000, interval: 20 }
    );
    gate.resolve(true);
    const outcomes = [await first, await second];
    await putBack();

    expect({
      outcomes,
      drains: at.drains,
      retired: await retirementsOf(userId),
    }).toStrictEqual({
      outcomes: ["ok", "ok"],
      drains: 1,
      retired: retiredOnce,
    });
  });

  it("is erased when its person's erasure asks again after the audit log refused what its outbox held, which an ask during that erase was refused for alike", async () => {
    const { userId, teams } = await member(idp, says("Noted."));
    await post(messageFrom(teams, { text: "Hello." }));
    const [conversation = ""] = await conversationsOf(userId);
    const stub = conversationObject(userId, conversation);
    const event = createAuditEvent(
      {
        actor: { type: "system" },
        action: "chat.erase_waits",
        target: { type: "chat", id: conversation },
        detail: {},
      },
      "core"
    );
    const gate = Promise.withResolvers<boolean>();
    onTestFinished(() => {
      gate.resolve(true);
    });
    // Set inside the conversation's object, read here: plain memory, no I/O.
    const at = { drains: 0, second: false };
    // The log refuses everything the object delivers, for now: what holds
    // the waiting event once the gate opens, counting each try.
    const failing = {
      getByName: () => ({
        append: async (events: AuditEvent[]) => {
          if (events.some(({ id }) => id === event.id)) {
            at.drains += 1;
            await gate.promise;
          }
          throw new Error("The audit log is out");
        },
      }),
      jurisdiction: () => failing,
    };
    // An event of the conversation waits in its outbox while the log is
    // out: its erase can't finish, as every event of it is in the log
    // before its outbox goes.
    const real: unknown = await runInDurableObject(stub, (instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO audit_outbox (id, event, created_at) VALUES (?, ?, ?)",
        event.id,
        JSON.stringify(event),
        Date.now()
      );
      const objectEnv = envOf(instance);
      const was: unknown = Reflect.get(objectEnv, "AUDIT_LOG");
      Reflect.set(objectEnv, "AUDIT_LOG", failing);
      return was;
    });
    let refused: string[];
    try {
      const first = outcome(stub.eraseFor(userId));
      await vi.waitFor(
        () => {
          expect(at.drains).toBe(1);
        },
        { timeout: 15_000, interval: 20 }
      );
      // Asked again inside the first's erase, as it waits on the log: past
      // the mark of its going, which a second ask at the same time could
      // still be reading as the first erase began.
      const second = runInDurableObject(stub, async (instance) => {
        const erasing = outcome(instance.eraseFor(userId));
        at.second = true;
        return await erasing;
      });
      await vi.waitFor(
        () => {
          expect(at.second).toBeTruthy();
        },
        { timeout: 15_000, interval: 20 }
      );
      gate.resolve(true);
      refused = [await first, await second];
    } finally {
      await runInDurableObject(stub, (instance) => {
        Reflect.set(envOf(instance), "AUDIT_LOG", real);
      });
    }
    const erased = await outcome(stub.eraseFor(userId));
    const kept = await runInDurableObject(
      stub,
      (_instance, state) => state.storage.kv.get("erased") ?? null
    );
    const events = await allEvents();

    expect({
      refused,
      erased,
      kept,
      delivered: events.filter(({ id }) => id === event.id).length,
    }).toStrictEqual({
      refused: ["internal.unexpected", "internal.unexpected"],
      erased: "ok",
      kept: true,
      delivered: 1,
    });
  });

  it("isn't deleted while it is being answered, and says it is still being answered", async () => {
    const held = pausedReply(says("Almost."), 2);
    const { api, userId, teams, provider } = await member(idp, held.reply);

    const asked = post(messageFrom(teams, { text: "Hello." }));
    await vi.waitFor(
      () => {
        expect(provider.requests.length).toBeGreaterThan(0);
      },
      { timeout: 15_000, interval: 50 }
    );
    const refused = await outcome(api.channelAccounts.forgetConversations());
    held.release();
    await asked;
    const left = await conversationsOf(userId);

    expect({ refused, left: left.length }).toStrictEqual({
      refused: "agent.conversation_answering",
      left: 1,
    });
  });

  it("asks for no connection of the person's own, which only a chat in Grasp can grant, and tells them where", async () => {
    const provider = await fakeProvider(
      codeStep(
        `const own = (await tools.connectionsAvailable()).find(({ scope }) => scope === "personal"); return await tools.requestConnection({ connectionId: own?.connectionId ?? "", actions: ["mail.search"], binding: "MINE", reason: "To find the invoice." }).then(({ binding }) => binding, (error) => error.message);`
      ),
      says("I can't ask for that here.")
    );
    const { userId, teams } = await memberAnsweredBy(idp, provider);
    await appConnection([], ["mail.search"], { owner: userId });

    await post(messageFrom(teams, { text: "Find the invoice in my mail." }));

    const told = permissionErrors.create("permission.own_in_chat_app").message;
    const { results } = await env.DB.prepare(
      "SELECT count(*) AS waiting FROM permissions WHERE requested_by = ? AND status = 'requested'"
    )
      .bind(userId)
      .all<{ waiting: number }>();
    expect({
      waiting: results[0]?.waiting,
      toldModel: provider.requests.some((request) =>
        JSON.stringify(request.body).includes(told)
      ),
      says: told,
    }).toStrictEqual({
      waiting: 0,
      toldModel: true,
      says: "A connection of the person's own can be granted only in a chat in Grasp, not in a chat app, and a grant there holds in that chat alone. Tell them to ask you in a chat in Grasp (Chat, in Grasp's sidebar), grant it there, and have the work done in that chat.",
    });
  });

  it("shows no tool of the person's own connection to ask for, which only a chat in Grasp can grant", async () => {
    const provider = await fakeProvider(
      codeStep(
        `return (await tools.connectionsSearch({ queries: ["search mail"] }))[0].matches.map(({ connection }) => "match:" + connection);`
      ),
      says("Only the shared one.")
    );
    const { userId, teams } = await memberAnsweredBy(idp, provider);
    // A shared one everyone may use: called with no request, in Teams too.
    // Each with a tool that changes something, which a person's own
    // connection's grant asks for.
    const [own, shared] = await Promise.all([
      appConnection([], ["mail.send"], { owner: userId }),
      appConnection([], ["mail.send"], { audience: "everyone" }),
    ]);

    await post(messageFrom(teams, { text: "Find the invoice in my mail." }));

    const read = JSON.stringify(provider.requests.at(-1)?.body);
    // A direct message lists the personal connection in the turn note
    // even though none of its changes can be requested here.
    expect({
      listed: read.includes(
        `no callable tools, 0 read, 0 change, id ${own.id}`
      ),
      own: read.includes(`match:${own.id}`),
      shared: read.includes(`match:${shared.id}`),
    }).toStrictEqual({ listed: true, own: false, shared: true });
  });

  it("tells its agent how the npm packages it asked for were decided, for its next turn", async () => {
    const provider = await fakeProvider(says("Noted."), says("Going on."));
    const { api, userId, teams } = await memberAnsweredBy(
      idp,
      provider,
      "builder"
    );
    const { id: app } = await api.apps.create({ name: `Desk ${unique()}` });
    await post(messageFrom(teams, { text: "Hello." }));
    const [conversation = ""] = await conversationsOf(userId);
    const name = named("dates");
    await publish(plain(name, "1.0.0"));
    const builder = await api.whoami();
    // Its agent asks for the package, as its code does (buildResolveDependencies).
    const request = await resolveDependencies(
      env,
      {
        ...builder,
        actor: { type: "agent", agentId: chatAgentId, onBehalfOf: userId },
        via: {
          type: "agent",
          agentId: chatAgentId,
          onBehalfOf: userId,
          workspaceId: channelWorkspaceId(userId),
          chatId: conversation,
        },
      },
      {
        app,
        purpose: "Format the dates.",
        dependencies: [{ name, range: "^1.0.0" }],
      }
    );

    await decideDependency(env, builder, request.id, {
      approved: true,
      graphHash: request.graphHash,
    });
    await post(messageFrom(teams, { text: "Carry on." }));

    expect(
      provider.requests.some(({ body }) => {
        const read = JSON.stringify(body);
        return (
          read.includes("Carry on.") &&
          read.includes(packagesDecidedNote.approved)
        );
      })
    ).toBeTruthy();
  });

  it("is never an App's chat, though it worked on the App last", async () => {
    const { api, userId, teams } = await memberAnsweredBy(
      idp,
      await fakeProvider(says("Noted.")),
      "builder"
    );
    const { id: appId } = await api.apps.create({ name: `Desk ${unique()}` });
    await post(messageFrom(teams, { text: "Hello." }));
    const [conversation] = await conversationsOf(userId);
    if (conversation === undefined) {
      throw new Error("Expected the Teams conversation to be kept");
    }
    // As Build it, or its agent's write, keeps the chat that worked on it.
    await keepMadeInObject(
      await appDraftedAt(env, appIdSchema.parse(appId)),
      { userId, staff: false },
      {
        workspaceId: channelWorkspaceId(userId),
        chatId: chatIdSchema.parse(conversation),
        turnId: null,
        callId: null,
      }
    );

    await expect(
      api.chats.forSubject({ kind: "app", id: appId })
    ).resolves.toBeNull();
  });

  it("is compacted when it outgrows the model's window, and goes on answering", async () => {
    // The deployment's default model, which Teams asks, has a small window.
    const smallModel = "mistral/voxtral-small-latest";
    const provider = await fakeProviderFor(
      [smallModel, model],
      ...Array.from({ length: 12 }, () => says("Noted."))
    );
    const { teams } = await memberAnsweredBy(idp, provider);

    for (let turn = 0; turn < 6; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await post(
        messageFrom(teams, {
          text: `Turn ${turn}: ${"long words ".repeat(2600)}`,
        })
      );
    }

    const { activities } = await reached(teams.conversation);
    expect({
      compacted: provider.requests.some(({ body }) =>
        JSON.stringify(body).includes("context summarization assistant")
      ),
      // Each answer, posted whole as a message of its own.
      answered: activities.filter(
        (activity) =>
          activity.type === "message" &&
          JSON.stringify(activity).includes("Noted.")
      ).length,
    }).toStrictEqual({ compacted: true, answered: 6 });
  });

  it("reads the organization's AI providers and settings once for each model request a message makes", async () => {
    const { userId } = await member(idp, says("Hello."), says("Hi again."));
    // Its first message makes the conversation; the second is counted.
    await conversationTurn(userId, "Hello.");
    const { object } = await teamsConversationOf(userId);
    const count = { settings: 0, providers: 0 };
    /** `target` with each call of `name` that `counts` picks counted as `as`. */
    const counted = (
      target: unknown,
      name: string,
      as: keyof typeof count,
      counts: (args: unknown[]) => boolean = () => true
    ): unknown => {
      if (typeof target !== "object" || target === null) {
        throw new TypeError("Expected a binding");
      }
      return new Proxy(target, {
        get: (inner, key): unknown => {
          const value: unknown = Reflect.get(inner, key);
          if (typeof value !== "function") {
            return value;
          }
          return (...args: unknown[]): unknown => {
            count[as] += key === name && counts(args) ? 1 : 0;
            return Reflect.apply(value, inner, args);
          };
        },
      });
    };
    const real = await runInDurableObject(object, (instance) => {
      const objectEnv = envOf(instance);
      const db: unknown = Reflect.get(objectEnv, "DB");
      const connect: unknown = Reflect.get(objectEnv, "CONNECT");
      const was = { DB: db, CONNECT: connect };
      Reflect.set(
        objectEnv,
        "DB",
        // A read of a setting, not a check of who acts, which reads
        // Grasp's staff access inside its own statement
        // (auth/membership-sql.ts `staffNow`).
        counted(was.DB, "prepare", "settings", ([query]) => {
          const text = String(query);
          return (
            text.includes("org_settings") && !text.includes("'staff_access'")
          );
        })
      );
      Reflect.set(
        objectEnv,
        "CONNECT",
        counted(was.CONNECT, "aiProviderRoutes", "providers")
      );
      return was;
    });
    onTestFinished(async () => {
      await runInDurableObject(object, (instance) => {
        Reflect.set(envOf(instance), "DB", real.DB);
        Reflect.set(envOf(instance), "CONNECT", real.CONNECT);
      });
    });

    // A question, not a greeting alone, which the turn would recall
    // nothing for and make no analysis of.
    const { outcome: answered } = await conversationTurn(userId, "What's new?");

    // Seven routings: the turn's model admitted, and again by pi, its one
    // request, the recall's analysis, and the request's sorting (its
    // models, its name and whether it was answered). Each reads the
    // providers once and the settings in one query; the message itself
    // reads neither before its turn.
    expect({ answered, count }).toStrictEqual({
      answered: "answered",
      count: { settings: 7, providers: 7 },
    });
  });
});
