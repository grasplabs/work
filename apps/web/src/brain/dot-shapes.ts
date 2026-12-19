/**
 * The atlas brain's dots: the brain as a surface, written as a signed distance field, scanned
 * from every side and thinned to one dot per cell of the pitch, so the dots lie evenly however the
 * surface curves; then the spine the stem runs on into, and each dot's region. Pure numbers, no
 * DOM, made once and kept.
 */

/**
 * A vector's length. Math.hypot guards against overflow these sizes never reach, and is several
 * times slower: the brain's surface is sampled a few million times as it is made.
 */
const length3 = (x: number, y: number, z: number): number => {
  const squares = x * x + y * y + z * z;
  return Math.sqrt(squares);
};

/** An ellipsoid's distance, close enough to march by. */
const ellipsoid = (
  x: number,
  y: number,
  z: number,
  a: number,
  b: number,
  c: number
): number => {
  const k0 = length3(x / a, y / b, z / c);
  const k1 = length3(x / (a * a), y / (b * b), z / (c * c));
  return k1 === 0 ? -Math.min(a, b, c) : (k0 * (k0 - 1)) / k1;
};

const capsule = (
  x: number,
  y: number,
  z: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  r: number
): number => {
  const px = x - ax;
  const py = y - ay;
  const pz = z - az;
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const h = Math.min(
    Math.max((px * dx + py * dy + pz * dz) / (dx * dx + dy * dy + dz * dz), 0),
    1
  );
  return length3(px - dx * h, py - dy * h, pz - dz * h) - r;
};

/** A soft union: two surfaces blend where they meet, as skin does. */
const smin = (a: number, b: number, k: number): number => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - (h * h * k) / 4;
};

const smax = (a: number, b: number, k: number): number => -smin(-a, -b, k);

const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const x = Math.min(Math.max((value - edge0) / (edge1 - edge0), 0), 1);
  return x * x * (3 - 2 * x);
};

const roundBox = (
  x: number,
  y: number,
  z: number,
  hx: number,
  hy: number,
  hz: number,
  r: number
): number => {
  const qx = Math.abs(x) - hx + r;
  const qy = Math.abs(y) - hy + r;
  const qz = Math.abs(z) - hz + r;
  const outside = length3(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0));
  return outside + Math.min(Math.max(qx, qy, qz), 0) - r;
};

/** The brain's folds at a point on it: 0 in the bottom of a groove, up to 1 either way on the ridges between them. */
const brainFolds = (x: number, y: number, z: number): number =>
  Math.sin(x * 11 + Math.sin(z * 5) * 1.6) *
  Math.sin(z * 10 + Math.sin(y * 6) * 1.4) *
  Math.sin(y * 12 + x * 3);

/**
 * The brain, as a surface: two halves with the fissure between them and folds winding over them,
 * the cerebellum under the back and the stem below. Its front is towards +z.
 */
const brainField = (x: number, y: number, z: number): number => {
  let d = smin(
    ellipsoid(x + 0.34, y - 0.05, z, 0.6, 0.6, 0.88),
    ellipsoid(x - 0.34, y - 0.05, z, 0.6, 0.6, 0.88),
    0.1
  );
  // The fissure between the halves.
  d = smax(d, -roundBox(x, y - 0.55, z, 0.03, 0.5, 1.1, 0.02), 0.06);
  // The folds: ridges and grooves winding over the whole surface.
  d += 0.05 * Math.abs(brainFolds(x, y, z)) - 0.02;
  d = smin(d, ellipsoid(x, y + 0.48, z + 0.6, 0.42, 0.22, 0.26), 0.12);
  return smin(d, capsule(x, y, z, 0, -0.4, -0.22, 0, -0.95, -0.3, 0.13), 0.12);
};

const normalize = (
  x: number,
  y: number,
  z: number
): [number, number, number] => {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
};

/** The atlas's regions, in the order of `REGIONS` in brain-atlas.ts: frontal, parietal, temporal, occipital, cerebellum, stem. */
export const ATLAS_REGION_COUNT = 6;

/** The spacing of the dots all over the atlas brain, in the units its surface is written in (it spans about -1 to 1). */
export const CLOUD_PITCH = 0.028;

/** The spine prints finer than the brain, so each vertebra has a shape of its own. */
export const SPINE_PITCH = 0.021;

/**
 * The brain as a whole surface, to turn in 3D: dots all over it, both halves, the cerebellum and
 * the stem, and the spine the stem runs on into, each with its outward normal (for its shading as
 * it turns) and its region.
 */
