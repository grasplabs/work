// The soft bodies, painted once per look and kept as pictures.
// Adapted from Visi 0.2.0 (MIT, see LICENSE-visi.txt).
import { bodies } from "./build.js";

const { PI, max, min, round, ceil } = Math;
function grad(c, x, y, u, v, stops) {
  const g = c.createLinearGradient(x, y, u, v);
  for (const [p, color] of stops) {
    g.addColorStop(p, color);
  }
  return g;
}
function light(c, x, y, w, h, color) {
  c.save();
  c.translate(x, y);
  c.scale(w, h);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, color);
  g.addColorStop(
    0.4,
    color.slice(0, 7) +
      round(Number.parseInt(color.slice(7, 9) || "ff", 16) * 0.67)
        .toString(16)
        .padStart(2, "0")
  );
  g.addColorStop(1, `${color.slice(0, 7)}00`);
  c.fillStyle = g;
  c.beginPath();
  c.ellipse(0, 0, 1, 1, 0, 0, PI * 2);
  c.fill();
  c.restore();
}
function paint(c, path, color, width = 0) {
  const line = new Path2D(path);
  if (width) {
    c.lineWidth = width;
    c.strokeStyle = color;
    c.lineCap = c.lineJoin = "round";
    c.stroke(line);
  } else {
    c.fillStyle = color;
    c.fill(line);
  }
}
// A picture w by h round its middle, softened by `blur` and, wider and fainter, by `halo`.
function layer(w, h, draw, blur = 0, halo = 0, s = 1.5) {
  const canvas = () => {
    const m = document.createElement("canvas");
    m.width = ceil(w * s);
    m.height = ceil(h * s);
    return m;
  };
  const raw = canvas();
  const c = raw.getContext("2d");
  c.scale(s, s);
  c.translate(w / 2, h / 2);
  draw(c);
  if (!blur) {
    return raw;
  }
  const soft = canvas();
  const f = soft.getContext("2d");
  for (const [b, opacity] of [
    [halo, 0.62],
    [blur, 1],
  ]) {
    f.globalAlpha = opacity;
    if ("filter" in f) {
      f.filter = `blur(${b * s}px)`;
      f.drawImage(raw, 0, 0);
    } else {
      const t = document.createElement("canvas");
      t.width = max(3, round(w / (b * 1.6)));
      t.height = max(3, round(h / (b * 1.6)));
      const g = t.getContext("2d");
      g.imageSmoothingQuality = "high";
      g.drawImage(raw, 0, 0, t.width, t.height);
      f.drawImage(t, 0, 0, soft.width, soft.height);
    }
  }
  return soft;
}
const low = {
  egg: "M -36 -85 C -60 -63 -77 -10 -67 34 C -55 98 50 99 64 36 C 76 -14 57 -70 36 -85 Q 0 -105 -36 -85Z",
  orb: "M 0 -87 C 117 -87 114 72 0 72 C -114 72 -117 -87 0 -87Z",
  taper: "M -44 -88 C -100 -27 -36 84 0 102 C 36 84 100 -27 44 -88Z",
  bell: "M -44 -86 C -59 -38 -59 -12 -107 47 Q -130 85 -51 67 Q -5 109 50 67 Q 130 85 107 47 C 59 -12 59 -38 44 -86Z",
  puff: "M -59 -84 Q -85 -64 -67 -29 C -148 -8 -106 81 -52 54 Q -10 110 50 54 C 106 81 148 -8 67 -29 Q 85 -64 59 -84Z",
  prism:
    "M -47 -84 L -90 7 Q -95 17 -79 30 L -9 100 Q 0 108 9 100 L 79 30 Q 95 17 90 7 L 47 -84Z",
  tail: "M -47 -85 C -120 10 -24 108 116 93 Q 47 67 62 -8 Q 69 -52 42 -85Z",
};
const spans = { mountain: 162, column: 72, square: 124, longneck: 105 };
const roots = {
  bell: [36, 52],
  puff: [52, 46],
  orb: [62, 44],
  tail: [44, 50],
  taper: [46, 50],
  prism: [50, 50],
};
// The cross sections of the four that stand tall.
function outline(part, height, width) {
  const pts = [];
  for (let i = 0; i <= 96; i++) {
    const k = i / 96;
    pts.push([
      (part.widths[round(511 * (1 - k))] / part.widest) *
        width *
        (1 - max(0, (k - 0.66) / 0.34) ** 2 * 0.67),
      height * (k - 0.5),
    ]);
  }
  return `M ${[...pts, ...pts.toReversed().map(([x, y]) => [-x, y])]
    .map((p) => p.join(" "))
    .join(" L ")} Z`;
}
/** What a body is: tall or not, how wide, its silhouette, and where its arms start. */
export function bodyOf(form) {
  const tall = form in spans;
  const [armX, armY] = roots[form] ?? [46, 50];
  return {
    form,
    tall,
    span: spans[form],
    armX,
    armY,
    shape: tall ? outline(bodies[form], 310, spans[form]) : low[form],
  };
}
/** The body's picture, 304 by 266, or 424 by 400 for a tall one. */
export function paintBody(
  { form, tall, span, shape },
  [gold, mint, blue, violet]
) {
  if (!tall) {
    return layer(
      304,
      266,
      (c) => {
        c.save();
        c.clip(new Path2D(shape));
        c.fillStyle = grad(c, -65, 36, 74, 0, [
          [0, blue],
          [0.44, mint],
          [1, gold],
        ]);
        c.fillRect(-148, -126, 296, 252);
        light(c, 19, -27, 80, 104, "#ffffefd5");
        light(c, 4, 43, 78, 56, mint + "cc");
        light(c, -8, 90, 82, 59, blue + "b6");
        light(c, -12, -81, 116, 47, blue + "72");
        if (form === "prism") {
          paint(c, "M -95 8 L -18 13 L 0 105 Z", blue + "ac");
          paint(c, "M 95 8 L -18 13 L 0 105 Z", gold + "ab");
          paint(c, "M -18 13 L 95 8 L 34 -81 Z", "#efffff8d");
        }
        if (form === "bell")
          for (const side of [-1, 1])
            paint(
              c,
              "M 0 -56 Q " + side * 28 + " 44 " + side * 57 + " 76",
              "#ffffe5a0",
              7
            );
        if (form === "tail")
          paint(c, "M -51 -36 Q -30 78 110 89", blue + "c0", 13);
        c.restore();
      },
      7.6,
      15
    );
  }
  // Each tall silhouette is a luminous bust with a soft trailing base.
  return layer(
    424,
    400,
    (c) => {
      const path = new Path2D(shape);
      const neck = form === "longneck" ? -0.2 : -0.63;
      c.save();
      c.clip(path);
      c.fillStyle = grad(c, -span * 0.8, 87, span * 0.7, -87, [
        [0, violet],
        [0.26, blue],
        [0.63, mint],
        [1, gold],
      ]);
      c.fillRect(-190, -160, 380, 320);
      light(c, 10, -16, span * 1.1, 172, `${mint}fc`);
      light(c, 0, -98, span * 0.83, 138, "#fffef3bb");
      light(c, -span * 0.62, 27, span * 0.75, 192, `${blue}eb`);
      light(c, span * 0.56, 31, span * 0.65, 203, `${gold}c5`);
      light(c, 0, 131, span * 1.6, 119, `${violet}d0`);
      for (const side of [-1, 1]) {
        c.save();
        c.scale((side * span) / 100, 1);
        paint(
          c,
          `M 42 ${neck * 139} Q 70 48 30 157 Q 82 133 93 23 Q 79 -53 42 ${
            neck * 139
          }`,
          `${side === 1 ? gold : blue}55`
        );
        paint(c, `M 60 ${neck * 78} C 86 43 63 107 52 123`, "#fffefa78", 3);
        c.restore();
      }
      c.lineWidth = 12;
      c.strokeStyle = "#ffffff75";
      c.stroke(path);
      c.restore();
      c.globalCompositeOperation = "destination-in";
      c.fillStyle = grad(c, 0, 27, 0, 158, [
        [0, "#ffffff"],
        [0.47, "#ffffffea"],
        [0.76, "#ffffff90"],
        [1, "#ffffff00"],
      ]);
      c.fillRect(-202, -191, 404, 382);
    },
    5.5,
    17
  );
}
/** The light round the head, 464 by 468: soft enough to keep small. */
export const paintAura = ([gold, , blue, violet]) =>
  layer(
    464,
    468,
    (c) => {
      light(c, -29, 5, 199, 192, `${blue}dc`);
      light(c, 31, -12, 187, 190, `${gold}c9`);
      light(c, -4, 40, 186, 170, `${violet}a1`);
    },
    0,
    0,
    0.5
  );
