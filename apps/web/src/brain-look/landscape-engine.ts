import { lightness, rgb, token } from "../brain/dot-ink.ts";
import { gaps, topics, workers } from "./fixtures.ts";
import {
  halfDepth,
  halfWidth,
  heightOn,
  hillRise,
  hollowFall,
  hollowOn,
  landOf,
  lensOf,
  ringOn,
  smoothstep,
} from "./terrain.ts";
import type { Bump, Camera, Land, Lens, Screen } from "./terrain.ts";

// The drawing of `/brain-look`'s landscape: terrain.ts's land printed in
// dots on a plain 2D canvas, with the camera, the pointer, and the names
// pinned over it. The dots go straight into the canvas's pixels: some
// twenty thousand of them a frame, which as drawings of their own would
// take most of its 16 ms.
//
// Dots are printed from the nearest to the farthest, each column of the
// screen keeping how high the land already reached in it: what lies below
// that is behind a hill, and is left out. So the land is solid, without a
// depth buffer.

/** What the page asks for now. */
export interface Scene {
  /** How many days before today. */
  ago: number;
  lens: Lens;
  /** The topic open beside the land. */
  picked: string | undefined;
  /** The topics that stand out, the rest of the land stepping back; none, and all stand as they are. */
  lit: ReadonlySet<string> | undefined;
  /** The teammates and workflows whose lines stand out. */
  working: ReadonlySet<string>;
  /** The sources read again just now. */
  fresh: ReadonlySet<string>;
  /** What lies over the canvas's end, in pixels: the open tray. */
  clearEnd: number;
  /** What lies over its foot: the days, where they don't stand under it. */
  clearFoot: number;
  /** Less motion: each change is drawn once, and nothing moves by itself. */
  still: boolean;
}

/** What the pointer is over: a topic's hill, or the hollow of one of its gaps. */
export interface Under {
  topic: string;
  gap?: string;
}

/** What the page can ask of the land. */
export interface Landscape {
  zoom: (factor: number) => void;
  turn: (yaw: number, pitch: number) => void;
  reset: () => void;
  /** Draws the scene as it is now, where nothing draws by itself. */
  wake: () => void;
  stop: () => void;
}

const resting = { yaw: -0.42, pitch: 0.66, zoom: 1 };

/** How flat and how steep the land may be looked at. */
const pitches = { least: 0.3, most: 1.36 };

const zooms = { least: 0.7, most: 2.4 };

/** A pixel of a drag, in radians. */
const dragTurn = 0.0055;

/** How long a thrown land goes on, in seconds of its speed. */
const throwFor = 0.22;

/** How far the pointer may be from a dot to be over its hill, in pixels. */
const near = 16;

/** The pointer's own light: how far it reaches over the dots, in pixels. */
const lampReach = 84;

/** How much of the canvas's top lies under the filters, where no name may be. */
const underFilters = 56;

/** A dot's radius at its least and most, in pixels. */
const radii = { least: 0.45, most: 2.9 };

/** The colours a dot can have: the land's, a hollow's and what is new. */
const landTones = 24;
const amberTones = 8;
const glowTone = landTones + amberTones;

/** The most pixels a frame fills, so a large, sharp screen keeps its pace. */
const mostPixels = 3_200_000;

/** On a narrow screen the land keeps this width, and is turned to see the rest. */
const leastWide = 520;

/** Slower than this a frame, in seconds, and the dots are printed on fewer pixels. */
const slow = 0.021;

const clamp = (value: number, low: number, high: number): number =>
  Math.min(Math.max(value, low), high);

const at = (values: Float32Array, index: number): number => values[index] ?? 0;

type Rgb = readonly [number, number, number];

const blend = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

const css = (color: Rgb, alpha = 1): string =>
  `rgba(${color.map(Math.round).join(", ")}, ${alpha})`;

/** A colour some way along a run of them. */
const along = (run: readonly Rgb[], t: number): Rgb => {
  const place = clamp(t, 0, 1) * (run.length - 1);
  const index = Math.min(Math.floor(place), run.length - 2);
  const from = run[index] ?? [0, 0, 0];
  return blend(from, run[index + 1] ?? from, place - index);
};

