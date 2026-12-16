// The Orb's motion: the owner's Orb kit (Orb-Kit/Web/orb-agent.js, 13 Dec
// 2026), ported to TypeScript with its values as they are. Its pose, its
// gestures, its eyes, its rest and its sub-agents are the kit's own maths;
// what is not here is what the kit's custom element did for a page of its
// own: its drag to turn, its tap to split, its keys and its timed demo. An
// Orb here is decoration in a page whose controls are the page's.
//
// Two changes, for AGENTS.md (Design, Motion). Every answer to what a
// person did is over within `answer` seconds (Damsko's 300 ms, which the
// stage reads from its token): the kit's turn (1.62 s), its nod (0.59 s),
// its smile and nod on completing (1.55 s), falling asleep and waking
// (1.21 s), sub-agents moving out or in (1.49 s) and the slowest easing
// into a state (about 0.43 s) run their own curves in that time. Its life
// between answers (breathing, blinking, looking about) is the kit's. And
// with reduced motion the kit still eased from one pose to the next; here
// the pose takes its target at once, so nothing glides. The rest of
// reduced motion is the kit's: its clock stands still, no blink, no gaze,
// no turn, no hop, and sub-agents are out or in at once.
//
// The kit's preset is fixed: its quiet, orb and follow switches are on, so
// only their branches are kept.

/** What an Orb can be doing. `sleep` settles it into neutral grey; `complete` smiles and nods. */
export const orbStates = [
  "idle",
  "listen",
  "think",
  "speak",
  "complete",
  "sleep",
] as const;

export type OrbState = (typeof orbStates)[number];

/** The kit's preset (Orb-Kit/Studio/Orb.json): the values its Orb is drawn with. */
export const preset = {
  eyeColor: "#FFFFFF",
  finish: 1,
  width: 100,
  height: 100,
  eyeSize: 114,
  spacing: 121,
  bob: 56,
  speed: 100,
  expression: 100,
  glow: 26,
  depth: 31,
  rim: 22,
  shadow: 100,
  angle: 1,
  tone: 62,
} as const;

/** A colour as three channels, 0 to 255. */
export type Rgb = readonly [number, number, number];

/** A 3×3 rotation, row by row. */
export type Matrix = readonly number[];

const { PI, sin, cos, sqrt, exp, min, max, abs } = Math;
const TAU = 2 * PI;

export const clamp = (value: number, low = 0, high = 1): number =>
  max(low, min(value, high));
export const mix = (from: number, to: number, share: number): number =>
  from + (to - from) * share;

/** `#RRGGBB` as its three channels. */
export const rgbOf = (hex: string): Rgb => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];

const rx = (a: number): Matrix => [
  1,
  0,
  0,
  0,
  cos(a),
  -sin(a),
  0,
  sin(a),
  cos(a),
];
const ry = (a: number): Matrix => [
  cos(a),
  0,
  sin(a),
  0,
  1,
  0,
  -sin(a),
  0,
  cos(a),
];
const rz = (a: number): Matrix => [
  cos(a),
  -sin(a),
  0,
  sin(a),
  cos(a),
  0,
  0,
  0,
  1,
];

const mul = (a: Matrix, b: Matrix): Matrix => {
  const m: number[] = [];
  for (let i = 0; i < 9; i += 1) {
    const j = i - (i % 3);
    const k = i % 3;
    m.push(
      (a[j] ?? 0) * (b[k] ?? 0) +
        (a[j + 1] ?? 0) * (b[k + 3] ?? 0) +
        (a[j + 2] ?? 0) * (b[k + 6] ?? 0)
    );
  }
  return m;
};

/** Orient the face directly for a posed portrait. Angles in radians. */
export const faceRotation = (pitch: number, roll: number, yaw = 0): Matrix =>
  mul(rz(roll), mul(ry(yaw), rx(pitch)));

