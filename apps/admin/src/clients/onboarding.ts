/**
 * A client's onboarding, as its card on the grid shows it: what its core
 * answers at `onboardingSummaryPath`, numbers only (core's
 * src/onboarding/summary.ts). Only the admin may ask: the request is
 * signed with the key both derive from the client's admin call secret,
 * and goes through the router (src/clients/admin-call.ts), as the health
 * check does.
 */
import "@tanstack/react-start/server-only";
import {
  onboardingSummaryPath,
  onboardingSummaryPurpose,
  onboardingSummarySchema,
} from "@grasp-os/shared/onboarding-summary";
import type { OnboardingSummary } from "@grasp-os/shared/onboarding-summary";

import { signedCoreFetch } from "./admin-call.ts";
import type { ClientCore } from "./admin-call.ts";

/**
 * What a client's onboarding shows: its summary; `unreachable` when its
 * core can't be asked from here (no route, or a core that serves no
 * summary: 404), which is known, not missing; null when its core didn't
 * answer.
 */
export type OnboardingCell = OnboardingSummary | "unreachable" | null;

/** What asking a client's core takes. */
export interface SummaryRequest {
  core: ClientCore;
  signal: AbortSignal;
}

/** Client core's onboarding summary, signed for, as `OnboardingCell` says. */
export const onboardingSummaryOf = async ({
  core,
  signal,
}: SummaryRequest): Promise<OnboardingCell> => {
  const response = await signedCoreFetch(core, {
    path: onboardingSummaryPath,
    purpose: onboardingSummaryPurpose,
    request: { sentAt: new Date().toISOString() },
    signal,
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return "unreachable";
  }
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const parsed = onboardingSummarySchema.safeParse(await response.json());
  return parsed.success ? parsed.data : null;
};
