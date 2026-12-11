import { z } from "zod";

import type { ChatFileInput, ChatFileType } from "./chat.ts";
import { toolClassAudienceSchema } from "./connect.ts";
import type { CompanyToolClass } from "./connect.ts";
import { modelRoles } from "./deployment-config.ts";
import type { ModelRole } from "./deployment-config.ts";
import { instructionsMaxLength } from "./instruction-files.ts";
import type { AppClassAudience } from "./stephen-reach.ts";

// The company's agents, as its admins make and change them: each has its
// own name and job, its own audience and its own classes of tools. What it
// is told is its instruction file in the Brain (instruction-files.ts),
// edited as other instruction files are (`session.instructions`). The
// organization's own agent, the one every company starts with, is the
// first of them.
//
// Agents don't answer yet: every chat and chat app's conversation runs as
// the platform's assistant (core's `chatAgentId`), whatever is set here.
// These are their records and settings, kept until agents work again.

/**
 * The ID of the company's first agent, the one every company starts with:
 * the organization's own (core's `firstAgentId`).
 */
export const firstAgentId = "organization";

/** One of the company's agents, as core keeps it. */
export interface Agent {
  /** The ID its permissions, audit events and memory path name. */
  id: string;
  /** What people call it. */
  name: string;
  /** The figure it is drawn with. */
  face: string;
  /** One line on what it is for. */
  job: string;
  /** The role it asks the gateway for; null: the model a chat uses anyway. */
  modelRole: ModelRole | null;
  /**
   * The model its turns use, `<provider>/<model>`, one the organization
   * has chosen; null: the model the person asking picked. One the
   * organization no longer has is passed over the same way.
   */
  model: string | null;
  /** Whether it answers. */
  state: "on" | "paused";
  /**
   * The person whose own agent it is: only they see, ask and change it.
   * Null for one of the company's, which its admins make.
   */
  ownerId: string | null;
  /**
   * When its owner offered a person's own agent to the company, for its
   * admins to take on as one of the company's (ISO 8601); null for none
   * offered, and for every company agent.
   */
  offeredAt: string | null;
  /**
   * The person who made it, by their ID, whoever changed it since; null
   * for the company's first agent, which Grasp ships and nobody made.
   * One an admin took on from its owner keeps its owner as its maker.
   */
  madeBy: string | null;
  /** Who last changed it, and when; null: as Grasp ships it. */
  changedBy: string | null;
  changedAt: string | null;
}

/** Most characters an agent's name and job hold. */
export const agentNameMax = 60;
export const agentJobMax = 200;

/**
 * The figures an agent can be drawn with, by name: the dotted head every
 * company's first agent has (`stephen`), and Grasp's other sign figures.
 * What the pages offer; core keeps any name, and one a page doesn't know
 * is drawn as the head.
 */
export const agentFaces = [
  "stephen",
  "brain",
  "pen",
  "lines",
  "flow",
  "check",
] as const;
export type AgentFace = (typeof agentFaces)[number];

/** What an admin says of an agent as they make or change it. */
export const agentInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(agentNameMax),
  /** The figure it is drawn with, by its name. */
  face: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u),
  job: z.string().trim().max(agentJobMax),
  modelRole: z.enum(modelRoles).nullable(),
  /** The model its turns use; null, or left out, for the asker's own. */
  model: z.string().min(1).max(200).nullable().default(null),
});
/** As an admin sends it: its model may be left out. */
export type AgentInput = z.input<typeof agentInputSchema>;

/**
 * What Write with AI is given on an agent's Instructions: the agent's
 * name, the person's rough notes, and the names of the apps it uses.
 */
export const agentInstructionsDraftInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(agentNameMax),
  input: z.string().trim().min(1).max(instructionsMaxLength),
  apps: z.array(z.string().trim().min(1).max(120)).max(30).optional(),
});
export type AgentInstructionsDraftInput = z.infer<
  typeof agentInstructionsDraftInputSchema
>;

/** Instructions Write with AI drafted from the notes, and the job they come to. */
export interface AgentInstructionsDraft {
  /** Markdown, at most `instructionsMaxLength` characters. */
  instructions: string;
  /** One sentence, at most `agentJobMax` characters. */
  job: string;
}

/** As core reads it: every part said. */
export type AgentSaid = z.output<typeof agentInputSchema>;

/**
 * Who may ask one of the company's agents: as a class of tools may be on
 * for (nobody, everyone, some teams), or its maker alone (`maker`, the
 * person `Agent.madeBy` names), for an agent an admin made for
 * themselves. Never the first agent's, which nobody made.
 */
export const agentAudienceSchema = z.discriminatedUnion("who", [
  ...toolClassAudienceSchema.options,
  z.strictObject({ who: z.literal("maker") }),
]);
export type AgentAudience = z.infer<typeof agentAudienceSchema>;