interface BrainCloud {
  count: number;
  /** How many of the dots are the brain itself; the ones after them are its spine, which belongs to the stem's region. */
  body: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  nx: Float32Array;
  ny: Float32Array;
  nz: Float32Array;
  region: Uint8Array;
}

type CloudDot = [number, number, number, number, number, number];

/** The stem's region, which the spine is part of. */
const STEM = 5;

/**
 * The spine: the stem runs on down as a column of vertebrae, each a rounded body drawn in at the
 * disc between two, with a spinous process behind and a transverse one on either side. Its line
 * bows a little, back and then forward, as a neck and a back do. It is long enough to leave the
 * bottom of any view, and thins to a point at its end.
 */
const SPINE = {
  /** Where the stem's capsule ends and the spine takes over. */
  x: 0,
  y: -0.95,
  z: -0.3,
  length: 2.7,
  radius: 0.1,
  /** From one disc to the next. */
  vertebra: 0.152,
  /** How far its line bows either way, and over what depth it swings from back to forward. */
  bow: 0.085,
  swing: 1.5,
  /** How far a process stands out behind and to each side. */
  spinous: 0.1,
  transverse: 0.06,
};

const cross = (
  a: readonly [number, number, number],
  b: readonly [number, number, number]
): [number, number, number] => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** How far behind the stem's end the spine's middle is at a depth below it, and how fast that changes. */
const spineBow = (depth: number): [number, number] => {
  const turn = (Math.PI * depth) / SPINE.swing;
  return [
    SPINE.bow * Math.sin(turn),
    ((SPINE.bow * Math.PI) / SPINE.swing) * Math.cos(turn),
  ];
};

/** The spine's radius at a depth and an angle round it: 0 at its side, a quarter turn at its back. */
const spineRadius = (depth: number, angle: number): number => {
  const along = depth / SPINE.vertebra + 0.5;
  const swell = Math.sin(Math.PI * (along - Math.floor(along)));
  const back = Math.max(Math.sin(angle), 0);
  const side = Math.abs(Math.cos(angle));
  const radius =
    SPINE.radius * (0.6 + 0.4 * Math.sqrt(swell)) +
    swell *
      swell *
      (SPINE.spinous * back ** 10 + SPINE.transverse * side ** 12);
  // It thins to a point over its last stretch.
  return radius * smoothstep(0, 0.6, SPINE.length - depth);
};

/** A point on the spine's surface. A ring stands square on its line, and a process slants down as it stands out. */
const spinePoint = (depth: number, angle: number): [number, number, number] => {
  const [behind, slope] = spineBow(depth);
  const length = Math.hypot(1, slope);
  const radius = spineRadius(depth, angle);
  const out = Math.sin(angle) * radius;
  const drop = Math.max(radius - SPINE.radius, 0) * 0.7;
  return [
    SPINE.x + Math.cos(angle) * radius,
    SPINE.y - depth - drop + (out * slope) / length,
    SPINE.z - behind - out / length,
  ];
};

/** Whether a point of the brain lies inside the spine, where the stem's end and the first vertebra meet. */
const inSpine = (x: number, y: number, z: number): boolean => {
  const depth = SPINE.y - y;
  if (depth < 0.03 || depth > SPINE.length) {
    return false;
  }
  const back = SPINE.z - spineBow(depth)[0] - z;
  return (
    Math.hypot(x - SPINE.x, back) <
    spineRadius(depth, Math.atan2(back, x - SPINE.x)) - 0.004
  );
};

