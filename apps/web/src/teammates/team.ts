import type { TeammatePage } from "@grasp-os/shared/teammate-actions";
import { useLingui } from "@lingui/react/macro";

export const useTeam = (page: TeammatePage) => {
  const { t } = useLingui();
  return [
    {
      id: "greppy",
      name: "Greppy",
      role: t`Chief of Staff`,
      line: t`Works for you alone.`,
      palette: "evergreen",
    },
    {
      id: "nova",
      name: page.mailbox?.display ?? "Nova",
      role: "SDR",
      line: t`Answers prospects and keeps leads warm.`,
      palette: page.palette,
    },
    {
      id: "otto",
      name: "Otto",
      role: t`Finance Ops`,
      line: t`Chases invoices and closes the month.`,
      palette: "amber",
    },
    {
      id: "juno",
      name: "Juno",
      role: t`Customer Onboarding`,
      line: t`Gets new customers up and running.`,
      palette: "ocean",
    },
    {
      id: "remy",
      name: "Remy",
      role: t`Recruiting Coordinator`,
      line: t`Keeps candidates informed and interviews booked.`,
      palette: "sage",
    },
  ] as const;
};
export type Roster = ReturnType<typeof useTeam>;
