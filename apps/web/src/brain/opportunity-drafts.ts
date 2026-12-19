import type { Opportunity, SeenRoutine } from "@grasp-os/shared/opportunities";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useEffect, useRef } from "react";

import type { Session } from "../core.ts";
import { formatDecimal, formatList } from "../format.ts";
import type { Loaded } from "../load-from-core.tsx";
import { skillSlugOf } from "./skill-card/skill-name.ts";

// A chat brief or skill draft holds only what the opportunity shows.
// The store counts each transition separately, including variants.
export const observedEvidence = msg`Team activity shows each pair of consecutive actions for at least five people. Different pairs may involve different people.`;

export const observedProposal = (opportunity: Opportunity) =>
  opportunity.relatedAutomation === true
    ? msg`An existing App or workflow has permission to use all these actions. Check whether it already handles this work.`
    : msg`Shared connections offer these actions. Check whether an existing App or workflow covers them before proposing a workflow with human approval for changes.`;

/** The opportunity `routine`, as the admin reads it now; none when it is gone. */
export const opportunityOf = async (
  session: Session,
  routine: string
): Promise<Opportunity | undefined> => {
  const listed = await session.opportunities.list();
  return listed.find((opportunity) => opportunity.routine === routine);
};

/**
 * Starts a draft from `opportunity` once it is read (`start`, given what
 * the admin reads of it now), and only once: never for one gone, or one
 * that couldn't be read.
 */
export const useStartFrom = (
  opportunity: Promise<Loaded<Opportunity | undefined>> | undefined,
  start: (read: Opportunity) => void
): void => {
  const started = useRef(false);
  useEffect(() => {
    let current = true;
    const read = async (): Promise<void> => {
      const loaded = await opportunity;
      if (
        current &&
        !started.current &&
        loaded?.state === "ready" &&
        loaded.data !== undefined
      ) {
        started.current = true;
        start(loaded.data);
      }
    };
    void read();
    return () => {
      current = false;
    };
  }, [opportunity, start]);
};

/** A work's name as a title: starting with a capital, for display alone (it is named in lower case, as an activity: onboarding/team-map.ts). */
export const titleOf = (
  { name, local }: Pick<Opportunity, "name" | "local">,
  locale: string
): string => {
  const title = `${name.slice(0, 1).toLocaleUpperCase(locale)}${name.slice(1)}`;
  return local === undefined ? title : `${title} (${local})`;
};

/** Its steps as described, a line each, numbered, with the ones a person approves marked. */
const describedLinesOf = (
  { steps, personApproves }: Opportunity,
  i18n: I18n
): string[] => {
  const approves = new Set(personApproves);
  return steps.map((step, at) => {
    const number = at + 1;
    return approves.has(number)
      ? i18n._(msg`${number}. ${step} (a person approves this step)`)
      : `${number}. ${step}`;
  });
};

/** Its steps as seen in activity, marking possible side effects after switching systems. */
const seenLinesOf = (seen: SeenRoutine, i18n: I18n): string[] => [
  i18n._(observedEvidence),
  ...seen.steps.map(({ system, step, possibleCrossSystemEffect }, at) => {
    const number = at + 1;
    return possibleCrossSystemEffect
      ? i18n._(
          msg`${number}. ${system}: ${step} (action in another system may have side effects)`
        )
      : i18n._(msg`${number}. ${system}: ${step}`);
  }),
];

/** Whether `opportunity` was only seen in activity: its steps are the ones seen. */
export const onlySeen = (
  opportunity: Opportunity
): opportunity is Opportunity & { seen: SeenRoutine } =>
  opportunity.basis === "observed" && opportunity.seen !== null;

/** Its figures and what to connect first, a line each: only those it has. */
const figureLinesOf = (opportunity: Opportunity, i18n: I18n): string[] => {
  const lines: string[] = [];
  if (opportunity.casesPerWeek !== null) {
    const cases = formatDecimal(opportunity.casesPerWeek);
    const range = opportunity.casesRange;
    if (range === null || range === undefined) {
      lines.push(i18n._(msg`Cases a week: ${cases}.`));
    } else {
      const low = formatDecimal(range.low);
      const high = formatDecimal(range.high);
      lines.push(
        i18n._(
          range.between === "people"
            ? msg`Cases a week: about ${cases} (${low} if everyone worked like the quietest person, ${high} like the busiest).`
            : msg`Cases a week: about ${cases} (${low} in a quiet week to ${high} in a busy one).`
        )
      );
    }
  }
  if (opportunity.hoursPerWeek !== null) {
    const hours = formatDecimal(opportunity.hoursPerWeek);
    lines.push(i18n._(msg`Hours a week by hand: ${hours}.`));
  }
  if (opportunity.setup.length > 0) {
    const systems = formatList(opportunity.setup);
    lines.push(i18n._(msg`Connect first: ${systems}.`));
  }
  return lines;
};

/** Explore activity in an ordinary chat. Only a proposed App or workflow starts a build. */
export const briefOf = (opportunity: Opportunity, i18n: I18n): string => {
  const title = titleOf(opportunity, i18n.locale);
  if (onlySeen(opportunity)) {
    return [
      i18n._(
        msg`Help me explore “${title}”. Ask me whether these actions are related before suggesting improvements. Don’t build or change anything.`
      ),
      ...(opportunity.form === "workflow"
        ? [i18n._(observedProposal(opportunity))]
        : []),
      ...seenLinesOf(opportunity.seen, i18n),
      ...figureLinesOf(opportunity, i18n),
    ].join("\n");
  }
  const opening =
    opportunity.form === "app"
      ? i18n._(msg`Draft an App for the opportunity “${title}”.`)
      : i18n._(msg`Draft a workflow for the opportunity “${title}”.`);
  return [
    opening,
    i18n._(msg`How the team does it today:`),
    ...describedLinesOf(opportunity, i18n),
    ...figureLinesOf(opportunity, i18n),
  ].join("\n");
};

/** A skill's name from a routine's, as a SKILL.md names it. */
const skillNameOf = (name: string): string => skillSlugOf(name) || "routine";

/** Control characters, line breaks among them. */
const controlCharacters = /\p{Cc}/gu;

/** Runs of white space. */
const whiteSpace = /\s+/gu;

/**
 * `text` on one line: its runs of white space one space, its control
 * characters gone. A SKILL.md's description is one line (core refuses a
 * line break in it, which YAML reads from a quoted `\n`), and so is its
 * heading.
 */
const oneLineOf = (text: string): string =>
  text.replaceAll(whiteSpace, " ").replaceAll(controlCharacters, "").trim();

/**
 * A SKILL.md for `opportunity`, as Skills' editor starts with it: a name
 * from the routine's, a description, its steps, and its figures and what
 * to connect first, as the brief has them, for the admin to change and
 * save as their own.
 */
export const skillOf = (opportunity: Opportunity, i18n: I18n): string => {
  const title = oneLineOf(titleOf(opportunity, i18n.locale));
  const figures = figureLinesOf(opportunity, i18n);
  const description = i18n._(msg`Walk through “${title}”.`);
  return [
    "---",
    `name: ${skillNameOf(opportunity.name)}`,
    // Quoted, as a title may hold a colon: JSON's string is YAML's too.
    `description: ${JSON.stringify(description)}`,
    "---",
    "",
    `# ${title}`,
    "",
    ...(onlySeen(opportunity)
      ? seenLinesOf(opportunity.seen, i18n)
      : describedLinesOf(opportunity, i18n)),
    ...(figures.length === 0 ? [] : ["", ...figures]),
  ].join("\n");
};
