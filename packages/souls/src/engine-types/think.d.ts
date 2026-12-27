/** Its head by itself, on the canvases handed in, each 2.5 times as wide as the head is large. */
export interface Thinking {
  outputs: { canvas: HTMLCanvasElement; size: number }[];
  /** `box`: there once it has been painted. */
  src: { box?: number[] };
  readonly act: string | null;
  /** It faces front and nothing of it moves. */
  readonly front: boolean;
  do: (act: "dots" | "notice") => void;
  /** Starts nothing new for so many seconds. */
  quiet: (seconds: number) => void;
  live: (on: boolean) => void;
  step: (seconds: number) => void;
  draw: () => void;
  stop: () => void;
}

export function mountThinking(
  design: { soul: string; palette: readonly string[] },
  how: {
    seed: number;
    /** It starts facing front, and holds still until `live(true)`. */
    front: true;
    /** How far open its eyes are, 0 to 1. */
    lids: number;
    /** They don't grow when it notices something. */
    eyes: false;
    outputs: Thinking["outputs"];
  }
): Thinking;
