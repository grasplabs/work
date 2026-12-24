// All hands in. What a team does before a job, and after it: they come together round a middle, and one after another puts a hand on the
// pile, the big one first; the smallest has to hop for it, and the one who does not dare comes last, and quickly. They look at each
// other, three times down, and up: all arms fly up, a ring of light runs out over the floor, everybody hops in his own way. Then home.
import { bell, span } from "../acts.js";
import { TAU, clamp, mix, smooth, sub, unit } from "../math.js";
import { hold } from "../poses.js";
import { inSteps } from "../rehearse.js";
import { SIDES, ground, moved, rise, shut, smile, struck } from "./ground.js";
import { bendTo, headIn, meet, midst, mx, posed, spine } from "./people.js";

const RUNS = 25; // how fast a call goes through the row, in units a second
const WAYS = [0.48, 0.074, 0.58, 1.14]; // how long they take to get there (`lasts`)
const BRAKES = 0.45; // how far somebody leans back who has to stop, as a bend
const TREMBLES = 14; // how often somebody trembles who can only just reach it

/** A place on the stage as it is for him: how far to the side he has to turn for it, and how far up. */
function towards(o, [x, y, z]) {
  const { at, turn } = o.soul.stance;
  const [hx, hy, hz] = o.soul.out?.head ?? [at[0], o.m.head.y, at[2]];
  let way = Math.atan2(x - hx, z - hz) - turn;
  way -= TAU * Math.round(way / TAU);
  return [way, Math.atan2(y - hy, Math.hypot(x - hx, z - hz))];
}
/** He looks there: his eyes at once, his head as far as it is worth it, and as far as we still see both his eyes (`o.shows`). */
function looks(o, p, there, much, eyes = much) {
  if (much < 1e-3 && eyes < 1e-3) return;
  const [way, up] = towards(o, there);
  const w = clamp(way, -1.1, 1.1);
  const { turn } = o.soul.stance;
  p.yaw += (clamp(turn + 0.5 * w, -o.shows, o.shows) - turn) * much;
  p.gazeX += clamp(1.1 * w, -o.peeks, o.peeks) * eyes;
  p.nod += 0.2 * clamp(up, -0.8, 0.8) * much;
  p.gazeY += clamp(0.9 * up, -0.6, 0.7) * eyes;
}

/** dips: how often they go down with the pile before it goes up. looks: how long they look at each other before that. waits: how long the last one
 *  makes them wait. room: how far to either side of the big one there is room for them, up in the air. */
