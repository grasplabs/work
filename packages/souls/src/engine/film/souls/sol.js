// Sol: a warm block of evening light. Short and sturdy, nearly a cube, at ease, with room for everybody.
export default {
  name: "Sol",
  size: 1.04,
  body: {
    line: [
      [0, 0], [0.32, -0.01], [0.62, -0.005], [0.82, 0.055], [0.915, 0.19], [0.945, 0.42], [0.945, 0.78], [0.935, 1.08],
      [0.89, 1.28], [0.78, 1.41], [0.56, 1.465], [0.28, 1.48], [0, 1.485],
    ],
    depth: 0.88,
    facets: 2.9,
  },
  // Flat on top, like a little stool.
  head: { w: 0.45, h: 0.31, d: 0.41, top: 3.6, bottom: 2.5, side: 2.7, cheeks: -0.04 },
  seat: [0, 1.39, 0.18],
  arms: {
    rest: "hang", shoulder: [0.7, 1.17, 0.05], at: [1.1, 0.42, 0.2], upper: 0.48, fore: 0.45,
    near: -1, // nothing pushes it off him: from his neck to his hand it is one even curve
    thick: [0.215, 0.202, 0.195, 0.18, 0.148], hand: 0.98,
  },
  eyes: { size: 1, apart: 0.48, y: 0.06 },
  nature: { quick: 0.9, loose: 0.95, big: 1 },
  moody: 1,
  lights: [
    [0.62, 1.2, 0.35, 0.4, 1, "#ffd98a"],
    [0.14, 0.94, 0.6, 0.38, 0.9, "#ffb18a"],
    [-0.76, 0.86, 0.3, 0.44, 1.55, "#f75a8a"],
    [-0.06, 0.14, 0.48, 0.42, 1.6, "#a83cc6"],
    [0.84, 0.6, 0.3, 0.36, 0.95, "#ffbf72"],
    [-0.4, 1.4, 0.25, 0.3, 0.6, "#ff8788"],
  ],
  headLights: [
    [-0.55, 0.92, 0.4, 0.44, 1.1, "#ffd0b2"],
    [-0.3, -0.05, 0.98, 0.42, 1, "#ff958a"],
    [0.5, 0.45, 0.75, 0.42, 0.9, "#ffb08c"],
    [0.95, -0.1, 0.35, 0.42, 1.1, "#ffa374"],
    [0.05, -0.98, 0.35, 0.42, 1.35, "#f56688"],
  ],
};
