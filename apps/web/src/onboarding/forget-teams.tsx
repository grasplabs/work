import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { useLingui } from "@lingui/react/macro";

import { EraseButton } from "./erase-button.tsx";

/**
 * The admin erases the company's teams from the Brain (GRA-1748): every
 * version of what it was given of them, for everyone. The list of teams
 * and people stays as it is: the next time the admin confirms it, the
 * Brain gets the teams afresh.
 */
export const ForgetTeams = ({
  teamsInBrain,
}: {
  teamsInBrain: OnboardingView["teamsInBrain"];
}) => {
  const { t } = useLingui();
  return (
    <EraseButton
      erase={async (session) => {
        await session.onboarding.eraseTeamsFromBrain();
      }}
      held={teamsInBrain}
      unfinished="onboarding.teams_unfinished"
      words={{
        offer: t`Erase your teams from your Brain`,
        title: t`Erase your teams from your Brain?`,
        body: t`I erase everything your Brain keeps of your teams, every earlier version too, for everyone. Your list of teams and people stays as it is, and the next time you confirm it, your Brain gets it again. This can’t be undone.`,
        confirm: t`Erase them`,
        erased: t`Erased. Your Brain keeps nothing of your teams until you confirm them again.`,
        erasing: t`I’m erasing your teams from your Brain. It isn’t finished yet, and I finish it by myself.`,
      }}
    />
  );
};
