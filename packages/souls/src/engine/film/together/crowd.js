// What people in one scene do to each other, whichever scene it is: they press on each other, they shine on each other, and their hands
// reach for places that are not on themselves. All of it changes little by little: nothing here is there from one picture to the next.
import { TAU, add, clamp, len, mad, mix, mul, qinv, qrot, qturn, smooth, sub, unit } from "../math.js";
import { flatHands, hold } from "../poses.js";
import { ARM, LAMPS, slots } from "../shaders.js";
import { formOf } from "../shapes.js";
import { meet, midst, mx, mz, posed, spine } from "./people.js";

const { shoulder: SHOULDER, upper, fore } = formOf("cairn").build.arms; // poses are said in his measures (rig.js)
const LONG = upper + fore;
const PRESS = 4; // so many others can press on somebody (TOUCH in shaders.js, beside his own hands and his head)
const SHINE = 6; // and so many can shine on him (KIN there)

/** Something that is turned up and down like a lamp: `x` goes to `to`, neither at once nor past it. quick: how soon, in turns a second. */
function dims(it, to, dt, quick) {
  const e = it.x - to;
  const t = (it.v + quick * e) * dt;
  const k = Math.exp(-quick * dt);
  it.x = to + (e + t) * k;
  it.v = (it.v - quick * t) * k;
}

/** The larger of two, and nowhere a corner: `w` is how far off the one begins to give way to the other (as in rig.js). */
export const more = (a, b, w) => Math.max(a, b) + (Math.max(w - Math.abs(a - b), 0) ** 2 / w) * 0.25;

// How a hand gets to where it holds somebody. It has weight: so fast it goes at most, in units a second, and so quickly it gets going.
const FAST = 7;
const PULL = 80;
const MOST = 2.5; // so far round him a hand goes from its own shoulder, before him or behind him
const ASIDE = 0.17; // and so far from the middle of him the way there passes at least
const STAYS = { ...flatHands.belly, ex: 0.6, ey: -0.9 };
const TURNS = 9; // and so quickly his elbow comes round, in radians a second

// How far from the middle of him a wrist is when it is on his skin, at every height: his body and his head. And how far it has to be on its way
// from one place to another. That has no steps: a hand that comes down past a shoulder is far enough out before it is as low as that.
const HEIGHTS = 40;
function keepsOff({ line, seat, half }, fit) {
  const top = seat[1] + 2 * half[1] + 0.4;
  const skin = line.map(([r, y]) => [r, y]);
  for (let i = 0; i <= 8; i++) skin.push([half[0] * Math.sin((Math.PI * i) / 8), seat[1] + half[1] * (1 - Math.cos((Math.PI * i) / 8))]);
  const far = (steep, more) => {
    const list = Float64Array.from({ length: HEIGHTS + 1 }, (_, i) => Math.max(...skin.map(([r, y]) => r - steep * Math.abs((top * i) / HEIGHTS - y))) + more);
    return (y) => {
      const x = clamp(y / top) * HEIGHTS;
      const i = Math.min(HEIGHTS - 1, Math.floor(x));
      return Math.max(mix(list[i], list[i + 1], x - i), 0.1);
    };
  };
  // How high he is there, so far from the middle of him: a hand over his shoulder goes out over it first, and only then down.
  const wide = Math.max(...line.map(([r]) => r)) + 0.3;
  const least = 0.13 * fit + 0.02;
  const high = Float64Array.from({ length: HEIGHTS + 1 }, (_, i) => Math.max(...line.map(([r, y]) => y - 6 * Math.max(0, (wide * i) / HEIGHTS - r))) + least);
  return {
    skin: far(4, -0.03), free: far(1, least),
    top: (r) => {
      const x = clamp(r / wide) * HEIGHTS;
      const i = Math.min(HEIGHTS - 1, Math.floor(x));
      return mix(high[i], high[i + 1], x - i);
    },
  };
}

/**
 * all: the people (people.js), each with his `soul` and his measures `m`. clock(): what time it is in the scene. left(o): how far somebody
 * has left his own picture, 0 to 1: those who stand close to each other in the row do not touch for that.
 */
