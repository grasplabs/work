import { agentErrors } from "@grasp-os/shared/agent";
import type { AuditActor } from "@grasp-os/shared/audit";
import { chatChannelSchema } from "@grasp-os/shared/chat-platforms";
import type { ChatChannel } from "@grasp-os/shared/chat-platforms";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatId, ChatRef } from "@grasp-os/shared/ids";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { outboxed } from "./audit/outbox.ts";
import type { ChatFacts } from "./chat-transcript.ts";
import { channelThreads } from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { channelConversation } from "./platform/durable-objects.ts";
import {
  channelWorkspaceId,
  personOfChannel,
} from "./platform/personal-workspace.ts";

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
 * first messages at once, one row is made and both read it back. One
 * statement: a row already there has `direct`, in no index, set to what
 * it holds, which changes nothing and returns it.
 */
export const channelThreadOf = async (
  env: Env,
  thread: ChannelThread
): Promise<ChatRef> => {
  const row = await drizzle(env.DB)
    .insert(channelThreads)
    .values({
      ...thread,
      chatId: chatIdSchema.parse(crypto.randomUUID()),
      createdAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [
        channelThreads.userId,
        channelThreads.platform,
        channelThreads.threadId,
      ],
      set: { direct: sql`${channelThreads.direct}` },
    })
    .returning({ chatId: channelThreads.chatId })
    .get();
  // Never: the statement returns the row it made or found.
  if (row === undefined) {
    throw agentErrors.create("agent.chat_not_found");
  }
  return { workspaceId: channelWorkspaceId(thread.userId), chatId: row.chatId };
};

/**
 * The ref of `thread`'s conversation, as its row says now; `undefined`
 * when none was made there, or it was forgotten. Never makes one.
 */
export const channelThreadFound = async (
  env: Env,
  { userId, platform, threadId }: Omit<ChannelThread, "direct">
): Promise<ChatRef | undefined> => {
  const row = await drizzle(env.DB)
    .select({ chatId: channelThreads.chatId })
    .from(channelThreads)
    .where(
      and(
        eq(channelThreads.userId, userId),
        eq(channelThreads.platform, platform),
        eq(channelThreads.threadId, threadId)
      )
    )
    .get();
  return row === undefined
    ? undefined
    : { workspaceId: channelWorkspaceId(userId), chatId: row.chatId };
};

/**
 * What conversation `ref` is, as its row says now; `undefined` for a ref
 * no row holds: forgotten, erased, or never made.
 */
export const channelThreadAt = async (
  env: Env,
  ref: ChatRef
): Promise<
  (ChannelThread & { facts: Omit<ChatFacts, "privateRead"> }) | undefined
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
 * to answer for: asked again while that is all there is, refused
 * (`agent.delete_under_way`), with nothing changed. One already erased
 * whose row is left (a call before erased it, then failed to record it)
 * is counted here, as its row goes with this call's event: no row goes
 * unrecorded. Audited once, as `by`'s, with how many went and how many
 * didn't. Nothing is forgotten when Teams is turned off, or after a while
 * unused. How many it forgot.
 */
export const forgetChatApps = async (
  env: Env,
  person: ConnectionPerson,
  by: AuditActor
): Promise<number> => {
  const { userId } = person;
  const refs = await channelThreadsOf(env, userId);
  const forgotten: ChatId[] = [];
  let going = 0;
  let answering = 0;
  let underWay = false;
  /** The action's event, and the rows of what it forgot, in one batch. */
  const record = async () => {
    const db = drizzle(env.DB);
    await db.batch([
      outboxed(db, {
        actor: by,
        action: "chat.apps_deleted",
        target: { type: "person", id: userId },
        detail: {
          workspace: channelWorkspaceId(userId),
          deleted: forgotten.length,
          failed: answering,
        },
      }),
      db
        .delete(channelThreads)
        .where(
          and(
            eq(channelThreads.userId, userId),
            inList(channelThreads.chatId, forgotten)
          )
        ),
    ]);
  };
  for (const ref of refs) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one object at a time
      if (await channelConversation(env, ref).forget(userId, person, by)) {
        going += 1;
      }
      forgotten.push(ref.chatId);
    } catch (error) {
      const code = agentErrors.codeOf(error);
      if (code === "agent.delete_under_way") {
        underWay = true;
      } else if (code === "agent.conversation_answering") {
        answering += 1;
      } else {
        // What was forgotten before is recorded, and its rows go, so the
        // next message there starts anew; this one is asked again.
        if (forgotten.length > 0) {
          // oxlint-disable-next-line no-await-in-loop -- once, as the loop ends
          await record();
        }
        throw error;
      }
    }
  }
  if (going === 0 && answering === 0 && underWay) {
    throw agentErrors.create("agent.delete_under_way");
  }
  await record();
  if (answering > 0) {
    throw agentErrors.create("agent.conversation_answering");
  }
  return forgotten.length;
};
