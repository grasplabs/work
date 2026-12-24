// Bud: a seedling, and small. A thin waist over a wide skirt of petals, a round head, and leaves that are big for her.
export default {
  name: "Bud",
  size: 0.74,
  body: {
    line: [
      [0, 0.02], [0.35, 0], [0.7, 0], [1, 0.05], [1.14, 0.17], [1.07, 0.35], [0.86, 0.56], [0.62, 0.78], [0.45, 1], [0.36, 1.2],
      [0.31, 1.36], [0.19, 1.47], [0, 1.5],
    ],
    depth: 0.88,
    belly: 0.03,
    bellyAt: 0.4,
    // Five petals. Turned a little, so that no fold in front of her faces the pink light at her back: on green it goes grey.
    lobes: { n: 5, much: 0.14, from: 0.05, to: 0.85, turn: -0.12 },
  },
  head: { w: 0.46, h: 0.42, d: 0.44, top: 2.15, bottom: 2.35, side: 2.15, cheeks: 0.13 },
  seat: [0, 1.4, 0.06],
  // They flow out of slender shoulders and rest on the skirt.
  arms: { rest: "hang", shoulder: [0.27, 1.24, 0.04], at: [0.8, 0.56, 0.36], upper: 0.52, fore: 0.48, thick: [0.125, 0.115, 0.112, 0.105, 0.09], hand: 0.66 },
  hover: 0.03, // she hardly touches the ground
  // The leaves rise from one place, arch out to either side and end round. The left one stands a little higher.
  crown: [
    { kind: "ball", at: [-0.02, 0.94, 0], to: [-0.76, 0.65, 0.06], long: 1.1, wide: 0.19, flat: 0.5, bend: [0.1, -0.24, -0.01], light: "#fbffb4" },
    { kind: "ball", at: [0.02, 0.94, 0], to: [0.8, 0.6, 0.06], long: 1.08, wide: 0.19, flat: 0.5, bend: [-0.11, -0.23, -0.01], light: "#fbffb4" },
  ],
  eyes: { size: 1.12, apart: 0.49, y: 0.02 },
  nature: { quick: 1.15, loose: 1.1, big: 1.05 },
  rim: 0.75, // pink light at her back goes grey on green: hers has more of her own colour
  moody: 0.9, // half of her green in a warm feeling is neither the one nor the other
  // Fresh green on one side, clear blue on the other, teal in between, and deep water below.
  lights: [
    [0.28, 1.2, 0.3, 0.36, 1, "#b8f79a"],
    [0.05, 0.88, 0.42, 0.38, 0.95, "#74f0c4"],
    [-0.8, 0.42, 0.4, 0.46, 1.6, "#22b4da"],
    [-0.06, 0.1, 0.68, 0.46, 1.6, "#0f9fb4"],
    [0.9, 0.34, 0.36, 0.44, 1.15, "#9cf086"],
    [-0.2, 1.3, 0.2, 0.28, 0.75, "#2fd6b4"],
  ],
  headLights: [
    [-0.8, 0.1, 0.55, 0.46, 1.3, "#a2f284"],
    [-0.05, 0.05, 0.98, 0.4, 0.85, "#4fe59a"],
    [0.1, 0.98, 0.3, 0.4, 1, "#dcf59a"],
    [0.9, 0.0, 0.4, 0.42, 1.25, "#4fb4f0"],
    [0.35, -0.9, 0.35, 0.42, 1.35, "#2f86f2"],
  ],
};
