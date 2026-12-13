// The stuff every figure's bodies are made of (body.ts and figures.ts): the clamp, hash and noise
// they share, what a cell sees of a body (a Hit), a lit sphere, and the round tube, tilted circle
// and segment the later shapes are drawn from. Pure numbers: no DOM here.

export const TAU = Math.PI * 2;
export const clamp = (value: number, low = 0, high = 1) =>
  Math.min(high, Math.max(low, value));

/** A steady hash, 0 to 1. */
export const hash = (a: number, b: number): number => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43_758.5453;
  return s - Math.floor(s);
};

/** The value noise's lattice: steady values read by table, no sine per frame. */
const LATTICE = 256;
const lattice = (() => {
  const values = new Float32Array(LATTICE * LATTICE);
  for (let index = 0; index < values.length; index += 1) {
    values[index] = hash(index % LATTICE, Math.floor(index / LATTICE));
  }
  return values;
})();
const wrapped = (value: number) => ((value % LATTICE) + LATTICE) % LATTICE;

/** Value noise, 0 to 1. */
export const noise = (x: number, y: number): number => {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = lattice[wrapped(iy) * LATTICE + wrapped(ix)] ?? 0;
  const b = lattice[wrapped(iy) * LATTICE + wrapped(ix + 1)] ?? 0;
  const c = lattice[wrapped(iy + 1) * LATTICE + wrapped(ix)] ?? 0;
  const d = lattice[wrapped(iy + 1) * LATTICE + wrapped(ix + 1)] ?? 0;
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
};

/**
 * How an alive orb's surface moves, each its own and all inside the orb's edge, which never
 * changes: `silk` turns round it as Stephen's does, `meridian` rolls from pole to pole, `tide`
 * draws slow bands across it on a slant, `ripple` sends rings out from its middle, `drift` lets
 * two waves cross on a slant, `aurora` sways bands along its width, `swirl` turns arms round its
 * middle, and `dune` moves ridges round it.
 */
export const orbMotions = [
  "silk",
  "meridian",
  "tide",
  "ripple",
  "drift",
  "aurora",
  "swirl",
  "dune",
] as const;
export type OrbMotion = (typeof orbMotions)[number];

/** A lit sphere: centre, depth and radius. */
export interface Sphere {
  kind: "sphere";
  x: number;
  y: number;
  z: number;
  r: number;
  /** Silk drifting over it: Stephen's own. */
  silk: boolean;
  /** How far its silk has turned round it, an angle; left out, the silk only drifts. */
  spin?: number;
  /** How its silk moves as it turns (`spin`); left out, `silk`. */
  motion?: OrbMotion;
}

/** A soft wave, 0 to 1, from an angle. */
const wave = (angle: number) => 0.5 + 0.5 * Math.sin(angle);

/** Silk, read across at `across`: Stephen's own, drifting as it turns. */
const silkGrain = (across: number, dy: number, seconds: number): number => {
  const warp = noise(across * 1.4 + 7, dy * 2.2 + seconds * 0.03);
  return noise(
    across * 1.3 + seconds * 0.06 + warp * 1.3 + 40,
    dy * 4.2 + warp * 1.6 + 40
  );
};

/** Where a cell is on a turning orb: its place, its longitude and latitude, and how far it turned. */
interface Surface {
  dx: number;
  dy: number;
  lon: number;
  lat: number;
  spin: number;
  seconds: number;
  /** A little noise, so a pattern reads as stuff, not lines. */
  stuff: number;
}

const surface: Surface = {
  dx: 0,
  dy: 0,
  lon: 0,
  lat: 0,
  spin: 0,
  seconds: 0,
  stuff: 0.5,
};

/** Each motion's grain on a turning orb's surface, 0 to 1. */
const grains: Record<OrbMotion, (at: Surface) => number> = {
  silk: ({ lon, dy, spin, seconds }) => silkGrain(lon + spin, dy, seconds),
  meridian: ({ dx, dy, lat, spin }) => {
    const down = lat * 1.4 + spin;
    const warp = noise(dx * 1.8 + 3, down * 1.2 + dy);
    return noise(dx * 3.6 + warp * 1.4 + 20, down * 1.4 + warp * 1.1 + 20);
  },
  tide: ({ lon, lat, spin, stuff }) =>
    0.6 * wave((lon + lat) * 2.9 - spin * 2.2 + stuff * 2) + 0.4 * stuff,
  ripple: ({ dx, dy, spin, stuff }) =>
    0.65 * wave(Math.hypot(dx, dy) * 11 - spin * 3 + stuff * 1.6) +
    0.35 * stuff,
  drift: ({ lon, lat, spin, stuff }) =>
    0.38 * wave(lon * 3 - lat * 2.2 + spin * 1.6) +
    0.32 * wave(lon * 1.7 + lat * 3.1 - spin * 1.1 + 1.3) +
    0.3 * stuff,
  aurora: ({ lon, lat, spin, stuff }) =>
    0.62 *
      wave((lat + Math.sin(lon * 2 + spin * 1.4) * 0.45) * 7 + stuff * 1.2) +
    0.38 * stuff,
  swirl: ({ dx, dy, spin, stuff }) =>
    0.6 * wave(Math.atan2(dy, dx) * 3 + Math.hypot(dx, dy) * 5 - spin * 2) +
    0.4 * stuff,
  dune: ({ lon, lat, spin }) =>
    0.95 -
    Math.abs(noise((lon + spin) * 1.5 + 60, lat * 3.2 + 60) * 2 - 1) * 0.9,
};

