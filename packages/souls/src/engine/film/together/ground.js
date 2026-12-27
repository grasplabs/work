// What every scene with several of them stands on (hands.js, wave.js): one floor, one camera, one picture. Who stands where in the row
// and how he is seen there, how he gets from there to his place and back, how he takes hold of something, what presses on him, and how
// they light each other. At its first and its last moment everybody stands exactly as he does in the picture he comes from.
import { bell, span } from "../acts.js";
import { painted, skin as usual } from "../look.js";
import { TAU, clamp, ease, lerp3, mix, random, smooth } from "../math.js";
import { flatHands, hold } from "../poses.js";
import { createCrowd } from "./crowd.js";
import { MOST_BOW, aloft, bow, framed, lands, leg, measured, shades, temperOf, touching } from "./people.js";

export const SIDES = ["L", "R"];
const NEAR = 0.5; // as everywhere (camera in math.js)
const FAR = 60;
const A = (FAR + NEAR) / (NEAR - FAR);
const B = (2 * FAR * NEAR) / (NEAR - FAR);
const DEEP = 10.5; // how quickly he is given back by what he leans into

export const rise = (t, a, b) => ease((t - a) / (b - a));
/** A hand as a pose has it, but for this. */
export const moved = (name, by) => {
  const h = { ...flatHands[name] };
  for (const k in by) h[k] += by[k];
  return h;
};
export const smile = (p, much) => {
  p.cheek += much;
  p.lower += 0.12 * much;
  p.bend += 0.5 * much;
};
export const shut = (p, much) => {
  p.winkL += 0.88 * much;
  p.winkR += 0.88 * much;
};
/** Something that is struck: it swings, and comes to rest. */
export const struck = (s, quick = 6.4, soon = 3.3) => (s <= 0 ? 0 : Math.sin(quick * s) * Math.exp(-soon * s) * smooth(0, 0.1, s));
/** How long a way takes: a short one is walked at ease, a long one in haste, and only a very long one takes longer. */
export const lasts = (far, least, more, short, long) => clamp(least + more * far, short, long) + 0.05 * Math.max(0, far - 8.5);

/**
 * people, options: as createHug has them (../together.js).
 * plot(G): a generator that says what happens, G is what is below. It gives back
 *   T: when what happens, `end` among them; seen: { left, right, high, low, tilt }, what has to be in the picture when the camera is near, in units;
 *   near(t): how near it is, 0 as in the row to 1; out(o, t): how far he has left his place, 0 to 1; stands(o, t): where he is, [x, y, z];
 *   act(o, t, pose, me): what he does; hands(): before every picture, where hands are that hold on to something (`reach`);
 *   light(o, t, stance): what shines on him; close(t): how much of a tiny hole is filled (paint.js); loose(o, t, side): 1 where that hand
 *   is counted from his shoulder, 0 where it is counted from his skin (`free` in rig.js). frame(t): { unit, at, on, tilt }, instead of `seen` and
 *   `near`: how many pixels a unit is, and which place on the stage is where in the picture; size(w, h): the picture has another size now.
 *   shade(o, t): [x, z, up], where his shadow lies besides (`shades` in people.js).
 *   does: what else can be asked of the scene.
 * It never touches a Soul before `begin` is called, which is what this gives back.
 */