/** Whom an agent reaches and for whom it has each class, as core keeps it. */
export interface AgentSettings {
  /** Whether it answers people at all. */
  on: boolean;
  /** Who may reach it. */
  audience: AgentAudience;
  /** Every class the company turns on or off, as this agent has it. */
  classes: { toolClass: CompanyToolClass; audience: AppClassAudience }[];
}

/**
 * Most text one agent's documents hold together, in UTF-8 bytes. It
 * protects core's database, which keeps every document's text and which
 * anyone with an agent of their own writes to; it says nothing of how
 * many documents an agent may be given.
 */
export const agentDocumentsTextMaxBytes = 10 * 1024 * 1024;

/**
 * A document an admin gave an agent to answer from: a file whose text
 * core read once and keeps, never the file itself, for when agents answer
 * again.
 */
export interface AgentDocument {
  id: string;
  /** The file's name, as it was added. */
  name: string;
  type: ChatFileType;
  /** The file's size, in bytes. */
  bytes: number;
  /** When it was added (ISO 8601). */
  addedAt: string;
}

/**
 * An app an agent may use, by its catalog entry: `<source>:<id>`, such as
 * `native:google` or `composio:hubspot` ({@link agentAppOf}).
 */
export interface AgentApp {
  app: string;
  /** Its name in the catalog when it was added. */
  name: string;
  /**
   * `on`: the agent may use it. `removed`: someone took it off, and
   * working the apps out from its instructions never adds it back.
   */
  state: "on" | "removed";
  /** Who added it: worked out from its instructions, or a person by hand. */
  source: "instructions" | "person";
}

/** An agent's app by a catalog entry's source and ID. */
export const agentAppOf = (source: string, id: string): string =>
  `${source}:${id}`;

/** Most characters a wake-up's opening line holds. */
export const agentWakeOpeningMax = 2000;

/** What an admin says of a wake-up as they make it. */
export const agentWakeInputSchema = z.strictObject({
  /** Five cron fields: minute, hour, day of month, month, day of week. */
  cron: z.string().trim().min(1).max(256),
  /** An IANA time zone; the company's own when not given. */
  timeZone: z.string().min(1).max(64).optional(),
  /** The person it works for: what it finds and wants to change goes to them. */
  personId: z.string().min(1).max(128),
  /** What the agent is asked each time it wakes. */
  opening: z.string().trim().min(1).max(agentWakeOpeningMax),
});
export type AgentWakeInput = z.infer<typeof agentWakeInputSchema>;

/** One of an agent's wake-ups, as core keeps it. */
export interface AgentWake {
  id: string;
  agentId: string;
  cron: string;
  timeZone: string;
  personId: string;
  opening: string;
  state: "on" | "paused";
  /** When it next fires (ISO 8601); null while paused. */
  nextAt: string | null;
  /** When it last fired (ISO 8601), and how that went; null before its first. */
  lastAt: string | null;
  /** `started`, or the code of why its turn didn't start. */
  lastOutcome: string | null;
}

/** An agent with what core keeps of it besides its record, as its pages show it. */
export interface AgentDetails extends Agent {
  /**
   * Whom it reaches and for whom it has each class; null for the first
   * agent, whose are Settings › Stephen's, and for a person's own, which
   * has none.
   */
  settings: AgentSettings | null;
  /** Its wake-ups, the oldest first; none for a person's own. */
  wakes: AgentWake[];
}

/**
 * What one agent used of the organization's models in a month: how much,
 * never what was asked or by whom.
 */
export interface AgentUsage {
  agentId: string;
  /** The UTC month counted, such as `2026-11`. */
  month: string;
  /** US dollars at the providers' list prices, in `month` and the month before. */
  spent: number;
  spentBefore: number;
  /** The requests to a model it made in `month`: several for one question. */
  requests: number;
  /** How many people it made them for in `month`. */
  people: number;
  /** When it last made one, in either month (ISO 8601); null for none. */
  lastAt: string | null;
}

/**
 * What one person's own agents used of the organization's models in a
 * month, for admins: how many they have and what they cost, never what
 * they are called, told or asked.
 */
export interface OwnAgentsUsage {
  personId: string;
  /** How many agents of their own they have now. */
  agents: number;
  /** The UTC month counted, such as `2026-11`. */
  month: string;
  /** US dollars at the providers' list prices, in `month` and the month before. */
  spent: number;
  spentBefore: number;
  /** The requests to a model their agents made in `month`. */
  requests: number;
}

/**
 * The agents over `/rpc`, on `connections`: the company's admins
 * only; every change audited.
 */
