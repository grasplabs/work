// Grasp's mark drawn in sand, over Chat's start (sand-mark.tsx): the grains of the sand backdrop
// (backdrop/sand.ts), as fine and as see-through, but settling on the mark's lines rather than a
// plate's, its four parts outlined and the whole mark ringed once more round its outside, as a mark
// drawn in two lines. Each grain rests a little off its line, of its own size and shade, so a line
// is a soft band of stippled sand rather than ink, and loose dust drifts round the mark, thinning
// out before the canvas's edges. The grains gather slowly from a scatter round the mark as the page
// opens, then go still; a pointer near the mark parts the sand, which drifts back once it has gone
// and goes still again. Nothing else moves: still, no frame is drawn. Loaded only once the mark
// comes into view; with reduced motion one settled picture.
import { nothingDrawn } from "../backdrop/drawing.ts";
import type { Drawing } from "../backdrop/drawing.ts";

type Point = readonly [number, number];

/**
 * Grasp's mark (public/brand/grasp-mark-ink.svg, connections/brand-logos.ts' GraspLogo): its four
 * parts as the corners of each, on its own 29.14 by 24.65 grid.
 */
const markParts: readonly (readonly Point[])[] = [
  [
    [5.73655, 0],
    [4.92188, 4.55021],
    [26.6572, 4.55021],
    [27.4668, 0],
  ],
  [
    [15.1424, 6.70117],
    [2.0083, 6.70117],
    [1.19531, 11.2497],
    [14.3277, 11.2497],
  ],
  [
    [13.9454, 13.4023],
    [0.812992, 13.4023],
    [0, 17.9509],
    [13.1324, 17.9509],
  ],
  [
    [17.5191, 6.70117],
    [15.5077, 17.9794],
    [20.1365, 17.9794],
    [21.3366, 11.2497],
    [23.6982, 11.2497],
    [22.1193, 20.1056],
    [2.148, 20.1056],
    [1.33838, 24.6524],
    [25.9352, 24.6524],
    [29.1383, 6.70117],
  ],
];

const markWidth = 29.1383;
const markHeight = 24.6524;

/** How tall the mark stands, as a share of the canvas's height, in its middle. */
const markShare = 0.64;

/** How far out the ring round the whole mark runs, as a share of the mark's height. */
const ringShare = 0.11;

/**
 * How far the loose sand reaches round the mark, across and down, as a share of the mark's own
 * half-width and half-height with the ring; never past the canvas.
 */
const haloAcross = 1.9;
const haloDown = 1.35;

/** How far from its edge an edge's grain comes in from at most, as a share of the ring's distance. */
const scatterReach = 3.5;

/** A grain's part in the drawing: on a part's edge, on the ring round them, or loose dust. */
type Role = "edge" | "ring" | "dust";

interface Grain {
  x: number;
  y: number;
  size: number;
  role: Role;
  /** How far off its line it rests, in CSS pixels: an edge's grain outside it, a ring's either side. */
  rest: number;
  /** How dark it is drawn, 0 to 1, its own: grains further off their line paler. */
  shade: number;
  /** How far from where it rests, in CSS pixels, as last stepped: how settled it is drawn. */
  off: number;
}

/** One straight side of a part: where it starts and how far it goes. */
interface Side {
  x: number;
  y: number;
  dx: number;
  dy: number;
  length: number;
  /** How far round its part's edge it starts. */
  from: number;
}

/** A part's edge, all the way round: its sides and its length. */
interface Edge {
  sides: Side[];
  length: number;
}

/**
 * The mark placed on the canvas: its parts' corners, sides and edges, the ring's distance, and the
 * halo the loose sand keeps to: its middle and its half-width and half-height.
 */
interface Placed {
  parts: Point[][];
  sides: Side[];
  edges: Edge[];
  ring: number;
  halo: { x: number; y: number; across: number; down: number };
}

/**
 * How many grains to a CSS pixel of the parts' edges, all told, and the fewest and most: a line
 * holds about one and a quarter, the sand's own stipple rather than a drawn line.
 */
const grainsPerLinePixel = 1.9;
const fewestGrains = 900;
const mostGrains = 6000;

