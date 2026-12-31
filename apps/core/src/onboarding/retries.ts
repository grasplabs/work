// When the onboarding's alarm goes on (store.ts), and tries again what failed.

/** How long a drawing that failed waits before it's tried again, each time; then it's given up. */
export const drawRetryMs = [60_000, 5 * 60_000, 30 * 60_000] as const;

/** How soon the alarm goes on to draw the next thing. */
export const drawNextMs = 500;

/**
 * A team's map or a piece of work, past `drawRetryMs`: tried again this
 * often, this many times more (two days), before it is given up; a map's
 * team gets its links meanwhile. An outage of the drawing model left teams
 * with no map at all (a simulated run, 2026-11-28).
 */
export const mapRetryLaterMs = 6 * 60 * 60_000;
export const mapRetriesLater = 8;

/**
 * How long a team's intake waits after its `tries`-th try failed, as a
 * map does (`drawNext`): soon at first, then every few hours for two
 * days; none once they are used, and it is given up until the team agrees
 * to something new. An outage of the provider longer than half an hour
 * dropped every team's intake.
 */
export const intakeRetryMs = (tries: number): number | undefined =>
  drawRetryMs[tries - 1] ??
  (tries <= drawRetryMs.length + mapRetriesLater ? mapRetryLaterMs : undefined);

/**
 * Most tries a team's intake, or an interview's review, gets
 * (`intakeRetryMs`), cut off or failed.
 */
export const intakeTriesMax = drawRetryMs.length + mapRetriesLater + 1;

/**
 * How long a proposal or a review asked is claimed: past the 3 minutes the
 * gateway gives a call.
 */
export const proposeClaimMs = 5 * 60_000;

/** When what was given up is due: never. */
export const givenUpAt = "9999-12-31T00:00:00.000Z";
