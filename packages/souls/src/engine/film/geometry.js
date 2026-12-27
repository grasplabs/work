// The clay itself: grids over the surfaces, the hand, and one quill. Made once, moved by the graphics card.
import { loom, mitten, thin } from "./core.js";
import { clamp, dot, len, mad, mix, smooth, sub, unit } from "./math.js";
import { RING, SIDE } from "./shapes.js";

/** The numbers a skin is worked out from, and the skin itself. Kept: the next one is written over it. */
const room = { rings: new Float64Array(0), sides: new Float64Array(0), data: new Float32Array(0) };
const least = (list, n) => (list.length < n ? new list.constructor(n) : list);
/**
 * All places of a grid, ring after ring: where it is, which way is out, and which way is round him. Both ways follow from the
 * places next to each one. The same is written down in core/skin.c, and is done there wherever that can be had: what is changed
 * here has to be changed there.
 */
function weave(surface, nu, nv) {
  const { rings, sides } = room;
  const data = (room.data = least(room.data, (nu + 1) * (nv + 1) * 9));
  // Only three rings are needed at a time: the one under it, itself, and the one over it. The last place of a ring stands once
  // more before its first and the first after its last, so that everybody has a neighbour.
  const kept = [0, 1, 2].map(() => new Float64Array((nu + 2) * 3));
  const inside = kept.map((ring) => ring.subarray(3));
  let o = 0;
  for (let j = 0; j <= nv; j++) {
    // The ring over this one, and before the first of all that one itself.
    for (let k = j ? j + 1 : 0; k <= j + 1 && k <= nv; k++) {
      const ring = kept[k % 3];
      surface.lay(rings, k, sides, nu, inside[k % 3]);
      for (let i = 0; i < 3; i++) {
        ring[i] = ring[nu * 3 + i];
        ring[(nu + 1) * 3 + i] = ring[3 + i];
      }
    }
    // At its two ends all of a ring is one point: there it goes by the ring next to it.
    const own = kept[j % 3];
    const here = kept[clamp(j, 1, nv - 1) % 3];
    const over = kept[Math.min(nv, j + 1) % 3];
    const under = kept[Math.max(0, j - 1) % 3];
    const first = o;
    for (let i = 3; i <= nu * 3; i += 3) {
      const ux = here[i + 3] - here[i - 3], uy = here[i + 4] - here[i - 2], uz = here[i + 5] - here[i - 1];
      const vx = over[i] - under[i], vy = over[i + 1] - under[i + 1], vz = over[i + 2] - under[i + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      const a = 1 / (Math.sqrt(x * x + y * y + z * z) || 1e-12);
      const b = 1 / (Math.sqrt(ux * ux + uy * uy + uz * uz) || 1e-12);
      data[o] = own[i];
      data[o + 1] = own[i + 1];
      data[o + 2] = own[i + 2];
      data[o + 3] = x * a;
      data[o + 4] = y * a;
      data[o + 5] = z * a;
      data[o + 6] = ux * b;
      data[o + 7] = uy * b;
      data[o + 8] = uz * b;
      o += 9;
    }
    // The last place of a ring is the first again.
    for (let i = 0; i < 9; i++) data[o++] = data[first + i];
  }
  return data.subarray(0, o);
}
// A graphics card works a place out once more for each triangle that asks for it when it has forgotten it, and it only remembers the last
// dozen or two. Ring after ring, all round him, every place was worked out twice. So a grid goes up in strips, so many places wide.
const STRIP = 6;
const meshes = new Map();
/** Which three places make a triangle. It is the same for all grids of a size, so it is worked out once. */
function mesh(nu, nv, c) {
  const key = `${nu} ${nv}`;
  if (!meshes.has(key)) meshes.set(key, c?.mesh() ?? triangles(nu, nv));
  return meshes.get(key);
}
function triangles(nu, nv) {
  const index = new Uint16Array(6 * nu * (nv - 1));
  let o = 0;
  for (let from = 0; from < nu; from += STRIP) for (let j = 0; j < nv; j++) {
    for (let i = from; i < Math.min(nu, from + STRIP); i++) {
      const a = j * (nu + 1) + i;
      const b = a + nu + 1;
      if (j > 0) {
        index[o++] = a;
        index[o++] = a + 1;
        index[o++] = b + 1;
      }
      if (j < nv - 1) {
        index[o++] = a;
        index[o++] = b + 1;
        index[o++] = b;
      }
    }
  }
  return index;
}
/**
 * A closed grid over a surface (shapes.js) that is a point at both ends. `data` is only lent: the next grid is written over it.
 * `index` is the same one for all of this size.
 */
export function grid(surface, nu, nv) {
  const { plan } = surface;
  const c = loom(nu, nv, plan);
  if (!c) {
    room.rings = least(room.rings, (nv + 1) * RING);
    room.sides = least(room.sides, nu * SIDE);
  }
  const { rings, sides } = c ?? room;
  for (let j = 0; j <= nv; j++) plan.ring(j / nv, rings, j * RING);
  for (let i = 0; i < nu; i++) plan.side(i / nu, sides, i * SIDE);
  const index = mesh(nu, nv, c); // before his skin: it is worked out in the same place
  return { data: c ? c.weave(plan) : weave(surface, nu, nv), stride: 9, index };
}

/**
 * The same skin with only every `k`-th place of it, both ways (`data` is a `grid` of nu by nv). For whoever is small: more triangles than
 * pixels cost a graphics card most of all, and nobody can see them. A line between two places of him that lie further
 * apart runs a little deeper in him, so he would get thinner. So each place that stays is moved out as far as that is on the average.
 * In C where that can be had (core/skin.c), and only lent then, like the grid itself.
 */
export function thinned(data, nu, nv, k) {
  const wide = nu / k;
  const high = Math.ceil(nv / k);
  const made = thin(data, nu, nv, k);
  if (made) return { data: made, stride: 9, index: mesh(wide, high) };
  const out = new Float32Array((wide + 1) * (high + 1) * 9);
  const row = (nu + 1) * 9;
  let q = 0;
  for (let r = 0; r <= high; r++) {
    const j = Math.min(nv, r * k);
    const first = q;
    for (let i = 0; i < nu; i += k) {
      const o = j * row + i * 9;
      const nx = data[o + 3], ny = data[o + 4], nz = data[o + 5];
      const own = data[o] * nx + data[o + 1] * ny + data[o + 2] * nz;
      let more = 0;
      // To each of the four next places that stay: how far those between lie outside of the straight line to it.
      for (let way = 0; way < 4 && j > 0 && j < nv; way++) {
        const n = way === 2 ? Math.min(nv, j + k) - j : k;
        let sum = 0;
        for (let m = 1; m <= n; m++) {
          const p = way === 0 ? j * row + ((i + m) % nu) * 9 : way === 1 ? j * row + ((i + nu - m) % nu) * 9 : way === 2 ? o + m * row : o - m * row;
          const at = data[p] * nx + data[p + 1] * ny + data[p + 2] * nz - own;
          sum += m < n ? at : (at * (1 - n)) / 2;
        }
        more += sum / n;
      }
      more /= 2;
      out[q] = data[o] + nx * more;
      out[q + 1] = data[o + 1] + ny * more;
      out[q + 2] = data[o + 2] + nz * more;
      for (let n = 3; n < 9; n++) out[q + n] = data[o + n];
      q += 9;
    }
    for (let n = 0; n < 9; n++) out[q++] = out[first + n];
    // At his two ends all of a ring is one point, and goes out as one: the tip of a tail is where a line falls shortest.
    if (j === 0 || j === nv) {
      const step = j ? -row : row;
      const n = j ? j - (r - 1) * k : k;
      let nx = 0, ny = 0, nz = 0, more = 0;
      for (let i = 0; i < nu; i += k) {
        const o = j * row + i * 9;
        nx += data[o + 3];
        ny += data[o + 4];
        nz += data[o + 5];
      }
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= l;
      ny /= l;
      nz /= l;
      for (let i = 0; i < nu; i += k) {
        const o = j * row + i * 9;
        for (let m = 1; m <= n; m++) {
          const p = o + m * step;
          const at = (data[p] - data[o]) * nx + (data[p + 1] - data[o + 1]) * ny + (data[p + 2] - data[o + 2]) * nz;
          more += (m < n ? at : (at * (1 - n)) / 2) / n / wide;
        }
      }
      for (let o = first; o < q; o += 9) {
        out[o] += nx * more;
        out[o + 1] += ny * more;
        out[o + 2] += nz * more;
      }
    }
  }
  return { data: out, stride: 9, index: mesh(wide, high) };
}

/**
 * An arm at rest is only numbers: how far along (0 to 1), which way round, and the round ends. like: as thick as one with so many places
 * round it, though it has fewer (`thinned` says why).
 */
export function tube(nu, nv, cap = 5, like = nu) {
  const data = [];
  const flat = (n) => Math.sqrt(Math.sin((2 * Math.PI) / n) / ((2 * Math.PI) / n));
  const r = flat(like) / flat(nu);
  const index = [];
  const rows = [];
  for (let j = cap; j > 0; j--) rows.push([0, -(j / cap)]);
  for (let j = 0; j <= nv; j++) rows.push([j / nv, 0]);
  for (let j = 1; j <= cap; j++) rows.push([1, j / cap]);
  for (const [t, e] of rows) {
    for (let i = 0; i <= nu; i++) {
      const a = (i / nu) * Math.PI * 2;
      data.push(t, r * Math.cos(a), r * Math.sin(a), e);
    }
  }
  for (let from = 0; from < nu; from += STRIP) for (let j = 0; j < rows.length - 1; j++) {
    for (let i = from; i < Math.min(nu, from + STRIP); i++) {
      const a = j * (nu + 1) + i;
      const b = a + nu + 1;
      index.push(a, a + 1, b + 1, a, b + 1, b);
    }
  }
  return { data: new Float32Array(data), stride: 4, index: new Uint16Array(index) };
}

// ---------------------------------------------------------------- the hand
// Its own small space: the wrist at nought, y towards the fingertips, x to the thumb, z out of the palm.
// Not a human hand: a soft mitt, one broad round paddle and a thumb. The end of his arm and the paddle are one skin round one
// line, so the hand comes out of his arm without an edge and bends as a whole.
const smin = (a, b, k) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};
/** How far a place is from a cone with round ends, and how far along it that is. */
const cone = (p, a, b, r, q) => {
  const d = sub(b, a);
  const w = sub(p, a);
  const h = clamp(dot(w, d) / Math.max(dot(d, d), 1e-9));
  return [len([w[0] - d[0] * h, w[1] - d[1] * h, w[2] - d[2] * h]) - mix(r, q, h), h];
};
/**
 * The paddle. long: from his wrist to where it begins to round off. wide, thick: half of what it measures across, as one curve
 * from his wrist (0) to there (1): a + b u + c u2 + d u3. There b + 2 c + 3 d is nought, or a line would run across his hand. round, blunt: how long that rounding is, for
 * its width, and how little by little it begins (1 at once, as a ball). hold: over how much of it it goes over from an arm into a hand.
 */
