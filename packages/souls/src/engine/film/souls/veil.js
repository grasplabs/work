// Veil: the one who greets you. She floats: narrow shoulders, and from there she runs out into one long tail that curls
// away to one side, like a veil in the wind.
export default {
  name: "Veil",
  size: 1,
  body: {
    // Below the ground his skin is gone (it comes up out of the mist), so the end of the tail starts a little above it.
    line: [
      [0, 0.1], [0.05, 0.115], [0.115, 0.22], [0.2, 0.44], [0.33, 0.72], [0.5, 1], [0.67, 1.28], [0.75, 1.52],
      [0.7, 1.74], [0.54, 1.92], [0.32, 2.02], [0.14, 2.055], [0, 2.06],
    ],
    sweep: [-1.4, -0.2, 3.1],
    // Folds, as in cloth: soft, deepest low down, and gone before her shoulders.
    lobes: { n: 5, much: 0.13, from: 0.5, to: 1.42, turn: 0.35 },
    depth: 0.84,
    belly: 0.04,
    bellyAt: 1.45,
  },
  head: { w: 0.41, h: 0.38, d: 0.385, top: 2.1, bottom: 2.7, side: 2.35, cheeks: 0.08, lean: [0.03, 0], point: 0.01 },
  seat: [0, 1.95, 0.15],
  arms: {
    rest: "hang",
    // High and well inside her, so that neck, shoulder and arm are one line; and nothing pushes the arm out on its way.
    shoulder: [0.4, 1.78, 0.04],
    at: [0.9, 0.84, 0.2],
    near: -0.4,
    upper: 0.58,
    fore: 0.54,
    thick: [0.15, 0.136, 0.127, 0.115, 0.1],
    hand: 0.7,
  },
  hover: 0.14,
  // One soft ear, full at its tip. Its foot has the colour of her head, and the yellow light in her head hangs right under it,
  // so the two run on into each other.
  crown: [
    { kind: "ball", at: [0.55, 0.63, 0.14], to: [0.872, 0.488, 0.04], long: 0.33, wide: 0.086, flat: 0.74, bend: [0, 0.09, 0], light: "#fff8c6" },
  ],
  eyes: { size: 1, apart: 0.46, y: -0.03 },
  nature: { quick: 0.9, loose: 1.15, big: 1.05 }, // as light as cloth: slower, and she swings on
  lights: [
    [0.42, 1.62, 0.3, 0.36, 1.0, "#ecd2ff"],
    [0.05, 1.32, 0.5, 0.36, 0.9, "#b7aeff"],
    [-0.6, 1.36, 0.24, 0.4, 1.5, "#7a63ff"],
    [-0.4, 0.66, 0.24, 0.38, 1.6, "#5a55f5"],
    [0.9, 0.98, 0.26, 0.34, 1.05, "#ffbff0"],
    [-1.05, 0.14, 0, 0.34, 1.2, "#8fb8ff"],
  ],
  headLights: [
    [0.42, 0.9, -0.05, 0.44, 1.35, "#fffabf"],
    [-0.9, 0.2, 0.42, 0.46, 1.25, "#a2dcff"],
    [-0.1, 0.2, 0.95, 0.44, 0.95, "#8ea0ff"],
    [0.95, 0.02, 0.4, 0.42, 1.2, "#cf8bff"],
    [0.3, -0.95, 0.35, 0.44, 1.3, "#8a4cf5"],
  ],
};
