// The working state. While he works only his head is there: his body has been drawn up into it. It is not a loop but
// somebody thinking: a repertoire of short acts with rests in between, some that only he does. On a real wait he melts
// into three drops of light and comes back.
// An act says what and when. The weight is made here, as everywhere in him: his eyes go first, then his head, then its
// weight, and what is loose (what grows on his head, the light inside him) always comes after.
import { along, between, hex, toLab, toLight } from "./colour.js";
import { framing, painted, skin as usual } from "./look.js";
import { TAU, camera, clamp, drift, ease, mix, random, smooth, unit, written } from "./math.js";
import { createPainter } from "./paint.js";
import { lights, paces } from "./poses.js";
import { CROWN, HEAD_LAMPS, LAMPS, SIZE, slots } from "./shaders.js";
import { builds, formOf } from "./shapes.js";
import { createSoul } from "./soul.js";

// ---------------------------------------------------------------- one head
const ROOM = 2.5; // how many heads wide the picture is, so that he can hop and roll in it
const TURNS = 180; // his outline is known at this many angles

/**
 * What grows on his head, at rest, in the engine's lengths and from the middle of his head: where each part stands (`foot`),
 * where it ends (`tip`), and at which side of him (0: in the middle, or alone). What sits on another part stands on its end (rig.js).
 */
function grown({ crown = [] }, half) {
  const list = [];
  for (const c of crown) {
    const l = Math.hypot(...c.to);
    const to = c.to.map((v) => v / l);
    const bend = c.bend ?? [0, 0, 0];
    const on = list[c.on];
    const foot = on ? on.tip.map((v, j) => v - to[j] * (c.low ?? 0) * c.long) : c.at.map((v, j) => v * half[j]);
    list.push({ ...c, to, bend, foot, tip: foot.map((v, j) => v + (to[j] + bend[j]) * c.long), end: to.map((v, j) => v + bend[j]), side: 0, swings: 1 });
  }
  // Two that stand and point opposite to each other are a pair, as ears are.
  for (const a of list) {
    const pair = list.some((b) => b !== a && b.on === a.on && Math.abs(a.foot[0] + b.foot[0]) < 0.3 * half[0] && a.tip[0] * b.tip[0] < 0);
    a.side = list[a.on]?.side || (pair ? Math.sign(a.tip[0]) : 0);
  }
  // A horn is stiff: it only gives a little. So does a short ear. What sits at the end of a stem goes along with that.
  for (const c of list) c.swings = c.kind === "orb" ? 1 : c.on !== undefined ? (c.long < 2.6 * c.wide ? 0 : 0.5) : mix(0.3, 1, Math.min(1, (limber(c) - 0.22) / 0.5 + (c.flicker ? 1 : 0)));
  // Two that together make one lock swing as one.
  const apart = (a, b, k) => Math.hypot(...a[k].map((v, j) => v - b[k][j]));
  for (const a of list) for (const b of list) if (a !== b && apart(a, b, "foot") < 0.3 * half[1] && apart(a, b, "tip") < 0.5 * half[1]) a.swings = b.swings = Math.max(a.swings, b.swings);
  return list;
}

const measured = new WeakMap(); // by his form: whoever is let go of is forgotten here as well
/** All that has to be known about one head. Lengths are the engine's own, `size` is one head: a ball as large as he is. */
export function headOf(name) {
  const form = formOf(name);
  const { skull, build } = form;
  if (measured.has(form)) return measured.get(form);
  const rim = [];
  let area = 0;
  for (let j = 0; j <= 96; j++) {
    let out = 0;
    let y = 0;
    for (let i = 0; i < 32; i++) {
      const p = skull.at(i / 32, j / 96);
      if (Math.abs(p[0]) >= Math.abs(out)) out = Math.abs(p[0]);
      y = p[1];
    }
    if (j) area += (out + rim.at(-1)[0]) * (y - rim.at(-1)[1]);
    rim.push([out, y]);
  }
  const low = Math.min(...rim.map((p) => p[1]));
  const high = Math.max(...rim.map((p) => p[1]));
  // Lying on the ground at an angle: how high his middle is then, and how far he has rolled to get there.
  const lift = new Float64Array(TURNS + 1);
  const way = new Float64Array(TURNS + 1);
  for (let i = 0; i <= TURNS; i++) {
    const s = Math.sin((i / TURNS) * TAU);
    const c = Math.cos((i / TURNS) * TAU);
    for (const [x, y] of rim) lift[i] = Math.max(lift[i], Math.abs(x * s) - y * c);
    if (i) way[i] = way[i - 1] + ((lift[i] + lift[i - 1]) / 2) * (TAU / TURNS);
  }
  // Rolling right over he takes his corners softly: nothing about him is so hard that he would fall from one side on the next.
  const wide_ = 7;
  let all_ = 0;
  for (let j = -2 * wide_; j <= 2 * wide_; j++) all_ += Math.exp(-((j / wide_) ** 2));
  const soft = lift.map((_, i) => {
    let sum = 0;
    for (let j = -2 * wide_; j <= 2 * wide_; j++) sum += Math.exp(-((j / wide_) ** 2)) * lift[(i + j + 2 * TURNS) % TURNS];
    return mix(lift[i], sum / all_, smooth(0.1, 0.55, (Math.min(i, TURNS - i) / TURNS) * TAU));
  });
  const read = (list, a, whole = 0) => {
    const x = (Math.abs(a) / TAU) % 1;
    const i = Math.floor(x * TURNS);
    return mix(list[i], list[i + 1], x * TURNS - i) + whole * Math.floor(Math.abs(a) / TAU);
  };
  // What grows on his head counts for half in the picture: his face stays near the middle, and there is room for the rest.
  const parts = grown(build, skull.half);
  const wide = Math.max(...rim.map((p) => p[0]));
  const size = 2 * Math.sqrt(area / Math.PI);
  const far = [wide, low, high]; // to a side, down and up, with all that grows on him
  let top = high;
  for (const c of parts) {
    for (let t = 0; t <= 1.001; t += 0.1) {
      const [x, y] = c.foot.map((v, j) => v + (c.to[j] + c.bend[j] * t) * t * c.long);
      const r = 0.8 * c.wide * Math.sqrt(Math.sin(Math.PI * Math.min(1, t)));
      top = Math.max(top, y);
      far[0] = Math.max(far[0], Math.abs(x) + r);
      far[1] = Math.min(far[1], y - r);
      far[2] = Math.max(far[2], y + r);
    }
  }
  const centre = (low + (high + top) / 2) / 2;
  // Who has very long ears is looked at from a little further off, so that he has room to move them.
  const room = Math.max(1, far[0] / (0.94 * size), (centre - far[1]) / (0.94 * size), (far[2] - centre) / (0.94 * size));
  const { hover = 0, seat, size: big = 1 } = build;
  const { mid, high: all, own } = framing({ build, skull });
  const h = {
    name, build, big, seat, hover, half: skull.half, low, high, wide, size, parts,
    top, centre, room, // how high he goes with all that grows on him, what the picture is centred on, and how much larger it is
    round: [Math.min(...lift), Math.max(...lift)],
    lift: (a) => read(lift, a), over: (a) => read(soft, a), way: (a) => Math.sign(a) * read(way, a, way[TURNS]),
    // On the stage: where the middle of his head is, how large it is, and how all of him is looked at.
    view: { middle: hover + big * (seat[1] + skull.half[1] + centre), size: big * size * room, deep: big * seat[2], mid, high: all, own },
  };
  measured.set(form, h);
  return h;
}

/**
 * A camera that looks at his head alone, two and a half heads wide, whatever his height.
 * much: 0 is all of him, as on the stage, 1 only his head; in between it goes from one to the other in one smooth move.
 * from: the page's own camera for all of him, when it has one; his head then comes in the same place in the picture.
 */
export const headView = (name, aspect, more) => looking(headOf(name).view, aspect, more);
const AWAY = unit([0, 0.88, 12.8]);
function looking(v, aspect = 1, { much = 1, heads = ROOM, from = null } = {}) {
  if (from && much <= 0) return from;
  const way = from?.z ?? AWAY;
  const far = from ? from.eye[2] / way[2] : 12.83;
  const all = from ? (2 * far) / from.f : v.high;
  const x = from ? (from.eye[0] - way[0] * far) / all : 0;
  const y = from ? (from.eye[1] - way[1] * far - v.mid) / all : 0;
  const high = all ** (1 - much) * ((heads * v.size) / Math.min(1, aspect)) ** much;
  // His head goes in a straight line over the picture, from where it is to the middle.
  const at = [x * high, v.middle - ((v.middle - v.mid) / all) * (1 - much) * high + y * high, v.deep * much];
  return camera([at[0] + way[0] * far, at[1] + way[1] * far, at[2] + way[2] * far], at, 2 * Math.atan(high / 2 / far), aspect);
}

/**
 * What painter.draw wants to know for a head on a canvas `height` pixels high. small: 0 on a stage, 1 in a line of text.
 * whole: the width the page gives `painted` when all of him is there, for on the way between the two.
 */
export function headPaint(name, height, { skin = null, small = 0, much = 1, heads = ROOM, whole = null } = {}) {
  const h = headOf(name);
  const w = (whole ?? height * h.view.own) ** (1 - much) * ((height * 3.673) / (heads * h.size * h.room)) ** much;
  const own = painted(small ? { glow: mix(1, 0.72, small), line: mix(usual.line, 0.22, small), ...skin } : skin, w);
  // Small, his glow would only be a haze on the page: it stays close to him.
  // And what still comes near the edge of the picture runs out before it.
  return { ...own, soft: own.soft * mix(1, 0.45, small), reach: own.reach * mix(1, 0.3, small), sides: much >= 1 ? 0.1 : 0 };
}

// ---------------------------------------------------------------- who does what
/** How much of his second colour lies at a place on his head, -1 to 1 across, up and forward (`pattern` and `onHead` in shaders.js). */
function secondAt({ two }, [x, y, z]) {
  const a = two?.turn ?? 0;
  const [rx, ry, rz] = [x * 0.42, 1.02 + y * 0.17, z * 0.4];
  const soft = (v, w) => smooth(-w, w, v);
  switch (two?.how) {
    case "halves": return soft(rx + 0.102 * Math.sin(ry * 3.6 + a), 0.055);
    case "swirl": return soft(Math.sin(Math.atan2(rx, rz) + ry * 6.4 + a) + 0.1, 0.3);
    case "marble": return soft(Math.sin(rx * 2.9 + a) * Math.sin(ry * 4.4 + a * 1.7) + 0.62 * Math.sin(rx * 4.7 - rz * 3.3 + a * 2.3) * Math.sin(ry * 6.3 + rz * 3.9 - a) - 0.06, 0.13);
    case "hood": case "head": return 1;
    default: return 0; // the others lie lower down on him
  }
}
/** Three places on his head: at the left of the picture, in the middle and at the right. Where his three drops get their colours. */
const PLACES = [[-0.62, 0, 0.78], [0, 0, 1], [0.62, 0, 0.78]];
const known = new WeakMap();
/**
 * What he is like, worked out from his build. By this an act says whether it is something for him (`fits`, `common`), so an act
 * that is added here finds its own Souls. Everything runs from 0 to 1.
 */
export function likeness(name) {
  const h = headOf(name);
  if (known.has(h)) return known.get(h);
  const { build, parts, size, round } = h;
  const { head: s, nature = {}, hover = 0, body } = build;
  const { quick = 1, loose = 1 } = nature;
  const ratio = (h.high - h.low) / (2 * h.wide);
  const most = (list, of) => Math.max(0, ...list.map(of));
  const large = h.big * Math.max(...body.line.map((p) => p[0]));
  const labs = build.headLights.map((l) => toLab(hex(l[5])));
  const is = {
    tall: smooth(0.98, 1.14, ratio), flat: 1 - smooth(0.66, 0.84, ratio),
    ball: 1 - smooth(0.08, 0.18, (round[1] - round[0]) / size), // how evenly he would roll
    square: smooth(2.6, 3.7, ((s.top ?? 2.15) + (s.bottom ?? 2.15)) / 2),
    point: smooth(0.12, 0.4, (s.point ?? 0) / s.h), cloud: s.balls ? 1 : 0,
    bare: parts.length ? 0 : 1, pair: parts.some((c) => c.side) ? 1 : 0,
    limp: most(parts, (c) => limber(c) * smooth(0.25, 0.7, c.long / size)), // ears and leaves
    long: smooth(0.3, 1, most(parts, (c) => c.long / size)),
    hangs: parts.some((c) => c.end[1] < 0) ? 1 : 0,
    covers: most(parts, (c) => covers(h, c)), // ears that reach over his eyes
    aloft: parts.length > 1 && parts.every((c) => Math.hypot(c.foot[0], c.foot[2]) < 0.3 * h.wide || c.on !== undefined) ? 1 : 0, // it all grows from one place on top
    stalk: parts.some((c) => c.kind === "orb" || (c.on !== undefined && c.long < 2.6 * c.wide)) ? 1 : 0, // feelers with a light at the end, or only the light
    orbs: parts.some((c) => c.kind === "orb") ? 1 : 0,
    petals: petalled(h) ? 1 : 0,
    points: parts.filter((c) => c.kind === "horn" && !c.flicker).length > 2 ? 1 : 0,
    horns: parts.some((c) => c.kind === "horn" && !c.flicker) ? 1 : 0,
    flame: parts.some((c) => c.flicker > 0.1) ? 1 : 0,
    two: PLACES.some((q) => secondAt(build, q) > 0.5) && PLACES.some((q) => secondAt(build, q) < 0.5) ? 1 : 0, // both of his colours are on his head
    quick: clamp((quick - 0.82) / 0.42), loose: clamp((loose - 0.74) / 0.5),
    heavy: clamp(smooth(0.6, 1.15, large) - 0.9 * Math.max(0, quick - 0.95) - (hover > 0.1 ? 0.35 : 0)),
    small: 1 - smooth(0.55, 0.95, large), floats: smooth(0.04, 0.16, hover),
    warm: smooth(-0.02, 0.09, labs.reduce((a, c) => a + Math.max(c[1], c[2]) / labs.length, 0)),
  };
  is.dreamy = clamp((1 - is.quick) * 0.6 + is.loose * 0.6 - 0.2);
  is.exact = clamp((1 - is.loose) * 1.3 * mix(0.6, 1, is.quick));
  known.set(h, is);
  return is;
}
/** How easily a part of his crown bends: ears and leaves all the way, a horn hardly. */
const limber = (c) => {
  if (c.kind === "orb" || (c.on !== undefined && c.long < 2.6 * c.wide)) return 0;
  if (c.flicker) return 0.3;
  if (c.kind === "horn" && c.flat > 0.7) return 0.22 + 0.5 * Math.min(1, Math.hypot(...c.bend));
  return mix(0.3, c.flat > 0.7 && c.wide > 0.05 ? 0.75 : 1, smooth(2, 4, c.long / c.wide));
};
/** Whether it stands all round his face. */
const petalled = ({ parts, half }) => parts.length > 5 && parts.some((c) => c.foot[1] < -0.5 * half[1]);
/** Whether it is long and wide enough to be laid over his eye. */
const covers = (h, c) => (c.side && c.kind !== "horn" && c.on === undefined && c.foot[1] > 0.6 * h.half[1] && c.wide > 0.09 ? smooth(1.15, 1.4, c.long / Math.hypot(h.half[1] * 1.15, h.half[2] * 0.9)) : 0);

/**
 * own: what only he does. shared: what he has in common with others. tempo: how fast he lives. rest: how long he lets it be
 * in between. eyes: how large they are at least when his head is small (1 is Cairn's), and how much closer together. loose: what grows on his
 * head: how many swings a second, how soon it is still, and whether it wants up (a flame) or hangs (a leaf).
 */
const T = (own, shared, tempo, rest, more = {}) => ({ own, shared, tempo, rest, beat: 5.4, bounce: 1, eyes: [1.3, 0.88], loose: [2.6, 0.2, 0], ...more });
/** Those who were thought up by hand. For everybody else there is `thinkerOf`. */
export const thinkers = {
  veil: T(["tumble", "stir"], ["ponder", "inspect", "rock", "aha", "muse"], 1.06, 0.6, { loose: [2.7, 0.2, -0.1] }),
  bud: T(["grow", "sway", "wilt", "propeller"], ["ponder", "read", "muse"], 0.86, 1.1, { beat: 4.8, loose: [2, 0.15, -0.25] }),
  flare: T(["flicker", "whirl"], ["aha", "rock", "no", "muse"], 1.24, 0.35, { beat: 6.4, bounce: 0.95, loose: [2.5, 0.26, 0.55] }),
  kite: T(["quarter", "carriage"], ["read", "inspect", "no", "count"], 1, 0.8),
  peach: T(["duck", "elsewhere"], ["inspect", "ponder", "aha", "muse"], 0.92, 0.9, { bounce: 0.75, loose: [3.1, 0.2, -0.1] }),
  dew: T(["wobble", "drip"], ["ponder", "rock", "muse", "sneeze"], 1, 0.7, { loose: [2.4, 0.16, -0.15] }),
  puff: T(["breathe", "balloon"], ["doze", "sway", "ponder", "yawn"], 0.84, 1.2, { loose: [2.1, 0.2, 0] }),
  cairn: T(["boulder", "stare", "kindle"], ["ponder", "doze", "inspect", "weigh"], 0.8, 1.1, { beat: 4.6 }),
  reed: T(["bend", "lookout"], ["read", "ponder", "count", "muse"], 1, 0.7, { eyes: [1.3, 0.95] }),
  sol: T(["sunrise", "orbit"], ["rock", "ponder", "aha"], 0.95, 0.8, { beat: 4.9 }),
  drift: T(["swim", "balance"], ["doze", "sway", "ponder", "yawn"], 0.78, 1, { beat: 4.6 }),
};
/** A number from all that he is made of: the same build is always the same Soul. */
function seedOf(build) {
  let a = 2166136261;
  for (const c of written({ ...build, name: 0 })) a = Math.imul(a ^ c.charCodeAt(0), 16777619);
  return (a >>> 0) % 1e6;
}
const thought = new WeakMap();
/**
 * How he thinks: from `thinkers`, or made out of what he is like. Every act says how much it is something for him; chance does
 * the rest, so that two who look alike still have other habits. What would take him out of the picture he never gets.
 */
export function thinkerOf(name) {
  if (Object.hasOwn(thinkers, name)) return thinkers[name];
  const head = headOf(name);
  if (thought.has(head)) return thought.get(head);
  const is = likeness(name);
  const rnd = random(seedOf(head.build));
  for (let i = 0; i < 4; i++) rnd();
  /** The best few for him, with some luck, and never two that are the same idea. */
  const best = (key, many, least, luck) => {
    const list = Object.keys(acts).map((k) => [k, (acts[k][key]?.(is) ?? 0) * mix(1 - luck, 1 + luck, rnd())]).filter(([, v]) => v > least).sort((a, b) => b[1] - a[1]);
    const out = [];
    for (const [k] of list) {
      if (out.length >= many) break;
      if (out.some((o) => acts[o].idea && acts[o].idea === acts[k].idea) || spread(head, acts[k]) > 1.1) continue;
      out.push(k);
    }
    return out;
  };
  const tempo = clamp(0.34 + 0.68 * (head.build.nature?.quick ?? 1) - 0.13 * is.heavy + 0.05 * is.small + 0.06 * (rnd() - 0.5), 0.77, 1.24);
  const beat = 5.4 * mix(0.86, 1.18, smooth(0.77, 1.24, tempo));
  // What is longer swings slower. A leaf hangs a little, a flame wants up.
  const swings = clamp(3.4 - 1.7 * is.long - 0.4 * is.limp, 1.9, 3.3);
  const me = {
    own: best("fits", 3, 0.42, 0.42), shared: best("common", 5, 0.2, 0.6),
    tempo, rest: mix(1.25, 0.35, smooth(0.8, 1.2, tempo)) * mix(0.85, 1.15, rnd()), beat, bounce: 1,
    eyes: [1.3, mix(0.88, 0.95, is.tall)], loose: [swings, 0.2, is.flame ? 0.5 : is.limp > 0.4 ? -0.16 : 0],
  };
  me.own.push("habit");
  thought.set(head, me);
  return me;
}
/** How far he gets out of the picture in an act, as he does it without any weight: 1 is up to its edge. */
function spread(head, act) {
  const p = new Aim();
  const { size: u, room, parts, centre } = head;
  const hops = [];
  let now = 0;
  const me = { side: 1, v: [0.5, 0.5, 0.5, 0.5], beat: 5.4, bounce: 1, head, room: 9, small: 0, kick() {}, fall() {}, ripple() {}, hop: (high, long) => hops.push([now, high, long]) };
  for (const [t, f] of act.cues ?? []) {
    now = t;
    f(me);
  }
  const at = { R: new Float64Array(9), yaw: 0, nod: 0, roll: 0 };
  let most = 0;
  for (let t = 0; t < act.long; t += 0.07) {
    act.run(t, p.ease(), me);
    at.yaw = p.yaw;
    at.nod = p.nod + p.over;
    at.roll = p.rock + p.roll + p.spin;
    const R = turned(at);
    let y = (p.y + p.dy) * u + head.lift(p.rock + p.roll) * p.tall - head.lift(0);
    for (const [from, high, long] of hops) if (t > from && t < from + long) y += u * high * 4 * ((t - from) / long) * (1 - (t - from) / long);
    const x = (p.x + p.dx) * u + head.way(p.rock);
    for (const c of parts) {
      const [a, b] = [0, 1].map((j) => (R[j] * c.tip[0] + R[3 + j] * c.tip[1] + R[6 + j] * c.tip[2]) * p.size * mix(1, p.crown, 0.7));
      most = Math.max(most, Math.abs(x + a) / u, (y + b - centre) / u, p.sunk ? 0 : (centre - y - b) / u);
    }
    most = Math.max(most, (Math.abs(x) + head.lift(at.roll + Math.PI / 2) * p.size) / u, (y + head.lift(at.roll + Math.PI) * p.size * p.tall - centre) / u);
  }
  return most / ((ROOM / 2) * room);
}
/**
 * Kinds of work. main: what it is, every other time. near: what goes with it, in between. also: now and then something else, and
 * "own" is what only he does. The same is never done twice in a row, and still it is the work that one sees.
 */
const kinds = {
  read: { main: "read", near: ["ponder", "notes", "inspect", "muse"], also: ["own", "own", "own", "sigh"], rest: 0.35 },
  search: { main: "search", near: ["inspect", "ponder", "count", "muse"], also: ["own", "own", "own", "no"], rest: 0.3 },
  write: { main: "write", near: ["ponder", "muse", "still", "count"], also: ["own", "own", "own", "sigh"], rest: 0.35 },
  wait: { main: "dots", near: ["still", "sigh", "muse", "hum"], also: ["own", "own", "own", "yawn"], rest: 0.4 },
};

// ---------------------------------------------------------------- what he can move
/**
 * What he aims for. At ease it is as it stands here: lengths in heads, angles in radians, x to his left (the right of the picture).
 * An act says what differs from this. One of these lasts as long as he does, and has all its places from the beginning: nothing is
 * made anew in a frame.
 */
class Aim {
  x = 0; y = 0; z = 0; // where he is
  rock = 0; // over to a side: he rolls over what he lies on
  lean = 0; // his top over to a side, and his chin stays where it is
  spin = 0; // round his own middle, as a wheel in the air
  yaw = 0; nod = 0; // to a side, and up
  over = 0; // head over heels
  tall = 1; // stretched or flat, and his chin stays where it is
  size = 1; // swollen or shrunk
  gx = 0; gy = 0; // where his eyes go
  open = 1; upper = 0; lower = 0; slant = 0; smile = 0; wink = 0; cheek = 0; wide = 1; high = 1; odd = 0; shine = 1; there = 1;
  light = 1; crown = 1;
  // What grows on his head, by itself. L is at his left, the right of the picture; what stands in the middle listens to both.
  perkL = 0; perkR = 0; // 1 straight up, -1 hanging down
  foldL = 0; foldR = 0; // laid over his eye
  tipL = 0; tipR = 0; // light at its ends
  prop = 0; // turned round the top of his head, as a propeller
  chase = 0; // lights that hover over him go round in a ring
  // The light in him: how far his colours have run round, and to which side of him they lean.
  stir = 0; half = 0;
  out = 0; // a drop of his light that is out of him, as large as it gets: 1
  // At once and without weight:
  round = 0; drop = 0; part = 0; home = 0; // melted smooth, as low as a drop, in three of them, and in the middle of the picture
  roll = 0; dx = 0; dy = 0; sunk = 0; still = 0; awake = 0; slack = 0;
  wave = 0; waved = 0; // where a wave through his crown is, -1 to 1 over his head, and how high it goes
  lap = 0; // how often they have gone round
  mx = 0; my = 0; mz = 0; ride = 0; // where that drop is, in heads from his middle. ride: on his head, mx how far to a side and my how high
  /** At ease again. */
  ease() {
    this.x = this.y = this.z = this.rock = this.lean = this.spin = this.yaw = this.nod = this.over = this.gx = this.gy = 0;
    this.upper = this.lower = this.slant = this.smile = this.wink = this.cheek = this.odd = 0;
    this.perkL = this.perkR = this.foldL = this.foldR = this.tipL = this.tipR = this.prop = this.chase = this.stir = this.half = 0;
    this.round = this.drop = this.part = this.home = this.out = this.roll = this.dx = this.dy = this.sunk = this.still = this.awake = this.slack = 0;
    this.wave = this.waved = this.lap = this.mx = this.my = this.mz = this.ride = 0;
    this.tall = this.size = this.open = this.wide = this.high = this.shine = this.there = this.light = this.crown = 1;
    return this;
  }
  /** So much of what another aims for comes on top of this. All but what turns him round: that ends on whole turns (`aim`). */
  add(o, k) {
    this.x += o.x * k; this.y += o.y * k; this.z += o.z * k; this.rock += o.rock * k; this.lean += o.lean * k; this.nod += o.nod * k;
    this.gx += o.gx * k; this.gy += o.gy * k; this.upper += o.upper * k; this.lower += o.lower * k; this.slant += o.slant * k;
    this.smile += o.smile * k; this.wink += o.wink * k; this.cheek += o.cheek * k; this.odd += o.odd * k;
    this.perkL += o.perkL * k; this.perkR += o.perkR * k; this.foldL += o.foldL * k; this.foldR += o.foldR * k;
    this.tipL += o.tipL * k; this.tipR += o.tipR * k; this.half += o.half * k;
    this.round += o.round * k; this.drop += o.drop * k; this.part += o.part * k; this.home += o.home * k;
    this.dx += o.dx * k; this.dy += o.dy * k; this.sunk += o.sunk * k; this.still += o.still * k; this.awake += o.awake * k; this.slack += o.slack * k;
    // Where something is cannot be had by halves: it stays where it is, and there is less and less of it.
    if (o.out * k > this.out) {
      this.mx = o.mx; this.my = o.my; this.mz = o.mz; this.ride = o.ride;
    }
    if (o.chase * k > this.chase) this.lap = o.lap;
    if (o.waved * k > this.waved) this.wave = o.wave;
    this.out += o.out * k; this.waved += o.waved * k; this.chase += o.chase * k;
    this.tall += (o.tall - 1) * k; this.size += (o.size - 1) * k; this.open += (o.open - 1) * k; this.wide += (o.wide - 1) * k;
    this.high += (o.high - 1) * k; this.shine += (o.shine - 1) * k; this.there += (o.there - 1) * k; this.light += (o.light - 1) * k;
    this.crown += (o.crown - 1) * k;
  }
}
/** What turns him round. */
const ANGLES = ["roll", "over", "yaw", "spin", "prop", "stir"];
/** How each comes to where it should be: [how many swings a second, how soon at rest (1 without swinging past), how it starts]. */
const WEIGHT = {
  x: [2.2, 0.7], y: [2.5, 0.62], z: [1.8, 0.8], rock: [1.9, 0.45], lean: [1.6, 0.4], spin: [3.3, 0.66], yaw: [2.4, 0.64, 0.3], nod: [2.5, 0.58], over: [3.6, 0.85],
  tall: [3, 0.32], size: [2.4, 0.55],
  gx: [7.5, 1, 0.5], gy: [7.5, 1, 0.5], open: [7, 1], upper: [6, 0.9], lower: [6, 0.9], slant: [5, 0.8], smile: [4.6, 0.8], wink: [5.5, 0.9], cheek: [4.6, 0.75],
  wide: [4.8, 0.55], high: [4.8, 0.55], odd: [4, 0.8], shine: [2.5, 0.9], there: [9, 1], light: [2.2, 0.95], crown: [4.2, 0.7],
  chase: [2.2, 0.95], perkL: [3.1, 0.5], perkR: [2.8, 0.5], foldL: [3.4, 0.9], foldR: [3.1, 0.9], tipL: [5, 0.9], tipR: [5, 0.9], prop: [3, 0.95], stir: [1.7, 0.95], half: [2.4, 0.9], out: [4.4, 0.85],
};
/** How long something with this much calm takes to get nearly there, in its own time (springs.js). */
const takes = (calm) => 1.55 + 2.35 * Math.min(calm, 1.2) ** 3.2;
/** What is left of its swinging when he is calmer, and how much quicker it goes then: calm may never be slow. */
const calmed = (own, bounce) => (own < 1 ? 1 - (1 - own) * bounce : own);
const quicker = (own, calm) => Math.sqrt(takes(calm) / takes(own));
const NAMES = Object.keys(WEIGHT);
const N = NAMES.length;
/** Where each of them is in the lists of numbers. */
const AT = Object.freeze(Object.fromEntries(NAMES.map((k, i) => [k, i])));
const EYES = AT.gx; // from here on they are quick, whoever he is
const START = new Aim();
/** As in springs.js: what he is told comes in softly, over this share of the time his own weight takes, and a push takes so many seconds. */
const SOFTLY = 0.27;
const GIVEN = 0.028;

