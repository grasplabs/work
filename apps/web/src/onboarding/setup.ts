import type { AiProvidersListing } from "@grasp-os/shared/ai-providers";
import type { CatalogSource } from "@grasp-os/shared/connector-catalog";
import type { Plan } from "@grasp-os/shared/onboarding";
import type { DocumentSourceId } from "@grasp-os/shared/onboarding-choices";
import type { OnboardingContext } from "@grasp-os/shared/onboarding-context";
import { setupSteps } from "@grasp-os/shared/onboarding-flow";
import type { SetupPlace } from "@grasp-os/shared/onboarding-flow";

import { lengthOf, readingTiming } from "../voice/timing.ts";

// The setup a company's admin goes through until Grasp opens
// (routes/setup.tsx): the steps, and where the admin is on them, read from
// what core keeps. Pure.

/** The onboarding's screens, in order: core keeps which of them the admin finished, by these names. */
export const steps = setupSteps;
export type SetupStep = (typeof steps)[number];

/**
 * The screens one company's admin goes through, in order: those its flow
 * has (`flowScreens`), all of them in `steps`' order for the whole
 * onboarding. Every place below is a place on it, from 0.
 */
export type SetupPath = readonly SetupStep[];

export const isStep = (value: unknown): value is SetupStep =>
  steps.some((step) => step === value);

/** Where `step` is on `path`, from 0; -1 for a screen the company's flow doesn't have. */
export const stepIndex = (step: SetupStep, path: SetupPath = steps): number =>
  path.indexOf(step);

/** A place where a company keeps its documents, and the connector Grasp connects it through. */
export interface DocumentSource {
  id: DocumentSourceId;
  name: string;
  /** A suite's own places come with its sign-in, by its provider; the others connect on their own. */
  suite: string | null;
  connector: { source: CatalogSource; id: string };
}

/** Where a company keeps its documents, as the onboarding names them. */
export const documentSources: readonly DocumentSource[] = [
  {
    id: "sharepoint",
    name: "SharePoint",
    suite: "microsoft",
    connector: { source: "native", id: "microsoft" },
  },
  {
    id: "onedrive",
    name: "OneDrive",
    suite: "microsoft",
    connector: { source: "native", id: "microsoft" },
  },
  {
    id: "teams",
    name: "Microsoft Teams",
    suite: "microsoft",
    connector: { source: "native", id: "microsoft" },
  },
  {
    id: "drive",
    name: "Google Drive",
    suite: "google",
    connector: { source: "native", id: "google" },
  },
  {
    id: "confluence",
    name: "Confluence",
    suite: null,
    // A built-in by the name it would take: none of this release, so the
    // catalog lists none and Confluence is noted, never connected here.
    connector: { source: "connector", id: "confluence" },
  },
  {
    id: "notion",
    name: "Notion",
    suite: null,
    connector: { source: "connector", id: "notion" },
  },
];

/** What the kickoff named of where the company works: its suites and its places. */
export type Named = Pick<OnboardingContext, "suites" | "sources">;

/** Nothing named: everything is offered, as for anyone. */
const namedNothing: Named = { suites: [], sources: [] };

/**
 * The suites to offer of those `offered`, as the kickoff named them (a
 * company that works in Google isn't offered Microsoft): those it named,
 * when it named any of them; all of them otherwise.
 */
export const suitesFor = <Suite extends string>(
  offered: readonly Suite[],
  named: Named = namedNothing
): Suite[] => {
  const kept = offered.filter((suite) => named.suites.includes(suite));
  return kept.length > 0 ? kept : [...offered];
};

/**
 * The places in the order to offer them: those the kickoff named first,
 * then those of the company's sign-in, then the rest. Where the kickoff
 * named the suites the company works in, another suite's places aren't
 * offered, unless already `noted`.
 */
export const sourcesFor = (
  signIn: readonly string[],
  named: Named = namedNothing,
  noted: readonly DocumentSourceId[] = []
): DocumentSource[] => {
  const offered = documentSources.filter(
    ({ id, suite }) =>
      named.suites.length === 0 ||
      suite === null ||
      named.suites.includes(suite) ||
      noted.includes(id)
  );
  const rank = ({ id, suite }: DocumentSource): number => {
    if (named.sources.includes(id)) {
      return 0;
    }
    return suite !== null && signIn.includes(suite) ? 1 : 2;
  };
  return offered.toSorted((one, other) => rank(one) - rank(other));
};

/**
 * How long a line takes to say at the pace of speech, in seconds: a steady
 * pace per character, a breath after a comma and a longer one after a full
 * stop. With no voice to say it, a step's way on waits for most of that.
 */
