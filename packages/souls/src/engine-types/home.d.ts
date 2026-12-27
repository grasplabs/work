/** One of them, by the name the page has for them, and the look: whose figure it is and its colours. */
export interface Mate {
  id: string;
  design: { soul: string; palette: readonly string[] };
}

export interface Home {
  /** Something new waits, from `who`; left out, whoever keeps watch. That one gets up and jumps over the others. Done once it stands before them. */
  call: (who?: string) => Promise<void>;
  /** Done once nobody is there any more. */
  readonly gone: Promise<void>;
  /** All is done again: they come back. While they are there nothing changes. */
  rest: () => void;
  /** As a click on `who` does, for the keyboard. Left out, the one in the middle. */
  pick: (who?: string) => void;
  stop: () => void;
}

/**
 * Up to eight of them in one heap, as wide as `host` and over the lower 18% of
 * it, under what stands there already. Where they can't be painted, or with
 * reduced motion, it is one picture of them.
 */
export function mountHome(
  host: HTMLElement,
  team: readonly Mate[],
  how: {
    /** They come in first, with their hands up. Left out, they lie there already. */
    arrive?: boolean;
    /** Somebody was clicked on. `tickled`: so often that all of them laugh. */
    onPick?: (who: string, how: { tickled: boolean }) => void;
  }
): Home;
