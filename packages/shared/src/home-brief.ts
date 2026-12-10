import { z } from "zod";

import { defineErrorFamily } from "./errors.ts";
import { connectionIdSchema } from "./ids.ts";
import type { HomeItemSource } from "./waiting.ts";

// A person's Home brief (core's home-brief-rpc.ts): what their assistant
// read for them today through the connections they reach, as notices, and
// a line on the day. It is written only when they ask for it (`refresh`),
// by a turn of the platform's assistant in a chat of theirs Grasp shows
// nowhere (core's home-brief-writer.ts): it reads as they may, through the
// same calls a chat's code makes, and anything it would change waits in
// connect as a held write, which what waits on them lists. Reading the
// brief (`read`) asks no model and no connection. Everything here is the
// person's own, and never read for anyone else.

/** The bounds of a person's Home brief. */
export const homeBriefLimits = {
  /** Most connections a person may name for their brief. */
  maxEnabledConnections: 100,
  /** Most rules in each of their lists (what to look for, what to leave out). */
  maxRulesPerList: 20,
  /** Longest rule, in characters. */
  maxRuleLength: 200,
  /** Most notices one brief writes a day. */
  maxCardsPerDay: 25,
  /** Most connections one run of the brief reads. */
  maxConnectionsReadPerRun: 8,
  /** Fifteen minutes: how soon after a brief was ready it may be asked again. */
  refreshCooldownMs: 15 * 60_000,
  /** Three minutes: a run not done by then counts as failed, and may be asked again. */
  staleRunTimeoutMs: 3 * 60_000,
  /** How many days a brief's notices are kept. */
  cardRetentionDays: 30,
  /** One minute. */
  minSnoozeMs: 60_000,
  /** Thirty days. */
  maxSnoozeMs: 30 * 24 * 3_600_000,
} as const;

/** Why a call on the Home brief was refused. */
export const homeBriefErrors = defineErrorFamily({
  "home.refresh_cooldown":
    "Your brief was just updated. You can look again in a few minutes.",
  "home.invalid_preferences":
    "Home can't keep those preferences. Check your topics and try again.",
  "home.connection_not_accessible":
    "One of those apps isn't one you can use anymore. Turn it off and save again.",
  "home.card_not_found":
    "That card isn't on Home anymore. Look again for what's new.",
  "home.invalid_snooze":
    "Pick a time between one minute and thirty days from now.",
  "home.invalid_feedback": "That rating couldn't be kept. Try again.",
  "home.rules_limit_reached":
    "You have as many topics as Home can take. Remove one first.",
});

/** One of a person's rules for their brief, in their own words. */
const ruleSchema = z.string().trim().min(1).max(homeBriefLimits.maxRuleLength);

/** A list of rules, each once (whatever its case). */
const rulesSchema = z
  .array(ruleSchema)
  .max(homeBriefLimits.maxRulesPerList)
  .refine(
    (rules) =>
      new Set(rules.map((rule) => rule.toLowerCase())).size === rules.length,
    { message: "Each rule once." }
  );

/** What a person chose for their brief. */
export const homePreferencesSchema = z.strictObject({
  /**
   * The connections it may read, by ID: each one the person uses. Empty
   * for all of them.
   */
  enabledConnectionIds: z
    .array(connectionIdSchema)
    .max(homeBriefLimits.maxEnabledConnections)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "Each connection once.",
    }),
  /** What it should look for. */
  focusRules: rulesSchema,
  /** What it should leave out. */
  muteRules: rulesSchema,
});
export type HomePreferences = z.output<typeof homePreferencesSchema>;

/** What a notice holds beyond its title and summary. */
export const homeBriefNoticePayloadSchema = z.strictObject({
  body: z.string().trim().min(1).max(2000).optional(),
  facts: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(60),
        value: z.string().trim().min(1).max(300),
      })
    )
    .max(8)
    .optional(),
});
export type HomeBriefNoticePayload = z.output<
  typeof homeBriefNoticePayloadSchema
