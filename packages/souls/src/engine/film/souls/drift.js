// Drift: a low round pear, a long thin neck, and on top of it a head as flat as a stone from a river.
// Dreamy, and always a little late: his head is a long way from the rest of him.
export default {
  name: "Drift",
  body: {
    // His neck runs on inside his head, up to the middle of it: so there is more of it when the head goes up.
    line: [
      [0, 0], [0.34, -0.012], [0.64, 0.024], [0.88, 0.16], [1.0, 0.38], [1.0, 0.62], [0.88, 0.86], [0.66, 1.08], [0.43, 1.28],
      [0.268, 1.5], [0.178, 1.72], [0.127, 1.92], [0.106, 2.09], [0.107, 2.21], [0.122, 2.32], [0.118, 2.41], [0.07, 2.47], [0, 2.49],
    ],
    depth: 0.88,
    belly: 0.06,
    bellyAt: 0.5,
  },
  // Flat, and a little flatter above than below. point: less than nothing presses the top down.
  head: { w: 0.455, h: 0.29, d: 0.41, top: 1.95, bottom: 2.25, side: 2.1, cheeks: 0.02, taper: -0.06, point: -0.045 },
  seat: [0, 2.2, 0.05],
  arms: {
    rest: "hang", near: 0.5, shoulder: [0.44, 1.19, 0.04], at: [1.09, 0.42, 0.24], upper: 0.59, fore: 0.54,
    thick: [0.15, 0.138, 0.136, 0.132, 0.108], hand: 0.78,
  },
  eyes: { size: 1.02, apart: 0.48, y: -0.04 },
  nature: { quick: 0.85, loose: 1.2, big: 1 },
  moody: 0.85,
  lights: [
    [0.44, 1.0, 0.36, 0.38, 1.0, "#f0cdfb"],
    [0.1, 0.84, 0.72, 0.4, 0.9, "#c8aeff"],
    [-0.76, 0.72, 0.3, 0.46, 1.5, "#8a63ff"],
    [-0.08, 0.12, 0.5, 0.44, 1.65, "#5133da"],
    [0.86, 0.5, 0.3, 0.4, 1.0, "#e2a6f6"],
    [-0.03, 1.9, 0.12, 0.44, 0.95, "#b18cfb"],
  ],
  headLights: [
    [-0.8, 0.45, 0.35, 0.48, 1.25, "#e6dfff"],
    [-0.25, -0.05, 0.95, 0.42, 0.9, "#b496ff"],
    [0.35, 0.6, 0.6, 0.42, 0.9, "#edc6f8"],
    [0.95, -0.05, 0.3, 0.44, 1.25, "#c062f0"],
    [0.0, -0.98, 0.35, 0.42, 1.3, "#7a4cf0"],
  ],
};
