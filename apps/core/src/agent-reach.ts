import type { AgentAudience } from "@grasp-os/shared/agents";
import type { ToolClassAudience } from "@grasp-os/shared/connect";

import { audienceOf, off } from "./tool-classes.ts";

// Whom one of the company's agents is for, as its row in `agent_reach`
// keeps it: everyone, some teams, nobody, or its maker alone (`maker`), the
// person its `made_by` names. The agents pages show and change it
// (agent-builder.ts). Agents don't answer in chats or chat apps yet
// (agent-scope.ts, `chatAgentId`), so nothing asks it of a turn.

/** The audience a stored row narrows to; off when it can't be read. */
const narrowedTo = (row: { who: string; teams: string }): ToolClassAudience =>
  audienceOf(row) ?? off;

/** The agent's audience a stored reach row says; off when it can't be read. */
export const agentAudienceOf = (row: {
  who: string;
  teams: string;
}): AgentAudience => (row.who === "maker" ? { who: "maker" } : narrowedTo(row));
