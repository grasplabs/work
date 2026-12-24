// A Soul's head by itself: facing front, or alive, with a repertoire of short acts and rests between
// them. Each Soul has acts of its own.
import { acts, blink } from "./acts.ts";
import type { ActName, HeadPose, Ways } from "./acts.ts";
import type { HeadName } from "./build.ts";
import { createDots, melts } from "./dots.ts";
import { createFeeling } from "./feeling.ts";
import type { Numbers } from "./head.ts";
import type { Box, Matrix } from "./numbers.ts";
import { createPlayer, motionless } from "./player.ts";
import type { Player, SoulDesign } from "./player.ts";
import { ask, leave, room, stampRaw } from "./sheet.ts";
import type { Turn } from "./sheet.ts";
import { tempers } from "./temper.ts";

const { ceil, cos, floor, max, min, round, sin } = Math;
const TAU = Math.PI * 2;
// Narrow at this size, a head gets eyes as much smaller and closer: never much over half its width.
const EYES: Record<HeadName, number> = {
  reed: 0.6,
  bud: 0.72,
  cairn: 0.72,
  kite: 0.72,
  peach: 0.8,
  flare: 0.86,
  puff: 0.9,
  drift: 0.92,
  veil: 0.93,
};
const SMALL: Partial<Record<HeadName, number>> = {
  puff: 1.55,
  cairn: 1.5,
  flare: 1.2,
};
// So that all read equally big.
const SIZE: Partial<Record<HeadName, number>> = {
  flare: 0.82,
  reed: 0.9,
  drift: 1.12,
  bud: 0.92,
  puff: 1.05,
  kite: 0.94,
};
// Words may stand beside a head: nothing of it goes further right of its middle than this, for a head of 28.
const ROOM = 15;
const sharpness = () => min(3, window.devicePixelRatio);

/** How far right of the middle the head reaches as it is posed: its box as an ellipse, crown included. */
const reachOf = (
  { rot, sx, sy }: HeadPose,
  wide: number,
  high: number
): number => {
  let most = 0;
  for (let i = 0; i < 24; i += 1) {
    const q = (i / 24) * TAU;
    const y = high * sin(q) * (sin(q) < 0 ? 1.2 : 1) - high;
    most = max(most, wide * cos(q) * 1.16 * sx * cos(rot) - y * sy * sin(rot));
  }
  return most;
};

const facing = (): HeadPose => ({
  x: 0,
  y: 0,
  sx: 1,
  sy: 1,
  rot: 0,
  yaw: 0,
  pitch: 0,
  roll: 0,
  L: 1,
  R: 1,
  gx: 0,
  gy: 0,
  size: 1,
  uneven: 0,
  smile: 0,
  ball: 0,
  drop: 0,
  part: 0,
  bob: 0,
  bobs: 0,
});

/** Where a head is drawn: `size` px big, on a canvas 2.5 times that, so its hops have room. */
interface HeadPaper {
  canvas: HTMLCanvasElement;
  size: number;
  /** Set once it has been drawn there. */
  drawn: boolean;
}

/** A head at work: `mountHead` makes one. */
export interface Head {
  /** The act under way. */
  readonly act: ActName | null;
  /** It faces front and nothing of it moves: it looks as its still does. */
  readonly front: boolean;
  /** Its player is there: until then a step does nothing. */
  readonly ready: boolean;
  /** Someone points at it, or there is something new beside it: a glance, a small start. */
  notice: () => void;
  /** It turns into three dots and back, over a wait: under way it is never broken off. */
  dots: () => void;
  /** Starts no act of its own for so many seconds. */
  quiet: (seconds: number) => void;
  /** Whether it has its own small movement, which comes and goes gently, and whether it starts acts of its own. */
  live: (on: boolean, acts: boolean) => void;
  step: (seconds: number) => void;
  /** Pass the same paper for each frame of a moving head. */
  draw: (paper: HeadPaper) => void;
  stop: () => void;
}