function createWeight() {
  const y = Float64Array.from(NAMES, (k) => START[k]);
  const v = new Float64Array(N);
  const near = Float64Array.from(y); // what he aims for, softened once, and twice: so nothing on him ever begins or ends at once
  const last = Float64Array.from(y);
  const to = Float64Array.from(y); // what he aims for, in the same order
  const w = new Float64Array(N);
  const c = new Float64Array(N);
  const by = new Float64Array(N); // how much of the way to it he goes in one step
  const push = new Float64Array(N);
  const gain = new Float64Array(N).fill(1);
  let jelly = 0.09;
  let step_ = 0; // the step `by` was worked out for
  let give = 1;
  const e = Float64Array.from(NAMES, (k) => WEIGHT[k][2] ?? 0);
  /** One of them goes on for a step. */
  function go(i, calm, dt) {
    near[i] += (to[i] - near[i]) * by[i];
    const x = last[i] + (near[i] - last[i]) * by[i];
    const at = x + ((e[i] * calm) / w[i]) * ((x - last[i]) / dt);
    last[i] = x;
    v[i] += (w[i] * w[i] * (at - y[i]) - 2 * calm * w[i] * v[i]) * dt + push[i] * give;
    push[i] -= push[i] * give;
    y[i] += v[i] * dt;
  }
  return {
    y,
    /** Whose weight it is: how quick he is, how loose, how much of his swinging he keeps, and how quick what he wears is: long ears are slow. */
    of(quick, loose, bounce, ears_ = 1) {
      NAMES.forEach((k, i) => {
        const own = i < EYES ? clamp(WEIGHT[k][1] / loose, 0.2, 1.2) : WEIGHT[k][1];
        c[i] = calmed(own, bounce);
        w[i] = TAU * WEIGHT[k][0] * (i < EYES ? quick : /^(perk|fold)/.test(k) ? ears_ : 1) * quicker(own, c[i]);
        gain[i] = own < 1 ? mix(0.55, 1, bounce) : 1;
      });
      // Jelly swings on, but when he is calm only once.
      jelly = mix(0.5, 0.09, bounce);
      step_ = 0;
    },
    get: (k) => y[AT[k]],
    /** Gives it a push. */
    kick(k, speed) { push[AT[k]] += speed * gain[AT[k]]; },
    speed: (k) => v[AT[k]],
    /** It has this speed at once: for what goes on from something else. */
    run(k, speed) { v[AT[k]] = speed; },
    set(k, value, speed = 0) {
      const i = AT[k];
      y[i] = near[i] = last[i] = value;
      v[i] = speed;
      push[i] = 0;
    },
    /** After a full turn he is where he was: nought again. */
    shift(k, turn) {
      const i = AT[k];
      y[i] += turn;
      near[i] += turn;
      last[i] += turn;
    },
    step(dt, p) {
      if (dt !== step_) {
        step_ = dt;
        for (let i = 0; i < N; i++) by[i] = 1 - Math.exp((-dt * w[i]) / SOFTLY);
        give = 1 - Math.exp(-dt / GIVEN);
      }
      to[0] = p.x; to[1] = p.y; to[2] = p.z; to[3] = p.rock; to[4] = p.lean; to[5] = p.spin; to[6] = p.yaw; to[7] = p.nod; to[8] = p.over;
      to[9] = p.tall; to[10] = p.size;
      to[11] = p.gx; to[12] = p.gy; to[13] = p.open; to[14] = p.upper; to[15] = p.lower; to[16] = p.slant; to[17] = p.smile; to[18] = p.wink; to[19] = p.cheek;
      to[20] = p.wide; to[21] = p.high; to[22] = p.odd; to[23] = p.shine; to[24] = p.there; to[25] = p.light; to[26] = p.crown;
      to[27] = p.chase; to[28] = p.perkL; to[29] = p.perkR; to[30] = p.foldL; to[31] = p.foldR; to[32] = p.tipL; to[33] = p.tipR; to[34] = p.prop; to[35] = p.stir; to[36] = p.half; to[37] = p.out;
      // Jelly for a moment: he keeps on shaking.
      const slack = p.slack;
      for (let i = 0; i < N; i++) go(i, i === 3 || i === 4 || i === 9 ? mix(c[i], jelly, slack) : c[i], dt);
    },
  };
}

/**
 * The three dots, in seconds: when he is all three of them, and the first goes up. How long it takes the light to go along all
 * three, and as shares of that how much later the next one goes up, and for how long each is up. Loading may never feel slow:
 * he is three drops within a third of a second, and himself again just as fast.
 */
const DOTS = { there: 0.32, beat: 0.7, late: 0.16, hop: 0.56 };

// ---------------------------------------------------------------- the acts
/** There between a and b, back between c and d. */
const span = (t, a, b, c, d) => ease((t - a) / (b - a)) * (1 - ease((t - c) / (d - c)));
const bell = (t, w) => Math.exp(-((t / w) ** 2));
/** At one even speed, only its two ends are soft: how anything turns that has nothing to hold on to. */
const glide = (t, a, b) => {
  const x = clamp((t - a) / (b - a));
  return mix(x, smooth(0, 1, x), 0.55);
};
/** The same without any corner: up to speed and down from it in a `soft` part of the way. For what goes where it goes without weight. */
const cruise = (x, soft = 0.25) => {
  const v = 1 / (1 - soft);
  const end = (u) => v * soft * (u * u * u - (u * u * u * u) / 2);
  return x <= 0 ? 0 : x >= 1 ? 1 : x < soft ? end(x / soft) : x > 1 - soft ? 1 - end((1 - x) / soft) : v * (x - soft / 2);
};
/** From place to place in small jumps, as eyes go along a line. */
const steps = (x, n) => {
  const i = Math.floor(clamp(x, 0, 0.9999) * n);
  return Math.min(1, i / (n - 1));
};

const OFF = 0.09;
const IN = 0.15;
/**
 * How high something is that is thrown up: `high` heads, and `long` seconds until it is back. He pushes it off in the last moment
 * before 0, and where it falls back on him it goes on into him, more and more slowly: at no moment does it change its speed at once.
 */
function thrown(t, high, long) {
  const v = (4 * high) / long;
  const g = (2 * v) / long;
  const up = (v * OFF) / 2;
  if (t <= -OFF) return 0;
  if (t < 0) return ((v / OFF) * (t + OFF) ** 2) / 2;
  const at = (x) => up + v * x - (g * x * x) / 2;
  // Back where it lay it is this fast.
  const back = (v + Math.sqrt(v * v + 2 * g * up)) / g;
  if (t < back) return at(t);
  const fast = g * back - v;
  const x = Math.min(t - back, IN);
  return -fast * (x - (x * x) / (2 * IN));
}

const rolls = new WeakMap();
/** How a stone gets over once: it has to climb over each of its long ends, slowly, and falls down behind it. Angle by time. */
function rolling(h) {
  if (rolls.has(h)) return rolls.get(h);
  const [least, most] = h.round;
  const hill = (a) => (h.over(a) - least) / Math.max(most - least, h.size * 0.02);
  const dt = 1 / 240;
  const W = 8;
  let a = -0.2;
  let o = 0;
  let thrown = false;
  const at = [];
  for (let t = 0; t < 2.6; t += dt) {
    let push = ((-W * W) / 2) * ((hill(a + 0.01) - hill(a - 0.01)) / 0.02);
    // He throws his weight over until that is enough to take him past the top.
    if (!thrown) push += 34;
    if (0.5 * o * o + ((W * W) / 2) * hill(a) >= (W * W) / 2 + 4) thrown = true;
    if (a > Math.PI * 1.62) push -= 6 * o;
    o += push * dt;
    a += o * dt;
    at.push(a);
  }
  const roll = (t) => {
    if (t <= 0) return -0.2 * ease((t + 0.42) / 0.42);
    const x = Math.min(t / dt, at.length - 1.001);
    const i = Math.floor(x);
    return mix(mix(at[i], at[i + 1], x - i), TAU, smooth(1.55, 2.1, t));
  };
  rolls.set(h, roll);
  return roll;
}

/** One of his ears, or whatever he has at that side (1: his left). */
const ear = (p, side, much) => (p[side > 0 ? "perkL" : "perkR"] += much);
/** Both of them. */
const ears = (p, much) => {
  p.perkL += much;
  p.perkR += 0.92 * much;
};

/**
 * What an act without a name is made of. [how long, for whom, what], and each begins and ends at nought, so that any of them
 * can follow any other. s: the side, v: a number from 0 to 1.
 */
const beats = {
  glance: [1.05, () => 1, (t, p, s, v) => {
    p.gx += s * 0.9 * span(t, 0, 0.06, 0.78, 0.84);
    p.gy += (v - 0.4) * 0.9 * span(t, 0, 0.06, 0.78, 0.84);
    p.yaw += s * 0.26 * span(t, 0.08, 0.42, 0.66, 1.05);
    p.rock += s * 0.05 * span(t, 0.1, 0.45, 0.66, 1.05);
  }],
  tilt: [1.35, () => 1, (t, p, s, v) => {
    const on = span(t, 0.05, 0.46, 0.85, 1.35);
    p.rock += s * mix(0.15, 0.24, v) * on;
    p.odd -= s * 0.14 * on;
    ear(p, -s, 0.45 * on);
    p.gx += s * 0.35 * span(t, 0, 0.06, 0.95, 1.02);
    p.nod += 0.06 * on;
  }],
  up: [1.4, (is) => 0.5 + 0.5 * is.tall, (t, p, s, v) => {
    const on = span(t, 0.12, 0.52, 0.8, 1.4);
    p.tall += -0.04 * bell(t - 0.08, 0.08) + mix(0.07, 0.11, v) * on;
    p.nod += 0.12 * on;
    p.gy += 0.8 * span(t, 0, 0.07, 0.9, 0.98);
    p.high += 0.08 * on;
    ears(p, 0.35 * on);
  }],
  settle: [1.5, (is) => 0.4 + 0.6 * is.heavy, (t, p, s, v) => {
    const on = span(t, 0.05, 0.6, 0.8, 1.5);
    p.tall -= mix(0.05, 0.075, v) * on;
    p.nod -= 0.1 * on;
    p.open -= 0.45 * on;
    ears(p, -0.45 * on);
    p.rock += s * 0.06 * on;
  }],
  circle: [1.9, (is) => 0.5 + 0.5 * is.loose, (t, p, s) => {
    const on = span(t, 0, 0.45, 1.3, 1.9);
    const a = s * TAU * glide(t, 0.05, 1.85);
    p.rock += 0.15 * on * Math.sin(a);
    p.nod += 0.13 * on * (1 - Math.cos(a)) * 0.6;
    p.gx += 0.6 * on * Math.sin(a + 0.5 * s);
    p.gy += 0.6 * on * (0.5 - Math.cos(a + 0.5 * s) * 0.5);
  }],
  yes: [1.25, () => 0.8, (t, p) => {
    p.nod += 0.06 * bell(t - 0.1, 0.09) - 0.19 * bell(t - 0.34, 0.11) - 0.13 * bell(t - 0.74, 0.12);
    p.tall -= 0.025 * (bell(t - 0.34, 0.1) + bell(t - 0.74, 0.1));
    p.smile += 0.35 * span(t, 0.5, 0.75, 0.9, 1.25);
  }],
  wink: [1.2, (is) => 0.35 + 0.3 * is.warm + 0.3 * is.quick, (t, p, s) => {
    const on = span(t, 0.12, 0.3, 0.6, 0.86);
    p.wink = s * on;
    p.cheek += 0.5 * on;
    p.smile += 0.14 * on;
    ear(p, s, -0.4 * on);
    p.rock += s * 0.12 * span(t, 0, 0.35, 0.65, 1.2);
  }],
  hop: [1.1, (is) => 0.9 * is.quick * (1 - is.heavy) * (1 - is.long), (t, p, s, v) => {
    const u = clamp((t - 0.26) / 0.44);
    p.y += mix(0.1, 0.16, v) * 4 * u * (1 - u) * smooth(0, 0.12, u) * smooth(0, 0.12, 1 - u);
    p.tall += -0.075 * span(t, 0, 0.18, 0.2, 0.32) + 0.05 * bell(t - 0.42, 0.1) - 0.05 * bell(t - 0.76, 0.1);
    p.high += 0.1 * span(t, 0.2, 0.34, 0.6, 0.9);
    p.rock += s * 0.05 * span(t, 0.2, 0.4, 0.55, 0.9);
  }],
  hum: [1.9, (is) => 0.4 + 0.5 * is.dreamy, (t, p, s) => {
    const on = span(t, 0, 0.4, 1.4, 1.9);
    p.open -= 0.92 * span(t, 0.05, 0.35, 1.4, 1.7);
    p.smile += 0.5 * on;
    p.rock += s * 0.14 * on * Math.sin(t * 3.9);
    p.nod += 0.06 * on;
  }],
  swell: [1.7, (is) => 0.25 + 0.6 * is.cloud + 0.3 * is.ball, (t, p) => {
    const on = span(t, 0, 0.7, 0.85, 1.6);
    p.size += 0.055 * on;
    p.nod += 0.09 * on;
    p.cheek += 0.5 * on;
    p.light += 0.05 * on;
  }],
  ears: [1.4, (is) => 1.3 * is.pair * Math.max(is.limp, is.stalk, 0.4 * is.horns), (t, p, s, v) => {
    const on = span(t, 0.05, 0.3, 0.7, 1.35);
    const two = v < 0.5 ? span(t, 0.3, 0.55, 0.85, 1.4) : 0;
    ear(p, s, 0.85 * on);
    ear(p, -s, 0.85 * two - 0.25 * on);
    p.gy += 0.4 * span(t, 0, 0.07, 0.8, 0.9);
    p.rock += s * 0.08 * on;
    p.high += 0.08 * on;
  }],
  lit: [1.6, (is) => 0.3 + 0.9 * Math.max(is.stalk, is.points, 0.5 * is.horns), (t, p, s) => {
    const on = span(t, 0.1, 0.45, 0.65, 1.55);
    p.light += 0.12 * on;
    p.tipL += 0.9 * on;
    p.tipR += 0.9 * on;
    p.shine += 0.4 * on;
    p.high += 0.09 * on;
    p.nod += 0.08 * on;
    p.rock -= s * 0.05 * on;
  }],
  run: [1.9, (is) => 0.15 + 1.1 * is.two, (t, p, s) => {
    p.stir += s * TAU * glide(t, 0.05, 1.8);
    p.rock += s * 0.09 * span(t, 0, 0.6, 1.2, 1.9);
    p.open -= 0.4 * span(t, 0.1, 0.5, 1.2, 1.7);
  }],
  far: [1.7, () => 0.7, (t, p, s, v) => {
    // Into the distance: his eyes go narrow and wander.
    const on = span(t, 0.05, 0.4, 1.15, 1.7);
    p.upper += 0.26 * on;
    p.lower += 0.16 * on;
    p.gx += s * (0.7 * span(t, 0, 0.06, 0.62, 0.7) + mix(-0.4, 0.2, v) * span(t, 0.62, 0.7, 1.2, 1.28));
    p.gy += 0.3 * span(t, 0, 0.06, 1.2, 1.28);
    p.yaw += s * 0.2 * on;
    p.nod += 0.07 * on;
  }],
};
const PLAIN = ["glance", "tilt", "far"]; // everybody does these
/** Three or four of his own small things, that run over into each other. */
function improvise({ v, side, favourites }) {
  const parts = [];
  let t = 0;
  let s = side;
  let x = v[0] * 0.999;
  const left = [...favourites];
  const many = v[1] < 0.6 ? 3 : 4;
  for (let i = 0; i < many && left.length; i++) {
    const [k] = left.splice(Math.floor(x * left.length), 1);
    const [long, , run] = beats[k];
    const at = 1 / mix(0.9, 1.12, (v[2] * 7.3 + i * 0.37) % 1);
    parts.push({ from: t, long: long / at, at, run, s, v: (v[3] * 5.1 + i * 0.61) % 1 });
    // The next one begins before this one has ended.
    t += long / at - 0.24;
    x = (x * 7.919 + v[2] + 0.137) % 1;
    if ((v[3] * 3.7 + i * 0.43) % 1 < 0.7) s = -s;
  }
  return {
    long: t + 0.4, blinks: parts.slice(1).filter((_, i) => (v[1] * 9 + i) % 2 < 1).map((q) => q.from + 0.03),
    run(now, p) {
      p.awake = 1;
      for (const q of parts) {
        const u = (now - q.from) * q.at;
        if (u > 0 && u < q.long * q.at) q.run(u, p, q.s, q.v);
      }
    },
  };
}

/**
 * name: what a button would say. long: seconds at tempo 1. feel: the colour he takes on, how much, and when. sure: from when until when a glance has to wait.
 * blinks: when, or [when, how slow]. cues: what happens once. run(t, p, me): p is what he aims for, as it differs from being at ease (`Aim`).
 * me.side is 1 or -1, me.v four numbers from 0 to 1 that are other ones each time. An act that turns him round ends on whole
 * turns; broken off halfway he goes on to the nearest one.
 * fits, common: how much it is something for him, from what he is like (`likeness`): as his own act, or as one he shares with others.
 * idea: he never gets two of the same as his own. make: an act that is another one every time.
 */
