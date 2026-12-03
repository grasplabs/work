import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { BAYER_MATRIX, DITHER_GEOMETRY } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";

// The drawing over "Nothing waits for you": Damsko's `done` sheet of rows,
// its tick the Inbox's own done mark, a solid ink seal on the sheet's lower
// corner with the tick knocked out. Drawn as Damsko draws its
// illustrations (96 by 64 in its own pixels, one-pixel outlines, the
// dither) until Damsko's `done` drawing ships the seal (the request is in
// inbox-preview/damsko-request-all-clear.md); then this file goes and the
// empty state takes `EmptyMedia illustration="done"` again.

const { pitch, square } = DITHER_GEOMETRY.dots;
/** How much of the dither is lit, of 16, as Damsko's drawings. */
const LEVEL = 10;

const styles = stylex.create({
  picture: {
    display: "block",
    justifySelf: "center",
    width: 96,
    height: 64,
    marginBottom: space["3"],
    overflow: "visible",
  },
  sheet: {
    fill: { default: colors.card, "@media (forced-colors: active)": "Canvas" },
    stroke: {
      default: colors.mutedForeground,
      "@media (forced-colors: active)": "CanvasText",
    },
    strokeWidth: 1,
    strokeLinejoin: "round",
  },
  dot: {
    fill: {
      default: colors.mutedForeground,
      "@media (forced-colors: active)": "CanvasText",
    },
  },
  // A solid disc, cut from what it stands on by a ring of the page.
  seal: {
    fill: {
      default: colors.foreground,
      "@media (forced-colors: active)": "CanvasText",
    },
    stroke: {
      default: colors.background,
      "@media (forced-colors: active)": "Canvas",
    },
    strokeWidth: 3,
    paintOrder: "stroke",
  },
  // The tick knocked out of the seal, in the page's colour.
  cut: {
    fill: "none",
    stroke: {
      default: colors.background,
      "@media (forced-colors: active)": "Canvas",
    },
    strokeWidth: 2,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
});

/** Rows in Damsko's dither, as whole dots: none cut by an edge. */
export const Dots = ({
  x,
  y,
  width,
  height,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
}) => {
  const dots: { left: number; top: number }[] = [];
  for (
    let row = Math.ceil(y / pitch);
    row * pitch + square <= y + height;
    row += 1
  ) {
    for (
      let column = Math.ceil(x / pitch);
      column * pitch + square <= x + width;
      column += 1
    ) {
      const lit =
        (BAYER_MATRIX[row % BAYER_MATRIX.length]?.[
          column % BAYER_MATRIX.length
        ] ?? LEVEL) < LEVEL;
      if (lit) {
        dots.push({ left: column * pitch, top: row * pitch });
      }
    }
  }
  return (
    <g {...stylex.props(styles.dot)}>
      {dots.map(({ left, top }) => (
        <rect
          height={square}
          key={`${left}-${top}`}
          width={square}
          x={left}
          y={top}
        />
      ))}
    </g>
  );
};

/** The seal on the sheet's lower corner: where it stands, and its tick. */
const SEAL = { cx: 76.5, cy: 50.5, r: 11 };
const TICK = `M${SEAL.cx - 4.75} ${SEAL.cy + 0.25}l3.25 3.25l6.25-6.75`;

/** The all-clear drawing: a sheet of rows, sealed with the done mark. Not content: the title says it. */
export const AllClear = () => (
  <svg
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 96 64"
    {...stylex.props(styles.picture)}
  >
    <rect
      height="52"
      rx="6"
      width="60"
      x="18.5"
      y="6.5"
      {...stylex.props(styles.sheet)}
    />
    <Dots height={6} width={38} x={25} y={15} />
    <Dots height={6} width={32} x={25} y={29} />
    <Dots height={6} width={24} x={25} y={43} />
    <circle
      cx={SEAL.cx}
      cy={SEAL.cy}
      r={SEAL.r}
      {...stylex.props(styles.seal)}
    />
    <path d={TICK} {...stylex.props(styles.cut)} />
  </svg>
);
