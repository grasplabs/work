// What he knows how to do with himself. A pose is a flat list of numbers, so any two can be mixed.
// x counts outward from his middle on either side; lengths are in halves of his width, angles in radians.
import { mix } from "./math.js";

/** Where a hand can be: the wrist, where the mitt points, where its palm faces, where the elbow goes. */
export const hands = {
  // Beside him, against his side.
  rest: { at: [1.16, 0.6, 0.24], aim: [-0.06, -1, 0.1], palm: [-0.2, 0, -1], elbow: [1, 0.05, -0.1], reach: 0.88, open: 0.9, curl: 0.12 },
  loose: { at: [1.17, 0.74, 0.36], aim: [0.02, -1, 0.24], palm: [-0.7, 0, -0.7], elbow: [1, 0.05, -0.2], reach: 0.84, open: 0.9, curl: 0.4 },
  flap: { at: [1.46, 1.04, 0.42], aim: [0.84, -0.4, 0.1], palm: [0.05, -0.12, 1], elbow: [0.9, 0.42, -0.2], reach: 0.9, open: 1, curl: 0.06 },
  // His mitts flat on his hips, where you can see them, and his elbows well out: between arm and side there is a clear triangle of air.
  hips: { at: [1.14, 1.12, 0.6], aim: [-0.72, -0.56, 0.36], palm: [-0.45, -0.05, -0.88], elbow: [1, 0.2, -0.4], reach: 1.38, open: 1, curl: 0.16 },
  // His mitt under his chin and the thumb up beside it: a closed one would only be the end of an arm.
  chin: { at: [0.42, 1.52, 1.05], aim: [-0.8, 0.6, 0.02], palm: [0.08, 0.2, -1], elbow: [0.9, -1, 0.3], reach: 1.22, open: 0.95, curl: 0.34, head: 0.85 },
  // Thinking: his thumb at his cheek, the tip of his mitt beside his eye, and his elbow well out. Under his chin it would lie on his chest,
  // and on a broad body nobody would see what it does there. You see into his palm: from its edge a mitt is only a stick.
  temple: { at: [0.66, 2.0, 0.62], aim: [-0.36, 0.92, -0.12], palm: [-0.6, 0.05, 0.8], elbow: [1, -0.15, 0.05], reach: 1.12, open: 1, curl: 0.12, lift: 0.05, head: 1 },
  // What was that? His hand open beside his head, as if he listens: so far off that there is room for his arm to bend. On his chest, in the same light as the chest, it was only a round thing.
  hark: { at: [1.07, 1.98, 0.62], aim: [-0.2, 0.95, 0.06], palm: [-0.55, 0.05, 0.82], elbow: [1, -0.35, 0.05], reach: 1.1, open: 1, curl: 0.14, lift: 0.04, head: 1 },
  // In doubt: his hand behind his head, its back to you and its thumb up, or it would only be the end of an arm. His elbow is said low, or on its way past his shoulder it would not know which side to go.
  nape: { at: [0.74, 2.26, 0.34], aim: [-0.72, 0.66, -0.2], palm: [-0.3, -0.4, -0.9], elbow: [1, -0.4, -0.1], reach: 1.16, open: 1, curl: 0.3, lift: 0.08, head: 1 },
  // Against his head, and you see the back of it.
  cheeks: { at: [0.5, 1.92, 0.76], aim: [-0.05, 0.96, -0.3], palm: [-0.42, 0, -0.9], elbow: [1, -0.7, 0.2], reach: 1.16, open: 0.95, curl: 0.18, head: 1 },
  mouth: { at: [0.36, 1.74, 1.0], aim: [-0.5, 0.82, -0.05], palm: [-0.1, 0, -1], elbow: [1, -0.6, 0.3], reach: 1.18, open: 0.9, curl: 0.35, head: 1 },
  eyes: { at: [0.2, 2.13, 0.9], aim: [-0.12, 0.96, -0.36], palm: [0, -0.3, -1], elbow: [1, -0.55, 0.25], reach: 1.36, open: 0.8, curl: 0.2, head: 1 },
  clasp: { at: [0.24, 1.0, 1.12], aim: [-0.93, -0.12, 0.1], palm: [0, 0.2, -1], elbow: [1, -0.2, 0.4], reach: 1.2, open: 1, curl: 0.12 },
  // His other hand on top of it.
  over: { at: [0.3, 1.07, 1.27], aim: [-0.95, -0.18, 0], palm: [0.05, -0.1, -1], elbow: [1, -0.1, 0.2], reach: 1.26, open: 1, curl: 0.14 },
  belly: { at: [0.6, 0.86, 1.06], aim: [-0.92, 0.1, 0.05], palm: [0, 0, -1], elbow: [1, -0.1, 0.35], reach: 1.16, open: 1, curl: 0.1 },
  heart: { at: [0.44, 1.2, 1.1], aim: [-0.9, 0.3, 0.05], palm: [0, 0, -1], elbow: [1, -0.35, 0.3], reach: 1.18, open: 1, curl: 0.1 },
  wave: { at: [1.4, 1.9, 0.62], aim: [0.14, 1, 0.08], palm: [-0.06, 0, 1], elbow: [1, -0.75, 0], reach: 1.02, open: 1, curl: 0 },
  up: { at: [1.16, 2.36, 0.4], aim: [0.16, 1, 0.05], palm: [0, 0, 1], elbow: [1, -0.25, -0.1], reach: 1.06, open: 1, curl: 0 },
  ready: { at: [1.24, 1.42, 0.86], aim: [0.12, 0.96, 0.2], palm: [-0.15, 0, 1], elbow: [1, -0.8, 0.05], reach: 0.96, open: 0.9, curl: 0.05 },
  wide: { at: [1.8, 1.6, 0.62], aim: [0.9, 0.38, 0.24], palm: [-0.1, 0.1, 1], elbow: [0.3, -1, -0.25], reach: 1.12, open: 1, curl: 0 },
  round: { at: [0.36, 1.14, 1.36], aim: [-1, 0, -0.1], palm: [0, 0, -1], elbow: [1, 0.05, 0.75], reach: 1.32, open: 1, curl: 0.14 },
  shrug: { at: [1.44, 1.2, 0.6], aim: [0.9, 0.42, 0.1], palm: [-0.22, 0.86, 0.62], elbow: [0.5, -1, -0.1], reach: 0.95, open: 1, curl: 0.12 },
  show: { at: [1.72, 1.46, 0.6], aim: [0.96, 0.26, 0.12], palm: [-0.1, 0.72, 0.7], elbow: [0.25, -1, 0], reach: 1.1, open: 1, curl: 0.08 },
  fists: { at: [1.32, 0.9, 0.56], aim: [-0.2, -0.86, 0.46], palm: [-0.42, -0.35, -0.84], elbow: [1, 0.3, -0.25], reach: 0.98, open: 0.1, curl: 1.2 },
  back: { at: [0.9, 0.74, -0.8], aim: [-0.85, -0.3, -0.2], palm: [0, 0, 1], elbow: [1, 0, -0.35], reach: 1.05, open: 0.9, curl: 0.3 },
  // One hand on his heart, his elbow low, and the other open and low, to you. Never both on his chest: whatever they do there, on a small
  // body they are two round things beside each other.
  thanks: { at: [0.24, 1.17, 1.16], aim: [-0.9, 0.36, 0.05], palm: [0, 0, -1], elbow: [0.9, -0.8, 0.2], reach: 1.24, open: 1, curl: 0.12 },
  gives: { at: [1.38, 1.06, 0.94], aim: [0.56, 0.24, 0.74], palm: [-0.1, 0.72, 0.7], elbow: [0.25, -1, 0], reach: 1.1, open: 1, curl: 0.08 },
  flex: { at: [1.35, 1.96, 0.34], aim: [-0.86, 0.5, 0.1], palm: [-0.45, -0.8, -0.38], elbow: [1, -0.25, 0.05], reach: 1.02, open: 0.1, curl: 1.2 },
  // Out to you, but from the side, so that you see a hand and not the end of an arm.
  offer: { at: [1.0, 1.06, 1.5], aim: [-0.5, 0.26, 0.82], palm: [-0.8, 0.1, -0.52], elbow: [1, -0.6, 0], reach: 1.4, open: 1, curl: 0.12 },
  limp: { at: [1.1, 0.5, 0.4], aim: [-0.08, -1, 0.14], palm: [-0.2, 0, -1], elbow: [1, 0, 0.1], reach: 0.9, open: 0.8, curl: 0.3 },
};
const HAND = ["x", "y", "z", "ax", "ay", "az", "px", "py", "pz", "ex", "ey", "ez", "reach", "open", "curl", "lift", "head"];
const flat = (h) => ({
  x: h.at[0], y: h.at[1], z: h.at[2], ax: h.aim[0], ay: h.aim[1], az: h.aim[2], px: h.palm[0], py: h.palm[1], pz: h.palm[2],
  ex: h.elbow[0], ey: h.elbow[1], ez: h.elbow[2], reach: h.reach, open: h.open, curl: h.curl, lift: h.lift ?? 0, head: h.head ?? 0,
});
export const flatHands = Object.fromEntries(Object.entries(hands).map(([k, h]) => [k, flat(h)]));

