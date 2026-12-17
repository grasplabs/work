import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";

// Which of the welcome's seven directions is drawn (welcome-layouts.tsx),
// while one is being chosen. Everyone sees the first; only a local stack's
// switch (welcome-switch.tsx) sets another, and a reload is back at the first.

export const welcomeDirections = [
  { id: 1, name: "Quiet page" },
  { id: 2, name: "Folded letter" },
  { id: 3, name: "Same room" },
  { id: 4, name: "Pine room" },
  { id: 5, name: "Quiet strip" },
  { id: 6, name: "Studio poster" },
  { id: 7, name: "Soft block" },
] as const;
export type WelcomeDirection = (typeof welcomeDirections)[number]["id"];

/** What the welcome says, whatever it looks like. */
export interface WelcomeWords {
  /** What this is, in a few words, over the title where a direction has room for it. */
  kicker: string;
  /** The title, in its two lines. */
  lines: readonly string[];
  lead: ReactNode;
  /** Short promises about their answers, a few words each. */
  facts: readonly string[];
  /** The yes and "Not right now". */
  reply: ReactNode;
  /** What becomes of their answers. */
  answers: ReactNode;
}

let current: WelcomeDirection = 1;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const now = (): WelcomeDirection => current;

export const showWelcome = (direction: WelcomeDirection): void => {
  current = direction;
  for (const listener of listeners) {
    listener();
  }
};

/** The direction drawn now; another one redraws whoever asked. */
export const useWelcomeDirection = (): WelcomeDirection =>
  useSyncExternalStore(subscribe, now, now);
