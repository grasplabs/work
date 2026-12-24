import { skillBodyOf } from "@grasp-os/brain/skills";
import { homeSkillLimits } from "@grasp-os/shared/home-skills";
import type { HomeFollowUpAction } from "@grasp-os/shared/home-skills";
import type { PageLanguage } from "@grasp-os/shared/page-limits";

import type { HomeSkillCard } from "./brain/skill-selection.ts";
import { knowledgeRules } from "./knowledge-rules.ts";

// Home's skills, hub and spokes: `home-triage` turns what changed in a
// person's mail and calendar into cards, `home-draft` prepares one card,
// and every other skill the person may use is a spoke a card may be
// routed to (`home-attio`, a company's `pricing-approvals`), or, when it
// says `alwaysInclude`, a policy every Home prompt holds, whatever its
// name. Grasp ships the hub and its spokes (release-skills.ts), each for
// Home alone (`home: { only: true }`), so no chat, App or workflow is
// given them (brain/skill-selection.ts); a company adapts any of them, or adds its
// own, as it does any skill, and the person's listing decides which one is
// theirs (home-skills-resolve.ts). A skill is guidance and grants nothing:
// every tool a spoke names is still called as the person, checked when
// called.
//
// This file holds what needs nothing of the platform: how the listing
// splits into the suite, the prompts, and the checks on what a draft
// offers and on a card's lookups.

/** The hub's two skills. */
export const homeTriageSkillName = "home-triage";
export const homeDraftSkillName = "home-draft";

/** Most lookups through spokes one card gets, all of them together. */
export const homeCardReadBudget = 2;

/** How long one lookup may take before the card is prepared without it. */
export const homeCardReadTimeoutMs = 4000;

/** A skill of Home's suite, read whole. */
export interface HomeSkill extends HomeSkillCard {
  text: string;
}

/** Which of a person's skills Home reads whole, and which it only lists. */
export interface HomeSuitePlan {
  triage: HomeSkillCard | null;
  draft: HomeSkillCard | null;
  policies: HomeSkillCard[];
  spokes: HomeSkillCard[];
}

/** The person's Home suite. */
export interface HomeSkills {
  triageSkill: HomeSkill | null;
  draftSkill: HomeSkill | null;
  /** Policies every Home prompt holds (`alwaysInclude`), whole. */
  mandatoryPolicies: HomeSkill[];
  /**
   * The spokes a card may be routed to, by name and description: one is
   * read whole only once a card is routed to it.
   */
  availableSpokes: HomeSkillCard[];
}

/**
 * The suite of the skills `listed` (brain/skill-selection.ts `homeSkillsFor`, in
 * name and then team order): the first of each hub's name is the hub;
 * every skill that says `alwaysInclude` is a policy, two teams' of one
 * name both; every other is a spoke, the first of a name alone, so a
 * routed name means one skill. The hub is neither a policy nor a spoke.
 */
export const homeSuitePlanOf = (
  listed: readonly HomeSkillCard[]
): HomeSuitePlan => {
  const plan: HomeSuitePlan = {
    triage: null,
    draft: null,
    policies: [],
    spokes: [],
  };
  for (const skill of listed) {
    const { name } = skill.card;
    if (name === homeTriageSkillName) {
      plan.triage ??= skill;
    } else if (name === homeDraftSkillName) {
      plan.draft ??= skill;
    } else if (skill.home.alwaysInclude) {
      plan.policies.push(skill);
    } else if (!plan.spokes.some(({ card }) => card.name === name)) {
      plan.spokes.push(skill);
    }
  }
  return plan;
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

/** When the prompt is read, for the skill's relative dates, and what the person reads. */
interface HomeClock {
  now: string;
  timeZone: string;
  /** The language they have Grasp in, where a page has said. */
  language: PageLanguage | undefined;
}

/**
 * What Home's words are written in, as the last line of a prompt and in
 * that language itself: a small model follows what it read last, and the
 * mail is often in another. A card has them alone, a draft a reply too.
 */
const lastLines: Record<PageLanguage, { card: string; draft: string }> = {
  en: {
    card: "Write title, summary and dismissLabel in English, whatever language the mail is in.",
    draft:
      "Write the reply in the language of the mail, and title, summary and everything else for the person in English.",
  },
  de: {
    card: "Schreib title, summary und dismissLabel auf Deutsch, per Sie, in welcher Sprache die Mail auch ist.",
    draft:
      "Schreib die Antwort in der Sprache der Mail und title, summary und alles andere für die Person auf Deutsch, per Sie.",
  },
  nl: {
    card: "Schrijf title, summary en dismissLabel in het Nederlands, met je en jij, in welke taal de mail ook is.",
    draft:
      "Schrijf het antwoord in de taal van de mail, en title, summary en al het andere voor de gebruiker in het Nederlands, met je en jij.",
  },
  es: {
    card: "Escribe title, summary y dismissLabel en español, de tú, esté en el idioma que esté el correo.",
    draft:
      "Escribe la respuesta en el idioma del correo, y title, summary y todo lo demás para la persona en español, de tú.",
  },
  fr: {
    card: "Écris title, summary et dismissLabel en français, en vouvoyant, quelle que soit la langue du mail.",
    draft:
      "Écris la réponse dans la langue du mail, et title, summary et tout le reste pour la personne en français, en vouvoyant.",
  },
};

/** `what`'s last line for whoever `clock` is of; none before a page has said their language. */
const lastLine = ({ language }: HomeClock, what: "card" | "draft"): string[] =>
  language === undefined ? [] : [lastLines[language][what]];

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
  availableSpokes: readonly HomeSkillCard[];
  clock: HomeClock;
  preferences: unknown;
  openStackCards: unknown;
  data: unknown;
}): HomePrompt => ({
  system: [
    bodyOf(triage),
    tagged("mandatoryPolicies", policiesOf(mandatoryPolicies)),
  ].join("\n\n"),
  // What stays the same between calls comes first, so a provider's prompt
  // cache reads it: the time, and what it weighs, last.
  prompt: [
    tagged(
      "availableSkills",
      availableSpokes.map(({ card }) => ({
        name: card.name,
        description: card.description,
      }))
    ),
    tagged("preferences", preferences),
    tagged("context", clock),
    tagged("openStackCards", openStackCards),
    tagged("data", data),
    ...lastLine(clock, "card"),
  ].join("\n\n"),
});

