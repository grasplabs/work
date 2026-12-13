import type { ChatMake } from "@grasp-os/shared/chat";
import {
  BrainIcon,
  CubeIcon,
  HouseIcon,
  RepeatIcon,
  CalendarIcon,
  HourglassIcon,
  LayoutGridIcon,
  MailIcon,
  SearchIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// What Chat's start offers someone who has never chatted (home-first-run.ts):
// up to four starting points, chosen from what Grasp already knows of
// them. What the Brain learned of the company, opportunities for admins, their mail and calendar (or connecting them), and making
// something (or, for who doesn't build, the Brain). A starter either
// asks a question in a new chat or
// leads to the page it is about. Pure, so the choice is tested on its own.

/** What the choice is made from, as core said it; nothing where a read failed. */
export interface HomeFacts {
  /** How many things the Brain holds that people said. */
  brainNotes: number;
  admin: boolean;
  mail: "active" | "offered" | "unavailable";
  /** Whether the person builds Apps and workflows. */
  canBuild: boolean;
  /** How many Apps the person can see. */
  appCount: number | undefined;
}

/** Where a starter leads. */
export type HomeStarterLink =
  | { to: "/apps/new" }
  | { to: "/connectors" }
  | { to: "/brain/opportunities" }
  | { to: "/brain" };

/** One starting point: a question for a new chat, or a page to go to. */
export type HomeStarter = {
  key: string;
  icon: IconData;
  title: MessageDescriptor;
} & (
  | { kind: "prompt"; prompt: MessageDescriptor; make?: ChatMake }
  | ({ kind: "link" } & HomeStarterLink)
);

/** What the Brain learned, as a question for a new chat. */
const brainStarter: HomeStarter = {
  key: "brain",
  icon: BrainIcon,
  title: msg`What Grasp knows about us`,
  kind: "prompt",
  prompt: msg`Summarise what you know about our company, team by team, and where you still have questions.`,
};

const opportunityStarter: HomeStarter = {
  key: "opportunity",
  icon: HourglassIcon,
  title: msg`Where we lose the most time`,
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
        kind: "prompt",
        prompt: msg`Go through my inbox and calendar for today: what needs a reply first, and which meetings should I prepare for?`,
      }
    : {
        key: "mail",
        icon: MailIcon,
        title: msg`Connect your mail`,
        kind: "link",
        to: "/connectors",
      };

export const workflowPrompt = msg`Ask me which process I want to automate and how I do it today.`;

const workflow = {
  key: "workflow",
  kind: "prompt",
  prompt: workflowPrompt,
  make: { kind: "workflow" },
} as const;

/** Making something, for who builds; else the Brain to look round. */
const buildStarter = (facts: HomeFacts): HomeStarter => {
  if (facts.canBuild && facts.appCount === 0) {
    return {
      key: "app",
      icon: LayoutGridIcon,
      title: msg`Build your first App`,
      kind: "link",
      to: "/apps/new",
    };
  }
  if (facts.canBuild) {
    return {
      ...workflow,
      icon: WorkflowIcon,
      title: msg`Automate a routine`,
    };
  }
  return {
    key: "explore",
    icon: SearchIcon,
    title: msg`Explore the Brain`,
    kind: "link",
    to: "/brain",
  };
};

export const homeStartersOf = (facts: HomeFacts): readonly HomeStarter[] => [
  ...(facts.brainNotes > 0 ? [brainStarter] : []),
  ...(facts.admin && facts.brainNotes > 0 ? [opportunityStarter] : []),
  ...(facts.mail === "unavailable" ? [] : [mailStarter(facts)]),
  buildStarter(facts),
];

const everyday: readonly HomeStarter[] = [
  {
    key: "catch-up",
    icon: HouseIcon,
    kind: "prompt",
    title: msg`Catch me up`,
    prompt: msg`Catch me up on what happened this week and what needs my attention.`,
  },
  {
    key: "email",
    icon: MailIcon,
    kind: "prompt",
    title: msg`Draft an email`,
    prompt: msg`Help me draft an email. Ask me who it is for and what it should say.`,
  },
];

const building: readonly HomeStarter[] = [
  {
    key: "app",
    icon: CubeIcon,
    title: msg`Build an App`,
    kind: "link",
    to: "/apps/new",
  },
  { ...workflow, icon: RepeatIcon, title: msg`Automate a process` },
];

export const returningStarters = (builds: boolean): readonly HomeStarter[] =>
  builds ? [...everyday, ...building] : everyday;