export const ease = (a: number, b: number, x: number): number => {
  const u = clamp((x - a) / (b - a));
  return u * u * (3 - 2 * u);
};
const swell = (a: number, b: number, c: number, x: number): number =>
  ease(a, b, x) * (1 - ease(b, c, x));

/** What a frame is drawn from: the motion's state as the kit's renderer passes it on. */
export interface Frame {
  lookX: number;
  lookY: number;
  listen: number;
  think: number;
  speak: number;
  sleep: number;
  complete: number;
  beat: number;
  lid: number;
  wake: number;
  restAge: number;
  phase: number;
  doneAge: number;
  acknowledge: number;
  focus: number;
  reduced: boolean;
  blink: number;
  wobble: number;
  yaw: number;
  pitch: number;
  hop: number;
  split: number;
  agents: number;
}

/** A gesture's contribution to the pose. */
interface Gesture {
  pitch: number;
  roll: number;
  yaw: number;
  lift: number;
  stretch: number;
  eye: number;
  asym: number;
  smile: number;
}

/** The body's pose: its rotation, its squash and its lift. */
export interface Rig {
  rotation: Matrix;
  gesture: Gesture;
  stretch: readonly [number, number];
  lift: number;
}

const gesture = (o: Frame): Gesture => {
  const { think, speak, listen, sleep, beat, complete, doneAge, phase } = o;
  const strength = o.reduced ? 0 : preset.expression * 0.01;
  // The gaze moves in short shifts with still holds between them.
  const scan = phase % 4.8;
  const glance = ease(0.73, 0.97, scan) - ease(1.67, 1.98, scan);
  const secondLook = ease(2.84, 3.15, scan) - ease(4.12, 4.52, scan);
  const focus = glance + 0.7 * secondLook;
  const { acknowledge } = o;
  const emphasis = speak * beat;
  const breath = 0.5 - 0.5 * cos((o.restAge * TAU) / 4.6);
  const pull = complete * swell(0, 0.18, 0.38, doneAge);
  const lift = complete * swell(0.16, 0.47, 0.79, doneAge);
  const nod = complete * swell(0.48, 0.79, 1.14, doneAge);
  const settle = complete * swell(0.78, 1.15, 1.55, doneAge);
  const smile =
    complete *
    ease(0.24, 0.51, doneAge) *
    (1 - 0.18 * ease(1.09, 1.52, doneAge));
  const tilt = sin(phase * 1.65);
  return {
    pitch:
      strength *
      (-0.104 * o.wake -
        think * (0.089 - 0.049 * glance) +
        listen * (-0.046 + 0.129 * acknowledge) +
        0.11 * o.focus +
        0.218 * sleep -
        0.106 * lift +
        0.239 * nod -
        0.046 * settle +
        0.089 * emphasis),
    roll:
      strength *
      (-think * (0.113 - 0.085 * focus) +
        listen * (0.122 - 0.052 * acknowledge) -
        0.125 * o.focus +
        0.137 * sleep +
        0.034 * speak * tilt +
        0.046 * lift -
        0.022 * nod),
    yaw:
      strength *
      (think * (0.48 - 0.307 * glance - 0.544 * secondLook) +
        listen * (0.207 + 0.051 * tilt) -
        o.focus * (0.08 + o.lookX * 0.22) +
        0.177 * sleep +
        0.17 * complete +
        0.141 * speak +
        0.069 * speak * tilt),
    lift:
      strength *
      (0.073 * o.wake +
        think * (0.047 + 0.017 * focus) +
        listen * (0.067 - 0.039 * acknowledge) +
        0.063 * o.focus +
        0.064 * emphasis +
        sleep * (-0.234 + 0.031 * breath) -
        0.042 * pull +
        0.098 * lift -
        0.047 * nod +
        0.012 * settle),
    stretch:
      strength *
      (-0.025 * pull +
        0.028 * lift -
        0.023 * nod +
        0.008 * settle +
        0.013 * emphasis +
        sleep * (-0.064 + 0.021 * breath)),
    eye:
      1 +
      strength *
        (0.114 * o.wake +
          listen * (0.129 - 0.122 * acknowledge) +
          0.18 * o.focus -
          think * (0.15 + 0.083 * focus) +
          0.102 * lift +
          0.035 * settle -
          0.12 * pull +
          0.164 * emphasis -
          0.068 * speak),
    asym: think * (0.158 - 0.15 * focus) + listen * 0.038,
    smile,
  };
};

