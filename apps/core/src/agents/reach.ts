import type { AgentAudience } from "@grasp-os/shared/agents";
import type { ToolClassAudience } from "@grasp-os/shared/tool-classes";

import { audienceOf, off } from "../connections/tool-classes.ts";

/** The audience a stored row narrows to; off when it can't be read. */
const narrowedTo = (row: { who: string; teams: string }): ToolClassAudience =>
  audienceOf(row) ?? off;

/** The agent's audience a stored reach row says; off when it can't be read. */
export const agentAudienceOf = (row: {
  who: string;
  teams: string;
}): AgentAudience => (row.who === "maker" ? { who: "maker" } : narrowedTo(row));
