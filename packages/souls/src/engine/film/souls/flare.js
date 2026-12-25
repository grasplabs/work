// Flare: a flame. He rises from a tail that trails off to one side, and his small head runs up into a tip with light in it.
export default {
  name: "Flare",
  size: 0.86,
  body: {
    // His lowest point is not at nought: what lies lower than a tenth runs out into the mist, and his tail must not.
    line: [
      [0, 0.12], [0.145, 0.121], [0.335, 0.166], [0.535, 0.277], [0.7, 0.448], [0.805, 0.665], [0.84, 0.9], [0.81, 1.138], [0.715, 1.363],
      [0.561, 1.554], [0.363, 1.694], [0.16, 1.759], [0, 1.76],
    ],
    depth: 0.84,
    belly: 0.05,
    bellyAt: 0.85,
    sweep: [2.4, 0, 6.8],
  },
  head: { w: 0.43, h: 0.38, d: 0.41, top: 2.6, bottom: 2.5, side: 2.2, cheeks: 0.12, point: 0.18, pinch: 0.2, lean: [-0.04, 0] },
  seat: [0, 1.65, 0.18],
  arms: {
    // A little to the front: his right hand hangs before his tail, not in it.
    rest: "hang", near: 0.1, at: [0.94, 0.62, 0.33], shoulder: [0.56, 1.38, 0.05], upper: 0.52, fore: 0.47,
    thick: [0.172, 0.162, 0.155, 0.146, 0.125], hand: 0.77,
  },
  hover: -0.05, // so he burns just above the floor
  // Two flames. Each begins right on his skin, where it still has his colour, and turns to light on its way up.
  crown: [
    { kind: "horn", at: [-0.08, 1.237, 0], to: [-0.3, 1, 0], long: 0.42, wide: 0.155, flat: 0.92, bend: [0.68, -0.06, 0], light: "#ffdc44", flicker: 0.24 },
    { kind: "horn", at: [0.63, 0.658, 0], to: [0.62, 1, 0], long: 0.31, wide: 0.115, flat: 0.92, bend: [-0.62, 0.05, 0], light: "#ffc23e", flicker: 0.3 },
  ],
  eyes: { size: 1.04, apart: 0.47, y: -0.06 },
  nature: { quick: 1.25, loose: 1.15, big: 1.1 },
  moody: 0.95, // a feeling takes over nearly all of his colour: halfway between warm and blue he would go grey
  // Hottest above and to the right, red on the other side, pink where the tail runs out. No amber in the shade: it would turn brown.
  lights: [
    [0.62, 1.2, 0.4, 0.42, 1.1, "#ffc05a"],
    [0.1, 1.08, 0.52, 0.4, 0.9, "#ff8f5c"],
    [-0.66, 0.98, 0.25, 0.45, 1.55, "#ff4668"],
    [0.35, 0.2, 0.36, 0.5, 1.6, "#ee2f9c"],
    [0.76, 0.62, 0.22, 0.38, 1.1, "#ff6a62"],
    [0, 1.62, 0.32, 0.36, 1.0, "#ff6a70"],
  ],
  headLights: [
    [-0.1, 1.3, 0.25, 0.42, 1.1, "#ff9440"],
    [-0.32, -0.08, 0.95, 0.42, 0.95, "#ff5c4c"],
    [0.4, 0.5, 0.75, 0.4, 0.9, "#ff7a44"],
    [0.95, -0.05, 0.3, 0.42, 1.1, "#ff7c46"],
    [0.05, -0.98, 0.35, 0.46, 1.5, "#f23d7c"],
  ],
};
