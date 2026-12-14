import { z } from "zod";

import { defineErrorFamily } from "./errors.ts";
import { connectionIdSchema } from "./ids.ts";
import type { ConnectionId } from "./ids.ts";
import { oneLineText } from "./members.ts";

// What a person chose for their Home: the topics to show them and to leave
// out, and the connections Home may read for them. Their own, kept only in
// their own Workspace object (core's workspace.ts) and never read for
// anyone else. Until their first save every connection they can use is
// on; after it, only what they kept. A connection they chose and can no
// longer reach is left out whenever the choices are read: a choice never
// outlives the person's access to what it names.

/** The bounds of a person's Home choices. */
export const homePreferencesLimits = {
  /** Most connections a person may choose for Home. */
  maxConnections: 100,
  /** Most topics in each list (what to show, what to leave out). */
  maxRulesPerList: 20,
  /** Longest topic, in characters. */
  maxRuleLength: 200,
} as const;

/** Why a call on a person's Home choices was refused. */
export const homePreferencesErrors = defineErrorFamily({
  "home.invalid_preferences": "Check your topics and save again.",
  "home.connection_not_accessible":
    "An app is no longer yours. Turn it off and save.",
  "home.preferences_changed": "Changed in another window. Open them again.",
  // Kept choices that can't be read: refused, never read as every
  // connection (as before a first save) nor as any other choice, and
  // carrying the version kept (`details.version`), so the person's next
  // save replaces them.
  // A first save undone because whether the person was erased couldn't
  // be read after it (core's home-rpc.ts): nothing of it was kept.
  "home.preferences_not_kept": "Your choices weren't kept. Save them again.",
  "home.preferences_unreadable":
    "Home couldn't read your saved choices. Choose again and save to replace them.",
  "home.brief_running":
    "Your brief is already being made. Wait a moment, then open Home again.",
  "home.brief_failed":
    "Home couldn't make your brief this time. Try again in a minute.",
});

/**
 * A topic, in the person's own words, on one line (`oneLineText`): what
 * a briefing will be told, so nothing in it can pass for a line of its
 * own or turn the text around it.
 */
const ruleSchema = z
  .string()
  .trim()
  .min(1)
  .max(homePreferencesLimits.maxRuleLength)
  .regex(oneLineText);

/** A list of topics, each once (whatever its case). */
const rulesSchema = z
  .array(ruleSchema)
  .max(homePreferencesLimits.maxRulesPerList)
  .refine(
    (rules) =>
      new Set(rules.map((rule) => rule.toLowerCase())).size === rules.length,
    { message: "Each topic once." }
  );

/** What a person chose for their Home. */
export const homePreferencesSchema = z.strictObject({
  /**
   * The connections Home may read for them, by ID, each one they can
   * use. Once saved, only a connection named here is ever read, and empty
   * is none; before their first save, Home reads every connection they
   * can use, and shows them so (core's home-rpc.ts).
   */
  enabledConnectionIds: z
    .array(connectionIdSchema)
    .max(homePreferencesLimits.maxConnections)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "Each connection once.",
    }),
  /** What to show them ("Show me"). */
  focusRules: rulesSchema,
  /** What to leave out ("Don't show me"). */
  muteRules: rulesSchema,
});
export type HomePreferences = z.output<typeof homePreferencesSchema>;

/**
 * A person's choices as kept before they saved any (version 0). Not what
 * Home reads then: that is every connection they can use (core's
 * home-rpc.ts).
 */
export const noHomePreferences: HomePreferences = {
  enabledConnectionIds: [],
  focusRules: [],
  muteRules: [],
};

/** A version of a person's choices: 0 before their first save. */
export const homePreferencesVersionSchema = z.int().min(0);

/** A version kept with saved choices: the first save is 1. */
export const keptHomePreferencesVersionSchema = z.int().min(1);

/** A person's choices as core keeps them, and which save they are. */
export interface HomePreferencesView {
  preferences: HomePreferences;
  /** Counts their saves; a save names the one it replaces. */
  version: number;
}

// A person's Home brief: their day, made of what Grasp synced from the
// connections they chose (today's and tomorrow's meetings, read from their
// calendars as synced, and mail that waits for their answer, which a model
// picks and words), for them alone, kept only in their own Workspace object
// (core's home-brief.ts). Plain text: shown as text, never as Markdown or
// HTML, and whatever it cites is one of the items core listed for it, by
// core's own key.

/** The bounds of a brief. */
export const homeBriefLimits = {
  /** Most entries: half for meetings, half for mail (core's home-brief.ts). */
  maxEntries: 24,
  /** Longest entry, in characters: one line. */
  maxEntryLength: 160,
  /** Most items one entry cites. */
  maxCitations: 8,
  /** Longest key of an entry. */
  maxKeyLength: 256,
} as const;