export const PADDLE = { long: 0.24, wide: [0.141, 0.0816, -0.0164, -0.0163], thick: [0.138, 0.0044, -0.0175, 0.0102], round: 1.24, blunt: 1.32, hold: 0.21, wrist: 0.142 };
/** Closed it is a soft ball and not a bar: so much wider and thicker, and so much shorter its rounding. */
export const BALL = [0.014, 0.066, 0.22];
/** How far back along his arm the hand's own skin goes, and how much thicker the arm gets on the way. */
export const SLEEVE = { long: 0.24, more: 0.2 };
// The thumb: root, first length, second length, how thick, how far it leans out at rest.
export const THUMB = { root: [0.084, 0.01, 0.02], l: [0.155, 0.118], r: [0.094, 0.089, 0.083], out: 0.88 };
/** How softly the thumb runs over into the rest of his hand, unless a pose says otherwise; and how much less at its tip, which is free. */
export const WEB = 0.12;
export const FREE = 0.7;
export const BENT = [0, 0.4, 0.85, 1]; // how much of the bend each piece on the way to the tip has
export const FAR = [0.08, 0.06, 0.056, 0.044]; // and how long it is
/** A mitt bends, but it never folds: however much is asked, it comes no further than this. */
const most = (a) => a / Math.sqrt(1 + (a / 1.5) ** 2);
/**
 * Where a hand is that bends like this: [[fold, fold of the tip, how far out], [thumb to a side, its fold, that of its end, how far out]].
 * tip, way: where the paddle ends and which way it goes there, up and out of the palm. long: how long it is. thumb: its three joints.
 */