/** Of every hundred grains, how many rest on a part's edge, and how many on the ring; the rest drift. */
const edgeShare = 66;
const ringShareOfGrains = 22;

/** How far off its line a grain rests at most, in CSS pixels: the width of the line's band. */
const restBand = 1.8;

/** How many steps the sand takes to settle, for the still picture. */
const settleSteps = 320;

/** How far from the pointer the sand parts, and how hard, in CSS pixels a step. */
const partReach = 90;
const partPush = 2;

/**
 * How the grains move a step: how fast they go towards their line (a share of how far they are
 * off it, and at most), how much one off its line shakes and one on it trembles, and how far it
 * slides along it. Slow, so the sand gathers and breathes rather than buzzes.
 */
const pullShare = 0.12;
const mostPull = 1.1;
const restTremble = 0.06;
const moveShake = 0.55;
const lineSlide = 0.35;

/** The step the sand was tuned at, a thirtieth of a second; a frame is its share of that. */
const stepMs = 1000 / 30;
/** The longest a frame counts for (a tab coming back): the sand never jumps. */
const longestMs = 50;
/** How fast the pointer's press eases in and out, as a share of what is left each step. */
const pressEase = 0.08;
/**
 * How fast the sand's own shake eases out once it has settled (and back in as it is stirred), as a
 * share of what is left each step: it goes still over a second or so, never with a jump.
 */
const stirEase = 0.06;
/** How far off its line a grain on an edge or the ring may be and still count as settled, in CSS pixels. */
const settledOff = 4;
/** Of every thousand grains on the edges and the ring, how many may be further off and the sand still settled. */
const settledShare = 5;
/** The most canvas pixels to a CSS pixel: a grain is a dot of 1 to 1.5px, crisp at 2. */
const mostRatio = 2;
/** How many frames the colours are kept before they are read again. */
const colourFrames = 30;

/** Whether a point is inside a part: the even-odd rule along a ray to the right. */
const insidePart = (x: number, y: number, part: readonly Point[]): boolean => {
  let inside = false;
  for (let index = 0, last = part.length - 1; index < part.length;) {
    const [xi, yi] = part[index] ?? [0, 0];
    const [xj, yj] = part[last] ?? [0, 0];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
    last = index;
    index += 1;
  }
  return inside;
};

/** Places the mark in the middle of a canvas `width` by `height`, its parts' sides measured. */
const place = (width: number, height: number): Placed => {
  const scale = (height * markShare) / markHeight;
  const left = (width - markWidth * scale) / 2;
  const top = (height - markHeight * scale) / 2;
  const parts = markParts.map((part) =>
    part.map(([x, y]): Point => [left + x * scale, top + y * scale])
  );
  const sides: Side[] = [];
  const edges = parts.map((part): Edge => {
    const own: Side[] = [];
    let length = 0;
    for (const [index, [x, y]] of part.entries()) {
      const [nx, ny] = part[(index + 1) % part.length] ?? [x, y];
      const side = {
        x,
        y,
        dx: nx - x,
        dy: ny - y,
        length: Math.hypot(nx - x, ny - y),
        from: length,
      };
      own.push(side);
      length += side.length;
    }
    sides.push(...own);
    return { sides: own, length };
  });
  const ring = markHeight * scale * ringShare;
  return {
    parts,
    sides,
    edges,
    ring,
    halo: {
      x: width / 2,
      y: height / 2,
      across: Math.min(
        width / 2,
        ((markWidth * scale) / 2 + ring) * haloAcross
      ),
      down: Math.min(height / 2, ((markHeight * scale) / 2 + ring) * haloDown),
    },
  };
};

/** How far out in the halo a point is: 0 at its middle, 1 at its edge. */
const haloAt = (placed: Placed, x: number, y: number): number =>
  Math.hypot(
    (x - placed.halo.x) / placed.halo.across,
    (y - placed.halo.y) / placed.halo.down
  );

/** A point in the halo, anywhere in it alike. */
const inHalo = (placed: Placed): Point => {
  const angle = Math.random() * Math.PI * 2;
  const reach = Math.sqrt(Math.random());
  return [
    placed.halo.x + Math.cos(angle) * reach * placed.halo.across,
    placed.halo.y + Math.sin(angle) * reach * placed.halo.down,
  ];
};

