// What a figure stands on, and how it is seen and painted there. The framing
// is the engine's own app's (engine/frame.js), so that it is the same Soul on
// every canvas.
import { camera, mix, smooth } from "#engine/film/math.js";
import { formOf } from "#engine/film/shapes.js";
import type { Run, Soul } from "#engine/film/soul.js";
import { headOf } from "#engine/film/working.js";
import { lens, roomOf, viewOf } from "#engine/frame.js";
import type { Lens } from "#engine/frame.js";

const { atan, exp, hypot, max } = Math;

/** How much of its square stays free over it. */
const TOP = 0.08;
/** What it stands on, and how it is painted there. */
export interface Floor {
  /** How much of its square stays free at either side. */
  side: number;
  /** Where the floor is, from the top of its square. */
  foot: number;
  /**
   * Its shadow and its light lie on that and go on past its square, so its
   * picture does: so many times as wide and as high.
   */
  more: readonly [number, number];
  /** Over so much of its picture they run out at either side. */
  sides: number;
  /** How far the light round it reaches, as a share of the usual. */
  reach: number;
  /** How dark it is there, from 0 to 1; as dark as the page where it isn't said. */
  night?: number;
}
const onPage: Floor = {
  side: 0.09,
  foot: 474 / 512,
  more: [1.35, 1.14],
  sides: 0.16,
  reach: 0.7,
};
/** The page itself, a plate in its own colours, which is half light and half dark, a stage of its own, which it can come in on, or none: only its head is there, as large as its square. */
export type Ground = "none" | "page" | "plate" | "stage";
export const grounds: Record<Ground, Floor> = {
  none: { side: 0, foot: 1, more: [2.5, 2.5], sides: 0.2, reach: 0.4 },
  page: onPage,
  plate: { ...onPage, side: 0.135, reach: 0.45, night: 0.5 },
  stage: { side: 0, foot: 0.947, more: [2.6, 1.16], sides: 0.12, reach: 1 },
};
/** On its stage, so much of its square its head comes up to, and what grows on that. */
const STAGED = { head: 0.74, all: 0.83 } as const;

/** How it is seen. */
export interface Framing {
  /** So much of the engine's stage a square of it shows, which is all of it. */
  view: number;
  /** How high the middle of that is. */
  mid: number;
  /** How far in front of its feet that is: a head by itself hangs there. */
  deep: number;
}
export const framingOf = (name: string, ground: Ground): Framing => {
  if (ground === "none") {
    const { size, middle, deep } = headOf(name).view;
    return { view: size, mid: middle, deep };
  }
  const { side, top } = roomOf(name);
  const { high, mid } = viewOf(name);
  if (ground === "stage") {
    // As large as that is high.
    const { build, skull } = formOf(name);
    const { seat, size = 1, hover = 0 } = build;
    const head = (seat[1] + 2 * skull.half[1]) * size + hover;
    return { view: max(head / STAGED.head, top / STAGED.all), mid, deep: 0 };
  }
  const { side: free, foot } = grounds[ground];
  return {
    view: max(high, (2 * side) / (1 - 2 * free), top / (foot - TOP)),
    mid,
    deep: 0,
  };
};
/** Where a head-only figure's head sits now, including while the rig turns into another shape (`working.js`). */
export const headFraming = (soul: Soul): Framing => {
  const from = headOf(soul.name);
  const to = soul.rig.next ? headOf(soul.rig.next.name) : from;
  if (from === to) {
    const { size, middle, deep } = from.view;
    return { view: size, mid: middle, deep };
  }
  const { size, hover, seat, half } = soul.rig.now;
  const k = smooth(1, 2.5, soul.front);
  return {
    view: size * mix(from.size * from.room, to.size * to.room, k),
    mid: hover + size * (seat[1] + half[1] + mix(from.centre, to.centre, k)),
    deep: size * seat[2],
  };
};
/** From where the engine looks at it: so far off, and a little from above. */
const FROM = { far: 12.8, over: 0.88 } as const;
/** The camera that sees it so, or, on its way from one to another, as `seen`. */
export const lensOn = (
  name: string,
  ground: Ground,
  { view, mid, deep } = framingOf(name, ground)
): Lens =>
  ground === "none"
    ? (aspect, { more: [, up] = [1, 1] } = {}) =>
        camera(
          [0, mid + FROM.over, deep + FROM.far],
          [0, mid, deep],
          2 * atan((view * up) / 2 / hypot(FROM.far, FROM.over)),
          aspect
        )
    : lens(view, grounds[ground].foot, mid);

/** The nearer to its edge, the less further it goes. */
const keep = (at: number, most: number): number =>
  at < most - 0.3 ? at : most - 0.3 * exp((most - 0.3 - at) / 0.3);
/** The act, its hands kept on the card, however large a gesture. */
export const within = (
  name: string,
  view: number,
  { side: free, foot }: Floor
): ((run: Run) => Run) => {
  const { arms } = formOf(name).build;
  const usual = formOf("cairn").build.arms;
  // Acts are said in Cairn's measures.
  const long = (arms.upper + arms.fore) / (usual.upper + usual.fore);
  const { size } = roomOf(name);
  const side =
    usual.shoulder[0] +
    ((view * (0.5 - free * 0.7)) / size - 0.16 * arms.hand - arms.shoulder[0]) /
      long;
  const high =
    usual.shoulder[1] +
    ((view * (foot - TOP * 0.7)) / size - 0.4 * arms.hand - arms.shoulder[1]) /
      long;
  return (run) => (t, p, me) => {
    run(t, p, me);
    p.Lx = keep(p.Lx ?? 0, side);
    p.Rx = keep(p.Rx ?? 0, side);
    p.Ly = keep(p.Ly ?? 0, high);
    p.Ry = keep(p.Ry ?? 0, high);
  };
};

/** Whether the page is dark where it stands: there the words are light. A browser may write their colour in any of these ways. */
export const nightAt = (host: Element): number => {
  const { color } = getComputedStyle(host);
  const [a = 0, b = 0, c = 0] = (
    color.replace(/^color\(\S+/u, "").match(/-?[\d.]+/gu) ?? []
  ).map(Number);
  let light = (0.3 * a + 0.59 * b + 0.11 * c) / 255;
  if (color.startsWith("okl")) {
    light = a;
  } else if (/^l(?:ab|ch)/u.test(color)) {
    light = a / 100;
  } else if (color.startsWith("color")) {
    light *= 255;
  }
  return light > 0.6 ? 1 : 0;
};