export const acts = {
  // ------------------------------------------------------------ what most of them do
  // New words beside him: a glance at them, a small start.
  notice: {
    name: "Glance", long: 1.5, blinks: [0.9],
    run(t, p) {
      const on = span(t, 0.08, 0.42, 0.82, 1.35);
      const eyes = span(t, 0, 0.05, 0.76, 0.84);
      p.gx += 0.95 * eyes;
      p.gy -= 0.12 * eyes;
      p.yaw += 0.34 * on;
      p.rock += 0.06 * on;
      ears(p, 0.5 * span(t, 0.03, 0.2, 0.62, 1.15));
      p.high += 0.16 * span(t, 0.02, 0.1, 0.55, 0.9);
      p.tall += 0.06 * bell(t - 0.13, 0.09) - 0.03 * bell(t - 0.02, 0.05);
    },
  },
  // Up and to one side, his head after it; then slowly across: where did I see that?
  ponder: {
    name: "Ponder", long: 3.2, blinks: [1.12, [2.62, 1.3]],
    common: () => 1.1,
    run(t, p, me) {
      const s = me.side;
      const far = mix(0.85, 1, me.v[0]);
      const eyes = span(t, 0, 0.07, 2.36, 2.46);
      const over = smooth(1.24, 1.72, t);
      const a = span(t, 0.1, 0.55, 1.36, 1.9);
      const b = span(t, 1.42, 1.98, 2.42, 3);
      p.gx += s * eyes * mix(0.8, -0.72, over) * far;
      p.gy += eyes * (0.72 + 0.22 * Math.sin(over * Math.PI));
      p.yaw += s * (0.28 * a - 0.3 * b) * far;
      p.nod += 0.27 * a + 0.24 * b;
      p.rock += s * (0.2 * a - 0.17 * b);
      p.upper += 0.14 * (a + b);
      p.odd += s * 0.1 * (a - b);
      ear(p, s, 0.32 * a);
      ear(p, -s, 0.32 * b);
      p.tall += -0.035 * bell(t - 0.08, 0.08) + 0.03 * a + 0.025 * b - 0.025 * bell(t - 2.5, 0.1);
    },
  },
  // Close to it with narrow eyes; then round to the other side of it, one eye big.
  inspect: {
    name: "Inspect", long: 3, blinks: [1.2, 2.5],
    common: (is) => 0.6 + 0.4 * is.exact + 0.2 * is.quick,
    run(t, p, me) {
      const s = me.side;
      const a = span(t, 0.12, 0.5, 1.14, 1.55);
      const b = span(t, 1.22, 1.7, 2.24, 2.8);
      p.gx += s * (0.75 * span(t, 0, 0.06, 1.08, 1.14) - 0.6 * span(t, 1.14, 1.22, 2.2, 2.3));
      p.gy -= 0.32 * span(t, 0, 0.06, 2.2, 2.3);
      p.x += s * (0.12 * a - 0.13 * b);
      p.y += 0.045 * bell(t - 1.42, 0.2);
      p.yaw += s * (0.32 * a - 0.3 * b);
      p.nod -= 0.12 * a + 0.08 * b;
      p.rock += s * (0.12 * a + 0.2 * b);
      p.size += 0.05 * a + 0.1 * b;
      p.upper += 0.27 * a;
      p.lower += 0.24 * a;
      p.odd -= s * 0.2 * b;
      p.high += 0.1 * b;
      ears(p, 0.22 * a);
      ear(p, -s, 0.4 * b);
    },
  },
  // Along one line, down, along the next, and a nod: got it. How many lines, and how long, is never the same.
  read: {
    name: "Read", long: 3.4, blinks: [2.86],
    common: (is) => 0.45 + 0.4 * is.exact,
    run(t, p, me) {
      const lines = me.v[0] < 0.4 ? 2 : 3;
      const each = 2.4 / lines;
      const on = span(t, 0, 0.3, 2.42, 2.75);
      const i = Math.min(lines - 1, Math.floor(Math.max(0, t - 0.1) / each));
      const u = clamp((t - 0.1 - i * each) / (each * 0.88));
      const wide = i === lines - 1 ? mix(0.45, 0.9, me.v[1]) : 1;
      // His eyes go from word to word, his head only leans along.
      const eyes = span(t, 0, 0.08, 2.42, 2.5);
      p.gx += eyes * (2 * steps(u, 5) * wide - 1) * 0.8;
      p.gy -= eyes * (0.22 + 0.17 * i);
      p.yaw += on * 0.17 * (2 * smooth(0.05, 1, u) * wide - 1);
      p.nod -= on * (0.13 + 0.05 * i);
      p.rock += on * 0.05 * (2 * u - 1) * wide + 0.05 * (me.v[2] - 0.5) * on;
      p.upper += 0.16 * on;
      // Who has ears or feelers reads with them as well.
      const go = on * (2 * smooth(0, 1, u) - 1) * wide;
      ear(p, 1, 0.16 * go);
      ear(p, -1, -0.16 * go);
      p.tipL += 0.3 * Math.max(0, go);
      p.tipR += 0.3 * Math.max(0, -go);
      const got = bell(t - 2.76, 0.13);
      p.nod -= 0.26 * got - 0.1 * bell(t - 3.02, 0.13);
      p.tall -= 0.06 * got;
    },
  },
  // All of him is the pen: small loops along the line, word after word; back in one go, a shorter line, a full stop. Then he
  // leans back and looks at what is there.
  write: {
    name: "Write", long: 4.3, blinks: [1.66, 3.5],
    run(t, p, me) {
      const first = t < 1.72;
      const from = first ? 0.24 : 2.02;
      const long = first ? 1.32 : 1.32 * mix(0.52, 0.76, me.v[1]);
      const stop = 2.02 + 1.32 * mix(0.52, 0.76, me.v[1]) + 0.16;
      const on = span(t, 0, 0.32, stop + 0.16, stop + 0.6);
      // Where there are words beside him his line ends before them.
      const right = Math.min(0.11, me.room - 0.55);
      const u = clamp((t - from) / long);
      const line = first ? u : mix(1, 0, ease((t - 1.72) / 0.24)) + u * smooth(1.96, 2.1, t);
      p.x += on * (right - 0.22 * (1 - line));
      // Between two words he is off the paper for a moment.
      const words = first ? 3 : 2;
      const word = u * words;
      const down = ease((t - from) / 0.1) * (1 - ease((t - from - long) / 0.12)) * (1 - 0.92 * bell(word - Math.round(word), 0.13) * (word > 0.5 && word < words - 0.5 ? 1 : 0));
      const a = (t - from) * TAU * 3.3;
      p.dx += on * 0.03 * down * Math.cos(a);
      p.dy += on * 0.036 * down * Math.sin(a);
      p.rock += on * (0.13 + 0.05 * (line - 0.5));
      p.yaw += on * 0.12 * (2 * line - 1);
      p.nod -= on * 0.15;
      // His eyes are on the point of it.
      p.gx += on * (0.75 * line - 0.25);
      p.gy -= on * 0.62;
      p.upper += 0.16 * on;
      p.lower += 0.12 * on;
      // The full stop.
      const dot = bell(t - stop, 0.07);
      p.tall -= 0.09 * dot;
      p.nod -= 0.1 * dot;
      const back = span(t, stop + 0.12, stop + 0.44, stop + 0.72, stop + 1.1);
      p.nod += 0.13 * back;
      p.size -= 0.035 * back;
      p.rock -= 0.16 * back;
      p.gy -= 0.35 * back;
      p.upper += 0.16 * back;
      p.lower += 0.18 * back;
      p.smile += 0.35 * span(t, stop + 0.4, stop + 0.6, stop + 0.75, stop + 1.1);
    },
  },
  // Here? There? Behind that? His eyes are there before he is; the last place is the right one.
  search: {
    name: "Search", long: 3.6, blinks: [1.02, 2.12],
    common: (is) => 0.3 + 0.4 * is.quick,
    run(t, p, me) {
      const s = me.side;
      const a = span(t, 0.1, 0.42, 0.72, 1.05);
      const b = span(t, 0.8, 1.15, 1.45, 1.82);
      const c = span(t, 1.5, 1.86, 2.1, 2.45);
      const d = span(t, 2.2, 2.55, 2.95, 3.4);
      const go = (x0, x1, y0) => {
        const on = span(t, x0, x0 + 0.05, x1, x1 + 0.05);
        return [on, y0 * on];
      };
      const [ga, ha] = go(0, 0.7, 0.45);
      const [gb, hb] = go(0.7, 1.4, -0.55);
      const [gc, hc] = go(1.4, 2.1, 0.7);
      const [gd, hd] = go(2.1, 2.95, -0.25);
      p.gx += s * (0.95 * ga - 0.9 * gb - 0.35 * gc + 0.8 * gd);
      p.gy += ha + hb + hc + hd;
      p.yaw += s * (0.42 * a - 0.44 * b - 0.16 * c + 0.34 * d);
      p.nod += 0.12 * a - 0.2 * b + 0.26 * c - 0.1 * d;
      p.rock += s * (0.14 * a - 0.16 * b + 0.05 * c + 0.1 * d);
      p.x += s * (0.1 * a - 0.12 * b + 0.07 * d);
      p.y += 0.07 * c;
      p.tall += 0.05 * a - 0.05 * b + 0.12 * c - 0.02 * d;
      p.upper += 0.2 * b;
      p.lower += 0.16 * b;
      ear(p, s, 0.5 * (a + d) + 0.4 * c);
      ear(p, -s, 0.5 * b + 0.4 * c);
      p.shine += 0.35 * (ga + gb + gc + gd);
      // There it is.
      const there = span(t, 2.42, 2.52, 2.9, 3.25);
      p.high += 0.2 * there + 0.08 * c;
      p.wide += 0.06 * there;
      p.tall += 0.05 * bell(t - 2.55, 0.1);
    },
  },
  // Pleased with where this is going.
  rock: {
    name: "Rock", long: 3.3, feel: ["happy", 0.42, 0.15], blinks: [2.9],
    common: (is) => 0.35 + 0.4 * is.warm + 0.3 * is.quick,
    run(t, p, me) {
      const on = span(t, 0.1, 0.65, 2.25, 3.05);
      const a = (t - 0.05) * me.beat;
      const w = Math.sin(a) * me.side;
      p.rock += 0.27 * on * w;
      p.yaw += 0.13 * on * Math.sin(a - 0.7) * me.side;
      p.gx += 0.25 * on * w;
      p.nod += 0.05 * on;
      ear(p, 1, on * (0.12 + 0.2 * Math.sin(a - 0.9) * me.side));
      ear(p, -1, on * (0.12 - 0.2 * Math.sin(a - 0.9) * me.side));
      p.tall += on * (0.022 - 0.05 * w * w);
      p.smile += on;
      p.cheek += 0.9 * on;
    },
  },
  // Not that one. No. Then again from the start.
  no: {
    name: "Shake no", long: 2, blinks: [1.28],
    common: (is) => 0.3 + 0.5 * is.exact,
    run(t, p, me) {
      const on = span(t, 0.04, 0.24, 0.85, 1.2);
      const a = (t - 0.04) * TAU * 1.5;
      p.yaw += 0.38 * on * Math.sin(a) * me.side;
      p.gx += 0.3 * on * Math.sin(a + 0.6) * me.side;
      p.rock += 0.07 * on * Math.cos(a) * me.side;
      p.nod -= 0.1 * on;
      p.open -= 0.48 * on;
      ears(p, -0.34 * on);
      p.tall -= 0.03 * on;
      const again = span(t, 1.26, 1.45, 1.55, 1.95);
      p.nod += 0.16 * again;
      p.high += 0.1 * again;
      p.tall += 0.05 * bell(t - 1.42, 0.1);
    },
  },
  // He has it: quite still, wide eyes, and then all of him knows.
  aha: {
    name: "Aha", long: 2.4, feel: ["surprised", 0.3, 0.42], sure: [0.4, 0.95], blinks: [1.72],
    common: (is) => 0.45 + 0.5 * is.quick,
    cues: [[0.5, (me) => me.hop(0.3 * me.bounce, 0.4)], [0.52, (me) => me.ripple(0.8)]],
    run(t, p, me) {
      const held = span(t, 0, 0.1, 0.24, 0.4);
      const coil = span(t, 0.24, 0.4, 0.44, 0.54);
      const wide = span(t, 0.03, 0.14, 1.35, 1.85);
      p.still = span(t, 0, 0.1, 0.4, 0.5);
      p.awake = 1;
      p.gy += 0.35 * span(t, 0.02, 0.08, 1.2, 1.4);
      p.high += 0.27 * wide;
      p.wide += 0.13 * wide;
      p.nod += 0.1 * held - 0.12 * coil + 0.16 * span(t, 0.46, 0.7, 1.1, 1.7);
      p.tall += 0.04 * held - 0.17 * coil;
      p.shine += 0.5 * wide;
      ears(p, 0.8 * span(t, 0.05, 0.22, 1.2, 1.9) - 0.25 * coil);
      p.tipL += 0.9 * span(t, 0.46, 0.6, 0.75, 1.5);
      p.tipR += 0.9 * span(t, 0.46, 0.6, 0.75, 1.5);
      p.light += 0.16 * span(t, 0.44, 0.56, 0.7, 1.5);
      p.rock += 0.05 * me.side * span(t, 0.9, 1.2, 1.4, 1.9);
      p.smile += 0.4 * span(t, 1.35, 1.6, 1.8, 2.2);
    },
  },
  // His lids sink, he catches them, they sink again, his head after them. Then he starts awake and looks whether anyone saw.
  doze: {
    name: "Doze off", long: 4.3, blinks: [3.92],
    common: (is) => 0.1 + 0.9 * is.dreamy + 0.3 * is.heavy,
    cues: [[2.42, (me) => { me.kick("tall", 1.7); me.kick("nod", 1.6); }]],
    run(t, p, me) {
      const s = me.side;
      const first = span(t, 0.1, 0.75, 0.85, 1.05);
      const n = smooth(1.05, 2.25, t) * (1 - ease((t - 2.36) / 0.12));
      const weight = smooth(1.2, 2.35, t) * (1 - ease((t - 2.36) / 0.3));
      p.awake = 1;
      p.open -= 0.55 * first + 0.96 * n;
      p.upper += 0.12 * first;
      p.nod -= 0.1 * first + 0.42 * weight;
      p.rock += s * (0.05 * first + 0.24 * weight);
      p.tall -= 0.055 * weight;
      p.gy -= 0.5 * n;
      p.light -= 0.12 * weight;
      p.still = 0.7 * n;
      ears(p, -0.6 * smooth(1.2, 2.35, t) * (1 - ease((t - 2.34) / 0.62)));
      const wake = span(t, 2.38, 2.46, 3.1, 3.5);
      p.high += 0.24 * wake;
      ears(p, 0.42 * span(t, 2.45, 2.95, 3.2, 3.9));
      p.wide += 0.1 * wake;
      p.nod += 0.06 * wake;
      // One way, the other way: nobody.
      p.gx += s * (-0.9 * span(t, 2.62, 2.67, 2.95, 3) + 0.9 * span(t, 3, 3.05, 3.4, 3.46));
      p.yaw += s * (-0.26 * span(t, 2.68, 2.88, 2.98, 3.2) + 0.28 * span(t, 3.05, 3.28, 3.42, 3.8));
    },
  },
  // Slowly from side to side, with half an ear on something nobody else hears.
  sway: {
    name: "Sway", long: 4.2, blinks: [[0.75, 1.5], [3.5, 1.4]],
    common: (is) => 0.2 + 0.7 * is.dreamy,
    run(t, p, me) {
      const on = span(t, 0, 0.9, 3, 4.1);
      const a = (t - 0.1) * 2.6;
      const w = Math.sin(a) * me.side;
      p.rock += 0.17 * on * w;
      p.x += 0.03 * on * Math.sin(a - 0.35) * me.side;
      p.y += 0.02 * on * (1 - Math.cos(2 * a)) * 0.5;
      p.yaw += 0.24 * on * Math.sin(a - 0.8) * me.side;
      p.nod += on * (0.05 + 0.04 * Math.sin(2 * a - 0.9));
      p.gx += 0.35 * on * Math.sin(a + 0.4) * me.side;
      p.open -= 0.36 * on;
      ear(p, 1, -0.2 * on * Math.sin(a - 0.9) * me.side);
      ear(p, -1, 0.2 * on * Math.sin(a - 0.9) * me.side);
      p.upper += 0.1 * on;
      p.smile += 0.22 * on;
    },
  },
  // He looks at you, and it is all right. Now and then with one eye.
  still: {
    name: "Look at you", long: 2.6, blinks: [[0.62, 1.6]],
    common: () => 0.4,
    run(t, p, me) {
      const on = span(t, 0, 0.5, 1.9, 2.5);
      p.still = 0.5 * on;
      p.rock += 0.1 * me.side * on;
      p.nod += 0.04 * on;
      p.size += 0.03 * on;
      const yes = span(t, 0.95, 1.2, 1.55, 1.95);
      const one = me.v[0] < 0.45;
      p.wink += one ? me.side * yes : 0;
      p.smile += (one ? 0.12 : 0.5) * yes;
      p.cheek += 0.5 * yes;
      p.awake = on;
    },
  },
  // In with it, hold it, and out: a moment longer.
  sigh: {
    name: "Sigh", long: 3.6, blinks: [],
    common: (is) => 0.2 + 0.4 * is.dreamy,
    run(t, p, me) {
      const fill = span(t, 0.05, 1.15, 1.25, 1.95);
      const out = span(t, 1.35, 2, 2.4, 3.4);
      p.size += 0.055 * fill - 0.02 * out;
      p.tall += 0.05 * fill - 0.065 * out;
      p.nod += 0.12 * fill - 0.13 * out;
      ears(p, 0.22 * fill - 0.4 * out);
      p.rock += 0.08 * me.side * out;
      p.gy += 0.6 * span(t, 0, 0.1, 1.2, 1.3) - 0.3 * out;
      p.gx += 0.3 * me.side * span(t, 0, 0.1, 1.2, 1.3);
      p.open -= 0.85 * span(t, 1.28, 1.55, 1.9, 2.3);
      p.upper += 0.14 * out;
      p.awake = span(t, 1, 1.2, 2.3, 2.5);
    },
  },
  // A little tune, to himself.
  hum: {
    name: "Hum", long: 3.8, blinks: [],
    common: (is) => 0.3 + 0.3 * is.dreamy + 0.3 * is.warm,
    run(t, p, me) {
      const on = span(t, 0, 0.5, 3, 3.7);
      const a = t * 5.2;
      p.awake = on;
      p.open -= 0.93 * span(t, 0.1, 0.4, 2.9, 3.2);
      p.smile += 0.6 * on;
      ears(p, -0.14 * on);
      p.nod += on * (0.1 + 0.06 * Math.sin(a));
      p.rock += 0.15 * on * Math.sin(a / 2) * me.side;
      p.tall += 0.028 * on * Math.sin(a - 0.8);
    },
  },
  // Wait, what does it say there? He draws back from it, one eye narrow and the other one large.
  notes: {
    name: "Raise an eye", long: 2.7, blinks: [0.6, 2.05],
    common: (is) => 0.45 + 0.3 * is.exact,
    run(t, p, me) {
      const s = me.side;
      const see = span(t, 0.05, 0.36, 0.56, 0.86);
      const on = span(t, 0.64, 0.98, 1.72, 2.3);
      p.nod += -0.13 * see + 0.15 * on;
      p.gy -= 0.6 * span(t, 0, 0.06, 1.74, 1.82);
      p.gx += s * (0.45 * span(t, 0, 0.06, 0.6, 0.68) + 0.15 * on);
      p.odd += s * 0.36 * on;
      p.high += 0.16 * on;
      p.lower += 0.16 * on;
      p.rock -= s * (0.27 * on - 0.05 * see);
      p.yaw -= s * 0.1 * on;
      p.x -= s * 0.05 * on;
      p.tall += 0.04 * on;
      p.size -= 0.03 * on;
      ear(p, s, 0.6 * on);
      ear(p, -s, -0.3 * on);
    },
  },

  // ------------------------------------------------------------ what only one of them does
  // Cairn. He looks at you, large and quiet. It takes as long as it takes.
  stare: {
    name: "Stare", long: 3.1, blinks: [[1.05, 2], [1.75, 1.6]],
    idea: "still", fits: (is) => 0.2 + 0.9 * is.heavy,
    run(t, p) {
      const on = span(t, 0.05, 0.8, 2.1, 2.95);
      p.still = on;
      p.awake = 1;
      p.size += 0.11 * on;
      p.tall -= 0.02 * on;
      p.nod -= 0.03 * on;
      p.shine += 0.3 * on;
      p.light += 0.05 * on;
      ears(p, 0.25 * on);
    },
  },
  // Cairn, a stone. He heaves himself over his own edge, falls down behind it, and once again; lies there; and all the way back.
  boulder: {
    name: "Roll over", long: 5.5, blinks: [2.3, 4.96],
    idea: "turn", fits: (is) => is.bare * is.ball * (0.35 + 0.95 * is.heavy),
    run(t, p, me) {
      const s = me.side;
      const roll = rolling(me.head);
      const there = t < 2.55;
      const go = there ? roll(t - 0.42) : TAU - roll(t - 3);
      p.roll = s * go;
      // The frame goes along with him, but not quite as fast as he does.
      p.dx = s * 0.42 * (go / TAU);
      p.still = 0.8 * span(t, 0, 0.2, 5, 5.4);
      p.awake = 1;
      // His eyes are on where he is going: in his own head that is another way every moment.
      const at = there ? span(t, 0, 0.08, 1.9, 2.05) : -span(t, 2.56, 2.64, 4.5, 4.7);
      p.gx += s * 0.75 * at * Math.cos(go);
      p.gy += 0.75 * at * Math.sin(go);
      // On his edge there is a moment when it could go either way.
      const edge = bell(Math.abs(Math.sin(go)) - 1, 0.3) * span(t, 0.5, 0.7, 4.4, 4.6);
      p.high += 0.15 * edge;
      const strain = span(t, 0.1, 0.4, 0.62, 0.9) + span(t, 2.62, 2.95, 3.18, 3.45);
      p.upper += 0.2 * strain;
      p.lower += 0.16 * strain;
      p.tall -= 0.05 * (bell(t - 0.25, 0.14) + bell(t - 2.8, 0.14));
    },
  },
  // Veil, the bold one. Eyes over the top, and there he goes: back over, up from below, and he stands.
  tumble: {
    name: "Tumble", long: 2.3, sure: [0.22, 1.24], blinks: [1.58],
    idea: "turn", fits: (is) => (0.5 + 0.5 * is.point + 0.35 * is.quick) * (1 - 0.6 * is.heavy) * (1 - 0.6 * is.long),
    cues: [[0.3, (me) => me.hop(0.44, 0.78)]],
    run(t, p, me) {
      const coil = span(t, 0, 0.24, 0.27, 0.36);
      p.still = 0.6;
      p.awake = 1;
      p.gy += 0.95 * span(t, 0, 0.06, 0.34, 0.5);
      p.nod -= 0.24 * coil;
      p.tall += -0.19 * coil + 0.08 * bell(t - 0.42, 0.09) - 0.07 * bell(t - 0.7, 0.14);
      p.over += TAU * glide(t, 0.28, 1.06);
      p.high += 0.16 * span(t, 1.04, 1.12, 1.4, 1.7);
      p.rock += me.side * 0.08 * bell(t - 1.26, 0.15);
      p.smile += 0.75 * span(t, 1.36, 1.56, 1.85, 2.2);
      p.cheek += 0.6 * span(t, 1.36, 1.56, 1.85, 2.2);
    },
  },
  // Bud finds the light: down small with his eyes shut, a seed; then up, long, towards it, and a slow sway.
  grow: {
    name: "Grow", long: 4, feel: ["curious", 0.34, 0.9], blinks: [[3.2, 1.4]],
    idea: "up", fits: (is) => 1.15 * is.limp * (1 - 0.7 * is.hangs),
    run(t, p, me) {
      const seed = span(t, 0.05, 0.5, 0.62, 1.05);
      const up = span(t, 0.7, 1.6, 2.85, 3.7);
      p.awake = 1;
      p.open -= 0.97 * span(t, 0.05, 0.35, 0.95, 1.3);
      p.tall += -0.18 * seed + 0.17 * up;
      p.size += -0.05 * seed + 0.02 * up;
      p.nod += -0.22 * seed + 0.32 * up;
      p.gy += 0.7 * span(t, 1.05, 1.3, 2.7, 3);
      p.crown += -0.32 * seed + 0.06 * up;
      p.light += 0.12 * up;
      ears(p, -0.5 * seed + 0.5 * up);
      const a = (t - 1.2) * 3.1;
      p.rock += 0.13 * up * Math.sin(a) * me.side;
      p.yaw += 0.12 * up * Math.sin(a - 0.8) * me.side;
      p.high += 0.08 * up;
    },
  },
  // Flare in a draught: he leans away from it, he is nearly out, and there he is again, higher than before.
  flicker: {
    name: "Flicker", long: 3.2, feel: ["happy", 0.42, 1.45], blinks: [2.6],
    fits: (is) => 1.6 * is.flame,
    cues: [[1.42, (me) => { me.kick("tall", 0.8); me.ripple(0.7); }]],
    run(t, p, me) {
      const s = me.side;
      const blown = span(t, 0.06, 0.4, 0.8, 1.1);
      const out = span(t, 0.75, 1.14, 1.3, 1.46);
      const up = span(t, 1.36, 1.62, 1.95, 2.75);
      const gust = 0.65 * Math.sin(t * 11) + 0.35 * Math.sin(t * 17 + 1);
      p.awake = 1;
      p.rock += s * (0.3 + 0.04 * gust) * blown;
      p.x += s * 0.04 * blown;
      p.tall += 0.03 * gust * blown - 0.24 * out + 0.07 * up;
      p.size += -0.12 * out + 0.03 * up;
      p.crown += (-0.12 + 0.14 * gust) * blown - 0.62 * out + 0.08 * up;
      p.light += 0.05 * gust * blown - 0.38 * out + 0.2 * up;
      p.shine -= 0.5 * out;
      p.gx -= s * 0.5 * span(t, 0, 0.08, 0.7, 0.8);
      p.open -= 0.3 * blown + 0.8 * out;
      p.slant -= 0.35 * span(t, 0.3, 0.6, 1.25, 1.4);
      p.nod += -0.12 * out + 0.12 * up;
      p.smile += span(t, 1.5, 1.72, 2.2, 2.8);
      p.cheek += 0.8 * span(t, 1.5, 1.72, 2.2, 2.8);
      p.high += 0.1 * up;
    },
  },
  // Winds up, twice round, and a little too far.
  whirl: {
    name: "Whirl", long: 2.7, sure: [0.24, 1.68], blinks: [1.88],
    idea: "turn", fits: (is) => (0.3 + 0.55 * is.quick + 0.5 * is.flame) * (1 - 0.5 * is.heavy) * (1 - 0.6 * is.limp),
    run(t, p, me) {
      const s = me.side;
      const wind = span(t, 0, 0.28, 0.3, 0.55);
      const fast = Math.sin(clamp((t - 0.3) / 1.2) * Math.PI);
      p.awake = 1;
      p.still = 0.7;
      p.gx += s * (0.9 * span(t, 0, 0.06, 0.3, 0.42));
      p.yaw += s * (-0.55 * wind + 2 * TAU * mix(glide(t, 0.28, 1.51), ease((t - 0.28) / 1.23), 0.45));
      p.tall += -0.11 * wind + 0.12 * fast;
      p.y += 0.06 * fast;
      p.crown += 0.12 * fast;
      p.rock += s * (0.1 * wind - 0.09 * bell(t - 1.6, 0.16));
      p.open -= 0.35 * fast;
      p.smile += 0.6 * span(t, 1.63, 1.83, 2.08, 2.53);
    },
  },
  // Kite, exact. A quarter, and still. A quarter, and still. Four of them, and he is where he was.
  quarter: {
    name: "Quarter turns", long: 3.6, blinks: [2.96],
    idea: "turn", fits: (is) => (1.1 * is.square + 0.35 * is.exact) * mix(0.55, 1, is.bare),
    run(t, p, me) {
      const s = me.side;
      p.still = 1;
      p.awake = 1;
      let whole = 0;
      for (let i = 0; i < 4; i++) {
        const a = 0.3 + i * 0.6;
        whole += ease((t - a) / 0.24) - 0.055 * bell(t - a + 0.07, 0.055);
        // First his eyes: there. Which way that is in his own head changes with every quarter.
        const look = span(t, a - 0.24, a - 0.19, a + 0.12, a + 0.2);
        const now = (i * Math.PI) / 2;
        p.gx += s * 0.7 * look * Math.cos(now);
        p.gy += 0.7 * look * Math.sin(now);
      }
      p.spin += s * (TAU / 4) * whole;
      p.size += 0.02 * span(t, 0.1, 0.4, 2.6, 2.9);
      p.smile += 0.35 * span(t, 2.9, 3.1, 3.25, 3.5);
    },
  },
  // Peach. Gone! Then two eyes over the edge. Nobody? Up again, a little pink about it.
  duck: {
    name: "Hide", long: 3.8, feel: ["shy", 0.42, 2.1], blinks: [2.34],
    idea: "under", fits: (is) => 0.25 + 0.5 * is.small + 0.15 * is.pair,
    run(t, p, me) {
      const s = me.side;
      p.sunk = 1;
      p.awake = 1;
      const down = ease((t - 0.14) / 0.42) * (1 - ease((t - 2.52) / 0.42));
      const peek = ease((t - 1.02) / 0.5) * (1 - ease((t - 2.62) / 0.36));
      const dip = bell(t - 2.5, 0.09);
      p.tall += 0.06 * bell(t - 0.1, 0.06) - 0.1 * bell(t - 0.3, 0.12) + 0.11 * bell(t - 2.78, 0.13);
      p.high += 0.18 * span(t, 0, 0.06, 0.3, 0.5) + 0.1 * peek;
      p.y -= 1.22 * down - 0.72 * peek + 0.1 * dip;
      p.size -= 0.36 * span(t, 0.4, 0.8, 0.95, 1.35);
      p.nod += 0.1 * peek;
      ears(p, -0.4 * down + 0.75 * peek);
      p.gx += s * (-0.95 * span(t, 1.36, 1.42, 1.78, 1.84) + 0.95 * span(t, 1.84, 1.9, 2.28, 2.34));
      p.yaw += s * (-0.24 * span(t, 1.42, 1.66, 1.8, 2.02) + 0.26 * span(t, 1.92, 2.16, 2.32, 2.6));
      p.rock += s * 0.12 * span(t, 2.75, 3.05, 3.2, 3.65);
      p.smile += 0.6 * span(t, 2.75, 3, 3.3, 3.65);
      p.cheek += 0.9 * span(t, 2.75, 3, 3.3, 3.65);
      p.gy -= 0.25 * span(t, 2.85, 3, 3.3, 3.6);
    },
  },
  // Dew is liquid all through. He presses himself to one side and lets go: over, and back, and over, and a little less each time.
  wobble: {
    name: "Wobble", long: 3.4, blinks: [2.9],
    fits: (is) => (0.75 * is.loose + 0.4 * is.point) * (1 - is.square),
    run(t, p, me) {
      const s = me.side;
      const press = span(t, 0, 0.32, 0.34, 0.56);
      const left = ease((t - 0.38) / 0.24) * Math.exp(-Math.max(0, t - 0.38) / 0.66) * (1 - ease((t - 1.8) / 0.9));
      const a = (t - 0.4) * TAU * 1.55;
      p.awake = 1;
      p.still = span(t, 0.1, 0.3, 1.9, 2.8);
      p.lean += s * (0.5 * left * Math.sin(a) - 0.16 * press);
      p.rock += s * (0.12 * left * Math.sin(a - 0.5) - 0.07 * press);
      p.tall += 0.09 * left * Math.cos(2 * a + 0.4) - 0.12 * press;
      ears(p, -0.4 * press);
      // His face is on it, and goes along late.
      p.gx -= s * 0.7 * left * Math.sin(a - 0.4);
      p.gy -= 0.4 * press;
      p.high += 0.16 * span(t, 0.34, 0.46, 1.2, 1.9);
      p.smile += 0.7 * span(t, 1.6, 2, 2.6, 3.2);
      p.cheek += 0.6 * span(t, 1.6, 2, 2.6, 3.2);
    },
  },
  // A drop hangs, longer and longer, lets go, and lands.
  drip: {
    name: "Drip", long: 3.2, sure: [0.7, 1.35], blinks: [[1.3, 1.2]],
    fits: (is) => 1.05 * is.point + 0.3 * is.loose * is.bare,
    cues: [[1, (me) => me.fall()], [1.2, (me) => me.ripple(0.45)]],
    run(t, p, me) {
      const hang = ease((t - 0.08) / 0.92) * (1 - ease((t - 1) / 0.3));
      p.awake = 1;
      p.y += t < 1 ? 0.28 * ease((t - 0.08) / 0.8) : 0;
      p.tall += 0.22 * hang;
      p.nod -= 0.2 * hang;
      p.gy -= 0.7 * span(t, 0.25, 0.4, 1.1, 1.2);
      p.high += 0.1 * hang;
      p.still = span(t, 0.7, 0.9, 1.9, 2.8);
      p.rock += 0.04 * me.side * hang * Math.sin(t * 4);
      p.smile += 0.5 * span(t, 1.7, 2, 2.5, 3);
    },
  },
  // Puff fills himself, right to the edge, and lets it all go: it blows him a little way off.
  breathe: {
    name: "Breathe", long: 4.2, feel: ["proud", 0.34, 1.9], blinks: [[3.3, 1.3]],
    idea: "air", fits: (is) => 1.3 * is.cloud + 0.4 * is.ball * is.bare,
    cues: [[2.02, (me) => me.kick("x", -me.side * 0.45)]],
    run(t, p, me) {
      const s = me.side;
      const fill = ease((t - 0.12) / 1.4) * (1 - ease((t - 1.84) / 0.62));
      const full = span(t, 1.2, 1.5, 1.84, 2);
      const out = span(t, 1.88, 2.36, 2.5, 3.55);
      p.awake = 1;
      p.size += 0.17 * fill + 0.006 * full * Math.sin(t * 40) - 0.05 * out;
      p.tall += -0.04 * fill - 0.05 * out;
      p.crown += 0.14 * fill - 0.12 * out;
      p.nod += 0.17 * fill - 0.06 * out;
      p.cheek += 1.1 * fill;
      p.high += 0.1 * span(t, 0.2, 0.8, 1.1, 1.4);
      p.gy += 0.3 * span(t, 0.1, 0.2, 1.8, 1.9);
      p.open -= 0.45 * full + 0.86 * span(t, 1.84, 2, 2.5, 2.9);
      p.lower += 0.16 * fill;
      p.x -= s * 0.07 * out;
      p.rock -= s * 0.13 * out;
      p.yaw += s * 0.16 * out;
      p.light += 0.08 * fill;
    },
  },
  // Reed in the wind: over, further, further than you would think. It drops, and he whips back and forth until it is over.
  bend: {
    name: "Bend", long: 4.3, blinks: [1.72, 3.5],
    fits: (is) => 1.3 * is.tall + 0.25 * is.stalk,
    run(t, p, me) {
      const s = me.side;
      const gust = 0.5 + 0.5 * Math.sin((t - 0.35) * 5.4);
      const b = ease((t - 0.08) / 1.2) * (1 - ease((t - 1.42) / 0.26));
      p.awake = 1;
      // His foot gives a little, his top gives a lot.
      p.lean += s * (0.4 + 0.07 * gust) * b;
      p.rock += s * (0.2 + 0.05 * gust) * b;
      p.yaw += s * 0.16 * b;
      p.tall += 0.05 * b;
      p.gx -= s * 0.6 * span(t, 0, 0.08, 1.38, 1.46);
      p.upper += 0.2 * b;
      p.lower += 0.2 * b;
      p.slack = 0.86 * span(t, 1.4, 1.5, 2.5, 3.9);
      p.still = span(t, 0.1, 0.3, 2.8, 3.9);
      p.high += 0.16 * span(t, 1.52, 1.64, 2.5, 3.2);
    },
  },
  // Up on his toes, and all the way round, with a stop at every side.
  lookout: {
    name: "Look out", long: 3.7, blinks: [2.92],
    idea: "turn", fits: (is) => 0.2 + 0.9 * is.tall,
    run(t, p, me) {
      const s = me.side;
      const up = span(t, 0.05, 0.42, 2.6, 3.1);
      let round = 0;
      for (const [i, a] of LOOKS.entries()) {
        round += ease((t - a) / 0.32);
        p.gx += s * 0.8 * span(t, a - 0.14, a - 0.09, a + 0.2, a + 0.3) * (i === 2 ? 0 : 1);
      }
      p.awake = 1;
      p.still = 0.8 * up;
      p.yaw += s * (TAU / 4) * round;
      p.tall += -0.07 * bell(t - 0.06, 0.08) + 0.14 * up;
      p.y += 0.05 * up;
      p.nod += 0.05 * up;
      p.upper += 0.12 * up;
      p.high += 0.1 * span(t, 0.1, 0.3, 0.6, 0.9);
    },
  },
  // Sol goes down behind the edge, takes his time, and comes up again brighter.
  sunrise: {
    name: "Sunrise", long: 4.6, feel: ["happy", 0.42, 2.1], blinks: [3.75],
    idea: "under", fits: (is) => is.bare * (0.3 + 0.5 * is.warm + 0.5 * is.flat),
    cues: [[2.75, (me) => me.ripple(0.5)]],
    run(t, p, me) {
      p.sunk = 1;
      p.awake = 1;
      const down = ease((t - 0.2) / 1.15);
      const up = ease((t - 1.75) / 1.35);
      p.y -= 1.16 * down * (1 - up);
      p.open -= 0.6 * span(t, 0.1, 0.9, 1.8, 2.9);
      p.upper += 0.1 * span(t, 0.1, 0.9, 1.8, 2.9);
      p.light += -0.2 * span(t, 0.2, 1.2, 1.7, 2.3) + 0.2 * span(t, 2, 3, 3.3, 4.4);
      p.nod += -0.1 * span(t, 0.1, 0.6, 1.2, 1.7) + 0.2 * span(t, 1.9, 2.8, 3.3, 4.2);
      // What is left of him is a line of light, that narrows and grows wide again before he is there.
      p.size += -0.42 * span(t, 0.95, 1.6, 1.75, 2.35) + 0.06 * span(t, 2.3, 3, 3.3, 4.2);
      p.smile += 0.9 * span(t, 2.6, 3.1, 3.5, 4.2);
      p.cheek += 0.8 * span(t, 2.6, 3.1, 3.5, 4.2);
      p.rock += 0.06 * me.side * Math.sin((t - 2.9) * 5) * span(t, 2.9, 3.1, 3.4, 4.2);
    },
  },
  // Drift swims: he draws himself thin and is up, opens, and sinks. Three strokes, none of them in a hurry.
  swim: {
    name: "Swim", long: 5, blinks: [[4.3, 1.5]],
    idea: "air", fits: (is) => 0.6 * is.flat + 0.5 * is.cloud + 0.35 * is.floats + 0.4 * is.dreamy,
    run(t, p, me) {
      const on = span(t, 0, 0.5, 4, 4.8);
      p.awake = on;
      p.still = on;
      p.open -= 0.38 * on;
      p.upper += 0.08 * on;
      for (let i = 0; i < 3; i++) {
        const a = 0.2 + i * 1.32;
        const pull = span(t, a, a + 0.3, a + 0.34, a + 0.95);
        const up = ease((t - a - 0.1) / 0.5) * (1 - ease((t - a - 0.6) / 1.05));
        const lean = i % 2 ? -1 : 1;
        p.tall += 0.15 * pull - 0.05 * span(t, a + 0.55, a + 0.95, a + 1, a + 1.4);
        p.y += 0.2 * up;
        p.nod += 0.16 * pull - 0.08 * span(t, a + 0.6, a + 0.9, a + 1, a + 1.4);
        p.rock += me.side * lean * 0.12 * up;
        p.x += me.side * lean * 0.045 * up;
        p.gy += 0.35 * pull;
      }
    },
  },

  // ------------------------------------------------------------ with what grows on his head
  // Did you hear that? One ear goes up and the rest of him after it; then the other one. No. Nothing.
  listen: {
    name: "Listen", long: 3.5, blinks: [2.72],
    idea: "ears", fits: (is) => is.pair * (0.35 + 0.7 * is.limp + 0.4 * is.stalk),
    run(t, p, me) {
      const s = me.side;
      const one = span(t, 0.06, 0.4, 1.24, 1.78);
      const two = span(t, 1.32, 1.7, 2.4, 2.98);
      ear(p, s, one - 0.5 * two);
      ear(p, -s, two - 0.5 * one);
      p.still = span(t, 0.1, 0.3, 2.3, 2.9);
      p.awake = 1;
      p.gx += s * (0.9 * span(t, 0, 0.06, 1.24, 1.3) - 0.9 * span(t, 1.28, 1.34, 2.3, 2.4));
      p.gy += 0.25 * span(t, 0, 0.06, 2.3, 2.4);
      // An ear that listens is held towards it: his face goes a little the other way.
      p.rock += s * (0.2 * span(t, 0.22, 0.66, 1.16, 1.66) - 0.22 * span(t, 1.46, 1.92, 2.32, 2.95));
      p.yaw += s * (-0.14 * span(t, 0.22, 0.66, 1.16, 1.66) + 0.16 * span(t, 1.46, 1.92, 2.32, 2.95));
      p.high += 0.1 * (one + two);
      p.upper += 0.1 * span(t, 0.6, 0.9, 1.1, 1.3);
      p.tall += 0.035 * (one + two);
    },
  },
  // All that he wears sinks, and he with it. Then something gets through to him from below, and up it goes again.
  wilt: {
    name: "Droop and perk up", long: 4.3, feel: ["happy", 0.36, 2.25], blinks: [[3.5, 1.3]],
    cues: [[2.08, (me) => me.ripple(0.6)]],
    idea: "up", fits: (is) => 1.1 * is.limp * (1 - 0.5 * is.hangs),
    run(t, p, me) {
      const s = me.side;
      const down = ease((t - 0.1) / 1.6) * (1 - ease((t - 2.04) / 0.76));
      const late = ease((t - 0.28) / 1.6) * (1 - ease((t - 2.14) / 0.76));
      const up = span(t, 2.16, 2.62, 2.95, 3.95);
      p.awake = span(t, 0.2, 0.4, 3, 3.3);
      p.still = down;
      ear(p, s, -0.85 * down + 0.6 * up);
      ear(p, -s, -0.85 * late + 0.6 * up);
      p.open -= 0.66 * span(t, 0.35, 1.45, 2, 2.3);
      p.upper += 0.12 * down;
      p.tall += -0.085 * down + 0.07 * up;
      p.nod += -0.2 * down + 0.17 * up;
      p.rock += s * 0.1 * down;
      p.light += -0.16 * down + 0.13 * up;
      p.gy += -0.5 * down + 0.5 * span(t, 2.2, 2.3, 2.8, 3);
      p.high += 0.12 * up;
      p.smile += 0.7 * span(t, 2.75, 3.05, 3.4, 4);
      p.cheek += 0.6 * span(t, 2.75, 3.05, 3.4, 4);
    },
  },
  // Ears over his eyes: he is not there. One of them lifts a little. Still somebody? And open.
  peekaboo: {
    name: "Peekaboo", long: 4.4, feel: ["happy", 0.42, 2.85], sure: [0.1, 3], blinks: [3.7],
    idea: "ears", fits: (is) => 1.7 * is.covers,
    run(t, p, me) {
      const s = me.side;
      const on = ease((t - 0.1) / 0.5);
      const off = ease((t - 2.72) / 0.54);
      const lift = span(t, 1.32, 1.68, 2.05, 2.35);
      p.awake = 1;
      p.still = on * (1 - off);
      p[s > 0 ? "foldL" : "foldR"] += on * (1 - off) - 0.5 * lift;
      p[s > 0 ? "foldR" : "foldL"] += ease((t - 0.18) / 0.5) * (1 - ease((t - 2.8) / 0.54));
      const open = span(t, 2.86, 3.3, 3.55, 4.15);
      p.perkL += 0.75 * open;
      p.perkR += 0.75 * open;
      p.tall += -0.06 * on * (1 - off) + 0.05 * open;
      p.nod += -0.12 * on * (1 - off) + 0.1 * open;
      p.rock += s * (0.05 * on * (1 - off) + 0.13 * lift);
      p.gx += s * 0.7 * span(t, 1.36, 1.46, 2, 2.1);
      p.high += 0.1 * lift + 0.2 * open;
      p.wide += 0.07 * open;
      p.smile += 0.8 * span(t, 3.05, 3.3, 3.7, 4.2);
      p.cheek += 0.8 * span(t, 3.05, 3.3, 3.7, 4.2);
    },
  },
  // They begin to turn. He looks up at them, and then there is no floor any more; a little way, and down.
  propeller: {
    name: "Take off", long: 4.3, sure: [0.6, 3.1], blinks: [3.6],
    idea: "air", fits: (is) => 1.1 * is.aloft * is.pair * Math.max(is.limp, 0.8 * is.stalk) * (1 - 0.6 * is.heavy),
    run(t, p, me) {
      const s = me.side;
      const x = clamp((t - 0.35) / 2.85);
      // Slowly at first, fast in the air, and out.
      const fast = Math.sin(x * Math.PI) ** 2;
      const up = ease((t - 1.05) / 0.75) * (1 - ease((t - 2.4) / 0.85));
      p.awake = 1;
      p.still = up;
      p.prop += s * TAU * 3 * cruise(x, 0.42);
      p.perkL -= 0.12 * fast;
      p.perkR -= 0.12 * fast;
      p.y += 0.27 * up;
      p.tall += -0.05 * bell(t - 0.95, 0.14) + 0.07 * span(t, 1.05, 1.4, 1.8, 2.5) - 0.05 * bell(t - 3.24, 0.14);
      p.rock += 0.05 * up * Math.sin(t * 3.4);
      p.yaw -= s * 0.1 * up;
      p.gy += 0.95 * span(t, 0.3, 0.38, 1.12, 1.22) - 0.75 * span(t, 1.2, 1.3, 2.7, 2.8);
      p.nod += 0.1 * span(t, 0.3, 0.7, 1, 1.4) - 0.12 * span(t, 1.3, 1.7, 2.5, 3);
      p.high += 0.16 * span(t, 0.95, 1.1, 2, 2.6);
      p.smile += 0.5 * span(t, 3.2, 3.45, 3.7, 4.1);
    },
  },
  // Light goes up to the ends: here, there, and both at once. He waits. Was that an answer?
  signal: {
    name: "Signal", long: 3.7, blinks: [3.1],
    idea: "light", fits: (is) => 1.25 * is.stalk + 0.55 * is.horns * is.pair * (1 - is.points) + 0.2 * is.flame,
    run(t, p, me) {
      const s = me.side;
      const [a, b] = [span(t, 0.18, 0.36, 0.42, 0.72), span(t, 0.66, 0.84, 0.9, 1.2)];
      const both = span(t, 1.14, 1.32, 1.46, 1.9) + 0.9 * span(t, 2.44, 2.6, 2.68, 3.2);
      p.awake = 1;
      p.still = span(t, 0, 0.2, 2.8, 3.3);
      p[s > 0 ? "tipL" : "tipR"] += a + both;
      p[s > 0 ? "tipR" : "tipL"] += b + both;
      ear(p, s, 0.35 * a + 0.4 * both);
      ear(p, -s, 0.35 * b + 0.4 * both);
      p.gy += 0.8 * span(t, 0, 0.08, 1.6, 1.68) + 0.35 * span(t, 1.72, 1.8, 2.36, 2.44);
      p.gx += s * (0.6 * span(t, 0, 0.08, 0.56, 0.62) - 0.6 * span(t, 0.58, 0.64, 1.06, 1.12) + 0.75 * span(t, 1.72, 1.8, 2.36, 2.44));
      p.rock += s * (0.07 * a - 0.07 * b + 0.1 * span(t, 1.74, 2.05, 2.3, 2.7));
      p.nod += 0.1 * span(t, 0.05, 0.4, 1.5, 2);
      p.tall += 0.03 * both;
      p.shine += 0.4 * both;
      p.high += 0.1 * span(t, 2.4, 2.52, 2.8, 3.2);
      p.smile += 0.5 * span(t, 2.7, 2.95, 3.1, 3.6);
    },
  },
  // A wave runs through all the points on his head, and back. His eyes go along with it.
  crest: {
    name: "A wave of points", long: 3.2, blinks: [2.5],
    idea: "light", fits: (is) => 1.5 * is.points + 0.9 * is.petals,
    run(t, p, me) {
      const s = me.side;
      const go = mix(-1.5, 1.5, smooth(0.12, 1.02, t)) * (t < 1.3 ? 1 : 0) + mix(1.5, -1.5, smooth(1.3, 2.2, t)) * (t < 1.3 ? 0 : 1);
      p.awake = 1;
      p.wave = s * go;
      p.waved = span(t, 0.05, 0.3, 2, 2.3);
      const on = span(t, 0, 0.12, 2.15, 2.3);
      p.gx += s * 0.75 * on * clamp(go, -1, 1);
      p.gy += 0.6 * on;
      p.rock += s * 0.11 * on * clamp(go, -1, 1);
      p.nod += 0.08 * on;
      p.tall += 0.02 * on;
      p.smile += 0.6 * span(t, 2.1, 2.35, 2.6, 3.05);
      p.cheek += 0.5 * span(t, 2.1, 2.35, 2.6, 3.05);
    },
  },
  // It gets dark: his petals draw in, and so does he. In the morning they come out again, one after the other, all the way round.
  bloom: {
    name: "Bloom", long: 5, feel: ["happy", 0.36, 2.7], blinks: [4.3], cues: [[2.5, (me) => me.ripple(0.6)]],
    idea: "up", fits: (is) => 1.6 * is.petals,
    run(t, p, me) {
      const s = me.side;
      const shut = ease((t - 0.12) / 1.15) * (1 - ease((t - 2.45) / 0.85));
      const up = span(t, 2.6, 3.25, 3.6, 4.6);
      p.awake = 1;
      p.still = shut;
      p.foldL += shut;
      p.foldR += shut;
      p.crown -= 0.56 * shut;
      p.perkL += 0.8 * up;
      p.perkR += 0.8 * up;
      p.wave = s * mix(-1.3, 1.3, smooth(2.7, 3.9, t));
      p.waved = 0.6 * span(t, 2.7, 2.95, 3.6, 3.95);
      p.open -= 0.97 * span(t, 0.35, 1, 2.6, 3);
      p.size += -0.05 * shut + 0.03 * up;
      p.tall += -0.05 * shut + 0.05 * up;
      p.nod += -0.17 * shut + 0.12 * up;
      p.rock += s * 0.07 * shut;
      p.light += -0.2 * shut + 0.14 * up;
      p.smile += 0.75 * span(t, 3.2, 3.5, 3.9, 4.7);
      p.cheek += 0.7 * span(t, 3.2, 3.5, 3.9, 4.7);
    },
  },
  // The lights over his head go after each other in a ring. He counts along, and catches them again where they belong.
  juggle: {
    name: "Juggle", long: 4.6, blinks: [4.1],
    idea: "drop", fits: (is) => 1.6 * is.orbs,
    run(t, p, me) {
      const s = me.side;
      const x = clamp((t - 0.3) / 3.3);
      const on = span(t, 0.2, 0.8, 3, 3.65);
      const one = me.head.parts.length < 2; // that one comes past his face as well
      const a = TAU * (one ? 2 : 3) * mix(x, ease(x), 0.55);
      p.awake = 1;
      p.still = 0.5 * on;
      p.chase += on;
      p.lap = (s * a) / TAU;
      p.gx += 0.75 * on * Math.sin(a) * s;
      p.gy += on * (one ? 0.9 * Math.cos(a) : 0.65 + 0.3 * Math.cos(a));
      p.rock += 0.09 * on * Math.sin(a - 0.7) * s;
      p.nod += 0.12 * on + 0.03 * on * Math.cos(a - 0.7);
      p.yaw += 0.1 * on * Math.sin(a - 0.5) * s;
      p.high += 0.1 * on;
      const got = span(t, 3.5, 3.75, 3.95, 4.5);
      p.tipL += 0.8 * got;
      p.tipR += 0.8 * got;
      p.nod += 0.06 * got;
      p.smile += 0.65 * got;
      p.cheek += 0.5 * got;
    },
  },
  // Eyes shut, a tune in his head, and what he wears keeps time: one, two, one, two, both.
  conduct: {
    name: "Keep time", long: 4.1, blinks: [], idea: "ears", fits: (is) => is.pair * (0.3 + 0.7 * is.limp + 0.65 * is.stalk),
    run(t, p, me) {
      const on = span(t, 0, 0.45, 3, 3.6);
      const a = t * me.beat * 0.92;
      const w = Math.sin(a) * me.side;
      p.awake = on;
      p.open -= 0.93 * span(t, 0.1, 0.4, 3.05, 3.3);
      p.smile += 0.55 * on;
      ear(p, 1, on * (0.15 + 0.5 * w));
      ear(p, -1, on * (0.15 - 0.5 * w));
      p.rock += 0.12 * on * Math.sin(a - 0.5) * me.side;
      p.nod += on * (0.07 + 0.035 * Math.cos(2 * a));
      const last = span(t, 3.06, 3.3, 3.45, 4);
      p.perkL += 0.6 * last;
      p.perkR += 0.6 * last;
      p.high += 0.12 * last;
      p.nod += 0.06 * last;
    },
  },
  // As a wet dog does it: down, eyes shut, and everything flies. Then he looks as if he had not.
  shake: {
    name: "Shake it off", long: 2.7, blinks: [2.25], idea: "ears", fits: (is) => is.pair * is.limp * (0.75 + 0.35 * is.quick),
    run(t, p, me) {
      const on = ease((t - 0.3) / 0.3) * (1 - ease((t - 0.85) / 0.75));
      const a = (t - 0.3) * TAU * 2.7;
      p.awake = 1;
      p.open -= 0.95 * span(t, 0.12, 0.3, 1.25, 1.5);
      p.nod -= 0.2 * span(t, 0, 0.34, 1, 1.5);
      p.tall -= 0.07 * span(t, 0, 0.34, 0.9, 1.4);
      p.rock += 0.17 * on * Math.sin(a) * me.side;
      p.yaw += 0.36 * on * Math.sin(a - 0.5) * me.side;
      ear(p, 1, 0.3 * on * Math.sin(a - 1.2) * me.side);
      ear(p, -1, -0.3 * on * Math.sin(a - 1.2) * me.side);
      const after = span(t, 1.4, 1.7, 2, 2.5);
      p.nod += 0.07 * after;
      p.high += 0.09 * after;
      p.gx += 0.6 * me.side * span(t, 1.6, 1.66, 2.05, 2.12);
    },
  },

  // ------------------------------------------------------------ with nothing on his head
  // A drop of light comes out of the top of him and he keeps it there: easy, easy. Then up with it, and in again.
  balance: {
    name: "Balance", long: 5, feel: ["proud", 0.3, 2.7], sure: [0.4, 4], blinks: [4.5],
    cues: [[4.04, (me) => { me.ripple(0.6); me.kick("tall", -1); }]],
    idea: "drop", fits: (is) => is.bare * (1 - is.point) * (1 - 0.6 * is.cloud) * (0.85 + 0.3 * is.flat),
    run(t, p, me) {
      const s = me.side;
      const on = ease((t - 0.3) / 0.75) * (1 - ease((t - 4) / 0.24));
      const fade = 1 - 0.75 * smooth(1.2, 3.1, t);
      const w = Math.sin((t - 1.05) * 3.7) * s * span(t, 1.05, 1.5, 2.6, 3.25);
      p.awake = 1;
      p.still = span(t, 0, 0.3, 3.9, 4.3);
      p.ride = 1;
      p.out += on;
      // It rolls a little to one side, and he is under it before it falls.
      p.mx = 0.21 * w * fade;
      p.my = mix(-0.3, 0, ease((t - 0.3) / 0.7)) + thrown(t - 3.4, 0.42, 0.6);
      p.x += 0.11 * w * fade;
      p.rock -= 0.13 * Math.sin((t - 1.3) * 3.7) * s * fade * span(t, 1.2, 1.6, 2.6, 3.2);
      p.gy += 0.95 * span(t, 0.1, 0.2, 2.9, 3) + 0.9 * span(t, 3.4, 3.48, 4, 4.1);
      p.gx += 0.7 * w * fade;
      p.nod += 0.1 * span(t, 0.1, 0.5, 2.8, 3.1) + 0.12 * span(t, 3.42, 3.6, 3.9, 4.2);
      p.tall += -0.05 * bell(t - 0.42, 0.12) - 0.07 * bell(t - 3.36, 0.1) + 0.05 * bell(t - 3.52, 0.09);
      // Look at that.
      const proud = span(t, 2.86, 3.02, 3.26, 3.4);
      p.smile += 0.75 * proud + 0.75 * span(t, 4.2, 4.4, 4.6, 4.95);
      p.cheek += 0.7 * proud + 0.6 * span(t, 4.2, 4.4, 4.6, 4.95);
      p.high += 0.1 * span(t, 0.2, 0.4, 1, 1.4);
    },
  },
  // One thought goes round him, and round again: high behind him, and low in front, so that it never comes before his face. He
  // tries to keep it in sight, until it is his.
  orbit: {
    name: "A thought goes round", long: 5, blinks: [4.6], cues: [[4.16, (me) => me.ripple(0.55)]],
    idea: "drop", fits: (is) => (0.3 + 0.5 * is.bare) * (1 - is.orbs) * (1 - 0.5 * is.long) * (1 - 0.6 * is.hangs),
    run(t, p, me) {
      const s = me.side;
      const x = clamp((t - 0.25) / 4);
      // Out from behind him, twice round, and in again behind him: softly off, and softly home.
      const a = Math.PI + s * TAU * 2 * cruise(x);
      const far = ease((t - 0.25) / 0.7) * (1 - ease((t - 3.6) / 0.65));
      p.awake = 1;
      p.still = 0.4 * span(t, 0, 0.3, 4, 4.5);
      p.out += ease((t - 0.25) / 0.5) * (1 - ease((t - 3.85) / 0.4));
      // Where there are words beside him he makes room for it.
      const there = Math.min(0, me.room - 0.84) * span(t, 0, 0.7, 3.8, 4.6);
      p.x += there;
      p.mx = 0.7 * far * Math.sin(a) + there;
      p.mz = 0.7 * mix(1, far, 0.5) * Math.cos(a);
      p.my = far * (0.02 - 0.47 * Math.cos(a));
      const eyes = span(t, 0.45, 0.75, 3.85, 4.05);
      p.gx += 0.95 * Math.sin(a + 0.25 * s) * eyes;
      p.gy += eyes * (0.1 - 0.75 * Math.cos(a + 0.25 * s));
      p.yaw += 0.24 * Math.sin(a - 0.35 * s) * eyes;
      p.rock += 0.09 * Math.sin(a - 0.6 * s) * eyes;
      p.nod += eyes * (0.04 - 0.13 * Math.cos(a - 0.35 * s));
      const got = span(t, 4.16, 4.34, 4.5, 4.98);
      p.high += 0.16 * span(t, 4.08, 4.18, 4.35, 4.65);
      p.light += 0.14 * got;
      p.smile += 0.6 * got;
    },
  },

  // ------------------------------------------------------------ with the colours in him
  // He shuts his eyes and stirs: all his colours run round in him, once, twice. When he looks up it has become clear.
  stir: {
    name: "Stir the colours", long: 3.9, blinks: [3.5], cues: [[2.75, (me) => me.ripple(0.5)]],
    idea: "colour", fits: (is) => 1.25 * is.two + 0.25 + 0.2 * is.dreamy,
    run(t, p, me) {
      const s = me.side;
      const on = span(t, 0.05, 0.6, 2.2, 2.9);
      const a = s * TAU * 2 * glide(t, 0.15, 2.75);
      p.awake = 1;
      p.still = on;
      p.stir += a;
      p.open -= 0.95 * span(t, 0.05, 0.35, 2.45, 2.75);
      // His head goes round with it, as a glass in a hand.
      p.rock += 0.15 * on * Math.sin(a);
      p.nod += 0.13 * on * Math.cos(a) - 0.05 * on;
      p.x += 0.035 * on * Math.sin(a);
      p.light += 0.08 * on + 0.1 * span(t, 2.6, 2.85, 3, 3.6);
      p.high += 0.17 * span(t, 2.68, 2.86, 3.1, 3.6);
      p.wide += 0.05 * span(t, 2.68, 2.86, 3.1, 3.6);
      ears(p, -0.22 * on + 0.45 * span(t, 2.62, 2.86, 3.1, 3.7));
      p.nod += 0.1 * span(t, 2.6, 2.95, 3.15, 3.7);
      p.smile += 0.4 * span(t, 3, 3.2, 3.4, 3.8);
    },
  },
  // On the one hand. On the other hand. No: the first. What he leans to takes over in him.
  weigh: {
    name: "Weigh it up", long: 4.1, blinks: [2.72, 3.6],
    idea: "colour", fits: (is) => 1.1 * is.two + 0.4 * is.flat + 0.35 * is.square, common: (is) => 0.25 + 0.35 * is.exact + 0.2 * is.heavy,
    run(t, p, me) {
      const s = me.side;
      const a = span(t, 0.1, 0.62, 1.02, 1.55);
      const b = span(t, 1.2, 1.75, 2.15, 2.62);
      const c = span(t, 2.6, 2.95, 3.35, 3.95);
      p.rock += s * (0.27 * a - 0.29 * b + 0.15 * c);
      p.x += s * (0.07 * a - 0.07 * b + 0.03 * c);
      p.half += s * (a - b + c);
      p.gx += s * (0.85 * span(t, 0, 0.07, 1.08, 1.14) - 0.85 * span(t, 1.14, 1.2, 2.2, 2.28));
      p.gy -= 0.18 * span(t, 0, 0.07, 2.2, 2.28);
      p.yaw += s * (0.16 * a - 0.17 * b);
      p.upper += 0.16 * (a + b);
      p.odd += s * 0.12 * (b - a);
      ear(p, s, 0.45 * (a + c));
      ear(p, -s, 0.45 * b);
      p.tall -= 0.025 * (a + b);
      // That one: a nod, and a second one after it.
      p.nod -= 0.2 * bell(t - 2.98, 0.13) + 0.13 * bell(t - 3.32, 0.13);
      p.high += 0.1 * c;
      p.smile += 0.45 * span(t, 2.95, 3.15, 3.45, 3.9);
    },
  },
  // It goes nearly out in him. Then somebody blows on it, and it catches.
  kindle: {
    name: "Rekindle", long: 4.4, blinks: [], cues: [[2.42, (me) => me.ripple(0.7)]],
    idea: "still", fits: (is) => 0.2 + 0.45 * is.heavy + 0.25 * is.dreamy + 0.15 * is.warm,
    run(t, p, me) {
      const low = ease((t - 0.1) / 1.25) * (1 - ease((t - 2.32) / 0.5));
      const one = span(t, 1.42, 1.7, 1.75, 2.2);
      const up = span(t, 2.4, 2.85, 3.1, 4.2);
      p.awake = 1;
      p.still = low;
      p.light += -0.34 * low + 0.12 * one + 0.2 * up;
      p.open -= 0.72 * low - 0.3 * one;
      p.shine += -0.4 * low + 0.6 * up;
      p.nod += -0.13 * low + 0.12 * up;
      p.tall += -0.05 * low + 0.05 * up;
      p.size += -0.02 * low + 0.03 * up;
      p.crown -= 0.14 * low;
      ears(p, -0.55 * low + 0.4 * up);
      p.gy += -0.35 * low + 0.25 * up;
      p.rock += me.side * 0.06 * low;
      p.high += 0.1 * up;
      p.tipL += 0.7 * up;
      p.tipR += 0.7 * up;
      p.smile += 0.55 * span(t, 2.95, 3.25, 3.6, 4.2);
      p.cheek += 0.5 * span(t, 2.95, 3.25, 3.6, 4.2);
    },
  },

  // ------------------------------------------------------------ with where he is
  // Tick, tick, tick along the line, as on an old typewriter; back in one go, and the last word.
  carriage: {
    name: "Typewriter", long: 4.1, blinks: [3.55],
    idea: "line", fits: (is) => 0.75 * is.square + 0.55 * is.exact + 0.3 * is.flat * is.bare,
    run(t, p, me) {
      // Where there are words beside him his line ends before them.
      const from = Math.min(-0.3, me.room - 0.5 - 0.62);
      const wide = Math.min(0.3, me.room - 0.52) - from;
      let x = 0;
      let tick = 0;
      for (let i = 0; i < 6; i++) {
        const a = 0.5 + i * 0.26;
        x += ease((t - a) / 0.14) / 6;
        tick += bell(t - a - 0.05, 0.06);
      }
      const go = ease((t - 0.02) / 0.42);
      const back = ease((t - 2.16) / 0.55);
      const home = ease((t - 2.95) / 0.45);
      p.awake = 1;
      p.still = span(t, 0, 0.2, 3, 3.6);
      p.x += from * go + wide * x * (1 - back) - from * home;
      p.tall -= 0.045 * tick;
      p.nod -= 0.05 * tick + 0.08 * span(t, 0.1, 0.5, 1.9, 2.2);
      p.gx += 0.6 * span(t, 0.42, 0.5, 2, 2.08) - 0.85 * span(t, 0, 0.06, 0.34, 0.42) - 0.85 * span(t, 2.08, 2.14, 2.6, 2.7) + 0.5 * span(t, 2.86, 2.92, 3.3, 3.4);
      p.gy -= 0.25 * span(t, 0.42, 0.5, 2, 2.08);
      // He leans into it on the long way back.
      p.rock -= 0.13 * span(t, 2.1, 2.4, 2.45, 2.8) - 0.05 * span(t, 0, 0.2, 0.25, 0.5);
      p.upper += 0.14 * span(t, 0.4, 0.7, 2, 2.3);
      p.smile += 0.3 * span(t, 3.3, 3.5, 3.7, 4);
    },
  },
  // Down, and up again over there. Not there. Down, and up on the other side. And then where he was.
  elsewhere: {
    name: "Pop up elsewhere", long: 5, blinks: [4.45], sure: [0.1, 4.2],
    idea: "under", fits: (is) => 0.3 + 0.4 * is.small + 0.35 * is.quick,
    run(t, p, me) {
      const s = me.room < 1 ? -1 : me.side;
      const [near, far] = me.room < 1 ? [-0.62, -0.16] : [0.58, -0.52];
      p.sunk = 1;
      p.awake = 1;
      p.still = 1;
      const under = 1.24 * (ease((t - 0.12) / 0.42) * (1 - ease((t - 0.95) / 0.42)) + ease((t - 1.92) / 0.36) * (1 - ease((t - 2.62) / 0.42)) + ease((t - 3.42) / 0.36) * (1 - ease((t - 4.02) / 0.46)));
      // There he only looks over the edge.
      const half = 0.5 * (span(t, 0.95, 1.37, 1.92, 2.28) + span(t, 2.62, 3.04, 3.42, 3.78));
      p.y -= under + half;
      ears(p, 1.1 * half - 0.2 * under);
      p.x += Math.abs(near) * s * (ease((t - 0.56) / 0.3) - ease((t - 2.3) / 0.3)) + (me.room < 1 ? far : far * s) * (ease((t - 2.3) / 0.3) - ease((t - 3.76) / 0.26));
      p.high += 0.16 * span(t, 0, 0.07, 0.3, 0.5) + 0.1 * span(t, 1, 1.3, 1.8, 2) + 0.1 * span(t, 2.7, 3, 3.3, 3.5);
      p.gx += s * (0.9 * span(t, 1.3, 1.36, 1.62, 1.68) - 0.9 * span(t, 1.62, 1.68, 1.95, 2.02)) - s * (0.9 * span(t, 2.98, 3.04, 3.36, 3.42));
      p.yaw += s * (0.2 * span(t, 1.34, 1.56, 1.66, 1.84) - 0.2 * span(t, 3.02, 3.22, 3.34, 3.5));
      p.tall += -0.06 * bell(t - 0.2, 0.09) + 0.06 * bell(t - 4.3, 0.14);
      p.smile += 0.65 * span(t, 4.3, 4.5, 4.65, 4.95);
      p.cheek += 0.6 * span(t, 4.3, 4.5, 4.65, 4.95);
    },
  },
  // He takes one breath too many, and he is off the ground. Oh. He lets a little go, and a little more.
  balloon: {
    name: "Balloon", long: 5, blinks: [[4.3, 1.4]],
    idea: "air", fits: (is) => 0.5 * is.cloud + 0.45 * is.floats + 0.35 * is.ball * is.bare * (1 - is.heavy) + 0.2 * is.loose,
    run(t, p, me) {
      const s = me.side;
      const full = ease((t - 0.1) / 1.1) * (1 - 0.5 * ease((t - 2.55) / 0.4) - 0.5 * ease((t - 3.35) / 0.45));
      const up = ease((t - 0.85) / 1.2) * (1 - 0.5 * ease((t - 2.6) / 0.65) - 0.5 * ease((t - 3.4) / 0.75));
      p.awake = 1;
      p.still = up;
      p.size += 0.12 * full;
      p.tall += -0.03 * full + 0.03 * up;
      p.y += 0.29 * up;
      p.x += 0.05 * s * Math.sin((t - 0.9) * 1.7) * up;
      p.rock += 0.09 * s * Math.sin((t - 0.9) * 1.7 - 0.6) * up;
      p.cheek += 0.9 * full;
      p.high += 0.2 * span(t, 1.15, 1.3, 2.3, 2.6);
      p.wide += 0.07 * span(t, 1.15, 1.3, 2.3, 2.6);
      p.gy += 0.4 * span(t, 0.1, 0.2, 1.05, 1.15) - 0.85 * span(t, 1.15, 1.23, 2.2, 2.3) - 0.5 * span(t, 3, 3.1, 3.9, 4);
      p.gx += s * 0.5 * span(t, 1.6, 1.66, 2.1, 2.16);
      p.nod += 0.08 * full - 0.12 * span(t, 1.2, 1.6, 2.2, 2.7);
      // Each time he lets go, his eyes do too.
      p.open -= 0.8 * (span(t, 2.5, 2.7, 2.8, 3.05) + span(t, 3.32, 3.52, 3.65, 3.95));
      p.smile += 0.45 * span(t, 4, 4.3, 4.5, 4.9);
    },
  },

  // ------------------------------------------------------------ small things that happen to anybody
  // It comes, it comes. There it is. He is more startled than anybody else.
  sneeze: {
    name: "Sneeze", long: 3.1, sure: [0.5, 1.7], blinks: [2.2, 2.62],
    cues: [[1.34, (me) => { me.ripple(1); me.kick("tall", -1.9); }]],
    common: (is) => 0.25 + 0.35 * is.small + 0.2 * is.quick,
    run(t, p, me) {
      const s = me.side;
      const one = span(t, 0.1, 0.48, 0.56, 0.76);
      const two = span(t, 0.68, 1.12, 1.18, 1.33);
      const out = span(t, 1.24, 1.38, 1.44, 1.86);
      p.awake = 1;
      p.still = span(t, 0.1, 0.4, 1.7, 2.1);
      p.nod += 0.15 * one + 0.3 * two - 0.36 * out;
      p.tall += 0.04 * one + 0.1 * two - 0.1 * out;
      p.size += 0.03 * two;
      p.open -= 0.5 * one + 0.72 * two + 0.97 * span(t, 1.2, 1.3, 1.56, 1.72);
      p.lower += 0.2 * (one + two);
      p.slant -= 0.2 * two;
      p.z += 0.12 * out;
      p.rock += s * 0.05 * two;
      p.crown -= 0.1 * out;
      ears(p, -0.3 * two - 0.4 * out + 0.55 * span(t, 1.6, 1.8, 2.1, 2.7));
      const oh = span(t, 1.62, 1.74, 2.1, 2.6);
      p.high += 0.22 * oh;
      p.wide += 0.08 * oh;
      p.rock -= s * 0.09 * span(t, 1.7, 2, 2.3, 2.8);
      p.smile += 0.4 * span(t, 2.3, 2.5, 2.65, 3);
    },
  },
  // Up and back, as long as he gets, everything shut; and slowly down out of it.
  yawn: {
    name: "Yawn", long: 4.1, blinks: [[3.05, 1.5], 3.6],
    common: (is) => 0.1 + 0.6 * is.dreamy + 0.25 * is.heavy,
    run(t, p, me) {
      const s = me.side;
      const on = ease((t - 0.15) / 1.05) * (1 - ease((t - 1.85) / 0.95));
      const held = span(t, 1.05, 1.3, 1.75, 2);
      p.awake = 1;
      p.still = on;
      p.nod += 0.3 * on - 0.1 * span(t, 2.2, 2.7, 2.9, 3.6);
      p.tall += 0.15 * on - 0.055 * span(t, 2.1, 2.6, 2.9, 3.7);
      p.rock += s * (0.12 * on - 0.05 * span(t, 2.2, 2.7, 3, 3.7));
      p.open -= 0.55 * span(t, 0.2, 0.7, 0.8, 1) + 0.96 * span(t, 0.75, 1.1, 2.1, 2.7);
      p.cheek += 0.9 * held;
      p.slant -= 0.3 * held;
      p.perkL -= 0.4 * on;
      p.perkR -= 0.4 * on;
      p.upper += 0.2 * span(t, 2.3, 2.7, 3.2, 3.9);
      p.light -= 0.06 * on;
    },
  },
  // One. Two. Three. He counts them, a nod for each, and it comes out right.
  count: {
    name: "Count", long: 3.2, blinks: [2.2],
    common: (is) => 0.3 + 0.5 * is.exact + 0.2 * is.square,
    run(t, p, me) {
      const s = me.side;
      const on = span(t, 0, 0.25, 1.95, 2.3);
      let at = 0;
      let nod = 0;
      for (let i = 0; i < 3; i++) {
        at += i ? ease((t - 0.62 * i - 0.02) / 0.1) : 0;
        nod += bell(t - 0.34 - 0.62 * i, 0.11);
      }
      p.awake = on;
      p.gx += s * on * (0.8 - 0.8 * at);
      p.gy -= on * 0.25;
      p.yaw += s * on * 0.2 * (1 - (ease((t - 0.62) / 0.4) + ease((t - 1.24) / 0.4)));
      p.nod += -0.14 * nod - 0.06 * on;
      p.tall -= 0.03 * nod;
      ears(p, -0.14 * nod + 0.35 * span(t, 2.05, 2.35, 2.55, 3.1));
      p.upper += 0.16 * on;
      const sum = span(t, 2.05, 2.35, 2.55, 3.1);
      p.nod += 0.13 * sum;
      p.gy += 0.5 * span(t, 2, 2.08, 2.4, 2.5);
      p.high += 0.12 * sum;
      p.rock += s * 0.09 * sum;
      p.smile += 0.5 * span(t, 2.4, 2.6, 2.8, 3.15);
    },
  },
  // What only he does, and always the same: three small things in an order nobody else has.
  habit: { name: "His habit", long: 4, blinks: [], make: (me) => improvise({ ...me, ...me.habit }), run() {} },
  // Nothing that has a name: a few small things after each other, never the same twice. What they are is up to him (`beats`).
  muse: { name: "Muse", long: 4, blinks: [], common: () => 3, make: (me) => improvise(me), run() {} },

  // ------------------------------------------------------------ the loading dots
  // His eyes close, and he sinks together into one long drop of light, no wider than he was. It gathers in three places, as a
  // thread of water does, and lets go; light runs along the three; they run together again and he rises out of that. His eyes
  // open last. Nothing goes from its place in all this, so it can be as quick as it is and still be quiet.
  dots: { name: "Loading dots", long: 3, blinks: [], make: dotted, run() {} },
};
/** waves: how often light runs along them. beat: how long it takes, for no two in a list go in step. deep: he comes up from under the edge. */
function dotted({ waves = 2, beat = DOTS.beat, deep = false }) {
  const act = {
    beat, long: 0, down: 0, join: 0, sure: [0.05, 0], blinks: [],
    /** They come down, and then they run together. */
    end(down, join) {
      act.down = down;
      act.join = join;
      act.sure[1] = join + 0.42;
      act.long = join + 0.85;
    },
    /** Whoever is asked for something else does not wait for the light to come by, but three drops he has to be first. */
    hurry(t) { if (t < act.down) act.end(Math.max(t, DOTS.there), Math.max(t, DOTS.there) + 0.1); },
    run(t, p) {
      const back = t - act.join;
      p.still = 1 - ease((back - 0.35) / 0.4);
      p.awake = 1;
      // He gathers himself, and gives.
      p.tall += -0.05 * bell(t - 0.05, 0.035) + 0.075 * bell(back - 0.33, 0.055) - 0.035 * bell(back - 0.47, 0.06);
      p.open -= 0.97 * ease(t / 0.1) * (1 - ease((back - 0.25) / 0.15));
      p.there -= ease((t - 0.06) / 0.09) * (1 - ease((back - 0.18) / 0.1));
      p.crown -= ease(t / 0.17) * (1 - ease((back - 0.13) / 0.24));
      p.round += ease((t - 0.01) / 0.16) * (1 - ease((back - 0.15) / 0.18));
      p.drop += ease((t - 0.02) / 0.24) * (1 - ease((back - 0.06) / 0.25));
      p.home += ease((t - 0.02) / (deep ? 0.55 : 0.24)) * (1 - ease((back - 0.06) / 0.25));
      p.part += ease((t - 0.13) / 0.19) * (1 - ease(back / 0.17));
      p.light += 0.12 * ease((t - 0.1) / 0.25) * (1 - ease(back / 0.35));
    },
  };
  // As soon as the last of them is down again.
  const all = DOTS.there + (waves - 1 + 2 * DOTS.late + DOTS.hop) * beat;
  act.end(all - 0.1, all);
  return act;
}
const LOOKS = [0.58, 1.14, 1.42, 1.98]; // when he turns: at his own back he does not stay long

