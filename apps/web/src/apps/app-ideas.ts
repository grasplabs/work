import { msg } from "@lingui/core/macro";

// One example on the first App page and the same choice above the New app box.
export const appIdeas = [
  {
    key: "invoice",
    title: msg`Track invoice approvals`,
    detail: msg`See who needs to approve each invoice.`,
    idea: msg`Build an App for supplier invoices: each one's amount, due date and who approves it, and which still wait for a yes.`,
  },
  {
    key: "quote",
    title: msg`Track open quotes`,
    detail: msg`See which clients need a follow-up.`,
    idea: msg`Build an App that lists every open quote with its client, value, owner and next step, so none goes quiet.`,
  },
  {
    key: "checklist",
    title: msg`Onboard new hires`,
    detail: msg`Give each new hire a checklist for their first week.`,
    idea: msg`Build an App to onboard new hires: each person's start date, their checklist, and who owns each item on it.`,
  },
] as const;

export type AppIdea = (typeof appIdeas)[number];

export const appIdeaOf = (key: unknown) =>
  appIdeas.find((idea) => idea.key === key);
