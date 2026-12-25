// Peach: a small ball of a fruit, a little head that fits right inside it, and one curved stem on top. Shy, and warm all through.
export default {
  name: "Peach",
  size: 0.8,
  // Round all the way, from every side. She rests on so little of it that she could roll.
  body: {
    line: [
      [0, 0], [0.26, 0.01], [0.54, 0.08], [0.78, 0.25], [0.925, 0.5], [0.975, 0.78], [0.93, 1.06], [0.79, 1.31], [0.57, 1.49],
      [0.3, 1.585], [0, 1.6],
    ],
    depth: 0.95,
    belly: 0.03,
    bellyAt: 0.7,
  },
  head: { w: 0.4, h: 0.345, d: 0.385, top: 2.3, bottom: 2.4, side: 2.2, cheeks: 0.08, point: 0.035 },
  seat: [0, 1.5, 0.17],
  // Short, and lying on the curve of the ball: they come out of it high and to the front, so that from afar she stays round.
  arms: {
    rest: "hang", near: 0.2, at: [0.78, 0.51, 0.6], shoulder: [0.47, 1.21, 0.32], upper: 0.43, fore: 0.39,
    thick: [0.145, 0.138, 0.133, 0.127, 0.112], hand: 0.66,
  },
  // The stem: a round end, no thorn, and a foot along the same line that runs out into her head, so that no seam shows.
  crown: [
    { kind: "ball", at: [0.061, 0.784, 0], to: [0.14, 1, 0], long: 0.41, wide: 0.072, flat: 0.95, bend: [-0.5, -0.05, 0], light: "#ffe186" },
    { kind: "horn", at: [0.0705, 0.955, 0], to: [-0.025, 1, 0], long: 0.31, wide: 0.103, flat: 0.95, bend: [-0.395, 0, 0], light: "#ffe186" },
  ],
  eyes: { size: 1.2, apart: 0.5, y: -0.05 },
  nature: { quick: 0.95, loose: 1, big: 0.75 },
  moody: 0.95, // a feeling takes over nearly all of her colour: halfway between warm and blue she would go grey
  // Light above and to the right, deep below. Nothing amber lies in the shade: there it would turn brown.
  lights: [
    [0.68, 1.12, 0.5, 0.42, 1.1, "#ffd6a6"],
    [0.1, 0.96, 0.68, 0.4, 0.9, "#ffac94"],
    [-0.78, 0.88, 0.32, 0.45, 1.5, "#ff6f9f"],
    [-0.06, 0.15, 0.5, 0.45, 1.6, "#cf43a2"],
    [0.88, 0.46, 0.28, 0.41, 1.25, "#ff7f98"],
    [-0.12, 1.46, 0.32, 0.35, 0.9, "#ff8fae"],
  ],
  headLights: [
    [-0.1, 1.25, 0.25, 0.5, 1.15, "#ffd860"],
    [-0.35, -0.05, 0.95, 0.42, 0.95, "#ff8a74"],
    [0.45, 0.4, 0.75, 0.4, 0.9, "#ff9f82"],
    [0.95, -0.05, 0.3, 0.42, 1.2, "#ff6a94"],
    [0.05, -0.98, 0.35, 0.46, 1.5, "#f4559e"],
  ],
};
