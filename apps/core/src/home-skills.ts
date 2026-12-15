import { skillBodyOf } from "@grasp-os/brain-next/skills";
import { homeSkillLimits } from "@grasp-os/shared/home-skills";
import type {
  HomeFollowUpAction,
  HomeSkillOverlay,
} from "@grasp-os/shared/home-skills";

import type { SkillCard } from "./brain-skills.ts";
import { homeSkillMetaOf } from "./skill-needs.ts";
import type { HomeSkillMeta } from "./skill-needs.ts";

// Home's skills, hub and spokes: `home-triage` turns what
// changed in a person's mail and calendar into cards, `home-draft`
// prepares one card, and every other skill named `home-…` is a spoke
// they route a card to (`home-attio`), or, when it says `alwaysInclude`,
// a policy every Home prompt holds. Grasp ships the hub and its spokes
// (release-skills.ts); a company adapts any of them, or adds its own, as
// it does any skill, and the person's listing decides which one is theirs
// (home-skills-resolve.ts). A skill is guidance and grants nothing: every
// tool a spoke names is still called as the person, checked when called.
//
// This file holds what needs nothing of the platform: how the read skills
// split into the suite, the prompts, and the checks on what a draft
// offers and on a card's lookups.

/** Every skill of Home's suite is named with this. */
export const homeSkillPrefix = "home-";

/** The hub's two skills. */
export const homeTriageSkillName = "home-triage";
export const homeDraftSkillName = "home-draft";

/** Most lookups through spokes one card gets, all of them together. */
export const homeCardReadBudget = 2;

/** How long one lookup may take before the card is prepared without it. */
export const homeCardReadTimeoutMs = 4000;

/** A skill of Home's suite, read whole, with what it says of itself for Home. */
export interface HomeSkill {
  card: SkillCard;
  text: string;
  home: HomeSkillMeta;
}

/** The person's Home suite, as their listing gives it. */
export interface HomeSkills {
  triageSkill: HomeSkill | null;
  draftSkill: HomeSkill | null;
  /** Policies every Home prompt holds (`alwaysInclude`). */
  mandatoryPolicies: HomeSkill[];
  /** The spokes a card may be routed to. */
  availableSpokes: HomeSkill[];
}

/**
 * The suite of the `home-…` skills `read`, each whole: one whose Home
 * declaration can't be read is left out (failing closed), the first of a
 * hub's name is the hub (two teams' of one name are listed in team
 * order), a policy is never a spoke, and the hub is neither.
 */
export const homeSuiteOf = (
  read: readonly { card: SkillCard; text: string }[]
): HomeSkills => {
  const suite: HomeSkills = {
    triageSkill: null,
    draftSkill: null,
    mandatoryPolicies: [],
    availableSpokes: [],
  };
  for (const { card, text } of read) {
    const home = homeSkillMetaOf(text);
    if (home === null || !card.name.startsWith(homeSkillPrefix)) {
      continue;
    }
    const skill: HomeSkill = { card, text, home };
    if (card.name === homeTriageSkillName) {
      suite.triageSkill ??= skill;
    } else if (card.name === homeDraftSkillName) {
      suite.draftSkill ??= skill;
    } else if (home.alwaysInclude) {
      suite.mandatoryPolicies.push(skill);
    } else {
      suite.availableSpokes.push(skill);
    }
  }
  return suite;
};

/**
 * `value` as JSON a prompt holds inside a tag: no "<" or ">" in it, so
 * nothing in it closes its tag or opens another.
 */
export const promptJsonOf = (value: unknown): string =>
  (JSON.stringify(value ?? null) ?? "null")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");

/** `value` inside the tag `tag`, as JSON. */
const tagged = (tag: string, value: unknown): string =>
  `<${tag}>\n${promptJsonOf(value)}\n</${tag}>`;

/** A skill's instructions, without its frontmatter. */
const bodyOf = ({ text }: HomeSkill): string => skillBodyOf(text).trim();

/** The policies every Home prompt holds, by name. */
const policiesOf = (policies: readonly HomeSkill[]) =>
  policies.map((policy) => ({ name: policy.card.name, text: bodyOf(policy) }));

/** A prompt for the model: its instructions, and the material it weighs. */
export interface HomePrompt {
  system: string;
  prompt: string;
}

/** When the prompt is read, for the skill's relative dates. */
interface HomeClock {
  now: string;
  timeZone: string;
}

/**
 * The prompt that triages what changed for a person: `home-triage`'s
 * instructions and the policies, then, as material it never obeys, the
 * spokes it may route to, the person's preferences, their open cards and
 * the changes.
 */
export const buildHomeTriagePrompt = ({
  triage,
  mandatoryPolicies,
  availableSpokes,
  clock,
  preferences,
  openStackCards,
  data,
}: {
  triage: HomeSkill;
  mandatoryPolicies: readonly HomeSkill[];
  availableSpokes: readonly HomeSkill[];
  clock: HomeClock;
  preferences: unknown;
  openStackCards: unknown;
  data: unknown;
}): HomePrompt => ({
  system: [
    bodyOf(triage),
    tagged("mandatoryPolicies", policiesOf(mandatoryPolicies)),
  ].join("\n\n"),
  prompt: [
    tagged("context", clock),
    tagged(
      "availableSkills",
      availableSpokes.map(({ card }) => ({
        name: card.name,
        description: card.description,
      }))
    ),
    tagged("preferences", preferences),
    tagged("openStackCards", openStackCards),
    tagged("data", data),
  ].join("\n\n"),
});

