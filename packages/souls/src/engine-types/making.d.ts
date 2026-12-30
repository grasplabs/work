interface Worn {
  soul: string;
  palette: readonly string[];
}

/** Somewhere on the host, in its px, and how large what is there is. */
export interface Place {
  x: number;
  y: number;
  r: number;
}

export interface Making {
  /** Done with the first picture. */
  readonly there: Promise<void>;
  /** Whoever has been born, from then on. */
  readonly soul: { say: (on: boolean) => void } | null;
  /** Where they are now; none before the first picture. */
  places: () => { light: Place; stephen: Place; soul?: Place } | null;
  look: (at: { x: number; y: number } | null) => void;
  /** Somebody typed. */
  key: () => void;
  listen: (on: boolean) => void;
  think: (on: boolean) => void;
  say: (on: boolean) => void;
  /** An answer was given: it grows by it. */
  hears: () => void;
  grow: (answers: number, how: { design: Worn }) => Promise<boolean>;
  /** It hears its name, and opens its eyes. */
  name: (name: string) => Promise<boolean>;
  born: (how: { design: Worn; theme: "dark" | "light" }) => Promise<boolean>;
  /** The end: Stephen is gone, and of whoever was born only the head is left, where it was. */
  home: () => Promise<boolean>;
  stop: () => void;
}

/**
 * Over all of `host`, behind what stands in it. As it gets light the host has
 * `--day`, from 0 to 1. `bare`, only those who play: the night is the page's own. Where it can't be painted, or `calm`, there is a still
 * picture for each step.
 */
export function mountMaking(
  host: HTMLElement,
  how: {
    look: { stephen: Worn };
    theme: "dark" | "light";
    calm: boolean;
    bare?: boolean;
  }
): Making;
