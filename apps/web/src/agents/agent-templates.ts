import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

/** One thing to start a new agent from. */
export interface AgentTemplate {
  /** A stable key: what a link to New agent names it by. */
  key: string;
  /** The choice, short. */
  label: MessageDescriptor;
  /** What the person says to their new agent by choosing it. */
  ask: MessageDescriptor;
}

export const agentTemplates: readonly AgentTemplate[] = [
  {
    key: "invoices",
    label: msg`Chase unpaid invoices`,
    ask: msg`Find invoices that are overdue, and draft a friendly reminder for each one for me to check.`,
  },
  {
    key: "inbox",
    label: msg`Sort the inbox`,
    ask: msg`Sort my new mail, and draft replies to what is urgent.`,
  },
  {
    key: "meetings",
    label: msg`Prepare meetings`,
    ask: msg`Before each meeting, tell me who is coming and what is still open.`,
  },
  {
    key: "report",
    label: msg`Write the weekly report`,
    ask: msg`Write a short report each week on what got done, what is late and what needs a decision.`,
  },
  {
    key: "questions",
    label: msg`Answer team questions`,
    ask: msg`Answer my team's questions from what our company knows, and say where the answer comes from.`,
  },
  {
    key: "leads",
    label: msg`Follow up on leads`,
    ask: msg`Find leads that went quiet, and draft a follow-up for each one for me to check.`,
  },
  {
    key: "documents",
    label: msg`Summarise documents`,
    ask: msg`Turn long documents into the points, decisions and deadlines that matter.`,
  },
  {
    key: "day",
    label: msg`Plan the day`,
    ask: msg`Each morning, list what matters today from my mail, tasks and calendar.`,
  },
];
