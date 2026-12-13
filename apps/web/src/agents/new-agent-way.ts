// The ways a new agent is made, on their own: the address that names one
// comes with the app (the route's validateSearch), the page doesn't.

/** The ways a new agent is made, by the names its address carries. */
export const newAgentWays = ["manual", "chat"] as const;
export type NewAgentWay = (typeof newAgentWays)[number];

/** The way an address names; none for any other, which asks again. */
const newAgentWayOf = (value: unknown): NewAgentWay | undefined =>
  newAgentWays.find((way) => way === value);

export const newAgentSearch = (
  search: Record<string, unknown>
): { way?: NewAgentWay | undefined; template?: string | undefined } => {
  const way = newAgentWayOf(search.way);
  if (way === "manual" && typeof search.template === "string") {
    return { way, template: search.template };
  }
  return way === undefined ? {} : { way };
};