export function joints([[curl, end, grown = 1], [side, fold, tip, long = 1]]) {
  let [y, z, all] = [FAR[0], 0, FAR[0]];
  for (let i = 1; i < 4; i++) {
    const a = most(BENT[i] * curl + Math.max(0, BENT[i] * 2 - 1) * end);
    const l = FAR[i] * grown;
    y += Math.cos(a) * l;
    z += Math.sin(a) * l;
    all += l;
  }
  const a = most(curl + end);
  // The thumb folds across the palm.
  const go = (o, c) => unit([Math.sin(o) * Math.cos(c), Math.cos(o) * Math.cos(c * 0.35), Math.sin(c) * 0.9 + 0.12]);
  const o = THUMB.out * mix(0.55, 1, long) + side;
  const one = go(o, fold);
  const two = go(o * 0.8, fold + tip);
  // Drawn in, its root goes in with it, or it would be a knob beside his wrist.
  const root = [THUMB.root[0] * mix(0.5, 1, smooth(0.45, 0.72, long)), THUMB.root[1], THUMB.root[2]];
  const m = root.map((v, k) => v + one[k] * THUMB.l[0] * long);
  return { tip: [y, z], way: [Math.cos(a), Math.sin(a)], long: all, thumb: [root, m, m.map((v, k) => v + two[k] * THUMB.l[1] * long)] };
}
export const OPEN = [[0, 0], [0, 0.06, 0.05]];
/** How the hand's own skin lies when it is stretched out: half its width and its thickness at a place along it. */
const girth = (s) => {
  if (s < 0) return [1, 1].map(() => PADDLE.wrist * (1 - (s / SLEEVE.long) * SLEEVE.more));
  const u = Math.min(s / PADDLE.long, 1);
  const q = Math.max(1 - s / PADDLE.hold, 0);
  // At his wrist it goes on as his arm came.
  return [PADDLE.wide, PADDLE.thick].map(([a, b, c, d]) => a + u * (b + u * (c + u * d)) + (PADDLE.wrist - a) * q ** 3 * (q * (6 * q - 15) + 10) - ((PADDLE.wrist * SLEEVE.more) / SLEEVE.long + b / PADDLE.long) * s * q ** 3);
};
/** How far a place is from that skin without a thumb, from the thumb, and how softly the two run into each other there. */
const parts = ([x, y, z], [a, b, c]) => {
  const s = Math.min(y, PADDLE.long);
  const [w, t] = girth(s);
  const r = [w, w * PADDLE.round, t];
  const over = Math.max(y - s, 0) / r[1];
  const g = [x / r[0], over ** PADDLE.blunt, z / r[2]];
  const k = len(g);
  const [one, i] = cone([x, y, z], a, b, THUMB.r[0], THUMB.r[1]);
  const [two, j] = cone([x, y, z], b, c, THUMB.r[1], THUMB.r[2]);
  return [(k * (k - 1)) / Math.max(Math.hypot(g[0] / r[0], (PADDLE.blunt * over ** (2 * PADDLE.blunt - 1)) / r[1], g[2] / r[2]), 1e-5), smin(one, two, 0.03), WEB * (1 - FREE * smooth(1, 2, i + j))];
};
const handDistance = (p, thumb) => smin(...parts(p, thumb));