/** The point of the mark's edges nearest (x, y), how far it is, and whether (x, y) is inside a part. */
const nearest = (placed: Placed, x: number, y: number) => {
  let best = Number.POSITIVE_INFINITY;
  let nx = x;
  let ny = y;
  for (const side of placed.sides) {
    const along =
      ((x - side.x) * side.dx + (y - side.y) * side.dy) / side.length ** 2;
    const share = Math.min(1, Math.max(0, along));
    const cx = side.x + side.dx * share;
    const cy = side.y + side.dy * share;
    const away = (cx - x) ** 2 + (cy - y) ** 2;
    if (away < best) {
      best = away;
      nx = cx;
      ny = cy;
    }
  }
  return {
    distance: Math.sqrt(best),
    x: nx,
    y: ny,
    inside: placed.parts.some((part) => insidePart(x, y, part)),
  };
};

/** The point `along` CSS pixels round an edge, from where it starts. */
const pointAlong = (edge: Edge, along: number): Point => {
  const at = ((along % edge.length) + edge.length) % edge.length;
  const side =
    edge.sides.find((each) => at <= each.from + each.length) ?? edge.sides[0];
  if (side === undefined) {
    return [0, 0];
  }
  const share = (at - side.from) / side.length;
  return [side.x + side.dx * share, side.y + side.dy * share];
};

/**
 * Where a grain comes in from: dust and the ring's grains anywhere in the halo, the open sand round
 * the mark; an edge's grain from a haze round a point of the parts' edges, anywhere along them
 * alike, so each settles near where it came in and the edges fill evenly, rather than gather at
 * the corners from all the open sand round them.
 */
const scatterFor = (placed: Placed, role: Role): Point => {
  if (role !== "edge") {
    return inHalo(placed);
  }
  const lines = placed.edges.reduce((sum, edge) => sum + edge.length, 0);
  let along = Math.random() * lines;
  const edge =
    placed.edges.find((each) => {
      along -= each.length;
      return along <= 0;
    }) ?? placed.edges[0];
  if (edge === undefined) {
    return inHalo(placed);
  }
  const [x, y] = pointAlong(edge, along + edge.length);
  const angle = Math.random() * Math.PI * 2;
  const reach = Math.random() ** 2 * placed.ring * scatterReach;
  return [x + Math.cos(angle) * reach, y + Math.sin(angle) * reach];
};

interface Scene {
  width: number;
  height: number;
  pointer: { x: number; y: number } | undefined;
  press: number;
  /** How much the sand shakes, 0 to 1: all of it while it gathers or is parted, none once still. */
  stir: number;
}