/** Standing there. Everything else is said as what differs from this. */
export const still = {
  x: 0, y: 0, z: 0, turn: 0, tilt: 0, pitch: 0, squash: 1, twist: 0, leanX: 0, leanZ: 0, wide: 0, chest: 0,
  yaw: 0, nod: 0, roll: 0, headUp: 0, headX: 0, headZ: 0, headSquash: 1,
  gazeX: 0, gazeY: 0,
  open: 1, upper: 0, lower: 0, slant: 0, bend: 0, eyeW: 1, eyeH: 1, square: 0, odd: 0, cheek: 0, eyeY: 0, winkL: 0, winkR: 0,
  eyes: 1, glow: 1, heart: 0.5, light: 1, aura: 1,
  breathDeep: 1, breathPace: 1,
};
for (const side of ["L", "R"]) for (const k of HAND) still[side + k] = flatHands.rest[k];
export const HANDS = HAND;

/** What a number of a hand is called in a pose, on either side: SIDE.L.x is "Lx". Put together once, and not in every step. */
export const SIDE = Object.fromEntries(["L", "R"].map((side) => [side, Object.fromEntries(HAND.map((k) => [k, side + k]))]));
// From here to the end of `fromRow` every number is said by its name. This goes on some hundred times for every picture, and a name that
// has to be looked up in a list takes ten times as long, and each time leaves something behind that has to be cleared away.
const puts = {
  L(p, h, much) {
    if (much === 1) {
      p.Lx = h.x; p.Ly = h.y; p.Lz = h.z; p.Lax = h.ax; p.Lay = h.ay; p.Laz = h.az;
      p.Lpx = h.px; p.Lpy = h.py; p.Lpz = h.pz; p.Lex = h.ex; p.Ley = h.ey; p.Lez = h.ez;
      p.Lreach = h.reach; p.Lopen = h.open; p.Lcurl = h.curl; p.Llift = h.lift; p.Lhead = h.head;
      return;
    }
    p.Lx += (h.x - p.Lx) * much; p.Ly += (h.y - p.Ly) * much; p.Lz += (h.z - p.Lz) * much;
    p.Lax += (h.ax - p.Lax) * much; p.Lay += (h.ay - p.Lay) * much; p.Laz += (h.az - p.Laz) * much;
    p.Lpx += (h.px - p.Lpx) * much; p.Lpy += (h.py - p.Lpy) * much; p.Lpz += (h.pz - p.Lpz) * much;
    p.Lex += (h.ex - p.Lex) * much; p.Ley += (h.ey - p.Ley) * much; p.Lez += (h.ez - p.Lez) * much;
    p.Lreach += (h.reach - p.Lreach) * much; p.Lopen += (h.open - p.Lopen) * much; p.Lcurl += (h.curl - p.Lcurl) * much;
    p.Llift += (h.lift - p.Llift) * much; p.Lhead += (h.head - p.Lhead) * much;
  },
  R(p, h, much) {
    if (much === 1) {
      p.Rx = h.x; p.Ry = h.y; p.Rz = h.z; p.Rax = h.ax; p.Ray = h.ay; p.Raz = h.az;
      p.Rpx = h.px; p.Rpy = h.py; p.Rpz = h.pz; p.Rex = h.ex; p.Rey = h.ey; p.Rez = h.ez;
      p.Rreach = h.reach; p.Ropen = h.open; p.Rcurl = h.curl; p.Rlift = h.lift; p.Rhead = h.head;
      return;
    }
    p.Rx += (h.x - p.Rx) * much; p.Ry += (h.y - p.Ry) * much; p.Rz += (h.z - p.Rz) * much;
    p.Rax += (h.ax - p.Rax) * much; p.Ray += (h.ay - p.Ray) * much; p.Raz += (h.az - p.Raz) * much;
    p.Rpx += (h.px - p.Rpx) * much; p.Rpy += (h.py - p.Rpy) * much; p.Rpz += (h.pz - p.Rpz) * much;
    p.Rex += (h.ex - p.Rex) * much; p.Rey += (h.ey - p.Rey) * much; p.Rez += (h.ez - p.Rez) * much;
    p.Rreach += (h.reach - p.Rreach) * much; p.Ropen += (h.open - p.Ropen) * much; p.Rcurl += (h.curl - p.Rcurl) * much;
    p.Rlift += (h.lift - p.Rlift) * much; p.Rhead += (h.head - p.Rhead) * much;
  },
};
/** Puts a hand somewhere, or part of the way there. */
export function hold(pose, side, name, much = 1) {
  if (much !== 0) puts[side](pose, typeof name === "string" ? flatHands[name] : name, much);
  return pose;
}
/** All that a pose says, as a row of numbers in the order of `still`, ... */
export function toRow(p, r) {
  let i = 0;
  r[i++] = p.x; r[i++] = p.y; r[i++] = p.z; r[i++] = p.turn; r[i++] = p.tilt; r[i++] = p.pitch; r[i++] = p.squash; r[i++] = p.twist;
  r[i++] = p.leanX; r[i++] = p.leanZ; r[i++] = p.wide; r[i++] = p.chest;
  r[i++] = p.yaw; r[i++] = p.nod; r[i++] = p.roll; r[i++] = p.headUp; r[i++] = p.headX; r[i++] = p.headZ; r[i++] = p.headSquash;
  r[i++] = p.gazeX; r[i++] = p.gazeY;
  r[i++] = p.open; r[i++] = p.upper; r[i++] = p.lower; r[i++] = p.slant; r[i++] = p.bend; r[i++] = p.eyeW; r[i++] = p.eyeH; r[i++] = p.square;
  r[i++] = p.odd; r[i++] = p.cheek; r[i++] = p.eyeY; r[i++] = p.winkL; r[i++] = p.winkR;
  r[i++] = p.eyes; r[i++] = p.glow; r[i++] = p.heart; r[i++] = p.light; r[i++] = p.aura; r[i++] = p.breathDeep; r[i++] = p.breathPace;
  r[i++] = p.Lx; r[i++] = p.Ly; r[i++] = p.Lz; r[i++] = p.Lax; r[i++] = p.Lay; r[i++] = p.Laz; r[i++] = p.Lpx; r[i++] = p.Lpy; r[i++] = p.Lpz;
  r[i++] = p.Lex; r[i++] = p.Ley; r[i++] = p.Lez;
  r[i++] = p.Lreach; r[i++] = p.Lopen; r[i++] = p.Lcurl; r[i++] = p.Llift; r[i++] = p.Lhead;
  r[i++] = p.Rx; r[i++] = p.Ry; r[i++] = p.Rz; r[i++] = p.Rax; r[i++] = p.Ray; r[i++] = p.Raz; r[i++] = p.Rpx; r[i++] = p.Rpy; r[i++] = p.Rpz;
  r[i++] = p.Rex; r[i++] = p.Rey; r[i++] = p.Rez;
  r[i++] = p.Rreach; r[i++] = p.Ropen; r[i++] = p.Rcurl; r[i++] = p.Rlift; r[i++] = p.Rhead;
}
/** ... and back into a pose. */
export function fromRow(p, r) {
  let i = 0;
  p.x = r[i++]; p.y = r[i++]; p.z = r[i++]; p.turn = r[i++]; p.tilt = r[i++]; p.pitch = r[i++]; p.squash = r[i++]; p.twist = r[i++];
  p.leanX = r[i++]; p.leanZ = r[i++]; p.wide = r[i++]; p.chest = r[i++];
  p.yaw = r[i++]; p.nod = r[i++]; p.roll = r[i++]; p.headUp = r[i++]; p.headX = r[i++]; p.headZ = r[i++]; p.headSquash = r[i++];
  p.gazeX = r[i++]; p.gazeY = r[i++];
  p.open = r[i++]; p.upper = r[i++]; p.lower = r[i++]; p.slant = r[i++]; p.bend = r[i++]; p.eyeW = r[i++]; p.eyeH = r[i++]; p.square = r[i++];
  p.odd = r[i++]; p.cheek = r[i++]; p.eyeY = r[i++]; p.winkL = r[i++]; p.winkR = r[i++];
  p.eyes = r[i++]; p.glow = r[i++]; p.heart = r[i++]; p.light = r[i++]; p.aura = r[i++]; p.breathDeep = r[i++]; p.breathPace = r[i++];
  p.Lx = r[i++]; p.Ly = r[i++]; p.Lz = r[i++]; p.Lax = r[i++]; p.Lay = r[i++]; p.Laz = r[i++]; p.Lpx = r[i++]; p.Lpy = r[i++]; p.Lpz = r[i++];
  p.Lex = r[i++]; p.Ley = r[i++]; p.Lez = r[i++];
  p.Lreach = r[i++]; p.Lopen = r[i++]; p.Lcurl = r[i++]; p.Llift = r[i++]; p.Lhead = r[i++];
  p.Rx = r[i++]; p.Ry = r[i++]; p.Rz = r[i++]; p.Rax = r[i++]; p.Ray = r[i++]; p.Raz = r[i++]; p.Rpx = r[i++]; p.Rpy = r[i++]; p.Rpz = r[i++];
  p.Rex = r[i++]; p.Rey = r[i++]; p.Rez = r[i++];
  p.Rreach = r[i++]; p.Ropen = r[i++]; p.Rcurl = r[i++]; p.Rlift = r[i++]; p.Rhead = r[i++];
}
const feeling = (numbers, left, right = left) => {
  const p = { ...still, ...numbers };
  hold(p, "L", left);
  hold(p, "R", right);
  return p;
};

