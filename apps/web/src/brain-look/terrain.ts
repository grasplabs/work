import { conflicts, facts, gaps, topics, workers } from "./fixtures.ts";
import type { Fact, Gap, Topic } from "./fixtures.ts";

// The land of `/brain-look`'s landscape, in numbers and without a canvas:
// how high a topic's hill stands on a day, how deep a gap's hollow lies,
// the grid of dots they are printed on, and where a point of it falls on
// screen. The drawing is landscape-engine.ts.
//
// A hill is as high as what Grasp knew on that day, each fact counting a
// little less as it ages. A hollow is a question no one had answered yet.
// The same facts as the topic's tray, so the two never disagree.

/** How far back the landscape goes, in days. */
export const span = 30;

/** What the landscape is read by: each shapes the land anew from what it is about. */
export type Lens =
  | "all"
  | "company"
  | "you"
  | "gaps"
  | "contested"
  | "teammates";

const clamp = (value: number, low: number, high: number): number =>
  Math.min(Math.max(value, low), high);

export const smoothstep = (from: number, to: number, value: number): number => {
  const t = clamp((value - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
};

/** What was known about a topic on a day, `ago` days before today. */
export const knownOn = (topic: string, ago: number): Fact[] =>
  facts.filter((fact) => fact.topic === topic && fact.daysAgo >= ago);

/** The questions that stood open on a day. */
export const openOn = (ago: number): Gap[] =>
  gaps.filter(
    ({ daysAgo, answeredDaysAgo }) =>
      daysAgo >= ago && (answeredDaysAgo === undefined || answeredDaysAgo < ago)
  );

/** How many facts were learned on each of the last days, the oldest first. */
export const learnedPerDay = (): number[] =>
  Array.from(
    { length: span + 1 },
    (_, index) => facts.filter(({ daysAgo }) => daysAgo === span - index).length
  );

/** Whether two sources disagree about a topic. */
const isContested = (topic: string): boolean =>
  conflicts.some((conflict) => conflict.topic === topic);

const servesWorker = (topic: string): boolean =>
  workers.some((worker) => worker.topics.includes(topic));

/** Whether a topic is what a lens is about, so it stands out of the rest. */
export const inLens = (lens: Lens, topic: Topic): boolean => {
  switch (lens) {
    case "all": {
      return true;
    }
    case "company": {
      return topic.readers === "company";
    }
    case "you": {
      return facts.some(
        (fact) => fact.topic === topic.id && fact.onlyYou === true
      );
    }
    case "gaps": {
      return gaps.some(
        (gap) => gap.topic === topic.id && gap.answeredDaysAgo === undefined
      );
    }
    case "contested": {
      return isContested(topic.id);
    }
    case "teammates": {
      return servesWorker(topic.id);
    }
    default: {
      return lens satisfies never;
    }
  }
};

/** Whether a fact counts towards the hill under a lens. */
const counts = (lens: Lens, fact: Fact): boolean => {
  if (lens === "company") {
    return fact.onlyYou !== true;
  }
  return lens !== "you" || fact.onlyYou === true;
};

/** How fast a fact loses the part of its weight that is its freshness, in days. */
const fades = 21;

/** How much a fact weighs on a day: it arrives over a day, then ages. */
const weightOn = (fact: Fact, ago: number): number => {
  const age = fact.daysAgo - ago;
  return (
    smoothstep(-1, 0, age) * (0.5 + 0.5 * Math.exp(-Math.max(age, 0) / fades))
  );
};

/**
 * How high a topic's hill stands, 0 to 1, `ago` days before today (which
 * need not be whole): by how much was known then and how fresh it was.
 */
export const heightOn = (topic: Topic, ago: number, lens: Lens): number => {
  if (!inLens(lens, topic)) {
    return 0.06;
  }
  let weight = 0;
  for (const fact of facts) {
    if (fact.topic === topic.id && counts(lens, fact)) {
      weight += weightOn(fact, ago);
    }
  }
  const height = 1 - Math.exp(-weight / 2.6);
  return lens === "gaps" ? 0.45 * height : height;
};

/** How deep a gap's hollow lies, 0 to 1: it opens over a day, and fills as it is answered. */
export const hollowOn = (gap: Gap, ago: number, lens: Lens): number => {
  const opened = smoothstep(-1, 0, gap.daysAgo - ago);
  const filled =
    gap.answeredDaysAgo === undefined
      ? 0
      : smoothstep(-1, 0, gap.answeredDaysAgo - ago);
  const share = lens === "all" || lens === "gaps" ? 1 : 0.25;
  return (
    opened *
    (1 - filled) *
    (lens === "gaps" ? 1.25 : share) *
    (0.75 + 0.25 * smoothstep(0, 14, gap.daysAgo - ago))
  );
};

/** How strongly a hill rings on a day: fully for what was learned that day, softly for a source just read again. */
export const ringOn = (
  topic: string,
  ago: number,
  fresh: ReadonlySet<string>
): number => {
  const learned = facts.some(
    (fact) => fact.topic === topic && Math.abs(fact.daysAgo - ago) < 0.5
  );
  if (learned) {
    return 1;
  }
  return ago < 0.5 &&
    facts.some((fact) => fact.topic === topic && fresh.has(fact.source))
    ? 0.4
    : 0;
};

/** A hill or a hollow on the grid: the dots it reaches, how much it lifts each, and how far off each is. */
export interface Bump {
  dots: Uint32Array;
  weight: Float32Array;
  away: Float32Array;
}

/** The grid of dots the land is printed on, seen from above, and what lifts them. */
export interface Land {
  columns: number;
  rows: number;
  /** Between two dots of a row. */
  pitch: number;
  x: Float32Array;
  z: Float32Array;
  /** How much of a dot shows: the land fades at its shore. */
  shore: Float32Array;
  /** Each dot's own grain, 0 to 1. */
  grain: Float32Array;
  /** The roll of the land where nothing is known. */
  ground: Float32Array;
  hills: Bump[];
  hollows: Bump[];
}

/** Half the land's size, across and deep. */
export const halfWidth = 1.62;

export const halfDepth = 1.18;

/** A steady number for a place on the grid, 0 to 1, the same every time. */
const grainOf = (column: number, row: number): number => {
  const value = Math.sin(column * 12.9898 + row * 78.233 + 4.1) * 43_758.5453;
  return value - Math.floor(value);
};

/** The roll of the land, as a few slow waves laid over each other. */
const rollOf = (x: number, z: number): number =>
  0.022 * Math.sin(x * 2.1 + 1.3 * Math.sin(z * 1.7)) +
  0.016 * Math.cos(z * 3.1 - x * 1.4) +
  0.007 * Math.sin(x * 6.3 + z * 4.7);

/** The round of a hill at a distance, as a share of its reach: a crown, shoulders and a long foot. */
const roundOf = (share: number): number =>
  share >= 1 ? 0 : Math.exp(-3.4 * share * share) * (1 - share ** 6);

/** A hill's outline is no circle: how far it reaches in one direction, by its own seed. */
const outlineOf = (angle: number, seed: number): number =>
  1 +
  0.11 * Math.sin(3 * angle + seed) +
  0.06 * Math.sin(5 * angle + seed * 2.3);

interface Place {
  x: number;
  z: number;
  reach: number;
}

/** Everything of the grid a place lifts. `split` gives it two summits with a saddle between them. */
const bumpOf = (
  land: Pick<Land, "x" | "z">,
  place: Place,
  seed: number,
  split: boolean
): Bump => {
  const dots: number[] = [];
  const weight: number[] = [];
  const away: number[] = [];
  const apart = split ? place.reach * 0.36 : 0;
  // A hill reaches a good way past its shoulders, so its foot runs out into the land.
  const reach = place.reach * 1.25;
  for (const [index, x] of land.x.entries()) {
    const dx = x - place.x;
    const dz = (land.z[index] ?? 0) - place.z;
    const far = Math.hypot(dx, dz);
    // As far as a ring runs, which is past the foot.
    if (far < reach * 1.5) {
      const own = reach * outlineOf(Math.atan2(dz, dx), seed);
      const round = split
        ? Math.max(
            roundOf(Math.hypot(dx - apart, dz + apart * 0.4) / (own * 0.82)),
            0.9 *
              roundOf(Math.hypot(dx + apart, dz - apart * 0.4) / (own * 0.82))
          )
        : roundOf(far / own);
      dots.push(index);
      weight.push(round);
      away.push(far);
    }
  }
  return {
    dots: Uint32Array.from(dots),
    weight: Float32Array.from(weight),
    away: Float32Array.from(away),
  };
};

/** Where a gap's hollow lies: at the foot of its topic's hill, each on a side of its own. */
export const hollowAt = (gap: Gap): Place => {
  const topic = topics.find(({ id }) => id === gap.topic);
  const of = gaps.filter((each) => each.topic === gap.topic);
  const at = topic?.at ?? { x: 0, z: 0, reach: 0.3 };
  // Outwards from the middle of the land, where there is room, and apart from each other.
  const angle =
    Math.atan2(at.z * 1.4 + 0.12, at.x + 0.05) + (of.indexOf(gap) - 0.35) * 1.5;
  const far = at.reach * 0.98;
  const place = (turn: number): Place => ({
    x: at.x + Math.cos(angle + turn) * far,
    z: at.z + Math.sin(angle + turn) * far * 0.9,
    reach: 0.17,
  });
  // Round the foot of its hill to where the land still shows, not out at the shore.
  const spots = [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6].map(place);
  return (
    spots.find(({ x, z }) => Math.hypot(x / halfWidth, z / halfDepth) < 0.78) ??
    place(0)
  );
};

/** The land as a grid of about `count` dots, each row half a step off the one before, as print is. */
export const landOf = (count: number): Land => {
  const pitch = Math.sqrt((4 * halfWidth * halfDepth) / count / 0.87);
  const columns = Math.round((2 * halfWidth) / pitch);
  const rows = Math.round((2 * halfDepth) / (pitch * 0.87));
  const size = columns * rows;
  const x = new Float32Array(size);
  const z = new Float32Array(size);
  const shore = new Float32Array(size);
  const grain = new Float32Array(size);
  const ground = new Float32Array(size);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const index = row * columns + column;
      const px =
        (column - (columns - 1) / 2 + (row % 2 === 0 ? 0.25 : -0.25)) * pitch;
      const pz = (row - (rows - 1) / 2) * pitch * 0.87;
      const round = Math.hypot(px / halfWidth, pz / halfDepth);
      const wave =
        0.05 * Math.sin(3 * Math.atan2(pz, px) + 0.8) +
        0.03 * Math.sin(7 * Math.atan2(pz, px));
      x[index] = px;
      z[index] = pz;
      grain[index] = grainOf(column, row);
      shore[index] = 1 - smoothstep(0.74, 0.99, round + wave);
      ground[index] = rollOf(px, pz);
    }
  }
  return {
    columns,
    rows,
    pitch,
    x,
    z,
    shore,
    grain,
    ground,
    hills: topics.map(({ id, at }, index) =>
      bumpOf({ x, z }, at, index * 1.9, isContested(id))
    ),
    hollows: gaps.map((gap, index) =>
      bumpOf({ x, z }, hollowAt(gap), index * 2.7, false)
    ),
  };
};