/** The theme's colours where the canvas stands. */
interface Inks {
  night: boolean;
  line: Rgb;
  /** Each tone's red, green and blue, one after another. */
  tones: Uint8ClampedArray;
}

const inksOf = (canvas: HTMLCanvasElement): Inks => {
  const read = (name: string): Rgb => rgb(token(canvas, name));
  const night = lightness(read("--damsko-background")) < 0.5;
  const quiet = read("--damsko-muted-foreground");
  const pine = read("--damsko-pine");
  const deep = read("--damsko-mint-deep");
  const mint = read("--damsko-mint");
  const amber = read("--damsko-slider-levels-warm");
  // Warm ink in the plains, pine on the shoulders, jade at the crown.
  const land: Rgb[] = night
    ? [blend(quiet, pine, 0.25), pine, deep, mint]
    : [blend(quiet, pine, 0.2), pine, deep, blend(deep, mint, 0.55)];
  const glow = night ? blend(mint, [255, 255, 255], 0.25) : mint;

  const colourOf = (tone: number): Rgb => {
    if (tone === glowTone) {
      return glow;
    }
    return tone < landTones
      ? along(land, tone / (landTones - 1))
      : blend(land[0] ?? quiet, amber, (tone - landTones + 1) / amberTones);
  };
  return {
    night,
    line: night ? mint : pine,
    tones: Uint8ClampedArray.from(
      Array.from({ length: glowTone + 1 }, (_, tone) => colourOf(tone)).flat()
    ),
  };
};

/** A canvas's pixels, each as its four bytes and as the one number they make. */
interface Paper {
  image: ImageData;
  whole: Uint32Array;
}

const paperOf = (context: CanvasRenderingContext2D): Paper => {
  const { width, height } = context.canvas;
  const image = context.createImageData(
    Math.max(width, 1),
    Math.max(height, 1)
  );
  return { image, whole: new Uint32Array(image.data.buffer) };
};

/**
 * Prints one round dot into the pixels of a canvas, over what is there.
 * Its place and radius are in the canvas's own pixels and need not be
 * whole, so a slow turn glides.
 */
const printInto = (
  paper: Paper,
  x: number,
  y: number,
  radius: number,
  alpha: number,
  tones: Uint8ClampedArray,
  tone: number
): void => {
  const { whole } = paper;
  const { data, width, height } = paper.image;
  const red = tones[tone * 3] ?? 0;
  const green = tones[tone * 3 + 1] ?? 0;
  const blue = tones[tone * 3 + 2] ?? 0;
  // On an untouched pixel, all four at once: bytes run from red up to alpha.
  const colour = red + green * 256 + blue * 65_536;
  const round = radius * radius;
  const edge = 1 / (2 * radius);
  const top = Math.max(Math.floor(y - radius - 0.5), 0);
  const bottom = Math.min(Math.ceil(y + radius + 0.5), height - 1);
  for (let row = top; row <= bottom; row += 1) {
    const dy = row + 0.5 - y;
    // As far as the row is covered at all.
    const half = Math.sqrt(Math.max(round + radius - dy * dy, 0));
    const left = Math.max(Math.ceil(x - half - 0.5), 0);
    const right = Math.min(Math.floor(x + half - 0.5), width - 1);
    for (let column = left; column <= right; column += 1) {
      const dx = column + 0.5 - x;
      // How much of the pixel the dot covers, by how far its middle is inside the edge.
      const inside = (round - dx * dx - dy * dy) * edge + 0.5;
      if (inside > 0) {
        const own = inside < 1 ? alpha * inside : alpha;
        const place = row * width + column;
        if (whole[place] === 0) {
          whole[place] = colour + Math.round(own * 255) * 16_777_216;
        } else {
          const pixel = place * 4;
          const both = own + ((data[pixel + 3] ?? 0) / 255) * (1 - own);
          const share = own / both;
          const rest = 1 - share;
          data[pixel] = red * share + (data[pixel] ?? 0) * rest;
          data[pixel + 1] = green * share + (data[pixel + 1] ?? 0) * rest;
          data[pixel + 2] = blue * share + (data[pixel + 2] ?? 0) * rest;
          data[pixel + 3] = both * 255;
        }
      }
    }
  }
};

/** A number on its way to another, as a spring that doesn't swing. */
interface Spring {
  value: number;
  speed: number;
}