/**
 * The nine feelings as he stands in them. Each has a line through the whole body, not only a colour:
 * where his weight is, what his hands do, how his eyes sit.
 */
export const feelings = {
  calm: feeling({}, "rest"),
  curious: feeling(
    { leanX: 0.06, leanZ: 0.12, roll: 0.25, nod: 0.05, headZ: 0.07, headUp: 0.04, eyeH: 1.14, eyeW: 1.07, odd: 0.17, glow: 1.15, heart: 0.75, breathPace: 1.1 },
    "rest", "hark"
  ),
  surprised: feeling(
    { squash: 1.075, leanZ: -0.09, nod: 0.05, headUp: 0.07, headZ: -0.04, eyeH: 1.42, eyeW: 1.2, glow: 1.4, heart: 1.1, breathDeep: 0.35, aura: 1.25 },
    "ready"
  ),
  happy: feeling(
    { squash: 1.025, chest: 0.02, leanZ: -0.02, nod: 0.07, open: 0.36, bend: 1.45, eyeW: 1.2, eyeH: 1.02, cheek: 1, glow: 1.25, heart: 1.1, breathPace: 1.35, aura: 1.2 },
    "flap"
  ),
  proud: feeling(
    { squash: 1.055, chest: 0.06, leanZ: -0.09, nod: 0.17, roll: -0.05, headUp: 0.03, lower: 0.2, upper: 0.12, eyeH: 0.98, cheek: 0.5, glow: 1.2, heart: 1.3, breathDeep: 1.4, breathPace: 0.85, aura: 1.2 },
    "hips"
  ),
  shy: feeling(
    { squash: 0.965, turn: 0.26, leanX: -0.04, leanZ: 0.07, twist: 0.1, nod: -0.2, roll: 0.15, yaw: -0.08, headZ: 0.03, gazeX: -0.2, gazeY: 0.2, eyeH: 0.88, upper: 0.12, slant: -0.12, cheek: 0.45, glow: 0.9, heart: 0.8, breathDeep: 0.7, breathPace: 1.2, aura: 0.85 },
    "over", "clasp"
  ),
  unsure: feeling(
    { squash: 0.98, leanX: -0.07, leanZ: -0.03, roll: -0.17, yaw: 0.1, nod: -0.05, gazeX: 0.35, gazeY: 0.1, slant: -0.3, upper: 0.1, odd: -0.14, eyeH: 0.96, glow: 0.85, heart: 0.35, light: 0.97, breathDeep: 0.6, breathPace: 1.4, aura: 0.75 },
    "rest", "nape"
  ),
  angry: feeling(
    { squash: 0.93, wide: 0.02, leanZ: 0.13, nod: -0.14, headZ: 0.09, headUp: -0.03, slant: 0.72, upper: 0.2, lower: 0.12, eyeH: 0.96, eyeW: 1.12, glow: 1.35, heart: 1.4, light: 0.98, breathDeep: 2, breathPace: 2.5, aura: 1.1 },
    "fists"
  ),
  sad: feeling(
    { squash: 0.905, leanZ: 0.15, leanX: 0.03, nod: -0.36, roll: 0.1, headZ: 0.05, headUp: -0.03, gazeY: -0.25, slant: -0.62, upper: 0.32, eyeH: 0.94, glow: 0.6, heart: 0.1, light: 0.86, breathDeep: 1.25, breathPace: 0.6, aura: 0.45 },
    "limp"
  ),
};

