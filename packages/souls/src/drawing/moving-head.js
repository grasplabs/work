// A Soul's head by itself: facing front, or alive, with a repertoire of short acts and rests between
// them. Each Soul has acts of its own.
import { acts, blink } from "./acts.js";
import { createFeeling } from "./feeling.js";
import { createPlayer, reduced } from "./player.js";
import { ask, leave, room, stampRaw } from "./sheet.js";
import { tempers } from "./temper.js";

const { ceil, cos, floor, max, min, round, sin } = Math;
const TAU = Math.PI * 2;
// Narrow at this size, a head gets eyes as much smaller and closer: never much over half its width.
const EYES = {
  reed: 0.6,
  cairn: 0.72,
  bud: 0.72,
  kite: 0.72,
  sol: 0.72,
  peach: 0.8,
  flare: 0.86,
  puff: 0.9,
  dew: 0.93,
  drift: 0.92,
  veil: 0.93,
};
const SMALL = { puff: 1.55, cairn: 1.5, flare: 1.2 };
// So that all read equally big.
const SIZE = {
  flare: 0.82,
  reed: 0.9,
  drift: 1.12,
  bud: 0.92,
  puff: 1.05,
  kite: 0.94,
  sol: 0.94,
};
// Words may stand beside a head: nothing of it goes further right of its middle than this, for a head of 28.
const ROOM = 15;
const sharpness = () => min(3, devicePixelRatio || 1);

// How far right of the middle the head reaches as it is posed: its box as an ellipse, crown included.
function reach({ rot, sx, sy }, wide, high) {
  let most = 0;
  for (let i = 0; i < 24; i += 1) {
    const q = (i / 24) * TAU;
    const y = high * sin(q) * (sin(q) < 0 ? 1.2 : 1) - high;
    most = max(most, wide * cos(q) * 1.16 * sx * cos(rot) - y * sy * sin(rot));
  }
  return most;
}

