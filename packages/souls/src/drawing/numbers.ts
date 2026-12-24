// The small types and sums the drawing code shares.

/** A colour, each part from 0 to 1. */
export type Rgb = readonly [red: number, green: number, blue: number];
/** A Soul's own four colours, as hex, from its light to its shade. */
export type Colours = readonly [string, string, string, string];
export type Pair = readonly [number, number];
export type Four = readonly [number, number, number, number];
/** x, y, width and height, or its left, top, right and bottom. */
export type Box = [number, number, number, number];
/** A flat transform, its parts in the order a canvas takes them. */
export type Matrix = [number, number, number, number, number, number];

/** What `list` holds at `index`, which is always within it. */
export const nth = (list: ArrayLike<number>, index: number): number =>
  list[index] ?? 0;

export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

export const blend = (a: Rgb, b: Rgb, t: number): Rgb => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
];

export const rgb = (hex: string): Rgb => {
  const part = (from: number) =>
    Number.parseInt(hex.slice(from, from + 2), 16) / 255;
  return [part(1), part(3), part(5)];
};