>;

/** A notice of the brief, as the person reads it. */
export interface HomeBriefCard {
  id: string;
  /** The company day it was written for (`YYYY-MM-DD`). */
  dayKey: string;
  kind: "notice";
  /** The connection it was read through; null when it rests on none. */
  connectionId: string | null;
  /** Its connection, as the catalog names it. */
  source: HomeItemSource;
  /** An http(s) link to what it is about, at its source. */
  sourceUrl: string | null;
  title: string;
  summary: string;
  payload: HomeBriefNoticePayload;
  /** A snooze that ran out reads as open. */
  status: "open" | "snoozed" | "dismissed";
  /** ISO 8601, while snoozed. */
  snoozeUntil: string | null;
  feedback: "up" | "down" | null;
  /** ISO 8601. */
  createdAt: string;
  /** ISO 8601. */
  updatedAt: string;
}

/** The person's brief today, as core keeps it. */
export interface HomeBriefView {
  /** The company's day now (`YYYY-MM-DD` in its time zone). */
  dayKey: string;
  /**
   * `idle` when no brief was asked for today; `failed` too for one that
   * didn't finish in time. Asked again with `refresh`.
   */
  runStatus: "idle" | "running" | "ready" | "failed";
  summaryText: string | null;
  /** Today's notices, the newest first. */
  cards: HomeBriefCard[];
  /** When a brief was last ready (ISO 8601). */
  lastRefreshAt: string | null;
  /** When the brief may be asked again (ISO 8601); null when it may now. */
  nextRefreshAt: string | null;
  preferences: HomePreferences;
}

/** A card's ID. */
const cardIdSchema = z.uuid();

/** Rates a card, and, given, leaves out what it was about from now on. */
export const setHomeFeedbackSchema = z.strictObject({
  cardId: cardIdSchema,
  feedback: z.enum(["up", "down"]).nullable(),
  /** A rule added to what the brief leaves out. */
  muteRule: ruleSchema.optional(),
});

/** Sets a card aside until a time, between one minute and thirty days on. */
export const snoozeHomeCardSchema = z.strictObject({
  cardId: cardIdSchema,
  /** ISO 8601; core checks it is between one minute and thirty days from now. */
  snoozeUntil: z.iso.datetime({ offset: true }),
});

/** Dismisses a card. */
export const dismissHomeCardSchema = z.strictObject({ cardId: cardIdSchema });

/** Puts a card set aside back among the open ones. */
export const reopenHomeCardSchema = z.strictObject({ cardId: cardIdSchema });

/** The signed-in person's Home brief. */
export interface HomeBriefApi {
  /**
   * Their brief today, as kept: asks no model and no connection, and
   * starts nothing.
   */
  read: () => Promise<HomeBriefView>;
  /**
   * Asks for today's brief: answers at once, `running` while it is
   * written (`read` again for it). One at a time; refused within
   * `refreshCooldownMs` of the last that was ready
   * (`home.refresh_cooldown`).
   */
  refresh: () => Promise<HomeBriefView>;
  /**
   * Saves what the brief reads and looks for. Refused for a connection
   * the person doesn't use (`home.connection_not_accessible`).
   */
  savePreferences: (
    prefs: z.input<typeof homePreferencesSchema>
  ) => Promise<HomePreferences>;
  /** Rates a card of theirs; with `muteRule`, leaves that out from now on. */
  setFeedback: (input: z.input<typeof setHomeFeedbackSchema>) => Promise<{
    feedback: "up" | "down" | null;
    preferences: HomePreferences;
  }>;
  snooze: (
    input: z.input<typeof snoozeHomeCardSchema>
  ) => Promise<HomeBriefCard>;
  dismiss: (
    input: z.input<typeof dismissHomeCardSchema>
  ) => Promise<HomeBriefCard>;
  reopen: (
    input: z.input<typeof reopenHomeCardSchema>
  ) => Promise<HomeBriefCard>;
}
