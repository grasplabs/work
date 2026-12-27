// When the onboarding's alarm goes on (store.ts), and tries again what failed.

/** How long a drawing that failed waits before it's tried again, each time; then it's given up. */
export const drawRetryMs = [60_000, 5 * 60_000, 30 * 60_000] as const;

/** How soon the alarm goes on to draw the next thing. */
export const drawNextMs = 500;
