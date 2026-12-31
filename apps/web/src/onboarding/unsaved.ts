import type { LinkToSend, OnboardingView } from "@grasp-os/shared/onboarding";

import { heldAmong, unchangedFrom } from "./send-plan.ts";
import { aiDraft, orgDraft, planDraft } from "./setup-drafts.ts";
import type { AiReadiness } from "./setup.ts";

// Whether the setup holds a change its admin made on a step and core
// doesn't have yet, read from the drafts the steps keep (setup-drafts.ts)
// against what core has, whichever step is on screen. While it does, the setup
// offers no way straight past it to its end: that way saves nothing, and
// the draft would show the change later as if it were saved.

/** The teams of a staff list that take part, by id. */
export const takingPart = (roster: OnboardingView["roster"]): string[] =>
  (roster?.teams ?? []).filter((team) => !team.off).map((team) => team.id);

/**
 * Whether the plan's first day is fixed: a link went out, and that day has
 * passed, so core takes no plan from it (`onboarding.past`).
 */
export const firstDayFixed = (
  { links, view }: { links: readonly LinkToSend[]; view: OnboardingView },
  today: string
): boolean =>
  view.plan !== null &&
  view.plan.start < today &&
  links.some((link) => link.path !== null);

/** What a draft of the AI step was made from: whether a model answers, and on whose AI. */
export const aiFrom = (ai: AiReadiness): string =>
  `${String(ai.ready)}:${ai.listing.source}`;

/**
 * Whether a change is held that core doesn't have: leads or teams changed
 * and not confirmed; a plan changed that can still be saved; or a way
 * picked for the AI that isn't the one in use, or any while no model
 * answers.
 */
export const unsavedIn = (
  {
    view,
    links,
    ai,
  }: {
    view: OnboardingView;
    links: readonly LinkToSend[];
    ai: AiReadiness | null;
  },
  today: string
): boolean => {
  const roster = JSON.stringify(view.roster);
  const picks = orgDraft.of(roster);
  if (picks !== undefined && JSON.stringify(picks) !== roster) {
    return true;
  }
  const choice = planDraft.of(JSON.stringify(view.plan));
  const teams = takingPart(view.roster);
  if (
    choice !== undefined &&
    view.roster !== null &&
    !firstDayFixed({ links, view }, today) &&
    !unchangedFrom(heldAmong(choice, teams), view.plan, teams)
  ) {
    return true;
  }
  const way = ai === null ? undefined : aiDraft.of(aiFrom(ai));
  return (
    ai !== null && way !== undefined && (!ai.ready || way !== ai.listing.source)
  );
};