/** The light inside him in each feeling: six places in his body, five on his head. Deep down he stays himself. */
export const lights = {
  curious: [["#dcfff4", "#74e9f4", "#4d8bff", "#4a3de2", "#86dcff", "#57a4ff"], ["#c4ffdf", "#66e4f4", "#4f9bff", "#5b6cff", "#4a3de2"]],
  surprised: [["#fbe6ff", "#c9beff", "#8f7dff", "#5f40e8", "#f2b4f0", "#b8a0ff"], ["#e8fff2", "#cfd4ff", "#a68fff", "#c07cf4", "#6443e8"]],
  happy: [["#ffe9b4", "#ffb394", "#ee78d2", "#7146ea", "#ff9cb0", "#c57cf2"], ["#ffe7a6", "#ffb09a", "#f884c4", "#b06cf4", "#7146ea"]],
  proud: [["#fff0ae", "#ffcd77", "#ab88ff", "#583dda", "#ffb279", "#d8a0ea"], ["#fff2b4", "#ffd08a", "#e59fd8", "#9a77f6", "#583dda"]],
  shy: [["#ffe2ee", "#cac8ff", "#8e8bff", "#5941d0", "#ffb2ce", "#b8a5ff"], ["#ffe0e8", "#ffa9c6", "#c79cf6", "#ff8fb6", "#d765a8"]],
  unsure: [["#dadef4", "#a9b4e8", "#7a80d0", "#483f94", "#b6a8de", "#8a85d2"], ["#d3e2ec", "#a6b8e4", "#8d8ad8", "#8272c8", "#483f94"]],
  angry: [["#ff9c78", "#ff5a5c", "#cf2f82", "#45188e", "#ff6d4b", "#9d2792"], ["#ff8a6a", "#ff4d58", "#dd2f74", "#a3248a", "#45188e"]],
  sad: [["#a8c6de", "#6d95c6", "#4761b2", "#2a2d7c", "#5d86ba", "#4a5ba8"], ["#a6cbd6", "#6b98c4", "#5168b6", "#4a4fa6", "#2a2d7c"]],
};
/** How a change into a feeling runs over him: how fast its edge goes, and how far his skin swells as it comes by. */
export const paces = {
  calm: [2.3, 0.75], curious: [2.9, 0.8], surprised: [6.5, 1.25], happy: [3.2, 1.1], proud: [2.1, 1.05],
  shy: [2.2, 0.55], unsure: [2.6, 0.7], angry: [4.4, 1.3], sad: [1.35, 0.55],
};
/** And the rings of light that still run over him after it: [seconds later, speed, how high, how wide]. */
export const bursts = {
  calm: [], curious: [], surprised: [], happy: [[0.75, 3, 0.55, 0.4]], proud: [[0.8, 2.1, 0.4, 0.5]], shy: [], unsure: [],
  angry: [[0.55, 5, 0.4, 0.4]], sad: [],
};
