// The hug: all of them on one floor, before one camera, in one picture. The big one opens his arms, they come, each in his own
// way, and he holds them; the shy one last. Nothing here is a picture laid over a picture: they are where they are, so arms go
// round bodies, whoever touches gives way, and each is lit by the others.
// Everything is a function of the time since it began, worked out from who they are: how wide, how tall, how far away. What their
// bodies make of it is their own (soul.js): weight, and everything loose on them coming after.
import { bell, span } from "./acts.js";
import { painted, skin as usual } from "./look.js";
import { TAU, add, clamp, ease, lerp3, mad, mix, mul, random, smooth, unit } from "./math.js";
import { HANDS, feelings, flatHands, hold, still } from "./poses.js";
import { inSteps } from "./rehearse.js";
import { createCrowd, more } from "./together/crowd.js";
import { MOST_BOW, aloft, bendTo, bow, deep, framed, headIn, lands, leg, measured, meet, midst, mx, mz, posed, scaled, shades, spine, temperOf, touching } from "./together/people.js";

const SIDES = ["L", "R"];
const NEAR = 0.5; // as everywhere (camera in math.js): what is crisp counts on it
const FAR = 60;
const STAYS = false; // `still` is not finished: the lens and the bodies do not know `scale` yet (notes: together.md in the handover)

// ------------------------------------------------------------ who stands where round the big one
/**
 * The tall ones at his sides, in his arms, the small ones before him, the one who comes last right in the middle. When there are
 * more of them the row beside him gets longer, and the tallest look over his shoulders. Everybody has somebody he holds: `to`.
 */
function arrange(big, friends) {
  const chin = big.m.head.y - 0.75 * big.m.head.h;
  const low = (o) => o.m.tall < chin + 0.35 * big.m.size;
  const late = friends.find((o) => o.late);
  // Before him, unless he would hide his face.
  const middle = late && low(late) ? late : null;
  const rest = friends.filter((o) => o !== middle).sort((a, b) => b.m.tall - a.m.tall);
  const high = rest.filter((o) => !low(o)).length;
  const alone = friends.length === 1;
  const sides = Math.min(rest.length, alone ? high : 2);
  const most = friends.length > 10 ? 5 : 4;
  let over = Math.max(rest.length - sides - (most - (middle ? 1 : 0)), high - sides, 0);
  // Everybody stays on the side he comes from, as long as there are as many on the one as on the other.
  const line = [...rest].sort((a, b) => a.x - b.x);
  const half = line.length / 2;
  const cutAt = clamp(line.filter((o) => o.x < 0).length, Math.floor(half), Math.ceil(half));
  let outer = 0;
  for (; ; over++) {
    outer = Math.min(2, over);
    line.forEach((o, i) => Object.assign(o, { kind: "front", side: i < cutAt ? -1 : 1 }));
    for (const [kind, many] of [["back", Math.min(2, over - outer)], ["beside", sides], ["outer", outer]]) {
      const free = rest.filter((o) => o.kind === "front");
      const first = [-1, 1].map((side) => free.find((o) => o.side === side)).filter(Boolean).sort((a, b) => b.m.tall - a.m.tall);
      for (const o of [...first, ...free.filter((o) => !first.includes(o))].slice(0, many)) o.kind = kind;
    }
    // Before him there is only so much room.
    const wide = rest.reduce((n, o) => n + (o.kind === "front" ? o.m.broad : 0), middle ? middle.m.broad : 0);
    // And nobody as tall as he is belongs there: two of those may have come from the same side.
    if ((wide < 3 && !rest.some((o) => o.kind === "front" && !low(o))) || over > 1 || rest.length <= sides + over) break;
  }
  // Nobody holds on to a place where somebody is still missing: when he is too tall to stand in the middle he comes to the very outside.
  if (late && late.kind === "beside" && outer) {
    const other = rest.findLast((o) => o.kind === "outer");
    [late.kind, other.kind] = [other.kind, late.kind];
  }
  if (middle) middle.kind = "front";
  const of = (kind) => friends.filter((o) => o.kind === kind && o !== middle).sort((a, b) => a.x - b.x);
  const put = (o, x, z, to) => Object.assign(o, { slot: [x, z], home: x, to });
  /** On which side each of them ends up. */
  const sided = (them) => (them.length === 1 ? [them[0].side] : [-1, 1]);
  const round = (o, way) => {
    const far = touching(big.m, o.m)[0] * 0.92 * (deep(big.m, way) * 0.6 + 0.4);
    return [Math.sin(way) * far, Math.cos(way) * far];
  };
  const beside = of("beside");
  sided(beside).forEach((s, i) => beside[i] && put(beside[i], ...round(beside[i], s * 1.63), big));
  const outside = of("outer");
  sided(outside).forEach((s, i) => {
    const o = outside[i];
    if (!o) return;
    const next = beside.find((b) => Math.sign(b.slot[0]) === s) ?? big;
    put(o, (next.slot?.[0] ?? 0) + s * touching(next.m, o.m)[0] * 0.92, 0.12, next);
  });
  const behind = of("back");
  sided(behind).forEach((s, i) => behind[i] && put(behind[i], ...round(behind[i], s * 2.45), big));
  // Before him in a bow, shoulder to shoulder from the one side to the other, with the last one in the middle.
  if (middle) put(middle, ...round(middle, 0), big);
  const front = of("front");
  const row = [big, ...beside, ...outside];
  /** Whoever of the row behind stands nearest to that place. */
  const nearest = (x) => row.reduce((a, b) => (Math.abs((b.slot?.[0] ?? 0) - x) < Math.abs((a.slot?.[0] ?? 0) - x) ? b : a));
  const place = (o, x) => {
    const to = Math.abs(x) < 1.15 * big.m.broad ? big : nearest(x);
    const [tx, tz] = to === big ? [0, 0] : to.slot;
    const far = touching(to.m, o.m)[0] * 0.9;
    const dx = clamp(x - tx, -0.94 * far, 0.94 * far);
    put(o, x, tz + Math.max(Math.sqrt(far * far - dx * dx) * 0.9, 0.55), to);
  };
  if (front.length === 1 && !middle) place(front[0], (Math.sign(front[0].x) || 1) * 0.2 * big.m.size);
  else {
    // As many to his left as to his right, by how broad they are.
    const all = front.reduce((sum, o) => sum + o.m.broad, 0);
    let left = 0;
    let cut = 0;
    while (cut < front.length && left + front[cut].m.broad / 2 < all / 2) left += front[cut++].m.broad;
    const NEXT = 0.86; // how close they stand, of what they are broad
    if (middle && front.length === 1) {
      // Two of them share the middle.
      const s = Math.sign(front[0].x) || 1;
      place(front[0], s * 0.92 * big.m.size);
      middle.home = middle.slot[0] = -s * 0.42 * big.m.size;
    } else {
      const from = middle ? middle.m.broad : 0;
      const off = middle ? 0 : left - all / 2;
      let x = -from + (middle ? 0 : 2 * off * NEXT);
      for (let k = cut - 1; k >= 0; k--) {
        place(front[k], (x - front[k].m.broad) * NEXT);
        x -= 2 * front[k].m.broad;
      }
      x = from + (middle ? 0 : 2 * off * NEXT);
      for (let k = cut; k < front.length; k++) {
        place(front[k], (x + front[k].m.broad) * NEXT);
        x += 2 * front[k].m.broad;
      }
      // A very small one beside him in the middle would vanish behind him: he stands half before him, and holds him.
      if (middle) for (const k of [cut - 1, cut]) {
        const o = front[k];
        if (!o || o.m.tall > 0.8 * middle.m.tall) continue;
        o.small = k < cut ? -1 : 1;
        o.to = middle;
      }
    }
  }
}

