import { clamp, mix } from "../agents/orb/engine.ts";

// Stephen snaps his fingers and a card of the summary changes (summary.tsx): the light of it, drawn
// on one canvas over the page. A crack where his fingers part, a spark from there to each card in
// one swing, and stars off the card as it comes round with its new words. What he does himself is a
// way of his (stephen-moves.ts), his hand a film of eight frames (stephen-snap.webp).

/** In ms from the moment he raises his hand. */
export const snapBeats = {
  /** His fingers part. */
  snap: 500,
  /** The spark is at the card, which turns away. */
  hit: 900,
  /** Edge on, where its words change. */
  swap: 1080,
  /** It has come round, and the last of the stars are gone. */
  done: 2000,
};

interface Point {
  x: number;
  y: number;
}
interface Box extends Point {
  width: number;
  height: number;
}

/** The same spread each time: nothing here is left to chance. */
const spread = (seed: number) => {
  const wave = Math.sin(seed * 127.1 + 11.7) * 43_758.545;
  return wave - Math.floor(wave);
};

const jade = "#36BD7F";
const gold = "#F5B83D";
const mint = "#8FE8BE";
const tints = [gold, jade, mint, "#FFD97A"];

/** Where the spark is, `t` of the way: up out of his hand, over, and down on the card. */
const swing = (from: Point, to: Point, t: number): Point => {
  const over = {
    x: mix(from.x, to.x, 0.35),
    y: Math.min(from.y, to.y) - Math.abs(from.x - to.x) * 0.12 - 60,
  };
  const u = 1 - t;
  return {
    x: u * u * from.x + 2 * u * t * over.x + t * t * to.x,
    y: u * u * from.y + 2 * u * t * over.y + t * t * to.y,
  };
};

/** A star of four points, as tall as `size` each way. */
const star = (
  pen: CanvasRenderingContext2D,
  { x, y }: Point,
  size: number,
  turn: number
) => {
  pen.save();
  pen.translate(x, y);
  pen.rotate(turn);
  pen.beginPath();
  pen.moveTo(0, -size);
  for (let at = 1; at <= 4; at += 1) {
    const angle = (at * Math.PI) / 2;
    pen.quadraticCurveTo(0, 0, Math.sin(angle) * size, -Math.cos(angle) * size);
  }
  pen.fill();
  pen.restore();
};

const glow = (
  pen: CanvasRenderingContext2D,
  { x, y }: Point,
  size: number,
  colour: string,
  strength: number
) => {
  const light = pen.createRadialGradient(x, y, 0, x, y, size);
  light.addColorStop(0, colour);
  light.addColorStop(1, `${colour}00`);
  pen.globalAlpha = strength;
  pen.fillStyle = light;
  pen.fillRect(x - size, y - size, size * 2, size * 2);
};

/** His fingers part: short lines flying off them, a flash, and a few stars. */
const crack = (pen: CanvasRenderingContext2D, at: Point, ms: number) => {
  const t = clamp(ms / 420);
  if (ms < 0 || t >= 1) {
    return;
  }
  const out = 1 - (1 - t) ** 3;
  glow(pen, at, 12 + 25 * out, gold, 0.55 * (1 - t) ** 2);
  pen.lineCap = "round";
  pen.lineWidth = 3 * (1 - t) + 0.5;
  pen.strokeStyle = gold;
  pen.globalAlpha = 1 - t * t;
  for (let ray = 0; ray < 7; ray += 1) {
    const angle = -Math.PI * (0.08 + 0.145 * ray);
    const far = 9 + 17 * out + (ray % 2) * 5;
    const near = mix(5, far, t);
    pen.beginPath();
    pen.moveTo(at.x + Math.cos(angle) * near, at.y + Math.sin(angle) * near);
    pen.lineTo(at.x + Math.cos(angle) * far, at.y + Math.sin(angle) * far);
    pen.stroke();
  }
};

