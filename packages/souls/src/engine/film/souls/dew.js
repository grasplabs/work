// Dew: precise and curious, and the smallest of all. A fat drop that comes to a point under his little head.
export default {
  name: "Dew",
  size: 0.6,
  body: {
    // Below the ground a skin is gone in the mist. He tips over now and then, and then you see him from below: so he is built
    // a little above it, and set down by as much (hover).
    line: [
      [0, 0.09], [0.3, 0.095], [0.57, 0.17], [0.77, 0.35], [0.84, 0.59], [0.78, 0.85], [0.62, 1.09], [0.45, 1.29], [0.3, 1.45],
      [0.16, 1.56], [0, 1.59],
    ],
    depth: 0.92,
    belly: 0.05,
    bellyAt: 0.57,
  },
  head: { w: 0.41, h: 0.37, d: 0.385, top: 2.1, bottom: 2.6, side: 2.35, cheeks: 0.08, lean: [-0.03, 0], point: 0.01 },
  seat: [0, 1.46, 0.08],
  arms: {
    rest: "hang",
    // High and well inside him, so that neck, shoulder and arm are one line; and nothing pushes the arm out on its way.
    shoulder: [0.28, 1.27, 0.04],
    at: [0.86, 0.61, 0.28],
    near: -0.4,
    upper: 0.45,
    fore: 0.42,
    thick: [0.13, 0.122, 0.116, 0.107, 0.092],
    hand: 0.64,
  },
  hover: -0.054,
  // One small soft horn, full at its tip. Its foot has the colour of his head, and the yellow light in his head hangs right
  // under it, so the two run on into each other. It is what is left of the thread he hung by (arrivals/dew.js).
  crown: [
    { kind: "ball", at: [-0.32, 0.8, 0.05], to: [-0.43, 0.902, 0.04], long: 0.27, wide: 0.067, flat: 0.8, bend: [-0.09, -0.01, 0], light: "#fbf9c0" },
  ],
  eyes: { size: 1.04, apart: 0.46, y: -0.03 },
  nature: { quick: 1.22, loose: 1.1, big: 0.95 }, // small things are quick; and he is water, he swings on
  lights: [
    [0.44, 1.07, 0.34, 0.32, 1.0, "#d2fcd2"],
    [0.1, 0.91, 0.5, 0.34, 0.9, "#a2e6ff"],
    [-0.62, 0.79, 0.26, 0.4, 1.55, "#3db6f6"],
    [-0.04, 0.25, 0.42, 0.4, 1.6, "#1fadd0"],
    [0.76, 0.59, 0.26, 0.32, 1.0, "#a4f2d0"],
    [-0.2, 1.35, 0.2, 0.26, 0.6, "#5ccaf8"],
  ],
  headLights: [
    [-0.36, 0.93, -0.05, 0.42, 1.35, "#fcf9b4"],
    [-0.92, 0.05, 0.42, 0.45, 1.25, "#9df7b6"],
    [0.0, 0.1, 0.95, 0.42, 0.9, "#6ae6f2"],
    [0.95, 0.1, 0.4, 0.44, 1.2, "#7db0ff"],
    [0.2, -0.95, 0.35, 0.44, 1.3, "#4f8bfb"],
  ],
};