/**
 * The same triangles in an order in which a graphics card forgets few places before they are asked for again (STRIP says why). For a skin
 * that is no grid: from one place all round it, then on to one of those next to it that is still remembered (Tipsify, Sander et al. 2007).
 * It is in core/hand.c as well.
 */
function nearby(index, many, kept = 16) {
  const left = new Uint16Array(many); // how many triangles of each place are still to come
  for (const v of index) left[v]++;
  const start = new Uint32Array(many + 1);
  for (let v = 0; v < many; v++) start[v + 1] = start[v] + left[v];
  const next = start.slice(0, many);
  const mine = new Uint32Array(index.length); // the triangles of each place
  for (let i = 0; i < index.length; i++) mine[next[index[i]]++] = Math.floor(i / 3);
  const seen = new Int32Array(many); // when each was worked out last
  const done = new Uint8Array(index.length / 3);
  const out = new index.constructor(index.length);
  const before = []; // where to go on when it comes to a dead end
  let [o, time, first] = [0, kept + 1, 0];
  for (let v = 0; v >= 0; ) {
    const from = o;
    for (let a = start[v]; a < start[v + 1]; a++) {
      const t = mine[a];
      if (done[t]) continue;
      done[t] = 1;
      for (let c = 0; c < 3; c++) {
        const w = index[t * 3 + c];
        out[o++] = w;
        before.push(w);
        left[w]--;
        if (time - seen[w] > kept) seen[w] = time++;
      }
    }
    v = -1;
    let best = -1;
    for (let i = from; i < o; i++) {
      const w = out[i];
      if (!left[w]) continue;
      const age = time - seen[w];
      const good = age + 2 * left[w] <= kept ? age : 0; // the one that would be forgotten first, if it lasts until it is done
      if (good > best) [best, v] = [good, w];
    }
    while (v < 0 && before.length) {
      const w = before.pop();
      if (left[w]) v = w;
    }
    for (; v < 0 && first < many; first++) if (left[first]) v = first;
  }
  return out;
}