// ---------------------------------------------------------------- somebody at work
const FADE = 0.4; // how long an act that is broken off takes to let go, and longer when he is far from home
const ONWARDS = 0.6; // broken off in a turn he goes on when no more than so much of it is left, or else back
const whole = (a, more = 0.5) => Math.sign(a) * TAU * Math.floor(Math.abs(a) / TAU + more);
const PUSH = 0.08; // how long he pushes himself off the ground for a hop
const CATCH = TAU * 2.6; // and how firmly his weight is caught when he comes down
const GATHER = 1.15; // from all of him to his head, in seconds
const HEAD = ["yaw", "nod", "roll", "headX", "headUp", "headZ", "headSquash"];
const BODY = ["x", "z", "turn", "tilt", "pitch", "twist", "leanX", "leanZ", "wide", "chest"];
const long = (x, y, z) => Math.sqrt(x * x + y * y + z * z);

/**
 * Lets a Soul work. Call `step(dt)` before `soul.step(...)`, and draw `pictures(painter, gpu)` instead of `soul.picture(gpu)`.
 * seed: two with another seed never think alike. small: 1 in a line of text, 0 on a stage: how much larger his eyes are.
 * room: how many heads he may reach to the right of his middle; there the words begin.
 */
export function createWorker(soul, { seed = 1 + Math.random() * 999, small = 0, room = Infinity, tempo = 1, dots = true } = {}) {
  let head, me, favourites, habit, pace, loose, run, bounce;
  const w = createWeight();
  /** Who he is. On a stage he may have turned into somebody else since. */
  function be(name) {
    head = headOf(name);
    me = thinkerOf(name);
    const is = likeness(name);
    // Of all small things there are he has about eight: by those you know him.
    const taste = random(seedOf(head.build) + 5);
    favourites = Object.keys(beats).map((k) => [k, beats[k][1](is) * mix(0.5, 1.5, taste())]).filter(([, v]) => v > 0.25).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k);
    habit = { side: taste() < 0.5 ? -1 : 1, v: [taste(), 0.3, taste(), taste()], favourites: favourites.filter((k) => !PLAIN.includes(k)).slice(0, 5) };
    pace = me.tempo * tempo;
    loose = createLoose(head, me);
    run = dropColours(head);
    settle(soul.stance.skin?.bounce ?? usual.bounce);
  }
  /** How much he swings on after a movement. What he keeps of his life then is in the timing. */
  function settle(much) {
    bounce = much;
    const { quick = 1, loose: slack = 1 } = head.build.nature ?? {};
    w.of(mix(1, quick * me.tempo, 0.55), slack, bounce, mix(1, 0.74, likeness(head.name).long));
    loose.calm(bounce);
  }
  be(soul.name);
  /** Not while he turns into somebody else, nor in the one moment in which that is done and `be` has not heard of it yet. */
  const himself = () => !soul.rig.next && soul.name === head.name;
  const view = { ...head.view }; // what the camera looks at
  const rnd = random(seed + 11);
  // Seeds that follow each other are as far apart in this as they can be: no two in a list go in step.
  const apart = (k) => (Math.abs(seed) * 0.6180339887 + k) % 1;
  const tick = mix(0.92, 1.08, apart(0.3)); // how quick the light goes along his dots
  const slow = 0.45 * apart(0.1); // how long it takes him to begin on new work
  const goal = new Aim();
  const own = new Aim();
  const Y = w.y; // where all of him is, in the order of `AT`

  let clock = 0;
  let on = false; // he works, or is on his way there
  let phase = null; // "in": his body goes into his head, "out": it comes back
  let since = 0;
  let gone = 0;
  let near = 0; // how far the camera has come
  // Changing his mind halfway (half). from: where on the new way he began; gone, near: how far he and the camera were then, gv, nv: and how
  // fast they went; time, long: how long each still takes. v, w: how fast they go now. own: how much of what is loose on him was still his
  // to move then.
  const turn = { half: false, age: 0, from: 0, gone: 0, near: 0, gv: 0, nv: 0, time: 1, long: 1, v: 0, w: 0, own: 1 };
  let hand = 1; // and how much of it is now: on his way out it comes to rest, for the engine goes on with it from nought
  let work = null; // what kind of work it is, if anybody said so
  let until = 0;
  let asked = null;
  let heard = 0; // from then on he does what he is asked
  let leaving = false; // he has been asked to stop
  let next = null; // who he has been asked to turn into
  let here = 0; // until then he has only just come, and looks at you
  let layers = [];
  const recent = [];
  let more = 0; // how often he stays with what he is at, before something of his own
  let patience = 7;
  let waited = 0; // since his last dots
  let coloured = -9;
  // A hop. high: how far his middle is off its place, and how fast it goes; y of that is his chin, flat is how far he is pressed flat.
  const air = { on: 0, t: 0, high: 0, v: 0, g: 0, go: 0, y: 0, flat: 0 }; // on: 1 he pushes himself off, 2 he flies, 3 he is down and gives
  const lid = { at: -9, slow: 1, next: 1.5 };
  // How he keeps within the picture. near, back: how much of his size is left when he steps back; under, lower: how much less
  // high he goes; beside, aside: how much less far to the right.
  const fit = { x: 1, y: 1, most: 0, at: -1, near: 1, back: 1, under: 0, lower: 0, beside: 0, aside: 0 };
  const gone_ = { is: -1, x: 0, y: 0, z: 0 }; // how fast the drop goes that is out of him, and whether it rides on him (-1: there is none)
  const calm = { yaw: 0.08, rock: -0.03, nod: 0, gx: 0, gy: 0, look: 1 };
  const now = { R: new Float64Array(9), x: 0, y: 0, z: 0, yaw: 0, nod: 0, roll: 0, tall: 1, size: 1, shut: 0, sunk: 0, round: 0, drop: 0, part: 0, home: 0, run: 0, bob: 0, until: 0, wave: 0, waved: 0, perkL: 0, perkR: 0, foldL: 0, foldR: 0, tipL: 0, tipR: 0, prop: 0, chase: 0, lap: 0, stir: 0, half: 0, mx: 0, my: 0, mz: 0, ride: 0 };

  const blink = (slow = 1) => {
    if (clock - lid.at < 0.3 * lid.slow) return;
    lid.at = clock;
    lid.slow = slow;
  };
  const hop = (high, long) => {
    if (air.on === 1 || air.on === 2) return;
    // The calmer he is the lower he hops, and he still lands on the beat.
    air.g = (8 * high * mix(0.55, 1, bounce)) / (long / pace) ** 2;
    air.go = (air.g * (long / pace)) / 2;
    air.on = 1;
    air.t = 0;
    w.kick("tall", 0.3 * air.go);
  };
  /** He lets go of where he hangs, and falls from there. */
  const fall = () => {
    air.high += Y[AT.y];
    air.v = w.speed("y");
    air.g = 13;
    air.on = 2;
    w.set("y", 0);
  };
  function fly(dt) {
    air.t += dt;
    if (air.on === 1) {
      // Nothing leaves the ground at once: first he pushes himself off.
      air.v = Math.min(air.go, air.v + (air.go / PUSH) * dt);
      if (air.t >= PUSH) air.on = 2;
    } else if (air.on === 2) {
      air.v -= air.g * dt;
      if (air.high + air.v * dt <= 0) {
        air.on = 3;
        air.t = 0;
      }
    } else {
      // Down. His weight goes on as fast as it came, and is caught softly.
      air.v -= CATCH * (CATCH * air.high + 1.15 * ease(air.t / 0.07) * air.v) * dt;
      if (air.t > 0.9) air.on = air.high = air.v = 0;
    }
    air.high += air.v * dt;
    // All of him goes on at first; a moment later his chin is back where it stands, and the rest of him presses him flat.
    const chin = air.on === 3 ? mix(1, 0.22, ease(air.t / 0.13)) : 1;
    air.y = air.high * chin;
    air.flat = air.high * (1 - chin);
  }
  const feel = (to, deep) => {
    soul.feel(to, to === "calm" ? 1 : Math.min(1, taking(head, to, deep) / (head.build.moody ?? 0.7)));
    coloured = clock;
  };

  // ------------------------------------------------------------ what he does next
  const current = () => (layers.length && !layers.at(-1).going ? layers.at(-1) : null);
  const sure = (d) => d && d.act.sure && d.t > d.act.sure[0] && d.t < d.act.sure[1];
  function letGo(d) {
    if (!d || d.going) return;
    d.going = clock;
    let far = Math.abs(d.at.y);
    for (const k of ANGLES) {
      // What is nearly round goes on, what has only begun goes back.
      d.end[k] = whole(d.at[k], ONWARDS);
      far = Math.max(far, Math.abs(d.end[k] - d.at[k]) / Math.PI);
    }
    d.fade = FADE + 0.4 * Math.min(far, 1.15);
    if (d.felt) feel("calm");
  }
  function begin(name) {
    letGo(current());
    const knows = { side: room < 1 && name === "boulder" ? -1 : rnd() < 0.5 ? -1 : 1, v: [rnd(), rnd(), rnd(), rnd()], beat: me.beat, bounce: me.bounce, head, room, small, favourites, habit, hop, fall, kick: w.kick, ripple: (much) => soul.ripple(much) };
    if (name === "dots") Object.assign(knows, { beat: DOTS.beat * tick, waves: work === "wait" ? 5 : 2, deep: now.y < -0.3 * head.size });
    const act = acts[name].make?.(knows) ?? acts[name];
    const d = {
      name, act, t: 0, going: 0, fade: FADE, felt: false, light: 0, cue: 0, blink: 0,
      end: { roll: 0, over: 0, yaw: 0, spin: 0, prop: 0, stir: 0 }, at: { y: 0, roll: 0, over: 0, yaw: 0, spin: 0, prop: 0, stir: 0 },
      me: knows,
    };
    if (name === "dots") waited = 0;
    layers.push(d);
    recent.unshift(name);
    recent.length = Math.min(recent.length, 3);
  }
  function choose() {
    if (asked) {
      const name = asked;
      // While a colour is on its way over his face the drops wait: that is half a second at most.
      const front = soul.front ?? soul.stance.turning.skin;
      if (name === "dots" && front > 0.75 && front < 2.3) {
        letGo(current());
        return;
      }
      asked = null;
      return begin(name);
    }
    // Rather something he has not done just now, and never what he did last.
    const pick = (list) => {
      const fresh = list.filter((a) => !recent.includes(a));
      const from = fresh.length ? fresh : list.filter((a) => a !== recent[0]);
      return from[Math.floor(rnd() * from.length)];
    };
    const his = () => pick(me.own) ?? pick(me.shared);
    // Now and then he is the three dots for a moment, whatever he is at: not by the clock, but never long after each other.
    if (dots && work !== "wait" && waited > patience && clock - coloured > 1.8) {
      patience = work ? 10 + 7 * rnd() : 12 + 9 * rnd();
      return begin("dots");
    }
    if (work) {
      const { main, near, also } = kinds[work];
      if (recent[0] !== main) return begin(main);
      // Something that goes with it, or something of himself.
      if (more > 0) {
        more -= 1;
        return begin(pick(near));
      }
      more = rnd() < 0.65 ? 1 : 0;
      const what = pick(rnd() < 0.2 ? me.shared : also);
      return begin(what === "own" ? his() : what);
    }
    // One in two or three is something only he does.
    if (more > 0) {
      more -= 1;
      return begin(pick(me.shared));
    }
    more = rnd() < 0.5 ? 1 : 2;
    return begin(his());
  }

  // ------------------------------------------------------------ what he aims for
  /** Between acts, and underneath them, he is never quite still. */
  function live(p) {
    const much = 1 - p.still;
    const deep = clock * 0.27 * pace + seed;
    const u = deep % 1;
    // In quicker than out, and a rest after.
    const breath = u < 0.4 ? ease(u / 0.4) : 1 - ease((u - 0.4) / 0.5);
    p.tall += 0.02 * (breath - 0.4) * mix(0.5, 1, much);
    p.size += 0.008 * breath;
    p.rock += much * (0.024 * drift(clock * 0.8, seed) + calm.rock);
    p.yaw += much * (0.07 * drift(clock * 0.66, seed + 5) + calm.yaw);
    p.nod += much * (0.045 * drift(clock * 0.9, seed + 9) + calm.nod + 0.02 * breath);
    if (clock > calm.look && !layers.length) {
      const home = Math.abs(calm.gx) + Math.abs(calm.gy) > 0.1 ? 0.8 : 0.3;
      if (rnd() < home) calm.gx = calm.gy = 0;
      else {
        // Mostly at the words beside him, sometimes up, sometimes nowhere.
        const where = rnd();
        calm.gx = where < 0.55 ? 0.5 + 0.4 * rnd() : -0.8 + 0.8 * rnd();
        calm.gy = where < 0.55 ? -0.1 * rnd() : 0.5 * rnd();
        if (rnd() < 0.5) blink();
      }
      calm.look = clock + (calm.gx ? 0.7 + rnd() * 1.2 : 1.1 + rnd() * 2);
    }
    if (layers.length) calm.gx = calm.gy = 0;
    p.gx += calm.gx;
    p.gy += calm.gy;
    p.yaw += 0.2 * calm.gx;
    p.nod += 0.14 * calm.gy;
  }
  /** Whether he is about to blink in what he does. */
  function blinks() {
    const d = current();
    const lids = d?.act.blinks[d.blink];
    return lids !== undefined && (lids[0] ?? lids) - d.t < 0.9;
  }
  function aim(dt) {
    const p = goal.ease();
    let first = true; // nobody has aimed for anything yet
    for (let i = layers.length - 1; i >= 0; i--) {
      const d = layers[i];
      const { act, at } = d;
      const dots_ = d.name === "dots";
      if (dots_ && (asked || leaving || next)) act.hurry(d.t);
      d.t += dt * (dots_ ? clamp(pace, 1, 1.1) : pace); // nobody is slow in this, not even a stone
      const much = (d.going ? 1 - ease((clock - d.going) / d.fade) : 1) * (1 - ease((d.t - act.long + 0.3) / 0.3));
      if (d.t >= act.long || (d.going && much <= 0)) {
        if (d.felt && !d.going) feel("calm");
        // Round is where he was.
        for (const k of ANGLES) if (k !== "roll") w.shift(k, -(d.going ? d.end[k] : whole(at[k])));
        layers.splice(i, 1);
        if (!layers.length) rest();
        continue;
      }
      if (!d.going) {
        while (act.cues && d.cue < act.cues.length && act.cues[d.cue][0] <= d.t) act.cues[d.cue++][1](d.me);
        while (d.blink < act.blinks.length) {
          const lids = act.blinks[d.blink];
          const slow = typeof lids !== "number";
          if (!((slow ? lids[0] : lids) <= d.t)) break;
          d.blink++;
          blink(slow ? lids[1] : 1);
          lid.next = Math.max(lid.next, clock + 1.1 + 0.9 * rnd());
        }
        if (act.feel) {
          const [to, how, when] = act.feel;
          if (!d.felt && d.t >= when && d.t < act.long - 0.9) {
            d.felt = true;
            // What he cannot take in colour he takes in light.
            d.light = 0.3 * (how - taking(head, to, how));
            feel(to, how);
          }
          if (d.felt && d.t > act.long - 0.55) {
            d.felt = false;
            feel("calm");
          }
        }
      }
      if (first && much >= 1) {
        // So it is nearly always: one act, and all of it.
        act.run(d.t, p, d.me);
        if (d.felt) p.light += d.light;
        for (let j = 0; j < 6; j++) at[ANGLES[j]] = p[ANGLES[j]];
        at.y = p.y;
      } else {
        act.run(d.t, own.ease(), d.me);
        if (d.felt) own.light += d.light;
        p.add(own, much);
        for (let j = 0; j < 6; j++) {
          const k = ANGLES[j];
          at[k] = own[k];
          p[k] += mix(d.going ? d.end[k] : whole(own[k]), own[k], much);
        }
        at.y = own.y;
      }
      first = false;
    }
  }
  /** After an act: a pause, and he sits a little differently from before. */
  function rest() {
    const wait = work ? kinds[work].rest : me.rest;
    until = Math.max(until, clock + (wait * (1.3 + rnd() * 1.6)) / pace);
    calm.yaw = (rnd() < 0.62 ? 1 : -1) * (0.05 + 0.1 * rnd());
    calm.rock = (rnd() < 0.5 ? 1 : -1) * (0.02 + 0.045 * rnd());
    calm.nod = 0.05 * (rnd() - 0.4);
    calm.look = clock + 0.5 + rnd();
  }

  // ------------------------------------------------------------ into his head, and out again
  /** The way in or out from its beginning; `halfway` from where he is, and with the speed he has. */
  function begins(way, halfway) {
    phase = way;
    turn.age = 0;
    turn.half = halfway;
    turn.own = halfway ? hand : 1;
    if (!halfway) {
      since = turn.from = turn.v = turn.w = 0;
      return;
    }
    const all = way === "in" ? 1 : 0;
    Object.assign(turn, { gone, near, gv: turn.v, nv: turn.w, time: 0.45 + 0.5 * Math.abs(all - gone) });
    turn.long = way === "in" ? turn.time + 0.35 : Math.max(0.45, turn.time - 0.15);
    since = turn.from = GATHER - (way === "in" ? 0.1 : 0.04) - turn.time;
  }
  /** One line from a, with the speed v it had there, to b, where it comes to rest. */
  const onwards = (a, v, b, long) => {
    const u = Math.min(1, turn.age / long);
    return clamp(b + (a - b) * (1 - u * u * (3 - 2 * u)) + v * long * u * (1 - u) ** 2);
  };
  function pass(dt) {
    since += dt;
    turn.age += dt;
    const t = since;
    const p = goal;
    const g = gone;
    const n = near;
    if (phase === "in") {
      gone = turn.half ? onwards(turn.gone, turn.gv, 1, turn.time) : into(t);
      near = turn.half ? onwards(turn.near, turn.nv, 1, turn.long) : nearer(t);
      hand = mix(turn.own, 1, ease(turn.age / 0.3));
      turn.v = (gone - g) / dt;
      turn.w = (near - n) / dt;
      const gather = span(t, 0, 0.14, 0.2, 0.42);
      const drink = span(t, 0.3, 0.62, 0.86, 1.08);
      p.tall += -0.07 * gather + 0.07 * drink;
      p.nod += -0.13 * gather + 0.1 * drink;
      p.y += 0.05 * drink;
      p.open -= 0.96 * span(t, 0.02, 0.2, 0.84, 1.02);
      p.still = 0.8;
      // Asked while he comes in he may lie on the floor still: from there he goes up as any weight does.
      for (const k in far) p[k] += far[k] * (1 - ease((t - turn.from) / 0.75));
      if (t >= GATHER - 0.1 && t - dt < GATHER - 0.1) {
        w.kick("size", 1.1);
        soul.ripple(0.6);
      }
      if (t >= GATHER + 0.36) {
        phase = null;
        gone = near = 1;
        until = clock + 0.2 + 0.5 * rnd();
      }
    } else {
      gone = turn.half ? onwards(turn.gone, turn.gv, 0, turn.time) : 1 - outOf(t);
      near = turn.half ? onwards(turn.near, turn.nv, 0, turn.long) : further(t);
      const last = Math.max(turn.from, GATHER - 0.55);
      hand = turn.own * (1 - ease((t - last) / Math.max(0.05, GATHER - 0.05 - last)));
      turn.v = (gone - g) / dt;
      turn.w = (near - n) / dt;
      const gather = span(t, 0, 0.16, 0.2, 0.5);
      p.tall += -0.09 * gather + 0.05 * span(t, 0.24, 0.5, 0.7, 1);
      p.nod += -0.12 * gather + 0.07 * span(t, 0.3, 0.6, 0.8, 1.05);
      p.open -= 0.96 * span(t, 0.02, 0.18, 0.8, 1);
      p.still = 1;
      if (t >= GATHER - 0.14 && t - dt < GATHER - 0.14) {
        // His weight is back.
        soul.body?.push("squash", -0.95);
        soul.loose?.push("bellyY", -0.7);
        soul.ripple(0.4, "belly");
      }
      if (t >= GATHER) {
        phase = null;
        gone = near = 0;
        on = false;
        layers = [];
        release();
      }
    }
  }
  /** His head as the engine has it now: from there he goes on, without a jump. */
  function take() {
    const b = soul.body;
    const v = (k) => b.v?.[b.at[k]] ?? 0;
    const roll = b.get("roll");
    const [, hh] = head.half;
    const u = head.size;
    w.set("rock", roll, v("roll"));
    w.set("yaw", b.get("yaw"), v("yaw"));
    w.set("nod", b.get("nod"), v("nod"));
    w.set("tall", b.get("headSquash"), v("headSquash"));
    w.set("x", (b.get("headX") + roll * hh * 0.85 - head.way(roll)) / u, v("headX") / u);
    // (Tilted he stands higher on his corner by himself, `stand`: that is not counted twice.)
    const tall = b.get("headSquash");
    w.set("y", (b.get("headUp") + hh * (tall - 1) - Math.abs(roll) * 0.03 - Math.abs(b.get("nod")) * 0.02 - head.over(roll) * tall + head.lift(0)) / u, v("headUp") / u);
    w.set("z", (b.get("headZ") - b.get("nod") * hh * 0.7) / u, v("headZ") / u);
    for (const [mine, his] of [["gx", "gazeX"], ["gy", "gazeY"], ["open", "open"], ["upper", "upper"], ["lower", "lower"], ["slant", "slant"], ["cheek", "cheek"], ["wide", "eyeW"], ["high", "eyeH"], ["odd", "odd"], ["shine", "glow"], ["light", "light"]]) {
      w.set(mine, b.get(his), v(his));
    }
    w.set("smile", 0);
    w.set("wink", 0);
    w.set("spin", 0);
    w.set("lean", 0);
    w.set("over", 0);
    // Broken off on his way in he may be no more than a head so far, and what grows on it not out yet: he goes on from there.
    gone = soul.stance.only ?? 0;
    w.set("crown", soul.stance.crown ?? 1);
    for (const k in far) far[k] = Y[AT[k]] * smooth(0.25, 0.6, Math.abs(Y[AT[k]]));
    loose.still();
  }
  // His head in the engine's own terms (`HEAD`), and how fast each of these goes.
  const far = { x: 0, y: 0, z: 0, rock: 0 }; // where he was when he was asked, if that was far from where he is to be
  const told = new Float64Array(HEAD.length);
  const speed = new Float64Array(HEAD.length);
  function tell(dt) {
    const hh = soul.rig.now?.half[1] ?? head.half[1];
    for (let i = 0; i < 7; i++) speed[i] = told[i];
    told[0] = now.yaw;
    told[1] = now.nod;
    told[2] = now.roll;
    told[3] = now.x - now.roll * hh * 0.85;
    told[4] = now.y - hh * (now.tall - 1) + Math.abs(now.roll) * 0.03 + Math.abs(now.nod) * 0.02;
    told[5] = now.z + now.nod * hh * 0.7;
    told[6] = now.tall;
    for (let i = 0; i < 7; i++) speed[i] = dt > 0 ? (told[i] - speed[i]) / dt : 0;
  }
  /** And he has it back, with the speed it has. */
  function release() {
    soul.lead(null);
    const b = soul.body;
    HEAD.forEach((k, i) => {
      b.set(k, told[i]);
      if (b.v) b.v[b.at[k]] = speed[i];
    });
    soul.put({ only: 0, y: 0, crown: 1 });
  }

  // ------------------------------------------------------------ and his head gets there
  function move(dt) {
    const much = soul.stance.skin?.bounce ?? usual.bounce;
    if (much !== bounce) settle(much);
    clock += dt;
    waited += dt;
    // While he turns into somebody else he does nothing else.
    if (soul.becoming) letGo(current());
    else if (soul.name !== head.name) be(soul.name);
    if (!phase && on && !soul.becoming) {
      const d = current();
      if (next) {
        if (d?.name !== "dots" || d.t > d.act.join + 0.4) {
          letGo(d);
          if (!now.sunk) {
            soul.become(...next);
            next = null;
          }
        }
      } else if (leaving) {
        // His drops first run together, and he comes up from under the edge; then there is room for his body.
        if (d?.name === "dots" && d.t < d.act.join + 0.36) asked = null;
        else {
          letGo(d);
          if (!now.sunk) {
            leaving = false;
            begins("out");
          }
        }
      } else if (asked && clock > here && clock >= heard && !(asked === "notice" ? sure(d) : d?.name === "dots")) choose();
      else if (!layers.length && clock >= until && !(asked && clock < heard)) choose();
    }
    aim(dt);
    if (phase) pass(dt);
    live(goal);
    if (clock > lid.next) {
      // When what he does has a blink of its own coming, that will do.
      if (goal.awake < 0.3 && !phase && !blinks()) blink();
      lid.next = clock + (rnd() < 0.16 ? 0.34 : 2.2 + rnd() * 3.4);
    }
    w.step(dt, goal);
    if (air.on) fly(dt);
    stand(dt);
  }
  function stand(dt) {
    const u = head.size;
    const rock = Y[AT.rock];
    const over = rock + goal.roll;
    const rests = head.over(over); // so high is his middle over what he lies on
    now.tall = clamp(Y[AT.tall] + (air.flat * u) / rests, 0.62, 1.34);
    now.size = clamp(Y[AT.size], 0.3, 1.4);
    now.roll = over + Y[AT.spin];
    now.yaw = Y[AT.yaw];
    now.nod = Y[AT.nod] + Y[AT.over];
    // He rolls over what he lies on, so his middle rises over his own corners and goes along to that side.
    let x = u * (Y[AT.x] + goal.dx) + head.way(rock);
    // What keeps him from the words and within the picture comes softly, however suddenly he goes that way.
    const soft = dt > 0 ? 1 - Math.exp(-dt / 0.03) : 1;
    if (room < 9) {
      const reach = x / u + (head.over(now.roll + Math.PI / 2) * now.size) / Math.sqrt(now.tall) / u - room;
      fit.beside += (u * 0.5 * (reach + Math.sqrt(reach * reach + 0.0012)) - fit.beside) * soft;
      fit.aside += (fit.beside - fit.aside) * soft;
      x -= fit.aside;
    }
    now.x = x;
    now.y = u * (Y[AT.y] + goal.dy + air.y) + rests * now.tall - head.lift(0);
    // Who carries a lot on his head does not get as high: he stays in the picture.
    const out = u * (Y[AT.y] + air.y) + (head.top - head.low) * now.tall * now.size * mix(1, Y[AT.crown], 0.3) - (u * ((ROOM / 2) * head.room - 0.16) + head.centre - head.low);
    const less = 0.5 * (out + Math.sqrt(out * out + 0.007));
    fit.under += (less - fit.under) * soft;
    fit.lower += (fit.under - fit.lower) * soft;
    now.y -= fit.lower;
    now.z = u * Y[AT.z];
    const lids = (clock - lid.at) / lid.slow;
    now.shut = lids < 0 || lids > 0.29 ? 0 : lids < 0.1 ? smooth(0, 0.1, lids) : 1 - smooth(0.125, 0.29, lids);
    // Under the edge he stays under it until he is all the way up.
    now.sunk = goal.sunk > 0.5 || (now.sunk && now.y < -0.1 * u) ? 1 : 0;
    now.round = clamp(goal.round);
    now.drop = goal.drop;
    now.part = clamp(goal.part);
    now.home = goal.home;
    now.run = 0;
    if (now.round > 0) for (let i = layers.length - 1; i >= 0; i--) if (layers[i].name === "dots") {
      const { t, act } = layers[i];
      now.bob = (t - DOTS.there) / act.beat;
      now.until = (act.down - DOTS.there) / act.beat;
      now.run = smooth(DOTS.there, DOTS.there + 0.14, t) * (1 - smooth(act.down, act.join, t));
    }
    now.perkL = Y[AT.perkL];
    now.perkR = Y[AT.perkR];
    now.foldL = Y[AT.foldL];
    now.foldR = Y[AT.foldR];
    now.tipL = Y[AT.tipL];
    now.tipR = Y[AT.tipR];
    now.prop = Y[AT.prop];
    now.chase = Y[AT.chase];
    now.stir = Y[AT.stir];
    now.half = Y[AT.half];
    // What is still to be seen of something when nobody asks for it any more stays where it was, and what flew comes to rest.
    now.waved = goal.waved;
    if (goal.waved > 0) now.wave = goal.wave;
    if (goal.chase > 0) now.lap = goal.lap;
    if (goal.out > 0) {
      if (dt > 0) {
        // Only what was there already has a speed.
        const seen_ = gone_.is === goal.ride ? 1 / dt : 0;
        gone_.x = (goal.mx - now.mx) * seen_;
        gone_.y = (goal.my - now.my) * seen_;
        gone_.z = (goal.mz - now.mz) * seen_;
      }
      now.mx = goal.mx;
      now.my = goal.my;
      now.mz = goal.mz;
      now.ride = gone_.is = goal.ride;
    } else if (gone_.is >= 0) {
      const left = Math.exp(-dt / 0.07);
      now.mx += gone_.x * dt;
      now.my += gone_.y * dt;
      now.mz += gone_.z * dt;
      gone_.x *= left;
      gone_.y *= left;
      gone_.z *= left;
      if (Y[AT.out] < 0.01) gone_.is = -1;
    }
    turned(now);
    tell(dt);
    if (dt > 0) loose.step(dt, now);
  }
  /** On a white page more light would only make him pale. */
  const shining = () => {
    const light = Y[AT.light];
    return light > 1 ? 1 + (light - 1) * mix(0.3, 1, soul.stance.night) : light;
  };

  /** How far out it is what grows on him. Before he is a drop all of it has gone in, however late it is by its own weight. */
  const crowned = () => Math.max(0, Y[AT.crown]) * (1 - smooth(0.3, 0.96, now.round));

  /** What the engine is told, every step it makes. Somebody who is only a head hears no more than that. */
  function tellHead() {
    for (let i = 0; i < 7; i++) soul.told[i] = told[i];
    soul.told[7] = shining();
    soul.crown = crowned();
  }
  function lead(_, pose, dt) {
    const b = soul.body;
    const drive = (k, v) => {
      b.set(k, v);
      pose[k] = v;
    };
    HEAD.forEach((k, i) => drive(k, told[i]));
    const smile = Y[AT.smile];
    // Who turns into somebody else shuts his eyes by himself.
    const eyes = himself() ? drive : (k, v) => (pose[k] = v);
    eyes("gazeX", Y[AT.gx]);
    eyes("gazeY", Y[AT.gy]);
    eyes("open", clamp(Y[AT.open] - 0.62 * smile) * (1 - now.shut));
    eyes("upper", Y[AT.upper]);
    eyes("lower", Y[AT.lower]);
    eyes("slant", Y[AT.slant]);
    eyes("bend", 1.45 * smile);
    eyes("cheek", Y[AT.cheek]);
    eyes("eyeW", Y[AT.wide] * (1 + 0.18 * smile));
    eyes("eyeH", Y[AT.high]);
    eyes("odd", Y[AT.odd]);
    eyes("glow", Y[AT.shine]);
    drive("light", shining());
    drive("eyes", clamp(Y[AT.there]));
    // What is left of his body stands straight: nothing of it may carry his head along.
    // (Whatever way he was turned when he was asked, that is the last of it that runs out.)
    for (const k of BODY) if (gone >= 1) drive(k, Math.abs(b.get(k)) > 1e-3 ? b.get(k) * Math.exp(-dt / 0.12) : 0); else pose[k] = mix(pose[k], 0, clamp(gone * 2));
    if (gone >= 1) drive("squash", 1 + (b.get("squash") - 1) * Math.exp(-dt / 0.12));
    else pose.squash = mix(pose.squash, 1, clamp(gone * 2));
    drive("breathDeep", 1 - gone);
    soul.put(gone >= 1 ? { only: gone, y: -(soul.aloft ?? 0), crown: crowned() } : { only: gone, crown: crowned() });
  }

  // ------------------------------------------------------------ what the brush gets
  const mine = new Float32Array(SIZE); // his own numbers, so that drawing twice changes nothing
  /** His eyes as they are here: larger and closer together when he is small, and they blink when he means to. */
  function face(U) {
    const { eyes } = head.build;
    const smile = Y[AT.smile];
    const lids = now.shut;
    const large = eyes?.size ?? 1;
    const big = 0.146 * mix(large, Math.max(large, me.eyes[0]), small);
    const wide = big * (eyes?.wide ?? 1) * Y[AT.wide] * (1 + 0.18 * smile) * (1 + 0.14 * lids);
    const high = big * (eyes?.high ?? 1) * (0.198 / 0.146) * Y[AT.high];
    const odd = Y[AT.odd];
    let i = slots.uFace;
    U[i] = Y[AT.cheek];
    U[i + 1] = clamp(Y[AT.there]);
    U[i + 3] = eyes?.y ?? -0.02;
    i = slots.uGaze;
    U[i] = kept(Y[AT.gx] * 0.3, now.yaw, 0.43);
    U[i + 1] = kept((Y[AT.gy] - 0.12 * lids) * 0.24, now.nod, 0.46);
    U[i + 2] = Y[AT.shine] * (1 - 0.6 * lids);
    U[i + 3] = (eyes?.apart ?? 0.5) * mix(1, me.eyes[1], small);
    for (let d = -1; d < 2; d += 2) {
      const lidAt = d < 0 ? slots.uLidL : slots.uLidR;
      const formAt = d < 0 ? slots.uFormL : slots.uFormR;
      const more = 1 + d * odd;
      // One eye shut in a smile: -1 his right, 1 his left.
      const shut = clamp(d * Y[AT.wink]);
      U[lidAt] = clamp(Y[AT.open] - 0.62 * smile) * (1 - lids) * (1 - 0.95 * shut);
      U[lidAt + 1] = clamp(Y[AT.upper] + Math.max(0, -d * odd) * 0.5, 0, 0.9);
      U[lidAt + 2] = clamp(Y[AT.lower], 0, 0.9);
      U[lidAt + 3] = Y[AT.slant];
      U[formAt] = wide * mix(1, more, 0.5);
      U[formAt + 1] = high * more * (1 - 0.25 * shut);
      U[formAt + 2] = mix(1.45 * smile - 0.5 * lids * (1 - Math.min(1, 1.45 * smile)), 1.15, shut);
      U[formAt + 3] = 0;
    }
  }
  /** How far the picture goes to a side of its middle, and up and down, in heads. */
  const frame = { x: ROOM / 2, y: ROOM / 2 };
  /** The edge he goes under: just below his chin. */
  const floor = () => head.hover + head.big * (head.seat[1] - 0.14 * head.size);
  /** What stays where it is when he goes back a little: the middle of the picture, or the edge he is behind. */
  const edge = () => (now.sunk ? floor() : view.middle);
  const bead = { x: 0, y: 0, z: 0, r: 0 };
  /**
   * Nothing of him ever leaves the picture, whatever grows on him and whatever he does with it: where he would reach over its
   * edge all of him gets a little smaller, as if he took a step back. Says how much is left of him then.
   */
  function fitting(U) {
    const H = slots.uHead;
    const x = U[H + 12];
    const y = U[H + 13];
    fit.x = 1 / (view.size * (frame.x - 0.09));
    fit.y = 1 / (view.size * (frame.y - 0.09));
    fit.most = 0;
    const [a, b, c] = head.half;
    reaches(x + head.high * U[H + 4], y + head.high * U[H + 5], 0);
    reaches(x, y, Math.max(long(U[H] * a, U[H + 4] * b, U[H + 8] * c), long(U[H + 1] * a, U[H + 5] * b, U[H + 9] * c)));
    if (Y[AT.crown] > 0.05) {
      const { ends } = loose;
      for (let i = 0; i < loose.n; i++) {
        const ex = ends[i * 3];
        const ey = ends[i * 3 + 1];
        const ez = ends[i * 3 + 2];
        reaches(x + U[H] * ex + U[H + 4] * ey + U[H + 8] * ez, y + U[H + 1] * ex + U[H + 5] * ey + U[H + 9] * ez, 0.45 * head.parts[i].wide * head.big);
      }
    }
    place(U);
    if (bead.r > 0.001) reaches(bead.x, bead.y, bead.r);
    const over = fit.most - 1;
    const back = 1 / (1 + 0.5 * (over + Math.sqrt(over * over + 0.0008)));
    // He steps back softly, however suddenly something of him comes near the edge.
    const soft = fit.at < 0 ? 1 : 1 - Math.exp((fit.at - clock) / 0.03);
    fit.at = clock;
    fit.near += (back - fit.near) * soft;
    fit.back += (fit.near - fit.back) * soft;
    return fit.back;
  }
  function reaches(px, py, r) {
    const up = py - view.middle;
    fit.most = Math.max(fit.most, (Math.abs(px) + r) * fit.x, (now.sunk ? up + r : Math.abs(up) + r) * fit.y);
  }
  const at_ = { x: 0, y: 0, z: 0 };
  /** Where the outline of his head stands square to this way, from his middle: 0 is straight up. */
  function touch(U, way) {
    const H = slots.uHead;
    const a = way - now.roll;
    const s = Math.sin(a);
    const c = Math.cos(a);
    const e = 0.04;
    const far = head.lift(Math.PI - a);
    const along_ = (head.lift(Math.PI - a - e) - head.lift(Math.PI - a + e)) / (2 * e);
    const px = far * s + along_ * c;
    const py = far * c - along_ * s;
    at_.x = U[H] * px + U[H + 4] * py;
    at_.y = U[H + 1] * px + U[H + 5] * py;
    at_.z = U[H + 2] * px + U[H + 6] * py;
  }
  /** Where the drop is that is out of him. */
  function place(U) {
    const H = slots.uHead;
    const u = head.size * head.big;
    bead.r = u * mix(0.105, 0.14, small) * Math.max(0, Y[AT.out]) * (1 - smooth(0, 0.6, now.drop));
    if (bead.r < 0.001) return;
    if (now.ride > 0.5) {
      // It lies on top of him, or a little beside that. Which way he leans where it touches him is found by looking: over a flat
      // top that is the same way everywhere, and round its corner all of them at once.
      const want = now.mx * u;
      let from = -1.45;
      let to = 1.45;
      for (let i = 0; i < 14; i++) {
        const a = (from + to) / 2;
        touch(U, a);
        if (at_.x + Math.sin(a) * bead.r < want) from = a;
        else to = a;
      }
      const a = (from + to) / 2;
      const lift = bead.r + now.my * u;
      touch(U, a);
      bead.x = U[H + 12] + at_.x + Math.sin(a) * bead.r;
      bead.y = U[H + 13] + at_.y + Math.cos(a) * lift;
      bead.z = U[H + 14] + at_.z;
    } else {
      bead.x = now.mx * u;
      bead.y = head.hover + head.big * (head.seat[1] + head.half[1]) + now.my * u;
      bead.z = head.view.deep + now.mz * u;
    }
  }
  /** What the engine does not know of yet: he swells, his top comes after him, and so does what grows on it and the light in him. */
  function dress(U) {
    const alone = gone >= 1 && himself();
    if (alone) face(U);
    const H = slots.uHead;
    const float = soul.rig.now?.hover ?? head.hover;
    if (float) {
      // Who hangs in the air goes up and down with all of his body. Beside words his head hardly does.
      const bob = U[slots.uRoot + 13] - float;
      const most = 0.035 * head.size * head.big;
      const less = (most * Math.tanh(bob / most) - bob) * smooth(0.5, 1, gone);
      U[slots.uRoot + 13] += less;
      U[H + 13] += less;
      U[slots.uHeadBall + 1] += less;
      U[slots.uHeart + 1] += less;
      for (let j = 0; j < 4; j++) U[slots.uRing + j * 4 + 1] += less;
    }
    const s = now.size;
    const lz = hand * loose.lean[1];
    const lx = hand * (loose.lean[0] + Y[AT.lean]);
    const foot = U[H + 13] - head.over(now.roll) * now.tall * head.big;
    for (let c = 0; c < 12; c += 4) {
      const y = U[H + c + 1];
      U[H + c] = (U[H + c] + lx * y) * s;
      U[H + c + 1] = y * s;
      U[H + c + 2] = (U[H + c + 2] + lz * y) * s;
    }
    const up = (U[H + 13] - foot) * s;
    U[H + 12] += lx * up;
    U[H + 13] = foot + up;
    U[H + 14] += lz * up;
    if (himself()) loose.dress(U, now.R, now, hand);
    const back = near > 0 && himself() ? mix(1, fitting(U), near) : 1;
    for (let c = 0; c < 12; c++) U[H + c] *= back;
    U[H + 12] *= back;
    U[H + 13] = edge() + (U[H + 13] - edge()) * back;
    for (let j = 0; j < 3; j++) U[slots.uHeadBall + j] = U[H + 12 + j];
    U[slots.uHeadBall + 3] *= s * back;
    bead.x *= back;
    bead.y = edge() + (bead.y - edge()) * back;
    bead.r *= back;
    // So close by, the light that breaks out where a feeling comes past would be a flash.
    const close = himself() ? smooth(0.5, 1, gone) : 0;
    U[slots.uTurn + 1] *= mix(1, 0.5, close);
    U[slots.uTurn + 3] *= mix(1, 0.3, close);
    if (now.sunk) {
      // The edge he goes under is the engine's floor, brought up to just below his chin.
      const E = floor();
      for (let j = 0; j < 4; j++) U[slots.uVP + 12 + j] += E * U[slots.uVP + 4 + j];
      U[slots.uEye + 1] -= E;
      U[H + 13] -= E;
      U[slots.uHeadBall + 1] -= E;
      U[slots.uHeart + 1] -= E;
      U[slots.uRoot + 13] -= E;
      for (let j = 0; j < 4; j++) U[slots.uRing + j * 4 + 1] -= E;
      U[slots.uMist] = 1;
    }
  }

  const list = [];
  const sides = { [-1]: null, 1: null };
  /** Where the camera finds his head. While he turns into somebody else it is where the engine has it by then (rig.js). */
  function seen() {
    const from = headOf(soul.name);
    const to = soul.rig.next ? headOf(soul.rig.next.name) : from;
    if (from === to) {
      if (view.of !== from) Object.assign(view, from.view, { of: from });
      return;
    }
    view.of = null;
    const { size, hover, seat, half } = soul.rig.now;
    const k = smooth(1, 2.5, soul.front ?? soul.stance.turning.skin); // his stance only knows after his next step
    for (const key of ["mid", "high", "own"]) view[key] = mix(from.view[key], to.view[key], k);
    view.size = size * mix(from.size * from.room, to.size * to.room, k);
    view.middle = hover + size * (seat[1] + half[1] + mix(from.centre, to.centre, k));
    view.deep = size * seat[2];
  }
  /** All there is of him to draw, for painter.draw: himself, and while he is three drops the other two. */
  function pictures(painter, gpu) {
    const him = soul.picture(gpu);
    list.length = 0;
    list.push(him);
    if (!on) return list;
    painter.warm?.(DROP);
    painter.warm?.(DROPS);
    mine.set(him.numbers);
    him.numbers = mine;
    dress(mine);
    if (gone >= 1) him.floor = false;
    const melts = himself() && (now.round > 0.001 || now.drop > 0.001);
    if (melts) melt(painter, him);
    if (himself() && bead.r > 0.002 && now.part < 0.05) beside(painter, him);
    return list;
  }
  /** One of the two drops that can be next to him. */
  function drop(painter, n) {
    const side = (sides[n] ??= { numbers: new Float32Array(SIZE), gpu: null, name: DROP, only: 1, floor: false, melt: MELT, crown: false });
    side.gpu ??= painter.add(DROP);
    return side;
  }
  /** The drop that is out of him: a little of his own light. What is further off is drawn first. */
  function beside(painter, him) {
    const side = drop(painter, 1);
    const V = side.numbers;
    const H = slots.uHead;
    V.set(mine);
    for (let i = 0; i < HEAD_LAMPS; i++) {
      const a = slots.uHLamp + i * 4;
      run(clamp(mix(0.24, 0.1, soul.stance.night) + 0.16 * mine[a] - 0.1 * mine[a + 1]), colour, 1);
      for (const slot of SETS.flat()) for (let j = 0; j < 3; j++) V[slot + i * 4 + j] = colour[j];
    }
    V[slots.uForm + 1] = V[slots.uTurn + 1] = V[slots.uTurn + 3] = V[slots.uFace + 1] = 0;
    V[slots.uLook] *= mix(1.06, 1.45, soul.stance.night);
    for (let j = 0; j < 3; j++) V[slots.uHalf + j] = BALL;
    for (let c = 0; c < 12; c++) V[H + c] = c % 5 === 0 ? bead.r / BALL : 0;
    V[H + 12] = V[slots.uHeadBall] = bead.x;
    V[H + 13] = V[slots.uHeadBall + 1] = bead.y - (now.sunk ? floor() : 0);
    V[H + 14] = V[slots.uHeadBall + 2] = bead.z;
    V[slots.uHeadBall + 3] = bead.r;
    if (bead.z < mine[H + 14]) list.unshift(side);
    else list.push(side);
  }
  const colour = [0, 0, 0];
  const were = SETS.map(() => new Float32Array(HEAD_LAMPS * 3));
  const tints_ = { night: -1, of: null, list: new Float32Array(HEAD_LAMPS * 3) };
  /** The colours of the row his lights hang in then: one light over all three, his lightest on the left, his deepest on the right. */
  function rowTints(night) {
    const { list } = tints_;
    if (tints_.night === night && tints_.of === run) return list;
    tints_.night = night;
    tints_.of = run;
    const step = likeness(head.name).two ? 0.17 : 0.3; // who has two colours shows both of them, and less of what is light and deep in each
    for (let i = 0; i < HEAD_LAMPS; i++) {
      const t = clamp(0.5 + step * (i - 2));
      // On a white page his lightest would be lost: there the run begins a little deeper.
      list.set(run(mix(mix(0.3, 1, t), 0.94 * t, night), colour, Math.sign(i - 2)), i * 3);
    }
    return list;
  }
  /**
   * Hangs his lights in that row, over all of the long drop. lying: his own upright is across the picture; null: he is turned as he is now. long_: how long he is in his own
   * space, in shares of the ball. from: which of the three he is, when they have let go. slant: as the light over his head does.
   * much: how far they have come.
   */
  function hang(V, lying, long_, from, slant, much) {
    const { R } = now;
    const list = rowTints(soul.stance.night);
    const step = (long_ * APART) / (APART + 1);
    const cx = Math.cos(slant) * step;
    const cy = -Math.sin(slant) * step;
    const soft = ROW_SOFT / step ** 2;
    for (let i = 0; i < HEAD_LAMPS; i++) {
      const a = slots.uHLamp + i * 4;
      const x = (i - 2 - from) * cx;
      const y = (i - 2) * cy;
      V[a] = mix(V[a], lying ? -y : R[0] * x + R[1] * y, much);
      V[a + 1] = mix(V[a + 1], lying ? x : R[3] * x + R[4] * y, much);
      V[a + 2] = mix(V[a + 2], lying ? 0 : R[6] * x + R[7] * y, much);
      V[a + 3] = mix(V[a + 3], 1, much);
      V[slots.uHTint + i * 4 + 3] = mix(V[slots.uHTint + i * 4 + 3], soft, much);
      for (let k = 0; k < 2; k++) for (let n = 0; n < 2; n++) {
        const slot = SETS[k][n] + i * 4;
        for (let j = 0; j < 3; j++) V[slot + j] = much < 1 ? mix(were[k][i * 3 + j], list[i * 3 + j], much) : list[i * 3 + j];
      }
    }
  }
  /** Puts a drop lying down there: its own upright is then across the picture. across, up: how much larger it is than it was made. */
  function lie(V, x, y, z, across, up, r) {
    const H = slots.uHead;
    for (let c = 0; c < 12; c++) V[H + c] = 0;
    V[H + 1] = -up;
    V[H + 4] = across;
    V[H + 10] = up;
    V[H + 12] = V[slots.uHeadBall] = x;
    V[H + 13] = V[slots.uHeadBall + 1] = y;
    V[H + 14] = V[slots.uHeadBall + 2] = z;
    V[slots.uHeadBall + 3] = r;
  }
  const down = new Float64Array(CROWN * 3);
  /** What grows on him stays on his skin while that draws together: a flame on a pointed head would be left hanging in the air. */
  function rooted(U, round) {
    for (let i = 0; i < loose.n; i++) {
      const A = slots.uCrown + i * 16;
      const { on } = head.parts[i];
      const o = i * 3;
      if (on === undefined) {
        const x = U[A] * U[slots.uHalf];
        const y = U[A + 1] * U[slots.uHalf + 1];
        const z = U[A + 2] * U[slots.uHalf + 2];
        const l = long(x, y, z) || 1;
        const less = Math.min(1, mix(l, 0.9 * BALL, round) / l) - 1;
        down[o] = x * less;
        down[o + 1] = y * less;
        down[o + 2] = z * less;
      } else for (let j = 0; j < 3; j++) down[o + j] = down[on * 3 + j];
      for (let j = 0; j < 3; j++) U[A + j] += down[o + j] / U[slots.uHalf + j];
    }
  }
  /** He as a drop of light: his own surface on its way to a smooth one, his colours in one run over it; then that divides in its place. */
  function melt(painter, him) {
    const U = mine;
    const H = slots.uHead;
    const { night } = soul.stance;
    const { round, drop: low, part: k, run: free } = now;
    const { big, half } = head;
    // As large for everybody, also for those who are looked at from a little further off.
    const r = ONE * head.size * big * head.room;
    const wide = mix(half[0] * big, (APART + 1) * r, low); // from his middle to a side of him
    const high = mix(half[1] * big, r, low);
    const x = mix(U[H + 12], 0, now.home);
    const y = mix(U[H + 13], head.view.middle - (now.sunk ? floor() : 0), now.home);
    const z = mix(U[H + 14], head.view.deep, now.home);
    const slant = 0.6 * (1 - low);
    // While light runs along them the ones that rest are a little darker.
    const base = U[slots.uLook];
    const dim = mix(0.93, 0.72, night);
    U[slots.uLook] = base * mix(1, dim, free);
    U[slots.uTurn + 1] = U[slots.uTurn + 3] = 0;
    if (round < 0.9995) {
      tintsNow(U, U[slots.uTurn], SETS[0], were[0]);
      tintsNow(U, U[slots.uTurn], SETS[1], were[1]);
      // However he is turned he stays turned: a drop looks the same from everywhere. Only its lights hang where they belong.
      const T = now.R;
      const hs = mix(now.tall, 1, round);
      const thin = 1 / Math.sqrt(hs);
      const size = [wide / mix(half[0], BALL, round), high / mix(half[1], BALL, round), mix(half[2] * big, r, low) / mix(half[2], BALL, round)];
      for (let c = 0; c < 3; c++) for (let j = 0; j < 3; j++) {
        const o = H + c * 4 + j;
        U[o] = (mix(U[o], T[c * 3 + j] * (c === 1 ? hs : thin) * big, round) * size[j]) / big;
      }
      U[H + 12] = U[slots.uHeadBall] = x;
      U[H + 13] = U[slots.uHeadBall + 1] = y;
      U[H + 14] = U[slots.uHeadBall + 2] = z;
      U[slots.uHeadBall + 3] = high;
      U[slots.uForm + 1] = 1;
      U[slots.uTurn] = mix(0.26, 2.66, round);
      for (let j = 0; j < 3; j++) U[slots.uHalf + j] = mix(half[j], BALL, round);
      if (him.crown) rooted(U, round);
      hang(U, null, 1, 0, slant, smooth(0.1, 0.9, round));
      him.next = DROP;
      return;
    }
    him.name = DROP;
    him.crown = false;
    U[slots.uFace] = U[slots.uFace + 1] = 0;
    U[slots.uTurn] = 9;
    for (let j = 0; j < 3; j++) U[slots.uHalf + j] = BALL;
    if (k < 0.9995) {
      const long_ = mix(1, (APART + 1) / WHOLE, k);
      him.next = DROPS;
      U[slots.uForm + 1] = 2 + k;
      hang(U, true, long_, 0, slant, 1);
      lie(U, x, y, z, wide / (BALL * long_), high / (BALL * mix(1, 1 / WHOLE, k)), high);
      return;
    }
    him.next = undefined;
    U[slots.uForm + 1] = 0;
    for (let n = -1; n < 2; n += 2) drop(painter, n).numbers.set(U);
    for (let n = -1; n < 2; n++) {
      const V = n ? sides[n].numbers : U;
      const t = now.bob - (n + 1) * DOTS.late;
      // Whoever is up when they are called comes down, and nobody goes up any more.
      const u = t < 0 || Math.floor(t) + (n + 1) * DOTS.late >= now.until ? 1 : (t % 1) / DOTS.hop;
      const wave = u < 1 ? 0.5 - 0.5 * Math.cos(u * TAU) : 0;
      // It gets long where it is fast, and grows a little where it is high.
      const up = u < 1 ? 1 + 0.05 * free * Math.abs(Math.sin(u * TAU)) : 1;
      const size = (r / BALL) * (1 + 0.1 * free * wave);
      hang(V, true, APART + 1, n, 0, 1);
      lie(V, x + n * APART * r, y + HIGH * head.size * big * head.room * free * wave, z, size / Math.sqrt(up), size * up, r);
      V[slots.uLook] = base * mix(1, mix(dim, mix(1.1, 1.55, night), wave), free);
      if (n) list.push(sides[n]);
    }
  }

  return {
    /** From all of him into his head, in about a second; now: he is only his head at once. */
    start({ now: at = false } = {}) {
      if (leaving) {
        leaving = false;
        return;
      }
      if (on && phase !== "out") return;
      const first = !on;
      on = true;
      // He may have turned into somebody else since he last worked.
      if (soul.name !== head.name) be(soul.name);
      seen();
      soul.stop?.(); // whatever he was at
      soul.feel("calm");
      if (at) {
        phase = null;
        gone = near = hand = 1;
        for (const k of NAMES) w.set(k, START[k]);
        fit.at = -1;
        loose.still();
        until = clock + 0.7 + 0.5 * rnd();
        here = clock + 0.35 + slow;
        stand(0);
      } else {
        if (first) take();
        // Out of breath halfway back he turns round where he is.
        begins("in", !first || gone > 0.01);
        stand(0);
      }
      lid.next = clock + 1.4 + rnd() * 2;
      soul.lead(soul.told ? tellHead : lead);
    },
    /** His body comes back out of his head. */
    stop({ now: at = false } = {}) {
      if (!on) return;
      asked = null;
      if (at) {
        on = false;
        phase = null;
        gone = near = 0;
        layers = [];
        release();
        leaving = false;
      } else if (phase === "in") begins("out", true);
      else if (!phase) leaving = true;
    },
    step(dt) {
      if (!(dt > 0)) return;
      seen();
      const n = Math.max(1, Math.ceil(dt * 120 - 1e-6));
      for (let i = 0; i < n && on; i++) move(dt / n);
    },
    /** Turns him into another Soul while he works; his drops run together first. */
    become(name, more) {
      if (on && !phase) next = [name, more];
      else soul.become(name, more);
    },
    /**
     * One of his acts (`acts`), or a kind of work: "read", "search", "write", "wait". A kind he keeps up, each time a little
     * differently and with something of his own in between, until he is told another or null.
     */
    do(name) {
      if (name === null) {
        work = null;
        return;
      }
      if (!acts[name] && !kinds[name]) throw new RangeError(`Unknown act ${name}`);
      if (kinds[name]) {
        if (work !== name) {
          more = rnd() < 0.6 ? 1 : 0;
          heard = clock + slow;
        }
        work = name;
      } else heard = 0;
      asked = kinds[name]?.main ?? name;
    },
    /** New words beside him: he glances at them. While he is drops he does not: that would break him off. */
    notice() {
      const d = current();
      if (d?.name === "dots" || phase) return;
      asked ??= "notice";
    },
    /** Nothing new for so many seconds: the answer is there. What he is doing he finishes. */
    quiet(seconds) {
      until = Math.max(until, clock + seconds);
      asked = null;
    },
    pictures,
    /** The camera that goes with it: from all of him to his head as his body goes in. */
    view(aspect = 1, more) {
      const { heads = ROOM } = more ?? {};
      frame.x = (heads / 2) * Math.max(1, aspect);
      frame.y = heads / 2 / Math.min(1, aspect);
      return looking(view, aspect, { ...more, much: near });
    },
    /** And what painter.draw wants to know then. */
    paint: (height, more) => headPaint(soul.name, height, { small, ...more, much: near }),
    /** Lets go of what the drops needed on the graphics card. */
    end(painter) {
      for (const n of [-1, 1]) if (sides[n]?.gpu) painter.drop(sides[n].gpu);
      sides[-1] = sides[1] = null;
      if (on) this.stop({ now: true });
    },
    /** The graphics card has forgotten everything: so must he. */
    forget() { sides[-1] = sides[1] = null; },
    get act() { return current()?.name ?? null; },
    /** He is doing something, or on his way in or out. */
    get busy() { return on && (phase !== null || leaving || layers.length > 0); },
    /** Whether he has anything to do with him: from `start` until his body is all the way back. */
    get on() { return on; },
    /** Whether he is asked to work: from `start` until `stop`. */
    get working() { return on && !leaving && phase !== "out"; },
    get work() { return work; },
    /** How far his body has gone into his head: 0 all of him, 1 only his head. */
    get gone() { return gone; },
    /** How far the camera has come: 0 all of him in the picture, 1 only his head. For `headView` and `headPaint` (much). */
    get near() { return near; },
    /** Where he is and how he sits, in the engine's lengths: for tests. */
    now, weight: w, loose,
  };
}