/** The sand for `placed`: its grains, a step of them, and drawing them. */
const sandFor = (scene: Scene, first: Placed) => {
  let placed = first;
  const lines = first.edges.reduce((sum, edge) => sum + edge.length, 0);
  const count = Math.max(
    fewestGrains,
    Math.min(mostGrains, Math.round(lines * grainsPerLinePixel))
  );
  const grains: Grain[] = Array.from({ length: count }, (_, index) => {
    const share = index % 100;
    let role: Role = "dust";
    if (share < edgeShare) {
      role = "edge";
    } else if (share < edgeShare + ringShareOfGrains) {
      role = "ring";
    }
    // Most grains close to their line, a few further out: the band's edge is soft. An edge's
    // grain rests outside its edge, a ring's either side of the ring.
    const away = Math.random() ** 1.6;
    const side = role === "ring" && Math.random() < 0.5 ? -1 : 1;
    const [x, y] = scatterFor(placed, role);
    return {
      x,
      y,
      // Mostly fine, a few coarse.
      size: 0.8 + Math.random() ** 2 * 0.9,
      role,
      rest: side * away * restBand,
      shade: (0.6 + Math.random() * 0.4) * (1 - away * 0.35),
      off: Number.POSITIVE_INFINITY,
    };
  });
  /** How many grains on the edges and the ring were further than `settledOff` from their line, last step. */
  let unsettled = count;
  const lined = grains.filter((grain) => grain.role !== "dust").length;
  // `rate` is how much of a step this frame is: 1 at thirty frames a second, a half at sixty. The
  // slide towards the line goes with it; the shake is a random walk, so it goes with its root, and
  // with how stirred the sand is: none once it is still.
  const step = (rate = 1): void => {
    const walk = Math.sqrt(rate) * scene.stir;
    const hand = scene.press > 0.01 ? scene.pointer : undefined;
    unsettled = 0;
    for (const grain of grains) {
      const near = nearest(placed, grain.x, grain.y);
      // Away from the nearest edge, one pixel long.
      const ux = near.distance > 0 ? (grain.x - near.x) / near.distance : 0;
      const uy = near.distance > 0 ? (grain.y - near.y) / near.distance : 0;
      // How far to go towards that edge (back from it, below nought): an edge's grain to its
      // place just off the edge; a ring's to its place by the ring outside the mark, or to the
      // edge from within it and the gaps between its parts; dust nowhere.
      let off = 0;
      if (grain.role === "edge") {
        off = near.distance - grain.rest;
      } else if (grain.role === "ring") {
        off =
          !near.inside && near.distance > placed.ring / 2
            ? near.distance - placed.ring - grain.rest
            : near.distance + 1;
      }
      grain.off = Math.abs(off);
      if (grain.role !== "dust" && grain.off > settledOff) {
        unsettled += 1;
      }
      const pull =
        Math.sign(off) * Math.min(Math.abs(off) * pullShare, mostPull) * rate;
      // The plate's shake: more for a grain far from its line, a tremble on it; dust drifts.
      const moving = grain.role === "dust" ? 0.35 : Math.min(1, grain.off / 16);
      const shake = (restTremble + moving * moveShake) * walk;
      const angle = Math.random() * Math.PI * 2;
      // Along the line, so the grains spread evenly on it rather than gather in clumps.
      const slide =
        grain.role === "dust" ? 0 : (Math.random() - 0.5) * lineSlide * walk;
      grain.x += -ux * pull + Math.cos(angle) * shake - uy * slide;
      grain.y += -uy * pull + Math.sin(angle) * shake + ux * slide;
      if (hand !== undefined) {
        const px = grain.x - hand.x;
        const py = grain.y - hand.y;
        const away = Math.hypot(px, py);
        if (away < partReach && away > 0) {
          const close = 1 - away / partReach;
          const push = (close * close * partPush * scene.press * rate) / away;
          grain.x += px * push;
          grain.y += py * push;
        }
      }
      // Out of the halo, a grain comes back somewhere in it: dust as it drifts out, any other as
      // the pointer pushes it out.
      if (haloAt(placed, grain.x, grain.y) > 1) {
        const [x, y] = scatterFor(placed, grain.role);
        grain.x = x;
        grain.y = y;
      }
    }
  };
  const draw = (ctx: CanvasRenderingContext2D, colour: string): void => {
    ctx.clearRect(0, 0, scene.width, scene.height);
    // The grains, each as settled as it is and in its own shade: faint on its way, clearer on its
    // line; dust fainter still, and fading out towards the halo's edge.
    ctx.fillStyle = colour;
    for (const grain of grains) {
      if (grain.role === "dust") {
        const out = Math.min(1, haloAt(placed, grain.x, grain.y));
        ctx.globalAlpha = 0.2 * grain.shade * (1 - out * out);
      } else {
        const settled = 1 - Math.min(1, grain.off / 10);
        ctx.globalAlpha = (0.08 + 0.42 * settled) * grain.shade;
      }
      ctx.fillRect(grain.x, grain.y, grain.size, grain.size);
    }
    ctx.globalAlpha = 1;
  };
  /** Whether the edges' and the ring's grains, all but a few, rest on their lines: the sand is settled. */
  const settled = (): boolean => unsettled * 1000 <= lined * settledShare;
  /** Places the mark again for a canvas resized, the grains moved with it, so it stays whole. */
  const resize = (width: number, height: number): void => {
    const across = width / scene.width;
    const down = height / scene.height;
    for (const grain of grains) {
      grain.x *= across;
      grain.y *= down;
    }
    scene.width = width;
    scene.height = height;
    placed = place(width, height);
  };
  return { step, draw, resize, settled };
};

