/**
 * The days of the week a maintenance window opens on
 * (apps/deployer/src/rollout/windows.ts), Monday first: plain data, so the
 * Setup page names them as the window stores them, without the browser
 * loading the window's time reading.
 */
export const weekdays = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const;
export type Weekday = (typeof weekdays)[number];