/**
 * The grain of a turning orb's surface at (dx, dy), its own unit, `nz` toward you, turned `spin`,
 * in its `motion`. Read by longitude and latitude, a pattern goes round the sphere, never across it.
 */
const movingGrain = (
  motion: OrbMotion,
  dx: number,
  dy: number,
  nz: number,
  spin: number,
  seconds: number
): number => {
  // One surface for every cell, filled in place: this runs for each cell of each frame.
  surface.dx = dx;
  surface.dy = dy;
  surface.lon = Math.atan2(dx, nz);
  surface.lat = Math.atan2(dy, Math.hypot(dx, nz));
  surface.spin = spin;
  surface.seconds = seconds;
  surface.stuff = noise(
    surface.lon * 1.6 + 11,
    surface.lat * 2.4 + seconds * 0.04
  );
  return grains[motion](surface);
};

/**
 * Any other body: what a cell sees of it, worked out by its own drawing (below). Past `reach`
 * outside its edge the cell can't be covered by it, so only the edge matters: `missed`.
 */
export interface Drawn {
  kind: "drawn";
  hit: (x: number, y: number, reach: number) => Hit;
  /** Its edge is no smooth distance (a tilted circle's jumps at its middle): body.ts never skips a tile on its middle's word. */
  rough?: boolean;
}

/** What a cell sees of one part: how far inside its edge, its depth, and its surface. */
export interface Hit {
  /** Signed distance to the edge, in figure units: below 0 inside. */
  edge: number;
  depth: number;
  nx: number;
  ny: number;
  nz: number;
  /** A drifting texture on the surface, 0 to 1, 0.5 for none. */
  grain: number;
  /** How much of the light it takes, 1 when left out: below 1 a darker stuff, above a glowing one. */
  tone?: number;
  /** Fills in its normal and tone, left out until the cell shows it: only its edge and depth come first. */
  surface?: () => void;
}

/** Too far outside a part for it to matter to the cell. */
export const missed = (edge: number): Hit => ({
  edge,
  depth: -9,
  nx: 0,
  ny: 0,
  nz: 1,
  grain: 0.5,
});

export const sphereHit = (
  part: Sphere,
  x: number,
  y: number,
  seconds: number,
  reach: number
): Hit => {
  const dx = (x - part.x) / part.r;
  const dy = (y - part.y) / part.r;
  const q = dx * dx + dy * dy;
  const edge = (Math.sqrt(q) - 1) * part.r;
  if (q >= 1.2 || edge > reach) {
    return missed(edge);
  }
  const nz = Math.sqrt(1 - Math.min(q, 0.999));
  let grain = 0.5;
  if (part.silk) {
    // Turning, its silk is read by longitude, so it goes round the sphere instead of sliding across it.
    grain =
      part.spin === undefined
        ? silkGrain(dx, dy, seconds)
        : movingGrain(part.motion ?? "silk", dx, dy, nz, part.spin, seconds);
  }
  return { edge, depth: part.z + nz * part.r, nx: dx, ny: dy, nz, grain };
};

/**
 * A round tube along a curve, from a signed distance `d` to its middle line and the way out from
 * it (gx, gy): its cross-section a half circle of radius `a`, so it is lit as a solid rod.
 */
export const tube = (
  d: number,
  gx: number,
  gy: number,
  a: number,
  depth: number,
  reach: number,
  grain = 0.5
): Hit => {
  const edge = Math.abs(d) - a;
  if (edge > reach) {
    return missed(edge);
  }
  const across = clamp(d / a, -1, 1);
  const length = Math.hypot(gx, gy) || 1;
  return {
    edge,
    depth: depth + Math.sqrt(1 - across * across) * a,
    nx: (gx / length) * across,
    ny: (gy / length) * across,
    nz: Math.sqrt(1 - Math.min(0.999, across * across)),
    grain,
  };
};

/** A tilted circle of radius `big` as it looks on screen: the signed distance to it, and the way out. */
export const ellipseAt = (
  x: number,
  y: number,
  big: number,
  tilt: number,
  turn: number
) => {
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  const u = x * cos + y * sin;
  const squash = Math.cos(tilt);
  const v = -x * sin + y * cos;
  const radius = Math.hypot(u, v / squash) || 1e-6;
  // The gradient of `radius` on screen, so the distance is near true all round.
  const gu = u / radius;
  const gv = v / (squash * squash * radius);
  const steep = Math.hypot(gu, gv) || 1;
  return {
    d: (radius - big) / steep,
    gx: gu * cos - gv * sin,
    gy: gu * sin + gv * cos,
    // Its near half (below, as it tips toward you) passes in front.
    near: (-v / squash / big) * Math.sin(tilt) * big,
  };
};

/** The nearest point of a segment, and how far along it (0 to 1). */
export const onSegment = (
  x: number,
  y: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
) => {
  const dx = bx - ax;
  const dy = by - ay;
  const along = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy));
  const px = ax + dx * along;
  const py = ay + dy * along;
  return { along, ox: x - px, oy: y - py, d: Math.hypot(x - px, y - py) };
};