/** Its turn on the sheet (sheet.ts): drawn at twice the size it is shown at, facing up, and turned from there. */
const turnOf = (
  { soul, colours }: SoulDesign & { soul: HeadName },
  player: Player,
  poseNow: () => HeadPose,
  out: HeadPaper
): Turn => {
  const none: Box = [0, 0, 0, 0];
  const raw = {
    px: 480,
    box: none,
    at: { x: 0, y: 0 },
    draw: () => {
      player.drawHead(raw.px, raw.box);
    },
  };
  const m: Matrix = [1, 0, 0, 1, 0, 0];
  const paper = out.canvas.getContext("2d");
  /** Where its middle is and half its size, as shares of its square, as it faced first. */
  const first = player.measureHead(raw.px);
  const bx = first.x / raw.px;
  const by = first.y / raw.px;
  const rw = (first.rr * first.scale) / raw.px;
  const rh = (first.hh * first.scale) / raw.px;
  let sized = false;
  let larger = false;
  let dots: ReturnType<typeof createDots> | undefined;
  /** How wide and high it is on its canvas, and how far it is moved clear of the words. */
  let full = 0;
  let aside = 0;
  const turn: Turn = {
    px: 0,
    box: [0, 0, 0, 0],
    at: { x: 0, y: 0 },
    raw,
    ready: () => true,
    measure: () => {
      const p = poseNow();
      const sharp = sharpness();
      const unit = out.size * sharp;
      const foot = unit * 0.5;
      const wide = round(out.size * 2.5 * sharp);
      full = round(
        min((foot / (0.42 * rw + 0.58 * rh)) * (SIZE[soul] ?? 1), foot / rw)
      );
      turn.px = wide;
      if (!sized) {
        sized = true;
        raw.px = full > 520 ? full : full * 2;
      }
      const { px } = raw;
      const { x: hx, y: hy, reach: far } = player.measureHead(px);
      const left = max(0, floor(hx - far));
      const top = max(0, floor(hy - far));
      raw.box = [
        left,
        top,
        ceil(min(px, hx + far)) - left,
        ceil(min(px, hy + far)) - top,
      ];
      const high = rh * full;
      aside =
        (1 - p.ball) *
        max(
          0,
          reachOf(p, rw * full, high) +
            p.x * unit -
            (ROOM * out.size * sharp) / 28
        );
      // Melting, it is taken as it was drawn first, and turned as it melts.
      if (melts(p)) {
        turn.raw = null;
        turn.px = px;
        turn.box = raw.box;
        return;
      }
      turn.raw = raw;
      // At this size a head stretched as far as the big one does is no longer that head.
      const sx = max(0.92, p.sx);
      const sy = min(1.12, p.sy);
      const k = full / px;
      const c = cos(p.rot);
      const s = sin(p.rot);
      larger = k * min(sx, sy) > 1;
      m[0] = c * sx * k;
      m[1] = s * sx * k;
      m[2] = -s * sy * k;
      m[3] = c * sy * k;
      m[4] =
        wide / 2 +
        p.x * unit -
        aside +
        s * sy * high -
        m[0] * bx * px -
        m[2] * by * px;
      m[5] =
        wide / 2 +
        p.y * unit +
        high -
        c * sy * high -
        m[1] * bx * px -
        m[3] * by * px;
      const [x, y, w, h] = raw.box;
      const corners = [
        [x, y],
        [x + w, y],
        [x, y + h],
        [x + w, y + h],
      ] as const;
      const xs = corners.map(([a, b]) => m[0] * a + m[2] * b + m[4]);
      const ys = corners.map(([a, b]) => m[1] * a + m[3] * b + m[5]);
      const X = max(0, floor(min(...xs)));
      const Y = max(0, floor(min(...ys)));
      turn.box = [
        X,
        Y,
        max(1, min(wide, ceil(max(...xs))) - X),
        max(1, min(wide, ceil(max(...ys))) - Y),
      ];
    },
    draw: () => {
      if (turn.raw === null) {
        raw.draw();
      } else {
        stampRaw(m, raw, larger);
      }
    },
    show: (sheet, sx, sy) => {
      const { canvas } = out;
      const [x, y, w, h] = turn.box;
      if (paper === null) {
        return;
      }
      const sharp = sharpness();
      const wide = round(out.size * 2.5 * sharp);
      if (canvas.width !== wide) {
        canvas.width = wide;
        canvas.height = wide;
      }
      if (turn.raw !== null) {
        paper.globalCompositeOperation = "copy";
        paper.drawImage(sheet, sx, sy, w, h, x, y, w, h);
        return;
      }
      const k = full / turn.px;
      paper.globalCompositeOperation = "source-over";
      paper.clearRect(0, 0, wide, wide);
      paper.save();
      paper.translate(-aside, 0);
      dots ??= createDots(colours);
      dots(poseNow(), {
        context: paper,
        wide,
        unit: out.size * sharp,
        halfWide: rw * full,
        halfHigh: rh * full,
        head: (to) => {
          to.drawImage(
            sheet,
            sx,
            sy,
            w,
            h,
            x * k - bx * full,
            y * k - by * full,
            w * k,
            h * k
          );
        },
      });
      paper.restore();
    },
    shown: () => {
      out.drawn = true;
    },
  };
  return turn;
};