/** The pose at animation time `t`. */
export const pose = (t: number, o: Frame): Rig => {
  const { lookX, lookY, yaw, pitch, listen, think, speak, sleep, hop } = o;
  const { wobble, beat } = o;
  const breath = sin(t * 2.15) * (preset.bob / 100) * (1 - sleep);
  const wave = sin(4.3 * t);
  const rock = sin(t * 1.29);
  const motion = gesture(o);
  const squish =
    1 +
    motion.stretch +
    0.016 * breath +
    (1 - 0.91) *
      (-0.125 * sleep + 0.064 * hop + 0.055 * wobble + 0.04 * beat * speak);
  const wide = 1 / sqrt(squish);
  const nod =
    motion.pitch +
    (0.012 -
      0.154 * lookY -
      0.107 * think +
      0.073 * sleep +
      0.13 * hop +
      0.016 * wave * speak +
      0.009 * rock);
  const lean =
    motion.roll +
    (-0.012 * rock + 0.096 * listen - 0.061 * think + 0.019 * wobble);
  const rotation = faceRotation(
    nod + pitch,
    lean,
    yaw +
      motion.yaw +
      (0.475 - 0.226) * lookX +
      (0.038 - 0.021) * sin(t * 1.5) * (1 - sleep)
  );
  const lift =
    motion.lift +
    0.039 * breath +
    (1 - 0.84) * (0.255 * hop - 0.23 * sleep + 0.036 * beat * speak);
  return {
    rotation,
    gesture: motion,
    stretch: [wide * preset.width * 0.01, squish * preset.height * 0.01],
    lift,
  };
};

// A shallow curve keeps the resting eyelids relaxed, even at small sizes.
const sleepingLid = { bend: -0.022, shift: -0.052 };

/** The eyes' expression. */
export interface Expression {
  open: number;
  close: number;
  aperture: number;
  asym: number;
  bend: number;
  shift: number;
}

const expressionOf = (o: Frame, g: Gesture): Expression => {
  const { lid } = o;
  const close = clamp(lid + g.smile);
  const open = min(1 - close * 0.846, 1 - 0.875 * o.blink);
  return {
    open,
    close,
    aperture: g.eye,
    asym: g.asym * (1 - close),
    bend: 0.046 * g.smile + sleepingLid.bend * lid,
    shift: sleepingLid.shift * lid + 0.022 * g.smile,
  };
};

// Heavy lids lead the descent. On waking, the shell rises before the eyes
// open and the gaze settles back onto the pointer.
const restPose = (
  age: number,
  down: boolean,
  bodyStart: number,
  lidStart: number
) => {
  const body = down ? ease(0.13, 1.21, age) : ease(0, 0.66, age);
  const lids = down
    ? clamp(
        0.48 * ease(0, 0.36, age) -
          0.16 * ease(0.36, 0.52, age) +
          0.68 * ease(0.52, 0.92, age)
      )
    : ease(0.12, 0.48, age);
  return {
    sleep: mix(bodyStart, down ? 1 : 0, body),
    lid: mix(lidStart, down ? 1 : 0, lids),
    wake: down ? 0 : bodyStart * swell(0.15, 0.55, 0.98, age),
  };
};