// ------------------------------------------------------------ how each of them stands in the hug
const SINK = 0.21; // how deep two who hold each other are in each other, in units
const THROUGH = [0.6, 0.3]; // so far to his own middle and to the front a hand comes down that was up between two heads
const LANDS = 0.27; // how far he holds his head away from him when he comes in, as a bend
const NEXT_TO = 1.09; // how far apart two heads side by side are, of what they are wide: they touch, and neither cuts into the other's face
const DOWN = 0.13; // so much lower somebody is seen for every unit he stands nearer
/** Places and poses for all of them: heads together, bodies pressed on each other but nobody in anybody, every face to be seen. */
function* settleDown(big, friends) {
  const alone = friends.length === 1 && friends[0].kind === "beside" ? Math.sign(friends[0].slot[0]) : 0;
  // Two by themselves turn to each other.
  big.turn = 0.34 * alone;
  big.lean = [0.05 * alone, 0.1];
  big.slot = [0, 0];
  big.head_ = headIn(big, [0, 0], big.turn, big.lean);
  big.line = spine(big, posed(big, [0, 0], big.turn, big.lean));
  const stand = (o) => {
    const at = o.slot;
    const to = o.to;
    const side = Math.sign(at[0] - (o.kind === "front" ? 0 : to.slot[0])) || 1;
    const middle = o.late && o.kind === "front";
    const [turn, roll, yaw, nod] = {
      beside: [-0.5, -0.24, 0.46, -0.06], outer: [-0.55, -0.22, 0.45, -0.04], back: [-0.12, -0.16, 0.04, -0.12], front: [-0.5, -0.2, 0.24, 0.05],
    }[o.kind];
    // Their bodies are turned to him, their faces half to us.
    o.turn = middle ? 0 : side * turn;
    o.roll = middle ? -0.1 * side : side * roll;
    o.yaw = middle ? 0 : side * yaw;
    o.nod = nod;
    if (o.kind === "front") o.lean = bendTo(o, at, o.turn, [at[0] * 0.94, at[1] - 0.16 * o.m.size], 0.4);
    else if (o.kind === "back") o.lean = bendTo(o, at, o.turn, [at[0] * 0.94 + (o.aside ?? 0), at[1] + 0.3], 0.36);
    else {
      // Cheek to cheek, or against the top of his head when he is taller; beside it, never before it: his face comes first.
      const crown = to.head_;
      const h = headIn(o, at, o.turn, o.lean ?? [0, 0]);
      const y = h[1] - crown[1];
      // Who is about as tall as he is comes down a little and lays his head against his neck.
      const lower = clamp(y + 0.34 * to.m.size, 0, 0.4) * (1 - smooth(0.3, 0.6, y));
      o.down = Math.min(o.m.hover * 0.8, (o.down ?? 0) + 0.5 * lower);
      o.press_ = Math.max(-0.06, (o.press_ ?? 0) - 0.03 * smooth(0.02, 0.2, lower));
      const [A, B] = [to.m.head, o.m.head];
      let x = A.w + B.w;
      for (let i = 0; i < 6; i++) {
        const l = Math.hypot(x, y);
        const round = (m) => 1 / Math.hypot(x / l / m.w, y / l / m.h);
        const both = NEXT_TO * (round(A) + round(B));
        x = both > Math.abs(y) ? Math.sqrt(both * both - y * y) : 0;
      }
      x = Math.max(x, 0.62 * (A.w + B.w));
      // Whose head comes no higher than the other's shoulder lays it against his side: in there nobody would see his face.
      let z = crown[2] - 0.06;
      if (h[1] < to.m.body) {
        const low = 1 - smooth(to.m.body - 0.25 * to.m.size, to.m.body, h[1]);
        midst(to.line, h[1]);
        x = mix(x, Math.max(x, side * (mx - crown[0]) + to.m.girth(h[1]) + 0.6 * B.w), low);
        z = mix(z, Math.max(z, mz + 0.45 * to.m.depth), low);
      }
      // Who is taller stays taller: he bends to him, but his face stays over the other one's and not in it.
      const taller = smooth(0.25, 0.6, (o.m.head.y - to.m.head.y) / to.m.size);
      o.lean = bendTo(o, at, o.turn, [crown[0] + side * x + (o.aside ?? 0), z], o.kind === "beside" ? mix(0.58, 0.36, taller) : 0.42, o.roll * Math.cos(o.turn));
    }
    o.line = spine(o, posed(o, at, o.turn, o.lean));
    o.head_ = headIn(o, at, o.turn, o.lean, o.roll * Math.cos(o.turn));
  };
  const move = (o, x, z) => {
    if (o !== big && !o.small) shift(o, x, z);
  };
  /** The very small one always stands half before whom he holds. */
  const before = (o) => {
    const far = (o.reach ??= new Map()).get(o.to) ?? o.reach.set(o.to, touching(o.to.m, o.m)[0] * 0.88).get(o.to);
    shift(o, o.to.slot[0] + o.small * 0.74 * far - o.slot[0], o.to.slot[1] + 0.67 * far - o.slot[1]);
  };
  const shift = (o, x, z) => {
    o.slot[0] += x;
    o.slot[1] += z;
    for (const p of [...o.line, o.head_]) {
      p[0] += x;
      p[2] += z;
    }
  };
  /** How far aside somebody has to go for a face to be seen beside him: nought when it is. */
  const covers = (a, b) => {
    const [fx, fy, fz] = b.head_;
    const y = fy - 0.1 * b.m.head.h + DOWN * (a.slot[1] - fz);
    const r = 0.8 * b.m.head.w;
    let far = 0;
    if (y < a.m.body) {
      midst(a.line, y);
      const w = a.m.girth(y) + r - Math.abs(fx - mx);
      if (w > 0) far = w * (Math.sign(mx - fx) || 1);
    }
    const [hx, hy] = a.head_;
    if (Math.abs(y - hy) < 1.3 * a.m.head.h) {
      const w = a.m.head.w + r - Math.abs(fx - hx);
      if (w > Math.abs(far)) far = w * (Math.sign(hx - fx) || 1);
    }
    return far;
  };
  for (const o of friends) o.aside = 0;
  const line = [...friends].sort((a, b) => (a.kind === "outer") - (b.kind === "outer"));
  const pairs = [];
  for (const a of [big, ...friends]) for (const b of friends) if (a !== b) pairs.push([a, b]);
  for (let round = 0; round < 88; round++) {
    yield;
    if (round % 8 === 0) for (const o of line) stand(o);
    for (const o of line) if (o.small) before(o);
    for (const o of line) {
      const c = meet(o.to, o, o.to.line, o.line, o.to.turn, o.turn);
      const by = (c.into - SINK * (0.5 + 0.5 * o.m.size)) * 0.5;
      move(o, c.ux * by, c.uz * by);
      if (o.kind === "front") move(o, (o.home - o.slot[0]) * (o.late ? 0.2 : 0.05), 0);
    }
    for (const [a, b] of pairs) {
      if (a !== big && friends.indexOf(a) > friends.indexOf(b)) continue;
      if (a === b.to || b === a.to) continue;
      const c = meet(a, b, a.line, b.line, a.turn, b.turn);
      const much = (c.into - 0.13) * (a === big ? 0.8 : 0.35);
      if (much <= 0) continue;
      move(a, -c.ux * much, -c.uz * much);
      move(b, c.ux * much, c.uz * much);
    }
    // Whoever hides a face goes aside for it. Him in the middle they all go aside for.
    for (const [a, b] of pairs) for (const [i, j] of a === big ? [[a, b], [b, a]] : [[a, b]]) {
      if (i.slot[1] < j.slot[1] + 0.15) continue;
      const far = clamp(covers(i, j), -0.5, 0.5);
      if (!far) continue;
      const middle = i.late && i.kind === "front";
      if (!middle) move(i, far * 0.12, 0);
      move(j, -far * (middle ? 0.12 : 0.05), 0);
      if (j !== big && j.kind !== "front") j.aside = clamp(j.aside - far * 0.12, -0.7, 0.7);
    }
  }
  for (const o of line) stand(o);
}

// ------------------------------------------------------------ the hug
/**
 * people: { soul, at, temper, big, row, cam, high }. A Soul (soul.js); the middle of the picture he stands in now, in pixels from the
 * left and the top of the picture of all of them; how he is, one of the names in `tempers` or numbers of his own; and who opens his
 * arms. row: so many units nearer to us than the big one he stands, where they stand in more than one row.
 * from: { cam, high }, the camera that picture is seen with, and how many pixels high it is; left out, that of the big one. Who has another
 * has it himself. At the first and at the last moment everybody stands exactly as he does there.
 * free: [x, y, wide, high], the part of the picture the hug may fill; left out, all of it. floor: how much of the shadow and the light
 * they lay on the floor is there at the first and at the last moment: 0 where the page itself lays a shadow under everybody.
 * still: the camera stays as it is, and everybody as large as he is seen now, for a row of them that is part of a page. brief: about six
 * seconds, all of them at once, and nobody who does not dare.
 */
