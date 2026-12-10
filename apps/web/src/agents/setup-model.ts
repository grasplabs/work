// The company's apps as an agent's Apps card offers them
// (agent-apps-card.tsx, apps-recommend.ts).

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
