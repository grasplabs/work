import { clamp, ease, mix, orbParts } from "../agents/orb/engine.ts";
import type { Frame, Rig } from "../agents/orb/engine.ts";
import openUrl from "./letter-open.webp";
import tumbleUrl from "./letter-tumble.webp";
import type { Pose } from "./stephen-moves.ts";

// Only a moving welcome requests the two Blender sheets. During the take
// the answer box stays hidden until the letter unfolds in its place.
const decode = async (image: HTMLImageElement) => {
  try {
    await image.decode?.();
  } catch {
    // An unavailable sheet skips the take below.
  }
};
const sheet = (url: string) => {
  const image = new Image();
  image.src = url;
  // Decode during the greeting, before the first frame needs the sheet.
  void decode(image);
  return image;
};
export const prepareLetter = () => ({
  tumble: sheet(tumbleUrl),
  open: sheet(openUrl),
});
type Sheets = ReturnType<typeof prepareLetter>;
interface Point {
  x: number;
  y: number;
}

/** The seam turns with his shell. Project the same point as the renderer, then
 * apply the actor's squash and lean around the point where his feet touch. */
export const pocketAt = (
  pose: Pose,
  rig: Rig,
  frame: Frame,
  time: number
): Point => {
  const { parts, sx, sy } = orbParts(rig, frame, time, [54, 189, 127], false);
  const m = parts[0]?.rotation;
  const axis = (i: number) =>
    0.6 * (m?.[i] ?? 0) - 0.52 * (m?.[i + 1] ?? 0) + 0.6 * (m?.[i + 2] ?? 0);
  const r = pose.size * 0.345;
  const dx = (axis(0) * sx * r) / Math.sqrt(pose.stretch);
  const dy = -(1 + (rig.lift + axis(3)) * sy) * r * pose.stretch;
  const a = (pose.lean * Math.PI) / 180;
  return {
    x: pose.x + dx * Math.cos(a) - dy * Math.sin(a),
    y: pose.ground - pose.lift + dx * Math.sin(a) + dy * Math.cos(a),
  };
};

// Measured from the first reach. The letter sticks, gives, turns twice in
// flight, lands on its fold, then opens right leaf first, left leaf second.
const release = 740;
const land = release + 720;
const unfold = land + 190;
const reveal = unfold + 880;
const angle = -Math.PI / 6;
const pullAt = (ms: number) => {
  if (ms < 480) {
    return 0.42 * ease(280, 480, ms);
  }
  if (ms < 590) {
    return 0.42 - 0.04 * Math.sin((Math.PI * (ms - 480)) / 110);
  }
  const p = clamp((ms - 590) / 150);
  return mix(0.42, 1, p * p * 0.4 + p * 0.6);
};

export const letterAt = (
  ms: number,
  slit: Point,
  home: Point,
  phone: boolean,
  width: number
) => {
  const k = phone ? 0.34 : 0.44;
  const out = pullAt(ms);
  const away = (out - 0.5) * 107 * k;
  const from = {
    x: slit.x + Math.cos(angle) * away,
    y: slit.y + Math.sin(angle) * away,
  };
  const t = clamp((ms - release) / 720);
  const fall = Math.max(1, home.y - from.y + 46);
  const peak = Math.sqrt(46) / (Math.sqrt(46) + Math.sqrt(fall));
  const x =
    mix(from.x, home.x, t * t) + 2 * t * (1 - t) * Math.min(width * 0.1, 150);
  const bounce = clamp((ms - land) / 190);
  const y =
    t < peak
      ? from.y - 46 * (1 - ((peak - t) / peak) ** 2)
      : from.y -
        46 +
        fall * ((t - peak) / (1 - peak)) ** 2 -
        10 * Math.sin(Math.PI * bounce);
  const leaf = clamp((ms - unfold) / 880);
  return {
    x,
    y,
    out,
    rotation: angle * (1 - ease(0, 0.86, t)),
    scale: mix(k, 1, ease(0.1, 1, t)),
    squash:
      1 - 0.15 * Math.sin(Math.PI * Math.min(1, bounce * 1.6)) * (1 - bounce),
    leaf,
    opening: ms >= land,
    index:
      ms >= land
        ? Math.round(leaf * 39)
        : Math.min(23, Math.round((t * 48) % 24)),
  };
};

const seam = (pen: CanvasRenderingContext2D, open: number) => {
  const half = 25 * Math.min(1, open * 2.4);
  const gap = 8.5 * open;
  pen.beginPath();
  pen.moveTo(-half, 0);
  pen.quadraticCurveTo(0, -gap * 0.5, half, 0);
  pen.quadraticCurveTo(0, gap * 2, -half, 0);
  pen.fillStyle = "#125a3a";
  pen.fill();
  pen.beginPath();
  pen.moveTo(-half, 0);
  pen.quadraticCurveTo(0, gap * 2, half, 0);
  pen.strokeStyle = "rgb(165 235 201 / .75)";
  pen.lineWidth = 1.6;
  pen.stroke();
};