const tones = new Map();
/** The colours of a feeling for all his lights. A second colour takes the same feeling a little further round (soul.js, `beside`). */
function tonesOf(feeling, second) {
  const key = `${feeling} ${second}`;
  if (!tones.has(key)) {
    const list = lights[feeling].flat().map((h) => toLab(hex(h)));
    tones.set(key, second ? list.map(([L, a, b]) => [Math.min(0.95, L + 0.05), 0.82 * a + 0.57 * b, 0.82 * b - 0.57 * a]) : list);
  }
  return tones.get(key);
}
const taken = new WeakMap();
/**
 * How much of the colour of a feeling he takes: never more than `deep`, and less when the two would make grey between them.
 * A blue one who is a little happy does not go pink; he only gets lighter.
 */
function taking(head, feeling, deep) {
  if (!taken.has(head)) taken.set(head, new Map());
  const mine_ = taken.get(head);
  const key = `${feeling} ${deep}`;
  if (!mine_.has(key)) {
    // What of his two colours is not on his head does not count.
    const { build } = head;
    const shown = (second) => PLACES.some((q) => (second ? secondAt(build, q) > 0.2 : secondAt(build, q) < 0.8));
    const all = [build, build.two].map((b, second) => (b && shown(second) ? b.headLights.map((l, i) => [toLab(hex(l[5])), tonesOf(feeling, second)[LAMPS + i]]) : [])).flat();
    const clean = ([, a, b]) => Math.hypot(a, b);
    let most = deep;
    while (most > 0.12 && all.some(([c, to]) => clean(between(c, to, most)) < 0.8 * Math.min(clean(c), Math.max(clean(to), 0.09)))) most -= 0.04;
    mine_.set(key, most);
  }
  return mine_.get(key);
}

