import { agentErrors } from "@grasp-os/shared/agent";
import type { AuditActor } from "@grasp-os/shared/audit";
import { chatChannelSchema } from "@grasp-os/shared/chat";
import type { ChatChannel } from "@grasp-os/shared/chat";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatId, ChatRef } from "@grasp-os/shared/ids";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { chatAgentId } from "./agent-scope.ts";
import { outboxed } from "./audit-outbox.ts";
import { channelThreads } from "./db/core/schema.ts";
import { channelConversation, workspace } from "./durable-objects.ts";
import {
  channelWorkspaceId,
  personalWorkspaceId,
  personOfChannel,
} from "./personal-workspace.ts";

// Which object holds each person's conversation in a chat app thread
// (channel-conversation.ts): one row per person, platform and thread, in
// core's D1, as the door finds it by who wrote and where, and as a
// person's erasure and Settings › Forget chat apps find all of theirs.
// The row is made by the first message and never changed: deleting it is
// the only change, and the next message then makes a new object, as an
// erased object never opens again.

/** Where a person wrote, as the door verified it. */
export interface ChannelThread {
  userId: string;
  platform: ChatChannel;
  threadId: string;
  /** Whether the platform named it their direct message with the bot. */
  direct: boolean;
}

/**
 * The ref of `thread`'s conversation, made on its first message: of two
 * first messages at once, one row is made and both read it back.
 */
export const channelThreadOf = async (
  env: Env,
  thread: ChannelThread
): Promise<ChatRef> => {
  const db = drizzle(env.DB);
  const where = and(
    eq(channelThreads.userId, thread.userId),
    eq(channelThreads.platform, thread.platform),
    eq(channelThreads.threadId, thread.threadId)
  );
  await db
    .insert(channelThreads)
    .values({
      ...thread,
      chatId: chatIdSchema.parse(crypto.randomUUID()),
      createdAt: new Date(),
    })
    .onConflictDoNothing()
    .run();
  const row = await db
    .select({ chatId: channelThreads.chatId })
    .from(channelThreads)
    .where(where)
    .get();
  // Gone between the two statements only if forgotten meanwhile.
  if (row === undefined) {
    throw agentErrors.create("agent.chat_not_found");
  }
  return { workspaceId: channelWorkspaceId(thread.userId), chatId: row.chatId };
};

/**
 * What conversation `ref` is, as its row says now; `undefined` for a ref
 * no row holds: forgotten, erased, or never made.
 */
export const channelThreadAt = async (
  env: Env,
  ref: ChatRef
): Promise<
  | (ChannelThread & {
      facts: {
        personId: string;
        via: ChatChannel;
        agentId: string;
        thread: string | null;
      };
    })
  | undefined
> => {
  const userId = personOfChannel(ref.workspaceId);
  if (userId === undefined) {
    return undefined;
  }
  const row = await drizzle(env.DB)
    .select()
    .from(channelThreads)
    .where(
      and(
        eq(channelThreads.userId, userId),
        eq(channelThreads.chatId, ref.chatId)
      )
    )
    .get();
  const platform = chatChannelSchema.safeParse(row?.platform);
  if (row === undefined || !platform.success) {
    return undefined;
  }
  return {
    userId,
    platform: platform.data,
    threadId: row.threadId,
    direct: row.direct,
    facts: {
      personId: userId,
      via: platform.data,
      agentId: chatAgentId,
      // A direct message answers its person alone (chat-turn.ts
      // `answersAlone`); any other thread is read by all in it.
      thread: row.direct ? null : row.threadId,
    },
  };
};

/** The refs of every chat app conversation of `userId`'s. */
export const channelThreadsOf = async (
  env: Env,
  userId: string
): Promise<ChatRef[]> => {
  const rows = await drizzle(env.DB)
    .select({ chatId: channelThreads.chatId })
    .from(channelThreads)
    .where(eq(channelThreads.userId, userId))
    .all();
  return rows.map(({ chatId }) => ({
    workspaceId: channelWorkspaceId(userId),
    chatId,
  }));
};

/**
 * Forgets every conversation `person` had with the platform's assistant in
 * a chat app (Settings › Forget chat apps): each object erases what it
 * holds by itself (`ChannelConversation.forget`), and its row goes with
 * the one event of the action, in one batch, so their next message there
 * starts anew. One a turn works in stays, refused by its own object in the
 * write that marks it (`agent.conversation_answering`, once the others
 * went); one that only waits on its person is forgotten, its step stopped
 * and what waits declined. One still being forgotten is the call before's
 * to answer for, and one it already erased is counted again by nothing,
 * only its row goes; asked again while that is all there is, refused
 * (`agent.delete_under_way`), and nothing is audited. Audited once, as
 * `by`'s, with how many went and how many didn't. Nothing is forgotten
 * when Teams is turned off, or after a while unused. How many it forgot.
 */
export const forgetChatApps = async (
  env: Env,
  person: ConnectionPerson,
  by: AuditActor
): Promise<number> => {
  const { userId } = person;
  const refs = await channelThreadsOf(env, userId);
  const going: ChatId[] = [];
  const gone: ChatId[] = [];
  let answering = 0;
  let underWay = false;
  for (const ref of refs) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one object at a time
      const forgot = await channelConversation(env, ref).forget(
        userId,
        person,
        by
      );
      (forgot ? going : gone).push(ref.chatId);
    } catch (error) {
      const code = agentErrors.codeOf(error);
      if (code === "agent.delete_under_way") {
        underWay = true;
      } else if (code === "agent.conversation_answering") {
        answering += 1;
      } else {
        throw error;
      }
    }
  }
  const db = drizzle(env.DB);
  const rowsOf = (chatIds: readonly ChatId[]) =>
    db
      .delete(channelThreads)
      .where(
        and(
          eq(channelThreads.userId, userId),
          inArray(channelThreads.chatId, [...chatIds])
        )
      );
  if (going.length === 0 && answering === 0 && (underWay || gone.length > 0)) {
    if (gone.length > 0) {
      await rowsOf(gone);
    }
    if (underWay) {
      throw agentErrors.create("agent.delete_under_way");
    }
    return 0;
  }
  // RELEASE WINDOW (contract: drop with `chats.via`): the hidden chats the
  // release before kept for a chat app's conversations, in their Workspace.
  const before = await workspace(env, personalWorkspaceId(userId))
    .forgetChatApps(userId, person, by)
    .then(
      (count) => ({ count, answering: false }),
      (error: unknown) => {
        if (agentErrors.codeOf(error) !== "agent.conversation_answering") {
          throw error;
        }
        return { count: 0, answering: true };
      }
    );
  await db.batch([
    outboxed(db, {
      actor: by,
      action: "chat.apps_deleted",
      target: { type: "person", id: userId },
      detail: {
        workspace: channelWorkspaceId(userId),
        deleted: going.length,
        failed: answering,
      },
    }),
    rowsOf([...going, ...gone]),
  ]);
  if (answering > 0 || before.answering) {
    throw agentErrors.create("agent.conversation_answering");
  }
  return going.length + before.count;
};
