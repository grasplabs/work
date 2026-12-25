// When everything is done. The evening after work: they have settled in one soft heap round the big one, who sits there broad and at ease, an
// arm round whoever lies beside him. The smallest rides on his shoulders and keeps watch, one lies on his belly over his foot and sleeps, the
// others lie against him and against each other. That is how they stay for as long as nothing is to be done: they breathe, somebody yawns and the
// next one catches it, somebody shifts, and all of it takes its time. Before it they come in and throw their hands up once more (hands.js), and
// when something new is to be done all of them look up, one is off with his hand in the air, and the others after him.
import { bell, span } from "../acts.js";
import { moments, nextMoment } from "../idle.js";
import { TAU, add, camera, clamp, mad, mix, mul, qinv, qmul, qrot, qturn, smooth, sub, unit } from "../math.js";
import { fromRow, hold, still, toRow } from "../poses.js";
import { inSteps } from "../rehearse.js";
import { ARM, slots } from "../shaders.js";
import { SIDES, ground, moved, rise, shut, smile } from "./ground.js";
import { handsPlot } from "./hands.js";
import { aloft, headIn, lands, leg, meet, midst, mx, mz, posed, spine } from "./people.js";

const SINK = 0.2; // how deep two who lean on each other are in each other, in units
const DOWN = 0.15; // so much lower somebody is seen for every unit he stands nearer
const TILT = 0.15; // how far down we look at them
const AIR = 1.08; // how far apart two faces are at least, of what they are wide
const SITS = 0.9; // so long it takes to settle, in seconds
const ROOM = 3.9; // how far to either side they have room for their arms when they throw them up, in units
const ROW = Object.keys(still).length;
const COMES = 0.28; // so much later than in hands.js everything happens: first he has to come in himself
const WAVES = 2.4; // so long he waves to you
const BOW = 27; // so hard he is drawn down again who jumps over somebody: twice as hard as he would be, or his bow would take too long
/** One bow, that begins and ends softly: 0 to 1 and back. */
const arc = (u) => {
  const x = 4 * u * (1 - u);
  return (Math.sqrt(x * x + 0.05) - 0.2236) / 0.8011;
};
/** How far along he is on it, seen from above. */
const past = (u) => mix(u, smooth(0, 1, u), 0.5);
/**
 * So high somebody's bow from `a` to `b` has to go for him to get over all of these ([where, where, how wide, how high]) and never through one of them.
 * on: he comes down on one of them, or right behind him.
 */
function clears(o, a, b, lumps, on = false) {
  const foot = 0.8 * o.m.girth(o.m.hover + 0.2 * (o.m.body - o.m.hover)); // how broad he is where he comes over them
  let high = 0;
  for (let i = 1; i < 24; i++) {
    const u = i / 24;
    const v = past(u);
    const [x, y, z] = [mix(a[0], b[0], v), mix(a[1], b[1], v), mix(a[2], b[2], v)];
    // From among them he gets out bit by bit: they make room for him.
    const much = smooth(0, 0.4, u) * (on ? 1 - smooth(0.7, 0.95, u) : 1);
    for (const [X, Z, w, up] of lumps) {
      const d = Math.hypot(X - x, Z - z);
      // Whoever he only gets further from was beside him already.
      if (d > w + foot || d > Math.hypot(X - a[0], Z - a[2]) - 0.04) continue;
      high = Math.max(high, (up * Math.sqrt(1 - (d / (w + foot)) ** 2) * much - o.m.floats * u - y) / arc(u));
    }
  }
  return high;
}
const long_ = (high) => clamp(Math.sqrt((8 * high) / BOW), 0.46, 0.9);
/** What moves all of him, or his head. */
const MOVES = ["x", "turn", "tilt", "squash", "twist", "leanX", "leanZ", "headUp", "headX", "headZ", "yaw", "nod", "roll"];
/** Beside him, where nobody lies; before his chest, for whoever has somebody on both sides; and high up, for whoever looks out from behind the others. */
const WAVING = { side: moved("wave", { x: -0.06, y: -0.12, z: 0.2 }), before: moved("wave", { x: -0.78, y: -0.4, z: 0.72 }), over: moved("up", { x: 0.12, y: -0.04, z: 0.3 }) };

/** What somebody measures who sits down, `k` from 0 to 1: lower, and so much broader. */
function sitting(m, o) {
  let s = 1;
  let w = 1;
  const up = (y) => m.hover + (y - own.hover) / s;
  const own = { ...m, head: { ...m.head }, shoulder: { ...m.shoulder }, girth: (y) => m.girth(up(y)) * w, along: (y) => m.along(up(y)) };
  own.sits = (k) => {
    s = 1 + (o.sits - 1) * k;
    w = mix(1, 1.03, k) / Math.sqrt(s);
    own.hover = m.hover * (1 - k); // whoever floats comes down
    const at = (y) => own.hover + (y - m.hover) * s;
    own.body = at(m.body);
    own.tall = at(m.tall);
    own.broad = m.broad * w;
    own.head.y = at(m.head.y);
    own.shoulder.x = m.shoulder.x * w;
    own.shoulder.y = at(m.shoulder.y);
  };
  own.floats = m.hover; // so high he is above the floor by himself, when he is up
  own.sits(0);
  return own;
}