/**
 * The shape of a brief kept now. One of another shape is none, and the
 * person makes it again.
 */
export const homeBriefFormat = 3;

/** An item an entry cites: one core listed for the brief. */
const citedSchema = z.strictObject({
  /** The Brain's key for it. */
  key: z.string().min(1),
  /** The connection its sync came from. */
  connectionId: connectionIdSchema,
});

/** What a brief read from one connection the person chose. */
const briefSourceSchema = z.strictObject({
  connectionId: connectionIdSchema,
  /** What it reaches, as people know it (Gmail, Outlook). */
  name: z.string(),
  /**
   * How much of it the brief weighed: its meetings listed, and its mail
   * threads the model was asked about.
   */
  items: z.int().min(0),
  /** Whether Grasp holds anything synced from it that they may read. */
  synced: z.boolean(),
  /** Whether more mail came in the window than the brief weighed. */
  more: z.boolean(),
  /**
   * How many more events today and tomorrow it holds than the brief
   * listed: events past what the brief read, which may be all-day ones
   * until the calendar syncs keep a fact that says so, counted with them.
   */
  meetingsLeft: z.int().min(0),
});

/** One line of a brief. */
const briefEntrySchema = z.strictObject({
  /** A meeting, or mail that waits for the person's answer. */
  kind: z.enum(["meeting", "reply"]),
  /**
   * What it is about, the same in every brief: a meeting's connection and
   * event, a mail's connection and thread. What the person did with an
   * entry is kept by it.
   */
  key: z.string().min(1).max(homeBriefLimits.maxKeyLength),
  /** Who or what, in one plain line. */
  text: z.string().min(1).max(homeBriefLimits.maxEntryLength),
  /**
   * When, ISO 8601 with its offset: a meeting's start, the latest mail of
   * a thread; null if none.
   */
  at: z.iso.datetime({ offset: true }).nullable(),
  /** Whether the person has yet to answer the meeting's invitation. */
  pending: z.boolean(),
  cites: z.array(citedSchema).max(homeBriefLimits.maxCitations),
});
export type HomeBriefEntry = z.output<typeof briefEntrySchema>;

/** A person's Home brief. */
export const homeBriefSchema = z.strictObject({
  format: z.literal(homeBriefFormat),
  /** When it was made, ISO 8601. */
  madeAt: z.iso.datetime(),
  /** What it covers: mail since then, ISO 8601. */
  since: z.iso.datetime(),
  /** Most important first. */
  entries: z.array(briefEntrySchema).max(homeBriefLimits.maxEntries),
  /** Each chosen connection it read, in the order they were chosen. */
  sources: z.array(briefSourceSchema),
  /** How many chosen connections they can't use now, so it didn't read. */
  unreachable: z.int().min(0),
});
export type HomeBrief = z.output<typeof homeBriefSchema>;

/** A person's brief as Home shows it. */
export interface HomeBriefView {
  /** The last brief made; null before the first. */
  brief: HomeBrief | null;
  /** Whether one is being made now. */
  making: boolean;
  /**
   * Whether one can be made at all: false while the organization has no
   * AI provider to make it with.
   */
  canMake: boolean;
}

/** A connection a person may choose for Home to read. */
export interface ChoosableConnection {
  id: ConnectionId;
  /** What it reaches, as people know it (Gmail, Outlook). */
  name: string;
  /** The account at the provider, such as an email address. */
  account: string | null;
}

/** The signed-in person's Home. */
export interface HomeApi {
  /**
   * Their choices, without a connection they can no longer use: before
   * their first save (version 0), every connection they can use. Refused
   * (`home.preferences_unreadable`, with the version kept) when kept
   * choices can't be read: never read as other than what was saved.
   */
  preferences: () => Promise<HomePreferencesView>;
  /** The connections they may choose for Home to read now. */
  choosable: () => Promise<ChoosableConnection[]>;
  /**
   * Replaces their choices, if `version` is still the one kept
   * (`home.preferences_changed` if not: another window saved since).
   * Refused for a connection they can't use
   * (`home.connection_not_accessible`).
   */
  setPreferences: (
    preferences: z.input<typeof homePreferencesSchema>,
    version: number
  ) => Promise<HomePreferencesView>;
  /** Their last brief, and whether one is being made or can be. */
  brief: () => Promise<HomeBriefView>;
  /**
   * Makes a new brief from what Grasp synced from the connections Home
   * reads for them (`preferences`) and they can still use, and keeps it
   * in place of the last. Refused while one is being made
   * (`home.brief_running`); one that fails keeps the last
   * (`home.brief_failed`, or the model's own refusal), and one made for
   * choices saved again meanwhile is not kept
   * (`home.preferences_changed`).
   */
  makeBrief: () => Promise<HomeBriefView>;
}
