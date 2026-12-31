import { z } from "zod";

/**
 * A chat app a person talks to the agent through, by the name of its Chat
 * SDK adapter (`teams` first, any platform after): lowercase, so it reads
 * the same in a chat, an audit event and the door it came through
 * (`/api/channels/<platform>`). Never `web`, which is Grasp's own.
 */
export const chatPlatformSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/u)
  .refine((platform) => platform !== "web", {
    message: "web is Grasp's own channel, not a chat platform",
  });

export type ChatPlatform = z.infer<typeof chatPlatformSchema>;

/**
 * The chat platforms and mail Grasp is reached through, as each writes its
 * own name, by adapter name: the same in every language. Every list of
 * chat accounts, places and chats names them from here.
 */
export const chatPlatformNames: Readonly<Record<string, string>> = {
  teams: "Microsoft Teams",
  slack: "Slack",
  discord: "Discord",
  gchat: "Google Chat",
  "google-chat": "Google Chat",
  github: "GitHub",
  linear: "Linear",
};

/** A chat platform as people know it, or its adapter's name for one not listed. */
export const chatPlatformName = (platform: string): string =>
  chatPlatformNames[platform] ?? platform;

/**
 * Which channel a chat came through: Grasp's own app (`web`), or a chat
 * platform.
 */
export const chatChannelSchema = z.union([
  z.literal("web"),
  chatPlatformSchema,
]);

export type ChatChannel = z.infer<typeof chatChannelSchema>;