/** `lids`: how far open its eyes are, 0 to 1. It faces front and holds still until `live(true)`. */
export const mountHead = (
  design: SoulDesign & { soul: HeadName },
  { seed = 5, lids = 1 }: { seed?: number; lids?: number } = {}
): Head => {
  const { soul } = design;
  const temper = tempers[soul].head;
  const feels = createFeeling({
    tint: design.colours,
    strength: 0.8,
    depth: 0.45,
  });
  const eyes = EYES[soul];
  let random = (seed * 7919) % 2_147_483_647;
  const chance = () => {
    random = (random * 16_807) % 2_147_483_647;
    return random / 2_147_483_647;
  };
  // How much of its own small movement it has, and is to have.
  let alive = 0;
  let wanted = 0;
  let performs = false;
  let player: Player | undefined;
  let pose = facing();
  let t = 0;
  let clock = 0;
  let until = 0.5;
  let act: ActName | null = null;
  let from = 0;
  let felt = false;
  let ways: Ways = { side: 1, beat: temper.beat, bounce: temper.bounce };
  let count = 0;
  let recent: ActName[] = [];

  const posed = (u: Numbers) => {
    const p = pose;
    u.uReach = [0, 0];
    u.uSway = 0;
    u.uTurn = [p.yaw, p.pitch, p.roll];
    u.uOpen = [max(0.04, p.L), max(0.04, p.R)];
    u.uGaze = [p.gx, p.gy];
    u.uEyeSize *= (SMALL[soul] ?? 1.14) * p.size * eyes;
    const [out, up, halfWide, halfTall] = u.uEye;
    u.uEye = [out * eyes, up, halfWide, halfTall];
    feels.paint(u);
    // At this size the coat and the eyes' glow only blur: the head is drawn sharp.
    u.uFur = 0;
    u.uGlow = 0;
    const [wide, tall, tilt, uneven] = u.uEyeForm;
    u.uEyeForm = [
      wide + (1.35 - wide) * min(1, max(0, p.smile)) * 0.8,
      tall,
      tilt,
      uneven + p.uneven,
    ];
  };
  const start = (name: ActName) => {
    // What it felt in the act this one cuts short goes with that.
    if (felt) {
      feels.feel("calm");
    }
    act = name;
    from = t;
    felt = false;
    ways = { ...ways, side: chance() < 0.5 ? -1 : 1 };
  };
  // Its own acts come round every second or third time; the same one never twice in a row.
  const choose = (): ActName => {
    const own = count % 3 === 0 || chance() < 0.12;
    count += 1;
    let pool = (own ? temper.own : temper.shared).filter(
      (name) => !recent.includes(name)
    );
    if (pool.length === 0) {
      pool = temper.shared.filter((name) => name !== recent[0]);
    }
    const name = pool[floor(chance() * pool.length)] ?? "ponder";
    recent = [name, ...recent].slice(0, 2);
    return name;
  };
  /** What the act under way does to it now. */
  const perform = (name: ActName) => {
    const [seconds, run, feeling, amount, when = 0.1] = acts[name];
    const u = t - from;
    run(pose, u, ways);
    if (feeling !== undefined && !felt && u >= when) {
      felt = true;
      feels.feel(feeling, amount);
    }
    if (u >= seconds) {
      if (feeling !== undefined) {
        feels.feel("calm");
        felt = false;
      }
      act = null;
      until = t + temper.rest * (1.3 + chance() * 1.6);
    }
  };
  /** Between acts it still lives: breath, a small drift, a blink now and then. */
  const live = (dt: number) => {
    const p = pose;
    alive += max(-3 * dt, min(3 * dt, wanted - alive));
    const breath = alive * sin(clock * 1.9);
    p.sy *= 1 + 0.012 * breath;
    p.sx *= 1 - 0.007 * breath;
    p.rot += alive * 0.022 * sin(clock * 0.83);
    p.yaw += alive * 0.07 * sin(clock * 0.71 + seed);
    p.pitch += alive * 0.05 * sin(clock * 1.07 + seed);
    if (act === null && alive > 0.5) {
      blink(p, (clock + seed * 0.7) % 4.3, 3.9, 0.055);
    }
    p.L *= lids;
    p.R *= lids;
  };

  const turns = new Map<HeadPaper, Turn>();
  return {
    get act() {
      return act;
    },
    get front() {
      return act === null && alive === 0;
    },
    get ready() {
      return player !== undefined;
    },
    notice: () => {
      if (act !== "dots") {
        start("notice");
      }
    },
    dots: () => {
      start("dots");
    },
    quiet: (seconds) => {
      until = max(until, t + seconds);
    },
    live: (on, plays) => {
      wanted = on ? 1 : 0;
      performs = plays;
    },
    step: (dt) => {
      // A page full of them starts one after the other, a few a frame.
      if (player === undefined) {
        if (!motionless() && !room()) {
          return;
        }
        player = createPlayer(design, { aura: 0, spacing: 0.96, pose: posed });
      }
      t += dt * temper.tempo;
      clock += dt;
      pose = facing();
      if (performs && act === null && t >= until) {
        start(choose());
      }
      if (act !== null) {
        perform(act);
      }
      live(dt);
      feels.step(dt);
      player.step(dt);
    },
    draw: (paper) => {
      if (player === undefined) {
        return;
      }
      const turn =
        turns.get(paper) ?? turnOf(design, player, () => pose, paper);
      turns.set(paper, turn);
      ask(turn);
    },
    stop: () => {
      for (const turn of turns.values()) {
        leave(turn);
      }
    },
  };
};
