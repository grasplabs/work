import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { env } from "cloudflare:workers";

import type { DraftWriter } from "../src/apps/drafts/drafts.ts";
import { memberOf } from "../src/auth/identity.ts";
import { chatSession } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { testRunOpening } from "./agent-chat.ts";

/**
 * The agent of `person`'s chat `chatId` writing a draft for them, in turn
 * `turnId` and code step `callId`, as chat/assistant/builds.ts writes one: as
 * the person, with their role and teams read now.
 */
export const agentWriting = async (
  person: { userId: string },
  chatId: string,
  {
    turnId = null,
    callId = null,
  }: { turnId?: string | null; callId?: string | null } = {}
): Promise<DraftWriter> => {
  const by = await memberOf(env, person.userId);
  if (by === undefined) {
    throw new Error("No such member.");
  }
  return {
    by,
    chat: {
      workspaceId: personalWorkspaceId(person.userId),
      chatId: chatIdSchema.parse(chatId),
      turnId,
      callId,
    },
  };
};

/**
 * The agent of `person`'s chat `chatId` writing `subject`'s draft in turn
 * `turnId`, from a code run of that turn's in code step `call-<turnId>`,
 * as chat/assistant/builds.ts writes one: its turn and step as the chat's
 * object names them (`codeRunOf`), which keeps the subject as the chat's work.
 */
export const chatWriting = async (
  person: { userId: string },
  chatId: string,
  subject: ChatSubject,
  turnId: string
): Promise<DraftWriter> => {
  const chat = chatSession(env, {
    workspaceId: personalWorkspaceId(person.userId),
    chatId: chatIdSchema.parse(chatId),
  });
  const run = await chat.openCodeRun(person.userId, turnId, {
    ...testRunOpening,
    toolCallId: `call-${turnId}`,
  });
  return await agentWriting(
    person,
    chatId,
    await chat.codeRunOf(person.userId, run, subject)
  );
};