export function createCrowd(all, clock, left) {
  for (const o of all) {
    o.press = [];
    o.line = null;
    o.hands = { L: null, R: null };
    o.dodges = { x: 0, z: 0, vx: 0, vz: 0 }; // so far his head is aside, on the stage
    o.lit = all.filter((b) => b !== o).map((b) => ({ b, x: 0, v: 0, far: 0, near: 0, on: false, at: [0, 0, 0] }));
  }
  let last = null;
  let dt = 1 / 60;

  // ---------------------------------------------------------- they press on each other
  /** Once in every picture, before the others: it also finds out where everybody is. */
  function contacts() {
    const now = clock();
    dt = last === null ? 1 / 60 : clamp(now - last, 1e-4, 0.1);
    last = now;
    for (const o of all) {
      o.press.length = 0;
      o.line = spine(o, o.soul.out.soft);
      o.left = left(o);
    }
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const [a, b] = [all[i], all[j]];
      const [p, q] = [a.soul.stance.at, b.soul.stance.at];
      if (Math.hypot(p[0] - q[0], p[2] - q[2]) > a.m.broad + b.m.broad + 1.6) continue;
      const c = meet(a, b, a.line, b.line, a.soul.stance.turn, b.soul.stance.turn);
      if (c.into < -0.25) continue;
      const off = 0.4 * (1 - smooth(0, 0.3, Math.max(a.left, b.left)));
      // The larger of two gives way more: he is the softer place to land on.
      const share = clamp(0.5 + 0.3 * (a.m.broad - b.m.broad), 0.3, 0.7);
      a.press.push({ much: c.into, x: c.ax, y: c.y, z: c.az, ux: c.ux, uz: c.uz, r: c.ra, off, gives: share, round: share > 0.5 ? 1.1 : 2.6 });
      b.press.push({ much: c.into, x: c.bx, y: c.y, z: c.bz, ux: -c.ux, uz: -c.uz, r: c.rb, off, gives: 1 - share, round: share < 0.5 ? 1.1 : 2.6 });
    }
    for (const o of all) {
      o.press.sort((a, b) => b.much - a.much);
      // Those who press most. Whoever is about to be one of them, or one of them no longer, does not press yet, or any more.
      const least = o.press[PRESS]?.much ?? -1;
      o.soul.touch(o.press.slice(0, PRESS).map(({ much, x, y, z, ux, uz, r, off, gives, round }) => {
        const far = r - Math.max(much, 0) * gives * smooth(0, 0.12, much - least) + round - Math.min(much, 0) + off;
        return { world: [x + ux * far, y, z + uz * far], press: round };
      }));
    }
  }

  // ---------------------------------------------------------- they shine on each other
  /** The colour somebody shows at a place near him, and how strong. */
  function shows(o, x, y, z, much) {
    const U = o.soul.out.numbers;
    const { tints } = o.soul.stance;
    const c = [0, 0, 0, much];
    let sum = 1e-9;
    for (let i = 0; i < LAMPS; i++) {
      const at = slots.uLamp + i * 4;
      const w = U[at + 3] * Math.exp(-Math.min(60, ((U[at] - x) ** 2 + (U[at + 1] - y) ** 2 + (U[at + 2] - z) ** 2) * U[slots.uTint + i * 4 + 3] * 0.6));
      sum += w;
      for (let k = 0; k < 3; k++) c[k] += tints[i][k] * w;
    }
    for (let k = 0; k < 3; k++) c[k] /= sum;
    return c;
  }
  function shine() {
    for (const o of all) {
      const s = o.soul.stance;
      for (const n of o.lit) {
        const { b } = n;
        const high = 0.42 * b.m.body + (b.lift ?? 0);
        midst(b.line, high);
        n.at[0] = mx;
        n.at[1] = high;
        n.at[2] = mz;
        n.far = Math.hypot(mx - s.at[0], mz - s.at[2]) - b.m.broad;
        n.near = (1 - smooth(1.2, 2.2, n.far - o.m.broad + 0.9)) * smooth(0, 0.5, Math.max(o.left, b.left));
      }
      o.lit.sort((a, b) => a.far - b.far);
      // The nearest of them. Whoever is no longer one of those goes out first, and only then somebody else lights up in his place.
      let on = 0;
      for (const n of o.lit) if (n.on) on++;
      s.kin = [];
      for (let i = 0; i < o.lit.length; i++) {
        const n = o.lit[i];
        const wanted = i < SHINE && n.near > 0;
        if (wanted && !n.on && on < SHINE) {
          n.on = true;
          on++;
        }
        if (!n.on) continue;
        dims(n, wanted ? n.near : 0, dt, 11);
        if (!wanted && n.x < 0.003) {
          n.on = false;
          n.x = n.v = 0;
          on--;
          continue;
        }
        const { b, at: [bx, by, bz] } = n;
        s.kin.push({ a: [bx, by, bz, b.m.girth(by - (b.lift ?? 0)) * 0.96], b: [...b.soul.out.head, b.m.head.r], c: shows(b, mix(bx, s.at[0], 0.4), Math.min(1.1, by + 0.2), mix(bz, s.at[2], 0.4), clamp(n.x)) });
      }
    }
  }

  // ---------------------------------------------------------- their heads make room
  /** An arm of somebody else that would go through his head has him lean aside, away from whose arm it is. Once in every picture, after `contacts`. */
  function heads() {
    for (const o of all) {
      const { head: [hx, cy, hz] } = o.soul.out;
      const { w, h } = o.m.head;
      const { dodges } = o;
      // Where it would be if it did not lean aside: from there it is worked out, or it would go to and fro.
      const [cx, cz] = [hx - dodges.x, hz - dodges.z];
      let [px, pz] = [0, 0];
      for (const q of all) {
        if (q === o || Math.max(q.left, o.left) < 0.05) continue;
        const { out: { numbers: U, hands }, stance: { at } } = q.soul;
        for (const side of [0, 1]) {
          let deep = 0;
          let [bx, bz, wide] = [0, 0, 0];
          for (let n = 4; n <= ARM; n++) {
            // His arm, and at the end of it his hand.
            const a = slots.uArm + (side * ARM + n) * 4;
            const last = n === ARM;
            const r = last ? 0.8 * hands[side].r : U[a + 3];
            const [ax, ay, az] = last ? hands[side].middle : [U[a], U[a + 1], U[a + 2]];
            const [x, y, z] = [(ax - cx) / (w + r), (ay - cy) / (h + r), (az - cz) / (w + r)];
            const l = Math.hypot(x, y, z);
            if (1 - l > deep) [deep, bx, bz, wide] = [1 - l, x, z, w + r];
          }
          if (deep <= 0) continue;
          const l = Math.hypot(cx - at[0], cz - at[2]) || 1;
          const [x, z] = [(0.7 * (cx - at[0])) / l - bx, (0.7 * (cz - at[2])) / l - bz];
          const k = (deep * wide) / Math.max(Math.hypot(x, z), 1e-3);
          px += x * k;
          pz += z * k;
        }
      }
      const far = Math.hypot(px, pz);
      const most = 0.55 * w + 0.12 * o.m.size;
      const k = far > 1e-6 ? (most * Math.tanh(far / most)) / far : 0;
      const e = Math.exp(-7 * dt);
      for (const [n, to] of [["x", px * k], ["z", pz * k]]) {
        // Neither at once nor past it.
        const v = n === "x" ? "vx" : "vz";
        const off = dodges[n] - to;
        const goes = (dodges[v] + 7 * off) * dt;
        dodges[n] = to + (off + goes) * e;
        dodges[v] = (dodges[v] - 7 * goes) * e;
      }
    }
  }
  /** So he leans aside, for as much of it as counts. */
  function yields(o, p, much = 1) {
    const { x, z } = o.dodges;
    if (Math.abs(x) + Math.abs(z) < 1e-4) return;
    const k = (1.6 * much) / (o.m.head.y - o.m.hover);
    const [c, s] = [Math.cos(p.turn), Math.sin(p.turn)];
    p.leanX += (c * x - s * z) * k;
    p.leanZ += (s * x + c * z) * k;
  }

  // ---------------------------------------------------------- where their hands are
  /**
   * What an arm of his has to know that takes hold of something. Where his hand is is said as a way round himself: `a`, how far round him from
   * his own shoulder, less than 0 before him and more behind him; `r`, how far from his middle; and `y`, how high, in his own space at rest.
   * So a hand goes round its owner. The straight way from before him to behind him would lead through him.
   */
  function holder(o, i) {
    const { rig, stance } = o.soul;
    const { size, depth, long } = o.m;
    const { shoulder: S } = rig.now;
    const none = () => ({ a: 0, r: 0, y: 0 });
    return {
      i, o, arm: stance.arms[i], from: Math.atan2(S[0], S[2] / depth), root: Math.hypot(S[0], S[2] / depth), long: long / size, fast: Math.min(FAST, 8.5 * long),
      // Where it is, how fast it goes, in units of the stage; where it has to go, how fast that goes; where it holds on, and where it would be by itself.
      at: none(), v: none(), to: none(), goes: none(), want: none(), is: null, off: none(), on: false, lets: false, when: 0, firm: 1, much: 0, asked: 0, fits: 1, swings: 0, behind: null, elbow: [1, 0, 0], bent: false,
    };
  }
  for (const o of all) {
    o.keeps = keepsOff(o.soul.rig.now, o.m.long / LONG / o.m.size);
    o.reaches = { L: holder(o, 0), R: holder(o, 1) };
  }
  /** That place, as a way round him: which way round is said by `near`, the way that is meant when there are two. */
  function round(h, [x, y, z], near) {
    const Z = z / h.o.m.depth;
    const r = Math.hypot(x, Z);
    // Right in the middle of him there is no way round him: there it is the one that is meant.
    const off = 0.4 * Math.max(0, 1 - r / 0.4);
    let a = Math.atan2(x + off * Math.sin(h.from + near), Z + off * Math.cos(h.from + near)) - h.from;
    a -= TAU * Math.round((a - near) / TAU);
    return { a, r, y };
  }
  /** Where that is. swings: how much his hand is on a way of its own, and not where it holds on: then it keeps off him, and off his own shoulder,
   *  where his arm would have to fold up. Too near to that it goes round it, and rather under it than over it. */
  function place(h, { a, r, y }, swings) {
    const { keeps } = h.o;
    const w = mix(0.12, 0.35, swings);
    const skin = (y) => mix(keeps.skin(y), keeps.free(y), swings);
    r = more(r, skin(y), w);
    // It never gets past the middle of him on the other side, also not when it goes on a little further than it was meant to.
    const far = passes(h.root, r);
    const over = Math.abs(a) - far + 0.4;
    if (over > 0) a = Math.sign(a) * (far - 0.4 + 0.4 * Math.tanh(over / 0.4));
    const least = mix(0.5, 0.74, swings) * h.long;
    const sy = h.o.soul.rig.now.shoulder[1];
    let [x, up, z] = [r * Math.sin(a), y - sy, r * Math.cos(a) - h.root];
    let d = Math.hypot(x, up, z);
    if (d < 1.3 * least) {
      up -= 0.3 * least * smooth(least, 0, d);
      d = Math.hypot(x, up, z);
      const k = more(d, least, 0.3 * least) / Math.max(d, 1e-6);
      [x, up, z] = [x * k, up * k, z * k + h.root];
      y = sy + up;
      a = Math.atan2(x, z);
      r = more(Math.hypot(x, z), skin(y), w);
    }
    return [r * Math.sin(h.from + a), y, r * Math.cos(h.from + a) * h.o.m.depth];
  }
  /**
   * It goes after where it has to go as a hand does: it goes along with that, gets going softly, and is slow again when it is there. When that is
   * somewhere else from one picture to the next, it goes there. much: how much it is drawn there yet: at first it goes on the way it went.
   * `firm`: how much it is where it would be by itself.
   */
  function chases(h, G, step, much) {
    const { at, v, to, goes, firm } = h;
    const { size } = h.o.m;
    const round = Math.max(at.r, 0.3) * size;
    const pull = PULL * (1 + 5 * firm);
    const fast = h.fast * (1 + 2 * firm);
    const soon = 1 - Math.exp(-28 * step);
    for (const k in at) {
      goes[k] += (clamp(((G[k] - to[k]) * (k === "a" ? round : size)) / step, -fast, fast) - goes[k]) * soon;
      to[k] = G[k];
    }
    const [ea, er, ey] = [(G.a - at.a) * round, (G.r - at.r) * size, (G.y - at.y) * size];
    const far = Math.hypot(ea, er, ey);
    // Never faster than it can still stop.
    const k = Math.min(mix(15, 40, firm) * far, Math.sqrt(1.3 * pull * far)) / Math.max(far, 1e-6);
    let [va, vr, vy] = [goes.a + ea * k, goes.r + er * k, goes.y + ey * k];
    const l = Math.min(1, fast / Math.max(Math.hypot(va, vr, vy), 1e-6));
    const soft = Math.min(1, mix(45, 90, firm) * step) * much;
    [va, vr, vy] = [(va * l - v.a) * soft, (vr * l - v.r) * soft, (vy * l - v.y) * soft];
    const m = Math.min(1, (pull * step) / Math.max(Math.hypot(va, vr, vy), 1e-9));
    v.a += va * m;
    v.r += vr * m;
    v.y += vy * m;
    at.a += (v.a * step) / round;
    at.r += (v.r * step) / size;
    at.y += (v.y * step) / size;
  }
  /** So far round him a hand goes that is `r` from the middle of him, for the straight way to it from his shoulder to leave some of him on one side. */
  function passes(root, r) {
    let [a, b] = [1.5, MOST];
    for (let i = 0; i < 7; i++) {
      const m = (a + b) / 2;
      if ((root * r * Math.sin(m)) / Math.sqrt(root * root + r * r - 2 * root * r * Math.cos(m)) > ASIDE) a = m;
      else b = m;
    }
    return b;
  }
  const wraps = { free: 0, goes: 0 };
  /** So far round him his arm comes straight (`free`), and so far at all, when it is `most` long: from his shoulder to where it comes to lie on
   *  him, along him, and straight on from there. */
  function round_(h, r, y, most) {
    const ry = h.o.soul.rig.now.shoulder[1];
    const lies = Math.max(h.o.keeps.skin(y), h.o.keeps.skin((y + ry) / 2)) + 0.1;
    const flat = Math.sqrt(Math.max(most * most - (y - ry) ** 2, (0.4 * most) ** 2));
    wraps.free = Math.acos(Math.min(1, lies / h.root)) + Math.acos(Math.min(1, lies / r));
    wraps.goes = Math.max(wraps.free + Math.max(flat - Math.sqrt(Math.max(h.root * h.root - lies * lies, 0)) - Math.sqrt(Math.max(r * r - lies * lies, 0)), 0) / lies, 0.6);
    return wraps;
  }

  /**
   * How a place and a way on the stage are said in his own space at rest: worked out backwards through his body, as he stands now or as he will
   * stand. soft: from there to the stage; back: his turn undone; bend, twist: how he is bent; at: where he is.
   */
  function inside(o, d, soft, back, bend, twist, [, floor]) {
    const { height } = o.soul.rig.now;
    const { size } = o.m;
    const l = Math.hypot(...bend);
    const [bx, bz] = l > 1e-4 ? [bend[0] / l, bend[1] / l] : [1, 0];
    /** A way at that height: he is turned, and bent there. */
    const way = (v, y) => {
      const high = clamp((y - floor) / (height * size));
      const [c, s] = [Math.cos(l * high), Math.sin(l * high)];
      const [ct, st] = [Math.cos(twist * high * high), Math.sin(twist * high * high)];
      const r = qrot(back, v);
      const q = r[0] * bx + r[2] * bz;
      const q2 = c * q - s * r[1];
      const [x, z] = [r[0] + bx * (q2 - q), r[2] + bz * (q2 - q)];
      return [(ct * x - st * z) * d, s * q + c * r[1], st * x + ct * z];
    };
    return {
      way,
      /** A place: `w` is where it was in the last picture, and comes to be where it is now. */
      place(W, w) {
        for (let n = 0; n < 4; n++) {
          const off = way(sub(W, soft([w[0] * d, w[1], w[2]])), W[1]);
          for (let k = 0; k < 3; k++) w[k] += clamp(off[k] / size, -0.12, 0.12);
        }
        return w;
      },
    };
  }
  /**
   * One of his hands wants to be there: his wrist at W, his mitt along `aim`, his palm to `palm`, his elbow out to `pole`, all on the stage. For as
   * long as nobody asks again it stays where it is on him.
   * will: { slot, turn, lean } where he will stand, and how. near: so much he is there already. On his way he holds his arm as he will hold it: what
   * will be on the one side of him is on the other one now, and the way from there to here leads through him. front: before him in any case.
   */
  function reach(o, side, W, aim, palm, pole, { open = 1, curl = 0.2, long = 1.2, lift = 0, head = 0, front = false, near = 1, will = null } = {}) {
    const { rig, out, stance } = o.soul;
    if (!out) return;
    const h = o.reaches[side];
    const d = h.i * 2 - 1;
    const { size } = o.m;
    const [rx, ry, rz] = rig.now.shoulder;
    const hand = (o.hands[side] ??= { ...flatHands.rest });
    const most = o.m.long * long * 1.12;
    const { want } = h;
    let sum = 0;
    let stretch = 0;
    let [ax, ay, az, px, py, pz, ex, ey, ez] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const now of [false, true]) {
      const much = now ? near : 1 - near;
      if (much <= 0 || (!now && !will)) continue;
      const soft = now ? out.soft : posed(o, will.slot, will.turn, will.lean);
      const he = now ? inside(o, d, soft, qinv(out.root), stance.bend, stance.twist, stance.at) : inside(o, d, soft, qturn(-will.turn, 0, 0), will.lean, 0, [0, o.m.hover, 0]);
      // Not from where his arm begins now: that slides about on his skin, and his hand would slide with it.
      const shoulder = soft([d * rx, ry, rz]);
      // No further than his arm goes, and not right at his own shoulder, where his elbow would not know which way to go.
      let to = W;
      let far = sub(to, shoulder);
      const least = 0.5 * o.m.long;
      if (len(far) < least) {
        to = mad(to, unit(aim), least - len(far));
        far = sub(to, shoulder);
      }
      // His arm is stretched softly: where it ends the hand does not stop in one frame.
      const soon = 0.8 * most;
      if (len(far) > soon) to = mad(shoulder, far, (soon + (most - soon) * Math.tanh((len(far) - soon) / (most - soon))) / len(far));
      const key = now ? "raw" : "plan";
      const w = he.place(to, (hand[key] ??= [...rig.now.rest.at(-1).slice(0, 3)]));
      // Before him or behind him: as it is nearer when he stands where he will stand.
      const one = round(h, w, h.behind ? 1.2 : -1.2);
      if (front) h.behind = false;
      else if (!now || !will || h.behind === null) {
        const { a } = round(h, w, 0);
        if (h.behind === null || (h.behind ? a < -0.9 && a > -2.6 : a > 0.9 && a < 2.6)) h.behind = a > 0;
        one.a = round(h, w, h.behind ? 1.2 : -1.2).a;
      }
      // Before him it goes under his chin, and not across his own face.
      const chin = Math.min(rig.now.seat[1] - 0.16, ry);
      one.y -= (more(one.y, chin, 0.12) - chin) * smooth(0.7, 1.2, -one.a);
      // And never so far round him that the way from his shoulder to his hand leads past the middle of him on the other side: his arm would be there at once.
      const out_ = more(one.r, o.keeps.skin(one.y), 0.12);
      const goes = Math.min(round_(h, out_, one.y, (1.02 * most) / size).goes, passes(h.root, out_));
      // A place he would have to reach for through himself, where he will stand, he does not reach for at all: that hand stays with him.
      if (!now) h.fits = 1 - smooth(0.25, 0.7, Math.abs(one.a) - goes);
      // Up to there softly: where it ends the hand does not stop in one frame.
      const end = 0.75 * goes;
      if (Math.abs(one.a) > end) one.a = Math.sign(one.a) * (end + (goes - end) * Math.tanh((Math.abs(one.a) - end) / (goes - end)));
      for (const k in want) want[k] = sum ? mix(want[k], one[k], much) : one[k];
      // And his arm no longer than it has to be, or his elbow would stick out.
      stretch += much * clamp((1.14 * Math.min(len(far), most)) / o.m.long, 0.9, long);
      const [A, P, E] = [he.way(unit(aim), to[1]), he.way(unit(palm), to[1]), he.way(unit(pole), to[1])];
      [ax, ay, az, px, py, pz, ex, ey, ez] = [ax + A[0] * much, ay + A[1] * much, az + A[2] * much, px + P[0] * much, py + P[1] * much, pz + P[2] * much, ex + E[0] * much, ey + E[1] * much, ez + E[2] * much];
      sum += much;
    }
    hand.own = true;
    hand.pole = [ex, ey, ez];
    Object.assign(hand, { ax, ay, az, px, py, pz, open, curl, reach: stretch, lift, head });
  }
  /** Where every hand is by itself, and how fast it goes there: from there it sets out. Once in every picture, like `contacts`. */
  function hands() {
    for (const o of all) for (const h of [o.reaches.L, o.reaches.R]) {
      const { rig, out } = o.soul;
      const free = round(h, add(rig.now.shoulder, mul(sub(h.arm.at, SHOULDER), out.fit)), h.is?.a ?? -0.4);
      const { is, off } = h;
      for (const k in off) off[k] = is ? clamp((free[k] - is[k]) / dt, -12, 12) : 0;
      h.is = free;
    }
  }
  /** Which way his elbow goes out. It turns round the line from his shoulder to his hand, and never goes from one side of that to the other at once:
   *  also not when his hand passes by where his elbow should go. */
  function bends(h, hand, S, step) {
    const { to, elbow } = h.arm;
    const e = h.elbow;
    let [nx, ny, nz] = [to[0] - S[0], to[1] - S[1], to[2] - S[2]];
    const l = Math.max(Math.hypot(nx, ny, nz), 1e-6);
    [nx, ny, nz] = [nx / l, ny / l, nz / l];
    // As he had it when he set out.
    if (!h.bent) [e[0], e[1], e[2]] = elbow;
    h.bent = true;
    let c = e[0] * nx + e[1] * ny + e[2] * nz;
    let [x, y, z] = [e[0] - nx * c, e[1] - ny * c, e[2] - nz * c];
    c = hand.ex * nx + hand.ey * ny + hand.ez * nz;
    const [wx, wy, wz] = [hand.ex - nx * c, hand.ey - ny * c, hand.ez - nz * c];
    const [q, was] = [Math.hypot(wx, wy, wz), Math.hypot(x, y, z)];
    if (was < 1e-3) [x, y, z] = [wx, wy, wz];
    const k = 1 / Math.max(Math.hypot(x, y, z), 1e-6);
    [x, y, z] = [x * k, y * k, z * k];
    const [cx, cy, cz] = [ny * z - nz * y, nz * x - nx * z, nx * y - ny * x];
    // The less it says about that line where his elbow should go the slower.
    const by = clamp(Math.atan2(cx * wx + cy * wy + cz * wz, x * wx + y * wy + z * wz) * (1 - Math.exp(-16 * step * smooth(0.04, 0.5, q))), -TURNS * step, TURNS * step);
    const [co, si] = [Math.cos(by), Math.sin(by)];
    e[0] = hand.ex = x * co + cx * si;
    e[1] = hand.ey = y * co + cy * si;
    e[2] = hand.ez = z * co + cz * si;
  }
  const goal = { a: 0, r: 0, y: 0 };
  /**
   * So much his hand is where he has reached for: his wrist exactly (rig.js, `tied`), the rest of it as a pose. t: what time it is. For as long as
   * his hands are counted from his shoulders (`free` there) his wrist is found here in any case: so it goes round him, whoever he is.
   */
  function grip(o, p, side, much, t) {
    const hand = o.hands[side];
    const h = o.reaches[side];
    const { arm, want, is, off, at } = h;
    // On its way there it goes over from where it would be by itself to where it holds on. When it is asked to let go it is his own again at once.
    if (much < h.asked - 1e-6) h.lets = true;
    else if (much > h.asked + 1e-6 || much === 0) h.lets = false;
    h.asked = much;
    // Whoever it holds may not be there yet; or he cannot get to him, and then his hand lies on his own belly.
    if (hand?.wait !== undefined) much *= hand.wait;
    if (hand?.own && h.fits < 1) {
      hold(p, side, STAYS, much * (1 - h.fits));
      much *= h.fits;
    }
    let step = clamp(t - h.when, 0, 0.05);
    h.when = t;
    arm.tied = is ? arm.free : 0;
    if (hand && !hand.own && much > 1e-4) hold(p, side, hand, much);
    if (!arm.tied) {
      h.on = false;
      return;
    }
    const { size } = o.m;
    const { keeps, soul } = o;
    if (!hand?.own) much = 0;
    // Where his hand would be by itself was known at the beginning of this picture, and how fast it went: so it does not stand still in between.
    const since = clamp(t - last + dt, 0, dt);
    if (!h.on) {
      step = 0;
      h.on = true;
      h.lets = false;
      h.firm = 1;
      for (const k in at) {
        h.goes[k] = h.v[k] = off[k] * (k === "a" ? Math.max(is.r, 0.3) : 1) * size;
        h.to[k] = at[k] = is[k] + off[k] * since;
      }
      arm.to = place(h, at, 0);
    }
    h.much = much;
    const holds = much > 0 && !h.lets;
    h.firm += ((holds ? 0 : 1) - h.firm) * (1 - Math.exp(-step * (holds ? 40 : 7)));
    if (holds) Object.assign(goal, want);
    else {
      for (const k in goal) goal[k] = is[k] + off[k] * since;
      // As long as it is over his shoulder it does not go down through it.
      const top = keeps.top(at.r);
      // Unless the way out of him to the side is the shorter one: then it only hangs beside him.
      const over = smooth(-0.3, -0.12, at.y - top) * smooth(-0.05, 0.12, keeps.skin(at.y) - at.r - (top - at.y));
      if (over > 0) goal.y = mix(goal.y, more(goal.y, top, 0.15), over);
    }
    if (step > 0) chases(h, goal, step, holds ? smooth(0, 0.3, much) : 1);
    const { a, r, y } = at;
    h.swings += ((holds ? smooth(0.04, 0.4, Math.hypot((a - want.a) * r, y - want.y) * size) : 0) - h.swings) * (1 - Math.exp(-10 * step));
    const swings = h.swings;
    const before = arm.to;
    arm.to = place(h, at, swings);
    if (much < 1e-4 || h.lets) h.bent = false;
    if (much < 1e-4) return;
    if (!h.lets) {
      // His elbow hangs, on its way; and where his arm goes round him it is on that side of him.
      const { free } = round_(h, more(r, keeps.skin(y) + 0.05, 0.12), y, 9);
      const lies = smooth(-0.15, 0.5, Math.abs(a) - free) * smooth(0.4, 1.2, Math.abs(a));
      const half = h.from + a / 2;
      const [px, py, pz] = hand.pole;
      hand.ex = mix(mix(px, 0.35, swings), Math.sin(half), lies);
      hand.ey = mix(mix(py, -1, swings), -0.3, lies);
      hand.ez = mix(mix(pz, -0.2, swings), Math.cos(half), lies);
      const { shoulder: S } = soul.rig.now;
      const { fit } = soul.out;
      bends(h, hand, S, step);
      [hand.x, hand.y, hand.z] = [0, 1, 2].map((k) => SHOULDER[k] + (arm.to[k] - S[k]) / fit);
      if (step > 0) soul.arms[side].lead(hand.x, hand.y, hand.z, ...[0, 1, 2].map((k) => (arm.to[k] - before[k]) / fit / step));
    }
    hold(p, side, hand, much);
  }
  return { contacts, shine, heads, yields, hands, reach, grip };
}