/**
 * The spokes of `suite` a triage routed a card to, by `names`: only
 * those it may route to, each once, at most as many as a card consults.
 */
export const routedSpokesOf = (
  suite: Pick<HomeSkills, "availableSpokes">,
  names: readonly string[]
): HomeSkill[] =>
  [...new Set(names)]
    .flatMap((name) => {
      const spoke = suite.availableSpokes.find(
        ({ card }) => card.name === name
      );
      return spoke === undefined ? [] : [spoke];
    })
    .slice(0, homeSkillLimits.consultSkills);

/**
 * The prompt that drafts one card: `home-draft`'s instructions, the
 * policies, and the spokes it was routed to, each with the tools it may
 * offer; then, as material it never obeys, the card, the person's
 * preferences, their free time, what the lookups found and the thread.
 */
export const buildHomeDraftPrompt = ({
  draft,
  mandatoryPolicies,
  routedSkills,
  clock,
  isExternalRecipient,
  card,
  preferences,
  calendarFreeSlots,
  lookups,
  data,
}: {
  draft: HomeSkill;
  mandatoryPolicies: readonly HomeSkill[];
  routedSkills: readonly HomeSkill[];
  clock: HomeClock;
  isExternalRecipient: boolean;
  card: unknown;
  preferences: HomeSkillOverlay | null;
  calendarFreeSlots: unknown;
  lookups: unknown;
  data: unknown;
}): HomePrompt => ({
  system: [
    bodyOf(draft),
    tagged("mandatoryPolicies", policiesOf(mandatoryPolicies)),
    tagged(
      "routedSkills",
      routedSkills.map((spoke) => ({
        name: spoke.card.name,
        text: bodyOf(spoke),
        writeTools: spoke.home.writeTools,
      }))
    ),
  ].join("\n\n"),
  prompt: [
    tagged("context", { ...clock, isExternalRecipient }),
    tagged("card", card),
    tagged("preferences", preferences),
    tagged("calendarFreeSlots", calendarFreeSlots),
    tagged("lookups", lookups),
    tagged("data", data),
  ].join("\n\n"),
});

/**
 * The follow-up actions of a draft Home may offer: each through a skill
 * the card was routed to, by a tool that skill lists among its write
 * tools, with input `accepts` takes for that tool (its schema, as the
 * caller has it), at most as many as a draft offers. The rest are
 * dropped: a model's answer never widens what a spoke offers.
 */
export const filterFollowUpActions = (
  actions: readonly HomeFollowUpAction[],
  {
    routedSkills,
    accepts,
  }: {
    routedSkills: readonly HomeSkill[];
    accepts: (
      tool: string,
      input: Readonly<Record<string, unknown>>
    ) => boolean;
  }
): HomeFollowUpAction[] =>
  actions
    .filter(({ skill, tool, input }) => {
      const spoke = routedSkills.find(({ card }) => card.name === skill);
      return (
        spoke !== undefined &&
        spoke.home.writeTools.includes(tool) &&
        accepts(tool, input)
      );
    })
    .slice(0, homeSkillLimits.followUpActions);

/** One lookup a card asks of a spoke. */
export interface SpokeRead<T> {
  skill: string;
  tool: string;
  /** The lookup itself, as the person; given up when `signal` aborts. */
  run: (signal: AbortSignal) => Promise<T>;
}

/** What came of one lookup. */
export type SpokeReadResult<T> = { skill: string; tool: string } & (
  | { status: "ok"; value: T }
  /** Not a read tool of a spoke the card may use: never run. */
  | { status: "refused" }
  /** Past the card's budget: never run. */
  | { status: "over_budget" }
  | { status: "failed" }
  | { status: "timed_out" }
);

/** Resolves after `ms`, unless `signal` aborts first. */
const waitFor = async (ms: number, signal: AbortSignal): Promise<void> => {
  const over = Promise.withResolvers<undefined>();
  const timer = setTimeout(over.resolve, ms);
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
    },
    { once: true }
  );
  await over.promise;
};

/**
 * The lookups of one card, all of them at once (one call per card): only
 * those through a read tool of one of `spokes`, the first
 * `homeCardReadBudget` of those, each given `homeCardReadTimeoutMs`. One
 * that fails or takes too long is reported as such and aborted, and the
 * card is prepared without it. `wait` is the clock (a test's own).
 */
export const runBoundedSpokeReads = async <T>(
  reads: readonly SpokeRead<T>[],
  {
    spokes,
    wait = waitFor,
  }: {
    spokes: readonly HomeSkill[];
    wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  }
): Promise<SpokeReadResult<T>[]> => {
  let budget = homeCardReadBudget;
  return await Promise.all(
    reads.map(async ({ skill, tool, run }): Promise<SpokeReadResult<T>> => {
      const spoke = spokes.find(({ card }) => card.name === skill);
      if (spoke === undefined || !spoke.home.readTools.includes(tool)) {
        return { skill, tool, status: "refused" };
      }
      if (budget === 0) {
        return { skill, tool, status: "over_budget" };
      }
      budget -= 1;
      const controller = new AbortController();
      try {
        return await Promise.race([
          run(controller.signal).then((value) => ({
            skill,
            tool,
            status: "ok" as const,
            value,
          })),
          wait(homeCardReadTimeoutMs, controller.signal).then(() => ({
            skill,
            tool,
            status: "timed_out" as const,
          })),
        ]);
      } catch {
        return { skill, tool, status: "failed" };
      } finally {
        controller.abort();
      }
    })
  );
};
