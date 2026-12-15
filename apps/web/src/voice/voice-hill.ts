// The voice's hill: the sound a dictation or a spoken conversation is heard with, drawn on one
// canvas as a soft wave of light rising from the card's foot, in the person's accent, as the
// smooth working light along the card's top is. Grasp's own drawing, given to Damsko's PromptInput
// as `voiceField` (loadVoiceHill), so it is fetched when a voice first starts, never with the
// prompt input itself. It stands in the place of Damsko's field (prompt-input-voice-field.ts),
// whose way from raw sound to drawn level it keeps.
//
// At rest it is a fine line along the foot. While a voice is heard two waves rise from the line,
// one in front of a taller, fainter one, tallest near the middle, their humps drifting so they
// never stand the same way twice. Each is one unbroken curve, lightest at its top and fading out
// toward its ends. The other voice's is fainter than the person's. Unheard it is low, muted it is
// the line alone, and while what was said is written down it draws in to its middle.
//
// Values are read from the host's sampler at each frame and never pass through React. With reduced
// motion it holds still and steps with the level four times a second.
import type {
  VoiceField,
  VoiceFieldMode,
  VoiceFieldOptions,
} from "@grasp-os/ui/components/prompt-input-voice-field";
import { shaper } from "@grasp-os/ui/components/prompt-input-voice-motion";
import { colors } from "@grasp-os/ui/lib/tokens.stylex";

/** How far apart the points the curve runs through stand, in pixels. */
const PITCH = 6;
/** The line at the foot, at rest and under the waves. */
const LINE = 1.5;
/** The room over the tallest wave, so its glow is never cut. */
const HEADROOM = 4;
/** The glow round the waves. */
const GLOW = 8;
/** A point follows a rise in about this long, and a fall in about this long, in seconds. */
const RISE = 0.05;
const FALL = 0.24;
/** The waves, back to front: how strong, how tall, and which humps and how fast they drift. */
const WAVES = [
  { strength: 0.32, tall: 1, seed: 1, pace: -0.5 },
  { strength: 0.85, tall: 0.78, seed: 5, pace: 0.6 },
] as const;
/** The other voice's light, beside the person's. */
const QUIET = 0.55;
/** How much of the voice reaches the hill, and how wide it stands, by what it is doing. */
const VOICE: Record<VoiceFieldMode, number> = {
  listening: 1,
  speaking: 1,
  unheard: 0.35,
  muted: 0,
  thinking: 0.3,
};
const REACH: Record<VoiceFieldMode, number> = {
  listening: 1,
  speaking: 1,
  unheard: 1,
  muted: 1,
  thinking: 0.25,
};

/** A number from 0 to 1 that is always the same for the same two numbers. */
const hash = (a: number, b: number): number => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43_758.5453;
  return s - Math.floor(s);
};

/** Smooth noise along a line, 0 to 1: the hill's drifting humps. */
const drift = (x: number, seed: number): number => {
  const whole = Math.floor(x);
  const part = x - whole;
  const eased = part * part * (3 - 2 * part);
  return hash(whole, seed) * (1 - eased) + hash(whole + 1, seed) * eased;
};

const clamp = (value: number): number => Math.min(1, Math.max(0, value));

/**
 * The light's colour here: the accent, on a dark ground its focus ring (the same hue, lifted), as
 * Chat's backdrops take it (chat/backdrop/washes.ts). Read through a property of the canvas's own
 * that draws nothing, so the browser resolves the theme, the accent and light or dark. In forced
 * colours it is the canvas's own colour, the system's text.
 */
const lightOf = (canvas: HTMLCanvasElement): string => {
  canvas.style.caretColor = `light-dark(${colors.primary}, ${colors.ring})`;
  const { caretColor, color } = getComputedStyle(canvas);
  return matchMedia("(forced-colors: active)").matches ? color : caretColor;
};

