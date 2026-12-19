import type { Starter } from "@grasp-os/shared/teammates";
import { useLingui } from "@lingui/react/macro";

import type { Look } from "./look.ts";

// The three jobs a teammate can have, each with the character it starts as
// and what it says of itself. Nothing of a job is asked of the person: its
// role and how it works are its own, to read and change in its details.

export interface Job {
  starter: Starter;
  name: string;
  look: Look;
  role: string;
  /** What it does, under its face. */
  about: string;
  /** What it says of itself as it is met. */
  hello: string;
  /** How it works, until someone changes it. */
  playbook: string;
  /** A request to try it on. */
  sample: { subject: string; message: string };
}

export const useJobs = (): readonly Job[] => {
  const { t } = useLingui();
  return [
    {
      starter: "answers",
      name: "Ada",
      look: { shape: "oval", hue: "leaf" },
      role: t`Answer Writer`,
      about: t`Answers customer questions`,
      hello: t`I answer customer questions.`,
      playbook: t`Answer directly. Check the policy and ask for missing details.`,
      sample: {
        subject: t`Moving our subscription`,
        message: t`Can I move our subscription to another team?`,
      },
    },
    {
      starter: "quotes",
      name: "Mira",
      look: { shape: "drop", hue: "coral" },
      role: t`Quotes & Proposals`,
      about: t`Writes quotes from your prices`,
      hello: t`I write quotes from your price list.`,
      playbook: t`Match quantities to current prices. Explain terms and flag gaps.`,
      sample: {
        subject: t`Quote for twelve seats`,
        message: t`Could you quote twelve seats for one year?`,
      },
    },
    {
      starter: "demos",
      name: "Finn",
      look: { shape: "squircle", hue: "cobalt" },
      role: t`Demo Desk`,
      about: t`Suggests times for a demo`,
      hello: t`I suggest times for a demo.`,
      playbook: t`Offer two verified times with the time zone. Never book.`,
      sample: {
        subject: t`A demo next week`,
        message: t`Can we meet for half an hour next week?`,
      },
    },
  ];
};