export const readingSeconds = (line: string): number =>
  lengthOf(readingTiming(line));

/** The screen after the team step, where the flow has one; 0 where it has no team step. */
const afterTeam = (path: SetupPath): number => {
  const team = stepIndex("team", path);
  return team === -1 ? 0 : team + 1;
};

/** How far the admin went before: the furthest step, as far as core says they are. */
export const reachedOf = (
  stored: number,
  { plan }: { plan: Plan | null },
  path: SetupPath = steps
): number =>
  Math.min(
    // A plan saved means the team was told: on past the team step, where the flow has it.
    Math.max(stored, plan === null ? 0 : afterTeam(path), 0),
    Math.max(path.length - 1, 0)
  );

/**
 * How far core says the admin went: the first screen of the path they
 * haven't finished, wherever they finished the others; the last, once
 * every one is. So a screen the flow gained, or one moved ahead of where
 * they were, is the one they go on from, and is never counted as seen. A
 * screen finished that the flow no longer has counts for nothing.
 */
export const reachedByPlace = (
  place: SetupPlace | null,
  path: SetupPath = steps
): number => {
  const done = place?.done ?? [];
  const first = path.findIndex((step) => !done.includes(step));
  return first === -1 ? Math.max(path.length - 1, 0) : first;
};

/**
 * Whether the admin finished every screen of `path`, as core keeps it:
 * their setup is finished. Going back to a screen then changes what they
 * entered there and never undoes it (core takes no screen away).
 */
export const setupFinished = (
  place: SetupPlace,
  path: SetupPath = steps
): boolean => path.every((step) => place.done.includes(step));

/** The screens finished by an admin who went as far as `reached`: every one before it. */
export const finishedAt = (
  reached: number,
  path: SetupPath = steps
): SetupStep[] => path.slice(0, Math.max(reached, 0));

/**
 * What Grasp's AI has to call, as the AI step reads it: the providers an
 * admin can connect with their models, those connected, and whether a
 * model is ready for calls. Only the admin can make it ready, on the AI
 * step or in Settings › AI providers; core says once it is.
 */
export interface AiReadiness {
  listing: AiProvidersListing;
  ready: boolean;
}

/**
 * How far an admin can be, having been as far as `reached`: no further
 * than the AI step while no model is ready for calls, since every step
 * after it has Grasp's AI read or talk (`ai`; null when core can't say,
 * which holds nothing up). StepperNav and the address go by it, so the
 * step can't be passed without a model.
 */
export const heldAt = (
  reached: number,
  ai: Pick<AiReadiness, "ready"> | null,
  path: SetupPath = steps
): number => {
  const at = stepIndex("ai", path);
  // A flow without the AI step holds nobody: its admin sets it in Settings.
  return ai?.ready === false && at !== -1 ? Math.min(reached, at) : reached;
};

/**
 * The step shown: the one `asked` for in the address, or without one
 * where they were; and the AI step instead of any step after it while no
 * model is ready for calls. A screen the company's flow doesn't have is
 * never shown: where they were stands in for it.
 */
export const stepShown = (
  asked: SetupStep | undefined,
  reached: number,
  ai: Pick<AiReadiness, "ready"> | null,
  path: SetupPath = steps
): SetupStep => {
  const held = heldAt(reached, ai, path);
  const at = asked === undefined ? -1 : stepIndex(asked, path);
  if (asked !== undefined && at !== -1 && (held === reached || at <= held)) {
    return asked;
  }
  return path[held] ?? path[0] ?? "welcome";
};

/**
 * Where the AI step goes on to: the screen after it, or for an admin the
 * setup held there on the way to a later step, the step they `asked` for;
 * none where it is the flow's last screen. Never the furthest step they
 * once reached: an admin walking the setup again goes through each screen.
 */
export const afterAi = (
  asked: number,
  path: SetupPath = steps
): SetupStep | undefined => {
  const next = stepIndex("ai", path) + 1;
  return path[Math.max(asked, next)] ?? path[next];
};

/** What this browser keeps of an admin's onboarding: the furthest step they reached, and the message they wrote, its day marked rather than in words (team-step.tsx). */
export interface Kept {
  reached: number;
  message: string | null;
}

/**
 * What is kept once the admin is on step `index`: the furthest step stays
 * the furthest when they go back. The same object when nothing changed.
 */
export const keptAt = (kept: Kept, index: number): Kept =>
  index > kept.reached ? { ...kept, reached: index } : kept;