/** Simulated speech, when no level is given. */
const dialogue = (t: number): number => {
  const phrase = 0.29 + 0.71 * (0.5 + 0.5 * sin(3.1 * t + 0.74 * sin(t * 4.7)));
  return (
    0.065 +
    0.93 * phrase * (0.52 + 0.32 * sin(t * 14.1) + 0.16 * sin(t * 23.6 + 0.7))
  );
};

const orbRotation = (r: Matrix): Matrix =>
  mul(r, mul(rz((-preset.angle * PI) / 180), mul(ry(-0.19), rx(-0.196))));

// Vary the accent around the actual brand pigment. Neutral colors use lightness.
const satelliteTone = (pigment: Rgb, i: number, k: number): Rgb => {
  const [r, g, b] = pigment;
  const w = preset.tone * 0.01 * k;
  const drift = ([0.205, -0.178, 0.12][i] ?? 0) * w;
  const bias = ([0.178, 0.084, -0.139][i] ?? 0) * w;
  const tone = (c: number) =>
    clamp(mix(c, bias < 0 ? 0 : 255, abs(bias)), 0, 255);
  return [
    tone(r + drift * (b - g)),
    tone(g + drift * (r - b)),
    tone(b + drift * (g - r)),
  ];
};

// Use the reversible descent for color too, without changing the saved pigment.
const restGray = 162;

/** One sphere of the Orb: the main one, or a sub-agent. */
export interface Part {
  x: number;
  y: number;
  r: number;
  rotation: Matrix;
  open: number;
  face: number;
  blend: number;
  color: Rgb;
  /** The eye's half width and half height. */
  ew: number;
  eh: number;
  len: number;
  rad: number;
  inv: number;
}

/** What a frame paints: its spheres, its squash and its eyes. */
export interface Parts {
  parts: Part[];
  sx: number;
  sy: number;
  fx: Expression;
}

/** A sphere before its eyes are sized. */
type Sphere = Omit<Part, "ew" | "eh" | "len" | "rad" | "inv">;

/** Where sub-agent `slot` of `n` comes to rest: how high, and how far out. */
const placeOf = (n: number, slot: number) =>
  n < 3
    ? { v: slot === 0 ? -0.16 : -0.24, dist: 1.536 }
    : {
        v: [-0.548, -0.135, 0.675][slot] ?? 0,
        dist: [1.4421, 1.565, 1.317][slot] ?? 0,
      };

/** How large sub-agent `slot` of `n` is, against the main orb. */
const sizeOf = (n: number, slot: number) => {
  if (n === 1) {
    return 0.362;
  }
  if (n === 2) {
    return 0.335;
  }
  return [0.307, 0.347, 0.271][slot] ?? 0;
};

/** Sub-agent `i` of `n`, `k` of the way out of the main orb. */
const satellite = (
  {
    i,
    n,
    k,
    t,
    calm,
  }: { i: number; n: number; k: number; t: number; calm: boolean },
  lift: number,
  m: Matrix,
  fx: Expression,
  pigment: Rgb
): Sphere => {
  const slot = n === 1 ? 1 : i;
  const side = slot === 1 ? 1 : -1;
  const arc = sin(PI * k);
  const phase = t * (1.71 + 0.14 * i) + 2.42 * i;
  const sway = calm ? 0 : sin(phase);
  const { v, dist } = placeOf(n, slot);
  const x = side * (dist * (0.39 + 0.61 * k) + 0.018 * sway * k + 0.052 * arc);
  const y =
    lift * (1 - 0.55 * k) +
    v * (0.43 + 0.57 * k) +
    arc * (slot === 0 ? -0.112 : 0.148) +
    0.055 * sway * k;
  const gaze = calm ? 0 : 0.135 * sin(phase * 0.72);
  const rotation = mul(
    ry(-0.35 * side + gaze),
    mul(rz(-side * 0.108), mul(m, rx(0.094 * sway + 0.13 * v)))
  );
  const blink = calm ? 0 : swell(0, 0.098, 0.218, (t + 0.87 * i + 0.39) % 3.48);
  const r = sizeOf(n, slot) * ease(0, 0.54, k) * (1 + 0.063 * arc);
  return {
    x,
    y,
    r,
    rotation,
    blend: 0.31 * min(1, r * 3.35) * (1 - 0.996 * ease(0.73, 0.992, k)),
    open: fx.aperture * min(fx.open, 1 - 0.89 * blink),
    face: ease(0.51, 0.802, k),
    color: satelliteTone(pigment, i, ease(0.28, 0.92, k)),
  };
};

