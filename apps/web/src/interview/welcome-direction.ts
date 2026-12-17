import { useSyncExternalStore } from "react";

// Which of the welcome's three directions is drawn (welcome-layouts.tsx),
// while one is being chosen. Everyone sees the first; only a local stack's
// switch (welcome-switch.tsx) sets another, and a reload is back at the first.

export const welcomeDirections = [
  { id: 1, name: "Quiet page" },
  { id: 2, name: "Folded letter" },
  { id: 3, name: "Same room" },
] as const;
export type WelcomeDirection = (typeof welcomeDirections)[number]["id"];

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
