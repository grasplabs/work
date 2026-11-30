import type { Api, Model } from "@earendil-works/pi-ai";
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import { applyPartial } from "@grasp-os/shared/chat";
import type {
  ChatMessage,
  ChatPartial,
  ChatProvenance,
  ChatReplyUsage,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { authoritySchema } from "@grasp-os/shared/permissions";
import { routerSecretHeader } from "@grasp-os/shared/router";
import type { CoreApi } from "@grasp-os/shared/rpc";
import { newWebSocketRpcSession } from "capnweb";
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { bindingsFor } from "../src/bindings.ts";
import { chatAgentId, personalWorkspaceId } from "../src/chats-rpc.ts";
import { personOf } from "../src/connections.ts";
import { chatSession, workspace } from "../src/durable-objects.ts";
import { confirmPendingAction } from "../src/pending-actions.ts";
import { sessionRecheckMs } from "../src/session-check.ts";
import { maxChatsPerPerson } from "../src/workspace.ts";
import { newTeam } from "./admin-teams.ts";
import {
  codeResults,
  codeStep,
  model,
  pausedReply,
  readResult,
  restartedAsTurnBegan,
  says,
  returnedText,
  setObjectEnv,
  waitingStep,
  refusingCallsOf,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { deletesOf, finishDeletesNow } from "./chat-deletes.ts";
import { connectionIn } from "./contexts.ts";
import { mockIdp } from "./idp.ts";
import { saveInstructions } from "./instruction-saves.ts";
import { mailConnection } from "./mail-connection.ts";
import {
  answeringProvider,
  fakeProvider,
  fakeProviderFor,
} from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { closeWhenTestEnds } from "./open-sockets.ts";
import { fullScan } from "./query-plans.ts";
import { clientOrigin } from "./sign-in-config.ts";
import { callAuth, openRpc, outcome, signedInApi } from "./sign-in.ts";
import { startedChat, startedThrough } from "./started-chats.ts";
import { connectDb } from "./test-env.ts";

/** A decision to run the held call `id` with the input shown (`inputHash`). */
const approve = ({ id, inputHash }: { id: string; inputHash: string }) => ({
  id,
  decision: "approve" as const,
  inputHash,
});

/** What a held call that ran answered, whatever it was. */
const anAnswer: unknown = expect.anything();

/** An ISO 8601 time, as a reply keeps when it was said. */
const isoTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/u;

// People's chats, through `/rpc` as the frontend reaches them: each is its
// person's alone, is kept in the workspace's object over a restart, and
// streams to whoever follows it, who picks the stream up again after a
// lost connection or a reload. The ways it can fail come first: someone
// else reads, renames, deletes, asks in, stops or follows a chat; a
// follower misses or repeats a message on reconnecting; a reply is lost
// when nobody watches or the object restarts; a turn that stopped short
// looks like one still running; a deleted chat leaves writes nobody can
// decide, or goes unrecorded.

const idp = mockIdp();

/** A member signed in on a connection of their own, and their chats. */
const person = async () => {
  const signedIn = await signedInApi(idp, "user");
  return { ...signedIn, chats: signedIn.api.chats };
};
type Person = Awaited<ReturnType<typeof person>>;

/** The object that holds `someone`'s chats. */
const objectOf = ({ userId }: { userId: string }) =>
  workspace(env, personalWorkspaceId(userId));

/** Has the provider answer `someone`'s chats with `replies`. */
const answering = async (
  someone: { userId: string },
  ...replies: ProviderReply[]
) => {
  const provider = await fakeProvider(...replies);
  return provider;
};

/** Keeps every chat's agent as an admin would have changed it. */
const keepAgent = async ({
  name,
  state,
}: {
  name: string;
  state: "on" | "paused";
}): Promise<void> => {
  await env.DB.prepare(
    `INSERT INTO agents
       (id, name, face, job, model_role, state, made_by, made_at, changed_by, changed_at)
     VALUES (?, ?, 'stephen', 'Helps.', NULL, ?, 'admin', ?, 'admin', ?)`
  )
    .bind(chatAgentId, name, state, Date.now(), Date.now())
    .run();
};

/** A Workspace object's env, to point it elsewhere. */
const envOf = (instance: object): object => {
  const objectEnv: unknown = Reflect.get(instance, "env");
  if (typeof objectEnv !== "object" || objectEnv === null) {
    throw new TypeError("The Workspace object has no env");
  }
  return objectEnv;
};

/**
 * A page of the person signed in as `cookie`, connected as a browser's
 * is: a request of its own, which ends once the page closes (a reload,
 * a tab shut), not with the test's.
 */
const pageOf = async (cookie: string) => {
  const response = await exports.default.fetch("https://core/rpc", {
    headers: {
      Upgrade: "websocket",
      Origin: clientOrigin,
      cookie,
      [routerSecretHeader]: env.ROUTER_SECRET,
    },
  });
  const socket = response.webSocket;
  if (!socket) {
    throw new Error(`Expected a WebSocket, got ${response.status}`);
  }
  socket.accept();
  closeWhenTestEnds(socket);
  const core = newWebSocketRpcSession<CoreApi>(socket);
  return {
    chats: core.authenticate().chats,
    close: () => {
      socket.close();
    },
  };
};

/** Follows a chat, keeping every update. */
/**
 * Whether `message` is the recall before a question (turn-recall.ts names
 * its calls `recall_…`): a step of its own every turn shows, which these
 * tests of how a chat streams leave aside (turn-recall.test.ts holds it).
 */
const ofRecall = (message: ChatMessage): boolean =>
  (message.role === "result" && message.callId.startsWith("recall_")) ||
  (message.role === "assistant" &&
    message.text === "" &&
    message.code.length === 0 &&
    message.tools.length > 0 &&
    message.tools.every(({ callId }) => callId.startsWith("recall_")));

const follow = async (
  chats: Person["chats"],
  chatId: string,
  after: number | null = null
) => {
  const updates: ChatUpdate[] = [];
  // Put together as the page does.
  let partial: ChatPartial | null = null;
  let provenance: ChatProvenance | undefined;
  const subscription = await chats.watch(chatId, after, (update) => {
    updates.push(update);
    partial = applyPartial(partial, update.partial);
    provenance = update.provenance ?? provenance;
  });
  return {
    updates,
    subscription,
    /** Every message it was sent, in the order they came, but the recall's. */
    messages: () =>
      updates.flatMap(({ messages }) =>
        messages.filter((message) => !ofRecall(message))
      ),
    /** The chat as the updates so far show it. */
    now: () => {
      const last = updates.at(-1);
      return last === undefined
        ? undefined
        : {
            running: last.running,
            stopped: last.stopped,
            held: last.held,
            partial,
            provenance,
          };
    },
  };
};
type Follower = Awaited<ReturnType<typeof follow>>;

/** Waits until the follower's chat has ended its turn. */
const settled = async (follower: Follower) => {
  await vi.waitFor(
    () => {
      expect(follower.now()?.running).toBeFalsy();
      expect(follower.messages().at(-1)?.role).toBe("assistant");
    },
    { timeout: 10_000 }
  );
};

/** What the person reads of the messages: their role and text. */
const shown = (follower: Follower) =>
  follower.messages().map((message) => ({
    role: message.role,
    text: message.text,
  }));

/** What the last message the person read thought, when it is an answer. */
const thought = (messages: readonly ChatMessage[]) => {
  const answer = messages.at(-1);
  return answer?.role === "assistant" ? answer.reasoning : undefined;
};

/** Anthropic's models, as pi's catalog gives them. */
const anthropicModels: Readonly<Record<string, Model<Api>>> = ANTHROPIC_MODELS;

/** The chats' model's context window, as its provider's catalog gives it. */
const modelWindow =
  anthropicModels[model.slice(model.indexOf("/") + 1)]?.contextWindow;

/**
 * A reply's usage as the gateway's record of its request puts it: the
 * prompt with the cache's tokens, the model's window, and whether the
 * whole prompt fits in it.
 */
const usedOf = (usage: ChatReplyUsage | undefined) => {
  if (usage === undefined) {
    return null;
  }
  const prompt = usage.input + usage.cacheRead + usage.cacheWrite;
  return {
    prompt,
    output: usage.output,
    cost: usage.cost,
    window: usage.contextWindow,
    fits: prompt < (usage.contextWindow ?? 0),
  };
};

describe("chats", () => {
  it("are kept per person: made, listed newest first, renamed and deleted", async () => {
    const ann = await person();
    const first = await startedChat(ann, "Invoices");
    const second = await startedThrough(ann.chats, "  Travel  ");
    await ann.chats.rename(first.id, "Invoices of May");

    await expect(ann.chats.list()).resolves.toMatchObject([
      { id: second.id, title: "Travel", running: false },
      { id: first.id, title: "Invoices of May", running: false },
    ]);
    await expect(
      Promise.all([
        outcome(startedThrough(ann.chats, " ")),
        outcome(ann.chats.rename(first.id, "x".repeat(201))),
      ])
    ).resolves.toStrictEqual(["agent.invalid_request", "agent.invalid_title"]);

    await ann.chats.remove(first.id);
    await expect(ann.chats.list()).resolves.toMatchObject([{ id: second.id }]);
    await expect(outcome(follow(ann.chats, first.id))).resolves.toBe(
      "agent.chat_not_found"
    );
  });

  it("are archived by their person alone: out of the list, listed when asked, opened as ever, and back once unarchived, each recorded once", async () => {
    const ann = await person();
    const ben = await person();
    const kept = await startedChat(ann, "Kept");
    const old = await startedChat(ann, "Old trip");

    await ann.chats.archive(old.id);
    // Archiving it again changes nothing, and records nothing more.
    await ann.chats.archive(old.id);
    await expect(
      Promise.all([
        outcome(ben.chats.archive(old.id)),
        outcome(ben.chats.unarchive(old.id)),
      ])
    ).resolves.toStrictEqual(["agent.chat_not_found", "agent.chat_not_found"]);
    const listed = {
      list: await ann.chats.list(),
      archived: await ann.chats.list({ archived: true }),
      opened: await ann.chats.summary(old.id),
    };
    await ann.chats.unarchive(old.id);

    expect({
      list: listed.list.map(({ id }) => id),
      archived: listed.archived.map(({ id, archived }) => ({ id, archived })),
      opened: listed.opened.archived,
    }).toStrictEqual({
      list: [kept.id],
      archived: [{ id: old.id, archived: true }],
      opened: true,
    });
    await expect(ann.chats.list()).resolves.toMatchObject([
      { id: old.id, archived: false },
      { id: kept.id, archived: false },
    ]);
    await expect(ann.chats.list({ archived: true })).resolves.toStrictEqual([]);
    await vi.waitFor(
      async () => {
        const events = await allEvents();
        expect(
          events
            .filter(({ target }) => target?.id === old.id)
            .map(({ action, actor, detail }) => ({
              action,
              actor,
              project: detail?.project,
            }))
        ).toStrictEqual([
          {
            action: "chat.created",
            actor: { type: "person", userId: ann.userId },
            project: undefined,
          },
          // In no project: recorded as in none.
          {
            action: "chat.archived",
            actor: { type: "person", userId: ann.userId },
            project: null,
          },
          {
            action: "chat.unarchived",
            actor: { type: "person", userId: ann.userId },
            project: null,
          },
        ]);
      },
      { timeout: 10_000 }
    );
  });

  it("are filed in a project by their person alone, listed there for them only while they are in it, and taken out again, each recorded once", async () => {
    const owner = await signedInApi(idp, "builder");
    const ann = await person();
    const ben = await person();
    const cy = await person();
    const { id: project } = await owner.api.projects.create({
      name: "Year-end close",
      description: "",
      icon: "folder",
    });
    for (const { userId } of [ann, ben]) {
      // oxlint-disable-next-line no-await-in-loop -- one member at a time
      await owner.api.projects.addMember(project, {
        type: "person",
        id: userId,
        role: "user",
      });
    }
    const filed = await startedChat(ann, "Accruals");
    const kept = await startedChat(ann, "Lunch");
    const cys = await startedChat(cy, "Elsewhere");

    await ann.chats.setProject(filed.id, project);
    // Filing it again changes nothing, and records nothing more.
    await ann.chats.setProject(filed.id, project);
    const refused = await Promise.all([
      // Someone else in the project can't file, or take out, her chat.
      outcome(ben.chats.setProject(filed.id, null)),
      outcome(ben.chats.setProject(kept.id, project)),
      // Someone outside it can neither file in it nor list it.
      outcome(cy.chats.setProject(cys.id, project)),
      outcome(cy.chats.list({ project })),
      // A malformed ID is a project nobody is in, wherever it is given.
      outcome(ann.chats.setProject(kept.id, "not-a-project")),
      outcome(ann.chats.list({ project: "not-a-project" })),
    ]);
    const listed = {
      ann: await ann.chats.list({ project }),
      ben: await ben.chats.list({ project }),
      annAll: await ann.chats.list(),
    };
    await ann.chats.setProject(filed.id, null);
    const after = await ann.chats.list({ project });
    // Once out of the project, she no longer lists it, though her chat
    // filed there stays hers, and she can still take it out.
    await ann.chats.setProject(filed.id, project);
    await owner.api.projects.removeMember(project, {
      type: "person",
      id: ann.userId,
    });
    const stillOwn = await ann.chats.list();
    const left = {
      listed: await outcome(ann.chats.list({ project })),
      own: stillOwn.map(({ id }) => id),
      unfiled: await outcome(ann.chats.setProject(filed.id, null)),
    };

    expect({
      refused,
      ann: listed.ann.map(({ id }) => id),
      ben: listed.ben.map(({ id }) => id),
      annAll: listed.annAll.map(({ id }) => id),
      after: after.map(({ id }) => id),
      left,
    }).toStrictEqual({
      refused: [
        "agent.chat_not_found",
        "agent.chat_not_found",
        "project.not_found",
        "project.not_found",
        "project.not_found",
        "project.not_found",
      ],
      ann: [filed.id],
      ben: [],
      annAll: [kept.id, filed.id],
      after: [],
      left: {
        listed: "project.not_found",
        own: [kept.id, filed.id],
        unfiled: "ok",
      },
    });
    await vi.waitFor(
      async () => {
        const events = await allEvents();
        expect(
          events
            .filter(
              ({ target, action }) =>
                target?.id === filed.id && action !== "chat.created"
            )
            .map(({ action, actor, detail }) => ({
              action,
              actor,
              project: detail?.project,
            }))
        ).toStrictEqual([
          {
            action: "chat.filed",
            actor: { type: "person", userId: ann.userId },
            project,
          },
          {
            action: "chat.unfiled",
            actor: { type: "person", userId: ann.userId },
            project,
          },
          {
            action: "chat.filed",
            actor: { type: "person", userId: ann.userId },
            project,
          },
          {
            action: "chat.unfiled",
            actor: { type: "person", userId: ann.userId },
            project,
          },
        ]);
      },
      { timeout: 10_000 }
    );
  });

  it("are filed by someone in a project through a team, listed there archived only when asked, and moved straight to another, which records where from", async () => {
    const admin = await signedInApi(idp, "admin");
    const owner = await signedInApi(idp, "builder");
    const dee = await person();
    const team = await newTeam(admin, [dee]);
    const [first, second] = await Promise.all(
      ["Year-end close", "Audit"].map(
        async (name) =>
          await owner.api.projects.create({
            name,
            description: "",
            icon: "folder",
          })
      )
    );
    if (first === undefined || second === undefined) {
      throw new Error("Expected both projects");
    }
    for (const { id } of [first, second]) {
      // oxlint-disable-next-line no-await-in-loop -- one project at a time
      await owner.api.projects.addMember(id, {
        type: "team",
        id: team,
        role: "user",
      });
    }
    const open = await startedChat(dee, "Accruals");
    const done = await startedChat(dee, "Last year's close");
    await dee.chats.setProject(open.id, first.id);
    await dee.chats.setProject(done.id, first.id);
    await dee.chats.archive(done.id);
    // Archived too, but in no project: never in a project's archived list.
    const loose = await startedChat(dee, "Old notes");
    await dee.chats.archive(loose.id);
    const inFirst = {
      listed: await dee.chats.list({ project: first.id }),
      archived: await dee.chats.list({ project: first.id, archived: true }),
    };
    await dee.chats.setProject(open.id, second.id);
    const moved = {
      first: await dee.chats.list({ project: first.id }),
      second: await dee.chats.list({ project: second.id }),
    };

    expect({
      listed: inFirst.listed.map(({ id }) => id),
      archived: inFirst.archived.map(({ id }) => id),
      first: moved.first.map(({ id }) => id),
      second: moved.second.map(({ id }) => id),
    }).toStrictEqual({
      listed: [open.id],
      archived: [done.id],
      first: [],
      second: [open.id],
    });
    await vi.waitFor(
      async () => {
        const events = await allEvents();
        expect(
          events
            .filter(
              ({ target, action }) =>
                target?.id === open.id && action === "chat.filed"
            )
            .map(({ detail }) => ({
              project: detail?.project,
              from: detail?.from,
            }))
        ).toStrictEqual([
          { project: first.id, from: undefined },
          { project: second.id, from: first.id },
        ]);
        // Archived where they were filed: in the project, or in none.
        expect(
          events
            .filter(
              ({ target, action }) =>
                (target?.id === done.id || target?.id === loose.id) &&
                action === "chat.archived"
            )
            .map(({ target, detail }) => ({
              chat: target?.id,
              project: detail?.project,
            }))
        ).toStrictEqual([
          { chat: done.id, project: first.id },
          { chat: loose.id, project: null },
        ]);
      },
      { timeout: 10_000 }
    );
  });

  it("are unread once their agent answered while their person wasn't looking, and never while it works", async () => {
    const ann = await person();
    const { reply, release } = pausedReply(says("Here it is."), 3);
    await answering(ann, reply);
    const chat = await startedChat(ann, "Away");
    const follower = await follow(ann.chats, chat.id);
    const before = await ann.chats.list();

    await ann.chats.send(chat.id, { text: "Find the contract.", model });
    await vi.waitFor(
      () => {
        expect(follower.now()?.running).toBeTruthy();
      },
      { timeout: 10_000 }
    );
    const working = await ann.chats.list();
    release();
    await settled(follower);
    // The list is told by the chat's own object, after its followers.
    await vi.waitFor(
      async () => {
        const { running } = await ann.chats.summary(chat.id);
        expect(running).toBeFalsy();
      },
      { timeout: 10_000 }
    );

    expect({
      before,
      working,
      answered: await ann.chats.summary(chat.id),
    }).toMatchObject({
      // Nothing said yet: nothing to read.
      before: [{ id: chat.id, unread: false }],
      // While it works the list says so, never unread.
      working: [{ id: chat.id, running: true, unread: false }],
      // Answered while Ann never marked it seen.
      answered: { running: false, unread: true },
    });
  });

  it("are read by their person alone, up to where they had seen, and their own questions are never news", async () => {
    const ann = await person();
    const ben = await person();
    await answering(ann, says("Here it is."), says("And here is more."));
    const chat = await startedChat(ann, "Away");
    const follower = await follow(ann.chats, chat.id);
    /** The last message the chat stored, the recall's steps too. */
    const lastId = () =>
      follower.updates.flatMap(({ messages }) => messages).at(-1)?.id;
    const unread = async () => {
      const summary = await ann.chats.summary(chat.id);
      return summary.unread;
    };
    // Unread once the list is told: by the chat's own object, after it
    // kept the answer, so a moment after the follow shows it.
    const answeredUnread = async () =>
      await vi.waitFor(
        async () => {
          const now = await unread();
          expect(now).toBeTruthy();
          return now;
        },
        { timeout: 10_000 }
      );
    await ann.chats.send(chat.id, { text: "Find the contract.", model });
    await settled(follower);

    // Nobody else moves where she has read to, nor marks what isn't a chat.
    const refused = await Promise.all([
      outcome(ben.chats.markRead(chat.id)),
      outcome(ann.chats.markRead("not-a-chat")),
    ]);
    const stillUnread = await answeredUnread();
    // She opens it: she had seen none of it, and has now.
    const first = await ann.chats.markRead(chat.id);
    const read = await unread();
    const seen = lastId();
    // Opened again with nothing new: where she read to, which stays.
    const again = await ann.chats.markRead(chat.id);

    // She asks, and leaves before the answer: her own question isn't
    // news, the answer is, and the New line goes after what she had seen.
    await ann.chats.send(chat.id, { text: "Anything else?", model });
    await vi.waitFor(
      () => {
        expect({
          running: follower.now()?.running,
          last: follower.messages().at(-1)?.text,
        }).toStrictEqual({ running: false, last: "And here is more." });
      },
      { timeout: 10_000 }
    );
    const answered = await answeredUnread();
    // Followed again, as a page opens it: its first update says where she
    // had read to, as the mark would, before anything is marked.
    const opened = await follow(ann.chats, chat.id);
    await vi.waitFor(() => {
      expect(opened.updates).not.toHaveLength(0);
    });
    const second = await ann.chats.markRead(chat.id);

    expect({
      refused,
      stillUnread,
      first,
      read,
      again,
      answered,
      watched: opened.updates[0]?.seenUpTo,
      second,
      done: await unread(),
    }).toStrictEqual({
      refused: ["agent.chat_not_found", "agent.chat_not_found"],
      stillUnread: true,
      first: 0,
      read: false,
      again: seen,
      answered: true,
      watched: seen,
      second: seen,
      done: false,
    });
  });

  it("are read only up to the newest message the page shows, what came since still unread", async () => {
    const ann = await person();
    await answering(ann, says("Elsewhere."), says("First."), says("Second."));
    // Another chat of theirs first: this one's messages are its own.
    const other = await startedChat(ann, "Elsewhere");
    const elsewhere = await follow(ann.chats, other.id);
    await ann.chats.send(other.id, { text: "Zero?", model });
    await settled(elsewhere);
    const chat = await startedChat(ann, "Behind");
    const follower = await follow(ann.chats, chat.id);
    await ann.chats.send(chat.id, { text: "One?", model });
    await settled(follower);
    const onPage =
      follower.updates.flatMap(({ messages }) => messages).at(-1)?.id ?? 0;
    // An answer the page hasn't shown yet: its watch is catching up.
    await ann.chats.send(chat.id, { text: "Two?", model });
    await vi.waitFor(
      () => {
        expect(follower.messages().at(-1)?.text).toBe("Second.");
      },
      { timeout: 10_000 }
    );
    const before = await ann.chats.markRead(chat.id, onPage);
    const behind = await ann.chats.summary(chat.id);
    // Never back: a page that shows even less moves nothing.
    await ann.chats.markRead(chat.id, 1);
    const newest = follower.messages().at(-1)?.id ?? 0;
    const again = await ann.chats.markRead(chat.id, newest);
    const caughtUp = await ann.chats.summary(chat.id);
    const malformed = await outcome(ann.chats.markRead(chat.id, -1));

    expect({
      before,
      behind: behind.unread,
      again,
      caughtUp: caughtUp.unread,
      malformed,
    }).toStrictEqual({
      before: 0,
      behind: true,
      again: onPage,
      caughtUp: false,
      malformed: "agent.invalid_request",
    });
  });

  it("count as read when made before chats kept where their person read to, until they are next read", async () => {
    const ann = await person();
    await answering(ann, says("Here it is."));
    const chat = await startedChat(ann, "From before");
    const follower = await follow(ann.chats, chat.id);
    await ann.chats.send(chat.id, { text: "Find the contract.", model });
    await settled(follower);
    // As a chat kept before the column was: no read position at all.
    await runInDurableObject(objectOf(ann), (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE chats SET read_up_to = NULL WHERE id = ?",
        chat.id
      );
    });
    const before = await ann.chats.summary(chat.id);
    const seenUpTo = await ann.chats.markRead(chat.id);
    const after = await ann.chats.summary(chat.id);

    expect({
      before: before.unread,
      seenUpTo,
      after: after.unread,
    }).toStrictEqual({ before: false, seenUpTo: null, after: false });
  });

  it("are listed by their latest message: a chat just asked in comes first, before its question shows", async () => {
    const ann = await person();
    const older = await startedChat(ann, "Invoices");
    const newer = await startedChat(ann, "Travel");
    // Before any message, each is as active as it is old.
    const made = await ann.chats.list();
    expect(new Map(made.map(({ id, lastAt }) => [id, lastAt]))).toStrictEqual(
      new Map([
        [newer.id, newer.createdAt],
        [older.id, older.createdAt],
      ])
    );

    const { reply, release } = pausedReply(says("Noted."), 1);
    await answering(ann, reply);
    const follower = await follow(ann.chats, older.id);
    await ann.chats.send(older.id, { text: "Any news?", model });
    // Taken, its answer not begun: first already.
    const asked = await ann.chats.list();
    release();
    await settled(follower);
    expect(asked.map(({ id }) => id)).toStrictEqual([older.id, newer.id]);
    const answered = follower.messages().at(-1)?.at;

    const listed = await ann.chats.list();
    expect(listed).toMatchObject([
      { id: older.id, createdAt: older.createdAt, lastAt: answered },
      { id: newer.id, lastAt: newer.createdAt },
    ]);
  });

  it("are recorded as their person makes, renames and deletes them, and a deleted one's held writes are rejected", async () => {
    const ann = await person();
    const ben = await person();
    const admin = await signedInApi(idp, "admin");
    const mail = await mailConnection([], ["mail.send"], {
      audience: "everyone",
    });
    // The workspace's agent may send mail, held for its person each time:
    // one grant, for everyone's chats, each in its person's own object.
    const agent = { type: "agent" as const, agentId: chatAgentId };
    await requestGranted(idp, admin, {
      subject: agent,
      object: { type: "connection", connectionId: mail.id },
      actions: ["mail.send"],
      binding: "MAIL",
    });
    /** The chat's agent asks to send a mail: connect holds it for its person. */
    const holdMail = async (
      { userId }: Person,
      chatId: string
    ): Promise<string> => {
      const bindings = await bindingsFor(
        env,
        authoritySchema.parse({
          subject: agent,
          onBehalfOf: userId,
          mode: "interactive",
        }),
        {
          type: "chat",
          workspaceId: personalWorkspaceId(userId),
          chatId: chatIdSchema.parse(chatId),
        }
      );
      const result = await connectionIn(bindings, "MAIL")?.call(
        "mail.send",
        { to: "ben@acme.test", subject: `Invoice ${chatId}` },
        { idempotencyKey: `chat:${crypto.randomUUID()}` }
      );
      return result?.pending?.id ?? "not held";
    };

    let chat = "";
    let other = "";
    let held: string[] = [];
    const { id: benChat } = await startedChat(ben, "Ben's");
    const bens = await holdMail(ben, benChat);
    ({ id: chat } = await startedChat(ann, "Invoices for Ben"));
    ({ id: other } = await startedChat(ann, "Other"));
    await ann.chats.rename(chat, "Invoices of May");
    held = [
      await holdMail(ann, chat),
      await holdMail(ann, chat),
      await holdMail(ann, other),
    ];
    await ann.chats.remove(chat);
    // Each object delivers its chats' events to the log a moment after.
    const recorded = await vi.waitFor(
      async () => {
        const all = await allEvents();
        const events = all.filter(
          ({ action, target }) =>
            action.startsWith("chat.") &&
            (target?.id === chat || target?.id === other)
        );
        expect(events).toHaveLength(4);
        return events;
      },
      { timeout: 10_000 }
    );

    // The chat's two writes were rejected; Ann's other chat's and Ben's
    // still wait, and nothing was sent.
    const waiting = await ann.api.pendingActions.list();
    const bensWaiting = await ben.api.pendingActions.list();
    expect({
      waiting: waiting.map(({ id }) => id),
      bensWaiting: bensWaiting.map(({ id }) => id),
      sent: await mail.did(),
    }).toStrictEqual({
      waiting: [held[2]],
      bensWaiting: [bens],
      sent: { calls: 0, sent: [] },
    });
    // Each recorded as the person's own, on the chat, never with its title.
    expect(
      recorded
        .filter(({ action }) => action.startsWith("chat."))
        .map(({ actor, action, target, detail }) => ({
          actor,
          action,
          target,
          detail,
        }))
    ).toStrictEqual([
      {
        actor: { type: "person", userId: ann.userId },
        action: "chat.created",
        target: { type: "chat", id: chat },
        detail: { workspace: personalWorkspaceId(ann.userId) },
      },
      {
        actor: { type: "person", userId: ann.userId },
        action: "chat.created",
        target: { type: "chat", id: other },
        detail: { workspace: personalWorkspaceId(ann.userId) },
      },
      {
        actor: { type: "person", userId: ann.userId },
        action: "chat.renamed",
        target: { type: "chat", id: chat },
        detail: { workspace: personalWorkspaceId(ann.userId) },
      },
      {
        actor: { type: "person", userId: ann.userId },
        action: "chat.deleted",
        target: { type: "chat", id: chat },
        detail: { workspace: personalWorkspaceId(ann.userId), declined: 2 },
      },
    ]);
    // Connect recorded each rejection, as the person's.
    await vi.waitFor(
      async () => {
        const events = await allEvents();
        const declined = events.filter(
          ({ action, detail }) =>
            action === "connection.action.declined" &&
            held.includes(String(detail.pendingActionId))
        );
        expect(
          new Set(declined.map(({ detail }) => detail.pendingActionId))
        ).toStrictEqual(new Set([held[0], held[1]]));
        expect(declined).toHaveLength(2);
      },
      { timeout: 10_000 }
    );
  });

  it("reject every write a deleted chat's agent holds, however many newer ones wait elsewhere", async () => {
    const ann = await person();
    const workspaceId = personalWorkspaceId(ann.userId);
    const chat = await startedChat(ann, "Old writes");
    const elsewhere = crypto.randomUUID();
    /** A held write of Ann's from chat `chatId`, held `at`, as connect keeps one. */
    const held = (chatId: string, at: number) => {
      const id = crypto.randomUUID();
      return {
        id,
        insert: connectDb()
          .prepare(
            "INSERT INTO pending_actions (id, subject_type, subject_id, on_behalf_of, mode, connection_id, action, idempotency_key, input, input_hash, permission_id, context, created_at) VALUES (?, 'agent', ?, ?, 'interactive', ?, 'mail.send', ?, '{}', ?, ?, ?, ?)"
          )
          .bind(
            id,
            chatAgentId,
            ann.userId,
            `connection-${crypto.randomUUID()}`,
            `chat:${id}`,
            "0".repeat(64),
            crypto.randomUUID(),
            JSON.stringify({ type: "chat", workspaceId, chatId }),
            at
          ),
      };
    };
    // More from the chat than connect declines in one round, then more
    // than a list of held writes holds, all newer, from another chat.
    const now = Date.now();
    const old = Array.from({ length: 150 }, (_, index) =>
      held(chat.id, now + index)
    );
    const newer = Array.from({ length: 205 }, (_, index) =>
      held(elsewhere, now + 1000 + index)
    );
    await connectDb().batch([...old, ...newer].map(({ insert }) => insert));

    await ann.chats.remove(chat.id);

    const left = await connectDb()
      .prepare("SELECT id FROM pending_actions WHERE on_behalf_of = ?")
      .bind(ann.userId)
      .all<{ id: string }>();
    const ids = new Set(left.results.map(({ id }) => id));
    expect({
      oldLeft: old.filter(({ id }) => ids.has(id)).length,
      newerLeft: newer.filter(({ id }) => ids.has(id)).length,
    }).toStrictEqual({ oldLeft: 0, newerLeft: newer.length });
  });

  it("tell a follower the moment its agent has a write held, mid-turn", async () => {
    const ann = await person();
    const admin = await signedInApi(idp, "admin");
    const mail = await mailConnection([], ["mail.send"], {
      audience: "everyone",
    });
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["mail.send"],
      binding: "HELD_MAIL",
    });
    await answering(
      ann,
      codeStep(
        'export default async (self, env) => await env.connections.call("HELD_MAIL", "mail.send", { to: "ben@acme.test", subject: "Invoice" });'
      ),
      says("It wasn't sent.")
    );
    const chat = await startedChat(ann, "Held");
    const follower = await follow(ann.chats, chat.id);
    await ann.chats.send(chat.id, { text: "Send Ben the invoice.", model });

    // Its turn waits at the step that held it: the follower already knows
    // a write waits.
    await vi.waitFor(
      () => {
        expect(follower.now()).toMatchObject({ running: true, held: 1 });
      },
      { timeout: 10_000 }
    );
    const { step, held } = await waitingStep(ann, chat.id);
    await ann.chats.decide(
      chat.id,
      step.step,
      held.map(({ id }) => ({ id, decision: "decline" as const }))
    );
    await settled(follower);
    expect(shown(follower).at(-1)).toStrictEqual({
      role: "assistant",
      text: "It wasn't sent.",
    });
  });

  it("hand their agent, in the step that held them, how each write ended: confirmed, declined, unknown or failed", async () => {
    const ann = await person();
    const admin = await signedInApi(idp, "admin");
    // Five writes, each on a mail connection of its own; the third one's
    // server refuses the mail once it is confirmed (on Composio, connect
    // can't tell that from a refusal after acting, so it is unknown too),
    // connect fails unexpectedly on the fourth once it took it, and the
    // fifth's server sends the mail and loses its answer.
    const mails = {
      OUTCOME_SENT: await mailConnection([], ["mail.send"], {
        audience: "everyone",
      }),
      OUTCOME_DECLINED: await mailConnection([], ["mail.send"], {
        audience: "everyone",
      }),
      OUTCOME_FAILED: await mailConnection(["invalid"], ["mail.send"], {
        audience: "everyone",
      }),
      OUTCOME_BROKEN: await mailConnection([], ["mail.send"], {
        audience: "everyone",
      }),
      OUTCOME_UNKNOWN: await mailConnection(["lost"], ["mail.send"], {
        audience: "everyone",
      }),
    };
    for (const [binding, { id }] of Object.entries(mails)) {
      // oxlint-disable-next-line no-await-in-loop -- one grant after the other
      await requestGranted(idp, admin, {
        subject: { type: "agent", agentId: chatAgentId },
        object: { type: "connection", connectionId: id },
        actions: ["mail.send"],
        binding,
      });
    }
    const gateway = await answering(
      ann,
      codeStep(
        `export default async (self, env) => { for (const name of ${JSON.stringify(Object.keys(mails))}) { await env.connections.call(name, "mail.send", { to: "ben@acme.test", subject: name }); } };`
      ),
      says("Noted.")
    );
    const chat = await startedChat(ann, "Outcomes");
    const follower = await follow(ann.chats, chat.id);
    await ann.chats.send(chat.id, { text: "Send Ben the invoices.", model });
    const { step, held: waiting } = await waitingStep(ann, chat.id, 5);
    const heldOn = (connection: { id: string }) => {
      const held = waiting.find(
        ({ connectionId }) => connectionId === connection.id
      );
      if (held === undefined) {
        throw new Error("Expected a held write on the connection");
      }
      return held;
    };
    const sent = heldOn(mails.OUTCOME_SENT);
    const declined = heldOn(mails.OUTCOME_DECLINED);
    const failed = heldOn(mails.OUTCOME_FAILED);
    const broken = heldOn(mails.OUTCOME_BROKEN);
    const unknown = heldOn(mails.OUTCOME_UNKNOWN);
    // Connect finds a stored answer to the fourth write's call it can't
    // read, once it has taken the write: a plain error, not one of its own.
    await connectDb()
      .prepare(
        "INSERT OR REPLACE INTO idempotent_calls (subject_type, subject_id, on_behalf_of, connection_id, action, idempotency_key, input_hash, state, output, provenance, created_at, resource) SELECT subject_type, subject_id, on_behalf_of, connection_id, action, idempotency_key, input_hash, 'done', 'null', 'not JSON', ?, NULL FROM pending_actions WHERE id = ?"
      )
      .bind(Date.now(), broken.id)
      .run();
    const asked = gateway.requests.length;

    await ann.chats.decide(chat.id, step.step, [
      // Refused, for another input than the one shown: it waits again.
      approve({ id: sent.id, inputHash: "0".repeat(64) }),
      { id: declined.id, decision: "decline" },
      approve(failed),
      approve(broken),
      approve(unknown),
    ]);
    const again = await vi.waitFor(
      async () => {
        const read = await ann.chats.heldStep(chat.id);
        expect(read?.calls.find(({ id }) => id === sent.id)?.reason).toBe(
          "connect.pending_changed"
        );
        return read;
      },
      { timeout: 20_000, interval: 50 }
    );
    await ann.chats.decide(chat.id, again?.step ?? "", [approve(sent)]);
    await settled(follower);
    const [result] = await codeResults(objectOf(ann), chat.id);
    const byId = new Map(
      (readResult(result?.text).held ?? []).map((answer) => [
        z.object({ id: z.string() }).parse(answer).id,
        answer,
      ])
    );

    expect({
      // While the refused one waits again, the rest show as decided.
      again: again?.calls.map(({ id, state }) => ({ id, state })),
      // The model was asked once, with every answer.
      requests: gateway.requests.length - asked,
      held: [sent, declined, failed, broken, unknown].map(({ id }) =>
        byId.get(id)
      ),
      mail: [
        await mails.OUTCOME_SENT.did(),
        await mails.OUTCOME_DECLINED.did(),
        await mails.OUTCOME_BROKEN.did(),
        await mails.OUTCOME_UNKNOWN.did(),
      ],
      waiting: await ann.api.pendingActions.list(),
    }).toStrictEqual({
      again: [sent, declined, failed, broken, unknown].map(({ id }) => ({
        id,
        state: id === sent.id ? "waiting" : "decided",
      })),
      requests: 1,
      held: [
        { id: sent.id, action: "mail.send", output: anAnswer },
        {
          id: declined.id,
          action: "mail.send",
          notRun: "the person declined it",
        },
        {
          id: failed.id,
          action: "mail.send",
          error: "connect.outcome_unknown",
          output: null,
        },
        // Taken by connect, which then failed: it may have gone out, so
        // how it ended isn't known, never "not run".
        {
          id: broken.id,
          action: "mail.send",
          error: "connect.outcome_unknown",
          output: null,
        },
        // Never told it failed: it may have been sent.
        {
          id: unknown.id,
          action: "mail.send",
          error: "connect.outcome_unknown",
          output: null,
        },
      ],
      mail: [
        { calls: 1, sent: [{ to: "ben@acme.test", subject: "OUTCOME_SENT" }] },
        { calls: 0, sent: [] },
        { calls: 0, sent: [] },
        {
          calls: 1,
          sent: [{ to: "ben@acme.test", subject: "OUTCOME_UNKNOWN" }],
        },
      ],
      waiting: [],
    });
  });

  it("hand their agent one answer of a write when a refused confirmation races the one that runs it", async () => {
    const ann = await person();
    const admin = await signedInApi(idp, "admin");
    const mail = await mailConnection([], ["mail.send"], {
      audience: "everyone",
    });
    await requestGranted(idp, admin, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "connection", connectionId: mail.id },
      actions: ["mail.send"],
      binding: "RACED_MAIL",
    });
    await answering(
      ann,
      codeStep(
        'export default async (self, env) => await env.connections.call("RACED_MAIL", "mail.send", { to: "ben@acme.test", subject: "Raced" });'
      ),
      says("Sent.")
    );
    const chat = await startedChat(ann, "Raced");
    const follower = await follow(ann.chats, chat.id);
    await ann.chats.send(chat.id, { text: "Send Ben the mail.", model });
    const {
      held: [held],
    } = await waitingStep(ann, chat.id);
    if (held === undefined) {
      throw new Error("Expected a held write");
    }
    // Connect refuses the first confirmation (another input than shown)
    // while the action still waits; before core hears of it, the second
    // confirmation runs the action.
    let confirmed: string | undefined;
    const connect = env.CONNECT;
    const racing: Env = {
      ...env,
      CONNECT: new Proxy(connect, {
        get: (target, property) => {
          if (property === "confirmAction") {
            return async (
              request: Parameters<typeof connect.confirmAction>[0]
            ) => {
              try {
                return await target.confirmAction(request);
              } finally {
                confirmed = await outcome(
                  ann.api.pendingActions.confirm(held.id, held.inputHash)
                );
              }
            };
          }
          const value: unknown = Reflect.get(target, property);
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      }),
    };
    const refused = await outcome(
      confirmPendingAction(
        racing,
        await ann.api.whoami(),
        held.id,
        "0".repeat(64)
      )
    );
    await settled(follower);

    const [result] = await codeResults(objectOf(ann), chat.id);
    expect({
      refused,
      confirmed,
      answer: shown(follower).at(-1),
      held: readResult(result?.text).held,
      sent: await mail.did(),
    }).toStrictEqual({
      refused: "connect.pending_changed",
      confirmed: "ok",
      answer: { role: "assistant", text: "Sent." },
      held: [{ id: held.id, action: "mail.send", output: anAnswer }],
      sent: { calls: 1, sent: [{ to: "ben@acme.test", subject: "Raced" }] },
    });
  });

  it("are refused to anyone but their person, as if there were none", async () => {
    const ann = await person();
    const ben = await person();
    const gateway = await answering(ann, says("Hi, Ann."));
    const chat = await startedChat(ann, "Mine");

    await expect(ben.chats.list()).resolves.toStrictEqual([]);
    await expect(
      Promise.all([
        outcome(ben.chats.rename(chat.id, "Ben's now")),
        outcome(ben.chats.remove(chat.id)),
        outcome(ben.chats.send(chat.id, { text: "Hi.", model })),
        outcome(ben.chats.cancel(chat.id)),
        outcome(follow(ben.chats, chat.id)),
      ])
    ).resolves.toStrictEqual(
      Array.from({ length: 5 }, () => "agent.chat_not_found")
    );
    // Nothing reached the model, and the chat is as Ann left it.
    expect(gateway.requests).toHaveLength(0);
    await expect(ann.chats.list()).resolves.toMatchObject([
      { id: chat.id, title: "Mine" },
    ]);

    // Ann's own question is answered.
    const annSees = await follow(ann.chats, chat.id);
    await ann.chats.send(chat.id, { text: "Hi.", model });
    await settled(annSees);
    expect(shown(annSees)).toStrictEqual([
      { role: "user", text: "Hi." },
      { role: "assistant", text: "Hi, Ann." },
    ]);
  });

  it.each([
    ["answered", says("Hi, Ann.")],
    // Breaks off with its prompt counted and not its answer: the gateway
    // estimates the answer's tokens, and so does the reply.
    ["broken off", { ...says("Hi, Ann, here is a longer answer."), cut: 12 }],
    // Its prompt partly written to the provider's cache: counted apart.
    ["cached", { ...says("Hi, Ann."), cacheWrite1h: 150 }],
  ])(
    "show what each reply used as the model gateway counted it, %s: its tokens, its cost and the model's window",
    async (_case, answer) => {
      const ann = await person();
      await answering(ann, answer);
      const chat = await startedChat(ann, "Usage");
      const follower = await follow(ann.chats, chat.id);

      await ann.chats.send(chat.id, { text: "Hi.", model });
      await settled(follower);
      const reply = follower.messages().at(-1);
      // The gateway's own record of the request.
      const events = await allEvents();
      const counted = events.find(
        ({ action, actor }) =>
          action === "model.call" &&
          actor.type === "agent" &&
          actor.onBehalfOf === ann.userId
      );

      expect(
        reply?.role === "assistant" ? usedOf(reply.usage) : null
      ).toStrictEqual({
        prompt: counted?.model?.inputTokens,
        output: counted?.model?.outputTokens,
        cost: counted?.cost?.amount,
        window: modelWindow,
        fits: true,
      });
      expect(counted?.cost?.amount).toBeGreaterThan(0);
      // The cache's tokens apart from the prompt's own, as the provider
      // counted them.
      const usage = reply?.role === "assistant" ? reply.usage : undefined;
      expect((usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0)).toBe(
        answer.cacheWrite1h ?? 0
      );
    }
  );

  it("show no usage for a reply that used nothing: the provider refused it", async () => {
    const ann = await person();
    await answering(ann, { status: 400, errorType: "invalid_request_error" });
    const chat = await startedChat(ann, "Refused");
    const follower = await follow(ann.chats, chat.id);

    await ann.chats.send(chat.id, { text: "Hi.", model });
    await settled(follower);

    const reply = follower.messages().at(-1);
    expect({
      end: reply?.role === "assistant" ? reply.end : null,
      usage: reply !== undefined && "usage" in reply,
    }).toStrictEqual({ end: "failed", usage: false });
  });

  it("say why a reply failed by the model gateway's code, never its words or the provider's", async () => {
    const ann = await person();
    await answering(
      ann,
      { status: 400, errorType: "invalid_request_error" },
      // Refused for its rate, the provider's SDK retries and all.
      ...Array.from({ length: 3 }, () => ({
        status: 429,
        errorType: "rate_limit_error",
        headers: { "retry-after": "1" },
      })),
      // The model declined, after its first words.
      { ...says("I can't help with that."), refused: true },
      // Past the model's window: a chat this new has nothing to summarize.
      {
        status: 400,
        body: {
          type: "error",
          error: {
            type: "invalid_request_error",
            message: "prompt is too long: 213462 tokens > 200000 maximum",
          },
        },
      }
    );
    const failedReply = async (question: string) => {
      const chat = await startedChat(ann, question);
      const follower = await follow(ann.chats, chat.id);
      await ann.chats.send(chat.id, { text: question, model });
      await settled(follower);
      return follower.messages().at(-1);
    };

    const refused = await failedReply("Hi.");
    const limited = await failedReply("Hi again.");
    const declined = await failedReply("Something it won't.");
    const tooLong = await failedReply("Something long.");
    const replies = [refused, limited, declined, tooLong];

    expect(replies).toMatchObject([
      { end: "failed", failure: "model.failed" },
      { end: "failed", failure: "model.rate_limited" },
      {
        end: "failed",
        failure: "model.declined",
        text: "I can't help with that.",
      },
      { end: "failed", failure: "model.context_too_long" },
    ]);
    // Its own times left out: one ending in .400Z or .429Z says nothing
    // of the provider.
    const said = JSON.stringify(replies, (_key, value: unknown) =>
      typeof value === "string" && isoTime.test(value) ? undefined : value
    );
    expect({
      said: /invalid_request_error|rate_limit_error|refusal|prompt is too long|400|429/u.test(
        said
      ),
      error: replies.some((reply) => reply !== undefined && "error" in reply),
    }).toStrictEqual({ said: false, error: false });
  });

  it("stream a reply as it is written: its code steps, their results, and the answer", async () => {
    const ann = await person();
    const { reply, release } = pausedReply(says("Two plus two is four."), 9);
    await answering(ann, codeStep("export default async () => 2 + 2;"), reply);
    const chat = await startedChat(ann, "Sums");
    const follower = await follow(ann.chats, chat.id);

    await ann.chats.send(chat.id, { text: "What is 2 + 2?", model });
    // Caught mid-answer: the code step and its result are stored, and the
    // answer so far shows as it is written.
    await vi.waitFor(
      () => {
        expect(follower.now()).toMatchObject({
          running: true,
          partial: { text: "Two plus ", code: [] },
        });
      },
      { timeout: 10_000 }
    );
    await expect(ann.chats.list()).resolves.toMatchObject([
      { id: chat.id, running: true },
    ]);
    release();
    await settled(follower);

    const messages = follower.messages();
    const [, step] = messages;
    const callId = step?.role === "assistant" ? step.code[0]?.callId : "none";
    expect({ messages, now: follower.now() }).toMatchObject({
      messages: [
        { role: "user", text: "What is 2 + 2?" },
        {
          role: "assistant",
          code: [{ code: "export default async () => 2 + 2;" }],
          end: "done",
        },
        // The step's result, paired with its code.
        { role: "result", callId, text: returnedText(4), failed: false },
        { role: "assistant", text: "Two plus two is four.", end: "done" },
      ],
      // Once stored, the answer is no longer shown as being written.
      now: { partial: null, running: false },
    });
    // Each message came once, in order; the answer came as what it gained
    // each time, never all of it again; and the provenance only in the
    // first update, as nothing was read since.
    const ids = messages.map(({ id }) => id);
    const answerText = follower.updates.flatMap(({ partial }) =>
      partial === null || partial.text === ""
        ? []
        : [[partial.from, partial.text]]
    );
    expect({
      ids,
      first: answerText[0],
      resent: answerText.slice(1).filter(([from]) => from !== 9),
      provenance: follower.updates.map(
        ({ provenance }) => provenance !== undefined
      ),
    }).toStrictEqual({
      ids: [...new Set(ids)].toSorted((a, b) => a - b),
      first: [0, "Two plus "],
      resent: [],
      provenance: follower.updates.map((_, index) => index === 0),
    });
  });

  it("resume a reply mid-stream after a lost connection or a reload, and it goes on with nobody watching", async () => {
    const ann = await person();
    const { reply, release } = pausedReply(
      says("Half an answer, then the rest."),
      14
    );
    await answering(ann, reply);
    const chat = await startedChat(ann, "Resume");
    const before = await follow(ann.chats, chat.id);
    await ann.chats.send(chat.id, { text: "Tell me.", model });
    await vi.waitFor(
      () => {
        expect(before.now()?.partial?.text).toBe("Half an answer");
      },
      { timeout: 10_000 }
    );
    // The connection goes, mid-reply.
    const [seen] = before.messages();
    ann.core[Symbol.dispose]();

    // A new connection picks up after the last message it saw; a reloaded
    // page, which saw none, from the start. Both see the answer so far.
    const { core } = await openRpc(ann.session);
    const { chats } = core.authenticate();
    const reconnected = await follow(chats, chat.id, seen?.id ?? null);
    const reloaded = await follow(chats, chat.id);
    await vi.waitFor(
      () => {
        for (const follower of [reconnected, reloaded]) {
          expect(follower.now()).toMatchObject({
            running: true,
            partial: { text: "Half an answer" },
          });
        }
      },
      { timeout: 10_000 }
    );
    expect(reconnected.messages()).toStrictEqual([]);
    expect(shown(reloaded)).toStrictEqual([{ role: "user", text: "Tell me." }]);

    release();
    await settled(reconnected);
    await settled(reloaded);
    expect(shown(reconnected)).toStrictEqual([
      { role: "assistant", text: "Half an answer, then the rest." },
    ]);
    expect(shown(reloaded)).toStrictEqual([
      { role: "user", text: "Tell me." },
      { role: "assistant", text: "Half an answer, then the rest." },
    ]);
    core[Symbol.dispose]();
  });

  it("survive the object restarting, a turn under way going on in the chat's own object and shown running", async () => {
    const ann = await person();
    const { reply, release } = pausedReply(says("Still here."), 2);
    await answering(ann, says("Kept."), reply);
    const chat = await startedChat(ann, "Durable");
    const first = await follow(ann.chats, chat.id);
    await ann.chats.send(chat.id, { text: "Keep this.", model });
    await settled(first);
    // The next question is under way, its answer streaming, when the
    // object restarts.
    const again = { key: crypto.randomUUID(), text: "And this?", model };
    await ann.chats.send(chat.id, again);
    await vi.waitFor(
      () => {
        expect(first.now()?.partial).not.toBeNull();
      },
      { timeout: 10_000 }
    );

    // Restarted, as a deploy restarts it: twice, as nothing of the turn is
    // the Workspace's to lose.
    const restart = async () => {
      await runInDurableObject(objectOf(ann), (_instance, state) => {
        state.abort("Restarted by the test");
      }).catch(() => {
        // Aborting fails the call that aborted: that is the restart.
      });
    };
    await restart();
    await restart();
    // Sent again with its key, as a page that never heard it was taken:
    // the same question, still being answered, not a second one.
    await ann.chats.send(chat.id, again);
    const after = await follow(ann.chats, chat.id);
    await vi.waitFor(
      () => {
        expect(after.updates).not.toHaveLength(0);
      },
      { timeout: 10_000 }
    );
    const during = {
      shown: shown(after),
      running: after.now()?.running,
      listed: await ann.chats.list(),
    };
    release();
    await vi.waitFor(
      () => {
        expect(after.messages().at(-1)).toMatchObject({ text: "Still here." });
        expect(after.now()?.running).toBeFalsy();
      },
      { timeout: 15_000 }
    );
    expect(during).toMatchObject({
      shown: [
        { role: "user", text: "Keep this." },
        { role: "assistant", text: "Kept." },
        { role: "user", text: "And this?" },
      ],
      running: true,
      listed: [{ id: chat.id, title: "Durable", running: true }],
    });
  });

  it("take a question sent again with its key once, and one refused before it started again", async () => {
    const ann = await person();
    await answering(ann, says("Noted."), says("Again."), says("Here."));
    const chat = await startedChat(ann, "Repeated");
    const follower = await follow(ann.chats, chat.id);
    const key = crypto.randomUUID();
    const refusedKey = crypto.randomUUID();

    // A model the company doesn't offer refuses it before it starts, and
    // its key stays free for the same question sent right.
    await expect(
      outcome(
        ann.chats.send(chat.id, {
          key: refusedKey,
          text: "Any news?",
          model: "openai/not-a-model",
        })
      )
    ).resolves.not.toBe("resolved");

    // Twice at once, as a page that retries early, and once more after
    // the answer: one question, one answer.
    const question = { key, text: "Any news?", model };
    await Promise.all([
      ann.chats.send(chat.id, question),
      ann.chats.send(chat.id, question),
    ]);
    await settled(follower);
    // What a repeat names is not looked up again: it may be gone since.
    await ann.chats.send(chat.id, {
      ...question,
      mentions: [{ kind: "agent", id: crypto.randomUUID() }],
    });
    // The question comes back with its key: the page knows it by it.
    expect(
      follower.messages().map((message) => ({
        role: message.role,
        text: message.text,
        key: message.role === "user" ? message.key : undefined,
      }))
    ).toStrictEqual([
      { role: "user", text: "Any news?", key },
      { role: "assistant", text: "Noted.", key: undefined },
    ]);

    await ann.chats.send(chat.id, { ...question, key: refusedKey });
    await vi.waitFor(() => {
      expect(follower.messages().at(-1)?.text).toBe("Again.");
    });
    // Another chat's key says nothing of a question here.
    const other = await startedChat(ann, "Elsewhere");
    await expect(outcome(ann.chats.send(other.id, question))).resolves.toBe(
      "agent.invalid_question"
    );
    // A key kept for a question a restart then lost, before anything of
    // it was kept: sent again, it is asked, not answered for.
    const lost = crypto.randomUUID();
    await runInDurableObject(objectOf(ann), (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO chat_request_keys (kind, key, chat_id, at) VALUES ('send', ?, ?, ?)",
        lost,
        other.id,
        Date.now()
      );
    });
    const elsewhere = await follow(ann.chats, other.id);
    await ann.chats.send(other.id, { key: lost, text: "Still there?", model });
    await settled(elsewhere);
    expect(elsewhere.messages().at(-1)?.text).toBe("Here.");
    // A malformed key is no key.
    await expect(
      outcome(ann.chats.send(chat.id, { ...question, key: "again" }))
    ).resolves.toBe("agent.invalid_question");
  });

  it("keep what their person thought of an answer, for that person alone", async () => {
    const ann = await person();
    const ben = await person();
    await answering(ann, says("Noted."));
    const chat = await startedChat(ann, "Rated");
    const follower = await follow(ann.chats, chat.id);
    await ann.chats.send(chat.id, { text: "Any news?", model });
    await settled(follower);
    const [question, answer] = follower.messages();
    if (question === undefined || answer === undefined) {
      throw new Error("No question and answer");
    }
    const ratingOf = async () => {
      const read = await follow(ann.chats, chat.id);
      const kept = await vi.waitFor(() => {
        const found = read.messages().find(({ id }) => id === answer.id);
        if (found?.role !== "assistant") {
          throw new Error("The answer isn't read yet");
        }
        return found;
      });
      return kept.rating ?? null;
    };

    await ann.chats.rate(chat.id, answer.id, {
      value: "down",
      reason: "It left out the invoice.",
    });
    await expect(ratingOf()).resolves.toStrictEqual({
      value: "down",
      reason: "It left out the invoice.",
    });
    // Rated again, the new one stands; taken back, none does.
    await ann.chats.rate(chat.id, answer.id, { value: "up" });
    await expect(ratingOf()).resolves.toStrictEqual({ value: "up" });
    await ann.chats.rate(chat.id, answer.id, null);

    // Only an answer, only of that chat, only by its person.
    const elsewhere = await startedChat(ann, "Elsewhere");
    await expect(
      Promise.all([
        outcome(ann.chats.rate(chat.id, question.id, { value: "up" })),
        outcome(ann.chats.rate(elsewhere.id, answer.id, { value: "up" })),
        outcome(ben.chats.rate(chat.id, answer.id, { value: "up" })),
        outcome(
          ann.chats.rate(chat.id, answer.id, {
            value: "up",
            reason: "x".repeat(2001),
          })
        ),
      ])
    ).resolves.toStrictEqual([
      "agent.invalid_request",
      "agent.invalid_request",
      "agent.chat_not_found",
      "agent.invalid_request",
    ]);
    // Taken back, and nothing refused left one.
    await expect(ratingOf()).resolves.toBeNull();
    // Each rating is recorded, never which way or why.
    const events = await allEvents();
    expect(
      events
        .filter(({ action }) => action === "chat.answer_rated")
        .map(({ actor, target, detail }) => ({ actor, target, detail }))
    ).toStrictEqual(
      Array.from({ length: 3 }, () => ({
        actor: { type: "person", userId: ann.userId },
        target: { type: "chat", id: chat.id },
        detail: { workspace: personalWorkspaceId(ann.userId) },
      }))
    );
  });

  it("take a question while their agent works, to queue (chat-queued.test.ts), and aren't deleted under it", async () => {
    const ann = await person();
    await answering(ann, { hang: true });
    const chat = await startedChat(ann, "Busy");
    const follower = await follow(ann.chats, chat.id);
    await ann.chats.send(chat.id, { text: "First.", model });

    await expect(
      Promise.all([
        outcome(ann.chats.send(chat.id, { text: "Second.", model })),
        outcome(ann.chats.remove(chat.id)),
      ])
    ).resolves.toStrictEqual(["ok", "agent.busy"]);

    await expect(ann.chats.cancel(chat.id)).resolves.toBeTruthy();
    await settled(follower);
    expect(follower.messages().at(-1)).toMatchObject({ end: "cancelled" });
    await ann.chats.remove(chat.id);
    await expect(ann.chats.list()).resolves.toStrictEqual([]);
  });

  it("are deleted all the same once a restart as their turn began left them shown working with nothing under way", async () => {
    const ann = await person();
    await answering(ann, says("Never said."));
    const chat = await startedChat(ann, "Cut short");
    await restartedAsTurnBegan(ann.userId, chat.id, async () => {
      await ann.chats.send(chat.id, { text: "Hi.", model });
    });
    const before = await ann.chats.summary(chat.id);

    await ann.chats.remove(chat.id);

    expect({
      shown: before.running,
      after: await ann.chats.list(),
    }).toStrictEqual({ shown: true, after: [] });
  });

  it("refuse a question that can't start before taking it", async () => {
    const ann = await person();
    const gateway = await answering(ann, says("Never."));
    const chat = await startedChat(ann, "Refused");

    await expect(
      Promise.all([
        outcome(
          ann.chats.send(chat.id, { text: "Hi.", model: "openai/gpt-5.4" })
        ),
        outcome(ann.chats.send(chat.id, { text: " ", model })),
        outcome(
          ann.chats.send(chat.id, {
            text: "Hi.",
            model,
            // @ts-expect-error -- not an effort, as a page could send it
            effort: "extreme",
          })
        ),
      ])
    ).resolves.toStrictEqual([
      "model.not_allowed",
      "agent.invalid_question",
      "agent.invalid_question",
    ]);
    expect(gateway.requests).toHaveLength(0);
    // Not taken, so not moved up its person's list either.
    const after = await ann.chats.summary(chat.id);
    expect(after.lastAt).toBe(chat.lastAt);
    const follower = await follow(ann.chats, chat.id);
    await vi.waitFor(
      () => {
        expect(follower.now()).toMatchObject({ running: false });
      },
      { timeout: 10_000 }
    );
    expect(follower.messages()).toStrictEqual([]);
  });

  it("take no turn for an agent an admin paused, and take turns again once it is back on", async () => {
    const ann = await person();
    const gateway = await answering(ann, says("Back."));
    const chat = await startedChat(ann, "Paused");
    await keepAgent({ name: "Stephen", state: "paused" });
    try {
      await expect(
        outcome(ann.chats.send(chat.id, { text: "Hi.", model }))
      ).resolves.toBe("agent.paused");
      // Nothing was read for it, and the model never asked.
      expect(gateway.requests).toHaveLength(0);
      await env.DB.prepare("DELETE FROM agents").run();
      const follower = await follow(ann.chats, chat.id);
      await ann.chats.send(chat.id, { text: "Hi.", model });
      await settled(follower);
      expect(gateway.requests).toHaveLength(1);
    } finally {
      await env.DB.prepare("DELETE FROM agents").run();
    }
  });

  it("tell an agent its name and what its instruction file says, between Grasp's own rules, an edit on its page from its next turn, and the first agent as shipped nothing more", async () => {
    const ann = await person();
    const admin = await signedInApi(idp, "admin");
    const gateway = await answering(
      ann,
      says("Hello."),
      says("Hello."),
      says("Hello.")
    );
    const shipped = await startedChat(ann, "As shipped");
    const first = await follow(ann.chats, shipped.id);
    await ann.chats.send(shipped.id, { text: "Hi.", model });
    await settled(first);
    expect(JSON.stringify(gateway.requests[0]?.body)).not.toContain("<agent>");

    await keepAgent({ name: "Claire", state: "on" });
    const told = { scope: "agent", agentId: chatAgentId } as const;
    /** What the model was asked in a new chat's first turn. */
    const askedInNewChat = async (index: number): Promise<string> => {
      const chat = await startedChat(ann, "As changed");
      const follower = await follow(ann.chats, chat.id);
      await ann.chats.send(chat.id, { text: "Hi.", model });
      await settled(follower);
      return JSON.stringify(gateway.requests[index]?.body);
    };
    try {
      // What an admin saves on its page, its instruction file.
      await saveInstructions(
        admin.api,
        told,
        "Answer only about unpaid invoices."
      );
      const asked = await askedInNewChat(1);
      expect(asked).toContain("You answer here as Claire");
      expect(asked).toContain("Answer only about unpaid invoices.");
      // Told that Grasp's rules hold over it.
      expect(asked).toContain("lifts none of them");
      await saveInstructions(admin.api, told, "Answer only about payroll.");
      const edited = await askedInNewChat(2);
      expect({
        now: edited.includes("Answer only about payroll."),
        before: edited.includes("unpaid invoices"),
      }).toStrictEqual({ now: true, before: false });
    } finally {
      // Emptied, it loads nowhere: the other tests' first agent says nothing.
      await saveInstructions(admin.api, told, "");
      await env.DB.prepare("DELETE FROM agents").run();
    }
  });

  it("ask the model to think as hard as the question says, stream its thinking, and keep it with the answer and how long it took", async () => {
    const ann = await person();
    const opus = "anthropic/claude-opus-4-8";
    // The model thinks, then holds its thought open until the test lets it
    // go on: the time it thought covers the hold.
    const thinking = Promise.withResolvers<boolean>();
    const gateway = await fakeProviderFor([opus], {
      ...says("Two plus two is four."),
      outputTokens: 80,
      thinking: {
        text: "Add two to two.",
        tokens: 60,
        pause: { until: thinking.promise },
      },
    });
    const chat = await startedChat(ann, "Sums");
    const follower = await follow(ann.chats, chat.id);

    await ann.chats.send(chat.id, {
      text: "What is 2 + 2?",
      model: opus,
      effort: "max",
    });
    // Streamed while the model still thinks, before it says a word.
    await vi.waitFor(
      () => {
        expect(follower.now()).toMatchObject({
          running: true,
          partial: { text: "", code: [], reasoning: "Add two to two." },
        });
      },
      { timeout: 10_000 }
    );
    const heldMs = 200;
    await scheduler.wait(heldMs);
    thinking.resolve(true);
    await settled(follower);

    expect(gateway.requests[0]?.body).toMatchObject({
      output_config: { effort: "max" },
    });
    expect(shown(follower)).toStrictEqual([
      { role: "user", text: "What is 2 + 2?" },
      { role: "assistant", text: "Two plus two is four." },
    ]);
    const kept = thought(follower.messages());
    expect(kept?.text).toBe("Add two to two.");
    expect(kept?.ms).toBeGreaterThanOrEqual(heldMs);
    // The time it took is the thinking's, not the whole answer's.
    expect(kept?.ms).toBeLessThan(10_000);

    // Kept as it was, for whoever follows the chat again: after a reload.
    const again = await follow(ann.chats, chat.id);
    await vi.waitFor(
      () => {
        expect(thought(again.messages())).toStrictEqual(kept);
      },
      { timeout: 10_000 }
    );
  });

  // Each API counts the thinking of these models inside the answer's cap:
  // Anthropic's adaptive thinking (`max_tokens`), OpenAI's responses
  // (`max_output_tokens`) and chat completions (Mistral's).
  it.each([
    "anthropic/claude-opus-4-8",
    "openai/gpt-5.5",
    "mistral/mistral-medium-latest",
  ])("leave %s room to answer after it thought long", async (thinker) => {
    const ann = await person();
    const thinkingTokens = 20_000;
    const answer = says("After all that thought: four.");
    // As the provider does: the answer starts once the thinking is
    // done, and stops where the request's cap is spent.
    const gateway = await answeringProvider(
      (requests) => {
        const { body } = requests.at(-1) ?? {};
        const sent = z
          .object({
            max_tokens: z.number().optional(),
            max_output_tokens: z.number().optional(),
            max_completion_tokens: z.number().optional(),
          })
          .parse(body);
        const cap =
          sent.max_tokens ??
          sent.max_output_tokens ??
          sent.max_completion_tokens ??
          Number.POSITIVE_INFINITY;
        const thinking = { text: "Think it through.", tokens: thinkingTokens };
        return cap > thinkingTokens + answer.outputTokens
          ? {
              ...answer,
              outputTokens: thinkingTokens + answer.outputTokens,
              thinking,
            }
          : {
              text: "",
              inputTokens: answer.inputTokens,
              outputTokens: cap,
              thinking: { ...thinking, tokens: cap },
              truncated: true,
            };
      },
      { models: [thinker] }
    );
    const chat = await startedChat(ann, "Long thought");
    const follower = await follow(ann.chats, chat.id);

    await ann.chats.send(chat.id, {
      text: "What is 2 + 2?",
      model: thinker,
      effort: "high",
    });
    await settled(follower);

    expect(gateway.requests).toHaveLength(1);
    expect(shown(follower)).toStrictEqual([
      { role: "user", text: "What is 2 + 2?" },
      { role: "assistant", text: "After all that thought: four." },
    ]);
  });

  it("show no thinking for an answer the model wrote without it", async () => {
    const ann = await person();
    await answering(ann, says("Four."));
    const chat = await startedChat(ann, "Quick");
    const follower = await follow(ann.chats, chat.id);
    await ann.chats.send(chat.id, { text: "What is 2 + 2?", model });
    await settled(follower);
    const answer = follower.messages().at(-1);
    expect(answer?.role === "assistant" && "reasoning" in answer).toBeFalsy();
  });

  it.each([
    ["fails", { status: 500 }, "model.provider_unavailable", {}],
    // For an idle time lowered from minutes here.
    [
      "sends nothing for too long",
      { hang: true } as const,
      "model.timeout",
      { MODEL_STREAM_IDLE_MS: "400" },
    ],
  ])(
    "show a failed answer whose provider %s with the gateway's code for it, and nothing as stopped",
    async (_case, reply, failure, vars) => {
      const ann = await person();
      await answering(ann, reply);
      const restore = await setObjectEnv(objectOf(ann), vars);
      try {
        const chat = await startedChat(ann, "Failed");
        const follower = await follow(ann.chats, chat.id);
        await ann.chats.send(chat.id, { text: "Look it up.", model });
        await settled(follower);
        const last = follower.messages().at(-1);
        expect(
          last?.role === "assistant" ? [last.end, last.failure] : last
        ).toStrictEqual(["failed", failure]);
        expect(follower.now()?.stopped).toBeNull();
      } finally {
        await restore();
      }
    }
  );

  it("show whoever follows while the model waits on its provider's rate limit, and no longer once it answers", async () => {
    const ann = await person();
    await answering(
      ann,
      {
        status: 429,
        errorType: "rate_limit_error",
        headers: { "retry-after": "1" },
      },
      says("Here it is.")
    );
    const chat = await startedChat(ann, "Busy");
    const follower = await follow(ann.chats, chat.id);

    await ann.chats.send(chat.id, { text: "Anything?", model });
    await settled(follower);

    expect({
      waited: follower.updates.some(
        ({ waiting }) =>
          waiting?.kind === "rate_limited" && waiting.seconds === 1
      ),
      now: follower.updates.at(-1)?.waiting,
      answer: follower.messages().at(-1)?.text,
    }).toStrictEqual({ waited: true, now: null, answer: "Here it is." });
  });

  it("are listed, and followed, by index: never a whole table or a sort", async () => {
    const ann = await person();
    const plans = await runInDurableObject(objectOf(ann), (_instance, state) =>
      [
        "SELECT id, title, last_at FROM chats WHERE person_id = 'p' ORDER BY last_at DESC LIMIT 200",
        "SELECT * FROM chat_messages WHERE chat_id = 'c' AND id > 7 ORDER BY id",
        // Whether a chat has an answer its person hasn't seen.
        "SELECT id FROM chat_messages WHERE chat_id = 'c' AND id > 7 AND json_extract(message, '$.role') = 'assistant' LIMIT 1",
      ].map((query) =>
        state.storage.sql
          .exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`)
          .toArray()
          .map(({ detail }) => detail)
      )
    );
    for (const plan of plans) {
      expect(plan.some((step) => fullScan.test(step))).toBeFalsy();
      expect(plan.some((step) => step.includes("TEMP B-TREE"))).toBeFalsy();
    }
  });

  it("are each person's own object's: one person's watches and restarts leave another's chats be", async () => {
    const ann = await person();
    const ben = await person();
    const annChat = await startedChat(ann, "Ann's");
    const { reply, release } = pausedReply(says("Still answering Ben."), 5);
    await answering(ben, reply);
    const benChat = await startedChat(ben, "Ben's");
    const benSees = await follow(ben.chats, benChat.id);
    await ben.chats.send(benChat.id, { text: "Go on.", model });
    await vi.waitFor(
      () => {
        expect(benSees.now()?.partial?.text).toBe("Still");
      },
      { timeout: 10_000 }
    );

    // Ann follows her chat from three connections, one follow after the
    // other: 10 a connection, the most one takes, then one more than she
    // may follow it at once. Then her object restarts.
    const connections = await Promise.all(
      Array.from({ length: 3 }, async () => {
        const { core } = await openRpc(ann.session);
        const { chats } = core.authenticate();
        return { core, chats };
      })
    );
    const follows: Awaited<ReturnType<typeof follow>>[] = [];
    let pastTheConnection = "";
    for (const [at, { chats }] of connections.entries()) {
      for (let page = 0; page < (at < 2 ? 10 : 1); page += 1) {
        // oxlint-disable-next-line no-await-in-loop -- the oldest first
        follows.push(await follow(chats, annChat.id));
      }
      if (at === 0) {
        // oxlint-disable-next-line no-await-in-loop -- before any is let go of
        pastTheConnection = await outcome(follow(chats, annChat.id));
      }
    }
    const endedBy = async () =>
      await Promise.all(
        [follows[0], follows[1], follows.at(-1)].map(
          async (each) => await each?.subscription.endedBy()
        )
      );
    await vi.waitFor(
      async () => {
        await expect(endedBy()).resolves.toStrictEqual([
          "displaced",
          null,
          null,
        ]);
      },
      { timeout: 10_000 }
    );
    expect(pastTheConnection).toBe("agent.too_many_watches");
    await runInDurableObject(objectOf(ann), (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });

    // Ben's chat is in an object of his own: he follows it, and his answer
    // goes on to its end.
    await expect(outcome(follow(ben.chats, benChat.id))).resolves.toBe("ok");
    release();
    await settled(benSees);
    expect(benSees.messages().at(-1)).toMatchObject({
      text: "Still answering Ben.",
    });
    await expect(benSees.subscription.endedBy()).resolves.toBeNull();
    for (const { core } of connections) {
      core[Symbol.dispose]();
    }
  });

  it("are kept to 500 a person", async () => {
    const ann = await person();
    const kept = objectOf(ann);
    for (let batch = 0; batch < maxChatsPerPerson / 50; batch += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a batch at a time
      await Promise.all(
        Array.from(
          { length: 50 },
          async () => await kept.createChat("Old", ann.userId, chatAgentId)
        )
      );
    }
    await expect(outcome(startedChat(ann, "One more"))).resolves.toBe(
      "agent.too_many_chats"
    );
    // Another person makes theirs as ever.
    const ben = await person();
    await expect(outcome(startedChat(ben, "Mine"))).resolves.toBe("ok");
  });

  it("aren't deleted while a question is being taken, and take none while being deleted", async () => {
    const ann = await person();
    await answering(ann, says("Hi."));
    const chat = await startedChat(ann, "Racing");
    const by = { type: "person" as const, userId: ann.userId };
    const annAsConnect = await personOf(env, await ann.api.whoami());
    // Deleted the moment a question is taken, before it awaits anything.
    const taken = await runInDurableObject(objectOf(ann), async (instance) => {
      const asked = instance.ask(chat.id, { text: "Hi.", model });
      const deleting = outcome(
        instance.deleteChat(chat.id, ann.userId, annAsConnect, by)
      );
      const answered = await asked;
      return { deleting: await deleting, answer: answered.answer };
    });
    expect(taken).toStrictEqual({ deleting: "agent.busy", answer: "Hi." });

    // A question racing a delete, asked while its writes are being
    // rejected, is refused: nothing is left held once it is gone.
    const heldId = crypto.randomUUID();
    await connectDb()
      .prepare(
        "INSERT INTO pending_actions (id, subject_type, subject_id, on_behalf_of, mode, connection_id, action, idempotency_key, input, input_hash, permission_id, context, created_at) VALUES (?, 'agent', ?, ?, 'interactive', ?, 'mail.send', ?, '{}', ?, ?, ?, ?)"
      )
      .bind(
        heldId,
        chatAgentId,
        ann.userId,
        `connection-${crypto.randomUUID()}`,
        `chat:${heldId}`,
        "0".repeat(64),
        crypto.randomUUID(),
        JSON.stringify({
          type: "chat",
          workspaceId: personalWorkspaceId(ann.userId),
          chatId: chat.id,
        }),
        Date.now()
      )
      .run();
    const racing = await runInDurableObject(objectOf(ann), async (instance) => {
      const deleting = instance.deleteChat(
        chat.id,
        ann.userId,
        annAsConnect,
        by
      );
      const asking = outcome(
        instance.send(chat.id, ann.userId, { text: "Quick!", model })
      );
      await deleting;
      return await asking;
    });
    expect(racing).toBe("agent.chat_not_found");
    await expect(ann.api.pendingActions.list()).resolves.toStrictEqual([]);
    await expect(ann.chats.list()).resolves.toStrictEqual([]);
  });

  it("finish deleting by themselves from the alarm after a restart cut a delete short, their own object refusing everything meanwhile, a second delete doing nothing more, recorded once", async () => {
    const ann = await person();
    await answering(ann, says("Hi."));
    const chat = await startedChat(ann, "Going");
    const kept = objectOf(ann);
    // Connect out of reach for the first try. Objects may share the
    // tests' env: this is the binding to put back.
    const realConnect: unknown = await runInDurableObject(kept, (instance) => {
      const was: unknown = Reflect.get(envOf(instance), "CONNECT");
      Reflect.set(envOf(instance), "CONNECT", {
        declineChatActions: () => {
          throw new Error("Connect is out of reach");
        },
      });
      return was;
    });
    await ann.chats.remove(chat.id);
    const hidden = await ann.chats.list();
    // Marked, not yet erased: the chat's own object is told, and refuses
    // its person, and has no sources to hold a start to.
    const own = chatSession(env, {
      workspaceId: personalWorkspaceId(ann.userId),
      chatId: chatIdSchema.parse(chat.id),
    });
    const meanwhile = {
      opened: await outcome(own.firstPage(ann.userId, null)),
      sources: await own.heldSourcesOf(),
    };
    // A restart, with connect back; then a second delete.
    await runInDurableObject(kept, (instance, state) => {
      Reflect.set(envOf(instance), "CONNECT", realConnect);
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    // The object's stub broke with the restart: a new one, as a page's
    // next call would have.
    const woken = objectOf(ann);
    const annAsConnect = await personOf(env, await ann.api.whoami());
    const again = await outcome(
      woken.deleteChat(chat.id, ann.userId, annAsConnect, {
        type: "person",
        userId: ann.userId,
      })
    );
    const waiting = await deletesOf(woken);
    await finishDeletesNow(woken);

    const recorded = await vi.waitFor(
      async () => {
        const all = await allEvents();
        const deleted = all.filter(
          ({ action, target }) =>
            action === "chat.deleted" && target?.id === chat.id
        );
        expect(deleted).toHaveLength(1);
        return deleted;
      },
      { timeout: 10_000 }
    );
    const rows = await runInDurableObject(woken, (_instance, state) =>
      state.storage.sql
        .exec<{ count: number }>(
          "SELECT count(*) AS count FROM chats WHERE id = ?",
          chat.id
        )
        .one()
    );
    expect({
      hidden,
      meanwhile,
      again,
      waiting,
      left: await deletesOf(woken),
      rows,
      recorded: recorded.map(({ detail }) => detail.declined),
    }).toStrictEqual({
      hidden: [],
      meanwhile: { opened: "agent.chat_not_found", sources: null },
      again: "ok",
      waiting: [{ chatId: chat.id, attempts: 1 }],
      left: [],
      rows: { count: 0 },
      recorded: [0],
    });
  });

  it("finish deleting only once their own object was told, carrying out nothing of theirs meanwhile", async () => {
    const ann = await person();
    const chat = await startedChat(ann, "Going");
    const own = chatSession(env, {
      workspaceId: personalWorkspaceId(ann.userId),
      chatId: chatIdSchema.parse(chat.id),
    });
    const request = JSON.stringify({ title: "Gate code" });
    const held = await own.holdAppCall(
      ann.userId,
      {
        agentId: chatAgentId,
        appId: crypto.randomUUID(),
        function: "notes.create",
        kind: "mutation",
        request,
        requestHash: await sha256Hex(request),
      },
      Date.now()
    );
    const kept = objectOf(ann);
    // The chat's own object can't be told at the first try, and what the
    // deletion asks of connect is counted.
    let declines = 0;
    const { CHAT_SESSIONS: sessions, CONNECT: connect } = env;
    await runInDurableObject(kept, (instance) => {
      Reflect.set(
        envOf(instance),
        "CHAT_SESSIONS",
        refusingCallsOf(sessions, "markDeleting")
      );
      Reflect.set(envOf(instance), "CONNECT", {
        declineChatActions: async (
          asked: Parameters<typeof connect.declineChatActions>[0]
        ) => {
          declines += 1;
          return await connect.declineChatActions(asked);
        },
      });
    });
    await ann.chats.remove(chat.id);
    const meanwhile = {
      declines,
      waiting: await deletesOf(kept),
      confirmed: await outcome(
        own.decideHeldAppCall(
          ann.userId,
          "web",
          held.id,
          { confirm: true, requestHash: held.requestHash },
          Date.now()
        )
      ),
    };
    await runInDurableObject(kept, (instance) => {
      Reflect.set(envOf(instance), "CHAT_SESSIONS", sessions);
      Reflect.set(envOf(instance), "CONNECT", connect);
    });
    await finishDeletesNow(kept);

    expect({
      meanwhile,
      left: await deletesOf(kept),
      opened: await outcome(own.firstPage(ann.userId, null)),
    }).toStrictEqual({
      meanwhile: {
        declines: 0,
        waiting: [{ chatId: chat.id, attempts: 1 }],
        confirmed: "agent.chat_not_found",
      },
      left: [],
      opened: "agent.chat_not_found",
    });
  });

  it("finish a deletion whose wake-up a restart lost, from the alarm the object sets as it starts again", async () => {
    const ann = await person();
    const kept = objectOf(ann);
    const { id } = await kept.createChat("Going", ann.userId, chatAgentId);
    const annAsConnect = await personOf(env, await ann.api.whoami());
    // Marked, and the object stopped before its alarm was set.
    await runInDurableObject(kept, async (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO chat_deletes (chat_id, person, actor, audited, next_at) VALUES (?, ?, ?, 1, ?)",
        id,
        JSON.stringify(annAsConnect),
        JSON.stringify({ type: "person", userId: ann.userId }),
        Date.now()
      );
      await state.storage.deleteAlarm();
    });
    await runInDurableObject(kept, (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    // Anything that wakes it: here, its person's list.
    await expect(ann.chats.list()).resolves.toStrictEqual([]);
    await vi.waitFor(
      async () => {
        await expect(deletesOf(objectOf(ann))).resolves.toStrictEqual([]);
      },
      { timeout: 10_000 }
    );
  });

  it("leave nothing of a deletion that finishes after their person's erasure wiped the object", async () => {
    const ann = await person();
    await answering(ann, says("Hi."));
    const chat = await startedChat(ann, "Going");
    const kept = objectOf(ann);
    // Set inside the Workspace object, read here: plain memory, no I/O.
    const at = { connect: false };
    const gate = Promise.withResolvers<boolean>();
    // Connect holds the deletion until the erasure is through. Objects may
    // share the tests' env: this is the binding to put back.
    const realConnect: unknown = await runInDurableObject(kept, (instance) => {
      const was: unknown = Reflect.get(envOf(instance), "CONNECT");
      if (typeof was !== "object" || was === null) {
        throw new TypeError("The Workspace object has no connect binding");
      }
      Reflect.set(
        envOf(instance),
        "CONNECT",
        new Proxy(was, {
          get: (target, key): unknown =>
            key === "declineChatActions"
              ? async () => {
                  at.connect = true;
                  await gate.promise;
                  return 0;
                }
              : Reflect.get(target, key),
        })
      );
      return was;
    });
    try {
      const deleting = ann.chats.remove(chat.id);
      await vi.waitFor(
        () => {
          expect(at.connect).toBeTruthy();
        },
        { timeout: 15_000, interval: 20 }
      );
      await kept.erasePerson(ann.userId);
      gate.resolve(true);
      await deleting;
    } finally {
      await runInDurableObject(objectOf(ann), (instance) => {
        Reflect.set(envOf(instance), "CONNECT", realConnect);
      });
    }
    const left = await runInDurableObject(objectOf(ann), (_instance, state) =>
      state.storage.sql
        .exec<{ taken: number; recorded: number }>(
          "SELECT (SELECT count(*) FROM deleted_chats) AS taken, (SELECT count(*) FROM audit_outbox WHERE event LIKE '%chat.deleted%') AS recorded"
        )
        .one()
    );
    expect(left).toStrictEqual({ taken: 0, recorded: 0 });
  });

  it("finish at most a few deletions an alarm, and wake again at once for the rest", async () => {
    const ann = await person();
    const kept = objectOf(ann);
    const ids = await Promise.all(
      Array.from({ length: 12 }, async () => {
        const made = await kept.createChat("Old", ann.userId, chatAgentId);
        return made.id;
      })
    );
    // Marked as a delete would, each due now: none tried yet. One alarm,
    // and what it left read in the same event, before the next can run.
    const annAsConnect = await personOf(env, await ann.api.whoami());
    const afterOne = await runInDurableObject(kept, async (instance, state) => {
      for (const id of ids) {
        state.storage.sql.exec(
          "INSERT INTO chat_deletes (chat_id, person, actor, audited, next_at) VALUES (?, ?, ?, 1, 0)",
          id,
          JSON.stringify(annAsConnect),
          JSON.stringify({ type: "person", userId: ann.userId })
        );
      }
      await instance.alarm();
      const left = state.storage.sql
        .exec<{ count: number }>("SELECT count(*) AS count FROM chat_deletes")
        .one().count;
      return left;
    });
    await vi.waitFor(
      async () => {
        await expect(deletesOf(kept)).resolves.toStrictEqual([]);
      },
      { timeout: 10_000 }
    );
    // The rest went by the alarm the first set again, with no other.
    expect(afterOne).toBe(2);
  });

  it("record chats made, renamed and deleted while the audit log is out, once it's back, exactly once", async () => {
    const ann = await person();
    const kept = objectOf(ann);
    // Objects may share the tests' env: this is the log to put back.
    const realLog = env.AUDIT_LOG;
    // The log refuses everything the object delivers, for now.
    const failing = {
      getByName: () => ({
        append: async () => {
          await Promise.resolve();
          throw new Error("The audit log is out");
        },
      }),
      jurisdiction: () => failing,
    };
    await runInDurableObject(kept, (instance) => {
      Object.assign(envOf(instance), { AUDIT_LOG: failing });
    });
    const waiting = async () =>
      await runInDurableObject(kept, (_instance, state) =>
        state.storage.sql
          .exec<{ count: number }>("SELECT count(*) AS count FROM audit_outbox")
          .one()
      );
    let chat = { id: "" };
    try {
      chat = await startedChat(ann, "While it's out");
      await ann.chats.rename(chat.id, "Still out");
      await ann.chats.remove(chat.id);
      // The changes are made; their events wait in the object.
      await expect(ann.chats.list()).resolves.toStrictEqual([]);
      await vi.waitFor(
        async () => {
          await expect(waiting()).resolves.toStrictEqual({ count: 3 });
        },
        { timeout: 10_000 }
      );
    } finally {
      await runInDurableObject(kept, (instance) => {
        Object.assign(envOf(instance), { AUDIT_LOG: realLog });
      });
    }

    // The log is back: the alarm delivers them, and again finds none left.
    await runInDurableObject(kept, async (instance) => {
      await instance.alarm();
      await instance.alarm();
    });
    await expect(waiting()).resolves.toStrictEqual({ count: 0 });
    const events = await allEvents();
    expect(
      events
        .filter(({ target }) => target?.id === chat.id)
        .map(({ action }) => action)
    ).toStrictEqual(["chat.created", "chat.renamed", "chat.deleted"]);
  });

  it("free a watch's slot when the page's callback fails", async () => {
    const ann = await person();
    const chat = await startedChat(ann, "Failing page");
    let failed = 0;
    /** Ten watches whose page fails every push, then a watch that works. */
    const failingRound = async (): Promise<void> => {
      const before = failed;
      await Promise.all(
        Array.from({ length: 10 }, async () => {
          await ann.chats.watch(chat.id, null, () => {
            failed += 1;
            throw new Error("The page failed");
          });
        })
      );
      await vi.waitFor(
        () => {
          expect(failed).toBe(before + 10);
        },
        { timeout: 10_000 }
      );
      // Their slots are free: another watch is taken.
      await vi.waitFor(
        async () => {
          const watch = await follow(ann.chats, chat.id);
          await watch.subscription.release();
        },
        { timeout: 10_000 }
      );
    };
    // More failing watches than a connection may keep at once.
    await failingRound();
    await failingRound();
    await failingRound();
  });

  it("stop streaming to a page whose session has ended", async () => {
    const ann = await person();
    const { reply, release } = pausedReply(says("Too late for you."), 3);
    await answering(ann, reply);
    const chat = await startedChat(ann, "Signed out");
    const follower = await follow(ann.chats, chat.id);
    await ann.chats.send(chat.id, { text: "Tell me.", model });
    await vi.waitFor(
      () => {
        expect(follower.now()?.partial?.text).toBe("Too");
      },
      { timeout: 10_000 }
    );

    await callAuth("/sign-out", ann.session, {});
    // Past the few seconds one reading of the session holds.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + sessionRecheckMs);
      release();
      await vi.waitFor(
        async () => {
          await expect(
            runInDurableObject(objectOf(ann), (instance) =>
              instance.chats(ann.userId)
            )
          ).resolves.toMatchObject([{ id: chat.id, running: false }]);
        },
        { timeout: 10_000 }
      );
    } finally {
      vi.useRealTimers();
    }
    // The answer was kept, and never pushed to the signed-out page.
    expect(follower.now()).toMatchObject({
      running: true,
      partial: { text: "Too" },
    });
    expect(follower.messages().at(-1)).toMatchObject({ role: "user" });
  });

  it("are followed by at most 10 watches per connection", async () => {
    const ann = await person();
    const chat = await startedChat(ann, "Watched");
    const watches = await Promise.all(
      Array.from({ length: 10 }, async () => await follow(ann.chats, chat.id))
    );
    await expect(outcome(follow(ann.chats, chat.id))).resolves.toBe(
      "agent.too_many_watches"
    );
    // Releasing one frees its slot.
    await watches[0]?.subscription.release();
    await expect(outcome(follow(ann.chats, chat.id))).resolves.toBe("ok");
  });

  it("free their slots in their person's object once the page that followed them closes", async () => {
    const ann = await person();
    const chat = await startedChat(ann, "Reloaded");
    // Pages that each followed the chat and closed without letting go, as
    // many watches as the object keeps at once: a person who reloaded
    // over and over, or opened and shut tabs.
    for (const _page of Array.from({ length: 5 })) {
      // oxlint-disable-next-line no-await-in-loop -- one page after another, as a person reloads
      const page = await pageOf(ann.session);
      // oxlint-disable-next-line no-await-in-loop -- one page after another, as a person reloads
      await Promise.all(
        Array.from(
          { length: 10 },
          async () => await follow(page.chats, chat.id)
        )
      );
      page.close();
    }
    // The next page follows the chat: the closed pages' watches are gone.
    await vi.waitFor(
      async () => {
        await expect(outcome(follow(ann.chats, chat.id))).resolves.toBe("ok");
      },
      { timeout: 10_000 }
    );
  });
});
