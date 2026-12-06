import type { LinkToSend, OnboardingView } from "@grasp-os/shared/onboarding";
import type { Campaign } from "@grasp-os/shared/onboarding-campaign";

import type { CoreConnection } from "../core-connection.ts";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";

// Settings › Interviews' reads, for its route's loader: a module of its
// own, which imports nothing of the page, so the loader comes with the app
// and the page's code stays in its own file
// (routes/_shell.settings.interviews.tsx).

/** What the section shows, as core answers it. */
export interface InterviewsData {
  view: OnboardingView;
  campaign: Campaign | null;
  links: LinkToSend[];
}

/** The section's reads, all at once; never sent once the section was left (`left`). */
export const readInterviews = async (
  core: Pick<CoreConnection, "withSession">,
  left: AbortSignal
): Promise<Loaded<InterviewsData>> =>
  await loadFromCore(
    core,
    async (session) => {
      const [view, campaign, links] = await Promise.all([
        session.onboarding.view(),
        session.onboarding.campaign(),
        session.onboarding.links(),
      ]);
      return { view, campaign, links };
    },
    left
  );
