import type { ChatChannel } from "@grasp-os/shared/chat-platforms";
import type { PostableCard } from "chat";

import { countSignal } from "./signals.ts";
import { slackRefusalCode, slackUninstalled } from "./slack-refusals.ts";
import { slackAdapter } from "./slack.ts";
import { teamsAdapter } from "./teams.ts";

// An answer, a run's end and a question carried on with are posted through
// here, on the platform they belong to.

/**
 * Where an answer goes: a conversation it can post and type in. A Chat
 * SDK thread is one; so is a kept conversation posted to through the
 * adapter.
 */
export interface Conversation {
  id: string;
  post: (message: string | PostableCard) => Promise<unknown>;
  startTyping: () => Promise<void>;
}

/** The adapter that posts to `platform`'s conversations, if Grasp has one. */
const adapterFor = async (env: Env, platform: string) => {
  if (platform === "teams") {
    return await teamsAdapter(env);
  }
  return platform === "slack" ? slackAdapter(env) : undefined;
};

/**
 * Whether `error` says the app was uninstalled: Teams answers 403 to a bot
 * no longer in the chat, which its adapter throws as a `PermissionError`;
 * Slack refuses the token.
 */
const isUninstalled = (error: unknown): boolean =>
  (error instanceof Error && error.name === "PermissionError") ||
  slackUninstalled.has(slackRefusalCode(error) ?? "");

/**
 * What posts in `platform`'s conversation `threadId` through its adapter:
 * a post refused as the app was uninstalled is counted (`uninstalled`).
 * Throws what posting threw.
 */
export const channelPoster = async (
  env: Env,
  platform: ChatChannel,
  threadId: string
): Promise<Conversation> => {
  const adapter = await adapterFor(env, platform);
  if (adapter === undefined) {
    throw new Error(`No adapter posts to ${platform}`);
  }
  return {
    id: threadId,
    post: async (content) => {
      try {
        return await adapter.postMessage(threadId, content);
      } catch (error) {
        if (isUninstalled(error)) {
          await countSignal(env, platform, "uninstalled");
        }
        throw error;
      }
    },
    startTyping: async () => {
      await adapter.startTyping(threadId);
    },
  };
};

/**
 * Posts `line` in `conversation`, counted as not sent when `platform`
 * refuses it. Throws what posting threw.
 */
export const postLine = async (
  env: Env,
  platform: ChatChannel,
  conversation: Conversation,
  line: string | PostableCard
): Promise<void> => {
  try {
    await conversation.post(line);
  } catch (error) {
    await countSignal(env, platform, "send_failed");
    throw error;
  }
};
