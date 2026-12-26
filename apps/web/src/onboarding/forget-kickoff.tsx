import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { useLingui } from "@lingui/react/macro";

import { EraseButton } from "./erase-button.tsx";

/**
 * The admin deletes the kickoff, Grasp's first conversation with the
 * sponsor, for good (GRA-1897): its transcript and everything drawn from
 * it, what the onboarding and the Brain knew of it.
 */
export const ForgetKickoff = ({
  kickoff,
}: {
  kickoff: OnboardingView["kickoff"];
}) => {
  const { t } = useLingui();
  return (
    <EraseButton
      erase={async (session) => {
        await session.onboarding.deleteKickoff();
      }}
      held={kickoff}
      unfinished="onboarding.kickoff_unfinished"
      words={{
        offer: t`Forget our first conversation`,
        title: t`Forget our first conversation?`,
        body: t`I’ll delete what was said and everything I learned from it, including what your Brain saved. I’ll know less about your company, which may delay when Grasp is ready. This can’t be undone.`,
        confirm: t`Delete conversation`,
        erased: t`Done. Nothing from our first conversation was kept.`,
        erasing: t`Our first conversation is deleted. I’m still clearing what I learned from it—I’ll finish that automatically.`,
      }}
    />
  );
};
