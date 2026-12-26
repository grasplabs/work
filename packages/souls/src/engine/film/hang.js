// How an arm hangs that does nothing. Worked out once for every body, seen from the front.
// It simply falls. From his neck over his shoulder into the arm it is one round line, as of a sleeve; from his armpit down the arm
// lies along him, just so far off that you look through between the two: a slit, narrow, and as long as that shoulder lets it be.
// Where he gets narrower again the arm does not follow him but hangs on, for it has weight. Where he gets wider and wider, as a
// bell does, it comes to lie on him.
import { clamp, mix, smooth, unit } from "./math.js";

/** How wide that slit is where it is widest, in units. */
export const GAP = 0.046;
/** From where it is widest it runs out to nothing beside his hand; the other way, up to his armpit, the bend of the arm closes it. */
const slit = (t) => (t < 1 ? (1 - Math.max(t, 0) ** 2) ** 1.2 : 0);
const [MITT, LONG] = [0.196, 0.24]; // half the width of a mitten, as it looks so far in front, and how far below his wrist it is that wide, when his hand is 1
/** And on the way there, when the arm it grows out of is `cuff` thick. He is on the side of its thumb, and with that folded in it is as wide at once. */
const mitten = (t, cuff, hand) => mix(cuff, MITT * hand, smooth(0, 0.3, t));
const POINT = 0.62; // how steeply that slit may open and still begin as a point
const EYE = 12.8; // seen from so far off, what is nearer looks further out
const N = 100; // so many heights of him are looked at
const NEAR = -0.012; // who only just touches him comes off him with every breath

/** A line of radii from shoulder to wrist: one smooth curve past all of them. */
export const along = (T, t) => {
  const n = T.length - 1;
  const x = clamp(t) * n;
  const i = Math.min(n - 1, Math.floor(x));
  const f = x - i;
  const [b, c] = [T[i], T[i + 1]];
  const p = i > 0 ? (c - T[i - 1]) / 2 : c - b;
  const q = i < n - 1 ? (T[i + 2] - b) / 2 : c - b;
  return b + f * (p + f * (3 * (c - b) - 2 * p - q + f * (2 * (b - c) + p + q)));
};

/**
 * Half his width at N heights from the top of him to the floor, as he is seen from the front. side: 1 or -1 when he is not the same on both,
 * because balls or folds stand out from his line; or else 0.
 */
function widths(surface, side) {
  const w = new Float64Array(N + 1);
  const look = (at) => {
    let a = at(0);
    for (let k = 1; k <= 60; k++) {
      const b = at(k / 60);
      const [i, j] = [a[1], b[1]].map((y) => (1 - y / surface.height) * N).sort((p, q) => p - q);
      for (let n = Math.max(0, Math.ceil(i)); n <= Math.min(N, j); n++) w[n] = Math.max(w[n], mix(a[0], b[0], clamp(((1 - n / N) * surface.height - a[1]) / (b[1] - a[1] || 1e-6))));
      a = b;
    }
  };
  if (side) for (let u = 0.13; u < 0.375; u += 0.012) look((v) => { const [x, y, z] = surface.at(side > 0 ? u : 1 - u, v); return [Math.abs(x) / (1 - z / EYE), y]; });
  else look(surface.line);
  return w;
}

const soft = (list, times) => {
  for (let k = 0; k < times; k++) list = list.map((v, i) => 0.25 * list[Math.max(0, i - 1)] + 0.5 * v + 0.25 * list[Math.min(list.length - 1, i + 1)]);
  return list;
};
const cubic = (a, b, c, d, t) => {
  const v = 1 - t;
  return v * v * v * a + 3 * v * v * t * b + 3 * v * t * t * c + t * t * t * d;
};

/**
 * That arm: `line`, so many `places` from high on his shoulder to his wrist, evenly spaced: [x, y, z, how thick, how open the
 * slit is there, x and z of his left arm]; and which way
 * his mitten points at the end of it.
 */
