import type { CompanyToolClass } from "@grasp-os/shared/connect";

// What a new agent is made with, between New agent's chat (new-agent.tsx)
// and the route that reads what it offers (_shell.agents.new.tsx).

/**
 * The company's tool classes a new agent of the company starts with:
 * reading on, changing and reaching others off (decision 8).
 */
export const startingToolClasses: readonly {
  toolClass: CompanyToolClass;
  on: boolean;
}[] = [
  { toolClass: "read-own", on: true },
  { toolClass: "read-company", on: true },
  { toolClass: "change-own", on: false },
  { toolClass: "change-company", on: false },
  { toolClass: "reach-others", on: false },
  { toolClass: "read-others", on: false },
];

/** Who may use it: `me` makes one of the person's own (core's `makeOwnAgent`). */
export type Audience = "me" | "teams" | "everyone";

/** An app the agent can be given: one from the company's catalog, connected or not yet. */
export interface CatalogApp {
  /** The catalog's id for it, which a connection's `provider` names. */
  id: string;
  /** Where the catalog has it from (`native`, `composio`): with `id`, the app an agent is given (`agentAppOf`). */
  source: string;
  name: string;
  logo: string | null;
  description: string | null;
  categories: readonly string[];
  /** Whether it is connected and working, for the person or the company. */
  connected: boolean;
  /** The account it is connected as, such as an email address. */
  account: string | null;
}