/** The hill, started on the voice's canvas. */
export const startVoiceHill = (
  canvas: HTMLCanvasElement,
  options: VoiceFieldOptions
): VoiceField => {
  const context = canvas.getContext("2d");
  const shape = shaper();
  let mode: VoiceFieldMode = "listening";
  let light = lightOf(canvas);
  // Each wave's points along the foot, as a share of the height.
  let points = WAVES.map(() => new Float32Array(0));
  let width = 0;
  let height = 0;
  let frame = 0;
  let timer = 0;
  let running = false;
  let last = 0;
  // Smoothed: how much of the voice reaches it, and how wide it stands.
  let voice = 1;
  let reach = 1;

  const fit = () => {
    const box = canvas.getBoundingClientRect();
    const ratio = Math.min(3, window.devicePixelRatio || 1);
    ({ width, height } = box);
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    context?.setTransform(ratio, 0, 0, ratio, 0, 0);
    // One point past the end, so the curve always reaches it.
    const count = Math.ceil(width / PITCH) + 1;
    if (points.some(({ length }) => length !== count)) {
      points = WAVES.map(() => new Float32Array(count));
    }
  };

  /** The waves' points, each on its way to where the sound puts it. */
  const rise = (level: number, seconds: number, dt: number) => {
    const middle = width / 2;
    for (const [index, wave] of WAVES.entries()) {
      const heights = points[index] ?? new Float32Array(0);
      for (let point = 0; point < heights.length; point += 1) {
        const x = point * PITCH;
        const away = middle === 0 ? 0 : Math.abs(x - middle) / (middle * reach);
        // Tallest in the middle, down to the line at the ends.
        const hill = away >= 1 ? 0 : (1 - away * away) ** 1.6;
        // Two drifts, one broad and slow and one half as long: the humps wander, the curve stays smooth.
        const humps =
          0.7 * drift(x * 0.018 + seconds * wave.pace, wave.seed) +
          0.3 * drift(x * 0.036 - seconds * wave.pace * 1.6, wave.seed + 1);
        const to =
          clamp(level * 2.2) ** 0.7 * hill * wave.tall * (0.2 + 1.05 * humps);
        const was = heights[point] ?? 0;
        const pull = 1 - Math.exp(-dt / (to > was ? RISE : FALL));
        heights[point] = was + (clamp(to) - was) * pull;
      }
    }
  };

  /** One wave, filled from its curve down to the foot. */
  const fillWave = (on: CanvasRenderingContext2D, heights: Float32Array) => {
    const room = height - LINE - HEADROOM;
    const yOf = (point: number): number =>
      height - LINE - (heights[point] ?? 0) * room;
    on.beginPath();
    on.moveTo(0, height);
    on.lineTo(0, yOf(0));
    // Through the middles of the points' spans, each point the curve's pull: no corner anywhere.
    for (let point = 0; point < heights.length - 1; point += 1) {
      on.quadraticCurveTo(
        point * PITCH,
        yOf(point),
        (point + 0.5) * PITCH,
        (yOf(point) + yOf(point + 1)) / 2
      );
    }
    on.lineTo(width, yOf(heights.length - 1));
    on.lineTo(width, height);
    on.closePath();
    on.fill();
  };

  /** Keeps what is drawn only as strongly as `stops` say along a line from one corner to another. */
  const fade = (
    on: CanvasRenderingContext2D,
    line: CanvasGradient,
    stops: readonly (readonly [at: number, strength: number])[]
  ) => {
    for (const [at, strength] of stops) {
      line.addColorStop(at, `rgb(0 0 0 / ${strength})`);
    }
    on.globalCompositeOperation = "destination-in";
    on.globalAlpha = 1;
    on.shadowBlur = 0;
    on.fillStyle = line;
    on.fillRect(0, 0, width, height);
    on.globalCompositeOperation = "source-over";
  };

  const paint = () => {
    if (context === null) {
      return;
    }
    context.clearRect(0, 0, width, height);
    context.fillStyle = light;
    context.shadowColor = light;
    context.shadowBlur = GLOW;
    const strength = mode === "speaking" ? QUIET : 1;
    for (const [index, wave] of WAVES.entries()) {
      context.globalAlpha = wave.strength * strength;
      fillWave(context, points[index] ?? new Float32Array(0));
    }
    // Lightest at the top, and out toward the ends.
    fade(context, context.createLinearGradient(0, 0, 0, height), [
      [0, 0.45],
      [1, 1],
    ]);
    fade(context, context.createLinearGradient(0, 0, width, 0), [
      [0, 0],
      [0.18, 1],
      [0.82, 1],
      [1, 0],
    ]);
  };

  const step = (now: number, dt: number, seconds: number) => {
    const ease = 1 - Math.exp(-dt / 0.18);
    voice += (VOICE[mode] - voice) * ease;
    reach += (REACH[mode] - reach) * ease;
    const { level } = shape.step(
      mode === "muted" ? undefined : options.sample(),
      dt
    );
    options.onLevel?.(level * voice);
    // A breath at rest, so a silent room is still a living line.
    rise(Math.max(level, mode === "muted" ? 0 : 0.03) * voice, seconds, dt);
    paint();
    last = now;
  };

  const loop = (now: number) => {
    if (!running) {
      return;
    }
    step(
      now,
      last === 0 ? 0.016 : Math.min(0.1, (now - last) / 1000),
      now / 1000
    );
    frame = requestAnimationFrame(loop);
  };
  /** Reduced motion: it holds still, and steps with the level four times a second. */
  const stillTick = () => {
    step(performance.now(), 1, 0);
  };

  const run = (on: boolean) => {
    if (on === running) {
      return;
    }
    running = on;
    cancelAnimationFrame(frame);
    clearInterval(timer);
    last = 0;
    if (!on) {
      return;
    }
    if (options.still) {
      stillTick();
      timer = window.setInterval(stillTick, 250);
    } else {
      frame = requestAnimationFrame(loop);
    }
  };

  const recolour = () => {
    light = lightOf(canvas);
  };
  const themeWatch = new MutationObserver(recolour);
  themeWatch.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [
      "data-theme",
      "data-accent",
      "data-mode",
      "class",
      "style",
    ],
  });
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  scheme.addEventListener("change", recolour);
  const forced = matchMedia("(forced-colors: active)");
  forced.addEventListener("change", recolour);
  // Sizing the canvas clears it: drawn again at once, so no frame is bare.
  const resized = new ResizeObserver(() => {
    fit();
    if (running) {
      paint();
    }
  });
  resized.observe(canvas);
  fit();

  return {
    mode: (next) => {
      mode = next;
      // Muted is still at once: the voice drops out within the frame.
      if (next === "muted") {
        shape.reset();
        voice = 0;
      }
    },
    run,
    stop: () => {
      run(false);
      themeWatch.disconnect();
      scheme.removeEventListener("change", recolour);
      forced.removeEventListener("change", recolour);
      resized.disconnect();
    },
  };
};
