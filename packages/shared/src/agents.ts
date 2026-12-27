import type { ChatFileType } from "./chat-files.ts";
import type { CompanyToolClass } from "./company-tool-classes.ts";
import type { ModelRole } from "./deployment-config.ts";
import type { AppClassAudience } from "./stephen-reach.ts";
import type { ToolClassAudience } from "./tool-classes.ts";

// Historical records only. Chat runs as the platform assistant, independently
// of these records, including the first agent (which need not have a row).
export const firstAgentId = "organization";

/** One of the company's agents, as core keeps it. */
export interface Agent {
  /** The ID its permissions, audit events and memory path name. */
  id: string;
  /** What people call it. */
  name: string;
  /** Its look: `orb-<palette>` (`faceOf`), the colour its Orb is drawn in. */
  face: AgentFace;
  /** One line on what it is for. */
  job: string;
  /** The model role recorded for this agent. */
  modelRole: ModelRole | null;
  /** The recorded model (`<provider>/<model>`), if one was chosen. */
  model: string | null;
  /** Its last recorded state. */
  state: "on" | "paused";
  /**
   * Only the owner sees a personal agent. Null for a company agent.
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

/** The colours an agent's Orb can be drawn in, by name. Evergreen is the Orb's own jade, the first agent's. */
export const agentPalettes = [
  "evergreen",
  "meadow",
  "ember",
  "amber",
  "ocean",
  "moon",
  "dusk",
  "sage",
  "clay",
] as const;
export type AgentPalette = (typeof agentPalettes)[number];

/** An agent's look: the Orb, in one of its palettes. */
export type AgentFace = `orb-${AgentPalette}`;

/** The `face` an agent with `palette` keeps. */
export const faceOf = (palette: AgentPalette): AgentFace => `orb-${palette}`;

/** The palette each face names. */
const paletteByFace: Record<AgentFace, AgentPalette> = {
  "orb-evergreen": "evergreen",
  "orb-meadow": "meadow",
  "orb-ember": "ember",
  "orb-amber": "amber",
  "orb-ocean": "ocean",
  "orb-moon": "moon",
  "orb-dusk": "dusk",
  "orb-sage": "sage",
  "orb-clay": "clay",
};

/** The palette a `face` names. */
export const paletteOfFace = (face: AgentFace): AgentPalette =>
  paletteByFace[face];

/** `value` as an agent's face; undefined for anything else. */
export const faceFrom = (value: unknown): AgentFace | undefined =>
  agentPalettes.map(faceOf).find((face) => face === value);

export type AgentAudience = ToolClassAudience | { who: "maker" };

/** Whom an agent reaches and for whom it has each class, as core keeps it. */
export interface AgentSettings {
  /** Whether it answers people at all. */
  on: boolean;
  /** Who may reach it. */
  audience: AgentAudience;
  /** Every class the company turns on or off, as this agent has it. */
  classes: { toolClass: CompanyToolClass; audience: AppClassAudience }[];
}

/** Metadata only. Extracted text stays in storage until deletion. */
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

/** A recorded wake-up. Its schedule is inert. */
export interface AgentWake {
  id: string;
  agentId: string;
  cron: string;
  timeZone: string;
  personId: string;
  opening: string;
  state: "on" | "paused";
  /** The recorded next time (ISO 8601), if any. */
  nextAt: string | null;
  /** When it last fired (ISO 8601), and how that went; null before its first. */
  lastAt: string | null;
  /** `started`, or the code of why its turn didn't start. */
  lastOutcome: string | null;
}

/** An agent with its saved settings and wake-ups. */
export interface AgentDetails extends Agent {
  /**
   * Whom it reaches and for whom it has each class; null for the first
   * agent, whose are Settings › Chat apps', and for a person's own, which
   * has none.
   */
  settings: AgentSettings | null;
  /** Its wake-ups, the oldest first; none for a person's own. */
  wakes: AgentWake[];
}

/** Historical reads and document removal for admins and personal owners. */
export interface AgentsApi {
  agents: () => Promise<AgentDetails[]>;
  agent: (agentId: string) => Promise<AgentDetails>;
  ownAgents: () => Promise<Agent[]>;
  agentDocuments: (agentId: string) => Promise<AgentDocument[]>;
  removeAgentDocument: (agentId: string, documentId: string) => Promise<void>;
}
