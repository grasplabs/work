// The rig in C (core/rig.c, core/body.c), and the way between that and rig.js. Every list here goes in the order in which it stands there.
// Each Soul has a place of his own in its memory. What it says of him is seen through windows on that memory: so nothing is
// copied, and no picture leaves anything behind that would have to be cleared away.
import { hex } from "./colour.js";
import { open } from "./core.js";
import { BENT, FAR, FREE, SLEEVE, THUMB, WEB } from "./geometry.js";
import { skin as usual } from "./look.js";
import { CROWN, KIN, RINGS, SIZE, TOUCH, slots } from "./shaders.js";

// ---------------------------------------------------------------- what has to be found out about a body once (core/body.c)
const room = (list, many) => { const to = Array(many).fill(0); list.flat().forEach((v, i) => (to[i] = v)); return to; };
let finder; // once somebody has asked for it
/**
 * Where his head sits on him, how his arms hang, and his outline in a few arcs (`found` in rig.js). Or null, and then it is done there: there
 * is no WebAssembly, or he is one whom the C does not know. gap: how wide the slit beside his arms is.
 */
export function foundInC({ body, head, seat, arms }, gap) {
  const { lobes, sweep, balls = [] } = body;
  const { lean = [0, 0], balls: more = [] } = head;
  if (body.line.length > 24 || balls.length > 32 || more.length > 32 || arms.rest === "side" || !arms.at || arms.thick.length !== 5) return null;
  finder ??= open("body") ?? false;
  if (!finder) return null;
  const him = [
    body.line.length, ...room(body.line, 48), body.depth, body.facets ?? 2, body.belly ?? 0, body.bellyAt ?? 0.7, body.melt ?? 0.16,
    ...(lobes ? [lobes.n, lobes.much, lobes.from, lobes.to, lobes.turn ?? 0] : [0, 0, 0, 1, 0]), ...(sweep ? [1, sweep[0], sweep[1], sweep[2] ?? 2] : [0, 0, 0, 1]),
    balls.length, ...room(balls, 128),
    head.w, head.h, head.d, head.top ?? 2.15, head.bottom ?? 2.15, head.side ?? 2.15, head.taper ?? 0, head.cheeks ?? 0.05, head.point ?? 0, head.pinch ?? 0, head.flat ?? 0,
    ...lean, head.melt ?? 0.12, more.length, ...room(more, 128),
    ...seat, ...arms.shoulder, arms.at[1], arms.at[2], ...arms.thick, arms.hand, gap,
  ];
  if (finder.size(0) !== him.length * 8) return null;
  const { buffer } = finder.memory;
  new Float64Array(buffer, finder.him(), him.length).set(him);
  finder.find();
  const out = new Float64Array(buffer, finder.out(), finder.size(1) / 8);
  let o = 0;
  const next = (n) => Array.from(out.subarray(o, (o += n)));
  const rows = (many, n) => Array.from({ length: many }, () => next(n));
  return {
    line: rows(41, 2), few: rows(10, 3), nest: { top: next(3), open: out[o++], hull: next(5), long: out[o++], dome: next(4), full: out[o++], tube: out[o++], hollow: out[o++], broad: out[o++], fit: next(4), meets: rows(5, 2) },
    deep: out[o++], over: next(3), rest: rows(14, 7), points: next(6),
  };
}

