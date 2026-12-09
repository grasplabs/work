import type { Identity } from "@grasp-os/shared/rpc";

import { arrange, usePreferences } from "./preferences.ts";
import { sessionStore } from "./session.ts";

// What the day's things are and where each stands, apart from how the day
// draws them (day-view.tsx), so the sidebar's Home row counts what Home
// says is open (frame/app-sidebar.tsx) without drawing the day.

/** Whether Home shows `identity` the day on sample cards: enabled for everyone in the YC demo. */
export const showsDay = (_identity: Identity): boolean => true;

/** Where an item stands: open, finished, or put off until later. */
export type Status = "open" | "done" | "later";

/** An item's life in the session. */
export interface Life {
  status: Status;
  at?: string;
  /** What was done ("5 replies sent"), or when it comes back ("Back in an hour"). */
  result?: string;
  /** A small card opened whole. */
  working: boolean;
  feedback?: "up" | "down";
}

/** Every thing's life on the day, by its id. */
export const dayStore = sessionStore<Record<string, Life>>();

/** The day's things by id, in the day's order (day-view.tsx's `useThings` draws each). */
export const dayIds = [
  "drafts",
  "meeting",
  "sharepoint",
  "message",
  "deal",
  "notion",
  "linear",
  "zoom",
  "asana",
] as const;

/** The things already done when the day starts: yesterday's forecast. */
export const doneAtStart: ReadonlySet<string> = new Set(["asana"]);

/**
 * How many of the day's things are still open, as Home's intro counts
 * them, before Home has opened too: of what the person's preferences keep
 * on Home (preferences.ts). Neither what is done nor what is put off until
 * later counts: that waits under Home's list ("1 later").
 */
export const useDayOpen = (): number => {
  const lives = dayStore.usePeek("day");
  const { preferences } = usePreferences();
  const { shown } = arrange(
    dayIds.map((id) => ({ id })),
    preferences
  );
  // Before Home has opened, as it starts; after, as Home has each (one it
  // hasn't is open, as day-view.tsx's `lifeOf` has it).
  return shown.filter(({ id }) => {
    if (lives === undefined) {
      return !doneAtStart.has(id);
    }
    return (lives[id]?.status ?? "open") === "open";
  }).length;
};