/** A colour drawn toward the resting grey, `rest` of the way. */
const rested = ([r, g, b]: Rgb, rest: number): Rgb =>
  rest
    ? [mix(r, restGray, rest), mix(g, restGray, rest), mix(b, restGray, rest)]
    : [r, g, b];

/** The spheres of a frame: the main orb, and the sub-agents out of it. */
export const orbParts = (
  rig: Rig,
  o: Frame,
  t: number,
  pigment: Rgb
): Parts => {
  const { split: a, agents: n, reduced: calm } = o;
  const m = orbRotation(rig.rotation);
  const fx = expressionOf(o, rig.gesture);
  // The orchestrator keeps its center and full radius throughout handoff.
  const spheres: Sphere[] = [
    {
      x: 0,
      y: rig.lift,
      r: 1,
      rotation: m,
      open: fx.open * fx.aperture,
      face: 1,
      blend: 0.31,
      color: pigment,
    },
  ];
  // None out while they are all back in.
  const out = a > 0 ? n : 0;
  for (let i = 0; i < out; i += 1) {
    const k = ease(0.025 + 0.118 * i, 0.75 + 0.118 * i, a);
    if (k >= 0.002) {
      spheres.push(satellite({ i, n, k, t, calm }, rig.lift, m, fx, pigment));
    }
  }
  const rest = clamp(o.sleep);
  const f = preset.eyeSize * 0.01;
  const parts = spheres.map((b): Part => ({
    ...b,
    color: rested(b.color, rest),
    ew: f * mix(0.113 * min(1.05, 0.77 + 0.23 * b.open), 0.157, fx.close),
    eh: mix(0.242 * f * b.open, 0.039 * f, fx.close),
    len: 0,
    rad: b.r * b.r,
    inv: 1 / b.r,
  }));
  return { parts, sx: rig.stretch[0], sy: rig.stretch[1], fx };
};

/** One Orb's motion: the kit's state machine, stepped by the stage's frame loop. */
export interface OrbMotion {
  setState: (next: OrbState) => void;
  /** How many sub-agents, 1 to 3. */
  count: (agents: number) => void;
  /** Sub-agents out (`true`) or back in. */
  split: (out: boolean) => void;
  turn: () => void;
  nod: () => void;
  /** Speech driven by a level, 0 to 1; null for simulated speech. */
  level: (value: number | null) => void;
  /** Where the pointer is, -1 to 1 from the Orb's middle each way, for its gaze. */
  look: (x: number, y: number) => void;
  /** A point it looks at until told otherwise, -1 to 1 each way like `look`; null looks ahead again. Kept in a still. */
  gaze: (point: { x: number; y: number } | null) => void;
  /** Whether it may look at the pointer. */
  follow: boolean;
  /** Elapsed animation time in seconds, matching `t` returned by `step`. */
  readonly time: number;
  /** One step of `dt` seconds; `calm` for reduced motion. The frame and the time to draw it at. */
  step: (dt: number, calm: boolean) => { rig: Rig; frame: Frame; t: number };
}

/** The kit's own length of each answer, in its seconds: each runs in `answer` here. */
const kitTurn = 1.62;
const kitDone = 1.55;
const kitRest = 1.21;

/** What eases toward its target each frame. */
const eased = [
  "lookX",
  "lookY",
  "beat",
  "listen",
  "think",
  "speak",
  "complete",
] as const;

