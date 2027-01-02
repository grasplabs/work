import type { Camera } from "../frame.d.ts";

/** What a Soul can feel. */
export type Feeling =
  | "angry"
  | "calm"
  | "curious"
  | "happy"
  | "proud"
  | "sad"
  | "shy"
  | "surprised"
  | "unsure";

/** How it aims to stand: each part of it by name (film/poses.js). */
export type Pose = Record<string, number>;

/** Who does it, this time. */
export interface Doer {
  /** Which way, thrown anew each time. */
  side: -1 | 1;
  /** Has `run` happen once, so many seconds in. */
  at: (seconds: number, run: () => void) => void;
  blink: () => void;
}
/** Something it does: `run` changes the pose it aims for, `t` seconds in. */
export type Run = (t: number, pose: Pose, me: Doer) => void;

/** Where a camera looks, and how near it is. */
export interface Shot {
  zoom?: number;
  at?: readonly number[];
}

/** A whole performance, such as how one comes in. */
export interface Take {
  long: number;
  named: number;
  feelings: readonly (readonly [at: number, name: Feeling, much?: number])[];
  blinks: readonly number[];
  camera?: (t: number) => Shot;
  run: Run;
}

/** How it stands now, for the brush. */
export interface Stance {
  /** 1 on a dark page, 0 on a light one. */
  night?: number;
  /** Of itself it only moves its head. */
  polite?: boolean;
  /** Where it is. */
  at: readonly number[];
  /** How far it leans, aside and forward. */
  bend: readonly number[];
  /** How much its head is all there is of it, from 0 to 1. */
  only: number;
  face: { gazeX: number; gazeY: number; L: { open: number } };
  head: { yaw: number; pitch: number };
  /** `skin`: how far its last change of colour has come. */
  turning: { skin: number };
}

export interface Soul {
  readonly name: string;
  readonly rig: {
    readonly next: { readonly name: string } | null;
    readonly now: {
      readonly size: number;
      readonly hover: number;
      readonly seat: readonly [number, number, number];
      readonly half: readonly [number, number, number];
    };
  };
  /** How far the shape and colour it turns into have come over it. */
  readonly front: number;
  /** What the last measure worked out for the graphics card. */
  readonly out: {
    readonly head: readonly number[];
    readonly numbers: Float32Array;
  } | null;
  /** What it does by itself or was asked, the last of it last. */
  readonly acting: readonly string[];
  readonly feeling: Feeling;
  /** How far a performance has come, from 0 to 1; null while there is none. */
  readonly playing: number | null;
  readonly stance: Stance;
  /** `quiet`: without the feeling that goes with it. */
  do: (
    what: string,
    how?: { hand?: "L" | "R"; run?: Run; quiet?: boolean }
  ) => void;
  /** Feels that from now on. `quiet`: it only colours it, without what it does as it comes. */
  feel: (to: Feeling, much?: number, how?: { quiet?: boolean }) => void;
  /** Is so at once, until it is said again. `only`: 1, its head is all there is of it. */
  put: (how: { only: 0 | 1 }) => void;
  /** Turns to someone: across and up, from -1 to 1, and how much that matters. */
  look: (x: number, y: number, on: number) => void;
  /** `f` is added to how it stands, until null. */
  lead: (f: ((t: number, pose: Pose, dt: number) => void) | null) => void;
  play: (take: Take) => void;
  /** Breaks its performance off, and comes down softly. */
  stop: () => void;
  /** Turns into another. Whether it does: not while it is still turning into somebody else. */
  become: (name: string) => boolean;
  /** Whom it is turning into. */
  readonly becoming: string | null;
  /** Lets `dt` seconds go by, seen by `camera` on so many pixels. */
  step: (dt: number, camera: Camera, screen: readonly number[]) => void;
}

/** Two with another seed never move alike. */
export function createSoul(name: string, how?: { seed?: number }): Soul;
