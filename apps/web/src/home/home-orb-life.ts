import { clamp, mix } from "../agents/orb/engine.ts";

// Living eye & posture choreography for the settled Home shutter Orb.
//
// Driven strictly by monotonic elapsed seconds (no wall-clock calls and no
// Math.random) so animation is 100% deterministic in tests and resumes cleanly
// after a hidden tab without time jumps.

/** Settled resting gaze matching the final pose of `walkPose` at `WALK_END_MS`. */
export const REST_GAZE_X = -0.22;
export const REST_GAZE_Y = -0.1;

/** Seconds without pointer motion before gaze relaxes into curious idle glances. */
export const POINTER_HOLD_S = 3.2;

const PHI = 0.6180339887498949;
const SINGLE_BLINK_S = 0.16;
const DOUBLE_PULSE_S = 0.15;
const DOUBLE_GAP_S = 0.11;
const DOUBLE_BLINK_S = DOUBLE_PULSE_S * 2 + DOUBLE_GAP_S;

const fract = (value: number): number => value - Math.floor(value);

const damp = (
  current: number,
  target: number,
  rate: number,
  dt: number
): number => mix(current, target, 1 - Math.exp(-rate * dt));

/** Deterministic inter-blink interval in `[3.2, 5.5)` seconds via golden-ratio sequence. */
export const blinkInterval = (index: number): number =>
  3.2 + 2.3 * fract((index + 1) * PHI + 0.62);

/** About 1 in 5 blinks is a double-blink (starting on the 4th blink after settling). */
export const isDoubleBlink = (index: number): boolean => index % 5 === 3;

const singleBlinkPulse = (elapsed: number, duration: number): number => {
  if (elapsed <= 0 || elapsed >= duration) {
    return 0;
  }
  // Quick eyelid drop (~38% of duration) followed by a softer opening.
  const closeEnd = duration * 0.38;
  if (elapsed < closeEnd) {
    return Math.sin((Math.PI * 0.5 * elapsed) / closeEnd) ** 1.35;
  }
  const openU = (elapsed - closeEnd) / (duration - closeEnd);
  return Math.cos(Math.PI * 0.5 * openU) ** 1.55;
};

/** Eyelid closure `[0, 1]` at `elapsed` seconds after a blink starts. */
export const blinkEnvelope = (
  elapsed: number,
  doubleBlink: boolean
): number => {
  if (elapsed <= 0) {
    return 0;
  }
  if (!doubleBlink) {
    return singleBlinkPulse(elapsed, SINGLE_BLINK_S);
  }
  if (elapsed < DOUBLE_PULSE_S) {
    return singleBlinkPulse(elapsed, DOUBLE_PULSE_S);
  }
  const secondStart = DOUBLE_PULSE_S + DOUBLE_GAP_S;
  if (elapsed < secondStart) {
    return 0;
  }
  return 0.94 * singleBlinkPulse(elapsed - secondStart, DOUBLE_PULSE_S);
};

interface GlanceBeat {
  readonly hold: number;
  readonly x: number;
  readonly y: number;
  readonly tilt: number;
  readonly asym: number;
  readonly rest: boolean;
}

const GLANCE_BEATS: readonly GlanceBeat[] = [
  // Rest softly toward the person right after landing.
  { hold: 2.5, x: REST_GAZE_X, y: REST_GAZE_Y, tilt: 0, asym: 0, rest: true },
  // Curious peek up toward its own speech bubble above-left.
  { hold: 2.3, x: -0.34, y: 0.78, tilt: -1.7, asym: 0.065, rest: false },
  // Return calmly toward the person.
  { hold: 2.8, x: -0.2, y: -0.06, tilt: 0, asym: 0, rest: true },
  // Glance left across the shutter and sidebar.
  { hold: 2.5, x: -0.84, y: 0.1, tilt: -1.4, asym: 0.05, rest: false },
  // Soft resting pose.
  { hold: 3.1, x: REST_GAZE_X, y: REST_GAZE_Y, tilt: 0, asym: 0, rest: true },
  // Brief thoughtful glance up-right.
  { hold: 2.1, x: 0.48, y: 0.26, tilt: 1.5, asym: -0.05, rest: false },
  // Calm resting pose.
  { hold: 2.7, x: -0.24, y: -0.06, tilt: 0, asym: 0, rest: true },
  // Quick curious peek down-left toward the rail.
  { hold: 1.9, x: -0.56, y: -0.44, tilt: -0.9, asym: 0.035, rest: false },
];

