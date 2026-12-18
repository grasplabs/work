import type { Anchor, Peak } from "./contract.ts";

const { sin, cos, exp, min, max, round } = Math;
const side = 545;
export const spacing = 1.1 / (side - 1);
export const stride = 7;

export interface Summit extends Anchor {
  z: number;
}

const clamp = (n: number) => min(1, max(0, n));

// Warp the watersheds before measuring distance. Narrow spurs share a
// broader base, so the passes stay low even between two large collections.
const sample = (peaks: Peak[], x: number, y: number) => {
  const a = x + 0.024 * sin(18 * y + 9 * x) + 0.009 * sin(41 * x - 26 * y);
  const b = y + 0.019 * cos(24 * x - 6 * y) + 0.008 * cos(35 * x + 29 * y);
  const coast =
    0.232 -
    x * x -
    y * y +
    0.022 * sin(14 * a + 7 * b) +
    0.02 * sin(17 * b - 10 * a) +
    0.012 * cos(24 * a + 6 * b) +
    0.006 * sin(41 * a - 26 * b);
  let nearest = 0;
  let strength = 0;
  let mass = 0;
  for (const [index, peak] of peaks.entries()) {
    const dx = a + 0.5 - peak.anchor.x;
    const dy = b + 0.5 - peak.anchor.y;
    const d =
      dx * dx * 54 + dy * dy * 46 + dx * dy * (index % 2 === 0 ? 50 : -48);
    const lift = peak.height * (0.54 * exp(-d * 0.68) + 0.46 * exp(-d * 3.1));
    mass += lift;
    if (lift > strength) {
      strength = lift;
      nearest = index;
    }
  }
  const ridge = 0.5 + 0.5 * cos(62 * a + 21 * b + 2 * sin(34 * b));
  const folds = 0.5 + 0.5 * cos(113 * b - 55 * a + 2 * cos(71 * a));
  const z =
    clamp(coast * 12) *
    (0.009 +
      0.013 * ridge +
      0.005 * folds +
      mass *
        (0.196 +
          0.045 * ridge +
          0.018 * folds +
          0.004 * sin(194 * a + 82 * b)));
  return { z, nearest, shore: clamp((coast + 0.027) * 16) };
};

// A single world-space lattice. Retain the back slopes for orbiting and
// index a coarser skin for the depth pass, so dots never show through hills.
export const surface = async (peaks: Peak[], signal: AbortSignal) => {
  const points = new Float32Array(side * side * stride);
  const dots = new Uint32Array(side * side);
  const step = 4;
  const skin = new Uint32Array(6 * ((side - 1) / step) ** 2);
  const labels = peaks.map(({ anchor }) => ({
    x: anchor.x - 0.5,
    y: anchor.y - 0.5,
    z: 0,
  }));
  let count = 0;
  let triangles = 0;
  const row = (j: number) => {
    const y = j * spacing - 0.55;
    for (let i = 0; i < side; i += 1) {
      const x = i * spacing - 0.55;
      const index = j * side + i;
      const offset = index * stride;
      const { z, nearest, shore } = sample(peaks, x, y);
      points[offset] = x;
      points[offset + 1] = y;
      points[offset + 2] = z;
      if (!shore) {
        continue;
      }
      dots[count] = index;
      count += 1;
      points[offset + 3] = shore;
      points[offset + 4] = nearest;
      points[offset + 5] = z - (points[offset - stride + 2] ?? z);
      points[offset + 6] = z - (points[offset - side * stride + 2] ?? z);
      const summit = labels[nearest];
      if (summit && z > summit.z) {
        labels[nearest] = { x, y, z };
      }
      if (i >= step && j >= step && i % step === 0 && j % step === 0) {
        const above = index - step * side;
        skin.set(
          [above - step, above, index, index, index - step, above - step],
          triangles
        );
        triangles += 6;
      }
    }
  };
  const prepare = async (start: number): Promise<void> => {
    const end = min(side, start + 48);
    for (let j = start; j < end; j += 1) {
      row(j);
    }
    if (end === side) {
      return;
    }
    if (
      typeof scheduler !== "undefined" &&
      typeof scheduler.yield === "function"
    ) {
      await scheduler.yield();
    }
    signal.throwIfAborted();
    await prepare(end);
  };
  await prepare(0);
  const elevation = (x: number, y: number) => {
    const cell =
      round((y + 0.55) / spacing) * side + round((x + 0.55) / spacing);
    return points[cell * stride + 2] ?? 0;
  };
  return {
    points,
    dots: dots.subarray(0, count),
    skin: skin.subarray(0, triangles),
    labels,
    elevation,
  };
};

export type Surface = Awaited<ReturnType<typeof surface>>;
