// Kite: a wide diamond that floats on its point, well above the floor, with an edge down his front. Exact, calm and dry.
export default {
  name: "Kite",
  size: 1.02,
  // Broadest high up, at the tips of his shoulders, and from there straight down to a point that is still soft.
  body: {
    line: [
      [0, -0.02], [0.06, 0.03], [0.28, 0.3], [0.6, 0.68], [0.88, 1.01], [1.03, 1.18], [1.05, 1.28], [0.96, 1.41],
      [0.74, 1.55], [0.48, 1.67], [0.24, 1.74], [0, 1.76],
    ],
    depth: 0.64,
    facets: 1.25,
  },
  // Wide and nearly flat on top, round below. The corners are soft: he is no box.
  head: { w: 0.43, h: 0.37, d: 0.4, top: 4.4, bottom: 2.35, side: 2.6, taper: 0.05, cheeks: -0.05 },
  seat: [0, 1.65, 0.14],
  arms: {
    // From the very tips of his shoulders: they hang from him like the tails of a kite, and at the end of each is a mitt you can see.
    rest: "hang", shoulder: [0.94, 1.24, 0.03], at: [1.26, 0.38, 0.14], upper: 0.56, fore: 0.52,
    near: -1, // nothing pushes it off him: from his neck to his hand it is one even curve
    thick: [0.158, 0.15, 0.148, 0.145, 0.134], hand: 0.9,
  },
  hover: 0.32,
  eyes: { size: 1, apart: 0.48, y: 0.07 },
  nature: { quick: 1.08, loose: 0.75, big: 0.92 },
  moody: 1,
  lights: [
    [0.7, 1.42, 0.28, 0.4, 1, "#b9e4ff"],
    [0.2, 1.26, 0.45, 0.35, 0.9, "#aebfff"],
    [-0.72, 1.04, 0.28, 0.45, 1.6, "#5070ff"],
    [-0.05, 0.2, 0.3, 0.42, 1.5, "#4056ee"],
    [0.54, 0.78, 0.28, 0.39, 1.15, "#84cbff"],
    [-0.46, 1.62, 0.2, 0.3, 0.7, "#6a97ff"],
  ],
  headLights: [
    [-0.8, 0.72, 0.4, 0.55, 1.5, "#7df0c4"],
    [-0.12, 0, 0.98, 0.42, 0.9, "#57d0ff"],
    [0.55, 0.5, 0.75, 0.42, 0.9, "#6fa8ff"],
    [0.95, -0.2, 0.35, 0.45, 1.25, "#8f7bff"],
    [0.3, -0.98, 0.35, 0.42, 1.35, "#8a5cf0"],
  ],
};
