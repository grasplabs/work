/**
 * What a connection gave, written outside Grasp, that a code run handed
 * over without calling it, as an API call notes it with the run: `tools`,
 * the names and descriptions of its tools as its server or provider lists
 * them; `account`, its account's name at the provider; `app`, an App's
 * answer, when the App may hold what it read through the connection
 * (apps/provenance.ts `sourcesOf`), with no connection when the App may
 * hold what it read from a source the platform can't place (its
 * `unresolved`). Its own module, so the chat's schema keeps it without
 * depending on run-result.ts.
 */
export type OutsideTextNote =
  | { connectionId: string; told: "tools" | "account" }
  | { connectionId: string | null; told: "app" };