const GLANCE_CYCLE_S = GLANCE_BEATS.reduce((sum, beat) => sum + beat.hold, 0);

/** Curious idle gaze target at monotonic idle time `clock` seconds. */
export const idleGlanceAt = (
  clock: number
): { x: number; y: number; tilt: number; asym: number } => {
  const safeClock = Math.max(0, clock);
  const cycle = Math.floor(safeClock / GLANCE_CYCLE_S);
  let into = safeClock - cycle * GLANCE_CYCLE_S;
  for (let index = 0; index < GLANCE_BEATS.length; index += 1) {
    const beat = GLANCE_BEATS[index];
    if (
      beat !== undefined &&
      (into < beat.hold || index === GLANCE_BEATS.length - 1)
    ) {
      if (beat.rest) {
        return { x: beat.x, y: beat.y, tilt: beat.tilt, asym: beat.asym };
      }
      // Subtle per-cycle golden-ratio micro-offset keeps glances organic.
      const jitterX = (fract(cycle * PHI + index * 0.31) - 0.5) * 0.09;
      const jitterY = (fract(cycle * PHI * 1.37 + index * 0.47) - 0.5) * 0.07;
      return {
        x: clamp(beat.x + jitterX, -0.92, 0.85),
        y: clamp(beat.y + jitterY, -0.82, 0.88),
        tilt: beat.tilt,
        asym: beat.asym,
      };
    }
    into -= beat?.hold ?? 0;
  }
  return { x: REST_GAZE_X, y: REST_GAZE_Y, tilt: 0, asym: 0 };
};

export interface PointerGazeSample {
  readonly x: number;
  readonly y: number;
  readonly near: number;
  readonly direct: boolean;
}

/**
 * Maps a viewport pointer position relative to the Orb's center `(orbX, orbY)`
 * and shutter scale `scale` into soft-clamped gaze `(-1, 1)` and proximity.
 */
export const pointerToOrbGaze = (
  clientX: number,
  clientY: number,
  orbX: number,
  orbY: number,
  scale: number
): PointerGazeSample => {
  const k = Math.max(0.5, scale);
  const dx = clientX - orbX;
  const dy = orbY - clientY;
  const dist = Math.hypot(dx, dy) / k;
  return {
    x: Math.tanh(dx / (210 * k)),
    y: Math.tanh(dy / (170 * k)),
    near: clamp(1 - (dist - 46) / 96),
    direct: dist <= 50,
  };
};

export interface OrbLifeFrame {
  readonly dx: number;
  readonly dy: number;
  readonly angle: number;
  readonly bodyYOffset: number;
  readonly squish: number;
  readonly blink: number;
  readonly smile: number;
  readonly aperture: number;
  readonly asym: number;
}

export const REST_LIFE_FRAME: OrbLifeFrame = {
  dx: REST_GAZE_X,
  dy: REST_GAZE_Y,
  angle: 0,
  bodyYOffset: 0,
  squish: 0,
  blink: 0,
  smile: 0,
  aperture: 1,
  asym: 0,
};

export interface OrbLifeState {
  clock: number;
  gazeX: number;
  gazeY: number;
  tilt: number;
  asym: number;
  hasPointer: boolean;
  pointerX: number;
  pointerY: number;
  pointerNear: number;
  pointerDirect: boolean;
  buttonHover: boolean;
  lastPointerAt: number;
  pointerWeight: number;
  hoverNear: number;
  hoverDirect: boolean;
  hoverDirectLevel: number;
  blinkIndex: number;
  nextBlinkAt: number;
}

export const createOrbLife = (): OrbLifeState => ({
  clock: 0,
  gazeX: REST_GAZE_X,
  gazeY: REST_GAZE_Y,
  tilt: 0,
  asym: 0,
  hasPointer: false,
  pointerX: REST_GAZE_X,
  pointerY: REST_GAZE_Y,
  pointerNear: 0,
  pointerDirect: false,
  buttonHover: false,
  lastPointerAt: -POINTER_HOLD_S,
  pointerWeight: 0,
  hoverNear: 0,
  hoverDirect: false,
  hoverDirectLevel: 0,
  blinkIndex: 0,
  nextBlinkAt: blinkInterval(0),
});

export const noteOrbPointer = (
  life: OrbLifeState,
  sample: PointerGazeSample
): void => {
  life.hasPointer = true;
  life.pointerX = sample.x;
  life.pointerY = sample.y;
  life.pointerNear = sample.near;
  life.pointerDirect = sample.direct;
  life.lastPointerAt = life.clock;
};