const springAt = (value: number): Spring => ({ value, speed: 0 });

/** Moves a spring on for `seconds`; stiffer arrives sooner. */
const follow = (
  spring: Spring,
  goal: number,
  stiffness: number,
  seconds: number
): void => {
  const pull = stiffness * stiffness * (goal - spring.value);
  spring.speed += (pull - 2 * stiffness * spring.speed) * seconds;
  spring.value += spring.speed * seconds;
};

const settle = (spring: Spring, goal: number): void => {
  spring.value = goal;
  spring.speed = 0;
};

/** The dot a bump lifts most: a hill's crown, the summit of two for a split one, a hollow's floor. */
const crownOf = (bump: Bump): number => {
  let most = -1;
  let crown = 0;
  for (const [index, weight] of bump.weight.entries()) {
    if (weight > most) {
      most = weight;
      crown = bump.dots[index] ?? 0;
    }
  }
  return crown;
};

/** The land, with what each of its dots is now. */
interface Ground {
  land: Land;
  height: Float32Array;
  amber: Float32Array;
  lit: Float32Array;
  ring: Float32Array;
  crowns: number[];
  floors: number[];
}

const groundOf = (count: number): Ground => {
  const land = landOf(count);
  const size = land.x.length;
  return {
    land,
    height: new Float32Array(size),
    amber: new Float32Array(size),
    lit: new Float32Array(size),
    ring: new Float32Array(size),
    crowns: land.hills.map(crownOf),
    floors: land.hollows.map(crownOf),
  };
};

/** Where a ring is, now: how far from its crown, and how strong it still is. */
interface Ring {
  far: number;
  force: number;
}

/** How far a ring runs, and how many seconds one takes. */
const ringRun = { far: 0.52, seconds: 3.2, width: 0.03 };

const ringAt = (strength: number, now: number, seed: number): Ring => {
  const share = (now / ringRun.seconds + seed * 0.37) % 1;
  return {
    far: share * ringRun.far,
    force: strength * (1 - share) * smoothstep(0, 0.12, share),
  };
};

const raiseHill = (
  ground: Ground,
  bump: Bump,
  amount: number,
  lit: number,
  ring: Ring
): void => {
  for (const [index, dot] of bump.dots.entries()) {
    const weight = at(bump.weight, index);
    if (weight > 0) {
      ground.height[dot] = at(ground.height, dot) + amount * hillRise * weight;
      ground.lit[dot] = Math.max(
        at(ground.lit, dot),
        lit * smoothstep(0.03, 0.3, weight)
      );
    }
    if (ring.force > 0.01) {
      const off = (at(bump.away, index) - ring.far) / ringRun.width;
      if (Math.abs(off) < 2.4) {
        ground.ring[dot] = Math.max(
          at(ground.ring, dot),
          ring.force * Math.exp(-off * off)
        );
      }
    }
  }
};

const sinkHollow = (
  ground: Ground,
  bump: Bump,
  amount: number,
  lit: number
): void => {
  for (const [index, dot] of bump.dots.entries()) {
    const weight = at(bump.weight, index);
    if (weight > 0) {
      ground.height[dot] =
        at(ground.height, dot) * (1 - 0.6 * amount * weight) -
        amount * hollowFall * weight;
      ground.amber[dot] = Math.max(at(ground.amber, dot), amount * weight);
      ground.lit[dot] = Math.max(
        at(ground.lit, dot),
        lit * smoothstep(0.03, 0.3, weight)
      );
    }
  }
};

/** Between two lines of equal height. */
const contourStep = 0.078;

/** How much a dot is on a line of equal height, 0 to 1: the line keeps its width however steep the land is. */
const contourAt = (height: number, slope: number, pitch: number): number => {
  if (height < contourStep * 0.6) {
    return 0;
  }
  const share = height / contourStep;
  const off = Math.abs(share - Math.round(share)) * contourStep;
  return 1 - smoothstep(0.3, 0.85, off / Math.max(slope * pitch, 0.004));
};

/** Where the light comes from, as seen: over the left shoulder. */
const sun = { side: -0.62, up: 0.7, front: 0.36 };