/** The kit's renderer's variables, for one Orb. */
interface Machine {
  mode: OrbState;
  clock: number;
  level: number | null;
  faceX: number;
  faceY: number;
  lastLook: number;
  /** The point it was told to look at, kept until told otherwise. */
  held: { x: number; y: number } | null;
  celebrate: number;
  blinkAt: number;
  agents: number;
  activeCount: number;
  /** Changing how many are out: in and out again within one answer. */
  swapping: boolean;
  openingThink: number;
  separation: number;
  spawning: boolean;
  attentionAge: number;
  heardPhrase: boolean;
  lastNod: number;
  turnAge: number;
  restAge: number;
  /** How far into falling asleep or waking, in the kit's seconds. */
  restShift: number;
  /** Seconds every answer to a person takes. */
  answer: number;
  restStart: number;
  lidStart: number;
  eyelid: number;
  wake: number;
  animationTime: number;
  phase: number;
  doneAge: number;
  resolving: number;
  calm: boolean;
  follow: boolean;
  externalBlink: boolean;
  state: Record<(typeof eased)[number] | "sleep", number>;
}

/** Sub-agents moving out or back in. */
const stepSplit = (m: Machine, delta: number) => {
  if (m.calm) {
    // A still shows how many are out now, at once.
    m.activeCount = m.agents;
    m.separation = Number(m.spawning);
    m.swapping = false;
    return;
  }
  const old = m.separation;
  if (!old) {
    m.activeCount = m.agents;
  }
  const outward = m.spawning && m.activeCount === m.agents;
  // Another count while they are out: back in and out again as the new
  // count, each way in half an answer.
  m.swapping ||= m.spawning && !outward;
  const pace = (m.swapping ? 2 : 1) / m.answer;
  m.separation = clamp(old + delta * pace * (outward ? 1 : -1));
  if (!m.spawning || m.separation === 1) {
    m.swapping = false;
  }
};

/** Whether the gaze follows the pointer now. */
const looking = (m: Machine) =>
  m.follow &&
  m.clock - m.lastLook < 2.8 &&
  (m.mode === "idle" || m.mode === "listen" || m.mode === "speak");

/** How fast one eased value moves toward its target. */
const rateOf = (m: Machine, key: (typeof eased)[number], target: number) => {
  if (key === "beat") {
    return target > m.state.beat ? 18 : 10;
  }
  // At least 10 a second: within 5% of its target in 0.3 s.
  if (key === "complete" && m.mode === "complete") {
    return 19;
  }
  return 10;
};

/** The pose's values toward the state's targets. */
const stepPose = (m: Machine, dt: number, t: number) => {
  const active = looking(m) && !m.calm;
  // A point it was told to look at holds, in a still too; the pointer's
  // passing gaze is life, and a still has none.
  const held =
    m.mode === "idle" || m.mode === "listen" || m.mode === "speak"
      ? m.held
      : null;
  const targets = {
    lookX: held?.x ?? (active ? m.faceX : 0),
    lookY: held?.y ?? (active ? m.faceY : 0),
    beat: m.level ?? dialogue(t),
    listen: Number(m.mode === "listen"),
    think: Number(m.mode === "think"),
    speak: Number(m.mode === "speak"),
    complete: Number(m.mode === "complete"),
  };
  for (const key of eased) {
    const target = targets[key];
    // With reduced motion the pose takes its target at once: nothing glides.
    m.state[key] = m.calm
      ? target
      : mix(m.state[key], target, 1 - exp(-dt * rateOf(m, key, target)));
  }
  if (m.mode === "think") {
    m.state.think = m.calm
      ? 1
      : mix(m.openingThink, 1, ease(0, m.answer, m.phase));
  }
  if (m.mode === "complete") {
    m.state.think = m.calm
      ? 0
      : m.resolving * (1 - ease(0.04, 0.44, m.doneAge));
  }
};

