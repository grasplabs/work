// Where the browser has no WebGL2: a still of him, drawn with what every canvas can. The same outline and the same lights, from
// the same build, only without the depth. It does not move.
import { unit } from "./film/math.js";
import { formOf } from "./film/shapes.js";

/** Where on him his second colour lies: [from which height, to which, from where across], as shares of him. What runs round him in curves is left out here. */
const LIES = { halves: [-1, 9, 0], dipped: [-1, 0.4, -9], hood: [0.68, 9, -9], jumper: [0.3, 0.78, -9], tips: [-1, 0.14, -9], head: [-1, 9, -9] };

/** Draws him on `c`, whose units are his own: his feet at nought, and up is up. whole: false for only his head. */
function draw(c, { build, surface, skull }, { whole = true, lids = 1, soft = 0 } = {}) {
  const { seat, arms, lights, headLights, crown = [], eyes = {}, two } = build;
  const [w, h] = skull.half;
  const middle = seat[1] + h;
  /** A shape with lights in it: the deepest colour all over, and the others where they hang. Over it, where it lies, his second colour. */
  const lit = (shape, list, place, wide, second) => {
    c.save();
    c.beginPath();
    shape();
    c.shadowColor = c.fillStyle = list[3][5];
    c.shadowBlur = soft;
    c.fill();
    c.clip();
    c.shadowBlur = 0;
    shine(list, place, wide);
    const lies = second && LIES[two.how];
    if (second && two.how === "belly") {
      c.beginPath();
      c.ellipse(0, surface.height * 0.4, surface.wide * 0.5, surface.height * 0.27, 0, 0, 7);
      c.clip();
    } else if (lies) {
      c.beginPath();
      c.rect(lies[2], lies[0] * surface.height, 9 - lies[2], (lies[1] - lies[0]) * surface.height);
      c.clip();
    }
    if (lies || (second && two.how === "belly")) {
      c.fillStyle = second[3][5];
      c.fillRect(-9, -9, 18, 18);
      shine(second, place, wide);
    }
    c.restore();
  };
  const shine = (list, place, wide) => {
    for (const l of list) {
      const [x, y] = place(l);
      const g = c.createRadialGradient(x, y, 0, x, y, l[3] * wide);
      g.addColorStop(0, l[5]);
      g.addColorStop(1, `${l[5]}00`);
      c.fillStyle = g;
      c.fillRect(-9, -9, 18, 18);
    }
  };
  // An outline goes up on one side of him and down on the other.
  const round = (s, up) => {
    for (let i = 0; i <= 160; i++) {
      const [x, y] = i <= 80 ? s.at(0.25, i / 80) : s.at(0.75, 2 - i / 80);
      c.lineTo(seat[0] * Number(up > 0) + x, up + y);
    }
    c.closePath();
  };
  if (whole) {
    lit(() => {
      round(surface, 0);
      // His arms, as beads on a line from his shoulders to his wrists.
      const [sx, sy] = arms.shoulder;
      const [ax, ay] = arms.at ?? [sx + 0.35, sy - 0.95];
      for (const side of [-1, 1]) for (let i = 0; i <= 24; i++) {
        const t = i / 24;
        const r = arms.thick[0] + (arms.thick.at(-1) - arms.thick[0]) * t;
        const x = side * (sx + (ax - sx) * (1 - (1 - t) ** 2.4));
        const y = sy + (ay - 0.16 * arms.hand - sy) * t;
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, 7);
      }
    }, lights, (l) => l, 2.3, two?.how === "head" ? null : two?.lights);
  }
  c.lineCap = "round";
  const tips = [];
  crown.forEach(({ kind, at, to, bend = [0, 0, 0], long, wide, light, on, low = 0 }, i) => {
    const way = unit(to);
    const foot = tips[on]?.map((v, k) => v - way[k] * low * long) ?? [at[0] * w, middle + at[1] * h];
    const p = (s) => [0, 1].map((k) => foot[k] + (way[k] + bend[k] * s) * s * long);
    tips[i] = p(1);
    if (kind === "orb") {
      c.fillStyle = light;
      c.beginPath();
      c.arc(...p(0.5), wide, 0, 7);
      c.fill();
      return;
    }
    c.strokeStyle = light;
    c.lineWidth = wide * 1.3;
    c.beginPath();
    c.moveTo(...p(0));
    c.quadraticCurveTo(...p(0.5), ...p(0.88));
    c.stroke();
  });
  lit(() => round(skull, middle), headLights, (l) => [l[0] * w, middle + l[1] * h], 2.1 * w, two?.headLights);
  c.fillStyle = "#fff";
  for (const side of [-1, 1]) {
    const e = eyes.size ?? 1;
    c.beginPath();
    c.ellipse(Math.sin(side * (eyes.apart ?? 0.5)) * w, middle + (eyes.y ?? 0) * h, 0.146 * e * w, 0.198 * e * h * Math.max(0.08, lids), 0, 0, 7);
    c.fill();
  }
}

/** view: how much of the stage the picture is high. ground: how far down his feet are. draw(side): at that size on the page. */
export function plain(canvas, name, { view, ground }) {
  const form = formOf(name);
  const { hover = 0, size = 1 } = form.build;
  return {
    draw(side) {
      const px = Math.round(side * Math.max(2, devicePixelRatio || 1));
      if (!px) return;
      canvas.width = canvas.height = px;
      const c = canvas.getContext("2d");
      const k = px / view;
      c.setTransform(k * size, 0, 0, -k * size, px / 2, px * ground - hover * k);
      draw(c, form, { soft: px * 0.05 });
    },
  };
}

/** Only his head, `size` of the page's pixels large in the middle of a canvas `wide` times that. */
export function plainHead(canvas, name, size, { wide, lids }) {
  const form = formOf(name);
  const [w, h] = form.skull.half;
  const px = Math.round(size * wide * Math.min(3, devicePixelRatio || 1));
  canvas.width = canvas.height = px;
  const c = canvas.getContext("2d");
  const k = px / wide / (2 * Math.sqrt(w * h));
  c.setTransform(k, 0, 0, -k, px / 2, px / 2 + (form.build.seat[1] + h) * k);
  draw(c, form, { whole: false, lids, soft: px * 0.02 });
}

/** Several of them in one picture, those behind first: { name, at: where his feet are, unit: how many pixels one unit of the stage is, turn, sleeps, whole: false for only his head }. */
export function plainOnes(canvas, them, width, height) {
  canvas.width = width;
  canvas.height = height;
  const c = canvas.getContext("2d");
  for (const { name, at: [x, y], unit: k, turn, sleeps, whole } of them) {
    const form = formOf(name);
    const { size = 1 } = form.build;
    const [n, m] = [Math.sin(turn) * k * size, Math.cos(turn) * k * size];
    c.setTransform(m, n, n, -m, x, y);
    draw(c, form, { soft: 0.12 * k, lids: sleeps ? 0 : 1, whole });
  }
}