export function* handsPlot(G, { dips = 3, looks: eyes = 0.46, waits = 0.56, room = Infinity, begins = 0.32 } = {}) {
  const { all, big, friends, rnd } = G;
  // ---------------------------------------------------------- who
  // The one who does not dare comes last. The smallest of the others does not get that high.
  const late = friends.reduce((a, b) => (b.temper.shy > a.temper.shy + 0.001 ? b : a));
  const others = friends.filter((o) => o !== late);
  const small = others.length > 1 ? others.reduce((a, b) => (b.m.shoulder.y < a.m.shoulder.y ? b : a)) : null;

  // ---------------------------------------------------------- in two wings round the middle, open to us
  // Everybody on the side he comes from; the tall ones next to the big one, the small ones in front.
  const line = [...friends].sort((a, b) => a.x - b.x);
  const cut = clamp(line.filter((o) => o.x < 0).length, Math.floor(line.length / 2), Math.ceil(line.length / 2));
  Object.assign(big, { slot: [0, 0], side: 0, turn: 0 });
  const wings = [line.slice(0, cut), line.slice(cut)].map((wing, i) => {
    wing.sort((a, b) => b.m.tall - a.m.tall);
    // Where there are many of them the tallest stand in a second row. They do not get to the pile, and hold on to whoever stands before them.
    let wide = wing.reduce((n, o) => n + 1.6 * o.m.broad, 0);
    for (const o of wing) {
      Object.assign(o, { side: i ? 1 : -1, behind: wide > 3.4 && o !== late && o !== small && o !== wing.at(-1) });
      if (o.behind) wide -= 1.6 * o.m.broad;
    }
    return wing;
  });

  // One after another: before those two whoever is most eager; but one hand from the left and one from the right, so that you can tell
  // them apart. And where there are many whoever has the shortest way.
  const order = small ? [small, late] : [late];
  const far = all.length > 6 ? 0.3 : 0.04;
  const rest = others.filter((o) => o !== small && !o.behind).sort((a, b) => a.temper.eager - far * Math.abs(a.x) - b.temper.eager + far * Math.abs(b.x));
  while (rest.length) {
    const side = Math.sign(order[0].x);
    const next = rest.findIndex((o) => Math.sign(o.x) !== side);
    order.unshift(...rest.splice(Math.max(next, 0), 1));
  }
  order.unshift(big);

  // ---------------------------------------------------------- the pile
  for (const o of all) {
    // Small hands are larger here than they are: it is the hands this is about.
    const hand = o.soul.rig.now.hand * o.m.size;
    o.grown = o.behind ? 1 : clamp(mix(1, 1.02 / hand, 0.88), 1.06, 1.95);
    o.paw = 0.135 * hand * o.grown; // half as thick as it is
    o.palm = 0.18 * hand * o.grown; // and from his wrist to the middle of it
  }
  const thick = order.reduce((n, o, i) => n + (i ? o.paw + order[i - 1].paw : 0), 0);
  const close = Math.min(0.7, 1.05 / Math.max(thick, 0.1));
  const lowest = Math.min(...all.map((o) => o.m.shoulder.y));
  const bottom = clamp(lowest - 0.12, 0.62, 1.05 * big.m.shoulder.y - 0.35 * big.m.size);
  order.forEach((o, i) => (o.on = i ? order[i - 1].on + (o.paw + order[i - 1].paw) * close : bottom));
  const middle = [0, 1.75 * big.m.size]; // before him who begins

  // ---------------------------------------------------------- where they stand
  // In half a ring behind the pile and beside it, with nobody before it.
  const near = (o) => 0.5 * o.m.broad + 0.8 * o.m.long + 0.16 * o.m.shoulder.y;
  for (const wing of wings) {
    const inner = wing.filter((o) => !o.behind);
    inner.forEach((o, k) => {
      const round = inner.length === 1 ? 1.3 : mix(0.82, 1.62, k / (inner.length - 1));
      const r = near(o) * mix(1, 1.35, k / Math.max(inner.length - 1, 1));
      o.slot = [o.side * Math.sin(round) * r, middle[1] - Math.cos(round) * r];
    });
    const outer = wing.filter((o) => o.behind);
    outer.forEach((o, k) => {
      const round = ((k + 0.75) / (outer.length + 0.35)) * 1.5;
      o.ring = near(o) + 0.95;
      o.slot = [o.side * Math.sin(round) * o.ring, middle[1] - Math.cos(round) * o.ring];
    });
  }
  // His arm on the side of the middle.
  for (const o of all) o.arm = o.side < 0 ? "R" : o.side > 0 ? "L" : late.side < 0 ? "L" : "R";
  const place = (o) => {
    const x = middle[0] - o.slot[0];
    const z = middle[1] - o.slot[1];
    const l = Math.hypot(x, z) || 1;
    return [x / l, z / l, l];
  };
  const stand = (o) => {
    const [ux, uz, l] = place(o);
    // Turned to it, but never so far that we do not see his face any more.
    // Whoever stands beside it even less: from behind him we would see neither his face nor his arm.
    const front = smooth(middle[1] - 1, middle[1] - 0.2, o.slot[1]);
    const most = mix(0.86, 0.3, front);
    o.shows = mix(0.9, 0.4, front);
    o.peeks = mix(0.95, 0.5, front);
    o.turn = o === big ? 0 : clamp(0.8 * Math.atan2(ux, uz), -most, most);
    const [d] = [o.arm === "R" ? 1 : -1];
    o.lean = bendTo(o, o.slot, o.turn, [o.slot[0] + ux * Math.min(0.62 * o.m.size, 0.42 * l), o.slot[1] + uz * Math.min(0.62 * o.m.size, 0.42 * l)], o.behind ? 0.42 : 0.34);
    const on = posed(o, o.slot, o.turn, o.lean);
    o.line = spine(o, on);
    o.head_ = headIn(o, o.slot, o.turn, o.lean);
    const s = o.soul.rig.now.shoulder;
    o.from = on([d * s[0], s[1], s[2]]);
    // The hands lie across, from the left and from the right, their thumbs behind: so each of them is one clear shape in the pile.
    const a = (o.arm === "R" ? 1 : -1) * (o === big ? 0.62 : 0.3 + 0.5 * (o.luck - 0.5));
    o.way = [o.arm === "R" ? -Math.cos(a) : Math.cos(a), 0, -Math.abs(Math.sin(a))];
    o.wrist = [middle[0] + o.way[0] * o.palm, o.on ?? 1, middle[1] + o.way[2] * o.palm];
  };
  /** How far before the pile he may stand: who is no higher than it is hides nothing of it from beside it. */
  const ahead = (o) => 0.12 + 0.45 * (1 - smooth(1.25, 1.6, o.m.tall));
  const move = (o, x, z) => {
    if (o === big) return;
    o.slot[0] += x;
    o.slot[1] += z;
    for (const q of [...o.line, o.head_, o.from]) {
      q[0] += x;
      q[2] += z;
    }
  };
  for (let round = 0; round < 72; round++) {
    if (round % 6 === 0) {
      for (const o of all) stand(o);
      yield;
    }
    for (const o of friends) {
      const [ux, uz, l] = place(o);
      // As near as his arm needs it, and never so near that the pile is in his belly.
      const far = Math.hypot(o.from[0] - o.wrist[0], o.from[1] - o.wrist[1], o.from[2] - o.wrist[2]) - mix(0.98, 1.28, smooth(middle[1] - 1.2, middle[1] - 0.2, o.slot[1])) * o.m.long;
      const free = l - 0.86 * o.m.girth(o.on) - 0.42;
      const by = o.behind ? 0.05 * (l - o.ring) : Math.min(0.3 * far, free);
      move(o, ux * by, uz * by);
      // Nobody before it: we want to see it.
      const wide = 0.9 * o.m.broad + mix(0.35, 0.86, smooth(middle[1] - 1, middle[1] - 0.3, o.slot[1]));
      if (o.slot[1] > middle[1] - 1 && Math.abs(o.slot[0]) < wide) move(o, o.side * 0.3 * (wide - Math.abs(o.slot[0])), 0);
      if (o.slot[1] > middle[1] + ahead(o)) move(o, 0, 0.4 * (middle[1] + ahead(o) - o.slot[1]));
    }
    // The smaller somebody is the further he stands to the front: behind a broad one, and his arm, one would not see him at all.
    for (const wing of wings) {
      const inner = wing.filter((o) => !o.behind);
      for (let k = 1; k < inner.length; k++) {
        const by = 0.3 * (inner[k - 1].slot[1] + 0.3 + 0.35 * (inner[k - 1].m.tall - inner[k].m.tall) - inner[k].slot[1]);
        if (by > 0) {
          move(inner[k], 0, 0.6 * by);
          move(inner[k - 1], 0, -0.4 * by);
        }
      }
    }
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const [a, b] = [all[i], all[j]];
      const c = meet(a, b, a.line, b.line, a.turn, b.turn);
      const much = (c.into - 0.1) * (a === big || b === big ? 0.8 : 0.42);
      if (much > 0) {
        move(a, -c.ux * much, -c.uz * much);
        move(b, c.ux * much, c.uz * much);
      }
      // And nobody before the face of somebody else.
      const [f, h] = a.slot[1] > b.slot[1] ? [a, b] : [b, a];
      if (f.slot[1] < h.slot[1] + 0.05) continue;
      const y = h.head_[1] - 0.2 * h.m.head.h + 0.2 * (f.slot[1] - h.slot[1]);
      let apart = f.head_[1] + 0.8 * f.m.head.h < y - 0.55 * h.m.head.h ? 0 : f.m.head.w + 0.8 * h.m.head.w - Math.abs(f.head_[0] - h.head_[0]);
      if (y < f.m.body) {
        midst(f.line, y);
        apart = Math.max(apart, f.m.girth(y) + 0.8 * h.m.head.w - Math.abs(mx - h.head_[0]));
      }
      if (apart > 0) {
        const s = (Math.sign(f.head_[0] - h.head_[0]) || 1) * apart * 0.3;
        move(f, s, 0);
        move(h, -s, 0);
      }
    }
  }
  for (const o of all) {
    stand(o);
    if (o.behind) o.holds = order.reduce((a, b) => (Math.hypot(a.slot[0] - o.slot[0], a.slot[1] - o.slot[1]) < Math.hypot(b.slot[0] - o.slot[0], b.slot[1] - o.slot[1]) ? a : b));
  }
  yield;

  // ---------------------------------------------------------- when
  const T = { calls: begins };
  for (const o of friends) {
    o.hears = T.calls + 0.04 + Math.abs(o.x) / RUNS;
    const far = Math.hypot(o.x - o.slot[0], o.slot[1] - o.z);
    G.travels(o, o.slot, o.hears + mix(0.34, 0.06, o.temper.eager) + 0.05 * o.luck + (o === late ? 0.16 : 0), undefined, { there: WAYS });
    o.far = far;
  }
  big.lands = 1;
  const quick = clamp(1.05 / Math.max(order.length - 2, 1), 0.12, 0.24);
  let last = 0;
  for (const o of order.slice(1)) {
    if (o === late) break;
    o.lands = Math.max(last + quick, o.there + 0.2, big.lands + 0.4) + (o === small ? 0.3 : 0);
    last = o.lands;
  }
  // Whoever stands behind somebody waits until that one is there: before, his hand would go after somebody who is still on his way.
  for (const o of friends) if (o.behind) o.lands = Math.max(o.there + 0.16, big.lands + 0.5, (o.holds === big ? 0 : o.holds.there) + 0.34);
  late.lands = Math.max(last, late.there, big.lands + 0.5) + waits;
  T.all = late.lands;
  T.here = Math.max(...friends.map((o) => o.there)); // from here on they stand round it
  T.look = T.all + 0.1;
  T.dip = T.look + eyes;
  const BEAT = 0.3;
  T.up = T.dip + dips * BEAT;
  // Up they go, and there they hang for a moment: everybody as high as he is, and each a little longer or shorter than the others.
  const mass = (o) => clamp((o.m.broad * o.m.broad * o.m.tall) / 3.2);
  for (const o of all) {
    o.leaps = 0.9 + 0.05 * (o.luck - 0.5) + 0.03 * o.temper.bounce;
    o.high = (mix(0.8, 0.6, mass(o)) + 0.1 * (o.luck - 0.5)) * mix(0.8, 1.1, o.temper.bounce) * mix(1, 0.72, o.temper.stiff);
  }
  // Apart as they are at home, so that there is room for all those arms.
  for (const wing of wings) for (const row of [wing.filter((o) => o.behind), wing.filter((o) => !o.behind)]) {
    let x = big.m.broad + 0.2;
    for (const o of row.sort((a, b) => (all.length > 5 ? Math.abs(a.slot[0]) - Math.abs(b.slot[0]) : Math.abs(a.x) - Math.abs(b.x)))) {
      o.apart_ = o.side * Math.max(x + 0.6 * o.m.broad, Math.abs(o.slot[0]));
      x = Math.abs(o.apart_) + 0.6 * o.m.broad + 0.12;
    }
  }
  // And where there is none they stay nearer to each other.
  const wide = (o) => Math.max(o.m.broad + 0.5, o.m.shoulder.x + 0.95 * o.m.long + 0.3); // with his arms in the air
  const out = Math.max(...friends.map((o) => Math.abs(o.apart_) + wide(o)));
  if (out > room) for (const o of friends) o.apart_ = Math.sign(o.apart_) * Math.min(Math.abs(o.apart_) * (room / out), Math.max(room - wide(o), 0.4));
  const needs = Math.max(...friends.map((o) => Math.abs(o.apart_) + wide(o))); // so far out they really go
  T.land = T.up + 0.9;
  [...friends].sort((a, b) => Math.abs(b.x) - Math.abs(a.x)).forEach((o, i) => {
    G.travels(o, o.slot, o.goes, T.up + o.leaps + 0.03 + (0.16 * i) / Math.max(friends.length - 1, 1), { there: WAYS, back: [0.5, 0.085, 0.6, 1.05] });
  });
  T.home = Math.max(...friends.map((o) => o.home));
  T.end = Math.max(T.home + 0.4, T.land + 1);
  yield* G.ways();

  // ---------------------------------------------------------- how the pile moves
  const DIPS = [0.1, 0.15, 0.27].slice(-dips);
  const down = (t) => {
    const k = Math.floor((t - T.dip) / BEAT);
    if (k < 0) return 0;
    if (k >= dips) return DIPS.at(-1) * 0.65;
    const u = (t - T.dip) / BEAT - k;
    // Down with it, and a little slower up again; the last one goes up into the air.
    return DIPS[k] * (k < dips - 1 ? Math.sin(Math.PI * u ** 0.85) ** 2 : rise(u, 0, 0.62) * (1 - 0.35 * rise(u, 0.7, 1)));
  };
  const goesUp = (t) => rise(t, T.up - 0.03, T.up + 0.27);
  /** How high the pile is, beside where it lies: every hand presses it down a little. */
  function pile(t) {
    let y = -down(t) * (1 - goesUp(t)) + 0.5 * goesUp(t);
    y += 0.16 * (Math.sin(Math.PI * clamp((t - big.lands - 0.06) / 0.22)) ** 2 + Math.sin(Math.PI * clamp((t - big.lands - 0.3) / 0.22)) ** 2);
    for (const o of order) y -= 0.1 * struck(t - o.lands, 9, 6) * (0.6 + 3 * o.paw);
    return y;
  }
  /** The middle of it, on the stage. */
  const heart = (t, y = 0.5 * (bottom + late.on)) => [middle[0], y + pile(t), middle[1]];

  /** How high he is above the floor. Quickly up, and there he hangs for a third of the time, and only then he falls. */
  const leap = (o, u) => {
    const y = 1 - Math.abs(clamp((2 * u) / o.leaps - 1, -1.4, 1.4)) ** 3;
    return o.high * (0.5 * (y + Math.hypot(y, 0.3)) - 0.0128);
  };

  // ---------------------------------------------------------- what they do
  const held = (o, t) => rise(t, o === big ? 0.45 : o.there - 0.2, o === big ? 0.8 : o.there + 0.25) * (1 - rise(t, T.up - 0.02, T.up + 0.24));
  // Whom he looks at: first across, then beside him.
  for (const o of all) {
    const from = all.filter((q) => q !== o).sort((a, b) => Math.hypot(b.slot[0] - o.slot[0], b.slot[1] - o.slot[1]) - Math.hypot(a.slot[0] - o.slot[0], a.slot[1] - o.slot[1]));
    o.sees = [from[Math.floor(rnd() * Math.min(2, from.length))], from.at(-1)];
  }
  const face = (o) => o.soul.out?.head ?? [o.slot[0], o.m.head.y, o.slot[1]];

  function together(o, t, p, me) {
    const on = held(o, t);
    const { stiff, shy, open, bounce } = o.temper;
    const d = down(t) * (1 - goesUp(t));
    p.turn += o.turn * on;
    // He is there first, and then he bends over it: as soon as his hand needs him to.
    const bends = o === big ? on : on * rise(t, o.there - 0.08, clamp(o.lands - 0.04, o.there + 0.2, o.there + 0.52));
    p.leanX += o.lean[0] * bends;
    p.leanZ += o.lean[1] * bends;
    // Bent over it, but his face stays up, and a little to us.
    p.nod += 0.62 * Math.hypot(...o.lean) * bends;
    p.yaw -= 0.34 * o.turn * on;
    // Their knees give with it: down and up, three times, and the third time deepest.
    const give = d / 0.27;
    p.squash -= (0.13 - 0.05 * stiff) * give;
    p.leanZ += 0.05 * give;
    p.nod -= 0.16 * give;
    // Each hand that lands goes through all of them a little.
    let hit = 0;
    for (const q of order) hit += struck(t - q.lands, 9, 6);
    p.squash -= 0.02 * hit * on;
    // His eyes are on the pile, on whoever comes; then they look at each other.
    const looking = span(t, T.look, T.look + 0.1, T.dip - 0.06, T.dip + 0.1);
    looks(o, p, heart(t), on * (1 - looking) * 0.8, on * (1 - looking));
    const [a, b] = o.sees;
    const second = rise(t, T.look + 0.24, T.look + 0.34);
    looks(o, p, face(a), looking * (1 - second) * on);
    looks(o, p, face(b), looking * second * on);
    const glad = Math.max(span(t, o.lands, o.lands + 0.2, T.end - 0.5, T.end - 0.12), 0);
    smile(p, 0.85 * glad);
    p.heart += 0.5 * on * rise(t, T.look, T.dip);

    // ---- and up
    const u = t - T.up;
    const lands = o.leaps;
    const up = span(u, 0.02, 0.22, lands - 0.24, lands + 0.12);
    me.at(T.up - 0.02, () => me.ripple(0.9, null, 4.4, 0.4));
    me.at(T.up + lands, () => {
      if (!o.floats) me.splash(0.75);
      me.ripple(0.3, [0, 0.1, 0.5], 4.6, 0.34);
    });
    // Long as he goes up, and flat when he lands, but only as flat as is good for him: the larger he is the more of that he does by himself.
    p.squash += 0.1 * span(u, 0, 0.12, 0.2, 0.44) + (o.floats ? 0 : 0.12 * mass(o) * bell(u - lands - 0.06, 0.08));
    // And all of them look at us, as happy as can be.
    const joy = span(u, 0.06, 0.24, lands - 0.06, lands + 0.4);
    p.open *= 1 - 0.55 * joy;
    p.bend += 1.15 * joy;
    p.cheek += 0.6 * joy;
    p.nod += 0.1 * up;
    p.headUp += 0.06 * up;
    p.leanZ -= 0.05 * up;
    p.chest += 0.06 * up;
    p.roll += 0.12 * (o.luck - 0.5) * up * (1 - stiff);
    // Each in his own way: wide open, straight as a line, or not quite so high. And his the highest and the widest.
    const sway = 0.07 * Math.sin(u * 11 + o.i) * up * (1 - stiff);
    const most = o === big ? 1 : 0;
    for (const s of SIDES) {
      const k = s === "R" ? 1 : -1;
      hold(p, s, moved("up", { x: 0.34 * open - 0.12 * stiff + 0.12 * shy + 0.1 * o.luck + 0.3 * most + sway * k, y: 0.08 * bounce - 0.4 * shy + 0.62 * most, ax: 0.3 * open + 0.2 * most, reach: 0.6 * most }), span(u, s === o.arm ? -0.16 : -0.02, s === o.arm ? 0.02 : 0.24, lands - 0.26, lands + 0.16));
      p[`${s}lift`] += (0.05 + 0.13 * most) * up;
    }
  }
  /** The hand that goes in, and the other one. */
  function puts(o, t, p, me) {
    const { stiff, open, shy } = o.temper;
    const other = o.arm === "R" ? "L" : "R";
    const from = o === big ? o.lands - 0.34 : Math.max(o.lands - (o === late ? 0.4 : o === small ? 0.34 : 0.48), o.there - 0.2);
    const free = rise(t, T.up - 0.03, T.up + 0.3);
    // It goes up over the others, and comes down on them.
    grip(o, p, o.arm, rise(t, from, o.lands - (o === late ? 0 : 0.08)) * (1 - free), t);
    o.soul.stance.arms[o.arm === "R" ? 1 : 0].grown = mix(1, o.grown, span(t, from - 0.15, o.lands, T.up + 0.2, T.up + 0.7));
    const rests = held(o, t) * (1 - rise(t, T.up - 0.06, T.up + 0.06));
    // Whoever stands behind somebody lets it hang: anywhere else it would be in his face.
    if (o === big || o.slot[1] > middle[1] - 0.7) hold(p, other, shy > 0.6 ? moved("clasp", { x: 0.1, y: 0.1 }) : open > 0.6 ? "heart" : "hips", rests);
  }
  /** From behind, on the back of whoever stands before him: over his shoulder one would see a mitten there, and no arm to it. v: how far
   *  from it he still is. */
  function onBack(o, v) {
    const { stance } = o.holds.soul;
    const { at, turn } = o.soul.stance;
    const d = o.arm === "R" ? 1 : -1;
    const y = o.holds.m.shoulder.y - 0.28 * o.holds.m.size;
    // On the side of his back where he himself stands, but always behind him: beside him it would show in the crook of his arm.
    const [nx, , nz] = unit([at[0] - stance.at[0], 0, at[2] - stance.at[2] - 1.2]);
    const off = 0.95 * o.holds.m.girth(y) * o.holds.m.depth + 0.25 * v;
    G.reach(o, o.arm, [stance.at[0] + nx * off, y + 0.15 * v, stance.at[2] + nz * off], unit([-nx, 0.2, -nz]), [0, -0.6, 0.8], [d * Math.cos(turn), -0.5, -d * Math.sin(turn)], { long: 1.3, curl: 0.3, front: true, will: o, near: isThere(o) });
  }
  const { grip } = G;
  /** How much he stands already where he will stand. */
  const isThere = (o) => (o === big ? 1 : rise(G.time, o.there - 0.3, o.there + 0.1));

  function calls(o, t, p, me) {
    // He looks who is there, left and right, and breathes in; and his hand is in the middle before anybody else has thought of it.
    p.gazeX += -0.9 * span(t, 0.02, 0.09, 0.17, 0.24) + 0.9 * span(t, 0.19, 0.27, 0.42, 0.52);
    p.yaw += -0.3 * span(t, 0.03, 0.18, 0.2, 0.36) + 0.3 * span(t, 0.23, 0.4, 0.46, 0.7);
    const breath = span(t, 0, 0.3, 0.38, 0.62);
    p.chest += 0.05 * breath;
    p.squash += 0.035 * breath - 0.09 * bell(t - 0.42, 0.09) + 0.03 * bell(t - 0.62, 0.1);
    p.leanZ -= 0.05 * breath;
    me.at(T.calls, () => me.ripple(0.9, null, 3.8, 0.42));
    // Here! Twice he pats with it on where theirs have to go.
    const pats = t - big.lands - 0.16;
    p.squash -= 0.03 * (bell(pats, 0.05) + bell(pats - 0.24, 0.05));
    // Come on: he nods at them, to either side, until they are there.
    const waits = span(t, 0.86, 1, T.look - 0.3, T.look);
    p.nod += 0.1 * Math.sin((t - 0.9) * 8.4) * waits * (1 - rise(t, 1.3, 1.6));
    for (const f of friends) {
      const eyes = span(t, f.lands - 0.42, f.lands - 0.34, f.lands + 0.02, f.lands + 0.1);
      if (o.soul.out && f.soul.out) looks(o, p, face(f), 0.7 * eyes * (1 - held(o, t) * 0.2), 0.9 * eyes);
    }
    // To the last one he nods: you too.
    p.nod -= 0.2 * bell(t - late.lands + 0.34, 0.1);
    together(o, t, p, me);
    puts(o, t, p, me);
    // High up first, where everybody sees it, and then down into the middle.
    hold(p, o.arm, moved("up", { x: 0.1, y: 0.16, z: 0.12 }), span(t, 0.1, 0.44, 0.74, 0.96));
  }
  function comes(o, t, p, me) {
    const dir = -Math.sign(o.x) || 1;
    // He has seen it, and off he goes.
    const sees = span(t, 0.36 + 0.08 * o.luck, 0.44 + 0.08 * o.luck, o.goes, o.goes + 0.2);
    p.gazeX += 0.85 * dir * sees;
    p.yaw += 0.3 * dir * span(t, 0.4, 0.7, o.there - 0.3, o.there);
    p.eyeH += 0.2 * span(t, o.hears, o.hears + 0.16, o.goes + 0.1, o.goes + 0.4);
    p.squash += 0.05 * bell(t - o.hears - 0.12, 0.08);
    smile(p, 0.8 * span(t, o.hears + 0.1, o.hears + 0.36, o.there, o.there + 0.3) * (1 - o.temper.shy));
    // Whoever comes to stand behind somebody keeps his hands out of his face.
    // To stop he leans back, or his head would swing on, right before the face of the one he comes to.
    const stops = -o.side * BRAKES * (o.floats ? 1 : 0.5) * (1 - 0.6 * o.temper.stiff) * span(t, o.there - 0.6, o.there - 0.25, o.there + 0.02, o.there + 0.36);
    p.leanX -= Math.cos(p.turn + o.turn) * stops;
    p.leanZ -= Math.sin(p.turn + o.turn) * stops;
    G.carries(o, t, p, me, true, 1 - (o.slot[1] < middle[1] - 0.7 ? 0.9 * rise(t, o.there - 0.55, o.there - 0.2) : 0));
    if (o === small) {
      // Too high. He hops for it: once in vain, and then he has it.
      const [first, then] = [o.lands - 0.52, o.lands - 0.17];
      if (o.floats) p.squash += 0.1 * bell(t - o.lands, 0.12);
      else {
        me.at(first, () => me.hop(1.9));
        me.at(then, () => me.hop(2.7));
      }
      p.squash -= 0.1 * bell(t - first + 0.04, 0.06) + 0.12 * bell(t - then + 0.04, 0.06);
      p.gazeY += 0.5 * span(t, first - 0.2, first - 0.1, o.lands, o.lands + 0.1);
      hold(p, o.arm, moved("up", { x: -0.3, z: 0.5, y: -0.25 }), span(t, first - 0.02, first + 0.14, first + 0.2, then + 0.02));
      // And stands on tiptoe, for as long as it takes. It takes a lot: everything that grows on him trembles.
      const toes = span(t, o.lands - 0.02, o.lands + 0.16, T.dip - 0.1, T.dip + 0.1);
      p.squash += (0.13 + 0.008 * Math.sin(47 * t)) * toes;
      p.roll += 0.014 * Math.sin(43 * t) * toes;
      for (let k = 0; k < TREMBLES; k++) me.at(o.lands + 0.08 + 0.075 * k, () => t < T.dip && me.loose.push("flopX", (k % 2 ? 1 : -1) * (k ? 1.5 : 0.75)));
    }
    if (o === late) {
      // Everybody but him. He looks at it, at them, draws his hand back once more; and then quickly, before he thinks better of it.
      const w = t - o.lands;
      const wavers = span(t, o.there, o.there + 0.3, o.lands - 0.24, o.lands - 0.14);
      p.leanZ -= 0.16 * wavers;
      p.squash -= 0.035 * wavers;
      p.nod -= 0.14 * wavers;
      p.cheek += 0.35 * wavers;
      p.gazeX += 0.8 * wavers * (span(w, -0.66, -0.58, -0.46, -0.4) - span(w, -0.42, -0.36, -0.26, -0.2)) * Math.sign(o.turn || 1);
      hold(p, o.arm, moved("clasp", { x: 0.12, y: 0.12 }), wavers * (1 - span(w, -0.6, -0.5, -0.42, -0.32)));
      hold(p, o.arm, moved("offer", { x: -0.2, y: 0.1, z: -0.5, reach: -0.4 }), 0.55 * span(w, -0.62, -0.48, -0.4, -0.28));
      p.squash += -0.09 * bell(w + 0.2, 0.06) + 0.06 * bell(w - 0.02, 0.08);
      shut(p, span(w, -0.12, -0.03, 0.16, 0.3));
      p.leanZ += 0.07 * bell(w, 0.12);
      if (!o.floats) me.at(o.lands - 0.17, () => me.hop(1.5));
    }
    together(o, t, p, me);
    puts(o, t, p, me);
    G.carries(o, t, p, me, false);
  }

  return {
    needs, T,
    seen: (() => {
      const out = all.reduce((b, o) => [Math.min(b[0], o.slot[0] - 0.95 * o.m.broad), Math.max(b[1], o.slot[0] + 0.95 * o.m.broad), Math.max(b[2], o.head_[1] + o.m.head.h)], [0, 0, 0]);
      // Whoever stands before the others stands lower in the picture, and the light under him lower still.
      return { left: out[0], right: out[1], high: out[2] + 0.1, low: 0.5, tilt: 0.2, deep: 0.9 };
    })(),
    near: (t) => span(t, T.calls + 0.1, Math.max(...others.map((o) => o.there), T.calls + 0.8) + 0.15, T.up - 0.1, T.home + 0.1) * (1 - 0.35 * span(t, T.up - 0.05, T.up + 0.35, T.home, T.home + 0.2)),
    out: (o, t) => (o === big ? 1 : rise(t, o.goes, o.there) * (1 - rise(t, o.leaves, o.home))),
    stands(o, t) {
      if (o === big) return [0, leap(o, t - T.up), 0];
      const [x, z] = G.walked(o, t);
      const off = rise(t, T.up, T.up + 0.56) * G.along(o, t);
      return [x + (o.apart_ - o.slot[0]) * off, G.glides(o, t) + leap(o, t - T.up), z];
    },
    loose(o, t, side) {
      const on = o === big ? span(t, 0.1, 0.4, T.land, T.land + 0.6) : span(t, o.goes - 0.05, o.goes + 0.2, o.home - 0.1, o.home + 0.3);
      // The hand he has on himself lies on his own skin.
      return side === o.arm ? on : on * (1 - held(o, t));
    },
    act: (o, t, p, me) => (o === big ? calls : comes)(o, t, p, me),
    hands(t) {
      if (t > T.up + 0.31) return;
      for (const o of all) {
        if (!o.soul.out || t < o.lands - 0.6) continue;
        const v = 1 - rise(t, o.lands - 0.2, o.lands);
        if (o.behind) {
          // Up there each of them is by himself.
          if (t < T.up - 0.04) onBack(o, v);
          continue;
        }
        const [x, y, z] = o.wrist;
        const W = [x + o.way[0] * 0.12 * v, y + pile(t) + 0.3 * v, z + o.way[2] * 0.12 * v];
        G.reach(o, o.arm, W, unit([-o.way[0], 0.04 + 0.4 * v, -o.way[2]]), [0, -1, 0], [o.way[0] * 0.35, -1, o.way[2] * 0.35], { long: 1.3, curl: 0.02, front: true, will: o, near: isThere(o) });
      }
    },
    light(o, t, s) {
      // Every hand makes it brighter, until it has to go up.
      let much = 0.5 * rise(t, big.lands - 0.1, big.lands + 0.3);
      for (const q of order) much += 0.5 * rise(t, q.lands - 0.05, q.lands + 0.15) / order.length;
      const glow = much * (0.55 + 0.45 * rise(t, T.look, T.up)) * (1 - rise(t, T.up + 0.1, T.up + 0.6));
      s.hearth = glow > 0.001 ? [middle[0], heart(t)[1], middle[1], 0.95 * glow * (o === big ? 1 : held(o, t) + goesUp(t))] : null;
      s.warm = 0.35 * glow * held(o, t);
      if (o !== big) return;
      const run = t - T.up - 0.05;
      const goes = run > 0 && run < 1.1;
      s.call = goes ? [middle[0], middle[1], 0.5 + 13 * run, 1.7 * rise(run, 0, 0.08) * (1 - rise(run, 0.4, 1.1))] : null;
      s.golden = goes ? smooth(0, 0.14, run) * (1 - smooth(0.9, 1.1, run)) : 0;
      if (goes) s.ground = Math.max(1, (Math.max(...friends.map((f) => Math.abs(f.x))) + 3.4) / 2.6);
    },
    close: (t) => 0.8 * span(t, T.here - 0.1, T.here + 0.3, T.up, T.up + 0.2),
  };
}

/** Made ready bit by bit: { go(ms), begin() } (rehearse.js). */
export const prepareHands = inSteps((people, options) => ground(people, options, handsPlot));
/** The same at once. people, options: as createHug has them (../together.js). */
export const createHands = (people, options) => prepareHands(people, options).begin();
