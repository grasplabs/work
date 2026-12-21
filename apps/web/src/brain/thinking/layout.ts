import type { NoteKind } from "../brain.ts";

// A shape of Grasp's thinking laid out in a room of pixels (grasplabs/
// prototype `lib/thinking-layout.ts`): its neurons, its nerves and its
// threads, and the measures every shape keeps to, so the line, the names
// and the nerves sit the same in each. The chat's card draws it
// (chat/thinking-card.tsx).

/** The room a shape's neurons have on screen, in pixels. */
export interface MapRoom {
  width: number;
  height: number;
}

/** How a neuron shows what it stands for: known, still waiting, or an open question. */
export type NeuronState = "known" | "waiting" | "open";

/** Where the light comes from, as seen: above and to the left, in front. Every neuron is shaded by it. */
export const LIGHT: readonly [number, number, number] = (() => {
  const length = Math.hypot(-0.45, 0.6, 0.66);
  return [-0.45 / length, 0.6 / length, 0.66 / length] as const;
})();

/** A neuron of the shape: a team, something said, or a workflow. */
export interface ThinkingNeuron {
  /** Its note's id. */
  id: string;
  kind: NoteKind | "cluster";
  /** Its note's title, as short as it reads. */
  label: string;
  state: NeuronState;
  /** For an open question: the neuron it sits against. */
  beside?: number;
  /** Its soma's radius, in pixels. */
  r: number;
  /** Where it sits, in pixels from the middle of the room: x to the right, y up. */
  x: number;
  y: number;
  /** Named only when pointed at: what was said, as a bead on the nerve. */
  quiet?: boolean;
  /** Its dendrites stand over it only, so its name stands clear under it. */
  crown?: boolean;
  /** No dendrites: a bead on a nerve. */
  bare?: boolean;
  /** For a workflow once Grasp has weighed it: its hours a week, said under its name; null while they are not known. */
  hours?: number | null;
}

/** A nerve of the shape: between two of its neurons, by their place, sagging by this share of its length. */
export interface ThinkingNerve {
  from: number;
  to: number;
  bow: number;
}

/** The shape laid out in a room of pixels. */
export interface ThinkingMap {
  neurons: ThinkingNeuron[];
  nerves: ThinkingNerve[];
  /** How wide a name under a neuron may be, and whether names are set a size smaller. */
  names: { width: number; small: boolean };
}

/** The line near the top: how far down its middle is, how high it is, and the room under it. */
export const CAPTION = { down: 54, high: 42, under: 20 };
/** A team's soma: the smallest and the largest, its share of the room's smaller side, and how far up its dendrites reach, in its radius. */
export const TEAM_R = { least: 10, most: 24, share: 0.034, reach: 2.6 };
/** A name under a soma: a line, set normally and a size smaller; the gap over it and the air under it. */
export const NAME = { line: 17.5, small: 15, gap: 7, air: 10 };
/** The ring of teams: the room kept beside it for a name, and the widest and highest it gets. */
export const RING = { name: 64, wide: 380, high: 250 };
/** How far the nerve sags, as a share of its length. */
export const SAG = 0.14;
/** How far under the line the teams that said the same stand, past their dendrites. */
export const PAIR_UNDER = 28;
/** A phone's room: narrower than this, the way back takes this much of its foot; names a size smaller under this width. */
export const PHONE = { width: 640, foot: 44, small: 600 };
