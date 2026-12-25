// Reed: a stalk. The tallest of all and by far the thinnest, with long thin arms and a small capsule of a head.
// Exact; but whatever he does, the top of him has to lose the swing of it first.
export default {
  name: "Reed",
  size: 1.04,
  body: {
    // Broad at his foot, and slimmer all the way up, as a stalk grows.
    line: [
      [0, 0], [0.203, -0.01], [0.386, 0.015], [0.471, 0.128], [0.488, 0.312], [0.468, 0.603], [0.437, 0.997], [0.413, 1.408],
      [0.395, 1.772], [0.378, 2.006], [0.338, 2.206], [0.267, 2.372], [0.165, 2.466], [0.064, 2.495], [0, 2.495],
    ],
    depth: 0.96,
    belly: 0.03,
    bellyAt: 0.7,
  },
  // Its middle lies low and the top is drawn up from there: that keeps his eyes round on so slim a head.
  head: { w: 0.275, h: 0.255, d: 0.265, top: 2.75, bottom: 2.15, side: 2.2, cheeks: 0, taper: 0.1, point: 0.155 },
  seat: [0, 2.395, 0.11],
  arms: {
    rest: "hang", near: 0.5, shoulder: [0.25, 2.03, 0.02], at: [0.5, 0.94, 0.12], upper: 0.65, fore: 0.6,
    thick: [0.12, 0.108, 0.104, 0.1, 0.086], hand: 0.63,
  },
  eyes: { size: 1.36, apart: 0.47, y: 0.47 },
  nature: { quick: 1.05, loose: 1.08, big: 1 },
  moody: 1, // green and coral at once would go grey: a feeling takes all of him
  lights: [
    [0.3, 2.02, 0.2, 0.36, 1.1, "#c8fbb0"],
    [0.08, 1.58, 0.32, 0.38, 0.9, "#7deed2"],
    [-0.36, 1.2, 0.14, 0.48, 1.5, "#10b8d4"],
    [-0.08, 0.2, 0.24, 0.52, 1.75, "#2257d4"],
    [0.4, 1.02, 0.14, 0.4, 1.0, "#84f2ca"],
    [-0.01, 2.4, 0.16, 0.25, 0.95, "#4cc4ee"], // round his neck he has the colour his head ends in
  ],
  headLights: [
    [-0.55, 1.35, 0.35, 0.55, 1.3, "#dcfb7c"],
    [-0.4, 0.25, 0.9, 0.42, 0.9, "#5cf0a2"],
    [0.45, 1.1, 0.6, 0.45, 0.9, "#86f5a6"],
    [0.95, 0.25, 0.35, 0.45, 1.25, "#2cc4f6"],
    [0.1, -0.98, 0.35, 0.42, 1.3, "#3f96fa"],
  ],
};
