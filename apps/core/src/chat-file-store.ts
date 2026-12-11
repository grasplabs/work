import { toHex } from "@grasp-os/shared/encoding";
import type { ChatRef } from "@grasp-os/shared/ids";

// Where a chat's files keep their bytes: the deployment's own `FILES`
// bucket (in the EU, as every bucket the admin provisions), under the
// chat's prefix, one object a file, by its random ID, never by what it
// holds, so nothing of one person's files is told by another's. A picture
// is kept whole, any other file as the text core read from it, never its
// original (chat-files.ts). Only core holds the binding: every read goes
// through core, as its person, and no URL of the bucket is ever handed
// out. The chat's own object keeps each file's record (its size and
// SHA-256, db/chat/schema.ts) and checks the bytes against it once they
// are stored (`storedAs`); a file goes with its chat (`eraseChatFiles`),
// and a person's whole prefix with them (`erasePersonFiles`).

/** The prefix every chat's files are under. */
export const chatFilesPrefix = "chat-files/";

/** The prefix of chat `chat`'s files. */
const chatPrefix = ({ workspaceId, chatId }: ChatRef): string =>
  `${chatFilesPrefix}${workspaceId}/${chatId}/`;

/** The key file `fileId` of chat `chat` is kept under. */
export const chatFileKey = (chat: ChatRef, fileId: string): string =>
  `${chatPrefix(chat)}${fileId}`;

/**
 * Stores file `fileId`'s bytes, which R2 refuses unless they are the
 * SHA-256 given: a repeat stores the same bytes again.
 */
export const putChatFile = async (
  env: Pick<Env, "FILES">,
  chat: ChatRef,
  fileId: string,
  bytes: Uint8Array,
  sha256: string
): Promise<void> => {
  await env.FILES.put(chatFileKey(chat, fileId), bytes, { sha256 });
};

/** Whether file `fileId` is stored, at `bytes` long with SHA-256 `sha256`. */
export const storedAs = async (
  env: Pick<Env, "FILES">,
  chat: ChatRef,
  fileId: string,
  { bytes, sha256 }: { bytes: number; sha256: string }
): Promise<boolean> => {
  const head = await env.FILES.head(chatFileKey(chat, fileId));
  if (head === null || head.size !== bytes) {
    return false;
  }
  const kept = head.checksums.sha256;
  if (kept === undefined) {
    return false;
  }
  return toHex(new Uint8Array(kept)) === sha256;
};

/** File `fileId`'s bytes whole (a picture for the model, a file's text); `null` for none. */
export const readChatFile = async (
  env: Pick<Env, "FILES">,
  chat: ChatRef,
  fileId: string
): Promise<Uint8Array | null> => {
  const object = await env.FILES.get(chatFileKey(chat, fileId));
  return object === null ? null : new Uint8Array(await object.arrayBuffer());
};

/** File `fileId` as a stream, for a page to show; `null` for none. */
export const streamChatFile = async (
  env: Pick<Env, "FILES">,
  chat: ChatRef,
  fileId: string
): Promise<R2ObjectBody | null> =>
  await env.FILES.get(chatFileKey(chat, fileId));

/** Deletes file `fileId`'s bytes: one never stored deletes nothing. */
export const deleteChatFile = async (
  env: Pick<Env, "FILES">,
  chat: ChatRef,
  fileId: string
): Promise<void> => {
  await env.FILES.delete(chatFileKey(chat, fileId));
};

/**
 * Deletes everything under `under`, a page of keys at a time, and checks
 * nothing is left: refused when something is, to be tried again.
 */
const eraseUnder = async (
  env: Pick<Env, "FILES">,
  under: string
): Promise<void> => {
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a page after the other
    const listed = await env.FILES.list({ prefix: under, limit: 1000 });
    if (listed.objects.length === 0) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- a page after the other
    await env.FILES.delete(listed.objects.map(({ key }) => key));
  }
};

/** Deletes every file of chat `chat`, also one whose record never was kept. */
export const eraseChatFiles = async (
  env: Pick<Env, "FILES">,
  chat: ChatRef
): Promise<void> => {
  await eraseUnder(env, chatPrefix(chat));
};

/** Deletes every file of every chat of workspace `workspaceId`. */
export const erasePersonFiles = async (
  env: Pick<Env, "FILES">,
  workspaceId: ChatRef["workspaceId"]
): Promise<void> => {
  await eraseUnder(env, `${chatFilesPrefix}${workspaceId}/`);
};