export interface AgentsApi {
  /**
   * Every agent of the company, the first one first, then by name, each
   * with whom it reaches and its wake-ups.
   */
  agents: () => Promise<AgentDetails[]>;
  /**
   * One agent, with whom it reaches and its wake-ups: the person's own,
   * or one of the company's for its admins. Anyone else is refused
   * (`role.forbidden`), whatever the ID; another person's own agent is
   * `agent.unknown` to an admin.
   */
  agent: (agentId: string) => Promise<AgentDetails>;
  /**
   * Makes an agent. It starts on, reaching nobody and with every class
   * off: an admin then says whom it answers and what it may do.
   */
  makeAgent: (input: AgentInput) => Promise<Agent>;
  /**
   * The person's own agents, by name: the ones they made for themselves,
   * which nobody else sees, asks or changes. For anyone.
   */
  ownAgents: () => Promise<Agent[]>;
  /**
   * Makes an agent of the person's own, for anyone: on, theirs alone, in
   * Grasp's own chat only, doing at most what the company lets its first
   * agent do for them. Up to `ownAgentsMax` (agent-limits.ts) a person.
   */
  makeOwnAgent: (input: AgentInput) => Promise<Agent>;
  /**
   * Drafts an agent's instructions from the person's rough notes with the
   * organization's model for small tasks, for them to read and save: it
   * saves nothing. For whoever may make or change an agent: an admin, or
   * anyone while the company lets people have agents of their own.
   */
  draftAgentInstructions: (
    input: AgentInstructionsDraftInput
  ) => Promise<AgentInstructionsDraft>;
  /**
   * Offers one of the person's own agents to the company, for its admins
   * to take on (`adoptAgent`), or takes the offer back. Its admins then
   * read what it is and is told, which nobody but its owner did before.
   */
  offerOwnAgent: (agentId: string, offered: boolean) => Promise<void>;
  /** For admins: the agents people offered the company, the oldest offer first. */
  offeredAgents: () => Promise<Agent[]>;
  /**
   * Takes on an agent offered to the company: it becomes one of the
   * company's, on, reaching nobody and with every class for nobody until
   * an admin says otherwise, as one an admin makes. Its owner no longer
   * changes it. The company's admins only.
   */
  adoptAgent: (agentId: string) => Promise<void>;
  /** Declines an agent offered to the company: it stays its owner's. */
  declineAgent: (agentId: string) => Promise<void>;
  /**
   * The apps an agent may use, by name. An agent with none listed uses any
   * app its kinds of work allow, as before agents had apps.
   */
  agentApps: (agentId: string) => Promise<AgentApp[]>;
  /**
   * Gives an agent an app the company offers (`app`, `<source>:<id>`), or
   * takes it off, for good.
   */
  setAgentApp: (agentId: string, app: string, on: boolean) => Promise<void>;
  /** Changes an agent's name, face, job or model role. */
  changeAgent: (agentId: string, input: AgentInput) => Promise<void>;
  /** Pauses an agent, which then takes no turn, or turns it back on. */
  setAgentPaused: (agentId: string, paused: boolean) => Promise<void>;
  /**
   * Deletes an agent, for good: it answers nobody, its wake-ups are gone
   * and its name is free again. The chats people had with it stay theirs
   * to read. Never the company's first agent.
   */
  deleteAgent: (agentId: string) => Promise<void>;
  /**
   * Turns an agent on or off for people, and says who may reach it. Its
   * maker alone (`{ who: "maker" }`) is refused for the first agent,
   * which nobody made.
   */
  setAgentReach: (
    agentId: string,
    on: boolean,
    audience: AgentAudience
  ) => Promise<void>;
  /** Says for whom an agent has a class: as the company has it, or fewer. */
  setAgentToolClass: (
    agentId: string,
    toolClass: CompanyToolClass,
    audience: AppClassAudience
  ) => Promise<void>;
  /** The documents an agent answers from, the oldest first. Never their text. */
  agentDocuments: (agentId: string) => Promise<AgentDocument[]>;
  /**
   * Gives an agent a document: a file of one of a chat file's types and
   * sizes. Resolves once its text is read, and is refused with why when
   * it can't be.
   */
  addAgentDocument: (
    agentId: string,
    file: ChatFileInput
  ) => Promise<AgentDocument>;
  /** Takes a document from an agent, for good. */
  removeAgentDocument: (agentId: string, documentId: string) => Promise<void>;
  /**
   * What every agent used of the organization's models this month and the
   * month before, in the order of `agents`.
   */
  agentsUsage: () => Promise<AgentUsage[]>;
  /**
   * For admins: per person with agents of their own, how many, and what
   * they used this month and the month before, the most spent first.
   */
  ownAgentsUsage: () => Promise<OwnAgentsUsage[]>;
  /**
   * Makes a wake-up: a schedule, the person it works for and what it is
   * asked each time. Kept as a setting: nothing fires it until agents work
   * again.
   */
  makeAgentWake: (agentId: string, input: AgentWakeInput) => Promise<AgentWake>;
  /** Pauses a wake-up, which then doesn't fire, or turns it back on. */
  setAgentWakePaused: (wakeId: string, paused: boolean) => Promise<void>;
  /** Deletes a wake-up. The chat its turns were in stays its person's. */
  deleteAgentWake: (wakeId: string) => Promise<void>;
}