export const clearOrbPointer = (life: OrbLifeState): void => {
  life.pointerNear = 0;
  life.pointerDirect = false;
  life.lastPointerAt = Math.min(
    life.lastPointerAt,
    life.clock - POINTER_HOLD_S
  );
};

export const setOrbButtonHover = (
  life: OrbLifeState,
  hovered: boolean
): void => {
  life.buttonHover = hovered;
};

/**
 * Advances the settled Orb's living eye/posture state by `dt` seconds.
 * Pass `breathTime` (the shared `orbMotion` animation time) to keep vertical
 * rail compensation locked in phase with the engine's 2.15 rad/s breath cycle.
 */
export const stepOrbLife = (
  life: OrbLifeState,
  dt: number,
  quiet: boolean,
  breathTime?: number
): OrbLifeFrame => {
  if (quiet) {
    return REST_LIFE_FRAME;
  }
  const safeDt = clamp(dt, 0, 0.05);
  life.clock += safeDt;

  const pointerFresh =
    life.hasPointer && life.clock - life.lastPointerAt < POINTER_HOLD_S;
  const focusWarm = life.buttonHover && !pointerFresh;
  const targetWeight = pointerFresh || focusWarm ? 1 : 0;
  const weightRate = pointerFresh || focusWarm ? 8.5 : 1.7;
  life.pointerWeight = damp(
    life.pointerWeight,
    targetWeight,
    weightRate,
    safeDt
  );

  const idle = idleGlanceAt(life.clock);
  const focusX = focusWarm ? -0.18 : life.pointerX;
  const focusY = focusWarm ? 0.14 : life.pointerY;
  const targetX = mix(idle.x, focusX, life.pointerWeight);
  const targetY = mix(idle.y, focusY, life.pointerWeight);
  const gazeRate = mix(8.5, 13.5, life.pointerWeight);
  life.gazeX = damp(life.gazeX, targetX, gazeRate, safeDt);
  life.gazeY = damp(life.gazeY, targetY, gazeRate, safeDt);

  const pointerTilt = clamp(focusX * 2.2, -2.4, 2.4);
  const targetTilt = mix(idle.tilt, pointerTilt, life.pointerWeight);
  life.tilt = damp(life.tilt, targetTilt, 6.5, safeDt);

  const pointerAsym = clamp(-focusX * 0.04, -0.045, 0.045);
  const targetAsym = mix(idle.asym, pointerAsym, life.pointerWeight);
  life.asym = damp(life.asym, targetAsym, 7, safeDt);

  const targetNear = life.buttonHover ? 1 : life.pointerNear;
  const targetDirect = life.buttonHover || life.pointerDirect ? 1 : 0;
  life.hoverNear = damp(life.hoverNear, targetNear, 9, safeDt);
  life.hoverDirect = targetDirect > 0;
  life.hoverDirectLevel = damp(life.hoverDirectLevel, targetDirect, 9, safeDt);

  let doubleNow = isDoubleBlink(life.blinkIndex);
  let blinkSpan = doubleNow ? DOUBLE_BLINK_S : SINGLE_BLINK_S;
  while (life.clock >= life.nextBlinkAt + blinkSpan) {
    life.blinkIndex += 1;
    life.nextBlinkAt += blinkSpan + blinkInterval(life.blinkIndex);
    doubleNow = isDoubleBlink(life.blinkIndex);
    blinkSpan = doubleNow ? DOUBLE_BLINK_S : SINGLE_BLINK_S;
  }
  const blink = blinkEnvelope(life.clock - life.nextBlinkAt, doubleNow);

  // Sync subtle vertical rail settle with orbMotion's 2.15 rad/s breathing cycle
  // (~0.9% vertical stretch in engine.ts) so the base stays softly planted.
  const breath = Math.sin((breathTime ?? life.clock) * 2.15);
  const bodyYOffset = -0.35 * breath - 0.65 * life.hoverDirectLevel;
  const squish = -0.012 * life.hoverDirectLevel;
  const aperture =
    1 + 0.055 * life.hoverNear * (1 - 0.65 * life.hoverDirectLevel);
  const smile = 0.17 * life.hoverDirectLevel;

  return {
    dx: clamp(life.gazeX, -1, 1),
    dy: clamp(life.gazeY, -1, 1),
    angle: life.tilt,
    bodyYOffset,
    squish,
    blink,
    smile,
    aperture,
    asym: life.asym,
  };
};