/** The thin light down a tall one's right side, 40 by 220 round (a + 5, 153); the left is its mirror. */
export const edgeOf = (form) =>
  form === "square" ? 78 : form === "mountain" ? 73 : 66;
export const paintEdge = (form) =>
  layer(
    40,
    220,
    (c) => {
      const a = edgeOf(form);
      c.translate(-a - 5, -153);
      paint(
        c,
        `M ${a} 52 Q ${a + 20} 151 ${a - 8} 254`,
        grad(c, 0, 50, 0, 250, [
          [0, "#ffffff00"],
          [0.47, "#ffffff78"],
          [1, "#ffffff00"],
        ]),
        1.35
      );
    },
    0,
    0,
    2
  );
/** How far every point is from the silhouette, for the coat: two sweeps over 256 by 256. */
export function distances({ tall, shape }) {
  const n = 256;
  const m = document.createElement("canvas");
  m.width = m.height = n;
  const brush = m.getContext("2d", { willReadFrequently: true });
  brush.translate(n / 2, n / 2);
  brush.scale(n / 448, n / 448);
  brush.fill(new Path2D(shape));
  const bytes = brush.getImageData(0, 0, n, n).data;
  const dist = new Float32Array(n * n).fill(32);
  const last = dist.length - n - 1;
  const on = (i) => bytes[4 * i + 3] > 127;
  for (let i = n + 1; i < last; i++) {
    const a = on(i);
    if (
      on(i - n) !== a ||
      on(i - 1) !== a ||
      on(i + 1) !== a ||
      on(i + n) !== a
    ) {
      dist[i] = 0.5;
    }
  }
  for (const s of [1, -1]) {
    const dy = s * n;
    for (let i = s > 0 ? n + 1 : last - 1; i >= n + 1 && i < last; i += s) {
      dist[i] = min(
        dist[i],
        dist[i - s] + 1,
        dist[i - dy] + 1,
        dist[i - dy - s] + 1.4142,
        dist[i - dy + s] + 1.4142
      );
    }
  }
  for (let i = 0; i < dist.length; i++) {
    bytes[4 * i] = round(127.5 + ((on(i) ? -1 : 1) * dist[i] * 255) / 64);
  }
  return [n, n, new Uint8Array(bytes.buffer)];
}