// ---------------------------------------------------------------- the rig (core/rig.c)
const KINDS = { horn: 0, leaf: 1, ball: 2, orb: 3 };
const WHITE = [1, 1, 1];
const NOTHING = [0, 0, 0, 0];
const lightOf = (h) => hex(h).map((v) => v ** 2.2);
/** What of a build is only numbers (`numbersOf` in rig.js). */
const formOf = (n) => [
  n.height, n.wide, n.facets, n.depth, n.belly, n.bellyAt, ...n.line.flat(), ...n.few.flat(), ...n.seat, ...n.nest.top, n.nest.open, ...n.nest.hull, n.nest.long, ...n.nest.dome,
  n.nest.full, n.nest.tube, n.nest.broad, ...n.nest.fit, ...n.nest.meets.flat(), n.hover, n.size, n.rim, ...n.lights.flat(), ...n.shoulder, ...n.over, ...n.points, n.upper, n.fore, ...n.thick, n.hand, n.side, n.deep, ...n.rest.flat(),
  ...n.half, n.eyes.size, n.eyes.apart, n.eyes.y, n.eyes.wide, n.eyes.high, ...n.headLights.flat(),
];
/** And what is not mixed with anybody's: how two colours lie on him, and what grows on his head. */
const lookOf = ({ crown = [], headLights }, [pattern, turned], foot) => [pattern, turned, foot, ...Array.from({ length: CROWN }, (_, i) => {
  const c = crown[i];
  if (!c) return Array(25 + headLights.length).fill(0);
  // How much each of the lights in his head shines there, and what colour that makes when nothing is the matter (`shines`).
  const much = headLights.map(([x, y, z, wide, power]) => power * Math.exp((-0.5 * ((x - c.at[0]) ** 2 + (y - c.at[1]) ** 2 + (z - c.at[2]) ** 2)) / wide ** 2));
  const near = much.map((w) => w / much.reduce((a, b) => a + b, 1e-5));
  const was = [0, 1, 2].map((k) => headLights.reduce((sum, l, j) => sum + lightOf(l[5])[k] * near[j], 0));
  return [1, KINDS[c.kind ?? "horn"], c.on ?? -1, c.long, c.wide, c.flat ?? 1, c.loose ?? 1, c.flicker ?? 0, c.low ?? 0, c.moody ?? 0.35, ...c.at, ...c.to, ...(c.bend ?? [0, 0, 0]), ...lightOf(c.light), ...was, ...near];
}).flat()];

// ---------------------------------------------------------------- places in its memory
const free = [];
const left = typeof FinalizationRegistry === "function" ? new FinalizationRegistry((place) => free.push(place)) : null;
/** Another room with places for some more of them. Says whether that can be had. */
function another({ cairn, gap, soft, flow, rest, easy }) {
  const c = open("rig");
  if (!c) return false;
  const same = [...formOf(cairn), gap, soft, flow, usual.sides, ...rest, ...easy.flat(), ...FAR, ...BENT, WEB, FREE, SLEEVE.long, ...THUMB.root, ...THUMB.l, THUMB.out];
  const { buffer } = c.memory;
  const [a, b, lookA, lookB, who, stance, tint, out, numbers, souls, most, size] = Array.from({ length: 12 }, (_, i) => c.part(i));
  // Where each of his numbers stands for the card it is told by name.
  const names = [];
  const text = new Uint8Array(buffer);
  for (let i = c.names(), name = ""; text[i]; i++) {
    if (text[i] !== 32) name += String.fromCharCode(text[i]);
    else name = "", names.push(null);
    if (text[i + 1] === 32) names[names.length] = name;
  }
  const list = names.filter(Boolean);
  if (SIZE > most || same.length * 8 !== size || list.some((n) => slots[n] === undefined)) return false;
  new Int32Array(buffer, c.slots(), list.length).set(list.map((n) => slots[n]));
  new Float64Array(buffer, c.all(), same.length).set(same);
  for (let i = souls - 1; i >= 0; i--) {
    const at = c.soul(i);
    const see = (from, to) => new Float64Array(buffer, at + from, (to - from) / 8);
    let o = at + out;
    const next = (n) => new Float64Array(buffer, (o += n * 8) - n * 8, n);
    const hand = () => ({ wrist: next(3), middle: next(3), aim: next(3), palm: next(3), r: next(1) });
    const [head, headTurn, heart, one, other, near, far, root, fit, half, melt, place] = [next(3), next(4), next(3), hand(), hand(), next(3), next(3), next(4), next(1), next(3), next(4), next(3)];
    free.push({
      c, at, a: see(a, b), b: see(b, lookA), lookA: see(lookA, lookB), lookB: see(lookB, who), who: see(who, stance), stance: see(stance, tint), tint: see(tint, out),
      numbers: new Float32Array(buffer, at + numbers, SIZE), place, fit, radii: [one.r, other.r],
      out: { head, headTurn, heart, hands: [{ ...one, r: 0 }, { ...other, r: 0 }], shoulders: [near, far], root, soft: null, fit: 1, half, melt, numbers: null },
    });
  }
  return true;
}

