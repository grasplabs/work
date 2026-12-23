// A Soul as a whole figure: it breathes, shifts its weight, looks about, and now and then waves.
import { createArm } from "./arm.js";
import { bell, hold } from "./ease.js";
import { createFeeling } from "./feeling.js";
import { pace } from "./pace.js";
import { createPlayer, reduced } from "./player.js";
import { ask, leave, room } from "./sheet.js";
import { tempers } from "./temper.js";

const { PI, abs, exp, max, min, round, sin } = Math;
/** Where it stands, from the top of its square. */
const FOOT = (474 / 512) * 100;

// Each: its seconds, what it does to the pose, what its arms do, a feeling.
const acts = {
  wave: [
    2.5,
    (p, t, { beat }) => {
      const on = hold(t, 0.1, 0.56, 1.62, 2.35);
      const b = sin((t - 0.36) * beat) * hold(t, 0.3, 0.5, 1.4, 1.72);
      p.roll -= 0.085 * on + 0.03 * b;
      p.lean += -0.012 * on + 0.006 * b;
      p.bank += -0.018 * on + 0.008 * b;
      p.sy *= 1 + 0.018 * on;
      p.lookX += 0.06 * on;
      p.lookY += 0.05 * on;
    },
    [0.02, "wave"],
    "happy",
  ],
  look: [
    2.1,
    (p, t, { side }) => {
      const a = hold(t, 0.1, 0.5, 1.5, 2);
      p.gazeX += side * 0.8 * hold(t, 0, 0.1, 1.4, 1.55);
      p.lookX += side * 0.62 * a;
      p.roll += side * 0.06 * a;
      p.bank += side * 0.012 * a;
      p.lean += side * 0.01 * a;
    },
  ],
  nod: [
    1.3,
    (p, t) => {
      const n = bell(t - 0.36, 0.14) - 0.4 * bell(t - 0.66, 0.16);
      p.lookY -= 0.42 * n;
      p.sy *= 1 - 0.022 * n;
      p.sx *= 1 + 0.012 * n;
    },
  ],
  clasp: [
    2.4,
    (p, t, { side }) => {
      const a = hold(t, 0.1, 0.5, 1.7, 2.3);
      p.roll += side * 0.1 * a;
      p.lookY += 0.12 * a;
      p.sy *= 1 - 0.015 * a;
    },
    [0, "clasp"],
    "shy",
  ],
  cheer: [
    2,
    (p, t) => {
      const j = t > 0.22 && t < 0.72 ? (t - 0.22) / 0.5 : 0;
      const land = exp(-((t - 0.78) ** 2) / 0.004);
      const crouch = exp(-((t - 0.14) ** 2) / 0.006);
      p.y -= 24 * 4 * j * (1 - j);
      p.sy *= 1 - 0.07 * crouch - 0.06 * land + 0.04 * sin(PI * j);
      p.sx *= 1 + 0.05 * crouch + 0.04 * land;
      p.crest += 0.8 * hold(t, 0.2, 0.4, 1, 1.6);
      p.lookY += 0.3 * hold(t, 0.2, 0.4, 0.9, 1.4);
    },
    [0.1, "cheer"],
    "happy",
  ],
};
const ORDER = ["wave", "look", "nod", "look", "clasp", "look"];