/** How far his eyes still go when his head has turned that way already: both of them stay on his face. */
const kept = (go, turned_, most) => {
  const a = turned_ - TAU * Math.round(turned_ / TAU);
  if (Math.abs(a) > 1 || go * a <= 0) return go;
  const left = Math.max(0.06, most - Math.abs(a));
  return left * Math.tanh(go / left);
};

// ---------------------------------------------------------------- what is loose on him
/** How his head is turned, as nine numbers: across, up and forward of him, seen from the stage. */
function turned(now) {
  const { R } = now;
  const cy = Math.cos(now.yaw);
  const sy = Math.sin(now.yaw);
  const cp = Math.cos(now.nod);
  const sp = -Math.sin(now.nod);
  const cr = Math.cos(now.roll);
  const sr = -Math.sin(now.roll);
  R[0] = cy * cr + sy * sp * sr;
  R[1] = cp * sr;
  R[2] = -sy * cr + cy * sp * sr;
  R[3] = -cy * sr + sy * sp * cr;
  R[4] = cp * cr;
  R[5] = sy * sr + cy * sp * cr;
  R[6] = sy * cp;
  R[7] = -sp;
  R[8] = cy * cp;
  return R;
}

/** How long a line is that starts along (tx, ty, tz) and is bent by (kx, ky, kz), for one that would be 1 long without the bend. */
function drawn(tx, ty, tz, kx, ky, kz) {
  let sum = 0;
  for (let t = 0.1; t < 1; t += 0.2) sum += long(tx + 2 * t * kx, ty + 2 * t * ky, tz + 2 * t * kz);
  return sum / 5;
}
/**
 * Weights on springs: one at the end of everything that grows on his head, one for the top of the head itself and one for
 * the light inside it. They are pulled along by how he moves, and so they are always late and always swing on. And what
 * grows on him can do something by itself (`perkL` and the rest in `Aim`).
 */