/** The spark on its way to a card, and what it sheds. */
const comet = (
  pen: CanvasRenderingContext2D,
  from: Point,
  to: Point,
  ms: number
) => {
  const span = snapBeats.hit - snapBeats.snap;
  if (ms < 0 || ms > span + 520) {
    return;
  }
  const way = (at: number) => swing(from, to, clamp(at / span) ** 1.35);
  for (let mote = 0; mote < 30; mote += 1) {
    const shed = (mote / 30) * span;
    const age = (ms - shed) / 520;
    if (age > 0 && age < 1) {
      const at = way(shed);
      const size = (2.4 + 5 * spread(mote)) * (1 - age);
      pen.globalAlpha = 1 - age;
      pen.fillStyle = tints[mote % tints.length] ?? gold;
      star(
        pen,
        {
          x: at.x + (spread(mote + 40) - 0.5) * 34 * age,
          y: at.y + (spread(mote + 80) - 0.5) * 20 * age + 26 * age * age,
        },
        size,
        age * 3 + mote
      );
    }
  }
  if (ms > span) {
    return;
  }
  pen.lineCap = "round";
  for (let link = 0; link < 16; link += 1) {
    const a = way(ms - link * 9);
    const b = way(ms - (link + 1) * 9);
    pen.globalAlpha = (1 - link / 16) * 0.8;
    pen.lineWidth = 5 * (1 - link / 16) + 0.5;
    pen.strokeStyle = link < 5 ? gold : jade;
    pen.beginPath();
    pen.moveTo(a.x, a.y);
    pen.lineTo(b.x, b.y);
    pen.stroke();
  }
  const head = way(ms);
  glow(pen, head, 26, gold, 0.85);
  pen.globalAlpha = 1;
  pen.fillStyle = "#FFF6DC";
  star(pen, head, 11, ms / 90);
};

/** The card comes round: light behind it, and stars off its edges, up and away and then down. */
const burst = (pen: CanvasRenderingContext2D, card: Box, ms: number) => {
  const span = 900;
  if (ms < 0 || ms > span) {
    return;
  }
  const t = ms / span;
  const middle = { x: card.x + card.width / 2, y: card.y + card.height / 2 };
  const count = 34;
  for (let mote = 0; mote < count; mote += 1) {
    const angle = ((mote + 0.6 * spread(mote)) / count) * Math.PI * 2;
    const edge =
      1 /
      Math.max(
        Math.abs(Math.cos(angle)) / (card.width / 2),
        Math.abs(Math.sin(angle)) / (card.height / 2)
      );
    const far = edge - 14 + (26 + 74 * spread(mote + 7)) * (1 - (1 - t) ** 3);
    const life = 0.6 + 0.4 * spread(mote + 31);
    const age = t / life;
    if (age < 1) {
      pen.globalAlpha = 1 - age ** 3;
      pen.fillStyle = tints[mote % tints.length] ?? gold;
      star(
        pen,
        {
          x: middle.x + Math.cos(angle) * far,
          y: middle.y + Math.sin(angle) * far + 34 * t * t,
        },
        (5 + 10 * spread(mote + 3)) * (1 - 0.75 * age),
        mote + t * 2.4
      );
    }
  }
};

/**
 * Draws one snap from `fingers` to the `cards` over the page, each a box on the canvas, and clears
 * up after itself. Returns what cuts it short.
 */
export const playSnap = (
  canvas: HTMLCanvasElement,
  fingers: Point,
  cards: readonly Box[]
): (() => void) => {
  const pen = canvas.getContext("2d");
  let frame = 0;
  if (pen === null) {
    return () => {
      // Nothing to draw on: the card changes all the same.
    };
  }
  const sharp = Math.min(2, window.devicePixelRatio || 1);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  canvas.width = width * sharp;
  canvas.height = height * sharp;
  const start = performance.now();
  const draw = (now: number) => {
    const ms = now - start;
    pen.setTransform(sharp, 0, 0, sharp, 0, 0);
    pen.clearRect(0, 0, width, height);
    for (const card of cards) {
      burst(pen, card, ms - snapBeats.swap);
      comet(
        pen,
        fingers,
        { x: card.x + card.width / 2, y: card.y + card.height / 2 },
        ms - snapBeats.snap
      );
    }
    crack(pen, fingers, ms - snapBeats.snap);
    if (ms < snapBeats.done) {
      frame = requestAnimationFrame(draw);
    }
  };
  frame = requestAnimationFrame(draw);
  return () => {
    cancelAnimationFrame(frame);
    pen.clearRect(0, 0, canvas.width, canvas.height);
  };
};
