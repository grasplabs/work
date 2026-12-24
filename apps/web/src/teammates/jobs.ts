import type { Starter } from "@grasp-os/shared/teammates";
import { useLingui } from "@lingui/react/macro";

// The three jobs a teammate can have, and what it says of itself in each. Nothing of a job is asked of the person: its
// role and how it works are its own, to read and change in its details.

export interface Job {
  starter: Starter;
  role: string;
  /** What it does, under its face. */
  about: string;
  /** What it says of itself as it is met. */
  hello: string;
  /** How it works, until someone changes it. */
  playbook: string;
}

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
      hello: t`I answer customer questions.`,
      playbook: t`Answer directly. Check the policy and ask for missing details.`,
    },
    {
      starter: "quotes",
      role: t`Quotes & Proposals`,
      about: t`Writes quotes from your prices`,
      hello: t`I write quotes from your price list.`,
      playbook: t`Match quantities to current prices. Explain terms and flag gaps.`,
    },
    {
      starter: "demos",
      role: t`Demo Desk`,
      about: t`Suggests times for a demo`,
      hello: t`I suggest times for a demo.`,
      playbook: t`Offer two verified times with the time zone. Never book.`,
    },
  ];
};
