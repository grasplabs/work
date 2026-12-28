import { flowOpening } from "@grasp-os/shared/onboarding-flow";
import type {
  OnboardingFlow,
  SetupPlace,
  SetupStepId,
} from "@grasp-os/shared/onboarding-flow";

import { readWithin } from "../core/core-connection.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { setupFinished } from "./setup.ts";

// Where the company's Grasp opens only on Grasp's go (core's
// onboarding/gate.ts), its admin who finished every screen waits in the
// setup for it (waiting-for-go.tsx), held as anyone still in the setup is
// (onboarding-redirect.ts). Never Grasp's staff, whom nothing holds.

/**
 * Whether Grasp gave its go, as core answers it now: the onboarding is
 * behind the admin. Only core saying so counts; a read that fails, or
 * core out of reach, is no go, and the admin waits on.
 */
export const goGiven = async (
  core: Pick<CoreConnection, "withSession">
): Promise<boolean> => {
  try {
    return await readWithin(
      core,
      async (session) => await session.onboarding.behind()
    );
  } catch {
    return false;
  }
};

/**
 * Tells core the admin finished `screens`: whether it kept them, which
 * it says once it did.
 */
export const finishKept = async (
  core: Pick<CoreConnection, "withSession">,
  screens: readonly SetupStepId[]
): Promise<boolean> => {
  try {
    await core.withSession(
      async (session) => await session.onboarding.finishSteps([...screens])
    );
    return true;
  } catch {
    return false;
  }
};

/**
 * Where someone goes past the last screen, having finished `screens`:
 * in, or waiting for Grasp's go where the company's flow opens only on
 * it and core doesn't say it was given, asked again now rather than as
 * the page loaded. Staff go in. There, they wait only once core kept the
 * finish (`not_kept` otherwise, and they stay to try again): nothing
 * after it would tell core. Anywhere else a finish core didn't hear is
 * said again from where they land, which sends them back to finish.
 */
export const pastLastScreen = async (
  core: Pick<CoreConnection, "withSession">,
  {
    onGo,
    staff,
    screens,
  }: { onGo: boolean; staff: boolean; screens: readonly SetupStepId[] }
): Promise<"in" | "wait" | "not_kept"> => {
  const kept = await finishKept(core, screens);
  if (!onGo || staff) {
    return "in";
  }
  if (!kept) {
    return "not_kept";
  }
  return (await goGiven(core)) ? "in" : "wait";
};

/**
 * Whether the setup shows its admin the wait for Grasp's go: in a flow
 * that opens only on it, with no go yet, never to staff, and only with no
 * screen asked for by name (`asked`), which is still theirs to see; once
 * they went past the last screen in this visit (`finishedNow`), or with
 * every screen finished.
 */
export const waitsForGo = (
  {
    flow,
    place,
    behind,
    staff,
  }: {
    flow: OnboardingFlow;
    place: SetupPlace;
    /** Whether the onboarding is behind them, as core said. */
    behind: boolean;
    staff: boolean;
  },
  path: readonly SetupStepId[],
  { finishedNow, asked }: { finishedNow: boolean; asked: boolean }
): boolean =>
  flowOpening(flow) === "go" &&
  !behind &&
  !staff &&
  !asked &&
  (finishedNow || setupFinished(place, path));

/**
 * Whether the screen `on` offers the setup's way straight to its end, the
 * setup opened without a step: only once every screen is finished, and
 * only where that leads elsewhere, to the wait for Grasp's go
 * (`waitsForGo`) or to another screen than this one (`landing`, the one
 * the setup shows without a step: setup.ts `stepShown`). So never on the
 * flow's last screen for staff or once Grasp gave its go, nor on the AI
 * step where the setup holds them while no model answers.
 */
export const skipsToEnd = (
  seen: Parameters<typeof waitsForGo>[0],
  path: readonly SetupStepId[],
  {
    on,
    landing,
    finishedNow,
  }: { on: SetupStepId; landing: SetupStepId; finishedNow: boolean }
): boolean =>
  (finishedNow || setupFinished(seen.place, path)) &&
  (on !== landing || waitsForGo(seen, path, { finishedNow, asked: false }));