/**
 * The hand's skin stretched out, found on a lattice (surface nets). Each place of it: where it is in shares of how wide and thick the hand is
 * there; how much it belongs to his thumb, and how far along that; and where it is.
 */
export function hand(n = 31) {
  const { thumb } = joints(OPEN);
  const lo = [-0.3, -SLEEVE.long, -0.24];
  const hi = [0.44, 0.54, 0.24];
  // In C, where that can be had, it is there twenty times as soon (core/hand.c). What stands here is the original, and does the same.
  const made = mitten([
    PADDLE.long, ...PADDLE.wide, ...PADDLE.thick, PADDLE.round, PADDLE.blunt, PADDLE.hold, PADDLE.wrist, SLEEVE.long, SLEEVE.more, ...thumb.flat(), ...THUMB.r, WEB, FREE, ...lo, ...hi,
  ], n);
  if (made) return { ...made, stride: 8, layout: [3, 2, 3], rest: thumb };
  const size = [0, 1, 2].map((k) => hi[k] - lo[k]);
  const step = Math.max(...size) / n;
  const N = size.map((s) => Math.ceil(s / step) + 1);
  const [across, layer] = [N[0], N[0] * N[1]];
  const place = (o) => [o % across, Math.floor(o / across) % N[1], Math.floor(o / layer)];
  const value = new Float32Array(layer * N[2]).fill(NaN);
  /** How far this place of the lattice is from his skin. Only those next to it are ever asked for. */
  const at = (o) => {
    if (Number.isNaN(value[o])) value[o] = handDistance(place(o).map((v, k) => lo[k] + v * step), thumb);
    return value[o];
  };
  // From the middle of his palm straight on until his skin is there, and from that place all the way round over it.
  let first = [0, 0.1, 0].reduce((o, v, k) => o + Math.round((v - lo[k]) / step) * [1, across, layer][k], 0);
  while (at(first + layer) < 0) first += layer;
  const corner = Array.from({ length: 8 }, (_, c) => [c & 1, (c >> 1) & 1, c >> 2]);
  const go = corner.map(([a, b, c]) => a + across * b + layer * c);
  const seen = new Uint8Array(value.length);
  const cells = [];
  const open = [first];
  seen[first] = 1;
  while (open.length) {
    const o = open.pop();
    let inside = 0;
    for (const c of go) if (at(o + c) < 0) inside++;
    if (inside === 0 || inside === 8) continue;
    cells.push(o);
    place(o).forEach((v, k) => {
      for (const next of [v > 0 && o - [1, across, layer][k], v < N[k] - 2 && o + [1, across, layer][k]]) if (next !== false && !seen[next]) {
        seen[next] = 1;
        open.push(next);
      }
    });
  }
  cells.sort((a, b) => a - b);
  const cell = new Int32Array(value.length).fill(-1);
  const points = [];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  for (const o of cells) {
    const s = [0, 0, 0];
    let m = 0;
    for (const [a, b] of edges) {
      const v = value[o + go[a]];
      const w = value[o + go[b]];
      if (v < 0 === w < 0) continue;
      const t = v / (v - w);
      for (let q = 0; q < 3; q++) s[q] += mix(corner[a][q], corner[b][q], t);
      m++;
    }
    cell[o] = points.length;
    points.push(place(o).map((v, k) => lo[k] + (v + s[k] / m) * step));
  }
  const index = [];
  const quad = (a, b, c, d, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) index.push(a, c, b, a, d, c);
    else index.push(a, b, c, a, c, d);
  };
  for (const o of cells) {
    if (place(o).includes(0)) continue;
    const v = value[o] < 0;
    if (v !== value[o + 1] < 0) quad(cell[o - across - layer], cell[o - layer], cell[o], cell[o - across], !v);
    if (v !== value[o + across] < 0) quad(cell[o - 1 - layer], cell[o - 1], cell[o], cell[o - layer], !v);
    if (v !== value[o + layer] < 0) quad(cell[o - 1 - across], cell[o - across], cell[o], cell[o - 1], !v);
  }
  const data = [];
  for (const q of points) {
    // The lattice only comes near it: onto the skin itself. After two steps nobody could say how far it still is.
    let p = q;
    for (let i = 0; i < 2; i++) {
      const e = 1e-4;
      const d = handDistance(p, thumb);
      const g = [0, 1, 2].map((k) => (handDistance(p.map((v, j) => (j === k ? v + e : v)), thumb) - d) / e);
      p = mad(p, g, -d / Math.max(dot(g, g), 0.3));
    }
    const [paddle, own] = parts(p, thumb);
    const s = Math.min(p[1], PADDLE.long);
    const [w, t] = girth(s);
    const along = sub(thumb[1], thumb[0]);
    const h = dot(sub(p, thumb[0]), along) / dot(along, along);
    data.push(p[0] / w, p[1] > s ? s + (p[1] - s) / (w * PADDLE.round) : s, p[2] / t, smooth(-0.05, 0.05, paddle - own), smooth(0.6, 1.4, h), ...p);
  }
  return { data: new Float32Array(data), stride: 8, layout: [3, 2, 3], index: nearby(new Uint16Array(index), points.length), rest: thumb };
}

/** What grows on a head: how far up it (0 to 1) and which way round. */
export function stalk(nu = 22, nv = 30) {
  const data = [];
  const index = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) data.push((1 - Math.cos((j / nv) * Math.PI)) / 2, (i / nu) * Math.PI * 2);
  for (let from = 0; from < nu; from += STRIP) for (let j = 0; j < nv; j++)
    for (let i = from; i < Math.min(nu, from + STRIP); i++) {
      const a = j * (nu + 1) + i;
      const b = a + nu + 1;
      index.push(a, b + 1, a + 1, a, b, b + 1);
    }
  return { data: new Float32Array(data), stride: 2, index: new Uint16Array(index) };
}