/** One ring of the spine's dots at a depth, a dot every pitch round it, however far its processes stand out. */
const spineRing = (ring: number, depth: number): CloudDot[] => {
  const samples = 144;
  const e = 0.004;
  // The ring as a line, to step along it evenly.
  const reached = [0];
  let before = spinePoint(depth, 0);
  for (let at = 1; at <= samples; at += 1) {
    const here = spinePoint(depth, (at / samples) * Math.PI * 2);
    reached.push(
      (reached[at - 1] ?? 0) +
        Math.hypot(
          here[0] - before[0],
          here[1] - before[1],
          here[2] - before[2]
        )
    );
    before = here;
  }
  const round = reached[samples] ?? 0;
  const many = Math.round(round / SPINE_PITCH);
  if (many < 3) {
    return [];
  }
  const dots: CloudDot[] = [];
  let at = 1;
  for (let dot = 0; dot < many; dot += 1) {
    // Every other ring starts half a step on, so the dots lie as on the brain rather than in columns.
    const target = ((dot + (ring % 2) * 0.5) / many) * round;
    while (at < samples && (reached[at] ?? 0) < target) {
      at += 1;
    }
    const from = reached[at - 1] ?? 0;
    const angle =
      ((at - 1 + (target - from) / Math.max((reached[at] ?? 0) - from, 1e-9)) /
        samples) *
      Math.PI *
      2;
    const [x, y, z] = spinePoint(depth, angle);
    // Inside the stem's end, the stem shows instead.
    if (brainField(x, y, z) < 0.004) {
      continue;
    }
    const round1 = spinePoint(depth, angle + e);
    const round0 = spinePoint(depth, angle - e);
    const down1 = spinePoint(depth + e, angle);
    const down0 = spinePoint(depth - e, angle);
    const normal = normalize(
      ...cross(
        [down1[0] - down0[0], down1[1] - down0[1], down1[2] - down0[2]],
        [round1[0] - round0[0], round1[1] - round0[1], round1[2] - round0[2]]
      )
    );
    dots.push([x, y, z, ...normal]);
  }
  return dots;
};

/**
 * Which region a point of the brain is in, where it sits on the unturned figure: the stem around its
 * capsule, the cerebellum in its bulge under the back, then the front third (frontal), the back
 * (occipital), the low sides (temporal), and the top between them (parietal).
 */
const atlasRegion = (x: number, y: number, z: number): number => {
  // The stem: near the line from under the middle down and back.
  const t = Math.min(Math.max((-0.4 - y) / 0.55, 0), 1);
  const stem = Math.hypot(x, y - (-0.4 - 0.55 * t), z - (-0.22 - 0.08 * t));
  if (y < -0.36 && stem < 0.24) {
    return 5;
  }
  if (
    (x / 0.56) ** 2 + ((y + 0.48) / 0.32) ** 2 + ((z + 0.6) / 0.38) ** 2 <
    1
  ) {
    return 4;
  }
  if (z > 0.3) {
    return 0;
  }
  if (z < -0.42) {
    return 3;
  }
  if (y < -0.1) {
    return 2;
  }
  return 1;
};

/** Where a ray, marching in from 1.5 along `d` through the point (a, b) on the plane of `u` and `v`, meets the brain. */
const brainHit = (
  d: [number, number, number],
  u: [number, number, number],
  v: [number, number, number],
  a: number,
  b: number
): [number, number, number] | null => {
  const e = 0.0015;
  let t = 0;
  for (let march = 0; march < 80 && t < 3; march += 1) {
    const px = u[0] * a + v[0] * b + d[0] * (1.5 - t);
    const py = u[1] * a + v[1] * b + d[1] * (1.5 - t);
    const pz = u[2] * a + v[2] * b + d[2] * (1.5 - t);
    const distance = brainField(px, py, pz);
    if (distance < e) {
      return [px, py, pz];
    }
    t += Math.max(distance * 0.55, e);
  }
  return null;
};

/**
 * The brain's own surface, scanned from every side and thinned to one dot per cell of the pitch
 * into `kept`, a row of the scan at each step (cloudSteps).
 */
const surfaceRows = function* surfaceRows(
  kept: Map<string, CloudDot>
): Generator<void> {
  const directions = 18;
  const e = 0.0015;
  const reach = 1.35;
  for (let at = 0; at < directions; at += 1) {
    // A direction on the sphere, spread by the golden angle.
    const dy = 1 - (2 * (at + 0.5)) / directions;
    const ring = Math.sqrt(1 - dy * dy);
    const angle = at * 2.399963;
    const d: [number, number, number] = [
      Math.cos(angle) * ring,
      dy,
      Math.sin(angle) * ring,
    ];
    const u = normalize(
      ...(Math.abs(d[1]) > 0.9 ? cross(d, [1, 0, 0]) : cross(d, [0, 1, 0]))
    );
    const v = cross(d, u);
    for (let a = -reach; a <= reach; a += CLOUD_PITCH) {
      for (let b = -reach; b <= reach; b += CLOUD_PITCH) {
        const hit = brainHit(d, u, v, a, b);
        if (!hit) {
          continue;
        }
        const [px, py, pz] = hit;
        const key = `${Math.floor(px / CLOUD_PITCH)},${Math.floor(py / CLOUD_PITCH)},${Math.floor(pz / CLOUD_PITCH)}`;
        if (!kept.has(key)) {
          const [nx, ny, nz] = normalize(
            brainField(px + e, py, pz) - brainField(px - e, py, pz),
            brainField(px, py + e, pz) - brainField(px, py - e, pz),
            brainField(px, py, pz + e) - brainField(px, py, pz - e)
          );
          kept.set(key, [px, py, pz, nx, ny, nz]);
        }
      }
      yield;
    }
  }
};