function* making(people, { from = null, width, height, seed = 1, free = [0, 0, width, height], floor = 1, still: stays = false, brief = false } = {}) {
  const still = STAYS && stays;
  const rnd = random(seed);
  const size = [width, height];
  const fit = { x: 1, y: 1, k: 1 }; // how what is worked out for that size lies in a canvas that has another one by now (`resize`)
  const measures = [];
  for (const p of people) measures.push(yield* measured(p.soul));
  const all = people.map((p, i) => {
    const m = measures[i];
    return { ...p, i, m, temper: temperOf(p.soul, p.temper), lens: { vp: new Float32Array(16), eye: [0, 0, 0], f: 1 }, luck: rnd() };
  });
  const big = all.find((o) => o.big) ?? all.reduce((a, b) => (a.m.broad * a.m.tall > b.m.broad * b.m.tall ? a : b));
  const friends = all.filter((o) => o !== big);

  // ---------------------------------------------------------- the camera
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
    // Where his picture differs from that: in pixels upwards, when they do not all stand on one line, and in what he is seen with.
    o.up = o.at[1] - big.at[1];
    const his = o.cam ?? row;
    o.closer = (his.f * (o.high ?? rowHigh)) / 2 / focal0;
    o.lift = his.eye[1] - row.eye[1];
    // Where the camera stays, whoever is seen from further off than the big one is that much smaller, and stays so.
    o.scale = still ? o.closer : 1;
    o.m = scaled(o.m, o.scale);
  }
  // Where there is little room for them they stand behind each other, whoever is nearer to him before the next.
  if (still) for (const side of [-1, 1]) {
    let next = big;
    for (const o of friends.filter((f) => (f.x < 0 ? -1 : 1) === side).sort((a, b) => Math.abs(a.x) - Math.abs(b.x))) {
      if (Math.abs(o.x - next.x) < 1.15 * (o.m.broad + next.m.broad) + 0.3) o.z = next.z - 1.1;
      next = o;
    }
  }
  // Who comes last: the shyest. He is missed only when others are there before him.
  const late = brief ? null : friends.length > 1 ? friends.reduce((a, b) => (b.temper.shy > a.temper.shy + 0.001 ? b : a)) : friends[0].temper.shy > 0.6 ? friends[0] : null;
  if (late) late.late = true;
  const early = friends.filter((o) => o !== late);
  // Twice: how they stand before he comes, and with him in the middle.
  const POSE = ["slot", "turn", "roll", "yaw", "nod", "lean", "down", "press_"];
  arrange(big, friends);
  if (late) {
    const to = early.map((o) => o.to);
    for (const o of early) if (o.to === late) o.to = big;
    yield* settleDown(big, early);
    early.forEach((o, i) => (o.to = to[i]));
    for (const o of early) o.before = Object.fromEntries(POSE.map((k) => [k, structuredClone(o[k])]));
  }
  yield* settleDown(big, friends);
  for (const o of friends) {
    o.with = Object.fromEntries(POSE.map((k) => [k, structuredClone(o[k])]));
    if (o.kind !== "beside" && o.kind !== "outer") continue;
    // Whether his other arm goes all the way across himself to whom he holds. Whoever is too broad for that lays that hand on his own heart.
    const { to } = o;
    const [x, z] = to.slot;
    const side = Math.sign(o.slot[0] - x) || 1;
    const [sx, sy, sz] = o.soul.rig.now.shoulder;
    const from = posed(o, o.slot, o.turn, o.lean)([side * sx, sy, sz]);
    const y = Math.min(o.m.shoulder.y - 0.3 * o.m.size, to.m.shoulder.y - 0.1 * to.m.size);
    const g = to.m.girth(y);
    // What grows on the side of his head where the other one's is lies flat for as long as they hold each other. Between two heads it
    // would stick out like a beak.
    o.flat = o.soul.rig.form.build.crown?.some((c) => -side * c.at[0] > 0.35) ? 1 : 0;
    o.across = Math.hypot(x + side * 0.48 * g - from[0], y - from[1], z + 0.88 * g * to.m.depth - from[2]) < 1.3 * o.m.long;
  }

  // ---------------------------------------------------------- when what happens
  // How long each of it takes: at its ease, or in about six seconds.
  const P = brief
    ? { open: 0.3, call: 0.5, thinks: 0.24, dares: 0.05, there: [0.44, 0.055, 0.54, 0.95], sway: 0.16, sways: 0.95, looser: 0.18, lets: 0.52, apart: [0.34, 0.34], back: [0.54, 0.07, 0.66, 1], rests: 0.42, waves: 0.9 }
    : { open: 0.36, call: 0.68, thinks: 0.46, dares: 0.1, there: [0.5, 0.078, 0.62, 1.15], sway: 0.26, sways: 1.4, looser: 0.28, lets: 0.94, apart: [0.54, 0.8], back: [0.62, 0.105, 0.78, 1.5], rests: 0.5, waves: 1.1 };
  const T = { open: P.open, call: P.call };
  const RUNS = 17; // so fast the ring of light goes over the floor, in units a second
  /** How long a way takes: a short one is walked at ease, a long one in haste, and only a very long one takes longer. */
  const lasts = (far, least, more, short, long) => clamp(least + more * far, short, long) + 0.05 * Math.max(0, far - 8.5);
  const across = (o, x) => Math.hypot(x - o.with.slot[0], o.with.slot[1] - o.z);
  for (const o of friends) {
    o.floats = o.m.hover > 0.05;
    o.beat = mix(0.37, 0.5, o.temper.bounce) * mix(0.9, 1.04, clamp(o.m.tall / 2.6));
    o.far = across(o, o.x);
    o.hears = T.call + 0.03 + Math.abs(o.x) / RUNS; // it has reached him
    o.goes = o.hears + mix(P.thinks, P.dares, o.temper.eager) + 0.05 * o.luck;
    o.out = leg(o, o.goes, lasts(o.far, ...P.there), 0.45);
    o.there = o.goes + o.out.takes;
  }
  // Nobody comes to hold somebody who is not there yet.
  for (const o of early) if (o.to !== big && o.to.out && o.there < o.to.there + 0.14) {
    o.goes += o.to.there + 0.14 - o.there;
    o.out = leg(o, o.goes, o.out.takes, 0.45);
    o.there = o.goes + o.out.takes;
  }
  T.shut = early.length ? Math.max(...early.map((o) => o.there)) : T.call + 0.5;
  T.miss = late ? T.shut + (early.length ? 0.62 : 0.1) : Infinity;
  if (late) {
    late.goes = T.miss + 0.6;
    late.out = leg(late, late.goes, lasts(late.far, 0.56, 0.085, 0.7, 1.15), 0.45);
    late.there = late.goes + late.out.takes;
  }
  T.full = late ? late.there : T.shut;
  const order = [...early].sort((a, b) => Math.abs(b.x) + 0.3 * b.temper.eager - Math.abs(a.x) - 0.3 * a.temper.eager);
  // From his place one of them waves: he who did not dare, or else whoever is gladdest.
  const waves = late ?? (brief ? order[0] : friends.reduce((a, b) => (b.temper.open > a.temper.open ? b : a)));
  function goesOn(sways) {
    T.sway = T.full + P.sway;
    T.last = T.sway + sways;
    // They breathe out together, and it gets looser. They look at each other. Then their arms come off each other, and only then they go, one
    // after the other, whoever has the longest way first, so that nobody is in anybody's way; and the one who did not dare stays longest.
    T.loose = T.last + P.looser;
    order.forEach((o, i) => (o.leaves = T.loose + P.lets + (P.apart[order.length > 5 ? 1 : 0] * i) / Math.max(order.length - 1, 1) + 0.04 * o.luck));
    if (late) late.leaves = order.length ? Math.max(...order.map((o) => o.leaves)) + 0.42 : T.loose + P.lets;
    for (const o of friends) {
      o.back = leg(o, o.leaves, lasts(o.far, ...P.back), 0);
      o.home = o.leaves + o.back.takes;
    }
    T.free = Math.max(...friends.map((o) => o.leaves));
    T.home = Math.max(...friends.map((o) => o.home));
    T.end = Math.max(T.home + P.rests, waves.home + P.waves, T.free + 1.25);
  }
  goesOn(P.sways);
  // Fewer of them hold each other longer: so it is as long for two as for eight.
  if (brief && T.end < 5.9) goesOn(P.sways + Math.min(5.9 - T.end, 1.2));

  let time = 0;
  const shot = { focal: focal0, dist: dist0, tilt: tilt0, at: [0, aim0, 0], on: [0, 0] };

  const rise = (t, a, b) => ease((t - a) / (b - a));
  /** How far somebody has come out of the row into the hug, 0 to 1. */
  const gone = (o, t) => (o === big ? 1 : rise(t, o.goes, o.there) * (1 - rise(t, o.leaves, o.home)));
  /** Whether he is held, and holds: from just before he touches him until he lets go. */
  const held = (o, t) => rise(t, o.there - 0.14, o.there + 0.26) * (1 - rise(t, o.leaves - 0.34, o.leaves + 0.16));
  /** How firmly the big one holds them: once when all are there, more with the last one, and once more before he lets go. */
  const tight = (t) =>
    (late && early.length ? 0.6 * span(t, T.shut + 0.02, T.shut + 0.42, T.miss + 0.05, T.miss + 0.5) : 0) +
    0.8 * span(t, T.full + 0.04, T.full + 0.5, T.loose - 0.04, T.loose + 0.5) + 0.45 * span(t, T.last - 0.12, T.last + 0.16, T.last + 0.2, T.loose + 0.14);
  /** All of them as one: to the left, to the right. */
  const sway = (t) => {
    const u = (t - T.sway) / (T.last - T.sway);
    return u <= 0 || u >= 1 ? 0 : -Math.sin(TAU * u) * rise(u, 0, 0.3) * (1 - rise(u, 0.72, 1));
  };
  /** Their hearts, on one beat from when he holds them: so far they are in it, and how strong it is at that moment. */
  const pulse = (t) => 1.12 * (t - T.shut);
  const thump = (t) => {
    const h = pulse(t);
    const at = h - Math.floor(h);
    return h < 0 ? 0 : Math.exp(-(((at - 0.1) / 0.06) ** 2)) + 0.6 * Math.exp(-(((at - 0.3) / 0.07) ** 2));
  };
  const swell = (t) => (t < T.full ? 0 : (0.5 - 0.5 * Math.cos((TAU * (t - T.full - 0.1)) / 1.0)) * span(t, T.full + 0.1, T.full + 0.6, T.last - 0.3, T.last + 0.2));
  // Whoever comes in pushes: the big one gives way, swings back, and whoever holds him goes along.
  for (const o of friends) {
    const speed = Math.min(5, (o.far / o.out.takes) * 0.9);
    const mass = (o.m.broad * o.m.broad * o.m.tall) / (big.m.broad * big.m.broad * big.m.tall);
    const l = Math.hypot(...o.with.slot) || 1;
    o.push = (0.028 * speed * Math.sqrt(mass)) / l;
  }
  const struck = (s) => (s <= 0 ? 0 : Math.sin(6.4 * s) * Math.exp(-3.3 * s) * smooth(0, 0.1, s));
  /** How far he is bent just now by all that, across and towards us. */
  function rocks(t, out = [0, 0]) {
    out[0] = 0.15 * sway(t);
    out[1] = 0;
    for (const o of friends) {
      const k = struck(t - o.there + 0.03) * o.push;
      out[0] -= o.with.slot[0] * k * 1.9;
      out[1] -= o.with.slot[1] * k * 1.9;
    }
    return out;
  }
  /** How far they have made room for the last one: they do so while he comes, and not with a start when he is there. */
  const room = (t) => (late ? rise(t, late.goes + 0.1, late.there + 0.14) : 1);

  // All of them in the hug: how far to either side, how high; and with them how near the camera can come.
  const sides = (much) => friends.reduce((b, o) => {
    const k = 15 / (15.35 - o.slot[1]); // who stands nearer to it takes more of the picture
    return [Math.min(b[0], (o.slot[0] - much * o.m.broad) * k), Math.max(b[1], (o.slot[0] + much * o.m.broad) * k)];
  }, [-big.m.broad, big.m.broad]);
  const taken = [...sides(0.8), Math.max(...all.map((o) => o.m.tall))];
  const ends = sides(1.1);
  const mid = [(ends[0] + ends[1]) / 2, taken[2] / 2, 0.35];
  const [left_, top_, wide_, high_] = free;
  const centre = [left_ + wide_ / 2, top_ + high_ / 2]; // where there is most room for them
  // Nearer than in the row if it can, and further off only when they would not all be in the picture.
  const most = Math.max(Math.min((0.86 * high_) / (taken[2] + 0.42), (0.7 * wide_) / (taken[1] - taken[0])) / unit0, Math.min(1, (0.97 * wide_) / (ends[1] - ends[0]) / unit0));
  // The nearer it comes the lower it looks, and the less the rows stand apart in the picture; and whoever still stands in the row before
  // them must not go under its end.
  const feet = centre[1] + (taken[2] / 2) * most * unit0;
  for (const o of all) o.apart = o.up > 0 ? clamp((top_ + high_ - 0.12 * most * unit0 - feet) / o.up, 0.1, most ** -0.25) : most ** -0.25;
  function look(t) {
    const near = span(t, T.call + 0.3, T.shut + 0.4, T.loose + 0.35, T.home + 0.1);
    const where = (o) => {
      const [x, z] = stands(o, t);
      return [x, z - o.z * (1 - gone(o, t))];
    };
    const [on, unit] = framed(friends, where, near * mid[0], { from: big.at[0], to: centre[0], near, most, unit: unit0, width, far: mix(deep0, 15, near) });
    shot.dist = mix(dist0, 15, near);
    shot.tilt = mix(tilt0, 0.13, near);
    // It looks at the middle of them, and that comes to stand in the middle of the room they have.
    shot.at = lerp3([0, aim0, 0], mid, near);
    shot.focal = unit * mix(deep0, shot.dist, near);
    shot.on = [on, mix(big.at[1], centre[1], near)];
    shot.near = near;
    shot.unit = unit;
  }
  /**
   * The camera for one of them. In the row everybody is seen straight from the front, as on his own card; in the hug all are seen
   * with one camera. So for each it stands before him as long as he is far out, and that part of the picture is moved to where he is.
   */
  function lens(o, P) {
    const c = Math.cos(shot.tilt);
    const s = Math.sin(shot.tilt);
    const a = o === big ? 0 : 1 - gone(o, time);
    const { eye, vp } = o.lens;
    // Whoever stands in another row looks as large as he does there: it goes to the front with him, or to the back.
    const fore = o.z * a;
    const x = shot.at[0];
    eye[0] = mix(x, P[0], a);
    eye[1] = shot.at[1] + s * shot.dist + o.lift * a;
    eye[2] = shot.at[2] + c * shot.dist + fore;
    const focal = shot.focal * mix(1, o.closer, a);
    // How far away his feet are. They come to be where the camera of all of them has them.
    const root = c * (eye[2] - P[2]) + s * eye[1];
    const px = shot.on[0] + (shot.focal * (P[0] - x)) / (root - s * o.lift * a) - (focal * (P[0] - eye[0])) / root;
    const py = shot.on[1] + o.up * a * mix(1, o.apart, shot.near);
    const fx = ((2 * focal) / width) * fit.x;
    const fy = ((2 * focal) / height) * fit.y;
    const sx = ((2 * px) / width - 1) * fit.x;
    const sy = (1 - (2 * py) / height) * fit.y;
    const A = (FAR + NEAR) / (NEAR - FAR);
    const B = (2 * FAR * NEAR) / (NEAR - FAR);
    // But who is before whom goes by where they stand.
    const C = A + (B / root - B / (root - fore));
    // What is across, up, and towards the camera, for a place on the stage.
    const X = [1, 0, 0, -eye[0]];
    const Y = [0, c, -s, -(c * eye[1] - s * eye[2])];
    const Z = [0, s, c, -(s * eye[1] + c * eye[2])];
    for (let i = 0; i < 4; i++) {
      vp[i * 4] = fx * X[i] - sx * Z[i];
      vp[i * 4 + 1] = fy * Y[i] - sy * Z[i];
      vp[i * 4 + 2] = C * Z[i] + (i === 3 ? B : 0);
      vp[i * 4 + 3] = -Z[i];
    }
    o.lens.f = fy;
    return o.lens;
  }

  // ---------------------------------------------------------- where everybody is
  const along = (o, t) => (t < o.leaves ? o.out.at(t) : 1 - o.back.at(t));
  for (const o of friends) o.round = [];
  // He comes in with some speed left: he sinks into him with it, and is given back.
  const DEEP = 10.5;
  const between = (o, t) => {
    const k = along(o, t);
    const free = room(t);
    const at = o.before ? [0, 1].map((i) => mix(o.before.slot[i], o.with.slot[i], free)) : o.with.slot;
    const s = 1 - 0.07 * tight(t);
    const x = mix(o.x, at[0] * s, k);
    // He comes along the row, and only then goes before him, or behind him: and from there it is straight in.
    let z = o.z * (1 - smooth(0, 0.7, k)) + at[1] * s * (at[1] > 0.3 ? smooth(0, 0.62, k) + 0.24 * Math.sin(Math.PI * clamp((k - 0.25) / 0.75)) : smooth(0.25, 1, k));
    for (const [top, off, when] of o.round) if (when > 0 === t < o.leaves) z += off * bow(k, top);
    return [x, z];
  };
  /**
   * Nobody goes through anybody: where he would, there and back, his way gets a bow round whoever is there. Whoever has to stand
   * before the others, or comes from a row before them, goes before them; whoever comes from behind them or is tall goes behind.
   */
  function clearWay(o, there) {
    const { from, takes } = there ? o.out : o.back;
    for (let round = 0; round < 3; round++) {
      let worst = null;
      for (let i = 1; i < 24; i++) {
        const t = from + (takes * i) / 24;
        const k = along(o, t);
        if (k > 0.74 || k < 0.04) continue; // there they are to touch
        const [x, z] = between(o, t);
        for (const b of all) {
          if (b === o) continue;
          const [bx, bz] = b === big ? [0, 0] : between(b, t);
          if (Math.abs(bx - x) > o.m.broad + b.m.broad) continue;
          // Their arms need room as well.
          const need = 0.35 + 0.9 * ((o.near ??= new Map()).get(b) ?? o.near.set(b, touching(o.m, b.m)[0]).get(b));
          const into = need - Math.hypot(bx - x, bz - z);
          if (into > (worst?.into ?? 0.1)) worst = { into, bx, bz, x, z, need, b, k };
        }
      }
      if (!worst) return;
      const { bx, bz, x, z, need, b, k } = worst;
      const [, end] = o.with.slot;
      // Near the row whoever lives behind the other goes round behind him, and whoever lives before him in front.
      const rows = there && k > 0.5 ? 0 : o.z - b.z;
      const s = Math.abs(rows) > 0.5 ? Math.sign(rows) : end > 0.6 || o.z > 0.5 ? 1 : end < -0.6 || o.z < -0.5 || o.m.tall > 0.95 * b.m.tall ? -1 : 1;
      const off = bz + s * Math.sqrt(Math.max(need * need - (bx - x) ** 2, 0.01)) - z;
      const way = there ? 1 : -1;
      // Two bows at about the same place are one bow.
      const top = clamp(k, 0.3, 0.7);
      let his = o.round.find((r) => r[2] === way && Math.abs(r[0] - top) < 0.2);
      if (!his) o.round.push((his = [top, 0, way]));
      his[1] = clamp(his[1] + off / Math.max(bow(k, his[0]), 0.4), -MOST_BOW, MOST_BOW);
    }
  }
  for (const o of [...friends].sort((a, b) => a.there - b.there)) {
    yield;
    clearWay(o, true);
  }
  for (const o of [...friends].sort((a, b) => a.home - b.home)) {
    yield;
    clearWay(o, false);
  }
  for (const o of friends) {
    const e = 1e-3;
    const [a, b] = [between(o, o.there - 2 * e), between(o, o.there - e)];
    o.sinks = [0, 1].map((i) => (b[i] - a[i]) / e / DEEP);
  }
  /** His place on the floor. */
  function stands(o, t) {
    if (o === big) return [0, 0];
    const at = between(o, t);
    const s = t - o.there;
    if (s > 0 && t < o.leaves) {
      const k = Math.sin(DEEP * s) * Math.exp(-6 * s);
      at[0] += o.sinks[0] * k;
      at[1] += o.sinks[1] * k;
    }
    return at;
  }

  // ---------------------------------------------------------- what they do to each other
  /** Whether he has left his place at all: those who stand close in the row do not touch each other for that. */
  const left = (o) => (o === big ? rise(time, T.open, T.open + 0.4) * (1 - rise(time, T.home - 0.3, T.home + 0.1)) : gone(o, time));
  const crowd = createCrowd(all, () => time, left);

  // ---------------------------------------------------------- what they do
  const isHand = Object.fromEntries(SIDES.flatMap((s) => HANDS.map((k) => [s + k, true])));
  const says = Object.keys(still).filter((k) => !isHand[k]);
  /** Something of a feeling, without its colours: everybody keeps his own. */
  const mood = (p, name, much) => {
    if (Math.abs(much) > 1e-4) for (const k of says) p[k] += (feelings[name][k] - still[k]) * much;
  };
  const moved = (name, by) => {
    const h = { ...flatHands[name] };
    for (const k in by) h[k] += by[k];
    return h;
  };
  /** When a hand of his lets go: before he goes, or whoever it holds. */
  const letsGo = (o, side) => Math.min(o.leaves ?? T.free, o.hands[side]?.of?.leaves ?? T.free) - (o === big && holds[side].behind && !holds[side].then ? 0.44 : 0.3);
  const smile = (p, much) => {
    p.cheek += much;
    p.lower += 0.12 * much;
    p.bend += 0.5 * much;
  };
  const shut = (p, much) => {
    p.winkL += 0.88 * much;
    p.winkR += 0.88 * much;
  };
  const beckons = late ? (Math.sign(late.x) || -1) : 0; // to which side he calls him
  const OUT = moved("offer", { x: 0.36, y: 0.1, z: -0.55, ex: -0.6, ey: -0.3, reach: -0.42 });
  const HANGS = moved("loose", { x: 0.1, y: 0.06, z: -0.16 }); // drawn back, before they fly open
  /** The one who opens his arms. */
  function opens(o, t, p, me) {
    // He breathes in, and looks who is there: left, right.
    const breath = span(t, 0, 0.36, 0.44, 0.74);
    p.gazeX += -0.9 * span(t, 0.02, 0.09, 0.2, 0.27) + 0.9 * span(t, 0.22, 0.3, 0.44, 0.54);
    p.yaw += -0.3 * span(t, 0.04, 0.22, 0.24, 0.4) + 0.3 * span(t, 0.27, 0.45, 0.5, 0.76);
    p.chest += 0.05 * breath;
    p.squash += 0.03 * breath;
    // Down a little, and then everything flies open.
    const dip = span(t, T.open - 0.16, T.open - 0.01, T.open + 0.02, T.open + 0.17);
    const wide = span(t, T.open + 0.02, T.open + 0.42, T.shut - 0.1, T.shut + 0.4);
    const waits = Math.sin((t - T.call) * 7.2) * span(t, T.call + 0.1, T.call + 0.4, T.shut - 0.4, T.shut);
    p.squash += -0.085 * dip + 0.045 * wide + 0.02 * waits;
    p.chest += 0.05 * wide;
    p.leanZ += 0.05 * dip - 0.075 * wide;
    p.nod += -0.08 * dip + 0.14 * wide;
    p.heart += 0.7 * wide;
    me.at(T.call - 0.04, () => me.ripple(0.95, null, 3.6, 0.45));
    const lift = 0.3 * rise(t, T.open + 0.1, T.shut) - 0.12;
    for (const s of SIDES) {
      const { from } = holds[s];
      const go = letsGo(o, s);
      // Whoever comes to his side comes in before that arm, and goes out before it.
      const past = holds[s].behind * (span(t, from - 0.98, from - 0.5, from + 0.1, from + 0.5) + span(t, go - 0.04, go + 0.26, go + 0.85, go + 1.3));
      hold(p, s, HANGS, dip);
      hold(p, s, moved("wide", { y: lift + 0.04 * waits + 0.1 * past, x: -0.04, z: -past }), span(t, T.open + (s === "R" ? 0.03 : 0), T.open + 0.42, from - 0.05, from + 0.4));
      crowd.grip(o, p, s, span(t, from - 0.14, from + 0.34, go - 0.06, go + 0.36), t);
      // That arm stays open after whoever has gone out of it. He is the last to let go.
      hold(p, s, moved("wide", { y: -0.3, x: -0.2, z: 0.12 - past }), span(t, go - 0.02, go + 0.4, T.free + 0.32, T.free + 1.1));
      p[`${s}lift`] += 0.05 * wide;
    }
    // He sees who comes, one after the other.
    for (const f of friends) {
      const d = Math.sign(f.x);
      const eyes = span(t, f.goes + 0.12, f.goes + 0.2, f.there - 0.16, f.there - 0.06);
      const head = span(t, f.goes + 0.16, f.goes + 0.5, f.there - 0.1, f.there + 0.3);
      p.gazeX += 0.75 * d * eyes;
      p.yaw += 0.26 * d * head;
    }
    // All of them are there: he bends over them, and his eyes fall shut.
    const on = span(t, T.shut - 0.1, T.shut + 0.4, T.loose + 0.1, T.loose + 0.66);
    const close = tight(t);
    const calls = late ? span(t, T.miss, T.miss + 0.42, late.there - 0.1, late.there + 0.34) : 0;
    p.turn += o.turn * on;
    p.leanX += o.lean[0] * on;
    p.leanZ += o.lean[1] * (on - 0.45 * calls);
    p.nod += 0.17 * on + 0.03 * calls;
    p.headUp += 0.1 * on;
    p.squash -= 0.04 * close;
    p.chest += 0.03 * swell(t);
    p.roll += 0.05 * on * Math.sin(1.1 * (t - T.shut)) + 0.06 * beckons * calls;
    p.heart += 0.8 * on;
    const eyes = span(t, T.shut + 0.02, T.shut + 0.22, T.loose + 0.12, T.loose + 0.34);
    const peeks = late ? span(t, T.miss, T.miss + 0.14, late.there + 0.02, late.there + 0.18) : 0;
    p.winkL += 0.88 * eyes * (1 - (beckons < 0 ? peeks : 0));
    p.winkR += 0.88 * eyes * (1 - (beckons > 0 ? peeks : 0));
    p.gazeX += 0.75 * beckons * peeks;
    p.gazeY += -0.15 * peeks;
    p.yaw += 0.34 * beckons * calls;
    smile(p, Math.max(0.9 * wide, on, 0.85 * span(t, T.loose, T.loose + 0.2, T.end - 0.5, T.end - 0.12)));
    p.eyeH += 0.08 * wide * (1 - on);
    // He breathes out, and looks at them: to the one side, to the other. Then after everybody who goes.
    const out = span(t, T.loose - 0.02, T.loose + 0.4, T.loose + 0.6, T.loose + 1.2);
    p.chest -= 0.03 * out;
    p.squash -= 0.02 * out;
    for (const f of early) {
      const d = Math.sign(f.with.slot[0]) || 1;
      const from = f.leaves - 0.34;
      p.gazeX += 0.7 * d * span(t, from, from + 0.08, f.leaves + 0.26, f.leaves + 0.36);
      p.yaw += 0.3 * d * span(t, from + 0.04, from + 0.32, f.leaves + 0.22, f.leaves + 0.56);
    }
    if (late) {
      // The last one does not want to go yet. He looks down at him, and holds him once more; and then he goes as well.
      const d = Math.sign(late.with.slot[0]) || -1;
      const [a, b] = [Math.max(T.loose + 0.7, late.leaves - 0.42), late.leaves];
      p.gazeY -= 0.55 * span(t, a, a + 0.08, b + 0.12, b + 0.24);
      p.gazeX += d * (0.25 * span(t, a, a + 0.08, b + 0.12, b + 0.24) + 0.7 * span(t, b + 0.12, b + 0.24, T.end - 0.4, T.end - 0.3));
      p.nod -= 0.2 * span(t, a, a + 0.32, b + 0.1, b + 0.46);
      p.yaw += 0.28 * d * span(t, a + 0.1, b + 0.2, T.end - 0.5, T.end - 0.1);
      p.leanZ += 0.06 * span(t, a, a + 0.3, b, b + 0.4);
      p.squash -= 0.03 * bell(t - b + 0.16, 0.12);
    }
    const [x, z] = rocks(t);
    p.leanX += x;
    p.leanZ += z;
    p.tilt += 0.3 * x;
    p.roll -= 0.5 * x;
    me.at(T.shut + 0.3, () => me.ripple(0.6, null, 2.6, 0.5));
    me.at(T.full + 0.34, () => me.ripple(1, null, 2.6, 0.5));
    me.at(T.full + 1.34, () => me.ripple(0.7, null, 2.6, 0.5));
  }

  /** What everybody else does once he is in it, and on his way back. */
  function stays(o, t, p, me) {
    const on = held(o, t);
    const free = room(t);
    const A = o.before ?? o.with;
    const B = o.with;
    p.turn += mix(A.turn, B.turn, free) * on;
    p.leanX += mix(A.lean[0], B.lean[0], free) * on;
    p.leanZ += mix(A.lean[1], B.lean[1], free) * on;
    p.roll += mix(A.roll, B.roll, free) * on;
    p.yaw += mix(A.yaw, B.yaw, free) * on;
    p.nod += mix(A.nod, B.nod, free) * on;
    p.squash += mix(A.press_ ?? 0, B.press_ ?? 0, free) * on;
    // He lands against him, softly.
    const hit = t - o.there;
    p.squash += (-0.075 * bell(hit - 0.07, 0.08) + 0.03 * bell(hit - 0.3, 0.12)) * (t < o.leaves ? 1 : 0);
    p.squash += 0.035 * tight(t) * on;
    p.chest += 0.03 * swell(t) * on;
    p.heart += 0.7 * on;
    const wakes = T.loose + 0.1 + 0.16 * o.luck;
    const again = o === late && early.length ? span(t, o.leaves - 0.5, o.leaves - 0.34, o.leaves - 0.2, o.leaves - 0.08) : 0; // not yet
    shut(p, Math.max(span(t, o.there + 0.1, o.there + 0.32, wakes, wakes + 0.22), again));
    p.squash -= 0.05 * again;
    // As one: he goes where the big one goes, whichever way he is turned. In a squeeze bodies give way, and heads stay beside each other.
    let [x, z] = rocks(t);
    if (o.kind === "beside") x += 0.06 * Math.sign(o.with.slot[0]) * tight(t);
    const tall = (o.m.body / big.m.body) * on;
    const [c, s] = [Math.cos(p.turn), Math.sin(p.turn)];
    p.leanX += (c * x - s * z) * tall;
    p.leanZ += (s * x + c * z) * tall;
    p.tilt += 0.3 * x * on * c;
    p.roll -= 0.5 * x * on;
    if (o.kind === "beside" || o.kind === "outer") {
      // His body is there first, and only then he lays his head beside the other one: or it would fall into his face.
      // And he draws it back again to look at him, before he goes.
      const looks_ = span(t, T.loose + 0.1, T.loose + 0.5, o.leaves, o.leaves + 0.4);
      const off = Math.sign(o.with.slot[0] - o.to.slot[0]) * (LANDS * (o.floats ? 1.5 : 1) * span(hit, -0.3, 0.02, 0.1, 0.62) + 0.1 * looks_);
      p.leanX += c * off;
      p.leanZ += s * off;
    }
    if (o === asideFor) {
      const k = calling(t);
      p.leanX += c * 0.3 * beckons * k;
      p.leanZ += s * 0.3 * beckons * k;
      p.roll += 0.12 * beckons * k;
    }
    crowd.yields(o, p, on);
    for (const [at, high] of [[T.shut + 0.34, 0.45], [T.full + 0.38, 0.8], [T.full + 1.38, 0.55]]) if (at > o.there) me.at(at, () => me.ripple(high, null, 2.6, 0.5));
    // They breathe out together.
    const out = span(t, T.loose - 0.02, T.loose + 0.4, o.leaves - 0.1, o.leaves + 0.3);
    p.chest -= 0.03 * out;
    p.squash -= 0.02 * out;
    // He looks up at him once more; and then every one goes home in his own way.
    const { eager, open, stiff } = o.temper;
    const dir = Math.sign(o.x) || 1;
    const back = o.with.slot[0] > 0 ? -1 : 1; // where the big one is from here
    const looks = span(t, wakes + 0.12, wakes + 0.2, o.leaves + 0.1, o.leaves + 0.2);
    p.gazeX += 0.7 * back * looks;
    p.gazeY += 0.45 * looks * clamp((big.m.head.y - o.m.head.y) / 1.2, -0.4, 1);
    p.yaw += 0.34 * back * span(t, wakes + 0.14, wakes + 0.42, o.leaves + 0.1, o.leaves + 0.36);
    p.nod += 0.2 * span(t, wakes + 0.14, wakes + 0.4, o.leaves + 0.05, o.leaves + 0.36) * clamp((big.m.head.y - o.m.head.y) / 0.9, -0.3, 1);
    const goes = span(t, o.leaves, o.leaves + 0.2, o.home - 0.36, o.home + 0.04);
    // The polite one bows first.
    const bow = stiff * bell(t - o.leaves + 0.24, 0.13);
    p.nod -= 0.36 * bow;
    p.leanZ += 0.12 * bow;
    p.squash -= 0.09 * bell(t - o.leaves + 0.02, 0.07);
    p.turn += 0.8 * dir * goes;
    p.leanZ += (o.floats ? 0.1 : 0.07) * goes * (1 - 0.6 * stiff);
    p.leanX += 0.06 * dir * goes;
    p.tilt += (o.floats ? 0.08 : 0) * dir * goes;
    smile(p, 0.9 * span(t, o.there, o.there + 0.3, T.end - 0.5, T.end - 0.12));
    lands(o, o.back, me);
    const step = Math.sin(((t - o.leaves) / (o.floats ? 0.5 : o.back.each)) * TAU);
    const arms = goes * (1 - stiff) * mix(0.55, 1, Math.max(open, eager));
    // Hanging elbows: one that is up would have to come down past his own hand.
    hold(p, "L", moved("flap", { y: 0.12 + 0.12 * step, ex: -0.4, ey: -1.1, ez: 0.2 }), arms);
    hold(p, "R", moved("flap", { y: 0.12 - 0.12 * step, ex: -0.4, ey: -1.1, ez: 0.2 }), arms);
    if (o !== waves) return;
    // And one of them waves.
    const w = t - o.home + 0.3;
    const up = span(w, 0, 0.36, 0.8, 1.14);
    const beat = Math.sin((w - 0.3) * TAU * 2.6) * span(w, 0.24, 0.4, 0.74, 0.92);
    const s_ = dir > 0 ? "R" : "L";
    hold(p, s_, moved("wave", { x: 0.3 * beat, y: -0.05 * Math.abs(beat), ax: 0.9 * beat }), up);
    p[`${s_}lift`] += 0.05 * up;
    p.roll -= dir * 0.12 * up;
    p.leanX -= dir * 0.05 * up;
    p.yaw -= dir * 0.24 * up;
    p.gazeX -= dir * 0.5 * span(w, 0.05, 0.15, 0.8, 0.9);
  }

  /** Whoever hears him and comes. */
  function comes(o, t, p, me) {
    const { eager, open, stiff } = o.temper;
    const dir = -Math.sign(o.x) || 1; // where the big one is from here
    const s0 = t - o.hears;
    // He has seen it already: his eyes go there, and his head a little.
    const sees = span(t, T.open + 0.02 + 0.1 * o.luck, T.open + 0.1 + 0.1 * o.luck, o.goes, o.goes + 0.2);
    p.gazeX += 0.8 * dir * sees;
    p.yaw += 0.3 * dir * span(t, T.open + 0.1 + 0.1 * o.luck, T.open + 0.42 + 0.1 * o.luck, o.there - 0.2, o.there + 0.1);
    // The ring of light runs under him, and up over him.
    me.at(o.hears, () => me.ripple(0.6, [-0.5 * dir, 0.1, 0.35], 4.4, 0.36));
    const wide = span(t, o.hears, o.hears + 0.2, o.goes + 0.1, o.goes + 0.5);
    p.eyeH += 0.24 * wide * mix(0.6, 1, stiff);
    p.squash += 0.05 * bell(s0 - 0.14, 0.09);
    // The polite one is taken by surprise; then he nods, and draws himself up.
    if (stiff > 0) {
      const oh = stiff * span(t, o.hears + 0.02, o.hears + 0.2, o.goes - 0.12, o.goes + 0.2);
      hold(p, dir > 0 ? "L" : "R", "heart", oh);
      p.leanZ -= 0.06 * oh;
      p.headUp += 0.04 * oh;
      const nod = bell(t - o.goes + 0.12, 0.09);
      p.nod -= 0.34 * stiff * nod;
      p.squash += 0.04 * stiff * span(t, o.goes - 0.05, o.goes + 0.15, o.there - 0.1, o.there + 0.2);
    }
    // The sunny one opens his own arms.
    const glad = open * span(t, o.hears + 0.06, o.hears + 0.36, o.there - 0.3, o.there + 0.05);
    smile(p, 0.9 * span(t, o.hears + 0.1 + 0.3 * stiff, o.hears + 0.4 + 0.3 * stiff, o.there, o.there + 0.3));
    // Down, and off.
    p.squash -= 0.1 * bell(t - o.goes + 0.03, 0.075) * mix(1, 0.6, stiff);
    p.leanX -= 0.05 * dir * bell(t - o.goes + 0.05, 0.1);
    const goes = span(t, o.goes, o.goes + 0.22, o.there - 0.16, o.there + 0.12);
    p.turn += 0.72 * dir * goes;
    p.leanZ += (o.floats ? 0.24 : 0.12) * goes * (1 - 0.8 * stiff);
    p.leanX += 0.1 * dir * goes * (1 - 0.6 * stiff);
    p.tilt += (o.floats ? 0.1 : 0) * dir * goes;
    lands(o, o.out, me);
    const skip = Math.sin((t - o.goes) / (o.floats ? 0.4 : o.out.each) * TAU);
    for (const s of SIDES) {
      const near = (s === "R" ? 1 : -1) === dir;
      // His elbows are before him from the beginning: they must not come through him when he takes hold.
      hold(p, s, moved("wide", { y: -0.1 + 0.1 * skip * goes, x: -0.1, ez: 0.65 }), glad);
      hold(p, s, moved("ready", { x: 0.06, y: -0.1 + 0.08 * skip, z: 0.1, ez: 0.35 }), goes * (1 - open) * (1 - stiff) * mix(0.4, 0.9, eager));
      if (stiff > 0) hold(p, s, moved("loose", { y: 0.05 * skip }), goes * stiff);
      // And then he holds them out to him.
      hold(p, s, OUT, span(t, o.there - 0.56, o.there - 0.2, o.there + 0.05, o.there + 0.4) * (1 - 0.7 * stiff));
      const late_ = near ? 0 : 0.07;
      const go = letsGo(o, s);
      crowd.grip(o, p, s, span(t, o.there - 0.34 + late_, o.there + 0.18 + late_, go - 0.12 - late_, go + 0.26), t);
    }
    stays(o, t, p, me);
  }

  /** The one who does not dare. */
  function dares(o, t, p, me) {
    const dir = -Math.sign(o.x) || 1;
    const seen = span(t, T.open + 0.05, T.open + 0.13, o.hears + 0.2, o.hears + 0.32);
    p.gazeX += 0.8 * dir * seen;
    p.yaw += 0.2 * dir * span(t, T.open + 0.1, T.open + 0.4, o.hears + 0.25, o.hears + 0.6);
    p.eyeH += 0.12 * seen;
    me.at(o.hears, () => me.ripple(0.5, [-0.5 * dir, 0.1, 0.35], 4.4, 0.36));
    // He looks at the floor and stays where he is, turned away a little. Once he looks over, from the corner of his eye.
    const low = span(t, o.hears + 0.22, o.hears + 0.7, T.miss + 0.24, T.miss + 0.5);
    const over = span(t, T.shut - 0.12, T.shut - 0.04, T.shut + 0.42, T.shut + 0.52);
    p.gazeY -= 0.75 * low * (1 - over);
    p.gazeX += (0.25 * low - 0.25 * low * over + 0.85 * over) * dir;
    p.nod -= 0.24 * low * (1 - 0.35 * over);
    p.turn -= 0.3 * dir * low;
    p.twist -= 0.08 * dir * low;
    p.roll -= 0.1 * dir * low;
    p.squash -= 0.035 * low;
    p.upper += 0.1 * low;
    p.cheek += 0.35 * low;
    const rub = 0.03 * Math.sin(5.2 * t);
    hold(p, "L", moved("over", { x: rub }), low);
    hold(p, "R", moved("clasp", { x: -rub }), low);
    p.leanX += 0.02 * Math.sin(2.6 * t) * low;
    // Me? His head comes up, his eyes grow; and then there is no holding him.
    const me_ = t - T.miss - 0.3;
    const sees = span(t, T.miss + 0.26, T.miss + 0.34, o.goes + 0.05, o.goes + 0.25);
    p.gazeX += 0.85 * dir * sees;
    p.gazeY += 0.2 * sees;
    p.yaw += 0.42 * dir * span(t, T.miss + 0.3, T.miss + 0.56, o.there - 0.3, o.there);
    p.nod += 0.12 * span(t, T.miss + 0.3, T.miss + 0.5, o.goes, o.goes + 0.3);
    p.eyeH += 0.26 * span(t, T.miss + 0.26, T.miss + 0.4, o.goes + 0.1, o.goes + 0.45);
    p.squash += 0.07 * bell(me_ - 0.1, 0.09) - 0.12 * bell(t - o.goes + 0.03, 0.08);
    const joy = span(t, o.goes - 0.16, o.goes + 0.1, o.there, o.there + 0.3);
    smile(p, 0.9 * joy);
    const goes = span(t, o.goes, o.goes + 0.22, o.there - 0.16, o.there + 0.12);
    p.turn += 0.6 * dir * goes;
    p.leanZ += 0.12 * goes;
    p.leanX += 0.1 * dir * goes;
    p.tilt += (o.floats ? 0.1 : 0) * dir * goes;
    lands(o, o.out, me);
    for (const s of SIDES) {
      hold(p, s, moved("up", { y: -0.35, x: 0.12, z: 0.2 }), span(t, o.goes - 0.2, o.goes + 0.16, o.there - 0.16, o.there + 0.12));
      const later = s === "R" ? 0.05 : 0;
      const go = letsGo(o, s);
      // From up there straight to where they stay, before he is in it: once he is, there is no room for an arm to go down and up again.
      crowd.grip(o, p, s, span(t, o.there - 0.34 + later, o.there + 0.1 + later, go - 0.12, go + 0.26), t);
    }
    // And he is gone in it, up to his eyes.
    const on = held(o, t);
    p.headUp -= 0.09 * on;
    p.squash -= 0.07 * on;
    stays(o, t, p, me);
  }

  // Whom the big one holds with which hand: first, and from when the last one is there.
  const holds = {};
  // Behind those at his sides one sees neither of his arms. So when the last one does not come into them, one of the two goes round whoever
  // stands before him.
  const shown = late?.kind === "front" ? null : early.filter((o) => o.kind === "front").sort((a, b) => Math.abs(a.with.slot[0]) - Math.abs(b.with.slot[0]))[0];
  // And when there is nobody, it goes round the smaller one at his side from the front.
  const small_ = shown || late?.kind === "front" || friends.length < 2 ? null : friends.filter((o) => o.kind === "beside" && o.m.shoulder.y < big.m.shoulder.y).sort((a, b) => a.m.tall - b.m.tall)[0];
  for (const side of SIDES) {
    const d = side === "R" ? 1 : -1;
    const beside = friends.find((o) => o.kind === "beside" && Math.sign(o.with.slot[0]) === d);
    const before = early.filter((o) => o.kind === "front" && o.with.slot[0] * d > -0.3).sort((a, b) => Math.abs(a.with.slot[0]) - Math.abs(b.with.slot[0]))[0];
    const first = (shown && (Math.sign(shown.with.slot[0]) || 1) === d ? shown : null) ?? beside ?? before ?? (friends.length === 1 && friends[0].kind === "beside" ? friends[0] : null);
    const then = late && late !== first && late.kind === "front" && (d === beckons || !first) ? late : null;
    // Whether somebody else stands on that side of the last one: then that arm must not lie across his face.
    const tight_ = then && early.some((o) => o.kind === "front" && o.with.slot[0] * d > 0.3 && Math.abs(o.with.slot[0] - then.with.slot[0]) < 1.5);
    // Whether that arm lies behind him, as it does round whoever stands at that side: so far back it goes when he comes and when he leaves.
    const behind = first?.kind === "beside" && first !== small_ && Math.sign(first.with.slot[0]) === d ? 1.3 : 0;
    holds[side] = { first, then, behind, over: tight_, from: first ? first.there : then && d === beckons ? T.miss + 0.14 : (then ?? friends[0]).there };
  }

  /** When he calls the last one with that hand; and who stands between them with his head as high as his own, and leans out for that arm. */
  const calling = (t) => (late ? span(t, T.miss - 0.06, T.miss + 0.36, late.there - 0.16, late.there + 0.4) : 0);
  const between_ = late && holds[beckons < 0 ? "L" : "R"].first;
  const asideFor = between_ && between_.kind === "beside" && between_ !== late && between_.with.slot[0] * beckons > 0 && between_.head_[1] - big.m.shoulder.y < 0.85 * big.m.size && between_.head_[1] > big.m.shoulder.y ? between_ : null;

  // ---------------------------------------------------------- where their hands are
  /** A place on somebody's skin: `way` round him from where the camera is, and how high above the floor. */
  function skinAt(o, way, y) {
    const { out, stance, rig } = o.soul;
    const u = (((way - stance.turn) / TAU) % 1 + 1) % 1;
    const p = rig.form.surface.at(u, o.m.along(y));
    const P = out.soft(p);
    const C = out.soft([0, p[1], 0]);
    const n = unit([P[0] - C[0], 0, P[2] - C[2]]);
    return { P, C, n };
  }
  /** Where somebody stands when he has come, and how: as long as the last one is not there they stand closer together. */
  function willStand(o) {
    const free = room(time);
    const [a, b] = [o.before ?? o.with, o.with];
    const at = (o.will ??= { slot: [0, 0], turn: 0, lean: [0, 0] });
    for (const i of [0, 1]) {
      at.slot[i] = mix(a.slot[i], b.slot[i], free);
      at.lean[i] = mix(a.lean[i], b.lean[i], free);
    }
    at.turn = mix(a.turn, b.turn, free);
    return at;
  }
  /** One of his hands holds `of`, there (crowd.js). Once it lets go it comes home from where it was on him. */
  function reach(o, side, of, W, aim, palm, pole, how) {
    if (!o.soul.out || (o.hands[side] && time > letsGo(o, side) - 0.05)) return;
    crowd.reach(o, side, W, aim, palm, pole, o === big ? how : { ...how, near: rise(time, o.there - 0.3, o.there + 0.1), will: willStand(o) });
    o.hands[side].of = of;
  }
  /** One way going over into another: a hand that lets go of the one to take the other. */
  const ways = (a, b, k) => (k <= 0 ? a : k >= 1 ? b : a.map((v, i) => (typeof v === "number" ? mix(v, b[i], k) : lerp3(v, b[i], k))));
  /**
   * A hand on somebody's skin: `way` round him, that high, the mitt going on round him to the side `on` (1 or -1), and `up`. whose: [who, which hand,
   * how long his arm may get]: then only as far round him as that arm goes. It would end in the air before him else.
   */
  function onSkin(o, way, y, off, on, up, inward = 0.1, whose = null) {
    const { P, n } = skinAt(o, whose ? within(o, way, y, off, ...whose) : way, y);
    return [mad(P, n, off), unit([n[2] * on - n[0] * inward, up, -n[0] * on - n[2] * inward]), mul(n, -1)];
  }
  function within(o, way, y, off, who, side, long) {
    const { P, C } = skinAt(o, way, y);
    const S = who.soul.out.shoulders[side === "R" ? 1 : 0];
    const [x, z] = [S[0] - C[0], S[2] - C[2]];
    const [d, r] = [Math.max(Math.hypot(x, z), 1e-3), Math.hypot(P[0] - C[0], P[2] - C[2]) + off];
    const goes = 1.02 * who.m.long * long; // from there on it gives way (crowd.js)
    const most = Math.acos(clamp((d * d + r * r + (S[1] - P[1]) ** 2 - goes * goes) / (2 * d * r), -1, 1));
    const from = Math.atan2(x, z);
    const by = way - from - TAU * Math.round((way - from) / TAU);
    return from + Math.sign(by) * -more(-Math.abs(by), -most, 0.4);
  }
  function grips() {
    const S = big.m.shoulder;
    const all_ = big.m.size;
    const come = late ? span(time, late.there - 0.06, late.there + 0.42, T.end, T.end + 1) : 0;
    // Where the hands lie that hold somebody who stands before them: on either side of him, their backs to us.
    const waist = (f, way, on, off, up = -0.3, whose = null) => onSkin(f, way, f.m.shoulder.y + up * f.m.size, off, on, 0.16, 0.12, whose);
    const round = (f, d, over = false) => {
      const s = Math.sign(f.with.slot[0]) || 1;
      const by = (long) => [big, d > 0 ? "R" : "L", long];
      if (over) return [...onSkin(f, d * 0.5, f.m.shoulder.y + 0.04 * f.m.size, 0.15 * all_ + 0.3 * f.m.thick, -d, -0.35, 0.15, by(1.35)), [d, -0.2, 0.1], 1.35, 0.3];
      if (f.kind === "front") return [...waist(f, d * 0.86, -d, 0.15 * all_ + 0.6 * f.m.thick, -0.16, by(1.35)), [d, -0.3, 0.15], 1.35, 0.22];
      const y = Math.min(S.y - 0.06 * all_, f.m.shoulder.y - 0.24 * f.m.size);
      if (f === small_ && s === d) return [...onSkin(f, d * 0.3, y - 0.08 * all_, 0.15 * all_, d, 0.1, 0.05, by(1.35)), [d * 0.3, -1, 0.4], 1.35, 0.25];
      // Behind whoever is at his side, his hand on his back: from there no arm would be seen to it, and a hand by itself is a mitten that
      // somebody has lost. Or with the other arm right across before him.
      return s === d ? [...onSkin(f, d * 3.7, y, 0.15 * all_, -d, 0.1, 0.12, by(1.25)), [d * 0.2, -0.6, -1], 1.25, 0.3] : [...onSkin(f, d * 0.5, y - 0.3 * all_, 0.15 * all_, -d, 0.1, 0.05, by(1.4)), [d * 0.3, -1, 0.4], 1.4, 0.2];
    };
    for (const side of SIDES) {
      const d = side === "R" ? 1 : -1;
      const { first, then } = holds[side];
      if (!big.soul.out) continue;
      let at = first?.soul.out ? round(first, d) : null;
      if (d === beckons) {
        // Come: he holds it out to him, and twice his fingers go up. From there it goes round him, once he is there.
        const calls = span(time, T.miss, T.miss + 0.36, then ? late.there + 0.4 : late.there - 0.3, late.there + (then ? 0.8 : 0.02));
        const up = 0.5 - 0.5 * Math.cos((TAU * clamp(time - T.miss - 0.26, 0, 0.84)) / 0.42);
        const from = big.soul.out.shoulders[d > 0 ? 1 : 0];
        // As high as it has to be to be seen over whoever stands beside him.
        const high_ = first && first !== late ? clamp(first.m.shoulder.y - S.y + 0.42 * all_, 0.15 * all_, 0.78 * all_) : 0.3 * all_;
        // Beside somebody whose head is about as high as his own it goes straight up between their heads: so one sees whose arm it is.
        const call = [add(from, asideFor === first ? [d * 0.3 * all_, 1.14 * all_ + 0.06 * up, 0.12 * all_] : [d * 0.98 * all_, high_ + 0.08 * up, 0.6 * all_]), lerp3([d * 0.95, 0.25, 0.2], [-d * 0.05, 1, 0.12], up), lerp3([-d * 0.15, 0.6, 0.78], [-d * 0.55, 0.05, 0.84], up), asideFor === first ? [d * 0.6, 0, -0.8] : [d * 0.3, -1, 0], 1.15, mix(0.1, 0.6, up)];
        if (!at) at = call;
        else if (calls > 0) at = ways(at, call, calls);
      }
      // And there he holds him, his arm all the way round his side.
      if (then && come > 0) at = at ? ways(at, round(then, d, holds[side].over), come) : round(then, d, holds[side].over);
      if (!at) continue;
      const [W_, aim, palm, pole, long, curl] = at;
      // From up there it comes down through the gap between the two heads, and not over a face.
      const gap = then && d === beckons && asideFor === first && first ? Math.sin(Math.PI * come) : 0;
      const W = gap > 0 ? add(W_, [-d * THROUGH[0] * gap * all_, 0, THROUGH[1] * gap * all_]) : W_;
      reach(big, side, then && come > 0.5 ? then : first ?? then, W, aim, palm, pole, { long, curl });
    }
    for (const o of friends) {
      const { to } = o;
      if (!o.soul.out || !to.soul.out) continue;
      const side = Math.sign(o.with.slot[0] - (o.kind === "front" ? 0 : to.with?.slot[0] ?? 0)) || 1;
      const [near, far] = side > 0 ? ["L", "R"] : ["R", "L"];
      const thick = 0.13 * o.m.size;
      const T_ = to.m.shoulder;
      if (o.kind === "beside" || o.kind === "outer") {
        const over = o.m.shoulder.y > T_.y + 0.45 * to.m.size;
        // One arm on his chest.
        const y = Math.min(o.m.shoulder.y - 0.3 * o.m.size, T_.y - 0.1 * to.m.size);
        const before = (one) => {
          if (one === far && !o.across) return void (o.hands[far] = { ...flatHands.heart, ex: 0.6, ey: -0.9 });
          const [W, aim, palm] = onSkin(to, side * 0.5, y, thick, -side, 0.12, 0.1, [o, one, 1.4]);
          reach(o, one, to, W, aim, palm, [side * 0.5, -1, 0.2], { long: 1.4, curl: 0.25, front: true });
        };
        // The near one is on his back, where nobody sees it: on his shoulder it would be a mitten among the leaves of whoever stands before him.
        const [w, a, p] = onSkin(to, side * 2.5, over ? T_.y + 0.2 * to.m.size : y, thick, side, 0, 0.1, [o, near, over ? 1 : 1.3]);
        reach(o, near, to, w, a, p, over ? [side * 0.2, 0.8, -0.8] : [-side * 0.3, -1, -0.2], { long: over ? 1 : 1.3, curl: 0.3 });
        // Who is much taller holds with the other whoever stands before them.
        const by = over ? early.find((f) => f.kind === "front" && Math.abs(f.with.slot[0] - o.with.slot[0]) < 0.75) : null;
        if (by?.soul.out) {
          const [W, aim, palm] = onSkin(by, side * 0.9, by.m.shoulder.y - 0.06, thick, -side, -0.1, 0.1, [o, far, 1.3]);
          reach(o, far, by, W, aim, palm, [side, -0.5, 0], { long: 1.3, curl: 0.3, front: true });
        } else before(far);
      } else if (o.kind === "back") {
        // From behind him, his hands over his shoulders.
        for (const [s, d] of [["L", -1], ["R", 1]]) {
          const { P, n } = skinAt(to, d === side ? side * 1.7 : side * 2.9, T_.y + 0.22 * to.m.size);
          reach(o, s, to, add(mad(P, n, 0.4 * thick), [0, thick, 0]), [-side * 0.15, -0.3, 0.9], [0, -0.9, -0.4], [d * 0.6, -0.8, -0.2], { long: 1.3, curl: 0.5, front: true });
        }
      } else if (o !== late) {
        // Whoever stands half beside him has both arms round his belly. Whoever has him at his back holds the next one towards the
        // middle, and has a hand on his own heart.
        const half = o.to === big && Math.abs(o.with.slot[0]) > 0.5 * big.m.broad;
        const inner = friends.filter((f) => f !== o && f.kind === "front" && (f === late || Math.sign(f.with.slot[0]) === side) && Math.abs(f.with.slot[0]) < Math.abs(o.with.slot[0]) && Math.abs(f.with.slot[0] - o.with.slot[0]) < 1.05 * (f.m.broad + o.m.broad)).sort((a, b) => Math.abs(a.with.slot[0] - o.with.slot[0]) - Math.abs(b.with.slot[0] - o.with.slot[0]))[0];
        const ready = inner ? (inner === late ? come : span(time, inner.there - 0.1, inner.there + 0.4, T.end, T.end + 1)) : 0;
        // Not higher than his own chest: whoever he holds may be a head taller, and his arm would go across his own face.
        const high = inner ? Math.min(-0.3, (o.m.shoulder.y - 0.25 * o.m.size - inner.m.shoulder.y) / inner.m.size) : 0;
        const spot = inner?.soul.out ? [...waist(inner, side * 0.6, -side, thick * 1.1, high, [o, far, 1.35]), [side * 0.6, -1, 0.2]] : null;
        if (half) {
          const [w, a, p] = onSkin(big, side * 0.12, o.m.shoulder.y + 0.2 * o.m.size, thick, -side, 0.2, 0.1, [o, near, 1.25]);
          reach(o, near, big, w, a, p, [-side * 0.5, -1, 0.2], { long: 1.25, curl: 0.25 });
          const [W, aim, palm] = onSkin(big, side * 0.3, o.m.shoulder.y - 0.42 * o.m.size, thick * 1.1, -side, 0.1, 0.1, [o, far, 1.35]);
          const own_ = [W, aim, palm, [-side * 0.1, -1, 0.9]];
          reach(o, far, ready > 0 ? inner : big, ...(spot ? ways(own_, spot, ready) : own_), { long: 1.35, curl: 0.25, front: true });
        } else {
          o.hands[near] = { ...flatHands.heart, ex: 0.6, ey: -0.9 };
          if (spot) reach(o, far, inner, ...spot, { long: 1.35, curl: 0.25, front: true });
          else o.hands[far] = { ...flatHands.belly, ex: 0.6, ey: -0.9 };
          // Nobody there yet: his hand waits on his own belly.
          if (spot && ready < 1) o.hands[far].wait = ready;
        }
      } else {
        // One hand before his mouth, his elbow close to him. The other hangs where he is held.
        const mouth = { ...flatHands.mouth, ex: 0.3, ey: -1, ez: 0.5 };
        const hangs = { ...flatHands.loose, x: 1.1, y: 0.7, z: 0.5 };
        o.hands.L = beckons < 0 ? hangs : mouth;
        o.hands.R = beckons > 0 ? hangs : mouth;
      }
    }
  }

  // ---------------------------------------------------------- the light they stand in
  function shine() {
    // The ring of light that runs from the big one to all the others.
    const run = time - T.call;
    const goes = run > 0 && run < 1.1;
    const S = big.soul.stance;
    S.call = goes ? [0, 0, 0.8 * big.m.broad + RUNS * run, 1.6 * smooth(0, 0.08, run) * (1 - smooth(0.45, 1.1, run))] : null;
    S.golden = goes ? smooth(0, 0.14, run) * (1 - smooth(0.9, 1.1, run)) : 0;
    const warm = 0.8 * clamp(tight(time)) * (1 + 0.16 * thump(time));
    const shade = mix(floor, 1, rise(time, 0, 0.3) * (1 - rise(time, T.end - 0.34, T.end - 0.04)));
    for (const o of all) {
      const s = o.soul.stance;
      s.ground = o === big && goes ? Math.max(1, (Math.max(...friends.map((f) => Math.abs(f.x))) + 3.4) / 2.6) : shade;
      s.warm = 0.7 * warm * (o === big ? 1 : gone(o, time));
      s.hearth = [0, 1.15 * big.m.size, 0.95 * big.m.size, 0.95 * warm * (o === big ? 1 : gone(o, time))];
    }
  }

  const plays = (o) => {
    const act = o === big ? opens : o === late ? dares : comes;
    return {
      long: Infinity, named: 0, feelings: [], blinks: [],
      run(t, p, me) {
        const [x, z] = stands(o, t);
        me.put({ x, z, y: o === big ? 0 : aloft(o, o.out, t) + aloft(o, o.back, t) - (o.with.down ?? 0) * held(o, t), crown: o.flat ? 1 - 0.9 * held(o, t) : 1 });
        if (o === big || t > o.there) p.breathDeep *= 1 - 0.8 * (o === big ? span(t, T.shut, T.shut + 0.3, T.loose, T.loose + 0.5) : held(o, t));
        const free = o === big ? span(t, 0.04, 0.36, T.free + 0.7, T.free + 1.24) : span(t, o.goes - 0.05, o.goes + 0.2, o.home - 0.1, o.home + 0.3);
        for (const arm of o.soul.stance.arms) arm.free = free;
        act(o, t, p, me);
        if (t > T.shut) me.beats(pulse(t), 0.1 * (o === big ? 1 : held(o, t)));
      },
    };
  };

  /** So far nobody has noticed anything. Now it begins. */
  const begin = () => {
    look(0);
    for (const o of all) o.soul.play(plays(o));
    look(0);
    for (const o of all) {
      const [x, z] = stands(o, 0);
      o.soul.stance.ground = floor;
      o.soul.step(0, lens(o, [x, 0, z]), size);
    }
    return hug;
  };

  const hug = {
    T, all, big, late, shot, stands,
    get long() { return T.end; },
    get time() { return time; },
    step(dt) {
      time = Math.min(T.end, time + dt);
      look(time);
      if (big.soul.out) {
        crowd.contacts();
        crowd.shine();
        crowd.heads();
        crowd.hands();
        shine();
        if (time < T.free) grips();
      }
      for (const o of all) {
        const [x, z] = stands(o, time);
        o.soul.step(dt, lens(o, [x, 0, z]), size);
        if (o !== big) shades(o, held(o, time), 0, 0, o.floats || o.m.tail ? 0.7 : 0); // who hangs on them has no shadow of his own beside them
      }
    },
    /** The canvas has another size now, in the middle of it: they go on, as large in it as they were. */
    resize(w, h) {
      fit.k = Math.min(w / width, h / height);
      fit.x = (fit.k * width) / w;
      fit.y = (fit.k * height) / h;
      size[0] = w;
      size[1] = h;
    },
    /** They go on by themselves, each at home at once: after the last moment nobody sees that, before it everybody does. */
    end() {
      for (const o of all) {
        const { soul } = o;
        soul.play({ long: 0, named: 0, feelings: [], blinks: [], run() {} });
        soul.stop();
        soul.touch([]);
        Object.assign(soul.stance, { kin: [], warm: 0, hearth: null, call: null, golden: 0, ground: 1 });
        for (const arm of soul.stance.arms) Object.assign(arm, { tied: 0, free: 0 });
      }
    },
    /**
     * What the brush has to know: painter.draw(...picture(card)). card(soul): what he has of his own on the graphics card. wide: how many
     * units one of them is taken to be wide for how soft he is and how far he glows, as in the pictures they come from (`painted` in look.js).
     */
    picture(card, { night = 0, reach = 1, skin = null, wide = 3.673 } = {}) {
      const them = all.map((o) => {
        o.soul.stance.night = night;
        return o.soul.picture(card(o.soul));
      });
      const own = { ...skin, reach: (skin?.reach ?? usual.reach) * reach };
      const close = span(time, T.shut - 0.4, T.shut + 0.2, T.loose + 0.2, T.free + 0.2);
      return [them, { width: size[0], height: size[1], night, close, ...painted(own, shot.unit * fit.k * wide * big.m.size) }];
    },
  };
  return begin;
}

/** The hug, made ready before anybody asks for it: { go, begin } (rehearse.js). Until it begins none of them is touched. */
export const prepareHug = inSteps(making);
/** The same at once. */
export const createHug = (people, options) => prepareHug(people, options).begin();