function* plot(G, { arrive = false, width, height, most = Infinity } = {}) {
  const { all, big, friends, rnd } = G;
  // ---------------------------------------------------------- who lies where
  const mass = (o) => o.m.broad * o.m.broad * o.m.tall;
  const many = friends.length;
  for (const o of all) {
    o.sits = o === big ? 0.84 : mix(0.95, 0.86, clamp(o.m.broad / o.m.tall / 0.42)) - 0.03 * o.luck;
    o.m = sitting(o.m, o);
  }
  const rest = [...friends].sort((a, b) => b.m.tall - a.m.tall);
  const small = friends.filter((o) => o.m.tall < 0.8 * big.m.tall).sort((a, b) => mass(a) - mass(b));
  const take = (o) => o && rest.splice(rest.indexOf(o), 1)[0];
  // The smallest on his shoulders, the next one over his foot, two behind a full house; the tall ones lie at his sides, and whoever is left
  // sits before those.
  const top = many > 3 && small.length ? take(small.shift()) : null;
  const foot = many > 1 && small.length ? take(small.shift()) : null;
  const backs = many > 5 ? [take(rest[0]), take(rest[0])] : [];
  // The broad ones at his sides: before those there is only room for who is slim.
  if (rest.length > 2) rest.sort((a, b) => b.m.broad - a.m.broad);
  const beside = [rest.shift(), rest.shift()].filter(Boolean);
  // Whoever trails something behind him lies where it goes round the others, and not out into the empty floor.
  const trails = beside.find((o) => o.m.tail);
  const flip = trails ? -trails.m.tail * (trails === beside[0] ? 1 : -1) : rnd() < 0.5 ? -1 : 1;
  const give = (o, kind, side, to = big) => o && (o.nest = { kind, side, to, slot: [0, 0], lean: [0, 0], turn: 0, pitch: 0, roll: 0, yaw: 0, nod: 0, high: 0, much: 0, line: null, head: null, ball: null, floor: null });
  give(big, "big", 0, null);
  beside.forEach((o, i) => give(o, "side", i ? -flip : flip));
  give(top, "top", flip);
  give(foot, "foot", -flip);
  backs.forEach((o, i) => give(o, "back", i ? -flip : flip));
  const at = (side, kind) => friends.filter((o) => o.nest?.side === side && o.nest.kind === kind).at(-1);
  rest.forEach((o, i) => {
    const d = i % 2 === (rest[0].m.tail ? Number(rest[0].m.tail === flip) : 0) ? flip : -flip;
    const by = at(d, "side") ?? big;
    // Before somebody who lies there, when he is low enough for that; else behind him, and looks over him.
    give(o, o.m.tall < 0.85 * by.m.tall ? "corner" : "over", d, by);
  });

  // ---------------------------------------------------------- and how
  Object.assign(big.nest, { turn: 0.08 * flip, lean: [0.02 * flip, -0.04], roll: 0.07 * flip, yaw: -0.04 * flip, nod: 0.02 });
  // The taller somebody is the more he lies there: that makes one heap of them.
  for (const o of friends) o.nest.much = mix(0.3, 0.6, clamp((o.m.tall * o.sits - 1.1) / 1.4));
  /**
   * Whoever lies on his belly lies there with all of the side of him, so his head comes down to the floor, for as far as his hands under it let
   * it: how far he is tipped over for that, how high the middle of his foot is then, and how he has to hold his head for us to see his face.
   */
  const lies = (o) => {
    const n = o.nest;
    const { seat, half } = o.soul.rig.now;
    const { size, hover, depth, head: { h } } = o.m;
    // Worked out beforehand and made even: what is lowest of him changes from his rim to his belly, and he should not jolt over that.
    const PARTS = 32;
    const FAR = 2.6;
    let highs = Float64Array.from({ length: PARTS + 1 }, (_, k) => {
      const p = (FAR * k) / PARTS;
      let up = 0;
      for (let i = 0; i <= 12; i++) {
        const y = (o.m.body * i) / 12;
        up = Math.max(up, o.m.girth(hover + y) * depth * Math.sin(p) - y * Math.cos(p));
      }
      return Math.max(0, up - 0.12 * size * smooth(0, 1.2, p));
    });
    for (let i = 0; i < 6; i++) highs = highs.map((v, k) => 0.25 * (highs[Math.max(k - 1, 0)] + 2 * v + highs[Math.min(k + 1, PARTS)]));
    const floor = (p) => {
      const x = clamp(p / FAR) * PARTS;
      const i = Math.min(Math.floor(x), PARTS - 1);
      const u = x - i;
      const [a, b, c, d] = [highs[Math.max(i - 1, 0)], highs[i], highs[i + 1], highs[Math.min(i + 2, PARTS)]];
      return b + 0.5 * u * (c - a + u * (2 * a - 5 * b + 4 * c - d + u * (3 * (b - c) + d - a)));
    };
    n.floor = floor;
    // Turned to us, a little down, and laid over on one cheek.
    const face = qturn(0.12 * n.side, -0.3, 0.24 * n.side);
    /** His head, when he is tipped over by `p` (as in rig.js: it does not hinge on a neck, it rolls on its seat). */
    const head = (p) => {
      const on = posed(o, [0, 0], 0, n.lean);
      const low = on(seat);
      const up = unit(sub(on([seat[0], seat[1] + 0.05, seat[2]]), low));
      const bent = qturn(0, -Math.atan2(up[2], up[1]), Math.atan2(up[0], up[1]));
      const q = qmul(qturn(n.turn, 0, 0), qturn(0, -p, 0));
      const own = qmul(qinv(qmul(q, bent)), face);
      const ahead = qrot(own, [0, 0, 1]);
      const nod = Math.asin(clamp(ahead[1], -1, 1));
      const yaw = Math.atan2(ahead[0], ahead[2]);
      const top = qrot(qinv(qturn(yaw, nod, 0)), qrot(own, [0, 1, 0]));
      const roll = Math.atan2(top[0], top[1]);
      const at = add(add(sub(low, [0, hover, 0]), mul(up, h)), mul(qrot(bent, [0.85 * roll * half[1], 0, -0.7 * nod * half[1]]), size));
      return { nod, yaw, roll, at: add(qrot(q, at), [0, floor(p), 0]) };
    };
    let p = 1.6;
    for (let round = 0; round < 4; round++) {
      let [a, b] = [1.1, 2.5];
      for (let i = 0; i < 16; i++) {
        p = (a + b) / 2;
        if (head(p).at[1] > 0.94 * h + 0.17 * size) a = p;
        else b = p;
      }
      // He cannot bend his head back any further than that: the rest of it he does with his back.
      n.lean[1] = clamp(n.lean[1] - (p + n.lean[1] - 0.3 - 1.36), -0.9, 0);
    }
    const { nod, yaw, roll, at } = head(p);
    Object.assign(n, { pitch: p, high: floor(p), nod, yaw, roll, long: at });
  };
  const stand = (o) => {
    const n = o.nest;
    const { side: d, much } = n;
    /** So far he leans over on the stage, to the side and towards us, as it is for him. */
    const leans = (x, z) => [Math.cos(n.turn) * x - Math.sin(n.turn) * z, Math.sin(n.turn) * x + Math.cos(n.turn) * z];
    if (n.kind === "side") {
      const curls = o.m.tail === -d;
      n.turn = curls ? 0.75 * d : -d * (0.26 + 0.12 * o.luck);
      n.lean = leans(-d * much, 0.08);
      Object.assign(n, { roll: -0.22 * d, yaw: (curls ? -0.6 : 0.24) * d, nod: -0.02 });
    } else if (n.kind === "corner") {
      // Before somebody who lies there, his back against him.
      n.turn = -d * (0.12 + 0.2 * o.luck);
      n.lean = leans(-0.6 * d * much, -0.5 * much);
      Object.assign(n, { roll: -0.18 * d, yaw: 0.1 * d, nod: 0.06 });
    } else if (n.kind === "over") {
      n.turn = -0.2 * d;
      n.lean = leans(-0.16 * d, 0.34);
      Object.assign(n, { roll: -0.12 * d, yaw: 0.1 * d, nod: -0.04 });
    } else if (n.kind === "back") {
      n.turn = -0.1 * d;
      n.lean = leans(-0.04 * d, 0.3);
      Object.assign(n, { roll: 0.14 * d, yaw: 0, nod: 0.02 });
    } else if (n.kind === "foot") {
      // On his belly over that foot, as a cat lies there, and his chin on his hands.
      n.turn = -0.8 * d;
      n.lean = [0.08 * d, -0.4];
      lies(o);
    } else if (n.kind === "top") {
      // Behind his head, his chin on it.
      n.turn = 0.1 * d;
      n.lean = leans(-0.05 * d, 0.46);
      Object.assign(n, { roll: -0.14 * d, yaw: -0.08 * d, nod: 0.18 });
    }
    o.press_ = o.sits - 1;
    n.line = spine(o, posed(o, n.slot, n.turn, n.lean));
    n.head = headIn(o, n.slot, n.turn, n.lean, n.roll * Math.cos(n.turn));
    if (n.kind === "foot") {
      // Where his head comes to lie, and the middle of him.
      const far = 0.4 * o.m.body * Math.sin(n.pitch);
      n.head = [n.slot[0] + n.long[0], n.long[1], n.slot[1] + n.long[2]];
      n.ball = [n.slot[0] + Math.sin(n.turn) * far, n.high + 0.4 * o.m.body * Math.cos(n.pitch), n.slot[1] + Math.cos(n.turn) * far];
    } else for (const p of [...n.line, n.head]) p[1] += n.high;
  };
  for (const o of all) o.m.sits(1);
  stand(big);
  const over = big.m.body - 0.08 * big.m.size; // so high he sits who sits on his shoulders
  for (const o of friends) {
    const n = o.nest;
    const d = n.side;
    const far = big.m.broad + o.m.broad;
    const next = n.to.nest.slot;
    n.slot = {
      side: () => [1.1 * d * far, -0.12], corner: () => [0.98 * next[0] + 0.1 * d, next[1] + 0.8 * (n.to.m.broad + o.m.broad)],
      over: () => [next[0] + 0.3 * d * n.to.m.broad, next[1] - 0.8 * (n.to.m.broad + o.m.broad)], back: () => [0.86 * d * big.m.broad, -0.9 * far],
      foot: () => [d * (1.02 * big.m.broad + 0.45 * o.m.broad), 0.36 * big.m.broad], top: () => [0.04 * d, -0.6 * o.m.broad - 0.26 * big.m.size],
    }[n.kind]();
    // No higher than his chin needs it: he fills the room behind them.
    if (o === top) {
      stand(o);
      n.high = clamp(big.nest.head[1] + 1.05 * (big.m.head.h + o.m.head.h) - DOWN * (big.nest.head[2] - n.head[2]) - n.head[1], 0, over - o.m.hover);
    }
    // Whoever is behind them all stands as high as he has to, to look over their shoulders: nobody sees on what.
    if (n.kind === "back") n.high = Math.max(0, big.nest.head[1] + 0.9 * big.m.head.h + (many > 7 ? 0.1 : 0) - o.m.head.y);
    if (n.kind === "over") n.high = Math.max(0, n.to.m.head.y + 1.1 * n.to.m.head.h + 0.5 * o.m.head.h - o.m.head.y);
  }
  const move = (o, x, z) => {
    if (o === big || o === top) return;
    const n = o.nest;
    n.slot[0] += x;
    n.slot[1] += z;
    for (const p of [...n.line, n.head, ...(n.ball ? [n.ball] : [])]) {
      p[0] += x;
      p[2] += z;
    }
  };
  const lying = friends.filter((o) => o !== top && o !== foot);
  const seen = all.filter((o) => o !== top);
  /** Where a place is in the picture, in units: how far to the side, and how high. */
  const shown = (p) => [p[0], p[1] - DOWN * p[2]];
  /** How far aside somebody has to go for a face to be seen beside him: nought when it is. */
  const covers = (f, h) => {
    const [x, y] = shown(h.nest.head);
    const r = 0.86 * h.m.head.w;
    const goes = (mid, w) => (w > 0 ? w * (Math.sign(mid - x) || f.nest.side || 1) : 0);
    if (f === foot) {
      // He lies there like a ball, and his head before that.
      const [bx, by] = shown(f.nest.ball);
      const b = 0.96 * f.m.broad;
      const up = (y - 0.3 * h.m.head.h - by) / b;
      return Math.abs(up) < 1 ? goes(bx, b * Math.sqrt(1 - up * up) + r - Math.abs(x - bx)) : 0;
    }
    const high = y - 0.2 * h.m.head.h + DOWN * f.nest.slot[1];
    if (high > f.m.body) return 0;
    midst(f.nest.line, high);
    return goes(mx, f.m.girth(high) + r - Math.abs(x - mx));
  };
  for (let round = 0; round < 100; round++) {
    if (round % 10 === 0) {
      for (const o of friends) stand(o);
      yield;
    }
    for (const o of lying) {
      const n = o.nest;
      if (n.kind === "back" || n.kind === "over") continue;
      const c = meet(n.to, o, n.to.nest.line, n.line, n.to.nest.turn, n.turn);
      const by = (c.into - SINK * (0.6 + 0.4 * o.m.size)) * 0.5;
      move(o, c.ux * by, c.uz * by);
    }
    for (let i = 0; i < lying.length; i++) for (let j = i + 1; j < lying.length; j++) {
      const [a, b] = [lying[i], lying[j]];
      if (a.nest.to === b || b.nest.to === a) continue;
      const c = meet(a, b, a.nest.line, b.nest.line, a.nest.turn, b.nest.turn);
      const into = (c.into - 0.14) * 0.4;
      if (into <= 0) continue;
      move(a, -c.ux * into, -c.uz * into);
      move(b, c.ux * into, c.uz * into);
    }
    if (foot) for (const o of [big, ...lying]) {
      // Half over that foot, but not in anybody.
      const [x, , z] = foot.nest.ball;
      midst(o.nest.line, 0.7);
      const [dx, dz] = [x - mx, z - mz];
      const l = Math.hypot(dx, dz) || 1;
      const into = 0.9 * foot.m.broad + o.m.girth(0.6) - (o === big ? 0.34 : 0.16) - l;
      if (into <= 0) continue;
      move(foot, (dx / l) * into * 0.4, (dz / l) * into * 0.4);
      move(o, (-dx / l) * into * 0.3, (-dz / l) * into * 0.3);
    }
    // Everybody's face is to be seen, and his before all.
    for (const f of seen) for (const h of seen) {
      if (f === h || f === big || (f === foot ? f.nest.ball[2] : f.nest.slot[1]) < h.nest.slot[1] + 0.1) continue;
      const far = clamp(covers(f, h), -0.6, 0.6);
      if (!far) continue;
      move(f, far * (h === big ? 0.2 : 0.12), 0);
      if (h.nest.kind !== "side") move(h, -far * 0.08, 0);
    }
    // And there is air between any two of them.
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const [a, b] = [all[i], all[j]];
      const [[ax, ay], [bx, by]] = [shown(a.nest.head), shown(b.nest.head)];
      const [w, h] = [AIR * (a.m.head.w + b.m.head.w), AIR * (a.m.head.h + b.m.head.h)];
      const l = Math.hypot((bx - ax) / w, (by - ay) / h);
      if (l >= 1) continue;
      const off = (1 - l) * w * (Math.sign(bx - ax) || 1);
      for (const [o, k] of [[a, -1], [b, 1]]) {
        const n = o.nest;
        // Whoever lies there leans less far over, and everybody else goes aside.
        if (n.kind === "side") n.much = Math.max(0.12, n.much - 0.05 * Math.abs(off));
        else move(o, 0.14 * k * off, 0);
        if ((n.kind === "back" || n.kind === "over") && k * (by - ay) >= 0) n.high += 0.03 * (1 - l);
      }
    }
  }
  for (const o of friends) stand(o);
  yield;

  // ---------------------------------------------------------- how awake each of them is
  // One of them sleeps, one keeps watch, and the others are tired and content.
  const sleeper = foot ?? beside[0] ?? null;
  for (const o of all) Object.assign(o, { wake: 0.45, eyes: null, near: 0, starts: -9, poked: null, does: null, waves: null, blinks: 0, turns: 0, glance: [0, 0], puts: 0, hovers: 0, now_: new Float32Array(13), then_: new Float32Array(13) });
  if (sleeper) sleeper.wake = 0;
  const guard = top ?? (sleeper === beside[0] ? big : beside[0]) ?? big;
  guard.wake = 1;
  // Round whom he has his arm: whoever lies beside him, and rather the smaller one.
  const held = [...beside].sort((a, b) => a.m.girth(a.m.shoulder.y) - b.m.girth(b.m.shoulder.y))[0] ?? null;

  // ---------------------------------------------------------- how large they are in the picture
  const high = Math.max(...all.map((o) => o.nest.head[1] + o.m.head.h));
  const reach = (d) => Math.max(...all.map((o) => (o === top || o.nest.kind === "back" ? 0 : d * (o.nest.ball ?? o.nest.slot)[0] + 1.02 * o.m.broad)), ...all.map((o) => d * o.nest.head[0] + 1.1 * o.m.head.w));
  const [left, right] = [-reach(-1), reach(1)];
  const view = { unit: 0, at: [0, 0, 0.4], on: [0, 0], tilt: TILT };
  let edge = 0; // how far out the picture goes, in units
  let near = 0; // so many pixels a unit is once they have settled, and before that, when they need room for their arms
  let wide = 0;
  let first = null; // what happens until all of them have settled
  let low = 0; // where in the picture the floor is
  let [W, H] = [width, height];
  /** As large as there is room for, and never larger than `most`. They lie at the bottom of the picture: over them there is only air. */
  function size(w, h) {
    [W, H] = [w, h];
    near = Math.min((0.9 * w) / (right - left + 0.3), (0.86 * h) / (high + 0.85), most);
    wide = Math.min(near, (0.88 * w) / (2 * Math.max(ROOM, first?.needs ?? 0)), (0.93 * h) / (big.m.tall / big.sits + 2.3));
    view.on[0] = w / 2;
    low = h - 0.62 * near; // so much room whoever lies in front needs under it, and their light on the floor
    edge = w / 2 / (arrive ? wide : near);
    if (call) further();
  }
  /** From where that is seen, at any moment: a little nearer when they settle, and further off when one of them jumps over the others. */
  function frame(t) {
    const k = first ? rise(t, first.T.land + COMES - 0.2, T.rest) : 1;
    view.unit = mix(wide, near, k);
    view.at[0] = mix(0, (left + right) / 2, k);
    view.on[1] = low;
    if (call) {
      const f = rise(t, call.at + 0.04, call.leap.from + 0.3);
      view.unit = mix(view.unit, call.unit, f);
      view.at[0] = mix(view.at[0], 0, f);
      view.on[1] = mix(low, call.low, f);
    }
    return view;
  }
  let call = null; // something new is to be done: { who, at, leap, unit, low }
  size(width, height);

  // ---------------------------------------------------------- how they come in
  let settled = 1.6; // when they have: also when they are there already, for his springs begin with him standing, and nobody is to see that
  for (const o of all) {
    o.m.sits(0);
    o.press_ = 0;
    o.settles = -9;
  }
  if (arrive) {
    // Everybody comes from the side he will lie on, and whoever lies in the middle from the side where there are fewer.
    const line = { "-1": [], 1: [] };
    for (const o of [...friends].sort((a, b) => Math.abs(b.nest.slot[0]) - Math.abs(a.nest.slot[0]))) {
      const d = Math.abs(o.nest.slot[0]) > 0.6 ? Math.sign(o.nest.slot[0]) : line[1].length < line[-1].length ? 1 : -1;
      line[d].push(o);
    }
    for (const d of [-1, 1]) line[d].reverse().reduce((x, o) => {
      o.x = d * (x + o.m.broad);
      o.z = 0;
      return x + 2 * o.m.broad + 0.1;
    }, edge + 1.7); // so far out that he is fast by the time one sees him
    for (const o of friends) o.ends = o.nest.slot;
    if (many) {
      // It has a time of its own; and once somebody settles his hands are no longer its business.
      const own = Object.create(G, { time: { get: () => G.time - COMES }, grip: { value: (o, p, side, much) => o.now < o.settles && G.grip(o, p, side, much, o.now) } });
      first = yield* handsPlot(own, { dips: 2, looks: 0.2, waits: 0.34, room: ROOM, begins: -0.25 });
      // Whoever lies behind him, or sits on his shoulders, gets there over his head. He is just about to sit down.
      const him = [[0, 0, 0.9 * big.m.broad, 0.95 * big.m.body], [big.nest.head[0], big.nest.head[2], big.m.head.w, 0.96 * big.m.tall]];
      for (const o of friends) {
        const [a, b] = [[...first.stands(o, o.leaves)], [o.nest.slot[0], o === foot ? 0 : o.nest.high, o.nest.slot[1]]];
        const h = clears(o, a, b, him, true);
        const from = COMES + o.leaves;
        o.bow = h > 0.3 ? { from, takes: long_(h), high: Math.min(h, 2.6), a, b } : null;
        o.settles = o.bow ? from + o.bow.takes - 0.3 : COMES + o.home - 0.12;
      }
      size(W, H);
    }
    big.settles = first ? COMES + first.T.land + 0.12 : 1.3;
    big.comes = leg(Object.assign(big, { far: edge + 1.2 * big.m.broad, beat: 0.46 }), 0, first ? 0.85 : 1.1, 0);
    settled = Math.max(...all.map((o) => o.settles)) + SITS;
  }

  // ---------------------------------------------------------- where everybody is
  const T = { end: 1e9, rest: settled };
  let gone = Infinity; // and from then on there is nobody left
  const place = [0, 0, 0];
  /** How much he has settled. */
  const down = (o, t) => rise(t, o.settles, o.settles + SITS) * (call ? 1 - rise(t, o.rises, o.rises + (o === foot ? 0.42 : 0.32)) : 1);
  function stands(o, t) {
    const n = o.nest;
    const k = down(o, t);
    let [x, y, z] = [n.slot[0], 0, n.slot[1]];
    const flies = first && o.bow && t > o.bow.from && t < o.settles + 0.5;
    if (flies) {
      const { from, takes, high: h, a, b } = o.bow;
      const u = clamp((t - from) / takes);
      const v = past(u);
      [x, y, z] = [mix(a[0], b[0], v), mix(a[1], b[1], v) + h * arc(u), mix(a[2], b[2], v)];
    } else if (first && t < o.settles + 0.5 && o !== big) [x, y, z] = first.stands(o, t - COMES);
    else if (o === big && arrive) {
      x -= flip * big.far * (1 - big.comes.at(t));
      y = aloft(big, big.comes, t) + (first ? first.stands(big, t - COMES)[1] : 0);
    }
    // Up onto his shoulders from behind him: in one leap, and he sits.
    if (n.high > 0 && o !== foot && !flies) y += n.high * rise(t, o.settles - 0.2, o.settles + 0.34) * (call && o !== call.who ? 1 - rise(t, o.rises - 0.06, o.rises + 0.5) : 1) + (arrive && !o.bow ? 0.5 * bell(t - o.settles - 0.08, 0.16) : 0);
    // Whoever lies on his belly, or is on his way to that, touches the floor with what is lowest of him.
    if (o === foot) y += n.floor(clamp(o.soul.out ? o.soul.stance.pitch : 0, 0, 2.6)) + (arrive ? 0.3 * bell(t - o.settles - 0.16, 0.13) : 0);
    if (o.hovers) y -= o.hovers * k;
    if (call) {
      if (o === call.who) {
        const { from, takes, high: h, to } = call.leap;
        const u = clamp((t - from) / takes);
        const v = past(u);
        x = mix(x, to[0], v);
        z = mix(z, to[1], v);
        y = y * (1 - v) + h * arc(u);
      }
      const way = o.goes_;
      const u = way.at(t);
      if (o === top && o !== call.who) x += Math.sign(way.to) * big.m.broad * rise(t, o.rises, o.rises + 0.45);
      x = mix(x, way.to, u) + (way.to - x) * way.ends * Math.max(0, t - way.from - way.takes);
      z = mix(z, o === call.who ? z : 0.4 * z, u);
      y = y * (1 - u) + aloft(o, way, t);
    }
    place[0] = x;
    place[1] = y;
    place[2] = z;
    return place;
  }

  // ---------------------------------------------------------- the way of whoever something new is for
  /** What there is of somebody, for whoever wants to get over him: [where, where, how wide, how high]. */
  function lump(o, t) {
    const n = o.nest;
    if (t < o.settles + SITS) {
      const [x, , z] = stands(o, t);
      return [[x, z, 0.9 * o.m.broad, o.m.tall]];
    }
    const [x, y, z] = n.head;
    if (n.ball) return [[n.ball[0], n.ball[2], o.m.broad, n.ball[1] + 0.55 * o.m.broad], [x, z, o.m.head.w, y + o.m.head.h]];
    midst(n.line, n.high + 0.6 * o.m.body);
    return [[mx, mz, 0.9 * o.m.broad, n.high + o.m.body], [x, z, o.m.head.w, y + o.m.head.h]];
  }
  /** Over those who lie before him, in one bow, and down in front of all of them: never through anybody. Of all such ways the one that is lowest, and
   *  ends where he hides nobody's face. */
  function leap(o, from) {
    const at = [...stands(o, from)];
    const lumps = all.filter((q) => q !== o).flatMap((q) => lump(q, from));
    const r = o.m.broad;
    const [bx, by] = shown(big.nest.head);
    let best = null;
    for (let x1 = -1.2; x1 < 1.25; x1 += 0.2) {
      let z1 = 1.2;
      for (const [x, z, w] of lumps) if (Math.abs(x - x1) < w + r) z1 = Math.max(z1, z + 0.94 * Math.sqrt((w + r) ** 2 - (x - x1) ** 2));
      const h = Math.max(0.6, clears(o, at, [x1, 0, z1], lumps));
      const hides = o !== big && Math.abs(x1 - bx) < 0.8 * r + big.m.head.w && o.m.tall - DOWN * z1 > by - 0.6 * big.m.head.h;
      const cost = 0.5 * h + 0.5 * Math.abs(x1 - 0.3 * at[0]) + (hides ? 1 : 0);
      if (!best || cost < best.cost) best = { cost, high: Math.min(h, 2.4), to: [x1, z1] };
    }
    const takes = long_(best.high);
    return { from, takes, high: best.high, to: best.to, lands: from + takes };
  }
  /** So far off that all of it is in the picture: his bow, his hand in the air, where he comes down, and everybody on his feet. */
  function further() {
    const { who, leap: { high: h, to } } = call;
    const [x0, y0, z0] = call.begins;
    const tall = (o) => o.m.floats + o.m.tall / o.sits;
    // As long as he gets in the air, and his hand over him.
    const his = Math.max(1.1 * tall(who), who.m.floats + (1.14 * who.m.shoulder.y) / who.sits + 1.4 * who.m.long + 0.3) + 0.14;
    let up = 0;
    for (let u = 0; u <= 1; u += 0.1) up = Math.max(up, y0 * (1 - u) + h * arc(u) + his - DOWN * mix(z0, to[1], u));
    let side = Math.max(Math.abs(x0), Math.abs(to[0])) + who.m.broad + 0.5;
    for (const o of all) if (o !== who) {
      up = Math.max(up, tall(o) + 0.1 - DOWN * o.nest.slot[1]);
      side = Math.max(side, Math.abs(o.nest.slot[0]) + o.m.broad + 0.3);
    }
    up += 0.12;
    const under = DOWN * to[1] + 0.42;
    call.unit = Math.min(view.unit || near, (0.95 * H) / (up + under), (0.45 * W) / side);
    call.low = clamp(low, up * call.unit + 0.02 * H, H - under * call.unit);
  }

  // ---------------------------------------------------------- the small things that happen
  let next = settled + (arrive ? 1.4 : 5); // when the next one does
  let busy = 0; // until when something is going on
  let begun = false;
  let wave = null;
  let pats = -9; // since when the big one pats whoever lies in his arm
  const lately = []; // what each has done of himself lately
  const been = []; // and what has happened lately
  const DREAMS = 1.6; // so long somebody who sleeps is busy with something in his dream
  const PATS = 2.6;
  let asked = settled; // when somebody last did something with them
  const until = (t) => (busy = Math.max(busy, t));
  /** One of his own small moments (idle.js): it begins at `from`, and his arms lie where they lie. */
  function begins(o, name, from) {
    const r = [rnd(), rnd(), rnd(), rnd()];
    const { run, long } = moments[name];
    const takes = long(r);
    o.does = { run, from, long: takes, now: 0, done: new Set(), side: rnd() < 0.5 ? -1 : 1, r, me: null };
    until(from + takes);
  }
  /** He sees you, and waves. */
  function greets(o, t) {
    const how = o === big && many ? "before" : o === big || o.nest.kind === "side" || o.nest.kind === "corner" ? "side" : "over";
    // With the hand that has more room beside it.
    const [x] = o.nest.head;
    const room = (d) => Math.min(...all.map((q) => (q === o || q === big ? 9 : Math.hypot(q.nest.head[0] - x - 0.9 * d, q.nest.head[1] - o.nest.head[1]))));
    o.waves = { at: t, how, side: o === big ? (round === "L" ? "R" : "L") : how === "over" ? hand(room(1) > room(-1) ? 1 : -1) : hand(o.nest.side) };
    o.eyes = null;
    until(t + WAVES);
  }
  const any = (list) => list[Math.floor(rnd() * list.length)];
  /** What can happen: how likely it is beside the others, so long it does not come again, in seconds; whether it can happen now, and what it is. */
  const things = {
    // It goes round.
    yawn: {
      often: 1.6, rests: 30, can: (free) => free.length > 1,
      run(t, free) {
        const line = [any(free)];
        while (line.length < Math.min(3, free.length)) {
          // To whoever lies next to him and has not had it yet.
          const [x] = line.at(-1).nest.slot;
          line.push(free.filter((o) => !line.includes(o)).sort((a, b) => Math.abs(a.nest.slot[0] - x) - Math.abs(b.nest.slot[0] - x))[0]);
        }
        line.forEach((o, i) => begins(o, "yawn", t + 1.7 * i));
      },
    },
    dream: {
      often: 1, rests: 16, can: (free) => sleeper !== null && free.length > 0,
      run(t, free) {
        sleeper.starts = t;
        until(t + DREAMS);
        any(free).eyes = { on: sleeper, from: t + 0.3, to: t + 2.6 };
      },
    },
    wave: {
      often: 0.9, rests: 24, can: () => all.length > 2,
      run(t) {
        wave = { from: t, way: rnd() < 0.5 ? -1 : 1 };
        until(t + 2);
      },
    },
    // Two look at each other, for a while.
    eyes: {
      often: 1.8, rests: 9, can: (free) => free.length > 1,
      run(t, free) {
        const a = any(free);
        const b = any(free.filter((o) => o !== a));
        const to = t + 3 + 2 * rnd();
        a.eyes = { on: b, from: t, to };
        b.eyes = { on: a, from: t + 0.35, to: to - 0.4 };
        until(to);
      },
    },
    // He pats whoever lies in his arm.
    pats: {
      often: 1.2, rests: 20, can: () => held !== null,
      run(t) {
        pats = t;
        until(t + PATS);
      },
    },
    greets: {
      often: 0.7, rests: 40, can: (free) => free.includes(guard),
      run: (t) => greets(guard, t),
    },
    shifts: {
      often: 1.4, rests: 12, can: (free) => free.length > 0,
      run: (t, free) => begins(any(free), "nestle", t),
    },
    own: {
      often: 2.6, rests: 0, can: (free) => free.length > 0,
      run(t, free) {
        const o = any(free);
        // By himself there is time for a nap as well.
        const what = nextMoment(o.soul.name, rnd, { before: [...lately, "yawn", ...(many ? ["doze"] : [])], quiet: 99, head: true }) ?? "sigh";
        lately.push(what);
        if (lately.length > 2) lately.shift();
        begins(o, what, t);
      },
    },
  };
  function happens(t, what = null) {
    if (call || (what === null && t < next)) return;
    const free = all.filter((o) => o.wake > 0 && !o.does && !o.waves);
    const could = Object.keys(things).filter((k) => things[k].can(free) && (what === null ? t > (things[k].again ?? 0) && been.at(-1) !== k : k === what));
    let x = rnd() * could.reduce((n, k) => n + things[k].often, 0);
    const it = could.find((k) => (x -= things[k].often) <= 0) ?? could.at(-1);
    if (it) {
      things[it].run(t, free);
      things[it].again = t + things[it].rests * (0.8 + 0.5 * rnd());
      been.push(it);
      if (been.length > 3) been.shift();
    }
    // Then nothing for a while; and the longer nobody looks after them the longer.
    next = Math.max(t, busy) + (2.4 + 4.6 * rnd()) * clamp((t - asked) / 60, 1, 5);
  }

  // ---------------------------------------------------------- what they do
  /** He looks at a place on the stage: his eyes there, and his head a little. */
  function looks(o, p, to, much, head = 0.22) {
    if (!o.soul.out || much < 1e-3) return;
    const [hx, hy, hz] = o.soul.out.head;
    let way = Math.atan2(to[0] - hx, to[2] - hz) - o.soul.stance.turn;
    way -= TAU * Math.round(way / TAU);
    const up = Math.atan2(to[1] - hy, Math.hypot(to[0] - hx, to[2] - hz));
    p.yaw += head * clamp(way, -1.2, 1.2) * much;
    p.nod += 0.4 * head * clamp(up, -0.8, 0.8) * much;
    p.gazeX += clamp(0.9 * way, -0.85, 0.85) * much;
    p.gazeY += clamp(0.9 * up, -0.6, 0.7) * much;
  }
  /** One of them giggles, or all of them laugh. u: for how long already, `long` of it. away: to which side he bends. */
  function laughs(o, u, long, p, away = 0) {
    const on = span(u, 0, 0.12, long - 0.45, long);
    if (on <= 0) return;
    const beat = Math.sin(TAU * (4.3 + 0.6 * o.luck) * u + 3 * o.luck);
    p.open *= 1 - 0.7 * on;
    p.upper *= 1 - on;
    p.bend += 1.2 * on;
    p.cheek += on;
    p.squash += (0.045 * beat - 0.012) * on;
    p.headUp += 0.03 * beat * on;
    p.nod += (0.1 + 0.05 * beat) * on;
    p.leanX += 0.1 * away * on;
    p.twist += 0.07 * Math.sin(TAU * 4.1 * u - 0.9) * on;
    for (const s of SIDES) p[`${s}lift`] += (0.05 + 0.03 * beat) * on;
  }
  let tickled = null; // since when all of them laugh
  const stood = new Float64Array(MOVES.length);
  const hand = (d) => (d > 0 ? "R" : "L");
  /** The arm he has round somebody. */
  const round = held && hand(held.nest.side);
  const free_ = SIDES.filter((s) => s !== round);
  const none = [];
  /** From where we look at them, on the stage. */
  const YOU = [0, 15 * Math.sin(TILT), 15 * Math.cos(TILT)];
  /** His eyes find you, however his head lies. */
  function sees(o, p, much) {
    if (!o.soul.out || much < 1e-3) return;
    const [x, y, z] = qrot(o.soul.out.headTurn, [0, 0, 1]);
    const [hx, hy, hz] = o.soul.out.head;
    const way = Math.atan2(YOU[0] - hx, YOU[2] - hz) - Math.atan2(x, z);
    const up = Math.atan2(YOU[1] - hy, YOU[2] - hz) - Math.asin(clamp(y, -1, 1));
    p.gazeX += clamp(0.9 * way, -0.7, 0.7) * much;
    p.gazeY += clamp(0.9 * up, -0.5, 0.5) * much;
  }
  const before = new Float64Array(ROW);
  const after = new Float64Array(ROW);
  /** Down, up, long in the air, and soft where he comes down: whoever jumps over somebody. */
  function jumps(t, from, takes, p) {
    const lands = from + takes;
    p.squash += -0.2 * bell(t - from + 0.05, 0.055) + 0.13 * span(t, from - 0.02, from + 0.1, lands - 0.16, lands - 0.02) - 0.2 * bell(t - lands - 0.06, 0.06) + 0.05 * bell(t - lands - 0.24, 0.08);
    p.leanZ += 0.14 * span(t, from - 0.06, from + 0.06, from + 0.3 * takes, lands - 0.05) - 0.06 * bell(t - lands + 0.1, 0.1);
  }
  function act(o, t, p, me) {
    const n = o.nest;
    const k = down(o, t);
    o.now = t;
    o.puts = place[1];
    o.lift = o === foot ? 0 : Math.max(0, place[1] + o.hovers * k); // so high he sits, or is on his way (crowd.js)
    // Whoever stands is never quite still. Here he lies among the others, and that holds him.
    if (k > 0) for (const key of MOVES) p[key] = still[key] + (p[key] - still[key]) * (1 - (many ? 0.7 : 0.5) * k);
    if (arrive && t < settled + 0.4) {
      if (o === big) comesIn(t, p, me);
      if (first) {
        // What he did there runs out while he jumps up.
        const off = o.bow ? rise(t, o.bow.from, o.bow.from + 0.3) : 0;
        if (off > 0) toRow(p, before);
        if (off < 1) first.act(o, o.bow ? Math.min(t - COMES, o.leaves) : t - COMES, p, (o.me_ ??= { ...me, at: (when, run) => me.at(when + COMES, run) }));
        if (off > 0) {
          toRow(p, after);
          for (let i = 0; i < ROW; i++) after[i] += (before[i] - after[i]) * off;
          fromRow(p, after);
        }
        if (o.bow) {
          const { from, takes } = o.bow;
          jumps(t, from, takes, p);
          for (const s of SIDES) hold(p, s, "wide", 0.9 * span(t, from - 0.02, from + 0.16, from + takes - 0.12, from + takes + 0.1));
          smile(p, span(t, from, from + 0.15, from + takes, from + takes + 0.4));
        }
      }
    }
    const asleep = o.wake > 0 ? 0 : k;
    const heed = Math.max(o.near, call ? 1 : 0, o.waves ? span(t, o.waves.at, o.waves.at + 0.2, o.waves.at + WAVES - 0.4, o.waves.at + WAVES) : 0); // how much he pays attention
    p.squash += (o.sits - 1) * k;
    p.wide += (o === big ? 0.05 : 0.02) * k;
    p.turn += n.turn * k;
    p.leanX += n.lean[0] * k;
    p.leanZ += n.lean[1] * k;
    p.pitch += n.pitch * k;
    p.roll += n.roll * k;
    p.yaw += n.yaw * k;
    p.nod += n.nod * k;
    p.heart += 0.3 * k;
    // He lets himself fall into it, and it gives.
    if (arrive) p.squash -= 0.09 * bell(t - o.settles - 0.5, 0.1);
    if (o === big && top) {
      const sat = down(top, t);
      p.headUp -= 0.03 * sat;
      p.headSquash -= 0.04 * sat;
      if (arrive) p.squash -= 0.07 * bell(t - top.settles - 0.42, 0.09);
    }
    // Tired, and content: only who keeps watch has his eyes quite open.
    const tired = (1 - o.wake) * (1 - heed) * (k - asleep);
    smile(p, 0.5 * k * (1 - asleep) + 0.3 * tired);
    p.upper += 0.5 * tired;
    p.lower += 0.12 * k + 0.16 * tired;
    p.breathDeep *= 1 + 0.9 * k * (1 - 0.3 * o.wake);
    p.breathPace *= 1 - 0.25 * k * (1 - o.wake);
    const lies = o === big ? free_ : none; // which of his hands lie on his belly
    for (const s of lies) hold(p, s, "belly", k);

    // ---- what goes on in him
    if (t > o.settles && o.wake > 0 && !call) {
      // Lids that are heavy come down less often, and eyes that are tired stay where they are.
      if (t > o.blinks) {
        if (o.blinks > 0) {
          me.blink();
          until(t + 0.3);
        }
        o.blinks = t + mix(5, 2.6, o.wake) + 4 * rnd();
      }
      if (t > o.turns) {
        o.turns = t + mix(1.6, 0.7, o.wake) + 2 * rnd();
        o.glance = [0.2 * (rnd() - 0.5), 0.14 * (rnd() - 0.5)];
      }
      const own = k * (1 - 0.8 * o.near);
      p.gazeX += o.glance[0] * own;
      p.gazeY += o.glance[1] * own;
    }
    const d = o.does;
    if (d && (t - d.from > d.long || call)) o.does = null;
    else if (d && t > d.from) {
      const { Lx, Ly, Lz, Rx, Ry, Rz } = p;
      for (let i = 0; i < MOVES.length; i++) stood[i] = p[MOVES[i]];
      d.now = t - d.from;
      d.me ??= { ...me, side: d.side, hand: hand(d.side), long: d.long, r: d.r, at: (when, run) => { if (d.now >= when && !d.done.has(when)) { d.done.add(when); run(); } } };
      d.run(d.now, p, d.me);
      Object.assign(p, { Lx, Ly, Lz, Rx, Ry, Rz });
      // He lies there among the others: smaller than when he stands by himself.
      if (many) for (let i = 0; i < MOVES.length; i++) p[MOVES[i]] = mix(stood[i], p[MOVES[i]], 0.6);
    }
    const { eyes } = o;
    let away = d ? span(t, d.from, d.from + 0.2, d.from + d.long - 0.3, d.from + d.long) : 0; // how much his eyes are busy elsewhere
    if (eyes && t > eyes.to) o.eyes = null;
    else if (eyes?.on.soul.out) {
      const on = span(t, eyes.from, eyes.from + 0.1, eyes.to - 0.12, eyes.to) * k * (1 - heed);
      looks(o, p, eyes.on.soul.out.head, on);
      // That one: he is fond of him, and shuts his eyes for a moment as cats do.
      const fond = span(t, eyes.from + 1.4, eyes.from + 1.75, eyes.from + 2.1, eyes.from + 2.5) * on;
      smile(p, 0.4 * on);
      p.open *= 1 - 0.85 * fond;
      away = Math.max(away, on);
    }
    if (o === guard && !call) sees(o, p, k * (1 - away) * (1 - o.near));
    if (t - o.starts < DREAMS) {
      const u = t - o.starts;
      p.squash += 0.06 * bell(u - 0.1, 0.05) + 0.03 * bell(u - 0.34, 0.05);
      p.headUp += 0.05 * bell(u - 0.12, 0.06);
      p.nod += 0.1 * bell(u - 0.14, 0.08);
      p.roll += 0.08 * n.side * span(u, 0.5, 0.9, 1.2, 1.6);
    }
    const w = wave ? t - wave.from - 0.6 - wave.way * 0.22 * n.slot[0] : 9;
    if (w > -0.6 && w < 1) {
      p.squash += 0.05 * bell(w, 0.14) - 0.035 * bell(w + 0.26, 0.12);
      p.headUp += 0.03 * bell(w - 0.06, 0.13);
      p.leanX += 0.05 * wave.way * bell(w - 0.08, 0.16);
      if (o.waved !== wave && w > -0.05) {
        o.waved = wave;
        me.ripple(0.5, [-0.7 * wave.way, 0.3, 0.3], 3.2, 0.42);
      }
    }
    // Whoever lies in his arm is patted, and it does him good.
    if (t - pats < PATS && (o === held || o === big)) {
      const good = span(t - pats, 0.5, 0.9, PATS - 0.6, PATS) * k;
      if (o === held) {
        p.squash -= 0.02 * patted(t);
        p.open *= 1 - 0.75 * good;
        smile(p, 0.5 * good);
        p.leanX -= 0.04 * n.side * good;
      } else {
        looks(o, p, held.soul.out?.head ?? held.nest.head, span(t - pats, 0.1, 0.25, PATS - 0.5, PATS - 0.3) * (1 - heed), 0.3);
        smile(p, 0.3 * good);
      }
    }
    // Somebody has touched him; or all of them laugh.
    if (o.poked && t - o.poked.at > 1.4) o.poked = null;
    if (o.poked) {
      p.squash -= 0.1 * bell(t - o.poked.at - 0.07, 0.06);
      laughs(o, t - o.poked.at, 1.25, p, o.poked.way);
    }
    if (tickled) laughs(o, t - tickled.at - 0.1 * o.luck - (o === tickled.who ? 0 : 0.12), tickled.long, p, o === tickled.who ? tickled.way : 0);
    // With his eyes shut: and they stay shut unless he is woken.
    const wakes = Math.max(
      o.poked ? span(t, o.poked.at, o.poked.at + 0.1, o.poked.at + 1, o.poked.at + 1.4) : 0, call ? rise(t, call.at + 0.05, call.at + 0.2) : 0,
      tickled ? span(t, tickled.at, tickled.at + 0.15, tickled.at + tickled.long, tickled.at + tickled.long + 0.8) : 0,
    );
    shut(p, 1.05 * asleep * (1 - wakes));
    p.bend -= 0.5 * asleep * (1 - wakes);

    if (call) leaves(o, t, p, me);
    // ---- where his arms are
    const greet = o.waves;
    let up = 0;
    if (greet) {
      const u = t - greet.at;
      if (u > WAVES || call) o.waves = null;
      else {
        up = span(u, 0.08, 0.5, WAVES - 0.7, WAVES - 0.1);
        const rock = Math.sin(TAU * 1.9 * (u - 0.45)) * span(u, 0.4, 0.6, WAVES - 0.8, WAVES - 0.5);
        hold(p, greet.side, WAVING[greet.how], up);
        p[`${greet.side}ax`] += 0.55 * rock;
        p[`${greet.side}x`] += 0.07 * rock;
        p[`${greet.side}lift`] += 0.06 * up;
        smile(p, 0.6 * up);
        p.eyeH += 0.14 * span(u, 0.02, 0.12, 0.7, 1.2);
        p.squash += 0.03 * span(u, 0, 0.3, WAVES - 0.7, WAVES);
        p.roll += 0.06 * (greet.side === "R" ? 1 : -1) * up;
      }
    }
    if (first && t < o.settles) {
      // In the air his hands are his own.
      if (o.bow && t >= o.bow.from + 0.3) for (const s of SIDES) G.grip(o, p, s, 0, t);
      return;
    }
    let holds = rise(t, o.settles + 0.25, o.settles + 0.75);
    if (call) {
      // Whoever has his arm round him who is called lets him go first of all.
      const { who, at } = call;
      const free = o === who || o.nest.to === who || (o === big && held === who);
      holds *= 1 - (o === foot ? rise(t, o.rises + 0.1, o.rises + 0.5) : free ? rise(t, at + 0.02, at + 0.24) : rise(t, o.rises - 0.05, o.rises + 0.24));
    }
    for (const s of SIDES) G.grip(o, p, s, lies.includes(s) ? 0 : holds * (greet?.side === s ? 1 - up : 1), t);
  }
  /** How much his hand comes down on whoever lies in his arm: twice, and it takes its time. */
  const patted = (t) => bell(t - pats - 1, 0.1) + bell(t - pats - 1.5, 0.1);
  /** He comes in first, and has an idea. */
  function comesIn(t, p, me) {
    const w = big.comes;
    const goes = span(t, 0, 0.12, w.takes - 0.3, w.takes + 0.02);
    p.turn += 0.6 * flip * goes;
    p.leanX += 0.09 * flip * goes;
    p.leanZ += 0.1 * goes;
    const step = Math.sin((t / w.each) * TAU);
    hold(p, "L", moved("ready", { y: -0.1 + 0.1 * step }), goes);
    hold(p, "R", moved("ready", { y: -0.1 - 0.1 * step }), goes);
    lands(big, w, me);
    smile(p, 0.8 * span(t, 0.1, 0.4, T.rest - 0.6, T.rest));
  }
  /** Something new. They look up to where it stands; one of them jumps over the others with his hand in the air, and they see him off; and then they go too. */
  function leaves(o, t, p, me) {
    const { who, at, leap: { from, takes, lands: down_ } } = call;
    const u = t - at;
    const his = o === who;
    const way = o.goes_;
    const d = Math.sign(way.to);
    looks(o, p, [-1.2 * W / call.unit / 2, high + 0.9, 1.5], span(u, 0.02 + 0.06 * o.luck, 0.1 + 0.06 * o.luck, from - at - 0.05, from - at + 0.12), 0.5);
    p.eyeH += 0.24 * span(u, 0.03, 0.12, 0.6, 0.9);
    p.squash += 0.06 * bell(u - 0.12, 0.07);
    p.headUp += 0.05 * bell(u - 0.16, 0.1);
    if (!his) {
      // They make room for him, and look after him.
      const [x] = call.begins;
      const off = o.nest.slot[0] - x;
      const near_ = Math.exp(-((off / 1.5) ** 2));
      p.leanX += 0.16 * (Math.sign(off) || 1) * near_ * span(t, at + 0.04, from, from + 0.12, from + 0.45);
      p.squash -= 0.05 * near_ * bell(t - from, 0.1);
      if (who.soul.out) looks(o, p, who.soul.out.head, span(t, from + 0.04, from + 0.16, way.from - 0.06, way.from + 0.12), 0.4);
      smile(p, 0.7 * span(t, from, from + 0.2, way.from + 0.2, way.from + 0.5));
    }
    const goes_ = rise(t, way.from, way.from + 0.18);
    p.squash -= 0.1 * bell(t - way.from + 0.02, 0.06);
    p.turn += 0.75 * d * goes_;
    p.leanX += 0.12 * d * goes_;
    p.leanZ += 0.08 * goes_;
    lands(o, way, me);
    const step = Math.sin(((t - way.from) / way.each) * TAU);
    for (const s of SIDES) hold(p, s, moved("ready", { x: 0.06, y: -0.1 + 0.1 * step * (s === "R" ? 1 : -1), z: 0.1, ez: 0.35 }), goes_);
    if (!his) return;
    jumps(t, from, takes, p);
    me.at(down_, () => {
      me.splash(1.1);
      me.ripple(0.9, [0, 0.1, 0.5], 4.4, 0.4);
    });
    // The hand on the side to which he goes: the other one would be before his face.
    const mine = span(t, from - 0.12, from + 0.1, way.from + 0.1, way.from + 0.3);
    hold(p, "L", moved("up", { x: 0.05, y: 0.16, reach: 0.1 }), mine);
    hold(p, "R", moved("wide", { y: 0.1 }), 0.8 * span(t, from, from + 0.14, down_ - 0.04, down_ + 0.2));
    p.Llift += 0.1 * mine;
    p.Lax += 0.35 * Math.sin(TAU * 2.4 * (t - down_)) * span(t, down_ + 0.06, down_ + 0.16, way.from, way.from + 0.15);
    smile(p, mine);
  }

  // ---------------------------------------------------------- where their hands are
  /** A hand on somebody's skin: `way` round him from where the camera is, that high, and on round him to the side `on`. */
  function onSkin(o, way, y, off, on, up) {
    const { out, stance, rig } = o.soul;
    const u = ((((way - stance.turn) / TAU) % 1) + 1) % 1;
    const p = rig.form.surface.at(u, o.m.along(y));
    const P = out.soft(p);
    const C = out.soft([0, p[1], 0]);
    const n = unit([P[0] - C[0], 0, P[2] - C[2]]);
    return [[P[0] + n[0] * off, P[1], P[2] + n[2] * off], unit([n[2] * on - n[0] * 0.1, up, -n[0] * on - n[2] * 0.1]), mul(n, -1)];
  }
  function hands(t) {
    for (const o of all) {
      o.m.sits(down(o, t));
      // How high he floats just now, for whoever does: so much he comes down.
      if (o.floats && o.soul.out) o.hovers = o.soul.stance.at[1] - o.puts;
    }
    if (!begun && t >= settled) {
      // From the first moment on two of them look at each other; and whoever keeps watch sees that you are there.
      begun = true;
      const awake = all.filter((o) => o.wake > 0 && o !== guard);
      if (awake.length > 1) {
        const [a, b] = awake;
        a.eyes = { on: b, from: t - 1, to: t + 4.2 };
        b.eyes = { on: a, from: t - 1, to: t + 3.8 };
      }
      if (!arrive) things.greets.run(t + 0.9);
      things.greets.again = t + 40;
    }
    happens(t);
    if (first && t < T.rest) first.hands(t - COMES);
    if (call && t > call.at + 0.25) return;
    for (const o of all) {
      const n = o.nest;
      const { to, side } = n;
      if (!o.soul.out || t < o.settles || (to && !to.soul.out)) continue;
      const [near, far] = side > 0 ? ["L", "R"] : ["R", "L"];
      const thick = 0.13 * o.m.size;
      const how = { will: n, near: rise(t, o.settles + 0.1, o.settles + SITS) };
      if (o === big) {
        if (!held?.soul.out) continue;
        // Round whoever lies beside him. Round a small one from behind, until his mitt lies on the arm on the other side; for whoever is larger he
        // is not long enough for that, or only a mitt would be seen there: so it lies over him from the front, all of it.
        const d = held.nest.side;
        const from = o.soul.out.shoulders[d > 0 ? 1 : 0];
        const [w, , p] = onSkin(held, 1.0 * d, held.m.shoulder.y - 0.12 * held.m.size, thick, -d, 0);
        const small_ = Math.hypot(w[0] - from[0], w[1] - from[1], w[2] - from[2]) < 0.9 * o.m.long && held.m.tall < 0.7 * o.m.tall;
        const off = 0.14 * (bell(t - pats - 0.78, 0.1) + bell(t - pats - 1.27, 0.1)); // it is lifted before it pats
        if (small_) G.reach(big, round, mad(w, p, -off), unit([-0.35 * d, -0.8, 0.45]), p, [d * 0.3, 0.3, -1], { long: 1.35, curl: 0.45, ...how });
        else {
          const [W, a, P] = onSkin(held, 0.02 * d, held.m.shoulder.y - 0.42 * held.m.size, 1.25 * thick, d, 0.1);
          G.reach(big, round, mad(W, P, -off), a, P, [0.1 * d, -0.55, 0.9], { long: 1.35, curl: 0.28, front: true, ...how });
        }
        continue;
      }
      // And no arm goes over his own face.
      const y = Math.min(o.m.shoulder.y - 0.3 * o.m.size, to.m.shoulder.y - 0.1 * to.m.size, o.soul.out.head[1] - 1.3 * o.m.head.h - 0.26 * o.m.size);
      if (n.kind === "side") {
        const [w, a, p] = onSkin(to, side * 2.5, y, thick, side, 0);
        G.reach(o, near, w, a, p, [-side * 0.3, -1, -0.2], { long: 1.3, curl: 0.3, ...how });
        const [W, A, P] = onSkin(to, side * (0.45 + 0.25 * o.luck), y - 0.15 * o.luck, thick, -side, 0.05);
        G.reach(o, far, W, A, P, [side * 0.5, -1, 0.2], { long: 1.4, curl: 0.25, front: true, ...how });
      } else if (o === foot) {
        // His arms are folded under his chin.
        const [x, , z] = o.soul.out.head;
        const [ct, st] = [Math.cos(o.soul.stance.turn), Math.sin(o.soul.stance.turn)];
        for (const [s, d] of [["L", -1], ["R", 1]]) {
          const [across, ahead] = [d * 0.42 * o.m.head.w, 0.62 * o.m.head.w];
          G.reach(o, s, [x + ct * across + st * ahead, 1.05 * thick, z - st * across + ct * ahead], unit([-d * ct + 0.25 * st, 0, d * st + 0.25 * ct]), [0, -1, 0], [d * ct, 0.25, -d * st], { long: 1.3, curl: 0.1, front: true, ...how });
        }
      } else if (o === top) {
        // On the head before him.
        const [x, y_, z] = to.soul.out.head;
        const { w, h } = to.m.head;
        for (const [s, d] of [["L", -1], ["R", 1]]) G.reach(o, s, [x + d * 0.52 * w, y_ + 0.98 * h + 0.4 * thick, z - 0.02 * w], unit([0.15 * d, -0.35, 0.8]), [-0.3 * d, -1, -0.2], [d, 0.1, -0.2], { long: 1.2, curl: 0.5, front: true, ...how });
      } else if (n.kind === "corner") {
        // In his lap.
        for (const [s, d] of [["L", -1], ["R", 1]]) {
          const [w, a, p] = onSkin(o, o.soul.stance.turn + 0.5 * d, 0.52 * o.m.shoulder.y, thick, -d, 0.02);
          G.reach(o, s, w, a, p, [d, -0.3, 0.3], { long: 1.2, curl: 0.15, front: true, ...how });
        }
      } else {
        // From behind, on the shoulders of those before him.
        for (const [s, d] of [["L", -1], ["R", 1]]) {
          const on = n.kind === "back" && d === side ? at(side, "side") ?? to : to;
          const [w, , p] = onSkin(on, on === to && n.kind === "back" ? 1.1 * side : 0.6 * d, on.m.shoulder.y + 0.06, thick, d, 0);
          G.reach(o, s, w, unit([0.1 * d, -0.6, 0.6]), p, [d * 0.6, -0.8, -0.2], { long: 1.3, curl: 0.5, front: true, ...how });
        }
      }
    }
  }

  // ---------------------------------------------------------- the picture
  /** Where a ray goes that comes out of the eye through that pixel. */
  function ray(px, py) {
    const [s, c] = [Math.sin(TILT), Math.cos(TILT)];
    const [x, y] = [(px - view.on[0]) / view.unit, (view.on[1] - py) / view.unit];
    return { eye: [view.at[0], view.at[1] + 15 * s, view.at[2] + 15 * c], way: unit([x, y * c - 15 * s, -y * s - 15 * c]) };
  }
  /** His way out of the picture. */
  function goes(o, to, x, from) {
    o.far = Math.abs(to - x);
    o.beat ??= 0.4;
    return { ...leg(o, from, clamp(0.42 + 0.09 * o.far, 0.6, 0.95), 1), to };
  }
  const called = (o) => o.id ?? o.soul.name;
  const named = (id) => all.find((o) => called(o) === id);
  const quiet = () => call === null && G.time >= T.rest;
  let looked = 0; // when they last looked where the pointer is
  const does = {
    /**
     * Something new is to be done, and it is for `who` (left out, for whoever keeps watch). Says in how many seconds he stands before all of them with
     * his hand in the air, and in how many all of them are gone: { stands, gone }.
     */
    call(who) {
      if (call) return { stands: call.stands - G.time, gone: gone - G.time };
      const now = G.time;
      const his = named(who) ?? guard;
      const from = all.map((o) => stands(o, now)[0]);
      const begins = [...stands(his, now)];
      // He is on his feet first: that takes longer from his belly, and for whoever is heavy.
      const way = leap(his, now + (his === foot ? 0.42 : his === big ? 0.36 : 0.28));
      call = { who: his, at: now, leap: way, begins, unit: near, low, stands: way.lands + 0.16 };
      further();
      const out = W / 2 / call.unit;
      // Each to his side, and whoever is in the middle to where there are fewer. The furthest out goes first: so nobody passes anybody.
      const line = { "-1": [], 1: [] };
      const x = (o) => from[o.i];
      for (const o of all.filter((o) => o !== his).sort((a, b) => Math.abs(x(b)) - Math.abs(x(a)))) {
        const d = Math.abs(x(o)) > 0.6 ? Math.sign(x(o)) : line[1].length === line[-1].length ? -flip : line[1].length < line[-1].length ? 1 : -1;
        line[d].push(o);
      }
      for (const d of [-1, 1]) line[d].forEach((o, k) => {
        // They see him off, and are on their feet when he comes down.
        o.rises = Math.max(way.lands - 0.42 + 0.1 * o.luck, now + 0.1);
        if (o === top) o.rises = now + 0.06;
        o.goes_ = goes(o, d * (out + 1.4 * o.m.broad), x(o), way.lands + 0.04 + 0.09 * k);
      });
      his.rises = now + 0.02;
      his.goes_ = goes(his, -(out + 1.4 * his.m.broad), way.to[0], way.lands + 0.5);
      gone = Math.max(...all.map((o) => o.goes_.from + o.goes_.takes));
      return { stands: call.stands - now, gone: gone - now };
    },
    /** Whether nobody is there any more. */
    over: () => G.time >= gone,
    /** All of them have settled. */
    settled: () => G.time >= T.rest,
    /** Whether so much is going on that every picture counts. While they only lie there `moved` says when there is something new to be seen. */
    lively: () => call !== null || G.time < Math.max(T.rest + 0.5, tickled ? tickled.at + tickled.long + 0.9 : 0) || all.some((o) => o.poked !== null || o.waves !== null || (o.near > 0.02 && o.near < 0.98)),
    /** How far anything of them has gone since the last time this was asked and they had gone more than `least`: in pixels. */
    moved(least = 0) {
      let far = 0;
      for (const o of all) {
        const { out, stance: { face } } = o.soul;
        if (!out) continue;
        const { head, numbers: U } = out;
        const [l, r] = [slots.uArm + 13 * 4, slots.uArm + (ARM + 13) * 4];
        const h = o.m.head.h;
        const now = o.now_;
        for (let i = 0; i < 3; i++) [now[i], now[i + 3], now[i + 6]] = [head[i], U[l + i], U[r + i]];
        // His eyes are small, and one sees them move sooner than anything else of him.
        [now[9], now[10], now[11], now[12]] = [0.8 * h * face.gazeX, 0.8 * h * face.gazeY, h * face.L.open, h * face.R.open];
        for (let i = 0; i < now.length; i++) far = Math.max(far, Math.abs(now[i] - o.then_[i]) * view.unit);
      }
      if (far > least) for (const o of all) o.then_.set(o.now_);
      return far;
    },
    /** Who is there in the picture at that pixel, or null. */
    who(px, py) {
      const { eye, way } = ray(px, py);
      let best = null;
      for (const o of all) {
        const hit = o.soul.pick(eye, way, 0.16);
        if (!hit) continue;
        const far = Math.hypot(...hit.world.map((v, i) => v - eye[i]));
        if (!best || far < best.far) best = { o, far };
      }
      return best && called(best.o);
    },
    /** Somebody has been touched: he giggles, and whoever is next to him looks at him. */
    poke(who) {
      const o = named(who);
      if (!o || !quiet()) return;
      o.does = null;
      asked = G.time;
      if (o.wake > 0 && !o.waves && !o.poked && rnd() < 0.4) greets(o, G.time);
      else o.poked = { at: G.time, way: rnd() < 0.5 ? -1 : 1 };
      const [a] = all.filter((q) => q !== o && q.wake > 0).sort((p, q) => Math.abs(p.nest.slot[0] - o.nest.slot[0]) - Math.abs(q.nest.slot[0] - o.nest.slot[0]));
      if (a) a.eyes = { on: o, from: G.time + 0.15, to: G.time + 2.2 };
    },
    /** Now all of them laugh. */
    tickle(who) {
      if (!quiet()) return;
      const on = tickled ? G.time - tickled.at : 9;
      // While they still laugh they only go on with it.
      if (on < tickled?.long - 0.5) tickled.long = on + 1.9;
      else tickled = { at: G.time, long: 1.9, who: named(who) ?? big, way: rnd() < 0.5 ? -1 : 1 };
      for (const o of all) o.does = o.waves = null;
    },
    /** The pointer is at that pixel; or nowhere. They look at it when it is near. */
    look(px, py, there = true) {
      const soon = 1 - Math.exp(-6 * clamp(G.time - looked, 0, 0.1));
      looked = G.time;
      if (there) asked = looked;
      for (const o of all) {
        if (!o.soul.out) continue;
        const [hx, hy] = o.soul.out.head;
        const [x, y] = [(px - view.on[0]) / view.unit - (hx - view.at[0]), (view.on[1] - py) / view.unit - hy];
        const near = there && o.wake > 0 && quiet() ? 1 - smooth(1.8, 3.6, Math.hypot(x, y)) : 0;
        o.near += (near - o.near) * soon;
        if (Math.abs(near - o.near) < 0.01) o.near = near;
        o.soul.look(clamp(x / 2.2, -1, 1), clamp(y / 2.2, -1, 1), o.near);
      }
    },
    /** Where the head of one of them is in the picture, and half how high it is there: for whatever the page wants to say beside it. */
    head(who) {
      const o = named(who) ?? big;
      const [x, y, z] = o.soul.out?.head ?? o.nest.head;
      const [s, c] = [Math.sin(TILT), Math.cos(TILT)];
      const k = (view.unit * 15) / (15 - c * (z - view.at[2]) - s * y);
      return [view.on[0] + (x - view.at[0]) * k, view.on[1] - (c * y - s * (z - view.at[2])) * k, o.m.head.h * k];
    },
    guard: () => called(guard),
    /**
     * How all of them would be drawn on a sheet of paper, those behind first: { name, at: where his foot is in the picture, unit: how many pixels one of
     * the stage's units is there, turn: how far he leans over, sleeps }.
     */
    drawn: () => [...all].sort((a, b) => a.nest.slot[1] - b.nest.slot[1]).map((o) => {
      const n = o.nest;
      const [x, z] = n.slot;
      const y = o === foot ? 0 : n.high;
      const [hx, hy] = n.head;
      const [s, c] = [Math.sin(TILT), Math.cos(TILT)];
      return { name: o.soul.name, at: [view.on[0] + (x - view.at[0]) * view.unit, view.on[1] - (c * y - s * (z - view.at[2])) * view.unit], unit: view.unit, turn: o === foot ? 0 : Math.atan2(hx - x, hy - y), sleeps: o.wake === 0 };
    }),
    busy: () => call !== null || G.time < busy,
    nameOf: (o) => Object.keys(moments).find((k) => moments[k].run === o.does?.run) ?? null,
    /** One of the small things, now: "yawn", "dream", "wave", "eyes", "pats", "greets", "shifts" or "own". */
    now: (what) => quiet() && happens(G.time, what),
  };
  return {
    T, does, stands, act, hands, size,
    frame,
    out: () => 1,
    // How high his foot is says nothing about somebody who is tipped over, nor about whoever floats and is held down here: nothing in him is
    // thrown by that.
    firm: (o) => Math.max(
      o === foot && o.soul.out ? smooth(0, 0.5, o.soul.stance.pitch) : 0, o.floats ? down(o, G.time) : 0,
      o === call?.who ? 0.75 * span(G.time, call.leap.from, call.leap.from + 0.1, call.leap.lands + 0.1, call.leap.lands + 0.4) : 0, // and he stops at once where he comes down
    ),
    loose(o, t, side) {
      if (first && t < o.settles) return first.loose(o, t - COMES, side);
      if (o !== big) return arrive ? smooth(0, 0.3, t) : 1;
      return side === round ? 1 : 1 - down(big, t);
    },
    light(o, t, s) {
      if (first && t < T.rest) first.light(o, t - COMES, s);
      const k = down(o, t);
      const [hx, hy, hz, glow] = s.hearth ?? [0, 1, 1.1, 0];
      s.hearth = [mix(hx, 0, k), mix(hy, 1, k), mix(hz, 1.1, k), mix(glow, 0.32 * down(big, t), k)];
      if (o.nest.high > 0 && o !== foot) s.ground = Math.min(s.ground, 1 - k);
    },
    /** Nobody who hangs on somebody has a shadow of his own beside him: his part of it lies under the heap, and the softer the higher he is. */
    shade(o, t) {
      const n = o.nest;
      const k = down(o, t);
      if (o === foot) {
        // All of him lies there, though his foot is up in the air.
        const { at } = o.soul.stance;
        const m = o.soul.out.soft([0, 0.42 * o.soul.rig.now.height, 0]);
        return [0.4 * (m[0] - at[0]) * k, 0.4 * (m[2] - at[2]) * k, -at[1] * k];
      }
      return o.m.tail || o.floats ? [-0.3 * n.side * k, 0, 0.7 * k] : [0, 0, 0];
    },
    close: (t) => 0.8 * down(big, t),
  };
}

/** Made ready bit by bit: { go(ms), begin() } (rehearse.js). people, options: as createHug has them, and `arrive`: they come in first; `most`: so
 *  many pixels one unit is at most. What else can be asked of it is in `does` above. */
export const prepareHome = inSteps((people, options) => {
  // There is no row to come from.
  const how = { from: { cam: camera([0, 2.2, 12.8], [0, 1.32, 0], 1, 1), high: 200 }, ...options };
  return ground(people.map((p) => ({ at: [0, 0], ...p })), how, (G) => plot(G, how));
});
/** The same at once. */
export const createHome = (people, options) => prepareHome(people, options).begin();