/** Which of the tones a dot has: lit where something is new, amber in a hollow, else by its height and light. */
const toneOf = (worth: number, amber: number, ring: number): number => {
  if (ring > 0.3) {
    return glowTone;
  }
  return amber > 0.12
    ? landTones + Math.round(amber * (amberTones - 1))
    : Math.round(clamp(worth, 0, 1) * (landTones - 1));
};

/**
 * Draws the landscape for as long as it is on screen: what `latest` asks
 * for, with `pins` (names, by their topic's or worker's id) laid over it.
 * Says what the pointer is over the moment it changes, and what is chosen.
 */
export const runLandscape = (
  canvas: HTMLCanvasElement,
  pins: ReadonlyMap<string, HTMLElement>,
  latest: { current: Scene },
  on: {
    under: (under: Under | undefined) => void;
    choose: (topic: string) => void;
  }
): Landscape | undefined => {
  const context = canvas.getContext("2d");
  if (context === null) {
    return undefined;
  }
  let ratio = 1;
  let paper = paperOf(context);
  let inks = inksOf(canvas);
  let width = 0;
  let height = 0;
  let ground = groundOf(6000);
  let horizon = new Float32Array(1);

  const scene = latest.current;
  let { ago } = scene;
  const hills = topics.map(() => springAt(0));
  const hollows = gaps.map(() => springAt(0));
  const glows = topics.map(() => springAt(0));
  const veil = springAt(0);
  const camera = {
    yaw: springAt(resting.yaw - 0.35),
    pitch: springAt(resting.pitch + 0.2),
    zoom: springAt(0.92),
    x: springAt(0),
    z: springAt(0),
    middle: springAt(0),
  };
  /** Where the person turned the land to. */
  const wish = { ...resting };
  const pointer = {
    x: -1,
    y: -1,
    inside: false,
    down: false,
    dragged: false,
    yaw: 0,
    pitch: 0,
    at: 0,
  };
  let under: Under | undefined;
  let last = 0;
  let shown = 0;
  let frame = 0;
  let idle = 0;
  /** How long a frame takes of late, and how much of the most pixels it may fill. */
  let pace = 0;
  let sharpness = 1;

  const seen = (): Screen => ({
    x: camera.middle.value,
    y: (height - latest.current.clearFoot) * 0.58,
    // Beside a tray it draws in, half as much as the room it loses.
    scale:
      Math.min(
        Math.max(width / 2 + camera.middle.value, leastWide) / (2 * halfWidth),
        height / (1.36 * halfDepth)
      ) * 0.98,
  });

  /** Where everything is going, and one step on the way there. */
  const move = (seconds: number, now: number): void => {
    const { still, picked, lens, lit, clearEnd } = latest.current;
    const step = still ? settle : undefined;
    const go = (spring: Spring, goal: number, stiffness: number) => {
      if (step === undefined) {
        follow(spring, goal, stiffness, seconds);
      } else {
        step(spring, goal);
      }
    };
    const wanted = latest.current.ago;
    ago = still ? wanted : ago + (wanted - ago) * (1 - Math.exp(-seconds * 9));
    for (const [index, topic] of topics.entries()) {
      const hill = hills[index];
      const glow = glows[index];
      if (hill !== undefined && glow !== undefined) {
        go(hill, heightOn(topic, ago, lens), 7);
        go(glow, lit?.has(topic.id) === true ? 1 : 0, 14);
      }
    }
    for (const [index, gap] of gaps.entries()) {
      const hollow = hollows[index];
      if (hollow !== undefined) {
        go(hollow, hollowOn(gap, ago, lens), 7);
      }
    }
    go(veil, lit === undefined ? 0 : 1, 14);
    // Left alone, the land sways a little; held, pointed at or opened, it stands.
    const sway =
      still || pointer.inside || picked !== undefined
        ? 0
        : 0.07 * Math.sin(now * 0.22);
    const open = topics.find(({ id }) => id === picked)?.at;
    go(camera.yaw, wish.yaw + sway, 9);
    go(camera.pitch, wish.pitch, 9);
    go(camera.zoom, wish.zoom * (open === undefined ? 1 : 1.16), 8);
    go(camera.x, (open?.x ?? 0) * 0.62, 8);
    go(camera.z, (open?.z ?? 0) * 0.62, 8);
    go(camera.middle, (width - clearEnd) / 2, 8);
  };

  /** Raises the land as it is now. */
  const shape = (now: number): void => {
    const { still, fresh } = latest.current;
    ground.height.set(ground.land.ground);
    ground.amber.fill(0);
    ground.lit.fill(0);
    ground.ring.fill(0);
    for (const [index, bump] of ground.land.hills.entries()) {
      const id = topics[index]?.id ?? "";
      const strength = ringOn(id, ago, fresh);
      raiseHill(
        ground,
        bump,
        hills[index]?.value ?? 0,
        glows[index]?.value ?? 0,
        // Standing still, a ring is drawn half way out.
        ringAt(strength, still ? ringRun.seconds * 0.4 : now, still ? 0 : index)
      );
    }
    for (const [index, bump] of ground.land.hollows.entries()) {
      const topic = topics.findIndex(({ id }) => id === gaps[index]?.topic);
      sinkHollow(
        ground,
        bump,
        hollows[index]?.value ?? 0,
        glows[topic]?.value ?? 0
      );
    }
  };

  const cameraNow = (): Camera => ({
    yaw: camera.yaw.value,
    pitch: camera.pitch.value,
    zoom: camera.zoom.value,
    x: camera.x.value,
    z: camera.z.value,
  });

  /** Prints the dots, and gives back the one nearest the pointer. */
  const print = (): number => {
    const { land } = ground;
    const { columns, rows, pitch } = land;
    const { night, tones } = inks;
    const screen = seen();
    const view = cameraNow();
    const project = lensOf(view, screen);
    const across = Math.cos(view.yaw);
    const into = Math.sin(view.yaw);
    const dim = 0.62 * veil.value;
    const gap = pitch * screen.scale * view.zoom;
    const lamp = pointer.inside && !pointer.down;
    // The land fades out where the days' words begin.
    const foot = height - latest.current.clearFoot - 18;
    horizon.fill(Number.POSITIVE_INFINITY);
    paper.whole.fill(0);
    let closest = near * near;
    let found = -1;

    const printDot = (column: number, row: number): void => {
      const index = row * columns + column;
      const shore = at(land.shore, index);
      if (shore < 0.02) {
        return;
      }
      const own = at(ground.height, index);
      const place = project(at(land.x, index), own, at(land.z, index));
      const pixel = Math.floor(place.x);
      if (pixel < 0 || pixel >= width || place.y < -8 || place.y > height + 8) {
        return;
      }
      const hidden = place.y > at(horizon, pixel) + 1.2;
      const reach = Math.ceil(gap * place.near * 0.6);
      if (shore > 0.3) {
        const to = Math.min(pixel + reach, width - 1);
        for (let each = Math.max(pixel - reach, 0); each <= to; each += 1) {
          if (place.y < at(horizon, each)) {
            horizon[each] = place.y;
          }
        }
      }
      if (hidden) {
        return;
      }
      // The slope here, from the dots beside it and the rows before and after, which stand alike.
      const dx =
        (at(ground.height, index + (column < columns - 1 ? 1 : 0)) -
          at(ground.height, index - (column > 0 ? 1 : 0))) /
        (2 * pitch);
      const dz =
        (at(ground.height, row < rows - 1 ? index + columns : index) -
          at(ground.height, row > 0 ? index - columns : index)) /
        (2 * pitch * 0.87);
      const slope = Math.hypot(dx, dz);
      const steep = 1 / Math.hypot(slope, 1);
      const turned = (-dx * across + dz * into) * steep;
      const facing = (-dx * into - dz * across) * steep;
      const light = clamp(
        turned * sun.side + steep * sun.up + facing * sun.front,
        0,
        1
      );
      const rise = clamp(own / hillRise, 0, 1.15);
      const ink = night ? light : 1 - light;
      const line = contourAt(own, slope, pitch);
      const amber = smoothstep(0.1, 0.62, at(ground.amber, index));
      const ring = at(ground.ring, index);
      let swell = 0;
      if (pointer.inside) {
        const off = (place.x - pointer.x) ** 2 + (place.y - pointer.y) ** 2;
        if (off < closest) {
          closest = off;
          found = index;
        }
        if (lamp && off < lampReach * lampReach) {
          swell = (1 - Math.sqrt(off) / lampReach) ** 2;
        }
      }
      const body = smoothstep(0.02, 0.5, rise);
      const radius =
        gap *
        place.near *
        (0.1 +
          0.07 * at(land.grain, index) +
          (0.05 + 0.13 * body) * ink +
          0.045 * body +
          0.06 * line +
          0.1 * amber +
          0.1 * ring +
          0.07 * swell);
      const alpha =
        shore *
        clamp(
          0.2 +
            0.42 * body +
            0.28 * ink * (0.35 + 0.65 * body) +
            0.26 * line +
            0.5 * amber +
            0.6 * ring +
            0.25 * swell,
          0,
          1
        ) *
        (1 - dim * (1 - at(ground.lit, index))) *
        (1 - smoothstep(foot - 30, foot + 24, place.y));
      const tone = toneOf(
        0.82 * rise + 0.3 * light * body + 0.2 * swell,
        amber,
        ring
      );
      printInto(
        paper,
        place.x * ratio,
        place.y * ratio,
        clamp(radius, radii.least, radii.most) * ratio,
        alpha,
        tones,
        tone
      );
    };

    // Nearest first, whichever way the land is turned.
    for (let first = 0; first < rows; first += 1) {
      const row = across > 0 ? rows - 1 - first : first;
      for (let second = 0; second < columns; second += 1) {
        printDot(into > 0 ? columns - 1 - second : second, row);
      }
    }
    context.putImageData(paper.image, 0, 0);
    return found;
  };

  /** Lays the names over the land: the one open or pointed at first, and none over another. */
  const lay = (
    placed: { id: string; x: number; y: number; rank: number }[]
  ): void => {
    const taken: { left: number; right: number; top: number; end: number }[] =
      [];
    const end = width - latest.current.clearEnd;
    for (const { id, x, y } of placed.toSorted((a, b) => b.rank - a.rank)) {
      const pin = pins.get(id);
      if (pin !== undefined) {
        const wide = pin.offsetWidth;
        const high = pin.offsetHeight;
        const left = clamp(x - wide / 2, 4, Math.max(end - wide - 4, 4));
        const top = y - high;
        const box = { left, right: left + wide, top, end: top + high };
        const free =
          x > 0 &&
          x < end &&
          top > underFilters &&
          box.end < height - latest.current.clearFoot &&
          taken.every(
            (each) =>
              box.right < each.left ||
              box.left > each.right ||
              box.end < each.top ||
              box.top > each.end
          );
        pin.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
        pin.toggleAttribute("data-away", !free);
        if (free) {
          taken.push(box);
        }
      }
    }
  };

  /** Draws the lines from the hills to who draws from them, and a thread up to each name. */
  const draw = (now: number): void => {
    const { working, still, picked, lit } = latest.current;
    const project = lensOf(cameraNow(), seen());
    const { land } = ground;
    const crowns = new Map(
      topics.map(({ id }, index) => {
        const dot = ground.crowns[index] ?? 0;
        const high = at(ground.height, dot);
        return [
          id,
          {
            x: at(land.x, dot),
            y: high,
            z: at(land.z, dot),
            seen: project(at(land.x, dot), high, at(land.z, dot)),
          },
        ] as const;
      })
    );
    const placed: { id: string; x: number; y: number; rank: number }[] = [];
    context.lineWidth = 1;
    for (const worker of workers) {
      const above = project(worker.at.x, 0.36, worker.at.z);
      const stands = working.has(worker.id);
      context.setLineDash([1.5, 5]);
      context.lineCap = "round";
      context.lineDashOffset = still ? 0 : now * 9;
      for (const id of worker.topics) {
        const crown = crowns.get(id);
        if (crown !== undefined) {
          const bow = project(
            (worker.at.x + crown.x) / 2,
            Math.max(crown.y, 0.36) + 0.3,
            (worker.at.z + crown.z) / 2
          );
          const strong = stands || lit?.has(id) === true;
          context.lineWidth = stands ? 1.6 : 1.2;
          context.strokeStyle = css(inks.line, strong ? 0.75 : 0.24);
          context.beginPath();
          context.moveTo(above.x, above.y);
          context.quadraticCurveTo(
            bow.x,
            bow.y,
            crown.seen.x,
            crown.seen.y - 3
          );
          context.stroke();
        }
      }
      context.setLineDash([]);
      placed.push({
        id: worker.id,
        x: above.x,
        y: above.y + 13,
        rank: stands ? 2 : 0.1,
      });
    }
    for (const [index, { id }] of topics.entries()) {
      const crown = crowns.get(id);
      if (crown !== undefined) {
        const stands = id === picked || id === under?.topic;
        const lift = stands ? 22 : 12;
        context.strokeStyle = css(inks.line, stands ? 0.7 : 0.3);
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(crown.seen.x, crown.seen.y - 3);
        context.lineTo(crown.seen.x, crown.seen.y - lift);
        context.stroke();
        placed.push({
          id,
          x: crown.seen.x,
          y: crown.seen.y - lift,
          rank: (stands ? 3 : 1) + (hills[index]?.value ?? 0) / 2,
        });
      }
    }
    lay(placed);
  };

  /** Whose a dot is: the hollow it lies in, else the hill that lifts it most. */
  const ownerOf = (dot: number): Under | undefined => {
    let most = 0.14;
    let owner: Under | undefined;
    for (const [index, bump] of ground.land.hollows.entries()) {
      const place = bump.dots.indexOf(dot);
      const gap = gaps[index];
      const pull =
        place === -1
          ? 0
          : at(bump.weight, place) * (hollows[index]?.value ?? 0) * 2.2;
      if (gap !== undefined && pull > most) {
        most = pull;
        owner = { topic: gap.topic, gap: gap.id };
      }
    }
    for (const [index, bump] of ground.land.hills.entries()) {
      const place = bump.dots.indexOf(dot);
      const topic = topics[index];
      const pull =
        place === -1
          ? 0
          : at(bump.weight, place) * (0.2 + (hills[index]?.value ?? 0));
      if (topic !== undefined && pull > most) {
        most = pull;
        owner = { topic: topic.id };
      }
    }
    return owner;
  };

  const underIs = (next?: Under): void => {
    if (next?.topic !== under?.topic || next?.gap !== under?.gap) {
      under = next;
      on.under(next);
    }
    canvas.style.cursor = next === undefined ? "grab" : "pointer";
    if (pointer.down) {
      canvas.style.cursor = "grabbing";
    }
  };

  const paint = (seconds: number, now: number): void => {
    if (width === 0 || height === 0) {
      return;
    }
    move(seconds, now);
    shape(now);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const found = print();
    draw(now);
    if (pointer.inside && !pointer.down) {
      underIs(found === -1 ? undefined : ownerOf(found));
    }
  };

  /** Whether something other than the land's own slow life is going on. */
  const busy = (): boolean =>
    pointer.inside ||
    pointer.down ||
    Math.abs(latest.current.ago - ago) > 0.01 ||
    [...hills, ...hollows, ...glows, ...Object.values(camera)].some(
      ({ speed }) => Math.abs(speed) > 0.02
    );

  const wake = (): void => {
    if (latest.current.still) {
      paint(0, 0);
    }
  };

  const measure = (): void => {
    const box = canvas.getBoundingClientRect();
    const first = width === 0;
    width = Math.round(box.width);
    height = Math.round(box.height);
    ratio = Math.min(
      window.devicePixelRatio || 1,
      2,
      Math.sqrt((mostPixels * sharpness) / Math.max(width * height, 1))
    );
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    paper = paperOf(context);
    horizon = new Float32Array(Math.max(width, 1));
    inks = inksOf(canvas);
    const count = clamp((width * height) / 26, 7000, 32_000);
    if (Math.abs(count - ground.land.x.length) > count * 0.15) {
      ground = groundOf(count);
    }
    if (first) {
      settle(camera.middle, (width - latest.current.clearEnd) / 2);
    }
    wake();
  };

  /** Gives up some sharpness where the screen can't be kept up with. */
  const keepPace = (seconds: number): void => {
    pace += (seconds - pace) * 0.04;
    if (pace > slow && sharpness > 0.35) {
      sharpness *= 0.7;
      pace = 0;
      measure();
    }
  };

  const tick = (time: number): void => {
    frame = requestAnimationFrame(tick);
    if (latest.current.still) {
      return;
    }
    keepPace(clamp(time / 1000 - shown, 0, 0.05));
    shown = time / 1000;
    // At rest it breathes at half the pace, which no eye tells and a battery does.
    idle = busy() ? 0 : idle + 1;
    if (idle > 30 && idle % 2 === 1) {
      return;
    }
    const now = time / 1000;
    // A tab come back to goes on from where it was, in steps a spring can take.
    const seconds = clamp(now - last, 0.001, 0.034);
    last = now;
    paint(seconds, now);
  };

  const repaint = (): void => {
    inks = inksOf(canvas);
    wake();
  };

  const place = (event: PointerEvent): void => {
    const box = canvas.getBoundingClientRect();
    pointer.x = event.clientX - box.left;
    pointer.y = event.clientY - box.top;
  };

  const onMove = (event: PointerEvent): void => {
    const was = { x: pointer.x, y: pointer.y };
    place(event);
    pointer.inside = true;
    if (pointer.down) {
      const turn = -(pointer.x - was.x) * dragTurn;
      const tilt = (pointer.y - was.y) * dragTurn;
      const seconds = Math.max((event.timeStamp - pointer.at) / 1000, 0.004);
      pointer.at = event.timeStamp;
      pointer.yaw = 0.6 * pointer.yaw + 0.4 * (turn / seconds);
      pointer.pitch = 0.6 * pointer.pitch + 0.4 * (tilt / seconds);
      wish.yaw += turn;
      // Past its end it still gives a little, and comes back when let go.
      wish.pitch = clamp(
        wish.pitch + tilt,
        pitches.least - 0.08,
        pitches.most + 0.08
      );
      pointer.dragged ||= Math.hypot(turn, tilt) > dragTurn * 2.5;
    }
    wake();
  };

  const onDown = (event: PointerEvent): void => {
    if (event.button !== 0) {
      return;
    }
    place(event);
    Object.assign(pointer, {
      down: true,
      dragged: false,
      inside: true,
      yaw: 0,
      pitch: 0,
      at: event.timeStamp,
    });
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = "grabbing";
  };

  const onUp = (event: PointerEvent): void => {
    if (!pointer.down) {
      return;
    }
    pointer.down = false;
    const held = event.timeStamp - pointer.at > 90;
    if (pointer.dragged && !held && !latest.current.still) {
      wish.yaw += clamp(pointer.yaw, -6, 6) * throwFor;
      wish.pitch += clamp(pointer.pitch, -4, 4) * throwFor;
    }
    wish.pitch = clamp(wish.pitch, pitches.least, pitches.most);
    if (!pointer.dragged && event.type === "pointerup" && under !== undefined) {
      on.choose(under.topic);
    }
    // A finger leaves no pointer behind.
    if (event.pointerType !== "mouse") {
      pointer.inside = false;
      underIs();
    }
    wake();
  };

  const onLeave = (): void => {
    if (!pointer.down) {
      pointer.inside = false;
      underIs();
      wake();
    }
  };

  const zoom = (factor: number): void => {
    wish.zoom = clamp(wish.zoom * factor, zooms.least, zooms.most);
    wake();
  };

  const onWheel = (event: WheelEvent): void => {
    // Where the page under it scrolls, as on a phone's width, the wheel is the page's.
    const own = canvas.parentElement?.clientHeight ?? 0;
    if (!event.ctrlKey && canvas.clientHeight < own) {
      return;
    }
    event.preventDefault();
    zoom(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0014)));
  };

  const sized = new ResizeObserver(measure);
  sized.observe(canvas);
  const themed = new MutationObserver(repaint);
  themed.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme", "data-accent", "style"],
  });
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  dark.addEventListener("change", repaint);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  measure();
  frame = requestAnimationFrame(tick);

  return {
    zoom,
    turn: (yaw, pitch) => {
      wish.yaw += yaw;
      wish.pitch = clamp(wish.pitch + pitch, pitches.least, pitches.most);
      wake();
    },
    reset: () => {
      // The short way round, however often it was turned.
      const round = Math.PI * 2;
      camera.yaw.value -= Math.round(camera.yaw.value / round) * round;
      Object.assign(wish, resting);
      wake();
    },
    wake,
    stop: () => {
      cancelAnimationFrame(frame);
      sized.disconnect();
      themed.disconnect();
      dark.removeEventListener("change", repaint);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("wheel", onWheel);
    },
  };
};
