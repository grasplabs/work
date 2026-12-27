// Who is meant. The app names him with a design: one of the eleven, or the head of one on the body of another. Or it hands over
// all of him, as make.js made him and a database gave him back. Then he is looked over first, and the engine knows him for as
// long as somebody on the page is him. His name there is worked out from what he is made of: two cards with the same one share
// him, wherever they got him from.
import { CROWN, HEAD_LAMPS, LAMPS } from "./film/shaders.js";
import { addBuild, builds, dropBuild } from "./film/shapes.js";

// ------------------------------------------------------------ what is wrong is said once, and never stops a page
const said = new Set();
export function say(what) {
  if (said.has(what) || said.size > 40) return;
  said.add(what);
  console.warn(`Souls: ${what}`);
}
const INSTEAD = "Cairn stands in for him.";

// ------------------------------------------------------------ looking him over
const wrong = (where, what) => {
  throw new TypeError(`${where} ${what}`);
};
const shown = (v) => (v === undefined ? "missing" : `${JSON.stringify(v) ?? typeof v}`.slice(0, 40));
const number = (v, where, least = -12, most = 12) => {
  if (!Number.isFinite(v) || v < least || v > most) wrong(where, `is ${shown(v)}`);
};
const list = (v, where, least, most = least) => {
  if (!Array.isArray(v) || v.length < least || v.length > most) wrong(where, `should be a list of ${least === most ? least : `${least} to ${most}`}`);
  return v;
};
const row = (v, where, n, ...within) => list(v, where, n).forEach((x, i) => number(x, `${where}[${i}]`, ...within));
/** Numbers by name: [least, most, whether he cannot do without it]. */
const numbers = (o, where, table) => {
  if (typeof o !== "object" || Array.isArray(o)) wrong(where, `is ${shown(o)}`);
  for (const [key, [least, most, must]] of Object.entries(table)) if (must || o[key] !== undefined) number(o[key], `${where}.${key}`, least, most);
};
const lamps = (v, where, n) => list(v, where, n).forEach((l, i) => {
  const at = `${where}[${i}]`;
  list(l, at, 6);
  row(l.slice(0, 3), at, 3);
  number(l[3], `${at}[3]`, 0.02, 6);
  number(l[4], `${at}[4]`, 0, 9);
  colour(l[5], `${at}[5]`);
});
const colour = (v, where) => {
  if (typeof v !== "string" || !/^#[0-9a-f]{6}$/i.test(v)) wrong(where, `is ${shown(v)}, not a colour like #8baaff`);
};
const balls = (v, where) => list(v, where, 0, 40).forEach((b, i) => row(b, `${where}[${i}]`, 4));

// Wide enough for everybody who could ever be drawn, and narrow enough that nothing in the engine runs off to nowhere.
const SELF = { size: [0.15, 3], hover: [-1, 4], moody: [0, 1], rim: [0, 4] };
const BODY = { depth: [0.15, 2.5, true], belly: [-1, 1], bellyAt: [-2, 12], facets: [0.6, 12], melt: [0.01, 1] };
const LOBES = { n: [0, 40, true], much: [-0.7, 0.7, true], from: [-2, 12, true], to: [-2, 12, true], turn: [-12, 12] };
const HEAD = {
  w: [0.08, 1.6, true], h: [0.08, 1.6, true], d: [0.08, 1.6, true], top: [1, 12], bottom: [1, 12], side: [1, 12], taper: [-0.8, 0.8], cheeks: [-0.7, 0.7],
  point: [-1, 2], pinch: [-1, 0.95], flat: [0, 1], melt: [0.01, 1],
};
const ARMS = { upper: [0.05, 4, true], fore: [0.05, 4, true], hand: [0.05, 4, true], near: [-9, 9] };
const EYES = { size: [0.1, 4], apart: [0, 1.5], y: [-1, 1], wide: [0.1, 4], high: [0.1, 4] };
const NATURE = { quick: [0.2, 4], loose: [0.2, 4], big: [0, 4] };
/** What can grow on a head (rig.js, uCrown). A new kind there has to be named here too. */
const KINDS = ["horn", "leaf", "ball", "orb"];
const GROWN = { long: [0.01, 4, true], wide: [0.004, 1.5, true], flat: [0.05, 4], flicker: [0, 2], loose: [0, 6], low: [-2, 2], moody: [0, 1] };

/** Goes through all of him, and throws at the first thing that is not as it should be. */
function lookOver(b) {
  numbers(b, "he", SELF);
  const { body, head, arms, crown = [], two } = b;
  numbers(body ?? "missing", "body", BODY);
  const line = list(body.line, "body.line", 4, 80);
  line.forEach((p, i) => {
    row(p, `body.line[${i}]`, 2);
    number(p[0], `body.line[${i}][0]`, 0, 5);
    if (i && p[1] < line[i - 1][1] - 0.15) wrong(`body.line[${i}]`, "goes down again");
  });
  const [wide, high, low] = [Math.max(...line.map((p) => p[0])), Math.max(...line.map((p) => p[1])), Math.min(...line.map((p) => p[1]))];
  if (wide < 0.1 || high - low < 0.2) wrong("body.line", "has no body in it");
  if (body.lobes !== undefined) numbers(body.lobes, "body.lobes", LOBES);
  if (body.sweep !== undefined) row(body.sweep, "body.sweep", 3);
  if (body.balls !== undefined) balls(body.balls, "body.balls");
  numbers(head ?? "missing", "head", HEAD);
  if (head.lean !== undefined) row(head.lean, "head.lean", 2);
  if (head.balls !== undefined) balls(head.balls, "head.balls");
  row(b.seat, "seat", 3);
  numbers(arms ?? "missing", "arms", ARMS);
  row(arms.shoulder, "arms.shoulder", 3);
  if (arms.at !== undefined) row(arms.at, "arms.at", 3);
  row(arms.thick, "arms.thick", 5, 0.01, 2);
  if (b.eyes !== undefined) numbers(b.eyes, "eyes", EYES);
  if (b.nature !== undefined) numbers(b.nature, "nature", NATURE);
  if (b.mien !== undefined) {
    numbers(b.mien, "mien", {});
    for (const [k, v] of Object.entries(b.mien)) number(v, `mien.${k}`, -3, 3);
  }
  lamps(b.lights, "lights", LAMPS);
  lamps(b.headLights, "headLights", HEAD_LAMPS);
  list(crown, "crown", 0, CROWN).forEach((c, i) => {
    const at = `crown[${i}]`;
    numbers(c ?? "missing", at, GROWN);
    row(c.at, `${at}.at`, 3);
    row(c.to, `${at}.to`, 3);
    if (Math.hypot(...c.to) < 0.01) wrong(`${at}.to`, "points nowhere");
    if (c.kind !== undefined && !KINDS.includes(c.kind)) wrong(`${at}.kind`, `is ${shown(c.kind)}`);
    if (c.bend !== undefined) row(c.bend, `${at}.bend`, 3);
    colour(c.light, `${at}.light`);
    // What sits on another thing comes after it in the list.
    if (c.on !== undefined && !(Number.isInteger(c.on) && c.on >= 0 && c.on < i)) wrong(`${at}.on`, `is ${shown(c.on)}`);
  });
  if (two !== undefined) {
    numbers(two, "two", {});
    if (two.turn !== undefined) number(two.turn, "two.turn");
    lamps(two.lights, "two.lights", LAMPS);
    lamps(two.headLights, "two.headLights", HEAD_LAMPS);
  }
}

// What an app says of a design, and may have spread over him: none of it is part of who he is.
const ASIDE = new Set([
  "soul", "bodyForm", "palette", "mood", "follow", "headRatio", "aura", "soulSpike", "spacing", "eyePreset", "expressive", "intensity", "tempo", "stroke", "ball", "closeup",
]);
/** A copy of his own, which nobody can change behind our back. Its keys are in one order: a database gives them back in any. */
function copy(v, deep = 0) {
  if (deep > 8) wrong("he", "goes round in circles");
  if (Array.isArray(v)) return v.map((x) => copy(x, deep + 1));
  if (typeof v !== "object") return v;
  const out = {};
  for (const k of Object.keys(v).sort()) if (v[k] !== null && v[k] !== undefined && typeof v[k] !== "function") out[k] = copy(v[k], deep + 1);
  return out;
}
export function tidy(build) {
  const own = {};
  for (const k of Object.keys(build)) if (!ASIDE.has(k)) own[k] = build[k];
  // These two are words of a design as well, but there they are a name and a number.
  if (typeof own.crown === "string") delete own.crown;
  if (typeof own.eyes === "number") delete own.eyes;
  return copy(own);
}
/** A long number out of a text: two texts that differ in one letter have nothing in common. */
export function hash(text) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}
const nameOf = (tidied) => `soul-${hash(JSON.stringify(tidied)).toString(36)}`;
/** The name that goes with a whole Soul: the same for the same one, on every page and every day. */
export const idOf = (build) => nameOf(tidy(build));

