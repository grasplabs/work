// Agents made on the New agent stage whose page hasn't greeted the person
// yet: it does so once, as they land on it. In this tab's memory alone, not
// in the address or the browser's history, so a reload, a link or going
// back never plays the greeting again.

const arriving = new Set<string>();

/** Has the agent `agentId`'s page greet the person when it next opens. */
export const announceArrival = (agentId: string): void => {
  arriving.add(agentId);
};

/** Whether the agent `agentId` was just made, and hasn't greeted yet. */
export const isArriving = (agentId: string): boolean => arriving.has(agentId);

/** The agent `agentId` has greeted. */
export const arrivalShown = (agentId: string): void => {
  arriving.delete(agentId);
};
