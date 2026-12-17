// A picture as a piece of cloth in the wind: waves run through it from its
// left edge to its right, where it moves most, and light and shade run
// along with their folds. Worked out a point at a time in plain numbers, so
// it looks the same in every browser and needs no graphics card.

/** Room round the cloth for its folds to move in, as a part of its width and of its height. */
export const clothRoom = { x: 0.04, y: 0.16 };

/** How far a fold lifts it, as a part of its height. */
const lift = 0.085;
const turn = Math.PI * 2;

interface Wave {
  /** How many of it there are across the cloth, and how much it leans from top to bottom. */
  across: number;
  lean: number;
  /** How many pass a second. */
  pace: number;
  start: number;
  share: number;
}

/** One long wave, and a shorter, quicker one over it, so no two folds are the same. */
const waves: readonly [Wave, Wave] = [
  { across: 1.15, lean: 0.22, pace: 0.85, start: 0, share: 0.76 },
  { across: 2.3, lean: -0.3, pace: 1.5, start: 1.3, share: 0.24 },
];

/** How much of the point stands inside a box with round corners: 1 in it, 0 out of it, a part on its very edge. */
const inside = (
  x: number,
  y: number,
  width: number,
  height: number,
  corner: number
): number => {
  const alongX = Math.abs(x - width / 2) - (width / 2 - corner);
  const alongY = Math.abs(y - height / 2) - (height / 2 - corner);
  const away =
    Math.hypot(Math.max(alongX, 0), Math.max(alongY, 0)) +
    Math.min(Math.max(alongX, alongY), 0) -
    corner;
  return Math.min(1, Math.max(0, 0.5 - away));
};

export interface Cloth {
  /** The flat picture. */
  picture: ImageData;
  /** Where it is drawn: the picture and the room round it (`clothRoom`). */
  drawn: ImageData;
  /** Its corners' radius. */
  corner: number;
}

/** Draws `cloth` as it stands `seconds` into its wind, `strength` (0 still, 1 full) of it. */
export const drawCloth = (
  { picture, drawn, corner }: Cloth,
  { seconds, strength }: { seconds: number; strength: number }
): void => {
  const { width, height, data: from } = picture;
  const to = drawn.data;
  const left = (drawn.width - width) / 2;
  const top = (drawn.height - height) / 2;
  const [long, short] = waves;
  for (let column = 0; column < drawn.width; column += 1) {
    const flatX = column + 0.5 - left;
    const across = flatX / width;
    // Held at its left edge: each fold grows on its way to the right.
    const hold = 0.3 + 0.7 * Math.min(1, Math.max(0, across));
    let longAt =
      turn * (long.across * across - long.pace * seconds) + long.start;
    let shortAt =
      turn * (short.across * across - short.pace * seconds) + short.start;
    const longStep = (turn * long.lean) / height;
    const shortStep = (turn * short.lean) / height;
    longAt -= longStep * top;
    shortAt -= shortStep * top;
    for (let row = 0; row < drawn.height; row += 1) {
      const rise =
        hold *
        (long.share * Math.sin(longAt) + short.share * Math.sin(shortAt));
      const slope =
        hold *
        (long.share * Math.cos(longAt) + short.share * Math.cos(shortAt));
      longAt += longStep;
      shortAt += shortStep;
      const x = flatX + rise * strength * width * 0.012;
      const y = row + 0.5 - top + rise * strength * height * lift;
      const whole = inside(x, y, width, height, corner);
      const at = (row * drawn.width + column) * 4;
      if (whole === 0) {
        to[at + 3] = 0;
        continue;
      }
      // The picture between its four nearest points, so its lines stay smooth as they bend.
      const sourceX = Math.min(width - 1, Math.max(0, x - 0.5));
      const sourceY = Math.min(height - 1, Math.max(0, y - 0.5));
      const x0 = Math.floor(sourceX);
      const y0 = Math.floor(sourceY);
      const partX = sourceX - x0;
      const partY = sourceY - y0;
      const a = (y0 * width + x0) * 4;
      const b = x0 + 1 < width ? a + 4 : a;
      const down = y0 + 1 < height ? width * 4 : 0;
      // Away from the light a fold is darker, toward it lighter, black cloth too.
      const light = -slope * strength;
      const shade = light < 0 ? 1 + light * 0.34 : 1;
      const shine = light > 0 ? light * light * 0.34 : 0;
      for (let part = 0; part < 3; part += 1) {
        const upper =
          (from[a + part] ?? 0) * (1 - partX) + (from[b + part] ?? 0) * partX;
        const lower =
          (from[a + down + part] ?? 0) * (1 - partX) +
          (from[b + down + part] ?? 0) * partX;
        const own = (upper * (1 - partY) + lower * partY) * shade;
        to[at + part] = own + (255 - own) * shine;
      }
      to[at + 3] = whole * 255;
    }
  }
};
