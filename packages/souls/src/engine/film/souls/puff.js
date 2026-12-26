// Puff: a cloud, low and the widest of all. Two soft heaps on top of each other, and a small cloud of a head.
export default {
  name: "Puff",
  size: 1,
  body: {
    line: [
      [0, 0.03], [0.5, 0], [0.9, 0.02], [1.14, 0.13], [1.24, 0.34], [1.18, 0.54], [1.03, 0.7], [0.96, 0.82], [0.93, 0.95],
      [0.84, 1.08], [0.65, 1.19], [0.36, 1.26], [0, 1.27],
    ],
    depth: 0.82,
    belly: 0.06,
    bellyAt: 0.35,
    // Soft balls that melt into one skin, as in a real cloud. A large one in front below, smaller ones round it; and above
    // them a second, smaller heap, whose balls lie over the folds of the first.
    balls: [
      [-0.07, 0.35, 0.86, 0.53], [0.7, 0.33, 0.59, 0.43], [-0.8, 0.35, 0.46, 0.46], [0.92, 0.36, -0.2, 0.46], [-0.87, 0.36, -0.32, 0.47], [0.39, 0.36, -0.81, 0.47], [-0.31, 0.36, -0.85, 0.48],
      [0.17, 0.88, 0.58, 0.36], [-0.38, 0.86, 0.49, 0.34], [0.58, 0.86, 0.21, 0.32], [0, 0.86, -0.62, 0.36], [0.47, 0.86, -0.4, 0.32], [-0.47, 0.86, -0.4, 0.34],
    ],
    melt: 0.18,
  },
  // His head is a cloud as well: a round lobe on either side, two on top, one behind, and his face in the middle.
  head: {
    w: 0.45, h: 0.35, d: 0.4, top: 2.1, bottom: 2.4, side: 2.1, cheeks: 0.05,
    balls: [[-0.39, -0.06, 0.02, 0.3], [0.385, -0.08, -0.01, 0.28], [-0.2, 0.23, 0.02, 0.29], [0.2, 0.2, -0.03, 0.27], [0, 0.06, -0.24, 0.32]],
    melt: 0.13,
  },
  seat: [0, 1.15, 0.2],
  // near: the balls stand out from his line, so his arms lie a little further off it.
  arms: { rest: "hang", near: 1.3, shoulder: [0.8, 0.98, 0.06], at: [1.42, 0.42, 0.36], upper: 0.48, fore: 0.44, thick: [0.19, 0.18, 0.172, 0.162, 0.135], hand: 0.84 },
  hover: 0.06, // he does not stand, he hangs in the air
  eyes: { size: 1, apart: 0.48, y: -0.08 },
  nature: { quick: 0.92, loose: 1.25, big: 1.05 },
  // Violet where the shade is, peach where the sun would be, and light on top of either heap.
  lights: [
    [0.52, 1.06, 0.42, 0.42, 1, "#ffd0de"],
    [0.08, 0.84, 0.72, 0.42, 1, "#fbc2f0"],
    [-1.06, 0.38, 0.42, 0.52, 1.5, "#a05af6"],
    [-0.1, 0.06, 0.95, 0.48, 1.5, "#a65cf0"],
    [1.14, 0.38, 0.42, 0.48, 1.15, "#ffb9c8"],
    [-0.56, 1.02, 0.36, 0.42, 1, "#c08afb"],
  ],
  headLights: [
    [-0.8, 0.2, 0.5, 0.46, 1.2, "#fbaee8"],
    [-0.2, -0.05, 0.98, 0.42, 0.9, "#f794e0"],
    [0.0, 0.98, 0.3, 0.44, 1.2, "#ffc0d6"],
    [0.9, 0.0, 0.4, 0.42, 1.2, "#e794ea"],
    [0.1, -0.98, 0.35, 0.42, 1.2, "#c07cf0"],
  ],
};
