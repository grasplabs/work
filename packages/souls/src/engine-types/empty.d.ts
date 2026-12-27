/** Why there is nothing: not made yet, nothing found, all done, no access, no connection, it failed, or no page at this address. */
export type EmptyMood =
  | "broken"
  | "done"
  | "locked"
  | "lost"
  | "nothing"
  | "offline"
  | "search";

export interface EmptyScreen {
  /** What was missing is there. Done once it has been glad of that. */
  back: () => Promise<void>;
  stop: () => void;
}

/** Plays in `host`, whose content it takes the place of, as large as that is high; what it does goes on past it at all sides. */
export function mountEmpty(
  host: HTMLElement,
  how: { mood: EmptyMood }
): EmptyScreen;