/** How he stands (`stance` in rig.js), written down for it. */
function write(S, s, cam, screen) {
  const { head, face, turning, skin, call, hearth, rings, pools, touches, kin } = s;
  let o = 0;
  S[o++] = s.time ?? 0; S[o++] = s.size; S[o++] = s.turn; S[o++] = s.tilt; S[o++] = s.pitch; S[o++] = s.squash; S[o++] = s.breath; S[o++] = s.twist; S[o++] = s.sway;
  S[o++] = s.bend[0]; S[o++] = s.bend[1]; S[o++] = s.wide; S[o++] = s.only; S[o++] = s.bare ?? 0; S[o++] = s.sunk ?? 0;
  S[o++] = s.at[0]; S[o++] = s.at[1]; S[o++] = s.at[2]; S[o++] = s.belly[0]; S[o++] = s.belly[1]; S[o++] = s.belly[2]; S[o++] = head.at[0]; S[o++] = head.at[1]; S[o++] = head.at[2];
  S[o++] = head.yaw; S[o++] = head.pitch; S[o++] = head.roll; S[o++] = head.squash;
  S[o++] = face.cheek; S[o++] = face.gazeX; S[o++] = face.gazeY; S[o++] = face.glow; S[o++] = face.y; S[o++] = face.there;
  for (let i = 0; i < 2; i++) {
    const e = i ? face.R : face.L;
    S[o++] = e.open; S[o++] = e.upper; S[o++] = e.lower; S[o++] = e.slant; S[o++] = e.w; S[o++] = e.h; S[o++] = e.bend; S[o++] = e.square;
  }
  for (let i = 0; i < 2; i++) {
    const a = s.arms[i];
    const flat = a.digits[0], thumb = a.digits[1];
    for (let k = 0; k < 3; k++) { S[o + k] = a.at[k]; S[o + 3 + k] = a.aim[k]; S[o + 6 + k] = a.palm[k]; S[o + 9 + k] = a.elbow[k]; S[o + 12 + k] = a.whip[k]; S[o + 15 + k] = a.to[k]; }
    o += 18;
    S[o++] = a.lift; S[o++] = a.reach; S[o++] = a.rest; S[o++] = a.head; S[o++] = a.tied; S[o++] = a.free; S[o++] = a.grown;
    S[o++] = flat[0]; S[o++] = flat[1]; S[o++] = flat[2] ?? 1; S[o++] = flat[3] ?? 0; S[o++] = thumb[0]; S[o++] = thumb[1]; S[o++] = thumb[2]; S[o++] = thumb[3] ?? 1;
  }
  S[o++] = s.heart; S[o++] = s.light; S[o++] = s.aura; S[o++] = s.night; S[o++] = s.crown; S[o++] = s.thin ?? 0;
  S[o++] = s.slosh[0]; S[o++] = s.slosh[1]; S[o++] = s.slosh[2];
  const flop = s.flop ?? NOTHING;
  S[o++] = flop[0]; S[o++] = flop[1]; S[o++] = flop[2]; S[o++] = flop[3];
  S[o++] = turning.skin; S[o++] = turning.swell; S[o++] = turning.light; S[o++] = turning.seed; S[o++] = turning.ragged; S[o++] = turning.whole; S[o++] = turning.falls;
  S[o++] = skin?.rim ?? usual.rim; S[o++] = skin?.feet ?? usual.feet; S[o++] = skin?.sides ?? usual.sides; S[o++] = skin?.sharp ?? usual.sharp; S[o++] = skin?.fade ?? usual.fade; S[o++] = skin?.glow ?? usual.glow;
  S[o++] = s.warm; S[o++] = s.ground; S[o++] = s.golden; S[o++] = call ? 1 : 0;
  for (let k = 0; k < 4; k++) { S[o + k] = (call ?? NOTHING)[k]; S[o + 4 + k] = (hearth ?? NOTHING)[k]; }
  o += 8;
  S[o++] = Math.min(rings.length, RINGS); S[o++] = Math.min(touches.length, TOUCH - 3); S[o++] = kin.length;
  for (let i = 0; i < RINGS && i < rings.length; i++) {
    const r = rings[i];
    const p = o + i * 7;
    S[p] = r.from[0]; S[p + 1] = r.from[1]; S[p + 2] = r.from[2]; S[p + 3] = r.front; S[p + 4] = r.high; S[p + 5] = r.wide; S[p + 6] = r.light;
  }
  o += RINGS * 7;
  for (let i = 0; i < RINGS; i++) {
    const p = pools && i < pools.length ? pools[i] : NOTHING;
    S[o++] = p[0]; S[o++] = p[1]; S[o++] = p[2]; S[o++] = p[3];
  }
  for (let i = 0; i < TOUCH - 3 && i < touches.length; i++) for (let k = 0; k < 4; k++) S[o + i * 4 + k] = touches[i][k];
  o += TOUCH * 4;
  for (let i = 0; i < KIN && i < kin.length; i++) for (let k = 0; k < 4; k++) { S[o + i * 12 + k] = kin[i].a[k]; S[o + i * 12 + 4 + k] = kin[i].b[k]; S[o + i * 12 + 8 + k] = kin[i].c[k]; }
  o += KIN * 12;
  for (let k = 0; k < 16; k++) S[o++] = cam.vp[k];
  S[o++] = cam.eye[0]; S[o++] = cam.eye[1]; S[o++] = cam.eye[2]; S[o++] = cam.f; S[o++] = screen[0]; S[o++] = screen[1];
  return o;
}
/** One set of his colours: the lights in his body, and those in his head. */
function shine(to, at, body, head) {
  for (let i = 0; i < 6; i++) to.set(body?.[i] ?? WHITE, at + i * 3);
  for (let i = 0; i < 5; i++) to.set(head?.[i] ?? WHITE, at + 18 + i * 3);
}

