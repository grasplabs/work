import { durations } from "@grasp-os/ui/lib/tokens.values";
import { nothing } from "@grasp-os/ui/lib/utils";

import {
  clamp,
  ease,
  mix,
  orbMotion,
  orbParts,
  pose,
  rgbOf,
} from "../../agents/orb/engine.ts";
import { orbColours, stephensPalette } from "../../agents/orb/palette.ts";
import { createOrbStamp } from "../../agents/orb/stage.ts";
import type { OrbStamp } from "../../agents/orb/stage.ts";

const evergreen = rgbOf(orbColours[stephensPalette]);
const resting = orbMotion(0).step(0, true).frame;
const landing = 1400;
const settled = 2100;
const arc = (u: number) => 4 * u * (1 - u);

interface Expression {
  blink: number;
  perk: number;
  lookX: number;
  lookY: number;
}

// The canvas ends on the card's top edge. A negative lift hides him
// behind the paper, and a zero lift plants his feet even during a squash.
const paint = (
  ctx: CanvasRenderingContext2D,
  stamp: OrbStamp,
  t: number,
  { blink, perk, lookX, lookY }: Expression
) => {
  const pulse = (start: number, peak: number, end: number) =>
    ease(start, peak, t) - ease(peak, end, t);

  // Peek, hold the reader's gaze, then duck a little to push off.
  const peek = ease(100, 350, t);
  const duck = pulse(405, 500, 575);
  const first = clamp((t - 500) / 280);
  const hello = pulse(785, 900, 1040);
  const crouch = pulse(995, 1090, 1150);
  const second = clamp((t - 1090) / (landing - 1090));
  const squash =
    0.16 * pulse(780, 835, 920) + 0.13 * pulse(landing, 1460, 1550);
  const spring = 0.06 * pulse(835, 920, 1000) + 0.04 * pulse(1460, 1550, 1640);
  const stretch =
    1 +
    0.09 * (arc(first) + arc(second)) -
    squash +
    spring -
    0.11 * crouch +
    0.045 * perk;
  const x = 56 - 6 * peek - 19 * first + 59 * second;
  const lift =
    mix(-38 + 24 * peek - 5 * duck, 0, first) +
    28 * arc(first) +
    26 * arc(second);
  const tilt =
    -0.29 * (peek - first) + 0.14 * hello + 0.2 * arc(second) - 0.1 * perk;

  // Lead the second hop with his eyes. Follow the line as he says it,
  // then hand his gaze back to the reader.
  const cloud = ease(1370, 1600, t) - ease(1850, settled, t);
  const idle = ease(1850, settled, t);
  const frame = {
    ...resting,
    blink,
    lookX: idle * lookX,
    lookY: idle * lookY,
    yaw:
      0.17 - 0.26 * (1 - peek) + 0.32 * pulse(960, 1100, 1370) - 0.57 * cloud,
    pitch:
      0.13 +
      0.28 * pulse(790, 870, 980) +
      0.29 * pulse(1190, 1410, 1570) -
      0.09 * perk,
  };
  const rig = pose(0, frame);
  rig.gesture.smile = Math.max(hello, 0.38 * perk);
  rig.gesture.eye += 0.12 * (peek - first) + 0.1 * perk;
  const body = orbParts(rig, frame, 0, evergreen);
  ctx.clearRect(0, 0, 112, 68);
  ctx.save();
  ctx.translate(x, 68 - lift - 18 * stretch);
  ctx.rotate(tilt);
  ctx.scale(1 / Math.sqrt(stretch), stretch);
  // Retain the antialiased edge of the 36px sphere without the stage floor.
  ctx.beginPath();
  ctx.arc(0, 0, 18.6, 0, 2 * Math.PI);
  ctx.clip();
  stamp.paint(body, 36, 108, ctx, -27, -27, 54, 54);
  ctx.restore();
};

/** One performance per opening. After the last word the canvas sleeps
 * between blinks, waking for a look or a hover anywhere on the button. */
export const perform = (
  canvas: HTMLCanvasElement,
  button: HTMLButtonElement | null,
  still: boolean,
  words: number,
  say: (count: number) => void
) => {
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    say(words);
    return nothing;
  }
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  const stamp = createOrbStamp();
  const face = { blink: 0, perk: 0, lookX: 0, lookY: 0 };
  if (still || typeof requestAnimationFrame !== "function") {
    paint(ctx, stamp, settled, face);
    say(words);
    return stamp.dispose;
  }

  const start = performance.now();
  let until = start + settled;
  let previous = start;
  let frame = 0;
  let blinkAt = -durations.mark;
  let hovering = false;
  let spoken = 0;
  say(0);
  let x = 0;
  let y = 0;
  const step = (now: number) => {
    const t = now - start;
    const follow = 1 - Math.exp(-Math.max(0, now - previous) / 55);
    previous = now;
    face.lookX = mix(face.lookX, x, follow);
    face.lookY = mix(face.lookY, y, follow);
    face.perk = mix(
      face.perk,
      Number(hovering) * ease(landing, 1600, t),
      follow
    );
    face.blink =
      Math.sin(Math.PI * clamp((now - blinkAt) / durations.mark)) ** 2;
    paint(ctx, stamp, t, face);

    const count = Math.ceil(words * clamp((t - landing) / 600));
    if (count !== spoken) {
      spoken = count;
      say(count);
    }
    frame = now < until ? requestAnimationFrame(step) : 0;
  };
  const wake = () => {
    const now = performance.now();
    until = Math.max(until, now + durations.open);
    if (!frame) {
      previous = now;
      frame = requestAnimationFrame(step);
    }
  };
  const track = (event: PointerEvent) => {
    if (event.pointerType === "touch") {
      return;
    }
    const box = canvas.getBoundingClientRect();
    x = clamp((event.clientX - box.right + 22) / 240, -1, 1);
    y = clamp((box.bottom - 18 - event.clientY) / 180, -1, 1);
    wake();
  };
  const hover = (event: PointerEvent) => {
    hovering = event.type === "pointerenter" && event.pointerType !== "touch";
    wake();
  };
  const timer = window.setInterval(() => {
    blinkAt = performance.now();
    wake();
  }, 4200);
  window.addEventListener("pointermove", track, { passive: true });
  button?.addEventListener("pointerenter", hover);
  button?.addEventListener("pointerleave", hover);
  wake();
  return () => {
    window.removeEventListener("pointermove", track);
    button?.removeEventListener("pointerenter", hover);
    button?.removeEventListener("pointerleave", hover);
    cancelAnimationFrame(frame);
    window.clearInterval(timer);
    stamp.dispose();
  };
};
