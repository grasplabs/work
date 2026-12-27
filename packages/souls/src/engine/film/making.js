// Somebody gets a colleague. It begins as a small light over Stephen's hand, and every answer makes more of it: colours, a skin, weight; it
// lies on the floor and something moves in it; it hears its name and opens its eyes; and then it is born. One shot, in the
// same room as the first meeting (meet.js), and it begins with the picture that one ends with (lamp.js). What the page has to do with it is
// app/making.js.
import { bell, span } from "./acts.js";
import { hex } from "./colour.js";
import { PEARL, ROUND, createLens, handover, HEAD, offers, overHand, regard } from "./lamp.js";
import { TAU, clamp, drift, ease, mix, random, smooth } from "./math.js";
import { flatHands, hold } from "./poses.js";
import { addBuild, builds, headSeen } from "./shapes.js";
import { createSoul } from "./soul.js";
import { createSparks } from "./sparks.js";

const as = (name, by) => ({ ...flatHands[name], ...by });
const SIDES = ["L", "R"];
const both = (p, what, much) => {
  hold(p, "L", what, much);
  hold(p, "R", what, much);
};
const there = (t, a, b) => ease((t - a) / (b - a));
/** Eyes that smile. */
const glad = (p, on) => {
  p.open = mix(p.open, 0.36, on);
  p.bend = mix(p.bend, 1.4, on);
  p.eyeW += 0.16 * on;
  p.cheek = mix(p.cheek, 0.9, on);
};
/** From one turning point to the next, slowing down into each. */
const swing = (t, points) => {
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) if (t < points[i][0]) return mix(points[i - 1][1], points[i][1], smooth(points[i - 1][0], points[i][0], t));
  return points.at(-1)[1];
};

// ------------------------------------------------------------ the egg
const R = 0.8; // half as wide it is, when it is as large as it gets
const circle = Array.from({ length: 15 }, (_, i) => {
  const a = (i / 14) * Math.PI;
  return [Math.sin(a) * 0.52, 0.7 - Math.cos(a) * 0.5];
});
/**
 * The name of an egg in the colours of `like`. It is all head: so it has its eyes from the beginning, under its skin, and when he is born it
 * becomes the head he has. His body and his arms are small in there, and wait.
 */
export function eggOf(like, add = addBuild) {
  const key = `${like}, egg`;
  if (builds[key]) return key;
  const { lights, headLights, two } = builds[like], { arms } = builds.peach;
  const hung = (list) => list.map((l, i) => {
    const [x, y, z] = builds.cairn.lights[i];
    return [x * 0.6, y * 0.64, z * 0.6, ...l.slice(3)];
  });
  add(key, {
    name: "Egg", size: 1, nature: builds.peach.nature,
    body: { line: circle, depth: 1, belly: 0, bellyAt: 0.5 },
    head: { w: R, h: 0.77, d: R, top: 2, bottom: 2, side: 2, cheeks: 0.02 },
    seat: [0, 0.03, 0],
    arms: { ...arms, ...ARMS },
    eyes: { size: 1.16, apart: 0.42, y: -0.06 },
    lights: hung(lights), headLights,
    ...(two && { two: { ...two, lights: hung(two.lights) } }),
  });
  return key;
}

// ------------------------------------------------------------ Stephen's hands
/** It has become heavy: it takes his hand down with it. */
const SAGS = as("show", { x: 1.22, y: 0.62, z: 1.2, ax: 0.2, ay: -0.24, az: 0.94, px: -0.1, py: 0.96, pz: 0.26, ex: 0.9, ey: -0.5, ez: -0.2, reach: 1.2, curl: 0.3 });
/** Both hands under it, before his belly. */
const CRADLE = as("show", { x: 0.36, y: 0.62, z: 1.55, ax: -0.6, ay: 0.25, az: 0.7, px: -0.45, py: 0.85, pz: -0.1, ex: 1, ey: -0.2, ez: 0, reach: 1.22, curl: 0.34 });
const TALKS = as("gives", { x: 1.36, y: 1.14, z: 0.94 });
const ASKS = as("show", { x: 1.12, y: 1.32, z: 1.1, ax: 0.42, ay: 0.5, az: 0.7, px: -0.3, py: 0.62, pz: 0.72, reach: 1.12, curl: 0.16 });

/** The arms of the egg are in it until it stands free. */
const ARMS = { shoulder: [0.56, 0.72, 0.3], upper: 0.44, fore: 0.42, hand: 0.74 };

/** Where it comes to lie beside him, and stands afterwards; how much of the room is seen then; how far he steps aside for it, how far the picture
 * goes over to it, and up to it, as it opens its eyes, and how far he shrinks back, and how much smaller all of it is than a scene that has the whole picture. In a narrow picture they are nearer to each other. */
const WIDE = { place: [2.5, 0.35], apart: 0.62, aside: 0.3, closer: 0.13, back: 0.22, middle: 1.3, slides: 0.2, across: 7.6, wider: 1.6, high: 7, floor: 0.53, away: 1.8 };
const TALL = { place: [1.98, 0.62], apart: 1.1, aside: 0, closer: 0, back: 0, middle: 0.78, slides: 0.13, across: 5.6, wider: 2.0, high: 7.6, floor: 0.51, away: 1.6 };
/** They stand so much higher in the picture, as a share of it: under them people talk, and most of the room is for that. It is moved up as it is:
 * a camera that aimed lower would see them from under the floor. */
const UP = 0.18;
/** When each of these may be followed by the next, and when whoever asked for it is told. */
const LEAST = { one: 1.9, two: 3.1, three: 1.7, name: 2.7, born: 99 };
const TOLD = { one: 1.6, two: 2.4, three: 1.3, name: 2.7, born: 4.1 };
const STAGES = ["one", "two", "three", "name", "born"];
const POPS = 0.4; // it has a skin
const RISES = 0.45; // it leaves his hands
const LANDS = 1.9; // it lies on the floor
const WAKES = 1.16; // it opens its eyes
const LEAPS = 1.14; // and up it springs
const HELLO = 1.8; // so long its first wave is
const GOES = 0.55; // so long it takes them to go into their heads at the end

