/** From 0 at `a` to 1 at `b`, starting and ending at rest. */
export const rise = (a, b, t) => {
  const v = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return v * v * v * (v * (v * 6 - 15) + 10);
};
/** Up from `a` to `b`, there until `c`, and back by `d`. */
export const hold = (t, a, b, c, d) => rise(a, b, t) * (1 - rise(c, d, t));
/** A short push at 0, `w` seconds wide. */
export const bell = (t, w) => Math.exp(-(t * t) / (w * w));
