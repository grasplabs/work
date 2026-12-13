import { z } from "zod";

import { defineErrorFamily } from "./errors.ts";
import { connectionIdSchema } from "./ids.ts";
import { oneLineText } from "./members.ts";

// What a person chose for their Home: the topics to show them and to leave
// out, and the connections Home may read for them. Their own, kept only in
// their own Workspace object (core's workspace.ts) and never read for
// anyone else. A connection they chose and can no longer reach is left out
// whenever the choices are read: a choice never outlives the person's
// access to what it names.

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
  "home.invalid_preferences":
    "Home can't keep those choices. Check your topics and try again.",
  "home.connection_not_accessible":
    "One of those apps isn't one you can use anymore. Turn it off and save again.",
  "home.preferences_changed":
    "Your Home choices changed in another window. Open them again to see what was saved.",
  // Kept choices that can't be read: never read as more than was chosen,
  // and carrying the version kept (`details.version`), so the person's
  // next save replaces them.
  "home.preferences_unreadable":
    "Home couldn't read your saved choices. Choose again and save to replace them.",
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
   * use. Empty for none: only a connection named here is ever read.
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

/** A person's choices before they chose any. */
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

/** The signed-in person's Home. */
export interface HomeApi {
  /**
   * Their choices, without a connection they can no longer use. Refused
   * (`home.preferences_unreadable`, with the version kept) when they can't
   * be read: never read as more than was chosen.
   */
  preferences: () => Promise<HomePreferencesView>;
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
}
