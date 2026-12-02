import type { ChatRef } from "@grasp-os/shared/ids";
import { chatIdSchema, workspaceIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { and, eq, lte, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { chatErasureKeys, erasureNotices } from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { conversation } from "./durable-objects.ts";
import { erasureKeysOf } from "./history-access.ts";

// An erasure in the Brain told to the chats that read what it took, at
// once, instead of when each is next opened: a tab open on one sees the
// result withheld within a minute or two, and its held writes go
// (agent-conversation.ts `withholdErased`). Each chat's reads are kept by
// what an erasure is told by (`chat_erasure_keys`, written before a read
// is handed over); each erasure is kept as a notice before the Brain is
// asked (`erasure_notices`), and told from the clock to every chat its
// keys and people find, once its grace is over, until every one was. The
// keys only pick the chats: whether an erasure took what one read is the
// chat's own check, the same as when it is opened.

/**
 * How long a notice waits before it is told: longer than a read takes
 * between the Brain answering it and its keys being kept, so no chat that
 * read what the erasure took is missed.
 */
export const erasureGraceMs = 60_000;

/**
 * Keeps what the code run of `personId`'s chat `ref` read (`sources`), by
 * what an erasure is told by, before the read is handed over.
 */
export const keepErasureKeys = async (
  env: Env,
  ref: ChatRef,
  personId: string,
  sources: readonly string[]
): Promise<void> => {
  const keys = erasureKeysOf(sources);
  if (keys.length === 0) {
    return;
  }
  await drizzle(env.DB).run(
    sql`INSERT OR IGNORE INTO ${chatErasureKeys} (key, person_id, workspace_id, chat_id)
      SELECT value, ${personId}, ${ref.workspaceId}, ${ref.chatId} FROM json_each(${JSON.stringify(keys)})`
  );
};

/** Whether the chat `ref` names took in what was erased: none to take for one gone. */
const tellChat = async (
  env: Env,
  { workspaceId, chatId }: { workspaceId: string; chatId: string }
): Promise<boolean> => {
  try {
    await conversation(env, {
      workspaceId: workspaceIdSchema.parse(workspaceId),
      chatId: chatIdSchema.parse(chatId),
    }).applyErasures();
    return true;
  } catch (error) {
    log.warn("chat.erasure_untold", {
      workspaceId,
      chatId,
      ...errorFields(error),
    });
    return false;
  }
};

/**
 * Tells each chat what an erasure whose grace is over by `now` may have
 * taken, a notice after another, and lets a notice go once every chat it
 * finds was told; one a chat couldn't take is told again on the next run.
 */
export const tellErasures = async (
  env: Env,
  now = Date.now()
): Promise<void> => {
  const db = drizzle(env.DB);
  const notices = await db
    .select()
    .from(erasureNotices)
    .where(lte(erasureNotices.createdAt, new Date(now - erasureGraceMs)));
  for (const notice of notices) {
    // oxlint-disable-next-line no-await-in-loop -- one notice after another
    const chats = await db
      .selectDistinct({
        workspaceId: chatErasureKeys.workspaceId,
        chatId: chatErasureKeys.chatId,
      })
      .from(chatErasureKeys)
      .where(
        or(
          inList(chatErasureKeys.key, notice.keys),
          inList(chatErasureKeys.personId, notice.people)
        )
      );
    // oxlint-disable-next-line no-await-in-loop -- one notice after another
    const told = await Promise.all(
      chats.map(async (chat) => await tellChat(env, chat))
    );
    if (told.every(Boolean)) {
      // oxlint-disable-next-line no-await-in-loop -- one notice after another
      await db.delete(erasureNotices).where(eq(erasureNotices.id, notice.id));
    }
  }
};

/** Drops what chat `ref`, or every chat of person `personId`, read, by its keys. */
export const dropErasureKeys = async (
  env: Pick<Env, "DB">,
  of: { chat: ChatRef } | { personId: string }
): Promise<void> => {
  await drizzle(env.DB)
    .delete(chatErasureKeys)
    .where(
      "chat" in of
        ? and(
            eq(chatErasureKeys.workspaceId, of.chat.workspaceId),
            eq(chatErasureKeys.chatId, of.chat.chatId)
          )
        : eq(chatErasureKeys.personId, of.personId)
    );
};