/**
 * names: { stephen }, the name of his build. eggOf(dye), named(shape, dye): the names of builds for what it will be. aspect: of the picture.
 * from: what the first meeting hands on, { stephen, sparks, lens, time }: he himself, the stars and the light, and the camera.
 */
export function createMaking({ names, seed = 1, aspect: first_ = 1.6, from = null, eggOf: eggFor, named }) {
  const { tall } = handover(first_), HOME = tall ? TALL : WIDE, [px, pz] = HOME.place;
  const rnd = random(seed + 9);
  let t = from?.time ?? 0, dt = 0, pace = 1;
  const t0 = t;
  /** When each thing began. */
  const began = {};
  const s = (name) => (name in began ? t - began[name] : -99);
  const line = []; // what has been asked for and waits until what goes on just now can spare him
  let stage = -1;

  // ---------------------------------------------------------- the camera
  const lens = from?.lens ?? createLens();
  let cam = null;
  /** Everything stands still, because somebody hears his name. */
  const hush = () => there(s("name"), 0, 0.3) * (1 - there(s("born"), 0.1, 0.6));
  /** How far he has stepped aside for it, from the last answer on: whoever comes out of it is wider than an egg. */
  let room = 0;
  const shot = {};
  function films(aspect) {
    const { shot: alone } = handover(aspect), b = s("born"), two = there(s("two"), 0.1, 1.2);
    // Nearer, where it opens its eyes; and back again before it leaps, so that all of both of them is seen.
    const near = there(s("name"), 0, 1.6) * (1 - there(b, 0.05, LEAPS - 0.1));
    // The picture is wider before he goes, so that he never leaves it.
    const wider = there(s("three"), 0, 0.9);
    room = HOME.apart * (0.25 * there(s("two"), 0.6, LANDS) + 0.75 * there(s("three"), 0.5, 2.4));
    const high = HOME.away * mix(Math.exp(alone.high), Math.max(HOME.high, (HOME.across + HOME.wider * wider) / aspect), two) * (1 - HOME.closer * near) * (1 + 0.03 * span(b, LEAPS, LEAPS + 0.1, LEAPS + 0.4, 2.6));
    shot.x = mix(alone.x, HOME.middle, two) + HOME.aside * near - HOME.slides * wider;
    shot.z = 0;
    shot.top = mix(0.53, HOME.floor, two) - HEAD / high;
    shot.high = Math.log(high);
    shot.far = alone.far + Math.log(HOME.away);
    shot.tilt = alone.tilt;
    cam = lens.go(shot, dt, aspect, b > LEAPS && b < 2 ? 7 : 3.1, t);
    for (let c = 0; c < 16; c += 4) cam.vp[c + 1] += 2 * UP * cam.vp[c + 3];
    // For it the middle of its own world is where it stands: so it can do there whatever a Soul can do, and is seen here.
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 3; c++) mine.vp[c * 4 + r] = cam.vp[c * 4 + r];
      mine.vp[12 + r] = cam.vp[12 + r] + cam.vp[r] * px + cam.vp[8 + r] * pz;
    }
    Object.assign(mine, { eye: [cam.eye[0] - px, cam.eye[1], cam.eye[2] - pz], x: cam.x, y: cam.y, z: cam.z, f: cam.f, aspect });
  }
  const mine = { vp: new Float32Array(16) };
  /** Where a place of the room is in the picture, from 0 to 1 across and down, and how many pictures high one unit is there. */
  function seen([x, y, z]) {
    const v = cam.vp, w = v[3] * x + v[7] * y + v[11] * z + v[15];
    return [0.5 + (v[0] * x + v[4] * y + v[8] * z + v[12]) / w / 2, 0.5 - (v[1] * x + v[5] * y + v[9] * z + v[13]) / w / 2, cam.f / w / 2];
  }
  /** What is under a place of the picture (0 to 1, across and down), so deep in the room. */
  function under(x, y, z) {
    const a = (2 * x - 1) * (cam.aspect / cam.f), b = (1 - 2 * (y + UP)) / cam.f;
    const way = [0, 1, 2].map((i) => cam.x[i] * a + cam.y[i] * b - cam.z[i]), k = (z - cam.eye[2]) / way[2];
    return [cam.eye[0] + way[0] * k, cam.eye[1] + way[1] * k, z];
  }

  // ---------------------------------------------------------- who is spoken to, and who speaks
  // Each is a number that goes to where it is wanted: so whatever comes in the middle of something else begins at once, and nothing jumps.
  const want = { listen: 0, think: 0, say: 0, mySay: 0, myListen: 0, myThink: 0 }, is = { ...want, loud: 0 };
  let loud = 0, pulse = 0, pulses = 0;
  const eyes = { at: [0, 0, 0], on: 0, want: null };

  // ---------------------------------------------------------- everybody
  const sparks = from?.sparks ?? createSparks({ seed, many: tall ? 170 : 230 }), { sun } = sparks;
  const stephen = from?.stephen ?? createSoul(names.stephen, { seed });
  let it = null; // what it is since it has a skin
  let who = null; // { shape, dye }: whom it will be
  let tones = null; // two of its colours, as light
  /** A place of the room, as it has it. */
  const own = [0, 0, 0];
  const his = ([x, y, z]) => { own[0] = x - px; own[1] = y; own[2] = z - pz; return own; };

  // ---------------------------------------------------------- the egg: where it is, how large, how it rocks
  const egg = { at: [px, R, pz], size: 0.06, sv: 0, y: 0, vy: 0, roll: 0, rv: 0, nod: 0, nv: 0 };
  /** Where the middle of it is. */
  const heart = [px, R, pz];
  /** Where his hands had it last. */
  const held = [px, R, pz];
  const kicks = [];
  let next = 0;
  function moves() {
    if (!it) return;
    const o = s("one"), d = s("two"), h = s("three"), n = s("name"), b = s("born");
    // It grows like something that was held, and gives a little too much of it at first.
    const goal = b > 0 ? 1 + 0.13 * span(b, 0, 0.85, LEAPS - 0.12, LEAPS) : n > 0 ? 1 : h > 0 ? 0.96 : d > LANDS - 0.1 ? 0.78 : d > 0 ? 0.66 : o > POPS - 0.14 ? 0.46 : 0.06;
    egg.sv += (170 * (goal - egg.size) - 15 * egg.sv) * dt;
    egg.size = Math.max(0.05, egg.size + egg.sv * dt);
    const r = R * egg.size, hands = stephen.out?.hands;
    // In his hand, in both his hands, and on the floor.
    if (hands && d < LANDS) {
      const [L, Q] = hands, two = there(o, 1.14, 1.5), apart = Math.min(0.94 * r, 0.5 * Math.hypot(L.middle[0] - Q.middle[0], L.middle[2] - Q.middle[2]));
      // It comes out of the light where that is, and drops into his hand.
      const lies = Math.sqrt(Math.max(0.01, (r + 0.07) ** 2 - apart * apart)), falls = clamp((o - POPS - 0.03) / 0.15) ** 2;
      for (let k = 0; k < 3; k++) {
        const one = mix(sun.at[k], Q.middle[k] + (k === 1 ? r + 0.07 : 0), falls), all = (L.middle[k] + Q.middle[k]) / 2 + (k === 1 ? lies : k === 2 ? 0.02 : 0);
        if (d < RISES) held[k] = mix(one, all, two);
      }
      // From there it goes by itself: up a little, round before him, and down beside him. Nobody has to carry it.
      const goes = smooth(RISES, LANDS, d), over = Math.sin(Math.PI * goes);
      egg.at[0] = mix(held[0], px, goes);
      egg.at[1] = mix(held[1], r, goes) + 0.5 * over;
      egg.at[2] = mix(held[2], pz, goes) + 0.4 * over;
      egg.y = 0;
    } else {
      if (egg.y > 0 || egg.vy > 0) egg.vy -= 21 * dt;
      egg.y += egg.vy * dt;
      if (egg.y < 0) {
        const hit = -egg.vy;
        egg.y = egg.vy = 0;
        it.body.push("headSquash", -0.5 * hit * (b > LEAPS ? 0.3 : 1));
        it.body.push("squash", (b > LEAPS ? 0.5 : -0.5) * hit); // born he comes down so fast that his own weight would press him flat: he holds against it
        it.splash(clamp(0.3 * hit, 0, 1.3));
      }
      egg.at[0] = px; egg.at[1] = r + egg.y; egg.at[2] = pz;
    }
    for (let k = 0; k < 3; k++) heart[k] = egg.at[k];
    // It rocks as a tumbler does; what kicks in there sets it going.
    const calm = 2.4 + 9 * hush() + 6 * there(b, LEAPS, LEAPS + 0.4);
    egg.rv += (-34 * egg.roll - calm * egg.rv) * dt;
    egg.nv += (-30 * egg.nod - calm * egg.nv) * dt;
    egg.roll += egg.rv * dt;
    egg.nod += egg.nv * dt;
    if (d > LANDS + 0.75 && t > next && n < 0 && b < 0) {
      const a = (rnd() < 0.5 ? -1 : 1) * (0.5 + 0.6 * rnd());
      kicks.push({ from: t, dir: [Math.sin(a), 0.1 + 0.5 * (rnd() - 0.3), Math.cos(a)], much: 0.13 + 0.06 * rnd(), told: false });
      if (kicks.length > 2) kicks.shift();
      next = t + 4 + 3 * rnd();
    }
  }
  /** What is under its skin just now. */
  const bump = [0, 0, 0];
  function presses(me, i, [x, y, z], high, wide, light) {
    const l = (R * 0.97) / Math.hypot(x, y, z);
    bump[0] = x * l; bump[1] = R + y * l; bump[2] = z * l;
    me.knock(i, bump, high, wide, light);
  }

  // ---------------------------------------------------------- Stephen
  function stephenDoes(p, me) {
    const o = s("one"), d = s("two"), h = s("three"), n = s("name"), b = s("born"), still_ = hush(), away = span(b, 0.3, 1.0, 1.9, 3);
    // A step back when it gets too bright.
    me.put({ x: -HOME.back * away - room, y: 0, z: 0 });
    if (s("home") > 0) intoHead(p, stephen, s("home"), 0);
    both(p, "rest", 1);

    // What he does while there is talk: how much of him is free for it.
    const lamp = 1 - there(o, POPS + 0.02, POPS + 0.26), sags = span(o, POPS + 0.02, POPS + 0.26, 0.86, 1.34);
    const cradle = there(o, 0.74, 1.32), lets = 1 - there(d, RISES, RISES + 0.75);
    // From the last answer on he only watches, and his arms hang down: what happens there is not his to do.
    const L = (1 - clamp(cradle * lets + span(d, 0, 0.3, LANDS, LANDS + 0.6))) * (1 - there(h, 0, 0.5) * (1 - there(b, 6, 6.6))), Q = L * (1 - lamp) * (1 - sags);
    const listens = is.listen * (1 - is.think), thinks = is.think, says = is.say * (1 - is.listen) * (1 - is.think) * (1 - still_);
    // Where he looks: at what is there with him, and at you; and where all of it is about that one, only there.
    const last = kicks.at(-1), since = last && h < 0 ? t - last.from : 9, bright = span(b, LEAPS - 0.42, LEAPS - 0.06, LEAPS + 0.22, LEAPS + 0.72);
    const only = clamp(span(o, 0, 0.12, 2.1, 2.6) + span(d, 0, 0.2, LANDS + 1.4, LANDS + 1.9) + span(h, 0.1, 0.4, 2.4, 2.8) + still_ + span(b, 0, 0.1, 4.9, 5.3) + 0.9 * span(since, 0.08, 0.2, 1.3, 1.7));
    const now_ = span((t + 1) % 5.6, 1.4, 1.6, 3, 3.2) * (1 - 0.7 * says) * (1 - eyes.on) * (1 - thinks), looks = Math.max(only, now_) * (1 - bright);

    // One hand under the light. It gets a skin, and all at once it is heavy: down goes his hand, and the other one comes to help.
    offers(p, stephen, lamp, t, { tall, looks: 0 });
    hold(p, "R", SAGS, sags);
    hold(p, "L", CRADLE, cradle * lets);
    hold(p, "R", CRADLE, there(o, 0.86, 1.3) * lets);
    // He rocks it a little, without knowing it.
    const rocks = there(o, 1.5, 2.4) * (1 - there(d, 0, 0.5)), rock = Math.sin(t * 1.55);
    p.Ly += 0.05 * rock * rocks;
    p.Ry -= 0.05 * rock * rocks;
    p.leanX += 0.035 * rock * rocks;
    p.roll += 0.05 * rock * rocks;
    const oh = span(o, POPS - 0.06, POPS + 0.02, 0.86, 1.1), bounce = bell(o - 0.62, 0.09) + 0.6 * bell(o - 1.32, 0.1);
    p.squash -= 0.05 * bounce;
    p.leanX += 0.13 * sags;
    p.leanZ += 0.1 * sags;
    p.eyeH += 0.3 * oh;
    p.eyeW += 0.1 * oh;
    p.upper -= 0.06 * oh;
    glad(p, span(o, 1.36, 1.56, 2.5, 2.8) * (1 - there(d, 0, 0.2)));

    // Even larger: he has to lean back. Then it leaves his hands, they go down, and he looks after it.
    const heavy = span(d, 0.05, 0.4, 0.6, 1.0);
    p.leanZ -= 0.12 * heavy;
    p.squash -= 0.035 * heavy;
    p.eyeH += 0.2 * span(d, 0.02, 0.14, 0.5, 0.7);
    p.Ly -= 0.1 * there(d, 0.05, 0.4) * lets;
    p.Ry -= 0.1 * there(d, 0.05, 0.4) * lets;
    p.headUp += 0.07 * heavy;
    const after = span(d, 0.6, 1.5, LANDS + 0.5, LANDS + 1.5);
    p.turn += 0.2 * after;
    p.leanX += 0.05 * after;
    p.roll += 0.06 * after;
    p.lower += 0.12 * span(d, 0.7, 1.0, LANDS, LANDS + 0.2);
    glad(p, span(d, LANDS + 0.6, LANDS + 0.8, LANDS + 2.2, LANDS + 2.5) * (1 - there(h, 0, 0.2)));

    // Something kicked: oh! He looks, and is glad about it.
    p.eyeH += 0.16 * span(since, 0.08, 0.16, 0.5, 0.8);
    p.headUp += 0.03 * bell(since - 0.16, 0.08);
    p.leanX += 0.03 * span(since, 0.1, 0.4, 1, 1.6);

    // It is so large all at once! He leans over to it a little, and is glad.
    p.eyeH += 0.24 * span(h, 0.1, 0.3, 0.9, 1.3);
    p.roll += 0.08 * there(h, 0.2, 1.1) * (1 - there(b, 0.16, 0.8));
    glad(p, span(h, 0.9, 1.15, 2.4, 2.8) * (1 - there(n, 0, 0.2)));

    // It hears its name: he does not breathe.
    p.breathDeep *= 1 - 0.8 * still_;
    p.eyeH += 0.12 * still_ * smooth(WAKES - 0.2, WAKES + 0.1, n);
    p.headZ += 0.04 * still_;

    // Too bright to look at: he leans back and narrows his eyes.
    p.eyeH += 0.24 * span(b, 0.1, 0.4, LEAPS - 0.4, LEAPS - 0.2);
    p.yaw -= 0.3 * bright;
    p.leanX -= 0.12 * bright + 0.03 * away;
    p.leanZ -= 0.08 * bright;
    p.open *= 1 - 0.7 * bright;
    const wonder = span(b, LEAPS + 0.6, LEAPS + 0.8, 2.6, 3);
    p.eyeH += 0.26 * wonder;
    p.eyeW += 0.08 * wonder;
    // That is the one. He has to swallow.
    const moved = there(b, 1.95, 2.7) * (1 - there(b, 6.4, 7.4));
    p.roll += 0.12 * moved;
    p.chest += 0.05 * span(b, 2.4, 3.1, 3.3, 4.1);
    p.squash -= 0.025 * span(b, 3.2, 3.7, 4.1, 4.8);
    p.heart += 0.9 * moved;
    p.nod -= 0.2 * span(b, 3.7, 3.95, 4.0, 4.35);
    glad(p, span(b, 2.9, 3.15, 6.2, 6.6));

    // Somebody writes: he listens.
    hold(p, "L", "hark", listens * L);
    p.leanX += 0.06 * listens;
    p.leanZ += 0.06 * listens;
    p.roll += 0.12 * listens;
    p.nod -= (0.05 + 0.05 * bell(s("key") - 0.1, 0.08)) * listens;
    p.eyeH += 0.06 * listens;
    // He thinks: his hand at his chin, his eyes up there where thoughts are, and now and then at the light, as if it knew.
    const asks = smooth(0.2, 0.6, Math.sin(t * 1.7));
    hold(p, "L", "chin", thinks * L);
    p.gazeX += (-0.55 + 1.05 * asks) * thinks;
    p.gazeY += (0.62 - 0.7 * asks) * thinks;
    p.yaw += (-0.2 + 0.36 * asks) * thinks;
    p.nod += (0.12 - 0.1 * asks) * thinks;
    p.roll += (0.1 - 0.06 * asks) * thinks;
    p.lower += 0.12 * thinks;
    // He speaks: with his hand, and all of him goes along, never twice in the same way.
    const beat = 0.5 + 0.5 * drift(t * 3.1, 2), far = 0.5 + 0.5 * drift(t * 1.3, 11), word = drift(t * 6.3, 4);
    hold(p, "L", TALKS, says * L * (0.36 + 0.6 * far));
    hold(p, "R", ASKS, says * Q * (0.2 + 0.7 * beat * (1 - far)));
    p.Ly += 0.14 * says * L * (beat - 0.4);
    p.Lax += 0.3 * says * L * word * far;
    p.nod += (0.035 - 0.12 * smooth(0.5, 1, beat)) * says;
    p.roll += 0.07 * drift(t * 1.1, 6) * says;
    p.yaw += 0.07 * drift(t * 0.9, 21) * says;
    p.squash += 0.014 * word * says;
    p.leanZ += 0.035 * says;
    p.cheek += 0.25 * says;
    p.heart += 0.3 * says;
    regard(p, stephen, !it ? sparks.sun.at : it.out && b > LEAPS ? face() : heart, looks);
  }
  const face_ = [0, 0, 0];
  /** Where his face is, once he has one. */
  const face = () => { const { head } = it.out; face_[0] = head[0] + px; face_[1] = head[1]; face_[2] = head[2] + pz; return face_; };

  // ---------------------------------------------------------- what comes out of it
  let free = false; // whether it has its own life by now
  function itDoes(p, me) {
    const o = s("one"), d = s("two"), h = s("three"), n = s("name"), b = s("born"), still_ = hush(), born = there(b, LEAPS, LEAPS + 0.5);
    both(p, "rest", 1);
    const { size } = egg, out = b > LEAPS;
    me.put({ x: egg.at[0] - px, y: out ? egg.y : egg.at[1] - R * size, z: egg.at[2] - pz, size: out ? mix(size, 1, born) : size, bare: 1 - there(b, LEAPS + 0.5, LEAPS + 0.8), crown: 0.01 + 0.99 * pops(b - LEAPS - 0.62) });
    p.aura += (0.9 + 0.5 * bell(o - POPS, 0.3) + 0.5 * pulse) * (1 - born);
    p.light *= 1 + (0.24 * pulse + 0.5 * bell(o - POPS, 0.26) + 0.12 * is.loud) * (1 - born);

    // It rocks. In his hands it lies still, and turns with them.
    p.roll += egg.roll * (1 - born);
    p.nod += egg.nod * (1 - born);
    const wobble = Math.sin(t * 5.2) * Math.exp(-1.6 * Math.max(0, o - POPS)) + 0.5 * Math.sin(t * 4.1) * Math.exp(-1.4 * Math.max(0, d - LANDS)) * there(d, LANDS - 0.05, LANDS);
    p.headSquash += (0.07 * wobble + 0.012 * Math.sin(t * 1.9) * (1 - still_)) * (1 - born);
    // It leans to where somebody writes, long before it can see.
    if (n < 0) {
      const lies = there(d, LANDS, LANDS + 1) * eyes.on;
      p.roll -= 0.1 * lies * Math.tanh(0.5 * (eyes.at[0] - px));
      p.nod -= 0.1 * lies;
    }

    // Something is in there, and moves.
    let used = 0;
    for (const k of kicks) {
      const u = t - k.from;
      if (u > 0.7) continue;
      presses(me, used++, k.dir, k.much * span(u, 0, 0.1, 0.2, 0.44) - 0.02 * bell(u - 0.5, 0.06), 0.24, 0.12 * span(u, 0, 0.1, 0.2, 0.5));
      if (!k.told && u > 0.04) {
        k.told = true;
        egg.rv -= 1.5 * k.dir[0];
        egg.nv += 0.7 * k.dir[2];
        pulses += 1.6;
      }
    }
    for (; used < 2; used++) me.knock(used, bump, 0);

    // Two eyes under its skin, shut. They shimmer.
    const shows = there(d, LANDS + 0.3, LANDS + 1.4), wake = swing(n, [[WAKES, 0], [WAKES + 0.12, 0.42], [WAKES + 0.3, 0.02], [WAKES + 0.42, 0.7], [WAKES + 0.54, 0.05], [WAKES + 0.7, 1]]), awake = n > 0 ? wake : b > 0 ? 1 : 0;
    const shut = 1 - awake, moods = 0.5 + 0.5 * drift(t * 1.4, 9), full = clamp(awake * 3);
    p.eyes *= mix((0.2 + 0.2 * moods) * shows, 1, full);
    p.glow *= mix(0.4 + 0.3 * moods, 1, full);
    p.open *= mix(0.03, 1, awake);
    p.bend -= 0.9 * shut;
    p.gazeX += 0.24 * drift(t * 0.8, 5) * shut * shows;

    // It hears its name. Who is that?
    const hears = span(n, 0.12, 0.5, 1.4, 1.95);
    p.roll -= 0.12 * hears - 0.13 * there(n, WAKES + 1.0, WAKES + 1.3) * (1 - there(b, 0, 0.3));
    p.nod += 0.1 * hears;

    // Its first look: it finds you. And it does not know yet how large its eyes should be.
    const looks = n > 0 ? 1 - there(b, 0.2, 0.5) : 0;
    p.eyeH += 0.2 * awake * looks;
    p.eyeW += 0.12 * awake * looks;
    p.gazeY -= 0.5 * span(n, WAKES + 0.3, WAKES + 0.5, WAKES + 0.82, WAKES + 1.0);
    p.gazeX -= 0.3 * span(n, WAKES + 0.3, WAKES + 0.5, WAKES + 0.72, WAKES + 0.9);
    if (b < 0 && n > WAKES + 2.4) glad(p, 0.9 * span((n - WAKES - 2.4) % 4.4, 0, 0.2, 1.1, 1.4));

    if (b > 0) births(p, me, b, born);
  }
  let grown = 0, grows = 0;
  /** What grows on his head comes last of all, and swings. */
  function pops(u) {
    grows += (((u > 0 ? 1 : 0) - grown) * 420 - 14 * grows) * dt;
    grown += grows * dt;
    return Math.max(0, grown);
  }
  /** Born. It draws a breath, and all the light of the room goes in with it; it holds it, trembles; and up. */
  function births(p, me, b, born) {
    if (b < LEAPS + 0.3) {
      const breath = span(b, 0, 0.8, LEAPS - 0.12, LEAPS), holds = span(b, 0.55, 0.85, LEAPS - 0.04, LEAPS + 0.02), low = span(b, LEAPS - 0.16, LEAPS - 0.03, LEAPS, LEAPS + 0.05), tight = span(b, 0.34, 0.5, LEAPS + 0.06, LEAPS + 0.2);
      p.headSquash += 0.1 * breath - 0.24 * low;
      p.roll += 0.035 * Math.sin(b * 61) * holds;
      p.light *= 1 + 0.9 * smooth(0.1, LEAPS, b) * (1 - smooth(LEAPS, LEAPS + 0.3, b));
      p.aura += 2.4 * smooth(0.1, LEAPS, b) * (1 - smooth(LEAPS, LEAPS + 0.4, b));
      p.open *= 1 - 0.96 * tight;
      p.bend += 1.6 * tight;
    }
    if (b < LEAPS) return;
    const u = b - LEAPS;
    me.becomes(named(who.shape, who.dye), mix(-0.4, 3.8, smooth(0, 0.56, u)), { light: 0.7, rise: 0.4 });
    // Up, long and thin, and down on his foot, for the first time. Only then do his arms come out of him, one on either side.
    p.squash += 0.26 * bell(u - 0.15, 0.11);
    p.headUp += 0.34 * bell(u - 0.14, 0.1) * (1 - 0.4 * born);
    const wide = span(u, 0.2, 0.34, 1.1, 1.3);
    p.eyeH += 0.34 * wide;
    p.eyeW += 0.1 * wide;
    // He looks at the one who made him.
    regard(p, it, his(stephen.out.head), span(u, 0.95, 1.2, 1.8, 2.05));
    glad(p, span(u, 1.15, 1.4, 1.9, 2.15));
    // And then he says hello to you: one hand, on the side where nobody stands, and well away from his body.
    const v = u - 2.0;
    if (v >= HELLO) free = true;
    else if (v > 0) {
      const up = span(v, 0, 0.5, 1.2, HELLO - 0.05);
      hold(p, "R", "wave", up);
      p.Rax += 0.34 * Math.sin((v - 0.4) * 9) * span(v, 0.4, 0.6, 1.1, 1.3);
      p.roll += 0.07 * up;
      glad(p, span(v, 0.2, 0.4, 1.4, 1.7));
    }
  }
  /** The end of it: all of him goes into his head. That stays where it was, as large as it was (`size`), or goes out like a light. */
  function intoHead(p, who_, u, size) {
    const { form, now } = who_.rig, seat = (form.build.seat[1] + now.half[1]) * (form.build.size ?? 1);
    const k = mix(1, size, ease((u - 0.12) / (GOES - 0.12)));
    who_.put({ size: Math.max(0.02, k), y: seat * (1 - k), only: ease((u - 0.02) / (GOES - 0.1)) });
    p.squash += 0.1 * bell(u - 0.08, 0.05);
    glad(p, span(u, 0, 0.12, GOES, GOES + 0.2));
    p.aura *= size ? 1 : 1 - smooth(0.2, GOES, u);
  }
  /** What is added to his own life while there is talk. */
  function lives(_, p) {
    if (s("home") > 0) {
      both(p, "rest", 1);
      return intoHead(p, it, s("home"), 1);
    }
    const listens = is.myListen * (1 - is.myThink), thinks = is.myThink, says = is.mySay * (1 - is.myListen) * (1 - is.myThink);
    if (listens + thinks + says < 0.004) return;
    hold(p, "R", "hark", listens);
    p.roll += 0.12 * listens + 0.09 * thinks;
    p.leanZ += 0.05 * listens;
    hold(p, "R", "chin", thinks);
    p.gazeX += (0.5 - 0.6 * smooth(0.1, 0.6, Math.sin(t * 1.5))) * thinks;
    p.gazeY += 0.55 * thinks;
    p.nod += 0.1 * thinks;
    const beat = 0.5 + 0.5 * drift(t * 3.3, 7), far = 0.5 + 0.5 * drift(t * 1.4, 3), word = drift(t * 6.7, 14);
    hold(p, "R", TALKS, says * (0.3 + 0.6 * far));
    hold(p, "L", ASKS, says * (0.7 * beat * (1 - far)));
    p.Ry += 0.14 * says * (beat - 0.4);
    p.nod += (0.035 - 0.12 * smooth(0.5, 1, beat)) * says;
    p.roll += 0.07 * drift(t * 1.2, 16) * says;
    p.squash += 0.016 * word * says;
    p.cheek += 0.3 * says;
  }

  // ---------------------------------------------------------- the light over his hand
  const hangs = [0, 0, 0], glows = [0, 0, 0, 0];
  const AFAR = [{ a: [0, -40, 0, 0.1], b: [0, -39, 0, 0.1], c: [0, 0, 0, 0] }], NOBODY = [];
  const BESIDE = [{ a: [0, 0, 0, 0.5], b: [0, 0, 0, 0.5], c: [0, 0, 0, 1] }], HIM = [{ a: [0, 0.5, 0, 0.9], b: [0, 2.1, 0, 0.5], c: [0.3, 0.36, 1.1, 0.8] }];
  let fed = 0, told = 0; // how much it has grown by what was said, and how much it will
  function lights() {
    const o = s("one"), b = s("born");
    if (o < POPS) {
      const thinks = is.think, a = t * 2.6;
      overHand(stephen, hangs);
      // While he thinks it goes round, and it leans to where somebody types.
      hangs[0] += 0.13 * Math.cos(a) * thinks + 0.17 * Math.tanh(1.2 * (eyes.at[0] - hangs[0])) * eyes.on;
      hangs[1] += 0.05 * Math.sin(a * 2) * thinks + 0.1 * Math.tanh(1.2 * (eyes.at[1] - hangs[1])) * eyes.on;
      hangs[2] += 0.13 * Math.sin(a) * thinks;
      const w = !from && t - t0 < 0.05 ? 1 : 1 - Math.exp(-dt * 11);
      for (let k = 0; k < 3; k++) sun.at[k] += (hangs[k] - sun.at[k]) * w;
    } else for (let k = 0; k < 3; k++) sun.at[k] = heart[k];
    pulses += (110 * (0 - pulse) - 10 * pulses) * dt;
    pulse += pulses * dt;
    const swells = smooth(0, POPS, o), gone_ = 1 - smooth(POPS - 0.02, POPS + 0.3, o);
    sun.on = (from ? 1 : smooth(0, 0.6, t - t0)) * gone_;
    sun.r = ROUND * (1 + 0.45 * pulse + 0.25 * is.loud + 0.3 * fed) * (1 - 0.24 * is.think * (0.5 + 0.5 * Math.sin(t * 3.4))) * (1 + 0.8 * swells);
    sun.grains = 1 - swells;
    if (!it) sun.tint = PEARL;
    // What it shines on him: first the light itself, and then whoever that is, in its own colours.
    for (let k = 0; k < 3; k++) glows[k] = sun.at[k];
    glows[3] = 1.5 * sun.on * Math.min(1.3, sun.r / ROUND);
    const warm = glows[3] > 0.004;
    stephen.stance.hearth = warm ? glows : null;
    if (!it) return void (stephen.stance.kin = warm ? AFAR : NOBODY);
    const [{ a, b: c_, c }] = BESIDE, r = R * egg.size * (1 - 0.6 * there(b, LEAPS, LEAPS + 0.6)), k = 0.9 * smooth(POPS, POPS + 0.4, o) * (1 + 0.7 * pulse + 1.4 * span(b, 0.2, 0.9, LEAPS, LEAPS + 0.6));
    for (let i = 0; i < 3; i++) {
      a[i] = c_[i] = heart[i];
      c[i] = tones[i] * k;
    }
    a[3] = c_[3] = r;
    c_[1] += 0.001;
    HIM[0].a[0] = HIM[0].b[0] = stephen.stance.at[0] - px;
    HIM[0].a[2] = HIM[0].b[2] = stephen.stance.at[2] - pz;
    it.stance.kin = s("two") > LANDS - 0.3 ? HIM : NOBODY;
    it.stance.ground = there(s("two"), 0.7, LANDS); // held in his hands it throws no light on the floor yet
    stephen.stance.kin = BESIDE;
  }

  // ---------------------------------------------------------- time goes by
  const waits = [];
  /** Comes true when `name` is `after` seconds old. */
  const when = (name, after) => new Promise((done) => waits.push({ name, after, done }));
  function begin(i) {
    stage = i;
    const name = STAGES[i];
    began[name] = t;
    if (name === "one") {
      it = createSoul(eggFor(who.dye), { seed: seed + 4 });
      it.play({ long: Infinity, feelings: [], blinks: [], firm: 0.8, run: (_, p, me) => itDoes(p, me) });
      const [a, b] = [1, 2].map((j) => hex(who.dye.colours[j] ?? who.dye.colours[0]));
      sun.tint = a.map((v) => 255 * v);
      tones = a.map((v, j) => 1.5 * (0.6 * v ** 2.2 + 0.4 * b[j] ** 2.2));
    }
    if (name === "two") next = t + LANDS + 0.9;
  }
  const beats = [
    ["one", POPS + 0.02, () => { it.ripple(1.4, null, 2.6, 0.5); }],
    ["one", 0.62, () => stephen.body.push("squash", -0.5)],
    ["two", LANDS, () => { it.body.push("headSquash", -1.1); it.splash(0.8); }],
    ["three", 0.3, () => { it.ripple(1.2, null, 2.4, 0.5); egg.rv -= 1.1; }],
    ["name", 0.5, () => it.ripple(0.9, [0.6, 1.0, 0.4], 2, 0.5)],
    ["name", WAKES + 0.7, () => { pulses += 3; it.ripple(1.1, null, 2.4, 0.6); }],
    ["born", LEAPS, () => { egg.vy = 4.2; bursts(44, 2); it.ripple(2, null, 3, 0.6); }],
    ["born", LEAPS + 0.02, () => it.splash(1.5)],
    ["born", LEAPS + 0.66, () => it.loose.push("flopZ", 5)],
  ];
  const done = new Set();
  /** Light flies off it. */
  function bursts(many, fast) {
    for (let i = 0; i < many; i++) {
      const a = TAU * rnd(), up = rnd() * 1.6 - 0.5, v = fast * (0.4 + rnd()), r = R * egg.size * 0.9;
      sparks.shed(heart[0] + r * Math.cos(a) * 0.8, heart[1] + r * up * 0.6, heart[2] + r * Math.sin(a) * 0.5, v * Math.cos(a), v * up + 0.4, v * Math.sin(a) * 0.6, { life: 0.5 + 0.7 * rnd(), r: 0.008 + 0.012 * rnd(), tint: rnd() < 0.4 ? "white" : "sun", falls: 1.4, drag: 1.6 });
    }
  }
  const at3 = [0, 0, 0];
  function step(seconds, { aspect, width, height }) {
    // Nothing begins before it is known whom it will be: its name may be there before his build is ready.
    const due = who !== null && line.length > 0;
    // Somebody was quick: then this goes a little faster, until the next may begin.
    pace += ((due ? 1.9 : 1) - pace) * (1 - Math.exp(-seconds * 9));
    dt = seconds * pace;
    t += dt;
    if (due && (stage < 0 || s(STAGES[stage]) >= LEAST[STAGES[stage]])) begin(line.shift());
    for (const k in want) is[k] += (want[k] - is[k]) * (1 - Math.exp(-dt * 8));
    is.loud += (loud - is.loud) * (1 - Math.exp(-dt * 14));
    films(aspect);
    const w = eyes.want;
    if (w) {
      const at = under(w[0], w[1], 1.6);
      for (let k = 0; k < 3; k++) eyes.at[k] = at[k];
    }
    eyes.on += ((w ? 1 : 0) - eyes.on) * (1 - Math.exp(-dt * 6));
    for (const [name, at, run] of beats) {
      const key = `${name}${at}`;
      if (s(name) >= at && !done.has(key)) {
        done.add(key);
        run();
      }
    }
    // In small steps, however seldom there is a picture: in large ones its springs would throw it far over its size.
    const whole = dt, times = Math.max(1, Math.ceil(whole / 0.02));
    dt = whole / times;
    for (let i = 0; i < times; i++) moves();
    dt = whole;
    const calm = 1 - hush();
    for (const soul of [stephen, it]) if (soul) {
      soul.stance.night = night();
      if (soul.out) {
        const mine_ = soul === it, { head } = soul.out;
        at3[0] = head[0] + (mine_ ? px : 0); at3[1] = head[1]; at3[2] = head[2] + (mine_ ? pz : 0);
        const [x, up] = seen(at3), on = mine_ ? (s("name") > WAKES ? 1 : 0) : calm;
        soul.look(w ? Math.tanh(2.2 * (w[0] - x) * aspect) : 0, w ? Math.tanh(-2.2 * (w[1] - up)) : 0, 0.85 * eyes.on * on);
      }
      soul.step(dt, soul === it ? mine : cam, [width, height]);
    }
    // From now on he has a life of his own.
    if (free && it.playing !== null) {
      it.stop();
      it.lead(lives);
    }
    lights();
    fed += (told - fed) * (1 - Math.exp(-dt * 3));
    // The stars stand still while it hears its name.
    sparks.step(dt * (1 - 0.94 * hush()));
    for (let i = waits.length - 1; i >= 0; i--) if (s(waits[i].name) >= waits[i].after) waits.splice(i, 1)[0].done(true);
  }
  /** How light the room has become: 0 night, 1 the page. */
  const gone = () => there(s("born"), LEAPS + 0.04, LEAPS + 1.25);
  let ends = 1;
  const night = () => mix(1, ends, gone());
  /** The next of these is asked for, and whatever must have been before it. */
  function asks(i) {
    if (i <= stage || line.includes(i)) return Promise.resolve(true);
    for (let j = Math.max(stage, line.at(-1) ?? -1) + 1; j <= i; j++) line.push(j);
    return when(STAGES[i], TOLD[STAGES[i]]);
  }
  stephen.play({ long: Infinity, feelings: [], blinks: [], run: (_, p, me) => stephenDoes(p, me) });

  return {
    stephen, sparks, seen, under, since: s, heart, step,
    get it() { return it; },
    get cam() { return cam; },
    /** What has been asked for: whatever has begun, and whatever waits for its turn. */
    get asked() { return STAGES.slice(0, Math.max(stage, line.at(-1) ?? -1) + 1); },
    get time() { return t; },
    get gone() { return gone(); },
    get night() { return night(); },
    /** How dark the room is made for what happens in it, 0 to 1. */
    get dim() { return Math.max(0.55 * hush(), 0.9 * span(s("born"), 0.1, 0.9, LEAPS, LEAPS + 0.3)); },
    set ends(v) { ends = v; },
    /** Everybody who is there, the furthest first. */
    get cast() { return !it ? [stephen] : s("home") > GOES ? [it] : [stephen, it]; },
    get names() {
      const list = [names.stephen];
      if (it) list.push(it.name);
      if (who && s("born") > 0) list.push(named(who.shape, who.dye));
      return list;
    },
    /** Where in the picture something is: the middle of it from 0 to 1 across and down, and how large, in pictures high. */
    get places() {
      const { head, half, hands } = stephen.out, out = {};
      const place = (p, r = 0) => { const [x, y, u] = seen(p); return { x, y, r: r * u }; };
      out.stephen = place(head, Math.max(half[0], half[1]));
      out.hand = place(hands[1].middle);
      out.foot = place([0, 0, 0]);
      out.light = it ? place(heart, R * egg.size) : place(sun.at, 2.4 * sun.r);
      if (it?.out && s("born") > LEAPS) {
        const [wide, over] = headSeen(it.name), at = face();
        at[1] += over;
        out.soul = place(at, wide);
      }
      return out;
    },
    look(point) { eyes.want = point; },
    key() {
      pulses += 2.4;
      began.key = t;
    },
    listen(on, how = 0) { want.listen = on ? 1 : 0; loud = on ? how : 0; },
    think(on) { want.think = on ? 1 : 0; },
    say(on) { want.say = on ? 1 : 0; },
    /** And the same for whoever has been born. */
    its(what, on) { want[what] = on ? 1 : 0; },
    /** It was told something: it grows a little by it, and nothing else happens. */
    hears() {
      told = Math.min(1, told + 0.5);
      pulses += 1.4;
    },
    /** 1: it gets a skin. 2: it lies on the floor. 3: it is nearly as large as it gets. */
    grow(n, to) {
      if (to) who = to;
      return asks(n - 1);
    },
    name() { return asks(3); },
    born(to) {
      if (to) who = to;
      return asks(4);
    },
    /** Only its head is left, for whoever takes it to where it belongs. */
    home() {
      began.home = t;
      free = it !== null;
      return when("home", GOES + 0.05);
    },
  };
}