/** Falling asleep or waking. */
const stepRest = (m: Machine, delta: number) => {
  m.restAge += delta;
  m.restShift = m.calm
    ? Math.max(m.restShift, 1.5)
    : m.restShift + delta * (kitRest / m.answer);
  const rest = restPose(
    m.restShift,
    m.mode === "sleep",
    m.restStart,
    m.lidStart
  );
  m.state.sleep = rest.sleep;
  m.eyelid = rest.lid;
  m.wake = rest.wake;
};

/** How closed a blink has the eyes now. */
const blinkNow = (m: Machine) => {
  if (m.mode === "complete" || m.mode === "sleep" || m.state.sleep > 0.2) {
    m.blinkAt = m.clock + 2.4;
  }
  if (m.clock > m.blinkAt + 0.22) {
    m.blinkAt = m.clock + 2.55 + Math.random() * 3.24;
  }
  return m.calm ? 0 : sin(PI * clamp((m.clock - m.blinkAt) / 0.19)) ** 2;
};

// With a microphone, acknowledge a phrase as it trails off. Separate
// thresholds and a short rest keep breaths from turning into repeated nods.
const acknowledgement = (m: Machine) => {
  if (m.level === null) {
    const age = m.attentionAge % 4.8;
    return swell(1.04, 1.27, 1.65, age) + 0.63 * swell(3.63, 3.87, 4.19, age);
  }
  if (m.mode === "listen") {
    if (m.level > 0.32 && m.state.beat > 0.32) {
      m.heardPhrase = true;
    } else if (m.state.beat < 0.12 && m.heardPhrase) {
      m.heardPhrase = false;
      if (m.clock - m.lastNod > 0.85) {
        m.lastNod = m.clock;
      }
    }
  }
  return swell(0, 0.42, 1, (m.clock - m.lastNod) / m.answer);
};

/** The frame the pose is drawn from. */
const frameOf = (m: Machine, t: number): Frame => {
  const { calm } = m;
  const f = clamp((m.clock - m.celebrate) / m.answer);
  const frame: Frame = {
    ...m.state,
    lid: m.eyelid,
    wake: m.wake,
    restAge: calm ? 0 : m.restAge,
    phase: calm ? 0.65 : m.phase,
    doneAge: m.doneAge,
    acknowledge: calm ? 0 : acknowledgement(m),
    focus: calm || m.level === null ? 0 : m.state.listen * m.state.beat,
    reduced: calm,
    blink: m.externalBlink ? 0 : blinkNow(m),
    wobble: calm ? 0 : sin(f * TAU * 1.5) * sin(f * PI),
    yaw: 0,
    pitch: 0,
    hop: calm ? 0 : sin(PI * f) ** 2,
    split: m.separation,
    agents: m.activeCount,
  };
  if (calm) {
    frame.doneAge = m.mode === "think" ? 0 : 2;
    return frame;
  }
  if (m.turnAge < kitTurn) {
    frame.yaw += TAU * ease(0.08, 1.52, m.turnAge);
  }
  frame.pitch +=
    0.035 * sin(t * 1.04) * (1 - frame.sleep) +
    0.125 * swell(0, 0.71, 1.5, m.turnAge);
  frame.yaw += 0.088 * sin(t * 0.9) * (1 - frame.sleep);
  return frame;
};

/** Into a new state, as the kit's `setState` goes. */
const enter = (m: Machine, next: OrbState) => {
  const fromThink = m.mode === "think";
  if (next === "listen" && m.mode !== next) {
    m.attentionAge = 0;
    m.heardPhrase = false;
  }
  if ((m.mode === "sleep") !== (next === "sleep")) {
    m.restStart = m.state.sleep;
    m.lidStart = m.eyelid;
    m.restShift = 0;
  }
  if (next === "think") {
    m.openingThink = m.state.think;
    m.phase = 0;
  }
  if (next === "complete") {
    m.resolving = fromThink ? m.state.think : 0;
    m.phase = fromThink ? m.phase : 0;
    m.doneAge = 0;
    m.state.complete = 0;
  }
  m.mode = next;
  m.celebrate = -10;
  m.lastLook = -10;
  m.level = null;
};

