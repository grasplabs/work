import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { DropdownMenuItem } from "@grasp-os/ui/components/dropdown-menu";
import { TrashIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { ReactNode } from "react";

import { EraseWindow } from "./erase-window.tsx";
import type { Erasure } from "./erase-window.tsx";

// What Grasp keeps of the company that its admin can have erased, behind
// the setup's More (setup-frame.tsx): the kickoff, Grasp's first
// conversation with the sponsor, its transcript and everything drawn from
// it (GRA-1897); and the company's teams in the Brain, every version of
// them (GRA-1748). The list of teams and people stays as it is: the next
// time the admin confirms it, the Brain gets the teams afresh. On every
// screen, and on none of the cards: it is no part of setting up (Ruben).

/** What the setup knows of what is kept. */
export type Erasable = Pick<OnboardingView, "kickoff" | "teamsInBrain">;

const useKickoff = (held: Erasable["kickoff"]): Erasure => {
  const { t } = useLingui();
  return {
    held,
    erase: async (session) => {
      await session.onboarding.deleteKickoff();
    },
    unfinished: "onboarding.kickoff_unfinished",
    words: {
      offer: t`Forget our first conversation`,
      title: t`Forget our first conversation?`,
      body: t`I’ll delete what was said and everything I learned from it, including what your Brain saved. I’ll know less about your company, which may delay when Grasp is ready. This can’t be undone.`,
      confirm: t`Delete conversation`,
      erased: t`Done. Nothing from our first conversation was kept.`,
      erasing: t`Our first conversation is deleted. I’m still clearing what I learned from it—I’ll finish that automatically.`,
    },
  };
};

const useTeams = (held: Erasable["teamsInBrain"]): Erasure => {
  const { t } = useLingui();
  return {
    held,
    erase: async (session) => {
      await session.onboarding.eraseTeamsFromBrain();
    },
    unfinished: "onboarding.teams_unfinished",
    words: {
      offer: t`Erase your teams from your Brain`,
      title: t`Erase your teams from your Brain?`,
      body: t`I erase everything your Brain keeps of your teams, every earlier version too, for everyone. Your list of teams and people stays as it is, and the next time you confirm it, your Brain gets it again. This can’t be undone.`,
      confirm: t`Erase them`,
      erased: t`Erased. Your Brain keeps nothing of your teams until you confirm them again.`,
      erasing: t`I’m erasing your teams from your Brain. It isn’t finished yet, and I finish it by myself.`,
    },
  };
};

/** The menu's `items`, one for each thing kept, and the `windows` they open, which stand beside the menu. */
export const useWhatIsKept = ({
  kickoff,
  teamsInBrain,
}: Erasable): { items: ReactNode; windows: ReactNode } => {
  const all = [
    { id: "kickoff", erasure: useKickoff(kickoff) },
    { id: "teams", erasure: useTeams(teamsInBrain) },
  ];
  const [open, setOpen] = useState<string | null>(null);
  return {
    items: all.map(({ id, erasure: { held, words } }) =>
      held === null ? null : (
        <DropdownMenuItem
          icon={TrashIcon}
          key={id}
          onSelect={() => {
            setOpen(id);
          }}
        >
          {words.offer}
        </DropdownMenuItem>
      )
    ),
    windows: all.map(({ id, erasure }) => (
      <EraseWindow
        erasure={erasure}
        key={id}
        onOpenChange={(now) => {
          setOpen(now ? id : null);
        }}
        open={open === id}
      />
    )),
  };
};
