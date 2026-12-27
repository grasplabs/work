/** Why sessions ended, kept a while for core to ask. */

/** A session's ending the App is blamed for, kept for core to ask. */
export interface Verdict {
  verdict: "deadline" | "memory" | "cpu" | "crashed" | "ended";
  message: string;
  at: number;
}

/** How long a verdict is kept, and how many at most. */
const VERDICT_TTL_MS = 60_000;

const MAX_VERDICTS = 1024;

/** The verdicts on the sessions that ended lately. */
export class Verdicts {
  /** Verdicts on sessions, by call ID, oldest first. */
  readonly #kept = new Map<string, Verdict>();

  /** Keeps `verdict` for `callId`, dropping expired and the oldest past the bound. */
  keep(callId: string, verdict: Verdict): void {
    const now = Date.now();
    for (const [id, kept] of this.#kept) {
      if (now - kept.at <= VERDICT_TTL_MS && this.#kept.size < MAX_VERDICTS) {
        break;
      }
      this.#kept.delete(id);
    }
    this.#kept.set(callId, verdict);
  }

  /** The verdict on session `callId`, if the App was blamed for it lately. */
  of(callId: string): Verdict | undefined {
    const kept = this.#kept.get(callId);
    return kept !== undefined && Date.now() - kept.at <= VERDICT_TTL_MS
      ? kept
      : undefined;
  }
}