/** One take, owned by the transition from welcome to guide or conversation. */
export const playLetter = (
  canvas: HTMLCanvasElement,
  box: HTMLElement,
  sheets: Sheets,
  animations: Animation[]
) => {
  const pen = canvas.getContext("2d");
  if (
    !pen ||
    box.contains(document.activeElement) ||
    Object.values(sheets).some(
      (image) => image.complete && image.naturalWidth === 0
    )
  ) {
    return null;
  }
  let started: number | undefined;
  let slit: Point | undefined;
  const phone = matchMedia("(width < 40rem)").matches;
  let landing: DOMRect | undefined;
  box.style.visibility = "hidden";
  const finish = () => {
    canvas.style.visibility = "hidden";
    box.style.visibility = "";
  };
  const paint = (elapsed: number, pose: Pose, point: Point | undefined) => {
    // A quick keyboard start can beat the download. Hold the reach, never
    // skip frames to catch up, and restore the controls if a sheet stalls.
    if (started === undefined) {
      const images = Object.values(sheets);
      if (
        images.some((image) => !image.complete) &&
        elapsed < 2500 &&
        box.isConnected
      ) {
        return true;
      }
      if (images.some((image) => !image.complete || !image.naturalWidth)) {
        finish();
        return false;
      }
      started = elapsed;
    }
    const ms = elapsed - started;
    pose.lean =
      -8 * ease(0, 220, ms) -
      2.5 * ease(480, 600, ms) +
      14 * ease(740, 950, ms) -
      3.5 * ease(1460, 1670, ms);
    pose.gaze = ease(0, 190, ms);
    pose.gazeX = 0.8 * (1 - ease(900, 1460, ms));
    pose.gazeY = -0.8;
    pose.excitement = 0.55 * ease(1650, 1840, ms);

    if (!box.isConnected) {
      finish();
      return false;
    }
    // Only measure after the transcript has opened and the stage is at its final width.
    landing ??= box.getBoundingClientRect();
    const home = {
      x: landing.x + landing.width / 2,
      y: landing.y + landing.height / 2,
    };
    if (ms >= reveal) {
      finish();
      const timing = { duration: 300, easing: "cubic-bezier(.22,1,.36,1)" };
      animations.push(
        box.animate(
          [
            { transform: `scaleX(${Math.min(320 / landing.width, 1)})` },
            { transform: "none" },
          ],
          timing
        )
      );
      for (const child of box.children) {
        animations.push(
          child.animate(
            [
              { opacity: 0, transform: "translateY(5px)" },
              { opacity: 1, transform: "none" },
            ],
            { ...timing, delay: 180, fill: "backwards" }
          )
        );
      }
      return false;
    }
    if (ms < release || !slit) {
      slit = point ?? {
        x: pose.x + pose.size * 0.21,
        y: pose.ground - pose.size * 0.16,
      };
    }
    const shot = letterAt(ms, slit, home, phone, innerWidth);
    const { x, y, index, leaf, scale, squash } = shot;
    canvas.style.visibility = "visible";
    canvas.style.transform = `translate(${x - 240}px, ${y - 120}px)`;
    pen.setTransform(2, 0, 0, 2, 480, 240);
    pen.clearRect(-240, -120, 480, 240);
    const open = ease(160, 280, ms) * (1 - ease(release, release + 130, ms));
    if (open > 0) {
      pen.save();
      const pocket = point ?? slit;
      pen.translate(pocket.x - x, pocket.y - y);
      pen.rotate(angle + Math.PI / 2);
      pen.scale(pose.size / 290, pose.size / 290);
      seam(pen, open);
      pen.restore();
    }
    if (shot.out <= 0) {
      return true;
    }
    const ground = 1 - ease(0.6, 1, leaf);
    if (ms >= release) {
      const right = mix(53, 160, ease(0.2, 0.55, leaf));
      const left = mix(53, 160, ease(0.48, 0.82, leaf));
      pen.save();
      pen.translate((right - left) / 2, home.y - y + 24);
      pen.scale((left + right) * 0.575, 6.5);
      const shade = pen.createRadialGradient(0, 0, 0, 0, 0, 1);
      shade.addColorStop(0, "rgb(60 48 30 / .3)");
      shade.addColorStop(1, "transparent");
      pen.globalAlpha =
        0.75 * ground * clamp(1 - Math.abs(home.y - y) / 190) ** 2;
      pen.fillStyle = shade;
      pen.fillRect(-1, -1, 2, 2);
      pen.restore();
    }
    pen.save();
    pen.rotate(shot.rotation);
    const width = mix(1, Math.min(1, landing.width / 320), ease(0, 0.52, leaf));
    pen.scale((width * scale) / Math.sqrt(squash), scale * squash);
    if (shot.out < 1) {
      pen.beginPath();
      pen.rect((0.5 - shot.out) * 107, -120, 480, 240);
      pen.clip();
    }
    pen.shadowColor = `rgb(60 48 30 / ${ground * 0.14})`;
    pen.shadowBlur = 18;
    pen.shadowOffsetY = 10;
    pen.drawImage(
      shot.opening ? sheets.open : sheets.tumble,
      (index % 6) * 960,
      Math.floor(index / 6) * 480,
      960,
      480,
      -240,
      -120,
      480,
      240
    );
    pen.restore();
    return true;
  };
  return { paint, finish };
};
