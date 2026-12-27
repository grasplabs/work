import type { Public as Teammate } from "@grasp-os/shared/teammates";
import { useLingui } from "@lingui/react/macro";

import { isOwnJob, useJobs } from "./jobs.ts";

// What a Soul does, in plain words: on its own page, and behind its name in
// its chat.

/** What it says of itself first; undefined where that is a heading, a list or a step, leads into one, or has marks in it. */
export const openingOf = (playbook: string): string | undefined => {
  const first = playbook.trimStart().split("\n", 1)[0]?.trim() ?? "";
  return first === "" ||
    first.length > 200 ||
    /^(?:[#>+-]|\d+[.)])|[*_`[]|:$/u.test(first)
    ? undefined
    : first;
};

/** Its job, or `own` where someone put it in their own words. */
export const useJobOf = (teammate: Pick<Teammate, "role" | "starter">) =>
  isOwnJob(teammate, useJobs()) ? "own" : teammate.starter;

/**
 * What it does, in a sentence or two, by its job. One in someone's own words is
 * said by them already. Whoever chats with it is who checks what it writes
 * there, a colleague's Soul too: its owner never sees that chat.
 */
export const useDoes = (
  teammate: Pick<Teammate, "name" | "role" | "starter">
): string => {
  const { t } = useLingui();
  const { name } = teammate;
  const job = useJobOf(teammate);
  const does = {
    answers: t`Give ${name} a customer’s question. It looks up the answer and writes the reply.`,
    quotes: t`Give ${name} what a customer wants. It works out the quote from your prices.`,
    demos: t`Give ${name} a request for a demo. It finds free times and writes the reply.`,
    own: undefined,
  }[job];
  const checked = t`Nothing goes out before you have checked it.`;
  return does === undefined ? checked : `${does} ${checked}`;
};