/** `lids`: how far open its eyes are, 0 to 1. It faces front and holds still until `live(true)`. */
export function mountHead({ soul, colours }, { seed = 5, lids = 1 } = {}) {
  const temper = tempers[soul].head;
  const feels = createFeeling({ tint: colours, strength: 0.8, depth: 0.45 });
  const eyes = EYES[soul];
  let random = (seed * 7919) % 2_147_483_647;
  const chance = () => {
    random = (random * 16_807) % 2_147_483_647;
    return random / 2_147_483_647;
  };
  // How much of its own small movement it has, and is to have.
  let alive = 0;
  let wanted = 0;
  let player;
  let pose;
  let box;
  let drawn = 0;
  let t = 0;
  let clock = 0;
  let eased = -0.7;
  let until = 0.5;
  let act = null;
  let from = 0;
  let felt = false;
  let ways = { side: 1 };
  let count = 0;
  let recent = [];

  const setNumbers = (u) => {
    const p = pose;
    u.uReach = [0, 0];
    u.uSway = 0;
    u.uTurn = [p.yaw, p.pitch, p.roll];
    u.uOpen = [max(0.04, p.L), max(0.04, p.R)];
    u.uGaze = [p.gx, p.gy];
    u.uEyeSize *= (SMALL[soul] ?? 1.14) * p.size * eyes;
    u.uEye[0] *= eyes;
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
  const start = (name) => {
    act = name;
    from = t;
    felt = false;
    ways = {
      side: chance() < 0.5 ? -1 : 1,
      beat: temper.beat,
      bounce: temper.bounce,
    };
  };
  // Its own acts come round every second or third time; the same one never twice in a row.
  const next = () => {
    const own = count % 3 === 0 || chance() < 0.12;
    count += 1;
    let pool = (own ? temper.own : temper.shared).filter(
      (name) => !recent.includes(name)
    );
    if (pool.length === 0) {
      pool = temper.shared.filter((name) => name !== recent[0]);
    }
    const name = pool[floor(chance() * pool.length)];
    recent = [name, ...recent].slice(0, 2);
    return name;
  };

  const turns = new Map();
  const head = {
    get act() {
      return act;
    },
    /** It faces front and nothing of it moves: it looks as its still does. */
    get front() {
      return act === null && alive === 0;
    },
    /** At ease: no act under way, its eyes open. */
    get settled() {
      return (
        act === null &&
        clock > 0.5 &&
        drawn > 3 &&
        clock - eased > 1.2 &&
        pose.L > 0.97
      );
    },
    /** It has its player: until then a step does nothing. */
    get ready() {
      return pose !== undefined;
    },
    do: start,
    quiet(seconds) {
      until = max(until, t + seconds);
    },
    live(on) {
      wanted = on ? 1 : 0;
    },
    step(dt) {
      // A page full of them starts one after the other, a few a frame.
      if (player === undefined) {
        if (!reduced() && !room()) {
          return;
        }
        player = createPlayer(
          { soul, colours, aura: 0, spacing: 0.96 },
          setNumbers
        );
      }
      t += dt * temper.tempo;
      clock += dt;
      const p = {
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
      };
      pose = p;
      if (act === null && t >= until) {
        start(next());
      }
      if (act !== null) {
        const [length, run, feeling, amount, when = 0.1] = acts[act];
        const u = t - from;
        run(p, u, ways);
        if (feeling && !felt && u >= when) {
          felt = true;
          feels.feel(feeling, amount);
        }
        if (u >= length) {
          if (feeling) {
            feels.feel("calm");
          }
          act = null;
          eased = clock;
          until = t + temper.rest * (1.3 + chance() * 1.6);
        }
      }
      // Between acts it still lives: breath, a small drift, a blink now and then.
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
      feels.step(dt);
      player.step(dt);
    },
    /** Draws it into `out.canvas`, `out.size` CSS px big: the canvas is 2.5 times that, so its hops have room. */
    draw(out) {
      if (pose === undefined) {
        return;
      }
      drawn = min(drawn + 1, 4);
      if (!turns.has(out)) {
        turns.set(out, turnOf(out));
      }
      ask(turns.get(out));
    },
    stop() {
      for (const turn of turns.values()) {
        leave(turn);
      }
    },
  };

  // Its turn on the sheet (sheet.js). It is drawn at twice the size it is shown at, facing up, and
  // turned from there.
  function turnOf(out) {
    const turn = {
      box: [0, 0, 0, 0],
      rawBox: [0, 0, 0, 0],
      rawPx: 480,
      px: 0,
      ready: () => true,
    };
    const m = [1, 0, 0, 1, 0, 0];
    let sized = false;
    let larger = false;
    let paper;
    turn.measure = () => {
      const p = pose;
      const sharp = sharpness();
      const unit = out.size * sharp;
      const foot = unit * 0.5;
      const wide = (turn.px = round(out.size * 2.5 * sharp));
      const { H } = player.head(turn.rawPx);
      box ??= [H[4], H[5], player.rr * H[0], player.hh * H[0]].map(
        (v) => v / turn.rawPx
      );
      const [bx, by, rw, rh] = box;
      const full = round(
        min((foot / (0.42 * rw + 0.58 * rh)) * (SIZE[soul] ?? 1), foot / rw)
      );
      if (!sized) {
        sized = true;
        turn.rawPx = full > 520 ? full : full * 2;
        player.head(turn.rawPx);
      }
      const px = turn.rawPx;
      const far = player.reach();
      const left = max(0, floor(H[4] - far));
      const top = max(0, floor(H[5] - far));
      turn.rawBox = [
        left,
        top,
        ceil(min(px, H[4] + far)) - left,
        ceil(min(px, H[5] + far)) - top,
      ];
      // At this size a head stretched as far as the big one does is no longer that head.
      const sx = max(0.92, p.sx);
      const sy = min(1.12, p.sy);
      const high = rh * full;
      const over = max(
        0,
        reach(p, rw * full, high) + p.x * unit - (ROOM * out.size * sharp) / 28
      );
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
        over +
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
      const [x, y, w, h] = turn.rawBox;
      const corners = [
        [x, y],
        [x + w, y],
        [x, y + h],
        [x + w, y + h],
      ];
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
    };
    turn.first = () => {
      player.head(turn.rawPx);
      player.drawHead(turn.rawPx, ...turn.rawBox, false);
    };
    turn.draw = () => {
      stampRaw(m, turn, larger);
    };
    turn.show = (sheet, sx, sy) => {
      const { canvas } = out;
      const [x, y, w, h] = turn.box;
      paper ??= canvas.getContext("2d");
      if (canvas.width !== turn.px) {
        canvas.width = canvas.height = turn.px;
      }
      paper.globalCompositeOperation = "copy";
      paper.drawImage(sheet, sx, sy, w, h, x, y, w, h);
      out.drawn = true;
    };
    return turn;
  }
  return head;
}
