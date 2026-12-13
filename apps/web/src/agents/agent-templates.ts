import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

/** What an agent is told, in the five parts of agent-brief.ts. */
export interface TemplateBrief {
  goal: MessageDescriptor;
  look: readonly MessageDescriptor[];
  steps: readonly MessageDescriptor[];
  rules: readonly MessageDescriptor[];
  deliver: MessageDescriptor;
}

/** One starting point. */
export interface AgentTemplate {
  /** A stable key: what the choice sends. */
  key: string;
  /** The choice, short. */
  label: MessageDescriptor;
  /** One line under it. */
  description: MessageDescriptor;
  /** The names Grasp suggests for it. */
  names: readonly MessageDescriptor[];
  /** What it is for, in one sentence. */
  job: MessageDescriptor;
  /** What it is told. */
  brief: TemplateBrief;
}

export const agentTemplates: readonly AgentTemplate[] = [
  {
    key: "invoices",
    label: msg`Chase unpaid invoices`,
    description: msg`Finds overdue invoices and drafts friendly reminders.`,
    names: [msg`Invoice chaser`, msg`Payment pal`],
    job: msg`Chases unpaid invoices and drafts the reminders.`,
    brief: {
      goal: msg`Make sure every overdue invoice gets a friendly reminder, so the company is paid on time.`,
      look: [
        msg`Open invoices in the accounting system, with their due dates.`,
        msg`Earlier reminders and replies from the client in the mailbox.`,
      ],
      steps: [
        msg`Find every invoice more than 14 days past its due date.`,
        msg`Skip an invoice that was reminded in the last 7 days, or that the client disputed.`,
        msg`For each one left, draft a short, friendly reminder in the client's own language, with the invoice number, the amount and the due date.`,
        msg`Make a list of what you drafted, the oldest first.`,
      ],
      rules: [
        msg`Never send anything yourself: leave every draft for a person to check.`,
        msg`If an amount or a client is unclear, say so instead of guessing.`,
        msg`If nothing is overdue, say that in one line and stop.`,
      ],
      deliver: msg`One message that starts with "Overdue invoices:", then a line per draft: client, amount, days overdue.`,
    },
  },
  {
    key: "inbox",
    label: msg`Sort the inbox`,
    description: msg`Sorts new mail and drafts replies to what is urgent.`,
    names: [msg`Inbox sorter`, msg`Mail desk`],
    job: msg`Sorts new mail and drafts replies to what is urgent.`,
    brief: {
      goal: msg`Turn a full inbox into a short list of what needs a person today.`,
      look: [
        msg`New mail since the last run.`,
        msg`Earlier mail in the same thread.`,
      ],
      steps: [
        msg`Sort each new message into urgent, to do or to read.`,
        msg`Write one sentence on what each message is about.`,
        msg`Draft a short, polite reply to each urgent message.`,
      ],
      rules: [
        msg`Never send a reply yourself: leave the drafts for a person.`,
        msg`Leave newsletters and automatic mail out of the list.`,
        msg`If a message is unclear, put it under to do and say why.`,
      ],
      deliver: msg`One message with the urgent mail first, then to do, then to read, a line each.`,
    },
  },
  {
    key: "meetings",
    label: msg`Prepare meetings`,
    description: msg`Gathers what to know before each meeting.`,
    names: [msg`Meeting prep`, msg`Briefing desk`],
    job: msg`Gathers what to know before each meeting.`,
    brief: {
      goal: msg`Walk into every meeting knowing who is coming and what is still open.`,
      look: [
        msg`Today's meetings in the calendar.`,
        msg`Earlier mail, notes and files about the people and the topic.`,
      ],
      steps: [
        msg`For each meeting today, list who is coming and their role.`,
        msg`Find what was last agreed with them, and what is still open.`,
        msg`Suggest up to three points to raise.`,
      ],
      rules: [
        msg`Keep each meeting to a few lines.`,
        msg`Leave out private calendar items.`,
        msg`If there is nothing on someone, say so instead of guessing.`,
      ],
      deliver: msg`One briefing per meeting, starting with its time and title.`,
    },
  },
  {
    key: "report",
    label: msg`Write the weekly report`,
    description: msg`Sums up the week's work for the team.`,
    names: [msg`Weekly reporter`, msg`Week in review`],
    job: msg`Sums up the week's work for the team.`,
    brief: {
      goal: msg`Give the team one page on what happened this week and what needs a decision.`,
      look: [
        msg`What was finished, changed or started this week, in the team's apps and files.`,
        msg`Decisions and open questions in mail and chats.`,
      ],
      steps: [
        msg`List what was finished, and who did it.`,
        msg`List what is late, and why if it is known.`,
        msg`List what needs a decision, and from whom.`,
        msg`Pick the three things that matter most.`,
      ],
      rules: [
        msg`Keep it to one page.`,
        msg`Name people only for what they did, never to blame.`,
        msg`If a week was quiet, say so in a short report.`,
      ],
      deliver: msg`A report with four parts: Done, Late, Needs a decision, and The three things that matter most.`,
    },
  },
  {
    key: "questions",
    label: msg`Answer team questions`,
    description: msg`Answers questions from what the company knows.`,
    names: [msg`Help desk`, msg`Ask the team`],
    job: msg`Answers the team's questions from what the company knows.`,
    brief: {
      goal: msg`Give people a correct answer quickly, so they don't have to search or ask around.`,
      look: [
        msg`The company's documents and knowledge.`,
        msg`Earlier answers to the same question.`,
      ],
      steps: [
        msg`Find the parts of the company's knowledge that answer the question.`,
        msg`Answer in a few sentences, in plain words.`,
        msg`Name where the answer comes from.`,
      ],
      rules: [
        msg`If you can't find the answer, say so and say who might know.`,
        msg`Never make up a policy, a number or a date.`,
      ],
      deliver: msg`A short answer, then its sources.`,
    },
  },
  {
    key: "leads",
    label: msg`Follow up on leads`,
    description: msg`Spots leads gone quiet and drafts a follow-up.`,
    names: [msg`Lead follow-up`, msg`Deal keeper`],
    job: msg`Spots leads that went quiet and drafts a follow-up.`,
    brief: {
      goal: msg`Make sure no lead goes quiet without a follow-up.`,
      look: [
        msg`Open leads and deals in the CRM.`,
        msg`The last mail with each lead.`,
      ],
      steps: [
        msg`Find leads with no contact in the last 7 days.`,
        msg`For each one, draft a short follow-up that picks up where the last message ended.`,
        msg`List them, the most valuable first.`,
      ],
      rules: [
        msg`Never send anything yourself: leave the drafts for a person.`,
        msg`Skip leads marked lost or not interested.`,
      ],
      deliver: msg`One message that starts with "Leads to follow up:", then a line per draft: name, company, days quiet.`,
    },
  },
  {
    key: "documents",
    label: msg`Summarise documents`,
    description: msg`Turns long documents into the points that matter.`,
    names: [msg`Summary writer`, msg`Doc reader`],
    job: msg`Turns long documents into the points that matter.`,
    brief: {
      goal: msg`Let someone understand a long document in two minutes.`,
      look: [msg`The document someone shares or names.`],
      steps: [
        msg`Read the whole document.`,
        msg`Pick out the main points, the decisions and the deadlines.`,
        msg`Note anything unusual or risky.`,
      ],
      rules: [
        msg`Quote the document's own words for numbers and dates.`,
        msg`If a part is unreadable, say which part.`,
      ],
      deliver: msg`A summary of at most ten lines, then deadlines and risks, each as a list.`,
    },
  },
  {
    key: "day",
    label: msg`Plan the day`,
    description: msg`Lists what matters today from mail, tasks and calendar.`,
    names: [msg`Day planner`, msg`Morning brief`],
    job: msg`Lists what matters today from mail, tasks and the calendar.`,
    brief: {
      goal: msg`Start each day knowing the few things that matter most.`,
      look: [
        msg`Today's calendar.`,
        msg`Open tasks and their due dates.`,
        msg`Mail that asks for something.`,
      ],
      steps: [
        msg`List today's meetings with their times.`,
        msg`List tasks due today or overdue.`,
        msg`Pick the three things that matter most, and say why.`,
      ],
      rules: [
        msg`Keep it short enough to read in a minute.`,
        msg`If the day is empty, say so.`,
      ],
      deliver: msg`One message: The three things first, then meetings, then tasks.`,
    },
  },
];
