// How a Soul ends in the air, his lines and his glow. All of it can be changed at any moment.
export const skin = {
  sharp: 0.85, // how clean his edge is: 0 he runs out into the air, 1 a clear edge
  fade: 0.3, // how far in from his edge he is still see-through
  line: 0.35, // a line of light along his edge
  lineWide: 1.5, // how thick, in pixels
  lineDeep: 0, // 0 it is light, 1 it is a deeper shade of himself
  sides: 0.8, // how wide the slit is between his body and an arm that hangs beside it: 0 it is shut
  glow: 1, // the light round him
  reach: 1, // and how far it goes
  rim: 1, // light on him from behind
  feet: 0.12, // how high he comes up out of the mist
  smear: 0.55, // how long the shutter stays open: what moves fast is a stroke in the picture, as in a film. 0: every picture is one moment
  bounce: 0.35, // how much he swings on after a movement: 0 not at all, 1 like jelly
  speed: 1, // how fast a change of feeling runs over him
  ragged: 0.28, // how torn its edge is: 0 a clean ring of light
};

/**
 * How to look at one of them: the middle of the picture and how much of the stage it shows from top to bottom. It comes closer
 * to the small ones and goes further from the tall ones, but only partly, so that you still see who is small.
 */
export const framing = ({ build, skull }) => {
  const grown = build.made ? Math.max(0, ...(build.crown ?? []).map((c) => c.long * (c.to[1] / Math.hypot(...c.to) + c.bend[1]) - 0.12)) : 0;
  const tall = (build.seat[1] + 2 * skull.half[1] + (build.head.point ?? 0) + 0.7 * grown) * (build.size ?? 1) + (build.hover ?? 0);
  const k = 0.42 + 0.58 * (tall / 2.594);
  // near: how much of the usual view that is. own: how large he is in it, beside Cairn; his edge and his glow go by that.
  return { mid: 1.32 * k, high: 3.673 * k, near: k, own: (build.size ?? 1) / k };
};

/** What the brush has to know of his skin when he is `w` pixels wide on the canvas. */
export const painted = (own, w) => {
  const k = { ...skin, ...own };
  return { soft: w * 0.0085 * (1 - 0.55 * k.sharp), reach: w * 0.03 * k.reach, glow: k.glow, skin: k };
};
