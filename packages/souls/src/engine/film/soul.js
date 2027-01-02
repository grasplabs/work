// A Soul that lives. He is told what he feels and what to do; how his body gets there is worked out here,
// every frame, from weight: he draws back before he goes, swings past, and everything loose on him comes after.
import { acts, alive, takes } from "./acts.js";
import { createArm } from "./arm.js";
import { moments, nextMoment } from "./idle.js";
import { between, hex, toLab, toLight } from "./colour.js";
import { TAU, add, clamp, cross, dot, drift, ease, len, lerp3, mad, mix, mul, qaxis, qbasis, qinv, qmul, qrot, random, smooth, sub, unit } from "./math.js";
import { HANDS, bursts, feelings, fromRow, lights, paces, still, toRow } from "./poses.js";
import { skin as usual } from "./look.js";
import { createRig, stance } from "./rig.js";
import { formOf } from "./shapes.js";
import { createFollowers } from "./springs.js";

const G = 13.4; // what falls here, falls as it does on earth: he is as tall as a man
const LAMPS = 6;
const SHOULDER = formOf("cairn").build.arms.shoulder; // poses are said in Cairn's measures (rig.js)

// How each part of him moves: [how quick, how soon at rest, how it starts, where it begins, how far he sinks back into a pose].
const traits = {
  x: [1.5, 0.85], z: [1.5, 0.85], turn: [1.25, 0.72, -0.2], tilt: [1.2, 0.42, 0, 0, 0.12], pitch: [1.3, 0.5, 0, 0, 0.12],
  squash: [2.2, 0.36, 0.3, 1, 0.1], twist: [1.5, 0.5, -0.2, 0, 0.14], leanX: [1.3, 0.5, -0.3, 0, 0.14], leanZ: [1.3, 0.5, -0.3, 0, 0.14], wide: [2, 0.4], chest: [1.1, 0.9],
  yaw: [2.0, 0.72, 0.2], nod: [2.1, 0.6, 0, 0, 0.1], roll: [1.6, 0.55, -0.2, 0, 0.12], headUp: [2.3, 0.5, 0, 0, 0.1], headX: [2, 0.6, 0, 0, 0.1], headZ: [1.9, 0.6, 0, 0, 0.1], headSquash: [3, 0.4, 0, 1],
  gazeX: [11, 1, 1], gazeY: [11, 1, 1],
  open: [9, 0.9, 0, 1], upper: [6, 0.9], lower: [6, 0.9], slant: [5.5, 0.75], bend: [6, 0.75], eyeW: [5, 0.5, 0, 1], eyeH: [5, 0.5, 0, 1], square: [5, 1], odd: [4, 0.8], cheek: [5, 0.7], eyeY: [5, 0.8], winkL: [8, 0.95], winkR: [8, 0.95],
  eyes: [4, 1, 0, 1], glow: [2.5, 0.8, 0, 1], heart: [1.6, 0.8, 0, 0.5], light: [1.5, 1, 0, 1], aura: [1.2, 1, 0, 1], breathDeep: [0.8, 1, 0, 1], breathPace: [0.8, 1, 0, 1],
};
const armTraits = {
  x: [1.9, 0.6], y: [1.9, 0.6], z: [1.9, 0.6], far: [2.1, 0.62], ax: [2.5, 0.5], ay: [2.5, 0.5], az: [2.5, 0.5], px: [2.3, 0.65], py: [2.3, 0.65], pz: [2.3, 0.65],
  ex: [1.9, 0.75], ey: [1.9, 0.75], ez: [1.9, 0.75], reach: [2, 0.8], open: [4.2, 0.55], curl: [4, 0.55], lift: [2, 0.5], head: [2.5, 1],
};
// A feeling starts in his eyes and runs down him: seconds until each part has heard of it.
const heard = { eyes: 0, head: 0.05, body: 0.1, L: 0.15, R: 0.2 };
const group = {};
for (const k of Object.keys(still)) {
  group[k] = "body";
}
for (const k of ["gazeX", "gazeY", "open", "upper", "lower", "slant", "bend", "eyeW", "eyeH", "square", "odd", "cheek", "eyeY", "winkL", "winkR", "eyes", "glow"]) group[k] = "eyes";
for (const k of ["yaw", "nod", "roll", "headUp", "headX", "headZ", "headSquash"]) group[k] = "head";
for (const side of ["L", "R"]) for (const k of HANDS) group[side + k] = side;
const keys = Object.keys(still);
/** A pose as a row of numbers (`toRow` in poses.js) goes to his springs: where each of them finds its own there. */
const FROM = Uint8Array.from(Object.keys(traits), (k) => keys.indexOf(k));
/** The same, worked out once: which part of him each number of a pose belongs to, and when that has heard of a feeling. */
const PARTS = Object.keys(heard);
const partOf = Uint8Array.from(keys, (k) => PARTS.indexOf(group[k]));
const LAST = Math.max(...Object.values(heard));
const HAND = PARTS.indexOf("L"); // his left hand among them, and after that the right one
/** Where the numbers of each hand begin, and how long before its end a move lets go of them. */
const HANDS_AT = [keys.indexOf("Lx"), keys.indexOf("Rx")];
const ENDS = 0.55;
// Handing over (`handOver`): the least it takes, and how much of each number runs out in a second. His eyes are not in it: they are quick.
const OVER = 0.3;
const RUNS_OUT = Float64Array.from(keys, (k) => ({
  x: 2.4, z: 2.4, turn: 3.6, tilt: 0.9, pitch: 0.9, squash: 0.45, twist: 1.1, leanX: 1.1, leanZ: 1.1, wide: 0.4, chest: 0.4,
  yaw: 1.9, nod: 1.6, roll: 1.4, headUp: 1.1, headX: 1.1, headZ: 1.1, headSquash: 0.6, light: 0.5, aura: 3, heart: 3,
}[k] ?? 0));
/** What a feeling changes about how he stands. */
const felt = Object.fromEntries(Object.entries(feelings).map(([name, f]) => [name, Float64Array.from(keys, (k) => f[k] - still[k])]));
/** Most of the largest step there is from calm into a feeling. From one feeling into another it can be twice that: what is more comes after. */
const STEP = Float64Array.from(keys, (_, i) => 0.75 * Math.max(...Object.values(felt).map((f) => Math.abs(f[i]))));
const AFTER = 0.2; // in about so many seconds

// He is one soft mass that stands on its foot. The foot goes, and what is above it wants to stay where it was, or to go on: so
// a start, a turn, a stop and a landing go up through him, from his foot over his chest to his head. [how quick, how calm], and
// how much of what his foot does each of them feels.
const MASS = { flat: [0.95, 0.46], sagX: [0.95, 0.42], sagZ: [0.95, 0.42], wring: [1.05, 0.42], bob: [1.55, 0.42], tip: [1.45, 0.42] };
const FEELS = { flat: 1, sag: 0.65, wring: 0.7, bob: 0.3, tip: 0.3 };
const FLOOR = 36; // how firmly the floor stops him: his foot gives a little, for as long as four pictures

/** How much is left of something that runs out, from 1 to 0: it is under way soon, and takes its time at the end. */
const leftOf = (u) => (u >= 1 ? 0 : (1 + 4 * u) * Math.exp(-4 * u) * (1 - u ** 4));
const AHEAD = 2.1; // how far his eyes are ahead of his head, for every radian it still has to go
const lag = (a, k, most) => clamp(-a * k, -most, most);
const long3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z); // Math.hypot takes four times as long, and leaves garbage
/** No hard end to how far anything of him gives: the further, the harder it gets. */
const soft = (x, from, most) => {
  const over = Math.abs(x) - from;
  return over <= 0 ? x : Math.sign(x) * (from + (most - from) * (1 - Math.exp(-over / (most - from))));
};

/** Where nothing puts him, he is. */
const HERE = { x: 0, y: 0, z: 0, size: 1, scale: 1, only: 0, bare: 0, sunk: 0, crown: 1, thin: 0, plain: 0, turn: 0 };

/**
 * @param name who he is (souls/*.js)
 * @param seed two with another seed never move alike
 */