/**
 * The rig of one Soul in C, or null, and then rig.js does it itself. same: what is the same for everybody (`all` in core/rig.c).
 * be(form, next, plain): who he is, and who he is turning into, each { numbers, build, pattern, foot }. measure(): as in rig.js.
 */
export function rigInC(same) {
  if (!free.length && !another(same)) return null;
  const mine = free.pop();
  const { c, at, out, stance, radii, tint } = mine;
  let known = [];
  const me = {
    numbers: mine.numbers,
    be(form, next, plain) {
      mine.a.set(formOf(form.numbers));
      mine.lookA.set(lookOf(form.build, form.pattern, form.foot));
      if (next) {
        mine.b.set(formOf(next.numbers));
        mine.lookB.set(lookOf(next.build, next.pattern, next.foot));
      }
      mine.who[0] = next ? 1 : 0;
      mine.who[1] = plain ? 1 : 0;
      c.formed(at);
    },
    measure(s, cam, screen) {
      write(stance, s, cam, screen);
      // His colours hardly ever change.
      const { tints, headTints, tintsB = tints, headTintsB = headTints, two, headTwo, twoB, headTwoB } = s;
      if (known[0] !== tints || known[1] !== headTints || known[2] !== tintsB || known[3] !== headTintsB || known[4] !== two || known[5] !== twoB) {
        known = [tints, headTints, tintsB, headTintsB, two, twoB];
        shine(tint, 0, tints, headTints);
        shine(tint, 33, tintsB ?? tints, headTintsB ?? headTints);
        shine(tint, 66, two ?? tints, headTwo ?? headTints);
        shine(tint, 99, twoB ?? tintsB ?? tints, headTwoB ?? headTintsB ?? headTints);
      }
      c.measure(at);
      out.fit = mine.fit[0];
      out.hands[0].r = radii[0][0];
      out.hands[1].r = radii[1][0];
      return out;
    },
  };
  out.numbers = mine.numbers;
  out.soft = (p) => {
    c.place(at, p[0], p[1], p[2]);
    return [...mine.place];
  };
  left?.register(me, mine);
  return me;
}