/** Draws Grasp's mark in sand on `element`, run and held by SandMark (sand-mark.tsx). */
export const startSandMark = (
  element: HTMLCanvasElement,
  /** Reduced motion: one settled picture, no loop. */
  still: boolean
): Drawing => {
  const ctx = element.getContext("2d");
  if (ctx === null) {
    return nothingDrawn;
  }
  const box = element.getBoundingClientRect();
  const scene: Scene = {
    width: Math.max(1, box.width),
    height: Math.max(1, box.height),
    pointer: undefined,
    press: 0,
    stir: 1,
  };
  const sand = sandFor(scene, place(scene.width, scene.height));
  // With reduced motion, the settled mark at once: nothing gathers, nothing runs.
  if (still) {
    for (let index = 0; index < settleSteps; index += 1) {
      sand.step();
    }
  }
  // The canvas takes its grains' colour from its own style, so it follows the theme. Read every
  // `colourFrames` frames, not each one.
  let colour: string | undefined;
  let readFor = 0;
  const colourNow = (): string => {
    if (colour === undefined || readFor <= 0) {
      colour = getComputedStyle(element).color;
      readFor = colourFrames;
    }
    readFor -= 1;
    return colour;
  };
  let last = performance.now();
  // The frame asked for, 0 while none is: the sand is still, or out of view.
  let frame = 0;
  let running = false;
  let pointing = false;
  const paint = (): void => {
    sand.draw(ctx, colourNow());
  };
  const fit = (): void => {
    const size = element.getBoundingClientRect();
    const ratio = Math.min(devicePixelRatio, mostRatio);
    element.width = Math.max(1, Math.round(size.width * ratio));
    element.height = Math.max(1, Math.round(size.height * ratio));
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    sand.resize(Math.max(1, size.width), Math.max(1, size.height));
    // Sizing the canvas clears it: drawn again at once, so no frame is bare.
    paint();
  };
  // Each frame the press follows the pointer, and the shake follows whether anything stirs the
  // sand: the pointer near it, its press not yet gone, grains not yet on their lines. Once nothing
  // does and the shake has eased out, no next frame is asked for: the picture holds as it is.
  const loop = (now: number): void => {
    frame = 0;
    const rate = Math.max(0, Math.min(now - last, longestMs)) / stepMs;
    last = now;
    const ease = (share: number): number => 1 - (1 - share) ** rate;
    scene.press += ((pointing ? 1 : 0) - scene.press) * ease(pressEase);
    const stirred = pointing || scene.press > 0.01 || !sand.settled();
    scene.stir += ((stirred ? 1 : 0) - scene.stir) * ease(stirEase);
    sand.step(rate);
    paint();
    if (stirred || scene.stir > 0.01) {
      frame = requestAnimationFrame(loop);
    } else {
      scene.stir = 0;
    }
  };
  /** Asks for the next frame, while the mark is in view and none is asked for yet. */
  const wake = (): void => {
    if (running && frame === 0) {
      last = performance.now();
      frame = requestAnimationFrame(loop);
    }
  };
  // The pointer stirs the sand only near the mark: within the reach it parts the sand over, of the
  // canvas's box. Anywhere else on the page it leaves it still.
  const point = (event: PointerEvent): void => {
    const size = element.getBoundingClientRect();
    const x = event.clientX - size.left;
    const y = event.clientY - size.top;
    scene.pointer = { x, y };
    pointing =
      x > -partReach &&
      y > -partReach &&
      x < size.width + partReach &&
      y < size.height + partReach;
    if (pointing) {
      wake();
    }
  };
  const leave = (): void => {
    pointing = false;
  };
  const resized = new ResizeObserver(fit);
  resized.observe(element);
  fit();
  const run = (on: boolean): void => {
    if (still || on === running) {
      return;
    }
    running = on;
    if (on) {
      wake();
      window.addEventListener("pointermove", point);
      document.documentElement.addEventListener("pointerleave", leave);
    } else {
      cancelAnimationFrame(frame);
      frame = 0;
      window.removeEventListener("pointermove", point);
      document.documentElement.removeEventListener("pointerleave", leave);
    }
  };
  return {
    run,
    stop: () => {
      run(false);
      resized.disconnect();
    },
  };
};