export function hang(build, surface, places) {
  const { arms, head, seat, body } = build;
  const { thick, hand, shoulder: [sx, sy], at: [, low, front] } = arms;
  const step = surface.height / N;
  const yOf = (i) => surface.height - i * step;
  const wrist = Math.min(N, Math.round((surface.height - low) / step));
  const from = Math.round((surface.height - sy) / step);

  // The side of him that it lies along: him, but for what an arm with weight, and a little stiff, does not follow.
  const { sweep } = body;
  const two = (body.balls || body.lobes) && !sweep ? [1, -1].map((d) => widths(surface, d)) : null; // skirts and clouds are not the same on both sides
  const his = two ? two[0].map((v, i) => Math.max(v, two[1][i])) : widths(surface, 0);
  const side = [...his];
  const above = Math.round(from * 0.5) + 1;
  for (let i = above; i <= N; i++) side[i] = Math.max(side[i], side[i - 1] - 0.14 * step);
  // Where there is less and less of him below, his arm has nothing to lie along. Then it does not go in like a stick, by as much all the way,
  // but as an arm hangs: straight down at his elbow, and the hand swings in a little again.
  const hangs = smooth(0.4, 1.6, (side[wrist] - his[wrist]) / thick[2]);
  if (hangs > 0) {
    for (let i = 0; i <= N; i++) side[i] = his[i];
    for (let i = above; i <= N; i++) side[i] = Math.max(side[i], side[i - 1] - mix(0.14, 0.38 * smooth(from + 0.25 * (wrist - from), wrist, i), hangs) * step);
  }
  const most = Math.max(...side);
  // On who is wider than he is tall, a cloud, his arm lies. And beside flat walls no slit stays one line: it is another with every
  // breath, and gone when he turns a little. There his arm leans on him.
  const cloud = smooth(0.84, 1, most / surface.height);
  const wall = smooth(2.2, 2.7, body.facets ?? 2);
  const out = mix(0.95, 0.5, cloud);
  let gap = GAP * (1 - Math.max(cloud, wall));
  const leans = 0.4 * thick[2] * wall; // enough that no strip of that wall shows between the two
  for (let i = from + 1; i <= N; i++) side[i] = Math.min(side[i], side[i - 1] + out * step);
  // Over a waist it runs like a line pulled tight, from one place where he stands out to the next.
  const over = [...side];
  const tight_ = [];
  for (let i = 0; i <= Math.min(N, wrist + 9); i++) {
    for (let n = tight_.length; n > 1 && (side[tight_[n - 1]] - side[tight_[n - 2]]) * (i - tight_[n - 2]) <= (side[i] - side[tight_[n - 2]]) * (tight_[n - 1] - tight_[n - 2]); n--) tight_.pop();
    tight_.push(i);
  }
  for (let n = 1; n < tight_.length; n++) for (let [i, j] = [tight_[n - 1], tight_[n]], k = i + 1; k < j; k++) over[k] = mix(side[i], side[j], (k - i) / (j - i));
  const S = soft(side.map((v, i) => (i > from * 0.6 ? Math.min(over[i], v + 0.45 * GAP) : v)), 18);
  // Over a skirt, which gets wider all the way down, an arm along his side would stand out like a stick. It bows over it, most of all in its
  // lower half, and the hand comes down straight beside the hem.
  const end = Math.min(N, wrist + Math.round((LONG * hand) / step)); // there his mitten touches him
  const long_ = (end - from) * step;
  const bows = 1.8 * long_ * Math.max(0, (S[end] - S[from]) / long_ - 0.45) * (1 - cloud);
  for (let i = from; i < end; i++) S[i] += bows * ((i - from) / (end - from)) ** 2 * ((end - i) / (end - from));
  const way = S.map((_, i) => {
    const [a, b] = [Math.max(0, i - 2), Math.min(N, i + 2)];
    const [x, y] = [S[b] - S[a], (a - b) * step];
    const l = Math.hypot(x, y) || 1e-9;
    return [x / l, y / l];
  });
  const far = [0];
  for (let i = 1; i <= N; i++) far.push(far[i - 1] + Math.hypot(S[i] - S[i - 1], step));
  // Its own weight draws it out: it is a little thinner than when he uses it. But his wrist is as thick as it takes for arm and mitten
  // to have one line on the outside.
  // In the air there is nobody to lie along: there it is simply a little less wide than his hand.
  const cuff = mix(clamp(MITT * hand - (S[wrist] - S[end]) / 2, thick.at(-1), MITT * hand), 0.93 * MITT * hand, hangs);
  const wide = (t) => mix(along(thick, t) * mix(0.92, 1, smooth(0.45, 0.95, t)), cuff, smooth(0.45, 1, t));
  /** A place so far off his side at a height. */
  const off = (i, d) => [S[i] - way[i][1] * d, yOf(i) + way[i][0] * d];

  // Where the line of his arm leaves him (a), and where it hangs beside him, the slit at its widest (b): of all there are the ones that
  // make the roundest shoulder and the longest slit, and one that does not begin bluntly.
  // It bends at his shoulder, and is all but straight where it comes to hang: so the slit begins as a point.
  const [FROM, TO, ROUND] = [0.36, 0.56, 2];
  const arc = (a, b, w = wide(0.45)) => {
    const p = off(a, 0);
    const q = off(b, 2 * w + gap - leans);
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    return { l, points: [p, [0, 1].map((k) => p[k] + way[a][k] * FROM * l), [0, 1].map((k) => q[k] - way[b][k] * TO * l), q] };
  };
  /** How steeply the inside of the arm comes away from his side on that line, when `rest` of the arm is still to come after it. */
  const opens = ({ l, points: [p, q, r, s] }, rest) => {
    let was = null;
    for (let i = 8; i <= 20; i++) {
      const [t, v] = [i / 20, 1 - i / 20];
      const [x, y] = [0, 1].map((j) => v * v * (q[j] - p[j]) + 2 * v * t * (r[j] - q[j]) + t * t * (s[j] - r[j]));
      const w = (2 * wide((t * l) / (l + rest))) / (Math.hypot(x, y) || 1e-9);
      const [u, h] = [cubic(p[0], q[0], r[0], s[0], t) + y * w, cubic(p[1], q[1], r[1], s[1], t) - x * w];
      const n = clamp((surface.height - h) / step, 0, N - 1);
      const m = Math.floor(n);
      const now = [(mix(S[m], S[m + 1], n - m) - u) * way[m][1], u, h];
      if (was && was[0] <= 0 && now[0] > 0) return (now[0] - was[0]) / Math.hypot(now[1] - was[1], now[2] - was[2]);
      was = now;
    }
    return POINT;
  };
  const neck = Array.from({ length: N + 1 }, (_, i) => S[i] >= 0.55 * head.w && yOf(i) <= seat[1] + 0.12 && yOf(i) >= sy - 0.05);
  /** How far that is from the best there could be. least: what another one has already: worse than that, nobody need know by how much. */
  const cost = (a, b, least) => {
    if (!neck[a] || b < a + 6 || b > wrist - 3) return Infinity;
    // Beside his neck, where he goes in, none can begin: it would show there.
    const c = off(a, -wide(0));
    let shows = 0;
    for (let i = Math.max(0, a - 20); i < a; i += 2) shows = Math.max(shows, wide(0) - Math.hypot(his[i] - c[0], yOf(i) - c[1]));
    const bow = arc(a, b);
    const { points: [p, q, r, s] } = bow;
    let [hollow, tight, level, was, x, y] = [0, 0, 2, null, p[0], p[1]];
    for (let k = 1; k <= 10; k++) {
      const [u, v] = [cubic(p[0], q[0], r[0], s[0], k / 10), cubic(p[1], q[1], r[1], s[1], k / 10)];
      const slope = Math.atan2(y - v, u - x);
      if (was !== null) {
        const turn = slope - was;
        if (turn < 0) hollow -= turn;
        else tight = Math.max(tight, turn / Math.hypot(u - x, v - y));
      }
      level = Math.min(level, slope);
      [was, x, y] = [slope, u, v];
    }
    const all = far[wrist] - far[a];
    const slit = (far[wrist] - far[b]) / Math.max(0.5, all);
    // Only who goes in there himself, as a drop does under his neck, may go in a little more.
    const bent = way[Math.min(N, a + 4)][0] * way[Math.max(0, a - 4)][1] - way[Math.min(N, a + 4)][1] * way[Math.max(0, a - 4)][0];
    const is = (hollow / mix(0.1, 0.26, smooth(-0.06, 0.06, -bent))) ** 2 + 0.9 * (Math.max(0, 0.56 - level) / 0.21) ** 2 + ROUND * Math.max(0, tight * 2.7 * thick[0] - 1) ** 2
      + 0.5 * ((c[0] - sx) ** 2 + (c[1] - sy) ** 2) + 200 * shows - 2.4 * Math.min(slit, 0.55) - 1.2 * Math.min(1, slit / 0.22);
    // And how bluntly that slit would begin. Who gets narrower at once has none there, but the air under an arm.
    return is < least && hangs < 1 ? is + 4 * (Math.max(0, opens(bow, far[wrist] - far[b]) / POINT - 1) * (1 - hangs)) ** 2 : is;
  };
  let best = { cost: Infinity, a: Math.max(1, neck.indexOf(true)), b: wrist - 3 };
  const look = (a, b) => {
    const c = cost(a, b, best.cost);
    if (c < best.cost) best = { cost: c, a, b };
  };
  for (let a = 1; a < wrist - 9; a += 4) for (let b = a + 6; b < wrist - 3; b += 4) look(a, b);
  const about = best;
  for (let a = about.a - 3; a < about.a + 4; a++) for (let b = about.b - 3; b < about.b + 4; b++) look(a, b);
  const { a, b } = best;
  const rest = far[wrist] - far[b];
  // How thick it is there depends on how far down the arm that is.
  let bow = arc(a, b);
  for (let k = 0; k < 2; k++) bow = arc(a, b, wide(bow.l / (bow.l + rest)));
  // Where the inside of his arm comes away from him, how steeply? The steeper, the more bluntly his slit begins; and the narrower that is, the
  // less steep. So it is only as wide as still makes a point.
  gap *= clamp((POINT / opens(bow, rest)) ** 2, 0.5, 1);
  bow = arc(a, b, wide(bow.l / (bow.l + rest)));
  const { l, points: [p, q, r, s] } = bow;

  // The middle of the arm: as far inside that round line as it is thick, and from there on beside him, so far off as the slit is open.
  // It runs out where his mitten, which is wider than his wrist, touches him.
  const all = l + rest;
  // How open that slit is, by how high it is. Beside who gets narrower down there it cannot run out: it would be a thread, and then open again.
  // There it stays a strip, and is the air under his arm in the end.
  const less = S[end] - his[end];
  const strip = less > 0.008 && Math.max(cloud, wall) < 0.3 ? mix(0.82, 1.15, smooth(0.02, 0.045, less)) * GAP : 0;
  const open = far.map((d, i) => {
    const t = (d - far[b]) / (far[end] - far[b]);
    return strip ? Math.max(slit(t), (strip * smooth(0, 0.6, t) + leans - Math.max(0, S[i] - his[i])) / gap) : slit(t);
  });
  const line = [];
  for (let k = 0; k < 20; k++) {
    const t = k / 20;
    const v = 1 - t;
    const [x, y] = [0, 1].map((j) => v * v * (q[j] - p[j]) + 2 * v * t * (r[j] - q[j]) + t * t * (s[j] - r[j]));
    const d = wide((t * l) / all) / (Math.hypot(x, y) || 1e-9);
    line.push([cubic(p[0], q[0], r[0], s[0], t) + y * d, cubic(p[1], q[1], r[1], s[1], t) - x * d]);
  }
  for (let i = b; i <= wrist; i++) line.push(off(i, wide((l + far[i] - far[b]) / all) + gap * open[i] - leans));
  // And on to the end of his mitten: so that his wrist is a place on that line, and no corner in it.
  const cut = line.length - 1;
  for (let i = wrist + 1; i <= end; i++) line.push(off(i, mitten((i - wrist) / (end - wrist), cuff, hand) + gap * open[i] - leans));
  const run = [0];
  for (let i = 1; i < line.length; i++) run.push(run[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const FINE = 4;
  const last = (places - 1) * FINE;
  const pace = run[cut] / last;
  const tip = last + Math.max(1, Math.round((run.at(-1) - run[cut]) / pace));
  const even = Array.from({ length: tip + 1 }, (_, k) => {
    const d = Math.min(k * pace, run.at(-1));
    let i = 0;
    while (i < line.length - 2 && run[i + 1] < d) i++;
    const f = clamp((d - run[i]) / Math.max(run[i + 1] - run[i], 1e-9));
    return [mix(line[i][0], line[i + 1][0], f), mix(line[i][1], line[i + 1][1], f)];
  });
  /** Smoother, and both ends stay where they are. */
  const even_ = (list, times) => {
    for (let k = 0; k < times; k++) for (let i = 1, was = list[0]; i < list.length - 1; i++) [was, list[i]] = [list[i], 0.25 * was + 0.5 * list[i] + 0.25 * list[i + 1]];
  };
  const [X, Y] = [0, 1].map((k) => even.map((v) => v[k]));
  // A short thick arm bends as evenly as a long thin one, or it would look like a sausage somebody has broken.
  const times = Math.round(14 * Math.max(1, thick[2] / run[cut] / 0.13) ** 3);
  even_(X, times);
  even_(Y, times);
  const free = l / all;
  const w_ = (k) => (k <= last ? wide(k / last) : mitten((k - last) / (tip - last), cuff, hand));

  // Who trails off to one side is not in the middle of himself down there. So each of his arms lies there as it has to: d is 1 for his right
  // one, and -1 for his left one, which is a mirror of it for everybody else.
  const trail = (y) => (sweep ? clamp(1 - y / surface.height) ** (sweep[2] ?? 2) : 0);
  const at = (list, y) => {
    const i = clamp((surface.height - y) / step, 0, N);
    return mix(list[Math.floor(i)], list[Math.ceil(i)], i % 1);
  };
  const lay = (d) => {
    const own = two ? two[d > 0 ? 0 : 1] : his;
    const [aside, back] = sweep ? [sweep[0] * d, sweep[1]] : [0, 0]; // so far he trails off, the way this arm is and to the back
    // A tail takes his arm along a little: so it stays beside him, and only his hand lies before it.
    const x = X.map((v, k) => v + (sweep ? 0.1 * Math.tanh(Math.max(0, aside * trail(Y[k])) / 0.1) * smooth(0.3 * free * last, free * last, k) : 0));
    // Between the two there is a slit worth the name or none at all. Where he comes near his arm again, or is made of balls, scraps of one
    // would be left: there his arm leans on him.
    const air = x.map((v, k) => {
      const [i, j] = [Math.max(0, k - 1), Math.min(tip, k + 1)];
      const [ux, uy] = [x[j] - x[i], Y[j] - Y[i]];
      const long = Math.hypot(ux, uy) || 1e-9;
      const y = Y[k] - (ux / long) * w_(k);
      return k < 0.5 * free * last ? -1 : v + (uy / long) * w_(k) - at(own, y) - aside * trail(y);
    });
    // It ends where his hand touches him. Where he is not as wide on this side as on the other, or his tail comes near his hand, his forearm
    // comes in, as far as it takes for the two to touch somewhere. But where there is less and less of him down there, it runs out into the air.
    // The further that is, the higher up on his arm it begins.
    let begins = 0.8;
    const lower = (k) => smooth(begins * free * last, tip, k);
    const here = two ? clamp(at(his, Y[tip]) - at(own, Y[tip]), 0, Math.max(0, air[tip])) : 0;
    let comes = 0;
    if (air[tip] > (two ? 0 : 0.0021)) for (let q = 0; q < 2; q++) {
      comes = 1;
      for (let k = 0; k <= tip; k++) if (lower(k) > 0.05) comes = Math.min(comes, Math.max(0, (air[k] + (two ? 0.014 : 0.004)) / lower(k)));
      if (comes > here + 0.5 * thick[2] || (strip && !(sweep && air[tip] < 0.35 * thick[2]))) comes = here;
      if (!q) begins = mix(0.8, 0.4, smooth(0.03, 0.09, comes));
    }
    if (comes > 0) for (let k = 0; k <= tip; k++) {
      x[k] -= comes * lower(k);
      air[k] -= comes * lower(k);
    }
    const lean = new Float64Array(tip + 1);
    for (let k = 0; k <= tip; k++) {
      if (air[k] <= NEAR) continue;
      let [j, most_] = [k, 0];
      while (j <= tip && air[j] > NEAR) most_ = Math.max(most_, air[j++]);
      if (j <= tip && ((j - k) * pace < 0.32 * run[cut] || most_ < Math.max(0.6 * gap, 0.4 * GAP))) for (let i = k; i < j; i++) lean[i] = Math.max(0, air[i] + 0.1 * thick[2]);
      k = j;
    }
    if (lean.some((v) => v > 0)) {
      // All of it goes in evenly, and no place less than it has to.
      const must = [...lean];
      for (let q = 0; q < 60; q++) for (let i = 1, was = lean[0]; i <= tip; i++) [was, lean[i]] = [lean[i], Math.max(must[i], 0.25 * was + 0.5 * lean[i] + 0.25 * lean[Math.min(tip, i + 1)])];
      for (let k = 0; k <= tip; k++) x[k] -= lean[k];
      even_(x, 14);
    }
    /** How far before him an arm as thick as `w` has to be at a place, or it would go into him. */
    const before = (u, y, w) => {
      const k = trail(y);
      const out = at(own, y) + 0.85 * w;
      return Math.max(0, back * k + (out * body.depth + 0.85 * w * (1 - body.depth)) * Math.sqrt(Math.max(0, 1 - ((u - aside * k) / out) ** 2)));
    };
    // It hangs a little to the front, as arms do. Where he is in its way it lies on him. And it comes forward evenly: a place before it has
    // to, so that it does so in time.
    const must = Array.from({ length: places }, (_, n) => Math.hypot(mix(0.04, Math.min(front, 0.24), smooth(0, 1, n / (places - 1))), before(x[n * FINE], Y[n * FINE], wide(n / (places - 1))) * smooth(0.4 * free, 1.2 * free, n / (places - 1))));
    const z = must.map((v, i) => Math.max(v, must[Math.min(i + 1, places - 1)]));
    even_(z, 8);
    // Over a tail his mitten lies before that, from his wrist to its tip. A wrist turns only so far to the front: what that is not enough
    // for, all of his forearm gives.
    const [long, r] = [LONG * hand, MITT * hand];
    let out_ = 0.03;
    if (sweep) {
      const more = Math.max(0, ...[0, 0.35, 0.7, 1.1].map((k) => before(mix(x[last], x[tip], k), mix(Y[last], Y[tip], k), r) + 0.12 * r - k * 0.5 * long - z.at(-1)));
      z.forEach((_, i) => (z[i] += more * smooth(0.25, 1, i / (places - 1))));
      out_ = clamp(before(x[tip], Y[tip], r) + 0.12 * r - z.at(-1), 0.03, 0.5 * long);
    }
    // What is nearer looks further out.
    const seen = z.map((v, n) => x[n * FINE] / (1 + v / EYE));
    return { x: seen, z, point: unit([x[tip] / (1 + z.at(-1) / EYE) - seen.at(-1), Y[tip] - Y[last], out_]) };
  };
  const right = lay(1);
  const left = two || sweep ? lay(-1) : right;
  const arm = Array.from({ length: places }, (_, n) => {
    const t = n / (places - 1);
    const d = far[b] + t * all - l;
    let i = 0;
    while (i < N - 1 && far[i + 1] < d) i++;
    const opens_ = mix(open[i], open[i + 1], clamp((d - far[i]) / (far[i + 1] - far[i])));
    return [right.x[n], Y[n * FINE], right.z[n], wide(t), opens_ * smooth(l - 0.35, l, t * all) * (gap / GAP), left.x[n], left.z[n]];
  });
  return { line: arm, points: [...right.point, ...left.point] };
}
