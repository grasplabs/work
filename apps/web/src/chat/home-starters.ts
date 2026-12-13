import type { ChatPlanKind } from "@grasp-os/shared/chat";
import {
  BrainIcon,
  CalendarIcon,
  HourglassIcon,
  LayoutGridIcon,
  MailIcon,
  SearchIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";

// What Chat's start offers someone who has never chatted (home-first-run.tsx):
// up to four starting points, chosen from what Grasp already knows of
// them. What the Brain learned of the company, opportunities for admins, their mail and calendar (or connecting them), and making
// something (or, for who doesn't build, the Brain). A starter either
// fills the box with a question, for the person to change and send, or
// leads to the page it is about. Pure, so the choice is tested on its own.

/** What the choice is made from, as core said it; nothing where a read failed. */
export interface HomeFacts {
  /** How many things the Brain holds that people said. */
  brainNotes: number;
  /** How many teams the Brain knows. */
  brainTeams: number;
  admin: boolean;
  mail: "active" | "offered" | "unavailable";
  /** Whether the person builds Apps and workflows. */
  canBuild: boolean;
  /** How many Apps the person can see. */
  appCount: number;
}

/** Where a starter leads. */
export type HomeStarterLink =
  | { to: "/"; search: { make: ChatPlanKind } }
  | { to: "/connectors" }
  | { to: "/brain/opportunities" }
  | { to: "/brain" };

/** One starting point: a question for the box, or a page to go to. */
export type HomeStarter = {
  key: string;
  icon: IconData;
  title: MessageDescriptor;
  description: MessageDescriptor;
} & (
  | { kind: "prompt"; prompt: MessageDescriptor }
  | ({ kind: "link" } & HomeStarterLink)
);

/** What the Brain learned, as a question for the box. */
const brainStarter = ({ brainTeams: teams }: HomeFacts): HomeStarter => ({
  key: "brain",
  icon: BrainIcon,
  title: msg`What Grasp knows about us`,
  description:
    teams > 1
      ? msg`${plural(teams, {
          one: "A summary of what Grasp learned across # team.",
          other: "A summary of what Grasp learned across # teams.",
        })}`
      : msg`A summary of what Grasp learned about your company.`,
  kind: "prompt",
  prompt: msg`Summarise what you know about our company, team by team, and where you still have questions.`,
});

const opportunityStarter: HomeStarter = {
  key: "opportunity",
  icon: HourglassIcon,
  title: msg`Where we lose the most time`,
  description: msg`What Grasp could automate, largest first.`,
  kind: "link",
  to: "/brain/opportunities",
};

/** Mail and calendar: a brief on today, or connecting them first. */
const mailStarter = (facts: HomeFacts): HomeStarter =>
  facts.mail === "active"
    ? {
        key: "today",
        icon: CalendarIcon,
        title: msg`Brief me on today`,
        description: msg`What needs a reply first, and which meetings to prepare for.`,
        kind: "prompt",
        prompt: msg`Go through my inbox and calendar for today: what needs a reply first, and which meetings should I prepare for?`,
      }
    : {
        key: "mail",
        icon: MailIcon,
        title: msg`Connect your mail`,
        description: msg`So Grasp can brief you on meetings and draft replies.`,
        kind: "link",
        to: "/connectors",
      };

/** Making something, for who builds; else the Brain to look round. */
const buildStarter = (facts: HomeFacts): HomeStarter => {
  if (facts.canBuild && facts.appCount === 0) {
    return {
      key: "app",
      icon: LayoutGridIcon,
      title: msg`Build your first App`,
      description: msg`Turn what your team tracks in spreadsheets into a shared tool.`,
      kind: "link",
      to: "/",
      search: { make: "app" },
    };
  }
  if (facts.canBuild) {
    return {
      key: "workflow",
      icon: WorkflowIcon,
      title: msg`Automate a routine`,
      description: msg`Start a workflow on a schedule or when something arrives.`,
      kind: "link",
      to: "/",
      search: { make: "workflow" },
    };
  }
  return {
    key: "explore",
    icon: SearchIcon,
    title: msg`Explore the Brain`,
    description: msg`Browse what Grasp knows about your company and teams.`,
    kind: "link",
    to: "/brain",
  };
};

export const homeStartersOf = (facts: HomeFacts): readonly HomeStarter[] => [
  ...(facts.brainNotes > 0 ? [brainStarter(facts)] : []),
  ...(facts.admin && facts.brainNotes > 0 ? [opportunityStarter] : []),
  ...(facts.mail === "unavailable" ? [] : [mailStarter(facts)]),
  buildStarter(facts),
];