function createLoose(head, me) {
  const { parts, half } = head;
  const [quick, soon, wants] = me.loose;
  const n = Math.min(parts.length, CROWN);
  const all = n + 2;
  const TOP = n;
  const LIGHT = n + 1;
  const tip = new Float64Array(all * 3);
  const d = new Float64Array(all * 3);
  const v = new Float64Array(all * 3);
  const at = new Float64Array(all * 3);
  const speed = new Float64Array(all * 3);
  const long = new Float64Array(all).fill(1);
  const W = new Float64Array(all);
  const Z = new Float64Array(all);
  const G = new Float64Array(all).fill(1);
  /** Leaves and flames may swing on a little longer than the rest of him. */
  function calm(bounce) {
    const heavy = mix(0.8, 1, bounce);
    for (let i = 0; i < all; i++) {
      const own = i < n ? soon : i === TOP ? 0.2 : 0.26;
      Z[i] = calmed(own, Math.min(1, bounce * (i < n ? 1.3 : 1.1)));
      // No two of them swing in step.
      W[i] = TAU * (i < n ? (parts[i].kind === "orb" ? 1.9 : quick) * [1, 1.13, 0.92, 1.07, 0.97, 1.16, 0.9, 1.04][i % 8] : i === TOP ? 3.1 : 1.05) * quicker(own, Z[i]);
      G[i] = i < n ? parts[i].swings : (i === TOP ? 0.5 : 0.55) * heavy;
    }
  }
  const petals = petalled(head);
  // Where a wave passes them: from one side of his head to the other, or once round his face.
  const place = parts.slice(0, n).map((c) => (petals ? Math.atan2(c.foot[0], c.foot[1]) / Math.PI : c.foot[0] / half[0]));
  const orbs = parts.filter((c) => c.kind === "orb").length;
  /** How an ear has to leave his head to come over his face and not through his forehead: as close to it as it can. */
  const outside = (c, end, out) => {
    const { top: n = 2.15, side: m = 2.15 } = head.build.head;
    let way = null;
    for (let far = 1; far < 2.6; far += 0.1) {
      way = [0.1 * out * far, (0.22 + 0.14 * far) * far, 0.92 * far];
      let least = 9;
      for (let t = 0.2; t < 0.95; t += 0.1) {
        const [x, y, z] = [0, 1, 2].map((j) => (c.foot[j] + way[j] * c.long * t + (end[j] - c.foot[j] - way[j] * c.long) * t * t) / half[j]);
        least = Math.min(least, (Math.abs(y) ** n + (Math.abs(x) ** m + Math.abs(z) ** m) ** (n / m)) ** (1 / n));
      }
      if (least > 1.05) break;
    }
    return way;
  };
  /** Where each of them goes when he tells it to: how that changes the way it leaves his head, and how it bends from there. */
  const goes = parts.slice(0, n).map((c) => {
    const [x, y] = c.end;
    const out = c.side || Math.sign(x) || 1;
    const easy = limber(c);
    const to = (way, end, much = easy) => {
      const l = Math.hypot(...way);
      return [...way.map((v, j) => (v / l - c.to[j]) * much), ...way.map((v, j) => (end[j] - v / l - c.bend[j]) * much)];
    };
    const laid = (way, end) => [...way.map((v, j) => v - c.to[j]), ...way.map((v, j) => (end[j] - c.foot[j]) / c.long - v - c.bend[j])];
    const { y: eye = -0.02, apart = 0.5 } = head.build.eyes ?? {};
    const low = c.foot[1] < 0.6 * half[1]; // at the side of his head
    // Its widest part has to lie over his eye, so what is long goes on below it.
    const spare = clamp(c.long - Math.hypot(half[1], half[2]), 0, 0.7 * half[1]);
    if (petals) {
      // All round his face: they open wider, let go, or draw in. Never straight at you: nothing on a head has a shape from there.
      const l = Math.hypot(x, y);
      const [a, b] = [x / l, y / l];
      return { up: to([a, b, 0.12], [1.16 * a, 1.16 * b, 0.1], 1), down: to([a, b - 0.25, 0], [0.8 * a, 0.8 * b - 0.45, 0.1], 1), over: to([a, b, 0.3], [0.8 * a, 0.8 * b, 0.34], 1), long: drawn(...c.to, ...c.bend) };
    }
    const face = [out * Math.sin(apart * 0.94) * half[0] * 0.96, eye * half[1] - 0.24 * half[1] - spare, 0.93 * half[2] + 0.55 * c.wide];
    // What is very long only goes up as far as there is room over him.
    const most = clamp((head.centre + (1.25 * head.room - 0.32) * head.size - c.foot[1]) / c.long, y, 0.96);
    const aside = c.side || most < 0.9 ? out * Math.max(0.32, Math.sqrt(1 - most * most)) : 0.4 * x;
    return {
      up: to([0.75 * aside, 0.97, 0], [aside, most, 0]),
      down: y < 0 ? to([0.62 * out, 0.75, 0.05], [0.3 * out, -0.95, 0.1]) : to([0.9 * out, low ? -0.1 : 0.45, 0.12], [0.72 * out, low ? -0.75 : -0.56, 0.18]),
      over: covers(head, c) ? laid(outside(c, face, out), face) : to([0.2 * out, 0.8, 0.5], [0.15 * out, 0.4, 0.75], 0.7 * easy),
      long: drawn(...c.to, ...c.bend),
    };
  });
  const glows = parts.slice(0, n).map((c) => mix(1.1, 0.35, limber(c)));
  const grows_ = parts.slice(0, n).map((c) => Math.min(0.6, (0.17 * head.size) / c.long)); // how much longer a wave makes it: what is long already, less
  const dimmed = parts.slice(0, n).map((_, i) => (parts.some((q) => q.on === i) ? 0.4 : 1)); // of a stem that carries a light most of the light is in that
  const ends = new Float64Array(n * 3); // where they end now, from the middle of his head
  const move = new Float64Array(n * 3); // and how far that is from where the engine has it
  const lit = new Float64Array(n);
  parts.slice(0, n).forEach((c, i) => {
    tip.set(c.tip, i * 3);
    long[i] = c.long;
  });
  tip[TOP * 3 + 1] = head.high;
  calm(1);
  // How far the light has fallen behind when he turns: to a side, and over. And how fast it goes, and where and how fast he was.
  const lag = new Float64Array(2);
  const lagV = new Float64Array(2);
  const lagWas = new Float64Array(2);
  const lagSpeed = new Float64Array(2);
  const lean = [0, 0];
  const stacked = parts.some((c) => c.on !== undefined);
  let fresh = true;
  let clock = 0;
  const soft = (x, most) => most * Math.tanh(x / most);
  return {
    lean, lag, d, calm, ends, n,
    /** From here on: nothing swings. */
    still() {
      d.fill(0);
      v.fill(0);
      lag.fill(0);
      lagV.fill(0);
      lit.fill(0);
      fresh = true;
    },
    step(dt, now) {
      clock += dt;
      const { R, size } = now;
      for (let i = 0; i < all; i++) {
        const o = i * 3;
        const tx = tip[o];
        const ty = tip[o + 1];
        const tz = tip[o + 2];
        const pull = W[i] * W[i];
        const drag = 2 * Z[i] * W[i];
        // A flame wants up, a leaf hangs: both have an opinion about where that is, however he holds his head.
        const own = i < n ? wants * long[i] : 0;
        for (let j = 0; j < 3; j++) {
          const p = (j === 0 ? now.x : j === 1 ? now.y : now.z) + (R[j] * tx + R[3 + j] * ty + R[6 + j] * tz) * size;
          const s = fresh ? 0 : (p - at[o + j]) / dt;
          const a = fresh ? 0 : clamp((s - speed[o + j]) / dt, -900, 900);
          at[o + j] = p;
          speed[o + j] = s;
          const to = own * ((j === 1 ? 1 : 0) - R[3 + j]);
          v[o + j] += (-pull * (d[o + j] - to) - drag * v[o + j] - a * G[i]) * dt;
          d[o + j] += v[o + j] * dt;
        }
      }
      // Light needs a moment to get from a stem to what sits at the end of it.
      if (stacked) {
        const soon_ = 1 - Math.exp(-dt * 14);
        for (let i = 0; i < n; i++) if (parts[i].on !== undefined) lit[i] += (tipOf(now, parts[i]) - lit[i]) * soon_;
      }
      lean[0] = soft(d[TOP * 3] / (head.high * 2), 0.13);
      lean[1] = soft(d[TOP * 3 + 2] / (head.high * 2), 0.13);
      // The light in him, when he turns: to a side, and over.
      for (let k = 0; k < 2; k++) {
        const is = k ? now.roll : now.yaw;
        let step = is - lagWas[k];
        step -= TAU * Math.round(step / TAU);
        const s = fresh ? 0 : step / dt;
        const a = fresh ? 0 : clamp((s - lagSpeed[k]) / dt, -2000, 2000);
        lagWas[k] = is;
        lagSpeed[k] = s;
        lagV[k] += (-LATE * LATE * lag[k] - 0.62 * LATE * lagV[k] - a * 0.6) * dt;
        lag[k] += lagV[k] * dt;
      }
      fresh = false;
    },
    /** Into the numbers of the engine: how each of them bends, and where the light in him is. much: less when he is handed back. */
    dress(U, R, now, much = 1) {
      const turn = much * now.prop;
      const ct = Math.cos(turn);
      const st = Math.sin(turn);
      const hx = half[0];
      const hy = half[1];
      const hz = half[2];
      for (let i = 0; i < n; i++) {
        const c = parts[i];
        const A = slots.uCrown + i * 16;
        const T = A + 4;
        const K = A + 8;
        const o = i * 3;
        if (U[A + 3] < -0.5 || U[A + 7] < 0.004) {
          for (let j = 0; j < 3; j++) ends[o + j] = c.foot[j];
          continue;
        }
        const L = U[A + 7];
        for (let j = 0; j < 3; j++) move[o + j] = -U[A + j] * half[j] - (U[T + j] + U[K + j]) * L;
        // A ball stays a ball while it draws in, and what hovers over him sinks into him.
        if (c.long < 2.6 * c.wide && (c.kind === "orb" || c.on !== undefined)) {
          const out = clamp(U[A + 7] / c.long, 0, 1.4);
          U[A + 11] = c.wide * out;
          if (c.kind === "orb") U[A + 1] = mix(0.7, U[A + 1], smooth(0, 0.85, out));
        }
        // What stands on another goes along with its end.
        if (c.on !== undefined) for (let j = 0; j < 3; j++) U[A + j] += move[c.on * 3 + j] / half[j];
        const l = c.side >= 0 ? (c.side ? 1 : 0.5) : 0;
        const r = c.side <= 0 ? (c.side ? 1 : 0.5) : 0;
        const perk = much * (l * now.perkL + r * now.perkR);
        const fold = much * (l * now.foldL + r * now.foldR);
        // It swings round its foot and does not get any longer by it.
        const dx = d[o];
        const dy = d[o + 1];
        const dz = d[o + 2];
        let fx = much * soft((R[0] * dx + R[1] * dy + R[2] * dz) / long[i], 0.85);
        let fy = much * soft((R[3] * dx + R[4] * dy + R[5] * dz) / long[i], 0.85);
        let fz = much * soft((R[6] * dx + R[7] * dy + R[8] * dz) / long[i], 0.85);
        if (c.kind === "orb") {
          // It hangs free: it goes after him instead of bending, and higher or lower when he tells it to.
          U[A] += (fx * long[i]) / hx;
          U[A + 1] += (fy * long[i]) / hy;
          U[A + 2] += (fz * long[i]) / hz;
          fx = fy = fz = 0;
          U[A + 1] += (perk > 0 ? 0.3 : 0.42) * perk;
          // And it stays round, however he stretches.
          U[A + 7] /= now.tall;
          U[A + 11] *= Math.sqrt(now.tall);
          if (now.chase > 0.001) {
            // Where it is in their ring, in shares of half his head. One alone goes round all of him.
            const a = TAU * (now.lap + (orbs > 1 ? (i - (orbs - 1) / 2) / orbs : 0));
            const on = much * now.chase;
            U[A] = mix(U[A], (orbs > 1 ? 0.62 : 1.5) * Math.sin(a), on);
            U[A + 1] = mix(U[A + 1], orbs > 1 ? 1.66 + 0.36 * Math.cos(a) : 0.72 + 0.98 * Math.cos(a), on);
            U[A + 2] = mix(U[A + 2], orbs > 1 ? 0 : 1.7 * Math.sin(a / 2) ** 2, on);
          }
        }
        const goes_ = goes[i];
        const { up, down, over } = goes_;
        const laid = clamp(fold);
        // Up is another way than down: round the middle the one goes over into the other, or he would feel a corner there.
        const both = Math.sqrt(perk * perk + 0.01) - 0.1;
        const rise = 0.525 * (both + perk) * (1 - laid);
        const sink = 0.525 * (both - perk) * (1 - laid);
        const swing = 1 - 0.7 * laid;
        for (let j = 0; j < 3; j++) {
          U[T + j] += rise * up[j] + sink * down[j] + fold * over[j];
          U[K + j] += rise * up[3 + j] + sink * down[3 + j] + fold * over[3 + j] + (j === 0 ? fx : j === 1 ? fy : fz) * swing;
        }
        U[K + 1] -= 0.5 * (fx * fx + fz * fz) * swing;
        // It keeps its length, but over his face it may reach a little further.
        const spare = goes_.long / drawn(U[T], U[T + 1], U[T + 2], U[K], U[K + 1], U[K + 2]) - 1;
        U[A + 7] *= mix(1 + much * soft(spare, spare > 0 ? 0.3 : 0.38), 1, laid * laid);
        if (turn) for (let k = c.on === undefined ? A : T; k <= K; k += 4) {
          const x = U[k];
          const z = U[k + 2];
          U[k] = ct * x + st * z;
          U[k + 2] = -st * x + ct * z;
        }
        if (now.waved > 0.01) {
          const high = now.waved * Math.exp(-(((now.wave - place[i]) / 0.36) ** 2));
          U[A + 7] *= 1 + grows_[i] * high;
          U[A + 11] *= 1 + 0.18 * high;
          for (let j = 12; j < 15; j++) U[A + j] *= 1 + 0.5 * high;
        }
        const shine = much * (c.on === undefined ? tipOf(now, c) * dimmed[i] : lit[i]);
        if (shine) {
          // More light and a little larger, so that it can be seen on a white page as well. What is large already gets less of it.
          for (let j = 12; j < 15; j++) U[A + j] *= Math.max(0, 1 + glows[i] * shine);
          U[A + 11] *= 1 + 0.2 * shine;
          if (c.on !== undefined) U[A + 7] *= 1 + 0.2 * shine;
        }
        for (let j = 0; j < 3; j++) {
          ends[o + j] = U[A + j] * half[j] + (U[T + j] + U[K + j]) * U[A + 7];
          move[o + j] += ends[o + j];
        }
      }
      // His two colours go along when he stirs: what runs round him runs on, and everything else goes round with it.
      const { two } = head.build;
      if (two) {
        const runs = two.how === "swirl";
        U[slots.uPat + 1] = (two.turn ?? 0) - (runs ? much * now.stir : 0);
        U[slots.uFoot + 2] = runs ? 0 : much * now.stir;
      }
      const o = LIGHT * 3;
      const ry = much * (soft(lag[0], 0.9) + now.stir);
      const rr = much * soft(lag[1], 0.9);
      const side = much * now.half;
      const cy = Math.cos(ry);
      const sy = Math.sin(ry);
      const cr = Math.cos(-rr);
      const sr = Math.sin(-rr);
      const sx_ = soft((R[0] * d[o] + R[1] * d[o + 1] + R[2] * d[o + 2]) / hx, 0.42);
      const sy_ = soft((R[3] * d[o] + R[4] * d[o + 1] + R[5] * d[o + 2]) / hy, 0.42);
      const sz_ = soft((R[6] * d[o] + R[7] * d[o + 1] + R[8] * d[o + 2]) / hz, 0.42);
      for (let i = 0; i < HEAD_LAMPS; i++) {
        const a = slots.uHLamp + i * 4;
        const x = cr * U[a] - sr * U[a + 1];
        const y = sr * U[a] + cr * U[a + 1];
        const z = U[a + 2];
        const late = much * (0.75 + 0.5 * ((i * 0.37) % 1));
        U[a] = cy * x + sy * z + sx_ * late + 0.05 * much * drift(clock * 0.9, i * 3);
        U[a + 1] = y + sy_ * late + 0.05 * much * drift(clock * 0.9, i * 3 + 1);
        U[a + 2] = -sy * x + cy * z + sz_ * late + 0.05 * much * drift(clock * 0.9, i * 3 + 2);
        // What he leans to takes over in him: the lights at that side come forward and grow.
        if (side) {
          U[a] += 0.22 * side;
          U[a + 3] *= Math.max(0.2, 1 + 0.75 * side * soft(U[a] * 1.6, 1));
        }
      }
    },
  };
}
/** How much light there is at the ends at his side of it. */
const tipOf = (now, c) => (c.side ? (c.side > 0 ? now.tipL : now.tipR) : (now.tipL + now.tipR) / 2);
const LATE = TAU * 1.15; // how quick the light in him is to come after