/** A new Orb's motion, idle, its sub-agents in; every answer to a person over in `answer` seconds. */
export const orbMotion = (
  answer: number,
  options?: { externalBlink?: boolean }
): OrbMotion => {
  const m: Machine = {
    mode: "idle",
    clock: 0,
    level: null,
    faceX: 0,
    faceY: 0,
    lastLook: -10,
    held: null,
    celebrate: -10,
    blinkAt: 3.45,
    agents: 3,
    activeCount: 0,
    swapping: false,
    openingThink: 0,
    separation: 0,
    spawning: false,
    attentionAge: 0,
    heardPhrase: false,
    lastNod: -1,
    turnAge: 10,
    restAge: 0,
    restShift: 1.5,
    answer,
    restStart: 0,
    lidStart: 0,
    eyelid: 0,
    wake: 0,
    animationTime: 0,
    phase: 0,
    doneAge: 0,
    resolving: 0,
    calm: false,
    follow: false,
    externalBlink: options?.externalBlink ?? false,
    state: {
      complete: 0,
      lookX: 0,
      lookY: 0,
      listen: 0,
      think: 0,
      speak: 0,
      sleep: 0,
      beat: 0,
    },
  };
  return {
    get follow() {
      return m.follow;
    },
    set follow(on: boolean) {
      m.follow = on;
    },
    get time() {
      return m.animationTime;
    },
    setState: (next) => {
      enter(m, next);
    },
    count: (value) => {
      m.agents = clamp(Math.round(value) || 1, 1, 3);
    },
    // Whether these move or show at once is decided as the next frame is
    // stepped (calm or not), never by how the last one was.
    split: (out) => {
      m.spawning = out;
      if (m.separation === 0) {
        m.activeCount = m.agents;
      }
    },
    turn: () => {
      if (m.turnAge >= kitTurn) {
        m.turnAge = 0;
      }
    },
    nod: () => {
      m.celebrate = m.clock;
      m.lastLook = -10;
    },
    level: (value) => {
      m.level = value === null || !Number.isFinite(value) ? null : clamp(value);
    },
    look: (x, y) => {
      // Nowhere to look from (a box with no size): not a gaze.
      if (!(Number.isFinite(x) && Number.isFinite(y))) {
        return;
      }
      m.faceX = clamp(x, -1, 1);
      m.faceY = clamp(y, -1, 1);
      m.lastLook = m.clock;
    },
    gaze: (point) => {
      m.held =
        point === null ||
        !(Number.isFinite(point.x) && Number.isFinite(point.y))
          ? null
          : { x: clamp(point.x, -1, 1), y: clamp(point.y, -1, 1) };
    },
    step: (dt, calm) => {
      m.calm = calm;
      m.clock += dt;
      const delta = dt * preset.speed * 0.01;
      // An answer still running finishes at once in a still.
      m.turnAge = calm ? kitTurn : m.turnAge + delta * (kitTurn / m.answer);
      if (calm) {
        m.celebrate = -10;
      }
      m.attentionAge += delta;
      stepSplit(m, delta);
      m.animationTime += delta;
      m.phase += delta;
      if (m.mode === "complete" || m.state.complete > 0.001) {
        m.doneAge = calm
          ? Math.max(m.doneAge, 2)
          : m.doneAge + delta * (kitDone / m.answer);
      }
      const t = calm ? 0 : m.animationTime;
      stepPose(m, dt, t);
      stepRest(m, delta);
      const frame = frameOf(m, t);
      return { rig: pose(t, frame), frame, t };
    },
  };
};

/** The eyes' colour, as channels. */
export const ink: Rgb = rgbOf(preset.eyeColor);
