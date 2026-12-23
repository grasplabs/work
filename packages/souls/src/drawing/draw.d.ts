// What the drawing code offers, for the TypeScript that uses it.

/** The Souls there are, by the name of their figure. */
export type SoulName =
  | "bud"
  | "cairn"
  | "dew"
  | "drift"
  | "flare"
  | "kite"
  | "peach"
  | "puff"
  | "reed"
  | "sol"
  | "veil";

export interface SoulDesign {
  soul: SoulName;
  /** From its light to its shade. */
  colours: readonly [string, string, string, string];
}

/** Where a head is drawn: `size` px big, on a canvas 2.5 times that. */
export interface HeadPaper {
  canvas: HTMLCanvasElement;
  size: number;
  /** Set once it has been drawn there. */
  drawn?: boolean;
}

export interface Head {
  /** The act under way. */
  readonly act: string | null;
  /** It faces front and nothing of it moves: it looks as its still does. */
  readonly front: boolean;
  /** Its player is there: until then a step does nothing. */
  readonly ready: boolean;
  do: (act: "notice") => void;
  /** Starts no act of its own for so many seconds. */
  quiet: (seconds: number) => void;
  live: (on: boolean) => void;
  step: (seconds: number) => void;
  /** Pass the same paper for each frame of a moving head. */
  draw: (paper: HeadPaper) => void;
  stop: () => void;
}

export interface Figure {
  readonly act: string | null;
  do: (act: "cheer" | "wave") => void;
  /** Looks that way, from -1 to 1 each, as much as `on` says. */
  look: (x: number, y: number, on: number) => void;
  step: (seconds: number) => void;
  stop: () => void;
}

/** Whether Souls can be drawn here. Ask first: it makes the sheet they are drawn on. */
export const supported: () => boolean;
export const mountHead: (
  design: SoulDesign,
  options?: { seed?: number; lids?: number }
) => Head;
export const mountFigure: (
  canvas: HTMLCanvasElement,
  design: SoulDesign,
  options?: { seed?: number }
) => Figure;

/** How much less is drawn where the computer can't keep up. */
export const pace: { readonly half: boolean; readonly quality: number };
export const spend: (milliseconds: number) => void;
export const afresh: () => void;
export const frame: (now: number) => void;
