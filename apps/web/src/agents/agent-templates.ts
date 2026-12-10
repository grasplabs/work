import {
  CalendarIcon,
  ChartLineIcon,
  FileDocIcon,
  FileInvoiceIcon,
  InboxIcon,
  ListChecksIcon,
  MessageCircleIcon,
  UserPlusIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { AgentFigurePalette } from "./figure/look.ts";

// The starting points Grasp offers when someone makes an agent: a job
// most companies have, drawn as a small card on the empty Agents page
// (agent-start.tsx: its mark, its name and one line), and on New agent
// (new-agent.tsx) as the agent it would be, previewed on the
// card there, and the first sentence it puts in Grasp's chat. Fixed
// choices, so constants here; Grasp's chat makes the agent, and every
// word of it can still change there.

/** Whom an agent answers: the whole team, or the person alone. */
export type TemplateAudience = "team" | "me";

/** The agent a starting point would be, as New agent's card previews it. */
export interface TemplatePreview {
  /** The name Grasp would suggest. */
  name: MessageDescriptor;
  /** What it is for, in one sentence. */
  role: MessageDescriptor;
  audience: TemplateAudience;
  /** The apps it would work in, in a few words. */
  apps: MessageDescriptor;
  /** When it works. */
  schedule: MessageDescriptor;
  /** Its orb's colours. */
  palette: AgentFigurePalette;
}

/** One starting point. */
export interface AgentTemplate {
  /** A stable key: what the address names (`?template=`). */
  key: string;
  /** Its mark on the card. */
  icon: IconData;
  /** The choice, short. */
  label: MessageDescriptor;
  /** One line under it. */
  description: MessageDescriptor;
  /** The agent it would be. */
  preview: TemplatePreview;
  /** The first sentence it puts in Grasp's chat, to change and send. */
  prompt: MessageDescriptor;
}

export const agentTemplates: readonly AgentTemplate[] = [
  {
    key: "invoices",
    icon: FileInvoiceIcon,
    label: msg`Chase unpaid invoices`,
    description: msg`Finds overdue invoices and drafts friendly reminders.`,
    preview: {
      name: msg`Invoice chaser`,
      role: msg`Chases unpaid invoices and drafts the reminders.`,
      audience: "team",
      apps: msg`Accounting and mail`,
      schedule: msg`Every weekday`,
      palette: "amber",
    },
    prompt: msg`Make me an agent that chases unpaid invoices: every weekday it finds invoices more than 14 days overdue and drafts a friendly reminder for each, for a person to check and send.`,
  },
  {
    key: "inbox",
    icon: InboxIcon,
    label: msg`Sort the inbox`,
    description: msg`Sorts new mail and drafts replies to what is urgent.`,
    preview: {
      name: msg`Inbox sorter`,
      role: msg`Sorts new mail and drafts replies to what is urgent.`,
      audience: "me",
      apps: msg`Mail`,
      schedule: msg`Every morning`,
      palette: "ocean",
    },
    prompt: msg`Make me an agent that sorts my inbox every morning into urgent, to do and to read, and drafts short replies to what is urgent without sending anything.`,
  },
  {
    key: "meetings",
    icon: CalendarIcon,
    label: msg`Prepare meetings`,
    description: msg`Gathers what to know before each meeting.`,
    preview: {
      name: msg`Meeting prep`,
      role: msg`Gathers what to know before each meeting.`,
      audience: "me",
      apps: msg`Calendar and mail`,
      schedule: msg`Before meetings`,
      palette: "meadow",
    },
    prompt: msg`Make me an agent that prepares my meetings: before each one it gathers who is coming, what we last discussed and what is still open, in a short brief.`,
  },
  {
    key: "report",
    icon: ChartLineIcon,
    label: msg`Write the weekly report`,
    description: msg`Sums up the week's work for the team.`,
    preview: {
      name: msg`Weekly reporter`,
      role: msg`Sums up the week's work for the team.`,
      audience: "team",
      apps: msg`Tasks and documents`,
      schedule: msg`Every Friday`,
      palette: "evergreen",
    },
    prompt: msg`Make me an agent that writes our weekly report: every Friday it sums up what the team finished, what is still open and what comes next, and shares it with the team.`,
  },
  {
    key: "questions",
    icon: MessageCircleIcon,
    label: msg`Answer team questions`,
    description: msg`Answers questions from what the company knows.`,
    preview: {
      name: msg`Help desk`,
      role: msg`Answers the team's questions from what the company knows.`,
      audience: "team",
      apps: msg`The Brain`,
      schedule: msg`When asked`,
      palette: "moon",
    },
    prompt: msg`Make me an agent that answers the team's questions from what the company knows, says where each answer comes from, and says so when it doesn't know.`,
  },
  {
    key: "leads",
    icon: UserPlusIcon,
    label: msg`Follow up on leads`,
    description: msg`Spots leads gone quiet and drafts a follow-up.`,
    preview: {
      name: msg`Lead follow-up`,
      role: msg`Spots leads that went quiet and drafts a follow-up.`,
      audience: "team",
      apps: msg`CRM and mail`,
      schedule: msg`Every weekday`,
      palette: "ember",
    },
    prompt: msg`Make me an agent that follows up on leads: every weekday it spots leads that went quiet for a week and drafts a short, personal follow-up for each.`,
  },
  {
    key: "documents",
    icon: FileDocIcon,
    label: msg`Summarise documents`,
    description: msg`Turns long documents into the points that matter.`,
    preview: {
      name: msg`Summary writer`,
      role: msg`Turns long documents into the points that matter.`,
      audience: "team",
      apps: msg`Documents`,
      schedule: msg`When asked`,
      palette: "moon",
    },
    prompt: msg`Make me an agent that sums up long documents into the points that matter: what was decided, what is still open and who does what.`,
  },
  {
    key: "day",
    icon: ListChecksIcon,
    label: msg`Plan the day`,
    description: msg`Lists what matters today from mail, tasks and calendar.`,
    preview: {
      name: msg`Day planner`,
      role: msg`Lists what matters today from mail, tasks and the calendar.`,
      audience: "me",
      apps: msg`Mail, tasks and calendar`,
      schedule: msg`Every morning`,
      palette: "meadow",
    },
    prompt: msg`Make me an agent that plans my day: every morning it lists what matters today from my mail, tasks and calendar, the most important first.`,
  },
];

/** The starting point `key` names, if any. */
export const agentTemplateOf = (
  key: string | undefined
): AgentTemplate | undefined =>
  agentTemplates.find((template) => template.key === key);