/** How high a full hill stands over the land, and how deep a hollow lies in it. */
export const hillRise = 0.62;

export const hollowFall = 0.2;

/** Where the camera stands: round the land, over it, how near, and what it looks at. */
export interface Camera {
  yaw: number;
  pitch: number;
  zoom: number;
  x: number;
  z: number;
}

/** The canvas's middle and how many pixels a step of the land is there. */
export interface Screen {
  x: number;
  y: number;
  scale: number;
}

/** How far off the camera is, for perspective: what is nearer prints a little larger. */
const distance = 5.2;

/** Turns places of the land into places on screen, for one camera. */
export const lensOf = (camera: Camera, screen: Screen) => {
  const across = Math.cos(camera.yaw);
  const into = Math.sin(camera.yaw);
  const up = Math.cos(camera.pitch);
  const down = Math.sin(camera.pitch);
  return (
    x: number,
    y: number,
    z: number
  ): { x: number; y: number; near: number } => {
    const ox = x - camera.x;
    const oz = z - camera.z;
    const side = ox * across - oz * into;
    const front = ox * into + oz * across;
    const near = distance / (distance - (front * up + y * down));
    const scale = screen.scale * camera.zoom * near;
    return {
      x: screen.x + side * scale,
      y: screen.y + (front * down - y * up) * scale,
      near,
    };
  };
};
