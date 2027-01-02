import type { Soul } from "./film/soul.d.ts";

/** A Soul as the brush takes it. */
export interface Picture {
  floor?: boolean;
}

/** What paints, handed to whoever has its turn. */
export interface Brush {
  readonly painter: { gl: WebGL2RenderingContext };
  /** What a Soul has of its own on the graphics card. */
  card: (soul: Soul) => unknown;
  /** Paints several in one picture on `out`. `edge`: over how many pixels it runs out at the sides, the top and the bottom. */
  lay: (
    out: HTMLCanvasElement,
    pictures: readonly Picture[],
    how: object & {
      edge: readonly [number, number, number];
      moments: number;
      smear: number;
      then: () => void;
    }
  ) => void;
  /** How long the shutter stays open now, and at how many moments of that they are painted. */
  shutter: () => { moments: number; smear: number };
  /** Paints one as it stands now, on `out`. `unit`: how many pixels one of the stage's units is. `floor`: its shadow and its light lie on that. `reach`: a share of the usual glow. `sides`: over which share of the picture its light runs out at the sides. */
  paint: (
    out: HTMLCanvasElement,
    soul: Soul,
    how: {
      width: number;
      height: number;
      unit: number;
      night: number;
      floor: boolean;
      reach: number;
      sides: number;
    }
  ) => void;
}

/** A place at the page's one painter. */
export interface Seat {
  /** How many pictures there were. */
  painted: number;
  /** How wide its host is. */
  readonly wide: number;
  /** Something of it can be seen. */
  readonly live: boolean;
  ask: () => void;
  leave: (soul?: Soul) => void;
  drop: (soul: Soul) => void;
}

export function takePlace(wants: {
  /** Seen for as long as that is; without it, always. */
  host?: Element;
  /** Whom it shows, by their names in the engine. */
  names: () => readonly string[];
  paint: (brush: Brush) => void;
  /** It never waits its turn. */
  first?: boolean;
  /** It is in the middle of something that must not stutter. */
  busy?: () => boolean;
  /** Makes what it needs, just before its first picture. */
  wake?: () => void;
  /** Its host has another size, or came into view. */
  sized?: () => void;
  shown?: () => void;
  /** Far out of sight, it is let go of. */
  rest?: () => void;
  /** It can't be painted here. */
  failed?: () => void;
}): Seat;
/** Makes somebody ready ahead of time, in quiet slices; done once that is so. */
export function warm(name: string): Promise<void>;
/** Whether this browser can paint at all. */
export function supported(): boolean;
/** How finely all but a stage are painted, where the computer can't keep up: 1 or less. */
export function fine(): number;
/** Something else takes its time in this frame: nobody is to conclude from it that the computer is slow. */
export function excuse(): void;
