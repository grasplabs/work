import { stageBeats } from "./stage-beats.ts";

// The path the connector marks take round the Orb on the New agent stage:
// a slow ring seen a little from above, so a mark passes in front of the
// Orb and comes back behind it. They burst out of the Orb one after the
// other, and are drawn back into it as the step leaves.

const tau = Math.PI * 2;

/** One turn round the Orb, in seconds: slow enough to read every mark. */
const turnSeconds = 36;

/** The ring's half width and half height, in px, and how far it leans. */
const ring = { x: 148, y: 60, lean: 0.12 };

/**
 * Seconds one mark takes to fly out, the next one's head start, and all to
 * go back in: with the words of their step, the last of five landing as the
 * words have risen.
 */
const arrive = stageBeats.arrive / 1000;
const out = { each: arrive * 0.75, apart: arrive / 16 };
const backIn = stageBeats.leave / 1000;

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** Out past its place and back: the small overshoot of something let go. */
const spring = (f: number) => 1 + 2.4 * (f - 1) ** 3 + 1.4 * (f - 1) ** 2;

/** How far out mark `index` is, 0 in the Orb to 1 on the ring (a little over as it lands). */
export const spreadOf = (
  index: number,
  sinceOut: number,
  sinceIn: number
): number => {
  const flown = spring(clamp((sinceOut - index * out.apart) / out.each));
  return flown * (1 - clamp(sinceIn / backIn) ** 2);
};

/** Where a mark is, from the Orb's middle, and how near it looks. */
export interface OrbitPlace {
  x: number;
  y: number;
  scale: number;
  opacity: number;
  /** Whether it passes before the Orb rather than behind it. */
  front: boolean;
}

/** Mark `index` of `count`, `seconds` into the turn, `spread` of the way out. */
export const orbitPlace = (
  index: number,
  count: number,
  seconds: number,
  spread: number
): OrbitPlace => {
  const angle = tau * (index / count + seconds / turnSeconds) - tau / 4;
  const near = Math.sin(angle);
  const across = Math.cos(angle) * ring.x;
  return {
    x: across * spread,
    y: (near * ring.y - across * ring.lean) * spread,
    scale: (0.9 + 0.12 * near) * (0.3 + 0.7 * spread),
    opacity: clamp(spread * 1.6),
    front: near > 0,
  };
};