// ---------------------------------------------------------------- three drops of light
const DROP = "a drop of light";
const DROPS = "a drop of light that divides";
const BALL = 0.42;
const WHOLE = 1.44; // how much thicker the long drop is than each of the three
const ONE = 0.108; // how large each of them is, and how high it goes: in heads
const HIGH = 0.095;
const APART = 3.42; // so many times its own size the next one is away. All three are as wide then as a head is
const ROW_SOFT = 0.5 / 0.55 ** 2; // how softly the lights that colour them run into each other, in shares of that
/**
 * Three balls in a row with a thread between them, as a surface that a long ball turns into: every place of it gathers or thins where
 * it is, and hardly goes to a side. For that, places are counted along the row partly as on the ball, and partly by how far it
 * is over the skin of the three, or there would be too few of them where a ball begins.
 */
let inARow = null; // only worked out when the first of them is there
const three = (v) => (inARow ??= findRow())(v);
function findRow() {
  const thin = 0.05;
  const end = APART + 1;
  const thick = (x) => Math.max(thin, Math.sqrt(Math.max(0, 1 - Math.min(x, Math.abs(x - APART)) ** 2)));
  const many = 4000;
  const sum = new Float64Array(many + 1);
  for (let i = 1; i <= many; i++) {
    const [x, was] = [i, i - 1].map((n) => (n / many) * end);
    sum[i] = sum[i - 1] + Math.hypot(x - was, thick(x) - thick(was));
  }
  const all = sum[many];
  // How far up from the middle (0) to the end (1) each place of the row is.
  for (let i = 0; i <= many; i++) sum[i] = mix((2 * Math.asin(i / many)) / Math.PI, sum[i] / all, 0.4);
  return (v) => {
    const want = Math.abs(v - 0.5) * 2;
    let a = 0;
    let b = many;
    while (b - a > 1) {
      const m = (a + b) >> 1;
      if (sum[m] < want) a = m;
      else b = m;
    }
    const x = ((a + clamp((want - sum[a]) / Math.max(sum[b] - sum[a], 1e-9))) / many) * end;
    return [want >= 1 ? 0 : thick(x), v < 0.5 ? -x : x];
  };
}
// Two forms like any other, that nobody finds in a list of who there is.
for (const name of [DROP, DROPS]) {
  if (Object.hasOwn(builds, name)) continue;
  Object.defineProperty(builds, name, {
    enumerable: false,
    value: {
      name,
      body: { line: [[0, 0], [0.3, 0.1], [0.4, 0.4], [0.3, 0.7], [0, 0.8]], depth: 1 },
      head: { w: BALL, h: BALL, d: BALL, top: 2, bottom: 2, side: 2, cheeks: 0 },
      seat: [0, 0.8, 0],
      arms: { ...builds.cairn.arms },
      eyes: { size: 0 },
      lights: builds.cairn.lights,
      headLights: builds.cairn.headLights,
    },
  });
}
{
  const { plan } = formOf(DROPS).skull;
  const { ring } = plan;
  plan.ring = (v, to, o) => {
    ring(v, to, o);
    const [thick, up] = three(v);
    to[o] = (thick * BALL) / WHOLE;
    to[o + 1] = (up * BALL) / WHOLE;
  };
}
/**
 * His own colours as one run, from the lightest (0) to the deepest (1). n: which of his three drops it is for, -1, 0 or 1. Of two
 * colours each drop has the one that is at that place on his head.
 */
function dropColours({ build }) {
  const deeper = ({ headLights }) => headLights.map((l) => toLab(hex(l[5]))).sort((a, b) => b[0] - a[0]);
  const [one, other] = [deeper(build), build.two ? deeper(build.two) : null];
  const share = PLACES.map((q) => smooth(0.3, 0.7, secondAt(build, q)));
  return (t, out, n = 0) => {
    const x = clamp(t, 0, 0.9999) * (one.length - 1);
    const k = share[n + 1];
    const c = toLight(k <= 0 ? along(one, x) : k >= 1 ? along(other, x) : between(along(one, x), along(other, x), k));
    for (let j = 0; j < 3; j++) out[j] = c[j];
    return out;
  };
}
/** The four sets of colours of a head: his own, what he is turning into, and the same of his second colour. */
const SETS = [["uHTint", "uHTintB"], ["uHTwo", "uHTwoB"]].map((pair) => pair.map((k) => slots[k]));
/** What colour each light in his head has now, also when he is still turning into it. */
function tintsNow(U, front, [own, next], out) {
  for (let i = 0; i < HEAD_LAMPS; i++) {
    const a = slots.uHLamp + i * 4;
    const l = Math.hypot(U[a], U[a + 1], U[a + 2]) || 1;
    const way = 1.12 + 0.285 * Math.acos(clamp((-U[a + 1] + 0.25 * U[a + 2]) / l, -1, 1));
    const k = smooth(-0.13, 0.13, front - way);
    for (let j = 0; j < 3; j++) out[i * 3 + j] = mix(U[own + i * 4 + j], U[next + i * 4 + j], k);
  }
}
/** How far his body is on its way into his head after `t` seconds, and how far on its way out. */
const into = (t) => smooth(0.1, GATHER - 0.1, t);
const outOf = (t) => smooth(0.16, GATHER - 0.04, t);
/** The camera comes after: his feet stay in the picture until they have left the ground. And it goes back before him. */
const nearer = (t) => ease((t - 0.3) / (GATHER + 0.05));
const further = (t) => 1 - ease(t / 0.76);
// ---------------------------------------------------------------- many heads on one page
/**
 * Someone of whom only the head will ever be seen. The engine says once how he is; after that only what moves is worked
 * out, which costs next to nothing: what stays as it is stands in his numbers from the beginning. He can be asked what a Soul
 * can be asked, as far as a worker needs it.
 */
export function createHead(name, { seed = 1 } = {}) {
  const all = createSoul(name, { seed });
  all.put({ only: 1 });
  const view = headView(name);
  all.step(1 / 60, view, [64, 64]);
  const { build, surface } = formOf(name);
  const grows = (build.crown ?? []).slice(0, CROWN);
  const head = headOf(name);
  const [hw, tall, hd] = head.half;
  const { big } = head;
  const U = Float32Array.from(all.out.numbers);
  const { stance } = all;
  const rnd = random(seed + 3);
  const told = Float64Array.of(0, 0, 0, 0, 0, 0, 1, 1); // how his head is, in the order of HEAD, and his light
  const other = {};
  const pose = {};
  let time = 0;
  let calling = null;
  let crown = 1;
  const R = { R: new Float64Array(9), yaw: 0, nod: 0, roll: 0 };
  const ends = new Float64Array(CROWN * 3);
  const flickers = grows.some((c) => c.flicker);

  // Two skins, as the engine has it: the one he has and the one he is turning into, from his heart outwards.
  // Of two colours there is a second run of all of them, and it goes along with a feeling as well (soul.js, `skinOf`).
  const labs = (b) => [...b.lights, ...b.headLights].map((l) => toLab(hex(l[5])));
  const pure = [labs(build), build.two ? labs(build.two) : null];
  const skinOf = (f, much) => (lights[f] ? pure.map((run, second) => run?.map((c, i) => between(c, tonesOf(f, second)[i], much * (build.moody ?? 0.7))) ?? null) : pure);
  let [from, to] = [pure, pure];
  let is = "calm";
  let waiting = null;
  const change = { at: -99, speed: 3, lag: 0, light: 0, much: 0 };
  let waves = [];
  const come = () => (time - change.at) * change.speed - 0.2;
  const under = () => come() - change.lag < 3.75;
  /** The light of what grows on him before a change and after it. */
  const lit = [new Float32Array(CROWN * 3), new Float32Array(CROWN * 3)];
  let turnedTo = -1; // how far that light has gone from the one to the other
  /** Everything that has to do with colour goes through here. It is the engine's business, and is only asked for when it changes. */
  function colour() {
    const shades = (list) => [list?.slice(0, LAMPS).map(toLight) ?? null, list?.slice(LAMPS).map(toLight) ?? null];
    [stance.tints, stance.headTints] = shades(from[0]);
    [stance.tintsB, stance.headTintsB] = shades(to[0]);
    [stance.two, stance.headTwo] = shades(from[1]);
    [stance.twoB, stance.headTwoB] = shades(to[1]);
    stance.crown = 1;
    lit.forEach((list, after) => {
      stance.turning.skin = after ? 9 : -9;
      all.rig.measure(stance, view, [64, 64]);
      const its = all.rig.numbers;
      for (let i = 0; i < grows.length; i++) for (let j = 0; j < 3; j++) list[i * 3 + j] = its[slots.uCrown + i * 16 + 12 + j];
      if (!after) for (const [slot, many] of COLOURS) for (let i = 0; i < many * 4; i++) U[slots[slot] + i] = its[slots[slot] + i];
    });
    turnedTo = -1;
  }
  /** What grows on his head changes its colour when that has come up to it (rig.js, `tintOf`). */
  function light(k) {
    if (k === turnedTo) return;
    turnedTo = k;
    const [a, b] = lit;
    for (let i = 0; i < grows.length; i++) for (let j = 0; j < 3; j++) U[slots.uCrown + i * 16 + 12 + j] = mix(a[i * 3 + j], b[i * 3 + j], k);
  }
  function turnInto(f, much) {
    if (under()) {
      // Never two at once: the first hurries to its end.
      waiting = [f, much];
      const fast = Math.max(change.speed, (3.75 - come() + change.lag) / 0.26);
      change.at = time - (come() + 0.2) / fast;
      change.speed = fast;
      return;
    }
    const [speed, rise] = paces[f];
    from = to;
    to = skinOf(f, much);
    Object.assign(change, { at: time, speed: speed * usual.speed, lag: 0.13 * speed * usual.speed, much: rise * mix(0.4, 1, much), light: f === "sad" ? 0.35 : 1 });
    U[slots.uTurnB] = rnd() * 40;
    colour();
  }
  function feel(f, much = 1) {
    if (f === is) return;
    is = f;
    turnInto(f, much);
  }
  const heart = [0, surface.height * 0.62, build.body.depth * surface.wide * 0.95];
  const ripple = (high = 0.6, _, speed = 3.2, wide = 0.4) => {
    waves.push({ speed, high, wide, age: 0 });
    waves = waves.slice(-4);
  };
  let rung = true; // whether there are rings in his numbers that have to go

  // What grows on him: which way it goes and how it is bent does not change, unless it flickers. How far it is out does.
  const ways = grows.map((c) => {
    const l = Math.hypot(...c.to);
    return { ...c, way: c.to.map((v) => v / l), bend: c.bend ?? [0, 0, 0], kind: (KIND[c.kind ?? "horn"] ?? 2) + (c.on === undefined ? 0 : 4), low: c.low ?? 0, flicker: c.flicker ?? 0 };
  });
  let grown_ = -1;
  function grow() {
    grown_ = crown;
    const wide = Math.sqrt(Math.max(0, crown));
    for (let i = 0; i < ways.length; i++) {
      const c = ways[i];
      const a = slots.uCrown + i * 16;
      U[a + 3] = crown > 0.01 ? c.kind : -1;
      // Restless by itself, as a flame is (rig.js, `bent`).
      const f = c.flicker;
      const dx = f ? f * drift(time * 5.1, i * 5 + 1) : 0;
      const dz = f ? f * 0.6 * drift(time * 4.3, i * 5 + 3) : 0;
      U[a + 4] = c.way[0];
      U[a + 5] = c.way[1];
      U[a + 6] = c.way[2];
      U[a + 7] = c.long * crown * (1 + (f ? 0.5 * f * drift(time * 7, i * 3) : 0));
      U[a + 8] = c.bend[0] + dx;
      U[a + 9] = c.bend[1] - 0.5 * (dx * dx + dz * dz);
      U[a + 10] = c.bend[2] + dz;
      U[a + 11] = c.wide * wide;
      // What sits on the end of another goes wherever that end goes (rig.js, `measure`).
      for (let j = 0; j < 3; j++) {
        const from = c.on === undefined ? c.at[j] * head.half[j] : ends[c.on * 3 + j];
        U[a + j] = c.on === undefined ? c.at[j] : (from - c.low * U[a + 7] * U[a + 4 + j]) / head.half[j];
        ends[i * 3 + j] = from + (U[a + 4 + j] + U[a + 8 + j]) * U[a + 7];
      }
    }
  }
  function ring(dt, float) {
    if (dt > 0 && waves.length) waves = waves.filter((r) => (r.age += dt) * r.speed < 4.6);
    if (!waves.length && !rung) return;
    rung = waves.length > 0;
    for (let i = 0; i < 4; i++) {
      const a = slots.uRing + i * 4;
      const b = slots.uRingB + i * 4;
      const r = waves[i];
      U[a + 3] = r ? r.age * r.speed * big : -99;
      if (!r) continue;
      const go = smooth(0, 0.12, r.age) * (1 - smooth(1.6, 3.2, r.age * r.speed));
      U[a] = heart[0] * big;
      U[a + 1] = float + heart[1] * big;
      U[a + 2] = heart[2] * big;
      U[b] = 0.036 * r.high * go * big;
      U[b + 1] = r.wide * 0.55 * big;
      U[b + 2] = 0.34 * r.high * go;
    }
  }
  // What stands here once stands here for good.
  const H = slots.uHead;
  // The edge at which a colour comes over him is torn, as light in mist is. So small that would be a stain on his chin.
  U[slots.uTurnB + 1] = 0.25;
  U[slots.uMist] = U[slots.uForm + 1] = 0;
  U[slots.uHeadBall + 3] = ((hw + tall + hd) / 3) * big;
  build.headLights.forEach((l, i) => U.set(l.slice(0, 3), slots.uHLamp + i * 4));
  for (let i = grows.length; i < CROWN; i++) U[slots.uCrown + i * 16 + 3] = -1;
  grows.forEach((c, i) => (U[slots.uCrown + i * 16 + 15] = c.flat ?? 1));
  let seen = null; // the camera he was seen through last
  let wide_ = 0;
  let high_ = 0;
  const shown = { gpu: null, numbers: U, melt: MELT, name, next: undefined, only: 1, crown: false, floor: undefined };

  const me = {
    name, stance, aloft: 0, becoming: null, rig: all.rig, feel, ripple, told,
    /** How far a change of colour has come over his skin. */
    get front() { return come() - change.lag; },
    body: { get: (k) => told[HEAD.indexOf(k)] ?? other[k] ?? 0, set: (k, v) => (HEAD.includes(k) ? (told[HEAD.indexOf(k)] = v) : (other[k] = v)), push() {} },
    put(what) { crown = what.crown ?? crown; },
    get crown() { return crown; },
    set crown(v) { crown = v; },
    lead(f) { calling = f; },
    become() {},
    get time() { return time; },
    out: { numbers: U, head: [0, 0, 0] },
    step(dt, cam, screen) {
      time += dt;
      calling?.(time, pose, dt);
      const float = head.hover * (1 + 0.3 * Math.sin(time * 1.7 + seed));
      R.yaw = told[0];
      R.nod = told[1];
      R.roll = told[2];
      const T = turned(R);
      const hs = told[6];
      const wide = 1 / Math.sqrt(hs);
      const at = me.out.head;
      at[0] = big * (head.seat[0] + R.roll * tall * 0.85 + told[3]);
      at[1] = float + big * (head.seat[1] + tall * hs - Math.abs(R.roll) * 0.03 - Math.abs(R.nod) * 0.02 + told[4]);
      at[2] = big * (head.seat[2] - R.nod * tall * 0.7 + told[5]);
      for (let j = 0; j < 3; j++) {
        U[H + j] = T[j] * wide * big;
        U[H + 4 + j] = T[3 + j] * hs * big;
        U[H + 8 + j] = T[6 + j] * wide * big;
        U[H + 12 + j] = U[slots.uHeadBall + j] = at[j];
      }
      if (cam !== seen || screen[0] !== wide_ || screen[1] !== high_) {
        seen = cam;
        wide_ = screen[0];
        high_ = screen[1];
        U.set(cam.vp, slots.uVP);
        U.set(cam.eye, slots.uEye);
        U[slots.uScreen] = wide_;
        U[slots.uScreen + 1] = high_;
        U[slots.uScreen + 2] = cam.f;
      }
      U[slots.uEye + 3] = time;
      U[slots.uRoot + 13] = float;
      U[slots.uHeart + 1] = float + surface.height * 0.64 * big;
      U[slots.uLook] = told[7];
      U[slots.uLook + 3] = stance.night;
      if (waiting && !under()) {
        const [f, much] = waiting;
        waiting = null;
        turnInto(f, much);
      }
      const edge = come();
      const alive = edge < 4.75 ? 1 : 0;
      U[slots.uTurn] = edge - change.lag;
      U[slots.uTurn + 1] = 0.05 * change.much * alive;
      U[slots.uTurn + 2] = U[slots.uTurn] + 0.23;
      U[slots.uTurn + 3] = 0.85 * change.light * alive;
      if (grows.length) {
        if (crown !== grown_ || flickers) grow();
        if (change.at > 0) light(smooth(-0.13, 0.13, edge - change.lag - 2.1));
      }
      ring(dt, float);
      return me.out;
    },
    /** What the brush wants to know of him now. It is the same one every time: whoever wants to keep it has to copy it. */
    picture(gpu) {
      shown.gpu = gpu;
      shown.numbers = U;
      shown.name = name;
      shown.next = shown.floor = undefined;
      shown.crown = grows.length > 0 && crown > 0.01;
      return shown;
    },
  };
  return me;
}
const COLOURS = [["uTint", LAMPS], ["uTintB", LAMPS], ["uTwo", LAMPS], ["uTwoB", LAMPS], ["uHTint", HEAD_LAMPS], ["uHTintB", HEAD_LAMPS], ["uHTwo", HEAD_LAMPS], ["uHTwoB", HEAD_LAMPS]];
const MELT = [0, 0, 1, 1];
const KIND = { horn: 0, leaf: 1, ball: 2, orb: 3 };

const FINEST = 6e6; // so many pixels are painted in one go, and no more
/**
 * As many working heads as a page wants, each on an ordinary 2D canvas. All that move in a frame are painted in one go, side by
 * side on one hidden sheet, and copied from there. Small ones are painted larger than they are shown: that keeps their eyes and
 * what grows on them crisp.
 */
export function createHeads({ night = 0 } = {}) {
  const sheet = document.createElement("canvas");
  let painter = createPainter(sheet);
  if (!painter) return null;
  const all = new Map();
  let laid = false;
  sheet.addEventListener("webglcontextlost", (e) => e.preventDefault());
  sheet.addEventListener("webglcontextrestored", () => {
    painter = createPainter(sheet);
    for (const one of all.values()) {
      one.gpu = painter.add(one.name);
      one.worker.forget();
    }
  });
  const watch = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((list) => {
    for (const { target, isIntersecting } of list) if (all.has(target)) all.get(target).seen = isIntersecting;
  }, { rootMargin: "60px" });

  let line = []; // everybody, the large ones first: so they fill the sheet row after row
  function lay() {
    laid = true;
    for (const one of all.values()) {
      const { width, height } = one.target;
      const over = height <= 100 ? 3 : height <= 240 ? 2 : height <= 480 ? 1.5 : 1;
      const [w, h] = [width, height].map((v) => Math.max(8, Math.round((v * over) / 8) * 8));
      one.screen = [w, h];
      one.cam = one.worker.view(w / h);
      Object.assign(one.how, { width: w, height: h, edge: [w * 0.07, h * 0.07, h * 0.07], share: over > 1 ? 0.5 : undefined });
    }
    line = [...all.values()].sort((a, b) => b.how.height - a.how.height);
  }
  const round = []; // whoever is painted in this go
  /** Paints them, and hands every picture to the canvas it is for. */
  function paint() {
    if (!round.length) return;
    const area = round.reduce((n, { how }) => n + how.width * how.height, 0);
    const wide = Math.min(4096, Math.max(round[0].how.width, Math.ceil(Math.sqrt(area) / round[0].how.width) * round[0].how.width));
    let [x, y, row, W] = [0, 0, 0, 0];
    for (const { how } of round) {
      if (x + how.width > wide) [x, y, row] = [0, y + row, 0];
      how.x = x;
      how.y = y;
      x += how.width;
      row = Math.max(row, how.height);
      W = Math.max(W, x);
    }
    const H = y + row;
    if (sheet.width < W || sheet.height < H) [sheet.width, sheet.height] = [Math.max(sheet.width, W), Math.max(sheet.height, H)];
    painter.drawAll(round.map((one) => one.how));
    for (const { g, target, how } of round) {
      g.globalCompositeOperation = "copy";
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = "high";
      g.drawImage(sheet, how.x, sheet.height - how.y - how.height, how.width, how.height, 0, 0, target.width, target.height);
    }
    round.length = 0;
  }

  const heads = {
    /** 0 on a light page, 1 on a dark one. */
    night,
    get ready() { return painter.ready(); },
    /**
     * Puts a working head on this canvas and hands out its worker. size: how large the head is, in CSS pixels; the canvas is
     * then made two and a half times that. Left out, the canvas stays as it is. room: see createWorker.
     */
    add(target, name, { size = null, ...more } = {}) {
      heads.remove(target);
      const dots = Math.min(3, globalThis.devicePixelRatio || 1);
      if (size) {
        target.width = target.height = Math.round(size * ROOM * dots);
        target.style.width = target.style.height = `${size * ROOM}px`;
      }
      const shown = size ?? target.height / ROOM / dots;
      const small = Math.round(smooth(150, 44, shown) * 20) / 20;
      const seed = more.seed ?? 1 + Math.random() * 999;
      const soul = createHead(name, { seed });
      const worker = createWorker(soul, { small, ...more, seed });
      worker.start({ now: true });
      all.set(target, { target, name, soul, worker, gpu: painter.add(name), g: target.getContext("2d"), seen: true, cam: null, screen: null, how: { souls: [] } });
      watch?.observe(target);
      laid = false;
      return worker;
    },
    remove(target) {
      const one = all.get(target);
      if (!one) return;
      watch?.unobserve(target);
      one.worker.end(painter);
      painter.drop(one.gpu);
      all.delete(target);
      laid = false;
    },
    /** The canvas has another size now. */
    changed() { laid = false; },
    /** Lets `dt` seconds go by for everyone who can be seen, and draws them. */
    step(dt) {
      if (!all.size || !painter.ready()) return false;
      if (!laid) lay();
      let area = 0;
      for (const one of line) {
        if (!one.seen) continue;
        const { soul, worker, how } = one;
        soul.stance.night = how.night = heads.night;
        worker.step(dt);
        soul.step(dt, one.cam, one.screen);
        area += how.width * how.height;
        if (area > FINEST && round.length) {
          paint();
          area = how.width * how.height;
        }
        how.souls = worker.pictures(painter, one.gpu);
        round.push(Object.assign(one, { how: Object.assign(how, worker.paint(how.height)) }));
      }
      paint();
      return true;
    },
    workerOf: (target) => all.get(target)?.worker ?? null,
    get size() { return all.size; },
    stop() {
      for (const target of [...all.keys()]) heads.remove(target);
      watch?.disconnect();
    },
    painter: () => painter,
  };
  return heads;
}