/** Whether this is a whole Soul, or meant to be one, and not a design. */
const PARTS = ["body", "head", "seat", "arms", "lights", "headLights"];
const isThing = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
export const isWhole = (v) => isThing(v) && PARTS.some((k) => v[k] !== undefined);

/** Lets the engine know him. Gives his name there, or null when he is broken. */
function enrol(build) {
  try {
    const his = tidy(build);
    const id = nameOf(his);
    if (!builds[id]) {
      lookOver(his);
      for (const c of his.crown ?? []) c.bend ??= [0, 0, 0]; // it may be left out, but the engine counts on it
      own(id, his);
    }
    return id;
  } catch (e) {
    say(`a Soul${typeof build.name === "string" ? ` called ${build.name}` : ""} is broken (${e.message}). ${INSTEAD}`);
    return null;
  }
}

/**
 * What an app hands over, whatever it is: { design, id }. id: his name in the engine, when it is all of him. A text is the
 * name of one of the eleven, or JSON as it came out of a database.
 */
export function read(given) {
  if (given === undefined) return { design: {}, id: null };
  if (typeof given === "string") {
    if (!given.trimStart().startsWith("{")) return { design: { soul: given }, id: null };
    try {
      return read(JSON.parse(given));
    } catch {
      say(`this is not JSON: ${given.slice(0, 40)} ${INSTEAD}`);
      return { design: {}, id: null };
    }
  }
  if (!isThing(given)) {
    say(`${shown(given)} is not a design. ${INSTEAD}`);
    return { design: {}, id: null };
  }
  const whole = isWhole(given) ? given : isThing(given.soul) ? given.soul : null;
  if (!whole) return { design: given, id: null };
  const id = enrol(whole);
  return { design: id ? given : {}, id };
}

