import type { ChatQuestion } from "@grasp-os/shared/chat";
import { expect } from "@playwright/test";
import type { Locator } from "@playwright/test";

import type { apiOf } from "./people.ts";

// New chats as a page starts them (`ChatQuestion.start`): the page names
// the chat, and its first question, or the first file it carries, makes it.

type Api = ReturnType<typeof apiOf>["api"];

/** Asks `question` in a new chat named `title`, which it makes; answers its ID. */
export const askInNewChat = async (
  api: Api,
  title: string,
  question: Omit<ChatQuestion, "key" | "start">
): Promise<string> => {
  const id = crypto.randomUUID();
  const key = crypto.randomUUID();
  await api.chats.send(id, { ...question, key, start: { key, title } });
  return id;
};

/**
 * A new chat named `title` with nothing in it yet, as a file attached under
 * its start makes it, then taken out again; answers its ID.
 */
export const emptyChat = async (api: Api, title: string): Promise<string> => {
  const id = crypto.randomUUID();
  const key = crypto.randomUUID();
  const file = await api.chats.attachFile(
    id,
    { name: "start.txt", bytes: new TextEncoder().encode("Start.") },
    key,
    { key, title }
  );
  await api.chats.removeFile(id, file.id);
  return id;
};

/**
 * Until the chat in `chat` (its region) has no turn going: its messages
 * are busy while one runs, until it has ended, its check of what it built
 * included ("Checking the App…"), and the chat takes a question again.
 * Looked at once the turn's words show, it is never idle before the turn.
 */
export const turnOver = async (
  chat: Locator,
  { timeout }: { timeout: number }
): Promise<void> => {
  await expect(
    chat.getByLabel("Messages", { exact: true }).locator('[aria-busy="true"]')
  ).toHaveCount(0, { timeout });
};
