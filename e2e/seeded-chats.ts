// A chat that started on an earlier day, through the product's own path for
// what an API can't backdate, as the seed writes one (scripts/seed/seed.ts
// `seedChats`): the chat made by a page's start with a file attached under
// it (`ChatStart`), which makes the chat's own object without opening its
// pi; its transcript written into that object's file through pi's own
// storage (scripts/seed/chats.ts `writeTranscript`), each answer marked as
// no model's; then the file taken out again. The local stack reaches no
// model, and a question sent now is asked now.
import { DatabaseSync } from "node:sqlite";

import { writeTranscript } from "../scripts/seed/chats.ts";
import type { ChatSeed } from "../scripts/seed/chats.ts";
import type { apiOf } from "./people.ts";
import { objectDatabases } from "./stack.ts";

/** The ChatSession object's file in the stack's state that holds file `fileId`. */
const chatObjectFile = async (fileId: string): Promise<string> => {
  for (const file of await objectDatabases("ChatSession")) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const table = db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'files'"
        )
        .get();
      if (
        table !== undefined &&
        db.prepare("SELECT 1 FROM files WHERE id = ?").get(fileId) !== undefined
      ) {
        return file;
      }
    } finally {
      db.close();
    }
  }
  throw new Error(`No chat's object in the stack's state holds file ${fileId}`);
};

/**
 * A chat of the person whose session is `api`, titled `title`, with
 * `turns`, its first question asked at `start` (ms) and each next one six
 * minutes on, as scripts/seed/chats.ts spaces them. Its ID.
 */
export const chatFrom = async (
  api: ReturnType<typeof apiOf>["api"],
  title: string,
  turns: ChatSeed["turns"],
  start: number
): Promise<string> => {
  const id = crypto.randomUUID();
  const key = crypto.randomUUID();
  const file = await api.chats.attachFile(
    id,
    { name: "start.txt", bytes: new TextEncoder().encode("Start.") },
    key,
    { key, title }
  );
  await writeTranscript(
    await chatObjectFile(file.id),
    { by: "eva", title, hoursAgo: 0, turns },
    start
  );
  await api.chats.removeFile(id, file.id);
  return id;
};