// ------------------------------------------------------------ who is on the page
const LATER = 4000; // a list that is drawn anew lets go of him and takes him back in one breath
const ours = new Set(); // everybody the engine knows only because of this page
const held = new Map(); // and how many places show him
const told = [];
let sweeping = 0;
/** Calls `f(name)` when somebody is let go of. */
export const onGone = (f) => told.push(f);
/** Lets the engine know somebody under this name, until nobody shows him any more. */
export function own(name, build) {
  addBuild(name, build);
  ours.add(name);
  later();
}
export const hold = (name) => {
  if (ours.has(name)) held.set(name, (held.get(name) ?? 0) + 1);
};
export function release(name) {
  if (!held.has(name)) return;
  if (held.get(name) > 1) return held.set(name, held.get(name) - 1);
  held.delete(name);
  later();
}
function later() {
  if (sweeping) return;
  sweeping = setTimeout(sweep, LATER);
  sweeping.unref?.(); // outside a browser nobody waits for it
}
/** Lets go of everybody whom nobody shows. */
export function sweep() {
  clearTimeout(sweeping);
  sweeping = 0;
  for (const name of ours) {
    if (held.has(name)) continue;
    ours.delete(name);
    for (const f of told) f(name);
    dropBuild(name);
  }
}
/** For tests: how many the engine knows because of this page, and how many of them are shown. */
export const roll = () => ({ known: ours.size, shown: held.size });