export function createSoul(name = "cairn", { seed = 1 } = {}) {
  const rig = createRig(name);
  const rnd = random(seed + 3);
  // How he is by nature: quick or slow, loose or firm, large or small in what he does.
  const nature = { quick: 1, loose: 1, big: 1, ...rig.form.build.nature };
  const born = { ...nature }; // his springs were made for this one; whoever he becomes makes them quicker or slower
  const body = createFollowers(Object.fromEntries(Object.entries(traits).map(([k, [q, c, e, a, sink]]) => [k, [q * (k.startsWith("gaze") ? 1 : nature.quick), clamp(c / nature.loose, 0.2, 1.4), e, a, sink]])));
  // His hands are never in step with each other.
  const arm = (side, quick) => createArm(side, Object.fromEntries(Object.entries(armTraits).map(([k, [q, c, e = 0]]) => [k, [q * nature.quick * quick, clamp(c / nature.loose, 0.25, 1.4), e]])), SHOULDER);
  const armOf = { L: arm("L", 1.04), R: arm("R", 0.93) };
  // What is loose on him, and comes after.
  const loose = createFollowers({
    ...Object.fromEntries(Object.entries(MASS).map(([k, [q, c]]) => [k, [q * Math.sqrt(nature.quick), clamp(c / nature.loose, 0.25, 1)]])),
    bellyX: [2.5, 0.2], bellyY: [2.7, 0.2], bellyZ: [2.4, 0.2], swayX: [2.1, 0.24],
    sloshX: [0.95, 0.28], sloshY: [1.05, 0.28], sloshZ: [0.95, 0.28],
    headX: [2.7, 0.3], headY: [2.6, 0.3], headZ: [2.7, 0.3],
    flopX: [2.2, 0.17], flopY: [2.6, 0.2], flopZ: [2, 0.17], flopT: [2.1, 0.17],
    handLx: [2.7, 0.32], handLy: [2.9, 0.32], handLz: [2.7, 0.32], handRx: [2.5, 0.32], handRy: [2.7, 0.32], handRz: [2.5, 0.32],
  });

  let bounce = 1; // how much of all that swinging he keeps (look.js)
  const settle = (much) => {
    bounce = much;
    for (const f of [body, armOf.L, armOf.R, loose]) f.tune(much, nature.quick / born.quick, nature.loose / born.loose);
    // Leaves and flames may swing on a little longer than the rest of him.
  };
  /** From now on he has the weight of whoever he is now. */
  const natured = () => {
    Object.assign(nature, { quick: 1, loose: 1, big: 1 }, rig.form.build.nature);
    settle(bounce);
    known = false;
  };

  let time = 0;
  let air = false;
  let light_ = 1; // how much of the pull of the earth he feels in this hop
  let y = 0;
  let vy = 0;
  const lift = { v: 0, t: 1 }; // how fast he leaves the floor, and how far that push has come
  const PUSHES = 0.13; // seconds it takes
  let breath = rnd() * 0.3;
  const moods = random(seed + 17); // of his own, so that nothing else he does depends on how he breathes
  const sighs = [1, 1]; // how deep this breath is, and how quick
  let tired = 0; // what he has just done is still in his breath for a while
  let beat = 0;
  let blink = 1.2 + rnd() * 2;
  let twice = false;
  let faced = 0;
  let shut = -9;
  /** He shuts his eyes for a moment. If they are on their way down or up already, that is it: they never start again halfway. */
  const lids_ = (at = time) => { if (at - shut > 0.24) shut = at; };
  let glanceAt = 1 + rnd();
  const glance = [0, 0];
  let shiftAt = 2;
  let shift = 0;
  let rests = 0; // which side he rests on, on its way to the other
  let over = 0; // and how fast it goes there
  const eyeing = [0, 0]; // even eyes that rest on you are never quite still: they go from one of yours to the other
  let eyeAt = 1;
  let momentAt = 2.6 + rnd() * 2; // when he does something small by himself
  let asked = 0; // when he was last asked for anything
  const lately = [];
  const row = new Float64Array(keys.length);
  const before = new Float64Array(keys.length);
  // What he aimed for last; how that was when something new was asked of him, and how long it takes to run out; and when that was.
  const aimed = new Float64Array(keys.length);
  const held = new Float64Array(keys.length);
  const lasts = new Float64Array(keys.length);
  let heldAt = null; // none yet
  let over_ = 0; // how long all of it takes
  let anew = false; // something new has been asked since his last step
  // The same for each hand by itself: when it set out, how long it takes, how much of it. fresh: a feeling has just come down to it, and
  // where it is wanted has made a step: that step runs out as well (`steps`, since `stepAt`, for so long).
  const setsOut = [0, 1].map((h) => ({ from: HANDS_AT[h], at: -9, long: 0, much: 0, fresh: false, of: null, stepAt: -9, stepLong: 1 }));
  const steps = new Float64Array(keys.length);
  let hand = "R";
  const told = [{ at: -99, name: "calm", much: 1 }];
  let take = null;
  const doing = [];
  let waves = [];
  let pools = []; // rings on the floor
  const pending = [];
  const coming_ = []; // rings on the floor that wait until there is room for them
  /** A little later: those that are still to be seen of these rings. */
  function older_(rings_, dt, lives) {
    if (!rings_.length) return rings_;
    let gone_ = false;
    for (const w of rings_) {
      w.age += dt;
      if (w.out !== undefined) w.out += dt / 0.12;
      gone_ ||= w.out >= 1 || !lives(w);
    }
    return gone_ ? rings_.filter((w) => !(w.out >= 1) && lives(w)) : rings_;
  }
  const eye = { x: 0, y: 0, on: 0, want: [0, 0, 0] };
  let touches = [];
  let calling = null; // whoever has the lead, for movement from elsewhere
  let playing = null; // a whole performance (take.js)
  let homeward = null; // on his way home from where a performance had put him
  let high_ = 0; // and how high he still is on that way
  let put = { ...HERE }; // where a performance puts him, straight and at once
  let putBefore = put;
  // The same one step earlier, and where his springs were then: so it is known how fast a performance was taking him, when it is broken off.
  let putOlder = put;
  const older = new Float64Array(Object.keys(traits).length);
  let step_ = 1 / 120;
  // How fast each part of him went a moment ago: his foot (x, y, z, round), how much faster his chest, his crown and what is on it.
  const went = { x: 0, y: 0, z: 0, t: 0, high: 0, tilt: 0, leanX: 0, leanZ: 0, tall: 0, headX: 0, headY: 0, headZ: 0, headT: 0 };
  const pull = [0, 0, 0]; // what pulls at everything loose in his body
  const pullTop = [0, 0, 0]; // at his head
  const tug = [0, 0, 0, 0]; // and at what grows on it

  // ------------------------------------------------------------ colour
  // He has two skins: the one he has and the one he is turning into. A change turns him over from his heart outwards.
  const lab = (h) => toLab(hex(h));
  const painted = Object.fromEntries(Object.entries(lights).map(([k, [b, h]]) => [k, [...b, ...h].map(lab)]));
  // Who has two colours keeps two in every feeling: the second takes the same feeling a little further round, and lighter.
  const beside = Object.fromEntries(Object.entries(painted).map(([k, list]) => [k, list.map(([L, a, b]) => [Math.min(0.95, L + 0.05), 0.82 * a + 0.57 * b, 0.82 * b - 0.57 * a])]));
  const skinOf = ({ build }, feeling, much) => {
    // Deep down he stays himself: a feeling never takes all of his colour, only most of it.
    const of = (b, tones) => [...b.lights, ...b.headLights].map((l) => lab(l[5])).map((c, i) => (tones ? between(c, tones[i], much * (build.moody ?? 0.7)) : c));
    const skin = of(build, painted[feeling]);
    skin.two = build.two ? of(build.two, beside[feeling]) : null;
    return skin;
  };
  /** The same skin as light. Worked out once for each. */
  const shining = (skin) => (skin.light ??= {
    body: skin.slice(0, LAMPS).map(toLight), head: skin.slice(LAMPS).map(toLight),
    two: skin.two?.slice(0, LAMPS).map(toLight) ?? null, headTwo: skin.two?.slice(LAMPS).map(toLight) ?? null,
  });
  /** As far as he is `plain` all the light in his head is of one colour, the mean of what is in it: a thread is not of five. */
  const plain = Array.from({ length: 4 }, () => []);
  let other_ = 0;
  function blended(tints, from, at) {
    if (at === 0) other_ ^= 1;
    const row = plain[at + other_]; // another one every time, or the rig would take it for the same (rig-core.js)
    for (let i = 0; i < tints.length; i++) {
      row[i] ??= [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        let mean = 0;
        for (let j = 0; j < from.length; j++) mean += from[j][k] / from.length;
        row[i][k] = mix(tints[i][k], mean, put.plain);
      }
    }
    return row;
  }
  let skinA = skinOf(rig.form, "calm", 1);
  let skinB = skinA;
  // How far it has come, how fast it should go and how fast it goes.
  const change = { come: 99, speed: 3, goes: 3, lag: 0, seed: 0, light: 0, much: 0, falls: 0 };
  const LATE = 0.13; // his skin turns this long after it has begun to swell
  const ALL = 3.75; // the furthest place, and a little
  const EARLY = 1.3; // so far it is still on his chest
  const FASTEST = 6.5; // as fast as a fright runs over him, and never faster
  const FADES = 0.3;
  const come = () => change.come;
  const under = () => come() - change.lag < ALL; // the last change has not reached his fingertips yet
  let waiting = null; // what comes when it has
  let fadeAt = -9; // when the colour that is on its way was changed for another one
  /** Light in the order of `shining`: what was seen of that colour then, and what is seen of it now (one row after the other, `blended`). */
  const [faded, ...seen] = [0, 1, 2].map(() => ["body", "head", "two", "headTwo"].map((k) => Array.from({ length: k.startsWith("head") ? skinA.length - LAMPS : LAMPS }, () => [0, 0, 0])));
  /** What is seen now of the skin he is turning into, as four lists: all of it, or on its way from the one before. */
  function coming() {
    const { body: b, head: h, two, headTwo } = shining(skinB);
    const k = ease((time - fadeAt) / FADES);
    if (k >= 1) return [b, h, two, headTwo];
    const rows = seen[(other_ ^= 1)];
    return [b, h, two, headTwo].map((list, i) => {
      if (!list) return null;
      for (let j = 0; j < list.length; j++) for (let c = 0; c < 3; c++) rows[i][j][c] = mix(faded[i][j][c], list[j][c], k);
      return rows[i];
    });
  }
  /**
   * His skin goes over into how he looks in a feeling, from his heart outwards. Asked again while that has only just begun, or while he
   * turns into somebody else, the colour that is coming becomes the other one on its way: nothing hurries, and nothing begins again.
   * Is it further already, then it runs out first.
   */
  function turnInto(feeling, much, speed, how = {}) {
    const own = { ...usual, ...s.skin };
    const pace = speed * own.speed;
    if (becoming || (under() && come() - change.lag < EARLY)) {
      coming().forEach((list, i) => list?.forEach((c, j) => faded[i][j].splice(0, 3, ...c)));
      fadeAt = time;
      skinB = skinOf(rig.next ?? rig.form, feeling, much);
      if (!becoming) change.speed = pace;
      if (waiting) waiting = waiting.to ? { to: waiting.to, by: waiting.by } : null;
      return;
    }
    if (under()) {
      waiting = { ...waiting, feeling, much, speed, how };
      change.speed = Math.max(change.speed, FASTEST * own.speed);
      return;
    }
    const { rise = 1, light = 1 } = how;
    // Whatever is seen of him now is where it begins.
    const [body_, head, two, headTwo] = coming();
    skinA = time - fadeAt < FADES ? { light: { body: body_, head, two, headTwo } } : skinB;
    fadeAt = -9;
    skinB = skinOf(rig.next ?? rig.form, feeling, much);
    Object.assign(change, { come: -0.2, speed: pace, goes: pace, lag: LATE * pace, seed: rnd() * 40, light, much: rise, ragged: own.ragged, falls: 0 });
  }
  let becoming = null;
  let sprung = false;
  /** He turns into another Soul: from his heart outwards his skin goes over into the other's, shape and light at once. */
  function become(to, { speed = 2.05 } = {}) {
    if (becoming || to === rig.form.name) return false;
    if (under()) {
      waiting = { ...waiting, to, by: speed };
      change.speed = Math.max(change.speed, FASTEST);
      return true;
    }
    rig.become(to);
    turnInto(told.at(-1).name, told.at(-1).much, speed, { rise: 2.2, light: 0.95 });
    becoming = to;
    // He gathers himself, and halfway he springs up into who he will be.
    body.push("squash", -1.5);
    loose.push("bellyY", -0.8);
    sprung = false;
    return true;
  }

  let made = null; // whom a performance makes of him, step by step
  /**
   * A performance says itself how far he has become somebody else: from -0.4, where nothing of it is to be seen, to ALL, and then he is
   * that one. It may go back as well, and then it is let go of. While it lasts nobody else can be begun: whoever wants that brings this
   * one to one of its ends first. falls: 1 when it runs down from his crown, and not out from his heart. Says whom he is, or whom he is becoming.
   */
  function becomes(to, at, { falls = 0, light = 0.6, rise = 0.7, ragged = s.skin?.ragged ?? usual.ragged } = {}) {
    if (!made && (becoming || to === rig.form.name)) return rig.form.name;
    if (!made) {
      made = to;
      rig.become(to);
      skinA = skinB;
      fadeAt = -9;
      waiting = null;
      skinB = skinOf(rig.next, told.at(-1).name, told.at(-1).much);
      change.seed = rnd() * 40;
    }
    Object.assign(change, { come: at, speed: 0, goes: 0, lag: 0, light, much: rise, ragged, falls });
    if (at <= ALL && at > -0.4) return made;
    if (at > ALL) {
      rig.settle();
      natured();
    } else {
      rig.become(rig.form.name);
      skinB = skinA;
    }
    made = null;
    Object.assign(change, { come: 99, speed: 3, falls: 0 });
    return rig.form.name;
  }

  const inFeeling = (when) => {
    for (let i = told.length - 1; i >= 0; i--) if (told[i].at <= when) return told[i];
    return told[0];
  };

  // ------------------------------------------------------------ what can be asked of him
  const hop = (speed) => {
    if (air || Math.abs(high_) > 0.3) return; // he has no floor to push off from
    air = true;
    // The calmer he is the lower he hops. In a performance he still lands on the beat it was made for.
    const low = mix(0.5, 1, bounce);
    light_ = playing ? low : 1;
    // He pushes off: his feet leave the floor with a speed that grows, not all at once.
    lift.v = speed * (playing ? low : Math.sqrt(low));
    lift.t = vy = 0;
    body.push("squash", lift.v * 0.32);
  };
  // Places on him: his heart and the middle of his belly, on his skin.
  const spot = (h) => [0, rig.now.height * h, rig.now.depth * rig.now.wide * 0.95];
  /** A ring of light runs over his skin. from: "belly", or a place in his own space at rest; else his heart. */
  const ripple = (high = 0.6, from = null, speed = 3.2, wide = 0.4, late = 0) =>
    pending.push({ at: time + late, wave: { from: from === "belly" ? spot(0.37) : from ?? spot(0.62), speed, high, wide, age: 0 } });
  /** Lets him fall from that high. He lands by himself, with all his weight. */
  const fall = (from, speed = 0) => {
    light_ = 1;
    lift.t = 1;
    y = from;
    vy = speed;
    air = true;
  };
  /** Rings of light over the floor, where something of him came down: here, or at [x, z] on the stage. They stay where they are. */
  const splash = (much = 1, at = null) => {
    coming_.push({ x: at?.[0] ?? s.at[0], z: at?.[1] ?? s.at[2], much, age: 0, big: mix(1, s.size, 0.6) });
    if (coming_.length > 4) coming_.shift();
  };
  const thud = (much) => {
    body.push("squash", -1.5 * much);
    loose.push("bellyY", -1.2 * much);
    ripple(0.5 * much, [0, 0.1, 0.6], 4.5, 0.4);
    splash(0.7 * much);
  };
  /** own: he feels it, but keeps the colours he has. quiet: it only colours him, without what he does as it comes. */
  function feel(to, much = 1, { own = false, quiet = false } = {}) {
    if (!feelings[to]) throw new RangeError(`Unknown feeling ${to}`);
    const now = told.at(-1);
    if (now.name === to && now.much === much) return;
    told.push({ at: time, name: to, much });
    if (told.length > 8) told.shift();
    if (now.name !== to) {
      take = takes[to] && !quiet ? { run: takes[to][1], long: takes[to][0], from: time, much, done: new Set() } : null;
      const [speed, rise] = paces[to];
      if (!own) turnInto(to, much, speed, { rise: rise * mix(0.4, 1, much), light: to === "sad" ? 0.35 : 1 });
      for (const [late, fast, high, wide] of bursts[to]) ripple(high * much, null, fast, wide, late);
      if (Math.abs(glance[0]) > 0.3) lids_();
    }
  }
  /** Halfway round and called away he goes on to where he faces you again, whichever way that is nearest for how he is turning. */
  const unwind = () => {
    const back = (k, more = 0) => {
      const i = body.at[k];
      const rounds = Math.round((body.y[i] + more * body.v[i]) / TAU);
      if (rounds) shifts(k, -rounds * TAU);
      return rounds * TAU;
    };
    back("turn", 0.22);
    back("yaw");
    // His head rolls on what it lies on (`measure` in rig.js): so far as it does not roll back, so far it is not taken aside, or down.
    const [, hh] = rig.now.half;
    const low = () => 0.03 * Math.abs(body.get("roll")) + 0.02 * Math.abs(body.get("nod"));
    const was = low();
    shifts("headX", 0.85 * hh * back("roll"));
    shifts("headZ", -0.7 * hh * back("nod"));
    shifts("headUp", low() - was);
  };
  const shifts = (k, by) => {
    if (!by) return;
    body.shift(k, by);
    aimed[keys.indexOf(k)] += by;
  };
  /** He leaves a performance, halfway if need be: from wherever it had put him he comes home by himself. */
  const leave = () => {
    if (playing) {
      const speed = { ...HERE };
      for (const k in speed) speed[k] = clamp((putBefore[k] - putOlder[k]) / step_, -16, 16);
      // What it led by the hand has no speed of its own. From now on it has.
      for (let i = 0; i < older.length; i++) if (Math.abs(body.v[i]) < 1e-9) body.v[i] = clamp((body.y[i] - older[i]) / step_, -16, 16);
      // Whole turns it had in store for him nobody has seen: he takes the nearest way round, for how he is turning.
      const rounds = Math.round((put.turn + 0.22 * speed.turn) / TAU) * TAU;
      if (rounds) [put, putBefore, putOlder] = [put, putBefore, putOlder].map((p) => ({ ...p, turn: p.turn - rounds }));
      const long = clamp(0.7 + 0.09 * long3(put.x, put.y, put.z), 0.8, 1.7);
      // High up he comes down as fast as he was coming down, and softly. Is there no room left for that, he falls the last of it.
      const down = put.y < 0 ? clamp(0.7 - 0.2 * put.y, 0.8, 1.7) : speed.y < 0 ? Math.min(long, (3 * put.y) / -speed.y) : long; // and from under the floor he takes his time
      if (put.y > 0.02 && down < 0.35) {
        if (!air) y = vy = 0;
        air = true;
        light_ = lift.t = 1;
        y += put.y;
        vy += speed.y;
        put = putBefore = { ...put, y: 0 };
        speed.y = 0;
        went.high = y;
      }
      homeward = { from: { ...put }, speed, at: time, long, down: Math.max(down, 0.35) };
    }
    playing = null;
    unwind();
  };
  function act(what, options = {}) {
    leave();
    const a = acts[what] ?? moments[what];
    // He finishes nothing halfway: what he was doing gives way, and he returns to the feeling from before that.
    let home = null;
    if (!a) throw new RangeError(`Unknown act ${what}`);
    // Asked again while he is still at it, he goes on with it from there (`again` in acts.js), and does not begin all over: pressed three
    // times he laughs longer.
    const same = a.again === undefined ? null : doing.find((d) => d.name === what);
    if (same) {
      same.from = Math.max(same.from, time - a.again);
      same.leaving = false;
      body.push("squash", -0.7);
      feel(a.feeling, options.much ?? 1);
      take = null;
      asked = time;
      momentAt = time + same.long + 2;
      return;
    }
    for (let i = doing.length - 1; i >= 0; i--) {
      home ??= doing[i].back;
      doing.splice(i, 1);
    }
    anew = true;
    const r = [rnd(), rnd(), rnd(), rnd()];
    const long = typeof a.long === "function" ? a.long(r) : a.long;
    doing.push({ name: what, ...a, long, r, much: 1, from: time, side: rnd() < 0.5 ? -1 : 1, hand: options.hand ?? hand, back: null, done: new Set(), ...options });
    if (!options.quiet) asked = time;
    if (a.feeling && !options.quiet) {
      const was = told.at(-1);
      doing.at(-1).back = home ?? (was.name === a.feeling ? null : was);
      feel(a.feeling, options.much ?? 1);
      take = null;
    } else if (home) feel(home.name, home.much);
    momentAt = time + long + (options.quiet ? 1.2 + rnd() * 3 : 2.4 + rnd() * 2) / (nature.quick * Math.max(s.lively ?? 1, 0.05));
  }

  // ------------------------------------------------------------ the pose he is aiming for
  const pose = { ...still };
  const context = (d) => ({
    side: d.side ?? 1, hand: d.hand ?? hand, from: d.away, long: d.long, r: d.r, hop, thud, fall, splash, body, loose,
    /** Who plays it. A mix has the introduction of one, the head of another and the body of a third: here are his measures (rig.js). */
    rig,
    /**
     * Puts him somewhere at once, without weight: { x, y, z, size, turn, only, bare, crown, thin, plain }. It holds until it is said again.
     * scale: all of him, and of how he moves, so many times as large: as if he were seen from nearer or further off.
     */
    put(what) { put = { ...put, ...what }; },
    becomes,
    /** One of his springs at once at a value, without moving there: only for the very first moment of a performance. */
    set(k, value) { body.set(k, value); },
    blink() { lids_(); },
    /** His heart falls in with others: where in its beat it should be, and how much of the way there he goes now. */
    beats(to, much) { beat += ((((to - beat) % 1) + 1.5) % 1 - 0.5) * much; },
    look(x, y_) { eye.want = [x, y_, 1]; },
    turned(way, now) {
      if (now && !d.round) {
        d.round = true;
        body.shift("turn", -way * TAU);
      }
      if (d.round) pose.turn -= way * TAU;
    },
    feel: (f) => { d.back ??= told.at(-1); feel(f); take = null; }, ripple,
    /** Something presses from inside at a place on him at rest: a soft bump, `high` units out, or in when that is less than nought. One of two, `i`. It is there until it is said again. */
    knock(i, at, high, wide = 0.3, light = 0) {
      const k = knocks[i];
      for (let n = 0; n < 3; n++) k.from[n] = at[n];
      k.high = high;
      k.wide = wide;
      k.light = light;
    },
    at(when, run) {
      if (time - d.from < when || d.done.has(when)) return;
      d.done.add(when);
      run();
    },
  });
  /** How he stands in what he feels, before anything else is asked of him. It only changes while a feeling goes down through him. */
  const base = new Float64Array(keys.length);
  const behind = new Float64Array(keys.length); // how far that still is from where he should be, where it was a large step
  let known = false; // whether that is still right
  let stood = false; // whether he has stood in anything yet
  function stands(dt) {
    const since = time - told.at(-1).at;
    if (known && since > LAST) return;
    known = since > LAST;
    const now = PARTS.map((part) => inFeeling(time - heard[part]));
    for (let h = 0; h < 2; h++) {
      const f = now[HAND + h], o = setsOut[h];
      if (o.of !== f) o.fresh = o.of !== null;
      o.of = f;
    }
    // His own way of looking, whatever he feels: sleepy lids, a head a little to one side.
    const { mien } = rig.form.build;
    const less = Math.exp(-dt / AFTER);
    for (let i = 0; i < keys.length; i++) {
      const part = PARTS[partOf[i]];
      const f = now[partOf[i]];
      const large = part === "body" || part === "head";
      const to = still[keys[i]] + felt[f.name][i] * f.much * (large ? nature.big : 1) + (mien?.[keys[i]] ?? 0);
      if (large && stood) {
        const far = base[i] - to, most = STEP[i] * nature.big;
        // What was behind already goes on running out; a new step goes on top of that.
        const more = Math.abs(far - behind[i]) > 1e-9 ? Math.sign(far) * Math.max(0, Math.abs(far) - most) : behind[i];
        behind[i] = Math.abs(more) > 1e-4 ? more * less : 0;
        if (behind[i] !== 0) known = false;
        base[i] = to + behind[i];
      } else base[i] = to;
    }
    stood = true;
  }
  /** A hand (from `i` on) on its way from how one row has it to how another one does. It goes round him by the outside, and never through him. */
  function passes(to, other, i, much) {
    if (much <= 0) return;
    const x = to[i], z = to[i + 2];
    const r = mix(long3(x, 0, z), long3(other[i], 0, other[i + 2]), much);
    const way = mix(Math.atan2(z, x), Math.atan2(other[i + 2], other[i]), much);
    for (let j = i; j < i + HANDS.length; j++) to[j] += (other[j] - to[j]) * much;
    to[i] = r * Math.cos(way);
    to[i + 2] = r * Math.sin(way);
  }
  /** His hands go over to where another pose has them, for as far as it has them away from his sides. */
  function handsTo(other, much) {
    toRow(pose, row);
    for (const from of HANDS_AT) passes(row, other, from, much * smooth(0.25, 0.8, long3(other[from] - still.Lx, other[from + 1] - still.Ly, other[from + 2] - still.Lz)));
    fromRow(pose, row);
  }
  /**
   * The one way from anything to anything. Whatever is asked of him in the middle of whatever, what he was aiming for does not end there: it
   * runs out into what he aims for now, and the further that is the longer it takes. A hand that was up sets out from where it is; it
   * would fall to his side first else, and be fetched from there.
   */
  function handOver() {
    if (heldAt === null) {
      // In his first moment he stands there. Whatever he is asked for before that, he begins it from there.
      heldAt = -9;
      aimed.set(base);
    }
    if (anew) {
      anew = false;
      heldAt = time;
      over_ = 0;
      for (let i = 0; i < row.length; i++) {
        if (RUNS_OUT[i] === 0) continue;
        held[i] = aimed[i] - row[i];
        lasts[i] = OVER + Math.abs(held[i]) / RUNS_OUT[i];
        over_ = Math.max(over_, lasts[i]);
      }
      // A hand that is at his side, and is wanted there now, has nothing to hand over: what is asked of it begins there. One that is up
      // somewhere has, also when it is wanted there still: from there it is a long way to wherever it will be wanted next.
      for (const o of setsOut) {
        const far = farOff(o.from), up = long3(aimed[o.from] - still.Lx, aimed[o.from + 1] - still.Ly, aimed[o.from + 2] - still.Lz);
        leaves(o, 0.4 + 0.2 * Math.max(far, up), Math.max(smooth(0.03, 0.3, far), smooth(0.25, 0.8, up)));
      }
    }
    const age = time - heldAt;
    if (age < over_) for (let i = 0; i < row.length; i++) if (RUNS_OUT[i] > 0 && age < lasts[i]) row[i] += held[i] * leftOf(age / lasts[i]);
    for (const o of setsOut) {
      const { from } = o;
      passes(row, held, from, o.much * leftOf((time - o.at) / o.long));
      if (o.fresh) {
        o.fresh = false;
        o.stepAt = time;
        o.stepLong = 0.18 + 0.2 * farOff(from);
        for (let i = from; i < from + HANDS.length; i++) steps[i] = aimed[i] - row[i];
      }
      const step = leftOf((time - o.stepAt) / o.stepLong);
      if (step > 0) for (let i = from; i < from + HANDS.length; i++) row[i] += steps[i] * step;
    }
    aimed.set(row);
  }
  /** How far this hand is wanted from where it was wanted a moment ago, on its way round him. */
  const farOff = (i) => {
    const a = long3(aimed[i], 0, aimed[i + 2]), b = long3(row[i], 0, row[i + 2]);
    const round = 0.5 * (a + b) * Math.abs(Math.atan2(aimed[i + 2], aimed[i]) - Math.atan2(row[i + 2], row[i]));
    return Math.max(long3(a - b, aimed[i + 1] - row[i + 1], round), long3(aimed[i] - row[i], aimed[i + 1] - row[i + 1], aimed[i + 2] - row[i + 2]));
  };
  /** This hand sets out from where it is for wherever it is wanted from now on. */
  function leaves(o, long_, much) {
    for (let i = o.from; i < o.from + HANDS.length; i++) held[i] = aimed[i];
    o.at = time;
    o.long = long_;
    o.much = much;
    o.stepAt = -9;
  }
  function aim(dt) {
    stands(dt);
    fromRow(pose, base);
    const f = told.at(-1);
    const since = time - f.at;

    // Never quite still: weight from one side to the other, and attention that wanders and comes back to you.
    const busy = doing.length > 0 || playing !== null;
    alive[f.name]?.(since, pose, bounce, seed, !busy);
    if (time > shiftAt) {
      shift = (shift > 0 ? -1 : 1) * (0.35 + rnd() * 0.65);
      shiftAt = time + 3.5 + rnd() * 5;
    }
    // His weight goes over slowly, and he gets a little taller on the way; his shoulders come round with it, and his head stays
    // where you are.
    over += (6.8 * (shift - rests) - 5.2 * over) * dt;
    rests += over * dt;
    pose.x += 0.03 * rests;
    pose.leanX += 0.046 * rests + 0.016 * drift(time * 0.7, seed + 3);
    pose.leanZ += 0.018 * drift(time * 0.6, seed + 7);
    pose.tilt += 0.012 * rests;
    pose.twist += 0.04 * rests;
    pose.squash += 0.008 * Math.abs(over) - 0.007 * Math.abs(rests);
    pose.roll += 0.03 * drift(time * 0.55, seed) - 0.045 * rests - 0.02 * over;
    pose.yaw += 0.05 * drift(time * 0.42, seed + 5);
    pose.nod += 0.025 * drift(time * 0.5, seed + 9);
    if (time > glanceAt && !busy) {
      const home = Math.abs(glance[0]) + Math.abs(glance[1]) > 0.1 ? 0.75 : 0.35;
      const wide = f.name === "curious" || f.name === "unsure" ? 1 : 0.55;
      if (rnd() < home) glance[0] = glance[1] = 0;
      else {
        glance[0] = (rnd() * 2 - 1) * wide;
        glance[1] = (rnd() * 1.2 - 0.5) * wide * 0.7;
        if (Math.abs(glance[0]) > 0.4 && rnd() < 0.6) lids_();
      }
      glanceAt = time + (glance[0] ? 0.6 + rnd() * 1.1 : 1.4 + rnd() * 2.6);
    }
    const follow = 1 - 0.8 * eye.on;
    if (time > eyeAt) {
      eyeing[0] = (moods() * 2 - 1) * 0.1;
      eyeing[1] = (moods() * 2 - 1) * 0.07;
      eyeAt = time + 0.45 + moods() * 1.7;
    }
    if (!playing) {
      pose.gazeX += eyeing[0];
      pose.gazeY += eyeing[1];
    }
    if (!busy) {
      pose.gazeX += 0.7 * glance[0] * follow;
      pose.gazeY += 0.8 * glance[1] * follow;
      // The head goes along when it is far enough to be worth it.
      const far = Math.max(0, Math.abs(glance[0]) - 0.2) * Math.sign(glance[0]) * follow;
      pose.yaw += far * 0.42;
      pose.nod += glance[1] * 0.16 * follow;
    }
    const free = f.name === "calm" && eye.on < 0.5 && !calling && !playing && !becoming && !air;
    if (!free) asked = time;
    if (time > momentAt && !busy && free && since > 1.2) {
      const next = nextMoment(rig.form.name, rnd, { before: lately, quiet: time - asked, head: s.only > 0.5, polite: s.polite });
      if (next) {
        lately.push(next);
        if (lately.length > 3) lately.shift();
        act(next, { quiet: true, hand: rnd() < 0.5 ? "L" : "R" });
      }
    }

    // Whoever is there, he looks at.
    const [wx, wy, on] = eye.want;
    const q = 1 - Math.exp(-dt * 9);
    eye.x += (wx - eye.x) * q;
    eye.y += (wy - eye.y) * q;
    eye.on += (on - eye.on) * (1 - Math.exp(-dt * 5));
    pose.gazeX += eye.x * 0.62 * eye.on;
    pose.gazeY += eye.y * 0.62 * eye.on;
    pose.yaw += eye.x * 0.43 * eye.on;
    pose.nod += eye.y * 0.3 * eye.on;
    pose.roll += eye.x * 0.05 * eye.on;
    pose.twist += eye.x * 0.07 * eye.on;
    pose.leanX += eye.x * 0.035 * eye.on;

    if (take && since < take.long) take.run(since, pose, (take.me ??= context(take)));
    for (let i = doing.length - 1; i >= 0; i--) {
      const d = doing[i];
      const t = time - d.from;
      if (t > d.long) {
        doing.splice(i, 1);
        if (d.back) feel(d.back.name, d.back.much);
      } else if (d.quiet) {
        // What he does by himself gives way as soon as something is asked of him, or someone is there.
        d.much += ((free ? 1 : 0) - d.much) * (1 - Math.exp(-dt * 5));
        if (!free && d.much < 0.02) { doing.splice(i, 1); momentAt = time + 2 + rnd() * 2; continue; }
        const whole = d.much > 0.999;
        const ends = t - d.long + ENDS;
        if (!whole || ends > 0) toRow(pose, before);
        d.run(t, pose, (d.me ??= context(d)));
        if (ends > 0) handsTo(before, ease(ends / ENDS));
        if (!whole) {
          toRow(pose, row);
          for (let j = 0; j < row.length; j++) row[j] = mix(before[j], row[j], d.much);
          fromRow(pose, row);
        }
      } else {
        // He is on his way back to how he felt before the move is over, so that his hands go home once and not twice.
        const ends = t - d.long + ENDS;
        if (d.back && !d.leaving && ends > 0) {
          d.leaving = true;
          feel(d.back.name, d.back.much);
        }
        if (ends > 0) toRow(pose, before);
        d.run(t, pose, (d.me ??= context(d)));
        if (ends > 0) handsTo(before, ease(ends / ENDS));
      }
    }
    if (playing) {
      const t = time - playing.from;
      const { take: what } = playing;
      while (what.feelings[playing.cue]?.[0] <= t) {
        const [, name, much = 1] = what.feelings[playing.cue++];
        feel(name, much);
        take = null;
      }
      while (what.blinks[playing.blink] <= t) {
        playing.blink++;
        lids_();
      }
      blink = time + 1;
      what.run(t, pose, (playing.me ??= context(playing)));
      if (t > what.long) {
        playing = null;
        put = { ...HERE };
        feel("calm");
        momentAt = time + 3 + rnd() * 3; // he stays calm for a while after it
      }
    }
    high_ = 0;
    if (homeward) {
      // From where he was and with the speed he had, and slower and slower to his place.
      const { from, speed } = homeward;
      put = { ...HERE };
      for (const n in put) {
        const long = n === "y" ? homeward.down : homeward.long;
        const u = Math.min(1, (time - homeward.at) / long);
        put[n] += (from[n] - HERE[n]) * (1 - u * u * (3 - 2 * u)) + speed[n] * long * u * (1 - u) ** 2;
      }
      high_ = put.y;
      if (time - homeward.at >= Math.max(homeward.long, homeward.down)) homeward = null;
    }
    calling?.(time, pose, dt);
    // With his eyes closed he turns into someone else, and with them wide open he is there.
    if (becoming) {
      const e = come();
      const asleep = smooth(0.1, 0.5, e) * (1 - smooth(2.3, 2.7, e));
      // He folds himself together over his heart, and comes up as somebody else.
      const folds = smooth(-0.2, 0.7, e) * (1 - smooth(1.2, 2, e));
      pose.open *= 1 - asleep;
      pose.nod -= 0.16 * asleep + 0.06 * folds;
      pose.squash -= 0.06 * folds;
      pose.leanZ += 0.06 * folds;
      pose.Llift -= 0.05 * folds;
      pose.Rlift -= 0.05 * folds;
      pose.eyeH += 0.22 * smooth(2.4, 2.8, e);
    }
    // Nearly every turn of the head begins with a blink.
    if (Math.abs(pose.yaw - faced) > 0.2 && !playing) {
      if (time - shut > 0.7) shut = time + 0.02;
      faced = pose.yaw;
    }
    // Whatever turns his head, his eyes are there first, and come back to the middle as his head follows.
    if (put.only < 0.5) {
      pose.gazeX += clamp(AHEAD * (pose.yaw - body.y[B.yaw]), -0.75, 0.75);
      pose.gazeY += clamp(AHEAD * (pose.nod - body.y[B.nod]), -0.6, 0.6);
    }
  }

  // ------------------------------------------------------------ his body gets there
  const B = body.at;
  const L = loose.at;
  const bt = body.to;
  const bv = body.v;
  const lv = loose.v;
  const lt = loose.to;
  /** Off the ground nothing holds him; coming down, all of him comes down. */
  function fly(dt) {
    if (!air) {
      // The floor stops his foot, but not from one picture to the next.
      if (y !== 0 || vy !== 0) {
        const push = (vy + FLOOR * y) * dt;
        const rest = Math.exp(-FLOOR * dt);
        y = (y + push) * rest;
        vy = (vy - FLOOR * push) * rest;
        if (Math.abs(y) < 1e-5 && Math.abs(vy) < 1e-4) y = vy = 0;
      }
      return;
    }
    if (lift.t < 1) {
      const was = ease(lift.t);
      lift.t = Math.min(1, lift.t + dt / PUSHES);
      vy += lift.v * (ease(lift.t) - was);
    } else vy -= G * light_ * dt;
    y += vy * dt;
    if (y > 0 || lift.t < 1) return;
    // His foot is on the floor, and all above it still falls as fast as it did: that is what presses him flat (`carry`).
    const hit = Math.max(-vy, 0);
    air = false;
    loose.push("bellyY", -hit * 0.3);
    loose.push("sloshY", -hit * 0.9);
    ripple(0.16 * hit, [0, 0.1, 0.5], 4.6, 0.34);
    splash(clamp(hit * 0.2, 0.1, 1.1));
  }
  /**
   * One soft mass on its foot: what the foot does pulls at his chest, what the chest does at his head, and what the head does at
   * all that grows on it. Each hears of it a little later than the one below, because each has a weight of its own.
   */
  function carry(dt) {
    const girth = (rig.now.wide / 1.095) * rig.now.size;
    const tilts = bv[B.tilt];
    const x = (put.x - putBefore.x) / dt / put.scale + bv[B.x] * rig.now.size + 0.75 * girth * tilts;
    const z = (put.z - putBefore.z) / dt / put.scale + bv[B.z] * rig.now.size;
    const up = ((put.y - putBefore.y) / put.scale + y - went.high) / dt; // how far it really went: the floor stops it within one step
    went.high = y;
    const round = (put.turn - putBefore.turn) / dt + bv[B.turn];
    putOlder = putBefore;
    putBefore = put;
    step_ = dt;
    let dx = x - went.x, dy = up - went.y, dz = z - went.z, dt_ = round - went.t;
    went.x = x;
    went.y = up;
    went.z = z;
    went.t = round;
    // Whoever is suddenly somewhere else has not been thrown there.
    if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) > 24) dx = dy = dz = 0;
    if (Math.abs(dt_) > 24) dt_ = 0;
    // From here on as he himself has it, whichever way he is turned.
    const A = body.y[B.turn] + put.turn;
    const c = Math.cos(A);
    const n = Math.sin(A);
    const ahead = n * dx + c * dz;
    dx = c * dx - n * dz;
    dz = ahead;

    // His foot goes, and his chest and his shoulders come after. Only his head, or still far away, he is no such mass; and a
    // performance in which others touch him can ask for him to be firm (`firm`, 0 to 1).
    const whole = (1 - clamp(put.only)) * smooth(0.25, 0.9, put.size) * (1 - (playing?.take.firm ?? 0));
    const high = rig.now.height * rig.now.size;
    if (whole > 0) {
      const k = (whole * nature.loose) / high;
      // Falling he weighs nothing, and gets only a little longer. And he pushes off with all of himself.
      const own = air && lift.t < 1 ? -0.3 * dy : dy < 0 ? 0.28 * dy : dy;
      lv[L.flat] -= own * k * FEELS.flat;
      lv[L.sagX] -= (2 * dx + high * (tilts - went.tilt)) * k * FEELS.sag;
      lv[L.sagZ] -= 2 * dz * k * FEELS.sag;
      lv[L.wring] -= dt_ * whole * FEELS.wring;
    }
    went.tilt = tilts;

    // His chest: that is where everything loose hangs.
    const leanX = bv[B.leanX] + lv[L.sagX];
    const leanZ = bv[B.leanZ] + lv[L.sagZ];
    const tall = bv[B.squash] + lv[L.flat];
    const q = 1 - Math.exp(-dt * 45);
    const d0 = leanX - went.leanX, d1 = tall - went.tall, d2 = leanZ - went.leanZ;
    went.leanX = leanX;
    went.leanZ = leanZ;
    went.tall = tall;
    pull[0] += (clamp((dx + 1.1 * d0) / dt, -60, 60) - pull[0]) * q;
    pull[1] += (clamp((dy + 1.1 * d1) / dt, -60, 60) - pull[1]) * q;
    pull[2] += (clamp((dz + 1.1 * d2) / dt, -60, 60) - pull[2]) * q;

    const work = 0.3 * Math.abs(up) + 0.5 * Math.abs(tall) + 0.2 * (Math.abs(leanX) + Math.abs(leanZ)) + 0.06 * Math.abs(round) - 0.06;
    tired = clamp(tired + (1.1 * whole * clamp(work, 0, 1.2) - 0.2 * tired) * dt);

    // His crown, which goes furthest; and his head on it, which tips against wherever it is taken.
    const tx = dx + 0.5 * high * d0;
    const ty = dy + high * d1;
    const tz = dz + 0.5 * high * d2;
    if (whole > 0) {
      lv[L.bob] += (tz - ty) * whole * FEELS.bob;
      lv[L.tip] -= tx * whole * FEELS.tip;
    }
    pullTop[0] += (clamp(tx / dt, -60, 60) - pullTop[0]) * q;
    pullTop[1] += (clamp(ty / dt, -60, 60) - pullTop[1]) * q;
    pullTop[2] += (clamp(tz / dt, -60, 60) - pullTop[2]) * q;

    // And what grows on it, seen from his head: that goes along with every turn of it.
    const hx = bv[B.headX] + 0.75 * (bv[B.roll] + lv[L.tip]);
    const hy = bv[B.headUp];
    const hz = bv[B.headZ] - 0.75 * (bv[B.nod] + lv[L.bob]);
    const ht = bv[B.yaw] + lv[L.wring];
    const Y = body.y[B.yaw];
    const cy = Math.cos(Y);
    const ny = Math.sin(Y);
    tug[0] += (clamp((cy * tx - ny * tz + hx - went.headX) / dt, -70, 70) - tug[0]) * q;
    tug[1] += (clamp((ty + hy - went.headY) / dt, -70, 70) - tug[1]) * q;
    tug[2] += (clamp((ny * tx + cy * tz + hz - went.headZ) / dt, -70, 70) - tug[2]) * q;
    tug[3] += (clamp((dt_ + ht - went.headT) / dt, -70, 70) - tug[3]) * q;
    went.headX = hx;
    went.headY = hy;
    went.headZ = hz;
    went.headT = ht;

    const heavy = mix(0.8, 1, bounce);
    for (let i = 0; i < 3; i++) {
      const a = pull[i];
      lt[L.bellyX + i] = lag(a, 0.0062 * heavy, 0.15 * heavy);
      lt[L.sloshX + i] = lag(a, 0.024, 0.45);
      lt[L.handLx + i] = lt[L.handRx + i] = lag(a, 0.0052 * heavy, 0.14 * heavy);
      lt[L.headX + i] = lag(pullTop[i], 0.0024 * heavy, 0.06 * heavy);
    }
    lt[L.swayX] = lag(pull[0], 0.0036 * heavy, 0.08 * heavy);
    for (let i = 0; i < 4; i++) lt[L.flopX + i] = lag(tug[i], 0.011, 0.55);
    loose.go(dt);
  }
  function move(dt) {
    time += dt;
    // Broken off in the middle of it he goes on by himself.
    if (made && !playing) {
      [becoming, made, sprung] = [made, null, true];
      change.speed = 3;
    }
    change.goes += (change.speed - change.goes) * (1 - Math.exp(-dt / 0.06));
    change.come += change.goes * dt;
    const much = s.skin?.bounce ?? usual.bounce;
    if (much !== bounce) settle(much);
    if (playing) older.set(body.y);
    aim(dt);
    toRow(pose, row);
    handOver();
    for (let i = 0; i < FROM.length; i++) bt[i] = row[FROM[i]];
    body.go(dt);
    armOf.L.go(dt, row);
    armOf.R.go(dt, row);
    fly(dt);
    carry(dt);

    const pace = body.y[B.breathPace];
    breath += dt * 0.215 * pace * sighs[1] * (1 + 0.55 * tired);
    // No breath is like the one before it: some are deeper, some take their time.
    if (breath >= 1) {
      breath -= 1;
      sighs[0] = 0.78 + 0.5 * moods() ** 1.6;
      sighs[1] = 1.14 - 0.3 * moods();
    }
    beat += dt * 0.95 * mix(1, pace, 0.6);
    if (time > blink) {
      lids_();
      twice = !twice && rnd() < 0.18;
      blink = time + (twice ? 0.26 : 2 + rnd() * 3.6);
    }
    // There is room for four rings on him, and for four on the floor. When a fifth comes the oldest goes out quickly, and then there is
    // room for it: none of them is ever gone from one picture to the next.
    for (let i = pending.length - 1; i >= 0; i--) if (pending[i].at <= time) {
      if (waves.length < 4) waves.push(pending.splice(i, 1)[0].wave);
      else waves[0].out ??= 0;
    }
    if (coming_.length) {
      if (pools.length < 4) pools.push(coming_.shift());
      else pools[0].out ??= 0;
    }
    waves = older_(waves, dt, (w) => w.age * w.speed < 3.4 + w.wide * 3);
    pools = older_(pools, dt, (w) => w.age < 1.7);
    if (becoming && !sprung && come() > 1.75) {
      sprung = true;
      body.push("squash", 1.9);
      loose.push("headY", 0.6);
      loose.push("sloshY", 2);
      ripple(0.9, null, 3.4, 0.4);
    }
    // He has become who he was turning into.
    if (waiting && !becoming && !under()) {
      const w = waiting;
      waiting = null;
      if (w.to) become(w.to, { speed: w.by });
      if (w.feeling && !becoming) turnInto(w.feeling, w.much, w.speed, w.how);
    }
    if (becoming && come() - change.lag > ALL) {
      rig.settle();
      natured();
      becoming = null;
    }
  }

  // ------------------------------------------------------------ and so he stands
  const s = Object.assign(stance(), { flop: [0, 0, 0, 0], pools: [] });
  const rings = [0, 1, 2, 3].map(() => ({ from: null, front: 0, high: 0, wide: 0, light: 0 }));
  const knocks = [0, 1].map(() => ({ from: [0, 0, 0], front: 0, high: 0, wide: 0.3, light: 0 }));
  const floors = [0, 1, 2, 3].map(() => [0, 0, 0, 0]);
  let last = null;
  /** `s` stays the same from one picture to the next, with everything in it: it is only written over. */
  function stand() {
    const b = body.y;
    const l = loose.y;
    // In quicker than out, and a rest after.
    const air_ = breath < 0.38 ? ease(breath / 0.38) : 1 - ease((breath - 0.38) / 0.5);
    const deep = 0.022 * b[B.breathDeep] * sighs[0] * (1 + 0.8 * tired) * air_;
    s.time = time;
    // Who has nothing to stand on hovers, and is never quite still.
    const { hover = 0, size = 1 } = rig.now;
    const girth = (rig.now.wide / 1.095) * size;
    const k = put.scale;
    s.at[0] = put.x + b[B.x] * size * k + b[B.tilt] * 0.75 * girth * k;
    s.at[1] = put.y + y * k + Math.abs(b[B.tilt]) * 0.05 * girth * k + hover * (1 + 0.3 * Math.sin(time * 1.7 + seed)) * k;
    s.at[2] = put.z + b[B.z] * size * k;
    s.size = put.size * size * k;
    s.only = clamp(put.only);
    s.bare = clamp(put.bare);
    s.sunk = clamp(put.sunk);
    s.crown = Math.max(0, put.crown);
    s.thin = clamp(put.thin);
    s.turn = b[B.turn] + put.turn;
    s.tilt = b[B.tilt];
    s.pitch = b[B.pitch];
    s.squash = 1 + soft(b[B.squash] + l[L.flat] - 1, 0.24, 0.4);
    s.breath = b[B.chest] + deep;
    const wrung = soft(l[L.wring], 0.2, 0.42);
    s.twist = b[B.twist] + wrung;
    s.sway = l[L.swayX];
    s.bend[0] = b[B.leanX] + soft(l[L.sagX], 0.14, 0.32);
    s.bend[1] = b[B.leanZ] + soft(l[L.sagZ], 0.14, 0.32);
    s.belly[0] = l[L.bellyX];
    s.belly[1] = l[L.bellyY];
    s.belly[2] = l[L.bellyZ];
    s.wide = b[B.wide] - l[L.bellyY] * 0.35;
    const { head } = s;
    head.at[0] = b[B.headX] + l[L.headX];
    head.at[1] = b[B.headUp] + l[L.headY] + deep * 0.3;
    head.at[2] = b[B.headZ] + l[L.headZ];
    head.yaw = b[B.yaw] + 0.9 * wrung;
    head.pitch = b[B.nod] + l[L.bob] + 0.8 * deep;
    head.roll = b[B.roll] + l[L.tip];
    head.squash = b[B.headSquash] * (1 + (s.squash - 1) * 0.35);
    // A lid takes a tenth of a second to close and twice that to open.
    const u = time - shut;
    const lid = u < 0 || u > 0.27 ? 0 : u < 0.1 ? smooth(0, 0.1, u) : 1 - smooth(0.12, 0.27, u);
    const f = s.face;
    f.cheek = b[B.cheek];
    // However his head is shaken about, his eyes stay where they were looking.
    f.gazeX = soft(b[B.gazeX] - 1.6 * l[L.wring], 0.8, 1.3);
    f.gazeY = soft(b[B.gazeY] - 2 * l[L.bob], 0.8, 1.25) - 0.12 * lid;
    f.glow = b[B.glow] * (1 - 0.6 * lid);
    f.y = b[B.eyeY];
    f.there = clamp(b[B.eyes]);
    lids(f.L, -1, lid, clamp(b[B.winkL]));
    lids(f.R, 1, lid, clamp(b[B.winkR]));
    armOf.L.stand(s.arms[0], -l[L.handLx], l[L.handLy], l[L.handLz], deep);
    armOf.R.stand(s.arms[1], l[L.handRx], l[L.handRy], l[L.handRz], deep);
    const h = beat % 1;
    const thump = Math.exp(-(((h - 0.08) / 0.05) ** 2)) + 0.6 * Math.exp(-(((h - 0.27) / 0.06) ** 2));
    s.heart = b[B.heart] * (1 + 0.28 * thump);
    s.light = b[B.light];
    s.aura = b[B.aura];
    const wide_ = rig.now.wide / 1.095;
    for (let i = 0; i < 3; i++) s.slosh[i] = (l[L.sloshX + i] + 0.05 * drift(time * 0.5, seed + i * 3)) * wide_;
    for (let i = 0; i < 4; i++) s.flop[i] = l[L.flopX + i];
    const one = shining(skinA);
    s.tints = one.body;
    s.headTints = one.head;
    s.two = one.two;
    s.headTwo = one.headTwo;
    [s.tintsB, s.headTintsB, s.twoB, s.headTwoB] = coming();
    if (put.plain > 0) {
      s.headTints = s.headTintsB = blended(one.head, one.head, 0);
      if (one.headTwo) s.headTwo = s.headTwoB = blended(one.headTwo, one.head, 2);
    }
    const edge = come();
    const alive_ = edge < ALL + 1 ? 1 : 0;
    const { turning } = s;
    turning.skin = edge - change.lag;
    turning.seed = change.seed;
    turning.ragged = change.ragged ?? 1;
    turning.swell = 0.05 * change.much * alive_;
    turning.light = 0.85 * change.light * alive_;
    turning.whole = smooth(0.4, 2.2, edge);
    turning.falls = change.falls;
    s.rings.length = waves.length;
    for (let i = 0; i < waves.length; i++) {
      const w = waves[i];
      const go = smooth(0, 0.12, w.age) * (1 - smooth(1.6, 3.2, w.age * w.speed)) * (1 - ease(w.out ?? 0));
      const r = (s.rings[i] = rings[i]);
      r.from = w.from;
      r.front = w.age * w.speed;
      r.high = 0.036 * w.high * go;
      r.wide = w.wide * 0.55;
      // Small it is only a warm spot that comes up. It is brightest when it is as wide as he is.
      r.light = 0.3 * w.high * go * mix(0.15, 1, smooth(0.1, 1.1, r.front));
    }
    for (const k of knocks) if (k.high !== 0 && s.rings.length < 4) s.rings.push(k);
    s.pools.length = pools.length;
    for (let i = 0; i < pools.length; i++) {
      const w = pools[i];
      const left = Math.max(0, 1 - w.age / 1.7);
      const r = (s.pools[i] = floors[i]);
      r[0] = w.x;
      r[1] = w.z;
      r[2] = (0.34 + 2.5 * (1 - Math.exp(-w.age * 1.15))) * w.big;
      r[3] = w.much * left * left * smooth(0, 0.05, w.age) * (1 - ease(w.out ?? 0));
    }
    if (touches.length || s.touches.length) s.touches = touches.filter((t) => t.press > 0.01).map((t) => [...t.world, t.press]);
    return s;
  }
  /** One of his eyes: d says on which side of him it is, lid how far both have closed, wink how far this one has. */
  function lids(e, d, lid, wink) {
    const b = body.y;
    const { gazeY } = s.face;
    // His lids go along with his eyes: down with them, and a little wider when he looks up.
    const down = 0.2 * Math.max(0, -gazeY);
    const wider = 1 + 0.07 * Math.max(0, gazeY);
    const odd = 1 + d * b[B.odd];
    e.open = clamp(b[B.open]) * (1 - lid) * (1 - 0.95 * wink);
    e.upper = clamp(b[B.upper] + down + Math.max(0, -d * b[B.odd]) * 0.5, 0, 0.9);
    e.lower = clamp(b[B.lower], 0, 0.9);
    e.slant = b[B.slant];
    e.bend = mix(b[B.bend] - 0.5 * lid * (1 - Math.min(1, b[B.bend])), 1.15, wink);
    e.square = b[B.square];
    e.w = 0.146 * b[B.eyeW] * (1 + 0.14 * lid) * mix(1, odd, 0.5);
    e.h = 0.198 * b[B.eyeH] * wider * odd * (1 - 0.25 * wink);
  }

  // A few hundred places on him, to find out what of him is under a finger.
  const places = () => {
    const { surface, skull, name: who } = rig.form;
    if (places.of !== who) {
      places.of = who;
      places.all = [];
      for (let j = 1; j < 18; j++) for (let i = 0; i < 28; i++) places.all.push({ p: surface.at(i / 28, j / 18), part: 0 });
      for (let j = 1; j < 12; j++) for (let i = 0; i < 18; i++) places.all.push({ p: skull.at(i / 18, j / 12), part: 1 });
    }
    return places.all;
  };

  /** As if he had never been there: whoever comes in brings nothing along of what he was at before. */
  function forget() {
    for (const [k, [, , , from = 0]] of Object.entries(traits)) body.set(k, from);
    for (const k of loose.names) loose.set(k, 0);
    for (const k in went) went[k] = 0;
    pull.fill(0);
    pullTop.fill(0);
    tug.fill(0);
    air = false;
    lift.t = 1;
    y = vy = shift = rests = over = tired = 0;
    waves = [];
    pools = [];
    pending.length = coming_.length = 0;
    told.splice(0, told.length, { at: -99, name: "calm", much: 1 });
    for (const o of setsOut) Object.assign(o, { at: -9, much: 0, fresh: false, of: null, stepAt: -9 });
    behind.fill(0);
    known = stood = anew = false;
    heldAt = null;
    over_ = 0;
    if (!becoming) {
      skinA = skinB = skinOf(rig.form, "calm", 1);
      waiting = null;
      fadeAt = -9;
      Object.assign(change, { come: 99, speed: 3, lag: 0 });
    }
  }

  const me = {
    rig,
    get name() { return rig.form.name; },
    /** Who he is turning into, or null. */
    get becoming() { return becoming ?? waiting?.to ?? null; },
    become,
    /** He is someone else at once, without turning into him: for when nobody sees it. */
    be(to) {
      if (to === rig.form.name) return;
      rig.become(to);
      rig.settle();
      becoming = null;
      natured();
      skinA = skinB = skinOf(rig.form, told.at(-1).name, told.at(-1).much);
      waiting = null;
      fadeAt = -9;
      Object.assign(change, { come: 99, speed: 3, lag: 0 });
    },
    get time() { return time; },
    /** How far the colour (and the shape) he is turning into has come over him: over 3.75 it is everywhere. */
    get front() { return come() - change.lag; },
    get feeling() { return told.at(-1).name; },
    get acting() { return doing.map((d) => d.name); },
    get aloft() { return air ? y : 0; },
    stance: s,
    feel(to, much, how) {
      anew = true;
      feel(to, much, how);
    },
    do: act, hop, fall, ripple, thud, splash,
    /** As `put` for a performance. How high: on top of how high he still is on his way home from one. */
    put(what) { put = { ...put, ...what, ...(what.y === undefined ? null : { y: what.y + high_ }) }; },
    /** Plays a whole performance from its beginning. Does that begin with him where he is, he goes on from how he stands. */
    play(what) {
      const was = put;
      const there = last !== null && s.size > 0.3 && s.only < 0.5;
      doing.length = 0;
      take = null;
      put = { ...HERE };
      playing = { take: what, from: time, cue: 0, blink: 0, done: new Set() };
      const first = { ...still };
      what.run(0, first, context(playing));
      // (All of him, on the floor, turned to you as he was: who begins below it or in the air is only just coming in.)
      const stands_ = put.size > 0.5 && put.only < 0.3 && put.sunk < 0.5 && Math.abs(put.y) < 0.3 && Math.abs(put.turn - was.turn) < 0.6;
      if (there && stands_ && long3(put.x - was.x, 0, put.z - was.z) < 0.5) {
        anew = true;
        unwind();
        return;
      }
      homeward = null;
      if (last !== null) forget();
      // Its first moment is there at once: nobody sees him waiting for his own entrance, nor his hands on their way to it.
      toRow(first, row);
      armOf.L.begin(row);
      armOf.R.begin(row);
      aimed.set(row);
      putBefore = putOlder = put;
    },
    get playing() { return playing ? (time - playing.from) / playing.take.long : null; },
    stop() {
      anew = true;
      doing.length = 0;
      leave();
      if (!air) y = 0;
    },
    /** Someone is there: across and up from -1 to 1, and how much it matters. */
    look(x, y_, on = 1) { eye.want = [clamp(x, -1.2, 1.2), clamp(y_, -1.2, 1.2), on]; },
    /** What touches him: [{ p: in his rest space, world, r, much, press }]. */
    touch(list) { touches = list; },
    /** What of him lies under a ray from `eye` along `way`: { p at rest, world, part }, or null beside him. */
    pick(eye_, way, slack = 0.13) {
      if (!last) return null;
      let best = null;
      for (const { p, part } of places()) {
        const world = part ? add(last.head, mul(qrot(last.headTurn, p), s.size)) : last.soft(p);
        const to = sub(world, eye_);
        const deep = dot(to, way);
        const off = len(sub(to, mul(way, deep)));
        const size = deep + off * 5;
        if (off < slack && (!best || size < best.size)) best = { p: part ? add(p, [rig.now.seat[0], rig.now.seat[1] + rig.now.half[1], rig.now.seat[2]]) : p, world, part, size };
      }
      return best;
    },
    /** Gives the lead to a performance: f(time, pose, dt) changes the pose he is aiming for. */
    lead(f) { calling = f; },
    /** Lets `dt` seconds go by and works out how he stands. */
    step(dt, cam, screen) {
      const n = Math.ceil(dt * 120 - 1e-6);
      for (let i = 0; i < n; i++) move(dt / n);
      last = rig.measure(stand(), cam, screen);
      return last;
    },
    get out() { return last; },
    /** What the brush wants to know of him now (paint.js). */
    picture: (gpu) => ({
      gpu, numbers: last.numbers, melt: last.melt, name: rig.form.name, next: rig.next?.name, only: s.only,
      crown: Boolean(rig.form.build.crown?.length || rig.next?.build.crown?.length) && s.crown > 0.01,
    }),
    body, arms: armOf, loose,
  };
  return me;
}
