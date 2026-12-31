import { z } from "zod";

import type { Role } from "./roles.ts";

/**
 * The kinds of thing a question may mention: what the person picks with
 * `/` (skills) or `@` (context) in the composer.
 */
export const chatMentionKinds = [
  "skill",
  "connector",
  "app",
  "workflow",
  "person",
] as const;

export type ChatMentionKind = (typeof chatMentionKinds)[number];

/** The kinds a question already asked may show: the agents once made by hand too. */
const shownMentionKinds = [...chatMentionKinds, "agent"] as const;

export type ShownMentionKind = (typeof shownMentionKinds)[number];

/** One thing a question mentions: of a kind, by its ID (a person's user ID). */
export const chatMentionSchema = z.strictObject({
  kind: z.enum(chatMentionKinds),
  id: z.string().min(1).max(256),
});

export type ChatMention = z.infer<typeof chatMentionSchema>;

/**
 * A member of the organization a question can mention (`ChatsApi.people`):
 * by name and user ID, and by role for the organization's admins alone,
 * whose member list shows it.
 */
export interface MentionablePerson {
  id: string;
  name: string;
  role?: Role;
}

/** Only the fields a question needs to draw its tokens, as resolved when sent. */
export const shownMentionSchema = chatMentionSchema.extend({
  kind: z.enum(shownMentionKinds),
  label: z.string(),
  provider: z.string().optional(),
  hasLogo: z.boolean().optional(),
  face: z.string().optional(),
});

export type ShownMention = z.infer<typeof shownMentionSchema>;

export interface MentionableConnector {
  id: string;
  name: string;
  provider: string;
  hasLogo: boolean;
}

/** Most things one question mentions. */
export const chatMentionsMax = 20;

/** A question's mentions: at most {@link chatMentionsMax}, each once. */
export const chatMentionsSchema = z
  .array(chatMentionSchema)
  .max(chatMentionsMax)
  .refine(
    (mentions) =>
      new Set(mentions.map(({ kind, id }) => `${kind}:${id}`)).size ===
      mentions.length,
    { message: "Each mention once" }
  );
