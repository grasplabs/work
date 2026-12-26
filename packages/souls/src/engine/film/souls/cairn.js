// Cairn: a boulder with a pebble on it. He is the big one, and the softest.
export default {
  name: "Cairn",
  // Round shoulders, broadest low down, and a shallow seat on top.
  body: {
    line: [
      [0, 0], [0.26, -0.01], [0.52, -0.005], [0.78, 0.06], [0.97, 0.21], [1.07, 0.45], [1.095, 0.74], [1.06, 1.07], [0.975, 1.4],
      [0.84, 1.69], [0.61, 1.885], [0.32, 1.945], [0, 1.95],
    ],
    depth: 0.86,
    belly: 0.07,
    bellyAt: 0.7,
  },
  head: { w: 0.455, h: 0.372, d: 0.425 },
  // Where the pebble touches the boulder: the lowest point of his head.
  seat: [0, 1.85, 0.25],
  // His arms hang beside him, against his sides. at: where his wrist is then.
  arms: {
    rest: "hang",
    at: [1.16, 0.6, 0.24],
    shoulder: [0.68, 1.53, 0.06],
    upper: 0.6,
    fore: 0.55,
    // It gets slimmer all the way down, and then runs into his mitten: no wrist, no knob at the end.
    thick: [0.21, 0.196, 0.188, 0.172, 0.142],
    hand: 1,
  },
  eyes: { size: 1, apart: 0.5, y: -0.02 },
  moody: 1, // a feeling takes over all of his colour
  // The lights inside him: where each hangs, how wide it reaches, how strong it is, and its colour.
  lights: [
    [0.68, 1.5, 0.35, 0.4, 1.0, "#b1ecfa"],
    [0.16, 1.18, 0.62, 0.4, 0.9, "#84c7fa"],
    [-0.84, 1.08, 0.3, 0.47, 1.55, "#6874f6"],
    [-0.06, 0.24, 0.5, 0.46, 1.6, "#594bd3"],
    [0.92, 0.74, 0.3, 0.38, 0.95, "#82c2fa"],
    [-0.42, 1.76, 0.25, 0.3, 0.6, "#749afc"],
  ],
  // The same on his head, as shares of its half width, height and depth.
  headLights: [
    [-0.86, 0.5, 0.35, 0.44, 1.25, "#b3f3d1"],
    [-0.28, -0.05, 0.95, 0.4, 0.85, "#73d5ed"],
    [0.42, 0.42, 0.75, 0.4, 1.0, "#6f85fb"],
    [0.95, 0.0, 0.3, 0.42, 1.2, "#8359ef"],
    [0.12, -0.98, 0.35, 0.4, 1.35, "#6f47de"],
  ],
};