/**
 * The spokes of `suite` a triage routed a card to, by `names`: only
 * those it may route to, each once, at most as many as a card consults.
 */
export const routedSpokesOf = (
  suite: Pick<HomeSkills, "availableSpokes">,
  names: readonly string[]
): HomeSkillCard[] =>
  [...new Set(names)]
    .flatMap((name) => {
      const spoke = suite.availableSpokes.find(
        ({ card }) => card.name === name
      );
      return spoke === undefined ? [] : [spoke];
    })
    .slice(0, homeSkillLimits.consultSkills);

/**
 * The prompt that drafts one card: `home-draft`'s instructions, the rules
 * on what the company knows, the policies, and the spokes it was routed to,
 * each with the tools it may offer; then, as material it never obeys, the
 * card, the person's free time, what its lookups found, what the company
 * knows of it, how the person writes and its thread. A card has a call of
 * its own, so nothing of one is ever near another's.
 */
export const buildHomeDraftPrompt = ({
  draft,
  mandatoryPolicies,
  routedSkills,
  clock,
  you,
  followUpTools,
  isExternalRecipient,
  ...material
}: {
  draft: HomeSkill;
  mandatoryPolicies: readonly HomeSkill[];
  routedSkills: readonly HomeSkill[];
  clock: HomeClock;
  /** The person it writes as. */
  you: { name: string };
  /** The tools a follow-up may go through, with what each takes. */
  followUpTools: readonly { tool: string; input: unknown }[];
  isExternalRecipient: boolean;
  card: unknown;
  calendarFreeSlots: unknown;
  lookups: unknown;
  companyKnowledge: unknown;
  ownMails: unknown;
  data: unknown;
}): HomePrompt => ({
  system: [
    bodyOf(draft),
    knowledgeRules,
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
  // As above: the time after what stays the same.
  prompt: [
    tagged("you", you),
    tagged("followUpTools", followUpTools),
    tagged("context", { ...clock, isExternalRecipient }),
    tagged("card", material.card),
    tagged("calendarFreeSlots", material.calendarFreeSlots),
    tagged("lookups", material.lookups),
    tagged("companyKnowledge", material.companyKnowledge),
    tagged("ownMails", material.ownMails),
    tagged("data", material.data),
    ...lastLine(clock, "draft"),
  ].join("\n\n"),
});

/** Whether `accepts` takes `input` for `tool`: a check that throws drops that action alone. */
const acceptedBy = (
  accepts: (tool: string, input: Readonly<Record<string, unknown>>) => boolean,
  tool: string,
  input: Readonly<Record<string, unknown>>
): boolean => {
  try {
    return accepts(tool, input);
  } catch {
    return false;
  }
};

/**
 * The follow-up actions of a draft Home may offer: each through a skill
 * the card was routed to, by a tool that skill lists among its write
 * tools, with input `accepts` takes for that tool (its schema, as the
 * caller has it; one it throws on is dropped), at most as many as a
 * draft offers. The rest are
 * dropped: a model's answer never widens what a spoke offers.
 */
export const filterFollowUpActions = (
  actions: readonly HomeFollowUpAction[],
  {
    routedSkills,
    accepts,
  }: {
    routedSkills: readonly HomeSkillCard[];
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
        acceptedBy(accepts, tool, input)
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
    spokes: readonly HomeSkillCard[];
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
