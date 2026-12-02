/**
 * What a connection gave, written outside Grasp, that a code run handed
 * over without calling it: `tools`, the names and descriptions of its
 * tools as its server or provider lists them; `account`, its account's
 * name at the provider; `app`, an App's answer, when the App may hold
 * what it read through the connection (app-provenance.ts `sourcesOf`);
 * `brain`, what the Brain kept of it that a recall handed over, read from
 * the run's pins (history-access.ts `outsideReadOf`), never noted. Its
 * own module, so the chat's schema keeps it without depending on
 * code-mode.ts.
 */
export type OutsideText = "tools" | "account" | "app" | "brain";

/** A connection whose words a code run handed over without calling it, and how. */
export interface OutsideTextNote {
  connectionId: string;
  told: OutsideText;
}
