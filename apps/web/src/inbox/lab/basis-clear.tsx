import { Text } from "@grasp-os/ui/components/text";
import { colors, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { BAYER_MATRIX, DITHER_GEOMETRY } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { AllClear } from "../all-clear.tsx";
import { Cell, InMode, Section } from "./basis-parts.tsx";

// The drawing over "Nothing waits for you", today Damsko's `done`: a sheet
// of rows with a thin mint ring and tick inside its corner. Three ways to
// make that tick worth looking at, each in the real Empty, light and dark,
// drawn in Empty's own pixels (96 by 64, one-pixel outlines, the dither).
// Whichever wins goes to Damsko as a change to its `done` drawing.

const { pitch, square } = DITHER_GEOMETRY.dots;
const LEVEL = 10;

const styles = stylex.create({
  modes: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    borderRadius: radius.lg,
    overflow: "clip",
  },
  mode: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["8"],
    backgroundColor: colors.background,
  },
  picture: {
    display: "block",
    justifySelf: "center",
    width: 96,
    height: 64,
    overflow: "visible",
  },
  line: {
    fill: "none",
    stroke: colors.mutedForeground,
    strokeWidth: 1,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
  sheet: {
    fill: colors.card,
    stroke: colors.mutedForeground,
    strokeWidth: 1,
    strokeLinejoin: "round",
  },
  dot: { fill: colors.mutedForeground },
  good: {
    fill: "none",
    stroke: colors.mintDeep,
    strokeWidth: 1.5,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
  // A seal: a solid disc, cut from what it stands on by a ring of the page.
  seal: { stroke: colors.background, strokeWidth: 3, paintOrder: "stroke" },
  ink: { fill: colors.foreground },
  mint: { fill: colors.mintDeep },
  // The tick knocked out of a seal, in the page's colour.
  cut: {
    fill: "none",
    stroke: colors.background,
    strokeWidth: 2,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
  tick: {
    fill: "none",
    stroke: colors.mintDeep,
    strokeWidth: 1.5,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  },
});

type Picture = "now" | "ink" | "mint" | "rows";

/** Rows in Damsko's dither, as whole dots, none within the clear circle. */
const Dots = ({
  x,
  y,
  width,
  height,
  clear,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  clear?: { cx: number; cy: number; r: number };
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
      const left = column * pitch;
      const top = row * pitch;
      const away =
        clear === undefined ||
        Math.hypot(left + square / 2 - clear.cx, top + square / 2 - clear.cy) >=
          clear.r;
      if (lit && away) {
        dots.push({ left, top });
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
const SEAL_TICK = `M${SEAL.cx - 4.75} ${SEAL.cy + 0.25}l3.25 3.25l6.25-6.75`;

/** One drawing over the all-clear's title. */
const Drawing = ({ picture }: { picture: Picture }) => {
  const sheet = stylex.props(styles.sheet);
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 96 64"
      {...stylex.props(styles.picture)}
    >
      <rect height="52" rx="6" width="60" x="18.5" y="6.5" {...sheet} />
      {picture === "now" ? (
        <>
          <Dots height={6} width={30} x={25} y={15} />
          <Dots height={6} width={26} x={25} y={29} />
          <Dots height={6} width={20} x={25} y={43} />
          <circle cx="64.5" cy="43.5" r="9.5" {...stylex.props(styles.good)} />
          <path d="M60 43.75l3 3 5.5-6.25" {...stylex.props(styles.good)} />
        </>
      ) : null}
      {picture === "ink" || picture === "mint" ? (
        <>
          <Dots height={6} width={38} x={25} y={15} />
          <Dots height={6} width={32} x={25} y={29} />
          <Dots height={6} width={24} x={25} y={43} />
          <circle
            cx={SEAL.cx}
            cy={SEAL.cy}
            r={SEAL.r}
            {...stylex.props(
              styles.seal,
              picture === "ink" ? styles.ink : styles.mint
            )}
          />
          <path d={SEAL_TICK} {...stylex.props(styles.cut)} />
        </>
      ) : null}
      {picture === "rows" ? (
        <>
          {[15, 29, 43].map((top, index) => (
            <g key={top}>
              <path
                d={`M25.5 ${top + 3.25}l2.25 2.25l4.5-5`}
                {...stylex.props(styles.tick)}
              />
              <Dots
                height={6}
                width={[30, 24, 18][index] ?? 18}
                x={37}
                y={top}
              />
            </g>
          ))}
        </>
      ) : null}
    </svg>
  );
};

/** The all-clear as the inbox shows it, with one drawing, in one mode. */
const InContext = ({
  picture,
  mode,
}: {
  picture: Picture;
  mode: "light" | "dark";
}) => {
  const { t } = useLingui();
  return (
    <InMode mode={mode}>
      <div {...stylex.props(styles.mode)}>
        {/* A is the one the inbox's empty state draws: its own file. */}
        {picture === "ink" ? <AllClear /> : <Drawing picture={picture} />}
        <Text as="span" size="lg">
          {t`Nothing waits for you`}
        </Text>
      </div>
    </InMode>
  );
};

const Both = ({ picture }: { picture: Picture }) => (
  <div {...stylex.props(styles.modes)}>
    <InContext mode="light" picture={picture} />
    <InContext mode="dark" picture={picture} />
  </div>
);

/** Today's all-clear drawing and three better ticks (`#basis-clear`). */
export const ClearSection = () => {
  const { t } = useLingui();
  return (
    <Section
      about={t`The drawing over "Nothing waits for you": today's, and three ways to make its tick worth looking at. The one chosen goes to Damsko.`}
      id="basis-clear"
      wide
      title={t`12. The all-clear tick`}
    >
      <Cell letter={t`Now`} note={t`A thin mint ring inside the sheet.`}>
        <Both picture="now" />
      </Cell>
      <Cell
        letter="A"
        note={t`A solid ink seal on the sheet's corner, the tick cut out: the inbox's own done mark.`}
      >
        <Both picture="ink" />
      </Cell>
      <Cell letter="B" note={t`The same seal in mint.`}>
        <Both picture="mint" />
      </Cell>
      <Cell letter="C" note={t`No ring: every row ticked off.`}>
        <Both picture="rows" />
      </Cell>
    </Section>
  );
};
