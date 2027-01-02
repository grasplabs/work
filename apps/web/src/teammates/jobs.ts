import type { Starter } from "@grasp-os/shared/teammates";
import { useLingui } from "@lingui/react/macro";

// The three jobs a teammate could be picked for, by the role each had: what those Souls do is said in more words than
// their role.

export interface Job {
  starter: Starter;
  role: string;
  /** What it does, under its face. */
  about: string;
}

/** What a Soul of `role` is for, or that it has nothing set to do yet. */
export const useRoleWords = () => {
  const { t } = useLingui();
  return (role: string): string => (role === "" ? t`No set work yet` : role);
};

/** Whether its job is in someone's own words: core keeps such a one as an answer writer, with those words for its role. */
export const isOwnJob = (
  { starter, role }: { starter: Starter; role: string },
  jobs: readonly Job[]
): boolean =>
  starter === "answers" &&
  !jobs.some((job) => job.starter === starter && job.role === role);

export const useJobs = (): readonly Job[] => {
  const { t } = useLingui();
  return [
    {
      starter: "answers",
      role: t`Answer Writer`,
      about: t`Answers customer questions`,
    },
    {
      starter: "quotes",
      role: t`Quotes & Proposals`,
      about: t`Writes quotes from your prices`,
    },
    {
      starter: "demos",
      role: t`Demo Desk`,
      about: t`Suggests times for a demo`,
    },
  ];
};