export function mountFigure(canvas, { soul, colours }, { seed = 1 } = {}) {
  const { arms: ways, beat, strength } = tempers[soul].figure;
  const arms = ["L", "R"].map((side) => createArm(side, ways));
  const paper = canvas.getContext("2d");
  canvas.style.transformOrigin = `50% ${FOOT}%`;
  let player;
  const feels = createFeeling({
    tint: colours,
    strength,
    onFeel(name) {
      player?.feel(name);
    },
  });
  let random = (seed * 48_271) % 2_147_483_647;
  const chance = () => {
    random = (random * 16_807) % 2_147_483_647;
    return random / 2_147_483_647;
  };
  let p;
  let limbs;
  let t = 0;
  let act = null;
  let from = 0;
  let cue;
  let side = 1;
  let until = 0.8 + seed * 1.3;
  let count = seed;
  let eased = -1;
  let shown = 0;
  const want = { x: 0, y: 0, on: 0 };
  const near = { x: 0, y: 0 };

  const setNumbers = (u) => {
    const [yaw, pitch, roll] = u.uTurn;
    u.uTurn = [yaw, pitch, roll + p.roll];
    u.uOpen = [p.open, p.open];
    u.uGaze[0] += p.gazeX * 0.035;
    u.uSway += p.lean;
    feels.paint(u);
    u.uFur += 0.012 * p.crest;
  };
  // Its turn on the sheet (sheet.js). Always as sharp as for a 2x screen, whatever this one is: drawn
  // smaller, the crisp edge ate the head.
  const turn = {
    px: 0,
    box: null,
    ready: () => player.bodyReady(),
    measure() {
      turn.px = round(
        min(760, max(480, round((shown * 2) / 16) * 16)) * pace.quality
      );
      player.measureFigure(turn.px, limbs, feels.tones);
      turn.box = player.box;
    },
    draw: () => player.drawFigure(turn.px, feels.turned),
    show(sheet, x, y) {
      const { px, box } = turn;
      const [X, Y, w, h] = box;
      const f = shown / 512;
      if (canvas.width !== px) {
        canvas.width = canvas.height = px;
      }
      paper.globalCompositeOperation = "copy";
      paper.drawImage(sheet, x, y, w, h, X, Y, w, h);
      canvas.style.transform = `translate(${p.x * f}px,${p.y * f}px) rotate(${p.bank}rad) scale(${p.sx},${p.sy})`;
    },
  };
  return {
    get act() {
      return act;
    },
    /** At ease: nothing plays, it looks at nobody and its eyes are open. */
    get settled() {
      return (
        act === null &&
        t > 0.4 &&
        t - eased > 1.4 &&
        p.open > 0.97 &&
        abs(near.x) + abs(near.y) < 0.03
      );
    },
    do(name) {
      act = name;
      from = t;
      side = chance() < 0.5 ? -1 : 1;
      [, , cue] = acts[name];
      const feeling = acts[name][3];
      if (feeling) {
        feels.feel(feeling, 0.7);
      }
    },
    look(x, y, on) {
      Object.assign(want, { x, y, on });
    },
    step(dt) {
      // A page full of them starts one after the other, a few a frame.
      if (player === undefined) {
        if (!reduced() && !room()) {
          return;
        }
        player = createPlayer(
          { soul, colours, aura: 0.27, spacing: 0.9 },
          setNumbers
        );
      }
      t += dt;
      p = {
        x: 0,
        y: 0,
        sx: 1,
        sy: 1,
        bank: 0,
        lookX: 0,
        lookY: 0,
        gazeX: 0,
        roll: 0,
        open: 1,
        lean: 0,
        crest: 0,
      };
      if (act === null && t > until) {
        this.do(ORDER[count % ORDER.length]);
        count += 1;
      }
      if (act !== null) {
        const [length, run, , feeling] = acts[act];
        const u = t - from;
        run(p, u, { beat, side });
        if (cue && u >= cue[0]) {
          for (const arm of act === "wave" ? arms.slice(1) : arms) {
            arm.play(cue[1]);
          }
          cue = undefined;
        }
        if (u >= length) {
          if (feeling) {
            feels.feel("calm");
          }
          act = null;
          eased = t;
          until = t + 1.8 + chance() * 2.8;
        }
      }
      const breath = sin(t * 1.7 + seed);
      const weight = sin(t * 0.62 + seed * 2);
      p.sy *= 1 + 0.011 * breath;
      p.sx *= 1 - 0.007 * breath;
      p.bank += 0.012 * weight;
      p.x += 4 * weight;
      p.roll += 0.022 * sin(t * 0.9 + seed);
      p.lookX += 0.1 * sin(t * 0.47 + seed);
      p.open = 1 - exp(-((((t + seed * 1.1) % 4.6) - 4.1) ** 2) / 0.003);
      const k = 1 - exp(-dt * 8);
      near.x += (want.x * want.on - near.x) * k;
      near.y += (want.y * want.on - near.y) * k;
      p.lookX += near.x * 0.7;
      p.lookY -= near.y * 0.4;
      p.gazeX += near.x * 0.5;
      p.roll += near.x * 0.05;
      feels.step(dt);
      feels.pose(p);
      p.y = max(p.y, -24); // the head stays in its square
      limbs = arms.map((arm) => arm.step(dt));
      shown = canvas.clientWidth;
      player.step(dt, { x: p.lookX, y: p.lookY });
      ask(turn);
    },
    stop: () => leave(turn),
  };
}