let cloud: BrainCloud | null = null;

/** Dots the cloud is given between yields as it is filled: each finds its region, the slow part. */
const regionsPerStep = 64;

/**
 * The cloud, a step at a time: the surface scanned a row at each step, the spine a ring at each,
 * then the dots placed and given their regions a few at each, so it can be made between other
 * work (brainCloudReady).
 * @yields {void} Between steps; returns the cloud once made.
 */
const cloudSteps = function* cloudSteps(): Generator<void, BrainCloud> {
  const kept = new Map<string, CloudDot>();
  yield* surfaceRows(kept);
  // The stem's rounded end makes way for the spine that leaves it.
  const points = [...kept.values()].filter(([x, y, z]) => !inSpine(x, y, z));
  const body = points.length;
  // The spine down from it, a ring at each step.
  const row = SPINE_PITCH * 0.9;
  for (let ring = 0; ring * row < SPINE.length; ring += 1) {
    points.push(...spineRing(ring, ring * row));
    yield;
  }
  const count = points.length;
  const made: BrainCloud = {
    count,
    body,
    x: new Float32Array(count),
    y: new Float32Array(count),
    z: new Float32Array(count),
    nx: new Float32Array(count),
    ny: new Float32Array(count),
    nz: new Float32Array(count),
    region: new Uint8Array(count),
  };
  for (const [index, [x, y, z, nx, ny, nz]] of points.entries()) {
    made.x[index] = x;
    made.y[index] = y;
    made.z[index] = z;
    made.nx[index] = nx;
    made.ny[index] = ny;
    made.nz[index] = nz;
    made.region[index] = index < body ? atlasRegion(x, y, z) : STEM;
    if (index % regionsPerStep === regionsPerStep - 1) {
      yield;
    }
  }
  return made;
};

/**
 * The atlas brain, sampled once and kept: the surface scanned from directions spread evenly
 * around it, as a depth camera walked around it would, and thinned to one dot per cell of the
 * pitch, so the dots lie evenly however the surface curves. Made here and now when
 * brainCloudReady hasn't made it yet.
 */
export const brainCloud = (): BrainCloud => {
  if (cloud) {
    return cloud;
  }
  const steps = cloudSteps();
  let step = steps.next();
  while (step.done !== true) {
    step = steps.next();
  }
  cloud = step.value;
  return cloud;
};

/** How long a slice of brainCloudReady's scan runs before it gives the page its turn, in ms. */
const scanSliceMs = 4;

/**
 * Runs `next` once the page has had its turn: a message, not a timer, which browsers hold back
 * to 4 ms once timers nest, and so would leave the page idle as long as the scan runs.
 */
const afterPageTurn = (next: () => void): void => {
  const channel = new MessageChannel();
  channel.port1.addEventListener(
    "message",
    () => {
      channel.port1.close();
      next();
    },
    { once: true }
  );
  channel.port1.start();
  channel.port2.postMessage(null);
};

let cloudMade: PromiseWithResolvers<BrainCloud> | undefined;

/**
 * The atlas brain, made a few milliseconds at a time between the page's own work: made at once,
 * it held the page still for a second as the Brain opened. The shell starts it once it stands,
 * and the Brain's atlas waits for it.
 */
export const brainCloudReady = async (): Promise<BrainCloud> => {
  if (cloud) {
    return cloud;
  }
  if (cloudMade === undefined) {
    const made = Promise.withResolvers<BrainCloud>();
    cloudMade = made;
    const steps = cloudSteps();
    const slice = (): void => {
      // Made at once meanwhile, by a page that couldn't wait.
      if (cloud) {
        made.resolve(cloud);
        return;
      }
      try {
        const until = performance.now() + scanSliceMs;
        while (performance.now() < until) {
          const step = steps.next();
          if (step.done === true) {
            cloud = step.value;
            made.resolve(cloud);
            return;
          }
        }
      } catch (error) {
        // Asked again, it starts over.
        cloudMade = undefined;
        made.reject(error);
        return;
      }
      afterPageTurn(slice);
    };
    afterPageTurn(slice);
  }
  return await cloudMade.promise;
};