export function* ground(people, { from = null, width, height, seed = 1, free = [0, 0, width, height], floor = 1 } = {}, plot) {
  const rnd = random(seed);
  const size = [width, height];
  const fit = { x: 1, y: 1, k: 1 }; // how what is worked out for that size lies in a canvas that has another one by now (`resize`)
  const all = [];
  for (const [i, p] of people.entries()) {
    const m = yield* measured(p.soul);
    all.push({
      ...p, i, m, luck: rnd(), round: [], sinks: [0, 0], floats: m.hover > 0.05,
      temper: temperOf(p.soul, p.temper),
      lens: { vp: new Float32Array(16), eye: [0, 0, 0], f: 1 },
    });
    yield;
  }
  const big = all.find((o) => o.big) ?? all.reduce((a, b) => (a.m.broad * a.m.tall > b.m.broad * b.m.tall ? a : b));
  const friends = all.filter((o) => o !== big);

  // ---------------------------------------------------------- the row
  const { cam: row, high: rowHigh } = from ?? big;
  const tilt0 = Math.asin(row.z[1]);
  const focal0 = (row.f * rowHigh) / 2; // in pixels
  const dist0 = row.eye[2] / row.z[2];
  const aim0 = row.eye[1] - dist0 * row.z[1];
  const deep0 = row.eye[2] * row.z[2] + row.eye[1] * row.z[1]; // how far his feet are from it
  const unit0 = focal0 / deep0; // so many pixels is one unit in the row
  for (const o of all) {
    o.x = (o.at[0] - big.at[0]) / unit0;
    o.z = (o.row ?? 0) - (big.row ?? 0);
    o.up = o.at[1] - big.at[1];
    const his = o.cam ?? row;
    o.closer = (his.f * (o.high ?? rowHigh)) / 2 / focal0;
    o.lift = his.eye[1] - row.eye[1];
  }

  let time = 0;
  const shot = { focal: focal0, dist: dist0, tilt: tilt0, at: [0, aim0, 0], on: [0, 0], near: 0, unit: unit0 };

  // ---------------------------------------------------------- his way there and back
  const near_ = new Map();
  const apart = (a, b) => {
    const k = a.i * 100 + b.i;
    if (!near_.has(k)) near_.set(k, touching(a.m, b.m)[0]);
    return near_.get(k);
  };
  /** How far along he is on his way, 0 in the row to 1 at his place. */
  const along = (o, t) => (o.out ? (t < o.leaves ? o.out.at(t) : 1 - o.back.at(t)) : 0);
  const between = (o, t) => {
    const k = along(o, t);
    if (!o.slot) return [o.x, o.z];
    // Not everybody goes back to where he came from: some only have a few steps to go (`ends`), and those straight.
    const near = o.ends && t >= o.leaves;
    const [hx, hz] = near ? o.ends : [o.x, o.z];
    const x = mix(hx, o.slot[0], k);
    let z = near ? mix(hz, o.slot[1], k)
      : hz * (1 - smooth(0, 0.7, k)) + o.slot[1] * (o.slot[1] > 0.3 ? smooth(0, 0.62, k) + 0.24 * Math.sin(Math.PI * clamp((k - 0.25) / 0.75)) : smooth(0.25, 1, k));
    for (const [top, off, when] of o.round) if (when > 0 === t < o.leaves) z += off * bow(k, top);
    return [x, z];
  };
  /** Nobody goes through anybody: where he would, his way gets a bow round whoever is there (as in the hug). */
  function clearWay(o, there) {
    const { from: begins, takes } = there ? o.out : o.back;
    const most = !there && o.ends ? Math.min(MOST_BOW, 0.3 * o.far) : MOST_BOW; // a few steps to one side leave no time for a wide bow
    for (let round = 0; round < 3; round++) {
      let worst = null;
      for (let i = 1; i < 24; i++) {
        const t = begins + (takes * i) / 24;
        const k = along(o, t);
        if (k > 0.74 || k < 0.04) continue;
        const [x, z] = between(o, t);
        for (const b of all) {
          if (b === o) continue;
          const [bx, bz] = between(b, t);
          if (Math.abs(bx - x) > o.m.broad + b.m.broad) continue;
          const need = 0.35 + 0.9 * apart(o, b);
          const into = need - Math.hypot(bx - x, bz - z);
          if (into > (worst?.into ?? 0.1)) worst = { into, bx, bz, x, z, need, b, k };
        }
      }
      if (!worst) return;
      const { bx, bz, x, z, need, b, k } = worst;
      const end = o.slot[1];
      // Near the row whoever lives behind the other goes round behind him, and whoever lives before him in front.
      const rows = there && k > 0.5 ? 0 : o.z - b.z;
      const s = Math.abs(rows) > 0.5 ? Math.sign(rows) : end > 0.6 || o.z > 0.5 ? 1 : end < -0.6 || o.z < -0.5 || o.m.tall > 0.95 * b.m.tall ? -1 : 1;
      const off = bz + s * Math.sqrt(Math.max(need * need - (bx - x) ** 2, 0.01)) - z;
      const way = there ? 1 : -1;
      const top = clamp(k, 0.3, 0.7);
      let his = o.round.find((r) => r[2] === way && Math.abs(r[0] - top) < 0.2);
      if (!his) o.round.push((his = [top, 0, way]));
      his[1] = clamp(his[1] + off / Math.max(bow(k, his[0]), 0.4), -most, most);
    }
  }
  let crowd = null; // what they do to each other (crowd.js), as soon as it is known what happens
  const G = {
    all, big, friends, rnd, size, unit0, shot,
    get time() { return time; },
    apart, along,
    /** He goes to `slot` at `goes`, and home at `leaves`; both ways take as long as they are. */
    travels(o, slot, goes, leaves, { there = [0.5, 0.078, 0.62, 1.15], back = [0.58, 0.095, 0.7, 1.25], land = 0.45 } = {}) {
      o.slot = slot;
      o.beat = mix(0.37, 0.5, o.temper.bounce) * mix(0.9, 1.04, clamp(o.m.tall / 2.6)) * mix(1, 0.84, o.temper.stiff);
      o.far = Math.hypot(o.x - slot[0], slot[1] - o.z);
      o.goes = goes;
      o.out = leg(o, goes, lasts(o.far, ...there), land);
      o.there = goes + o.out.takes;
      o.leaves = leaves ?? Infinity;
      if (leaves === undefined) return;
      if (o.ends) o.far = Math.hypot(o.ends[0] - slot[0], slot[1] - o.ends[1]);
      o.back = leg(o, leaves, lasts(o.far, ...back), 0);
      o.home = leaves + o.back.takes;
    },
    /** When all ways are known: they go round each other, and come in with some speed left, which they give to whom they lean on. */
    * ways() {
      for (const there of [true, false]) for (const o of [...friends].sort((a, b) => (there ? a.there - b.there : a.home - b.home))) {
        clearWay(o, there);
        yield;
      }
      for (const o of friends) {
        const e = 1e-3;
        const [a, b] = [between(o, o.there - 2 * e), between(o, o.there - e)];
        o.sinks = [0, 1].map((i) => (b[i] - a[i]) / e / DEEP);
      }
    },
    /** Where he is on the floor: on his way, or there, where he comes to rest with some of the speed he came with. */
    walked(o, t) {
      const at = between(o, t);
      const s = t - o.there;
      if (s > 0 && t < o.leaves) {
        const k = Math.sin(DEEP * s) * Math.exp(-6 * s);
        at[0] += o.sinks[0] * k;
        at[1] += o.sinks[1] * k;
      }
      return at;
    },
    /** How somebody carries himself on a way, `there` or home: in hops, or in a glide. dir: to which side it goes. arms: how much his arms do. */
    carries(o, t, p, me, there, arms = 1) {
      const way = there ? o.out : o.back;
      const [a, b] = [way.from, way.from + way.takes];
      const { stiff, open, eager } = o.temper;
      const dir = Math.sign(there ? o.slot[0] - o.x : (o.ends?.[0] ?? o.x) - o.slot[0]) || 1;
      const goes = there ? span(t, a, a + 0.22, b - 0.16, b + 0.12) : span(t, a, a + 0.2, b - 0.36, b + 0.04);
      // Down, and off.
      p.squash -= 0.1 * bell(t - a + 0.03, 0.075) * mix(1, 0.6, stiff);
      p.leanX -= 0.05 * dir * bell(t - a + 0.05, 0.1);
      p.turn += (there ? 0.72 : 0.8) * dir * goes * clamp(o.far / 1.4);
      p.leanZ += (o.floats ? (there ? 0.24 : 0.1) : there ? 0.12 : 0.07) * goes * (1 - 0.7 * stiff);
      p.leanX += (there ? 0.1 : 0.06) * dir * goes * (1 - 0.6 * stiff);
      p.tilt += (o.floats ? 0.1 : 0) * dir * goes;
      lands(o, way, me);
      const step = Math.sin(((t - a) / (o.floats ? 0.45 : way.each)) * TAU);
      const much = arms * goes * (1 - stiff) * mix(0.55, 1, Math.max(open, eager));
      for (const s of SIDES) {
        const d = s === "R" ? -1 : 1;
        if (there) hold(p, s, moved("ready", { x: 0.06, y: -0.1 + 0.08 * step * d, z: 0.1, ez: 0.35 }), much);
        else hold(p, s, moved("flap", { y: 0.12 + 0.12 * step * d, ex: -0.4, ey: -1.1, ez: 0.2 }), much);
        if (stiff > 0) hold(p, s, moved("loose", { y: 0.05 * step }), arms * goes * stiff);
      }
    },
    /** How high he is above the floor on his ways. */
    glides: (o, t) => (o.out ? aloft(o, o.out, t) + aloft(o, o.back, t) : 0),
    reach: (...how) => crowd.reach(...how),
    grip: (...how) => crowd.grip(...how),
  };

  yield;
  const plan = yield* plot(G);
  const { T } = plan;
  crowd = createCrowd(all, () => time, (o) => plan.out(o, time));

  // ---------------------------------------------------------- the camera
  const { left = 0, right = 0, high = big.m.tall, low = 0, tilt = 0.13 } = plan.seen ?? {};
  const mid = [(left + right) / 2, (high - low) / 2, plan.seen?.deep ?? 0.35];
  const centre = [free[0] + free[2] / 2, free[1] + free[3] / 2]; // where there is most room for them
  // Nearer than in the row if it can, and further off only when they would not all be in the picture.
  const most = plan.seen ? Math.max(Math.min((0.9 * free[3]) / (high + low + 0.42), (0.74 * free[2]) / (right - left)) / unit0, Math.min(1, (0.9 * free[2]) / (right - left) / unit0)) : 1;
  // The nearer it comes the lower it looks, and the less the rows stand apart; and whoever stands in the row before them must not go under its end.
  const feet = centre[1] + ((high + low) / 2) * most * unit0;
  for (const o of all) o.apart = o.up > 0 ? clamp((free[1] + free[3] - 0.12 * most * unit0 - feet) / o.up, 0.1, most ** -0.25) : most ** -0.25;
  function look(t) {
    // A scene that has no row to come from says itself what is to be seen.
    if (plan.frame) {
      Object.assign(shot, { near: 1, dist: 15 }, plan.frame(t));
      shot.focal = shot.unit * shot.dist;
      return;
    }
    const near = (shot.near = plan.near(t));
    const where = (o) => {
      const [x, , z] = plan.stands(o, t);
      return [x, z - o.z * (1 - plan.out(o, t))];
    };
    const [on, unit] = framed(friends, where, near * mid[0], { from: big.at[0], to: centre[0], near, most, unit: unit0, width, far: mix(deep0, 15, near) });
    shot.unit = unit;
    shot.dist = mix(dist0, 15, near);
    shot.tilt = mix(tilt0, tilt, near);
    shot.at = lerp3([0, aim0, 0], mid, near);
    shot.focal = shot.unit * mix(deep0, shot.dist, near);
    shot.on = [on, mix(big.at[1], centre[1], near)];
  }
  /** The camera for one of them: in the row it stands straight before him, as on his own card, and in the scene all have the same (as in the hug). */
  function lens(o, P) {
    const c = Math.cos(shot.tilt);
    const s = Math.sin(shot.tilt);
    const a = o === big ? 0 : 1 - plan.out(o, time);
    const { eye, vp } = o.lens;
    const fore = o.z * a;
    const x = shot.at[0];
    eye[0] = mix(x, P[0], a);
    eye[1] = shot.at[1] + s * shot.dist + o.lift * a;
    eye[2] = shot.at[2] + c * shot.dist + fore;
    const focal = shot.focal * mix(1, o.closer, a);
    const root = c * (eye[2] - P[2]) + s * eye[1];
    const px = shot.on[0] + (shot.focal * (P[0] - x)) / (root - s * o.lift * a) - (focal * (P[0] - eye[0])) / root;
    const py = shot.on[1] + o.up * a * mix(1, o.apart, shot.near);
    const fx = ((2 * focal) / width) * fit.x;
    const fy = ((2 * focal) / height) * fit.y;
    const sx = ((2 * px) / width - 1) * fit.x;
    const sy = (1 - (2 * py) / height) * fit.y;
    // Who is before whom goes by where they stand.
    const C = A + (B / root - B / (root - fore));
    const Y3 = s * eye[2] - c * eye[1];
    const Z3 = -(s * eye[1] + c * eye[2]);
    const put = (i, X, Y, Z, W) => {
      vp[i] = fx * X - sx * Z;
      vp[i + 1] = fy * Y - sy * Z;
      vp[i + 2] = C * Z + W;
      vp[i + 3] = -Z;
    };
    put(0, 1, 0, 0, 0);
    put(4, 0, c, s, 0);
    put(8, 0, -s, c, 0);
    put(12, -eye[0], Y3, Z3, B);
    o.lens.f = fy;
    return o.lens;
  }

  // ---------------------------------------------------------- the light they stand in
  function shine() {
    const shade = mix(floor, 1, rise(time, 0, 0.3) * (1 - rise(time, T.end - 0.34, T.end - 0.04)));
    for (const o of all) {
      const s = o.soul.stance;
      s.ground = shade;
      plan.light?.(o, time, s);
    }
  }

  return function begin() {
    const plays = (o) => ({
      long: Infinity, named: 0, feelings: [], blinks: [],
      get firm() { return plan.firm?.(o) ?? 0; },
      run(t, p, me) {
        const [x, y, z] = plan.stands(o, t);
        me.put({ x, y, z });
        SIDES.forEach((side, i) => (o.soul.stance.arms[i].free = plan.loose?.(o, t, side) ?? 0));
        plan.act(o, t, p, me);
      },
    });
    look(0);
    for (const o of all) o.soul.play(plays(o));
    for (const o of all) {
      o.soul.stance.ground = floor;
      o.soul.step(0, lens(o, plan.stands(o, 0)), size);
    }
    return {
      ...plan.does,
      T, all, big, shot,
      get long() { return T.end; },
      get time() { return time; },
      step(dt) {
        time = Math.min(T.end, time + dt);
        look(time);
        if (big.soul.out) {
          crowd.contacts();
          crowd.shine();
          crowd.hands();
          shine();
          plan.hands?.(time);
        }
        for (const o of all) {
          o.soul.step(dt, lens(o, plan.stands(o, time)), size);
          shades(o, plan.out(o, time), ...(plan.shade?.(o, time) ?? []));
        }
      },
      /** The canvas has another size now, in the middle of it: they go on, as large in it as they were. */
      resize(w, h) {
        if (plan.size) {
          // It has a picture of its own, and works that out anew.
          [width, height] = [size[0], size[1]] = [w, h];
          return void plan.size(w, h);
        }
        fit.k = Math.min(w / width, h / height);
        fit.x = (fit.k * width) / w;
        fit.y = (fit.k * height) / h;
        size[0] = w;
        size[1] = h;
      },
      /** They go on by themselves, each at home at once: after the last moment nobody sees that, before it everybody does. */
      end() {
        for (const { soul } of all) {
          soul.play({ long: 0, named: 0, feelings: [], blinks: [], run() {} });
          soul.stop();
          soul.touch([]);
          Object.assign(soul.stance, { kin: [], warm: 0, hearth: null, call: null, golden: 0, ground: 1 });
          for (const arm of soul.stance.arms) Object.assign(arm, { tied: 0, free: 0, grown: 1 });
        }
      },
      /** What the brush has to know: painter.draw(...picture(card)), as in the hug. */
      picture(card, { night = 0, reach: far = 1, skin = null, wide = 3.673 } = {}) {
        const them = all.map((o) => {
          o.soul.stance.night = night;
          return o.soul.picture(card(o.soul));
        });
        return [them, { width: size[0], height: size[1], night, close: plan.close?.(time) ?? 0, ...painted({ ...skin, reach: (skin?.reach ?? usual.reach) * far }, shot.unit * fit.k * wide * big.m.size) }];
      },
    };
  };
}
