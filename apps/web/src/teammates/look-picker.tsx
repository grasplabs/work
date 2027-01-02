import { designOf } from "@grasp-os/souls/design";
import { focusWithin } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import type { ReactNode } from "react";

import { usePlain } from "../souls/drawing.ts";
import { outlines } from "../souls/outlines.ts";
import { SoulHead } from "../souls/soul-head.tsx";
import { colours, shapes } from "./look.ts";
import type { Colour, DrawnShape, Look } from "./look.ts";

// What a Soul looks like, chosen by sight: its eight shapes, each in the colour
// it has now, and under a line its ten colours. Two groups of radios: one tab
// stop each, and arrows to move. A line of the page's ink follows the chosen
// head's own shape, and goes round the chosen colour.

/** Only under a pointer that hovers, and where motion is welcome. */
const grows =
  "@media (hover: hover) and (prefers-reduced-motion: no-preference)";

/** The page's ink, so it reads on any colour and any ground. */
const ink = {
  default: colors.foreground,
  [media.forcedColors]: "Highlight",
};

const styles = stylex.create({
  root: {
    display: "grid",
    rowGap: space["3"],
    width: "100%",
    paddingInline: space["3"],
    paddingBlock: space["3"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
  },
  row: { display: "grid", justifyItems: "center" },
  shapes: { gridTemplateColumns: "repeat(4, 1fr)", rowGap: space["2"] },
  colours: {
    gridTemplateColumns: "repeat(10, 1fr)",
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    marginInline: `calc(-1 * ${space["3"]})`,
    paddingInline: space["3"],
    paddingBlockStart: space["3"],
  },
  pick: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    cursor: "pointer",
    transitionProperty: "transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
    transform: {
      default: null,
      ":hover": { default: null, [grows]: "scale(1.06)" },
      ":active": { default: "scale(0.94)", [media.reducedMotion]: null },
    },
  },
  // Shown as it is, for no press.
  still: { cursor: "default", transform: "none" },
  shape: {
    width: "3.75rem",
    height: "3.5rem",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  colour: {
    width: "100%",
    maxWidth: "2.25rem",
    height: "2.25rem",
    borderRadius: radius.circle,
  },
  // Over the head's own box, past whose edges a horn or a leaf goes.
  outline: {
    position: "absolute",
    width: "2.5rem",
    height: "2.5rem",
    overflow: "visible",
    pointerEvents: "none",
    fill: "none",
    stroke: ink,
    strokeWidth: size.ringWidth,
    strokeLinejoin: "round",
  },
  // The radio itself, unseen over what it stands for: it keeps the role, the keys and the press.
  native: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    margin: 0,
    opacity: 0,
    cursor: "pointer",
  },
  dot: {
    display: "block",
    width: "1.5rem",
    height: "1.5rem",
    borderRadius: radius.circle,
    // A sample of a colour: it is the colour in forced colours too.
    forcedColorAdjust: "none",
  },
  dotOn: {
    outlineWidth: size.ringWidth,
    outlineStyle: "solid",
    outlineColor: ink,
    outlineOffset: size.ringOffsetMark,
  },
  sample: (light: string, middle: string, deep: string) => ({
    backgroundImage: `linear-gradient(${light}, ${middle} 55%, ${deep})`,
  }),
});

/** Each shape by what tells it from the others. */
const shapeSays: Readonly<Record<DrawnShape, MessageDescriptor>> = {
  orb: msg({ message: "Curl", context: "a teammate's shape" }),
  oval: msg({ message: "Tuft", context: "a teammate's shape" }),
  squircle: msg({ message: "Block", context: "a teammate's shape" }),
  pill: msg({ message: "Bean", context: "a teammate's shape" }),
  triangle: msg({ message: "Flame", context: "a teammate's shape" }),
  hex: msg({ message: "Pebble", context: "a teammate's shape" }),
  cloud: msg({ message: "Cloud", context: "a teammate's shape" }),
  drop: msg({ message: "Sprout", context: "a teammate's shape" }),
};

const colourSays: Readonly<Record<Colour, MessageDescriptor>> = {
  espresso: msg({ message: "Indigo", context: "a teammate's colour" }),
  coral: msg({ message: "Coral", context: "a teammate's colour" }),
  tangerine: msg({ message: "Tangerine", context: "a teammate's colour" }),
  amber: msg({ message: "Amber", context: "a teammate's colour" }),
  leaf: msg({ message: "Leaf", context: "a teammate's colour" }),
  mint: msg({ message: "Mint", context: "a teammate's colour" }),
  cobalt: msg({ message: "Cobalt", context: "a teammate's colour" }),
  violet: msg({ message: "Violet", context: "a teammate's colour" }),
  rose: msg({ message: "Rose", context: "a teammate's colour" }),
  slate: msg({ message: "Aqua", context: "a teammate's colour" }),
};

/** One of a row, and the radio over it. */
const Pick = ({
  name,
  group,
  on,
  disabled,
  style,
  onChoose,
  children,
}: {
  name: string;
  group: string;
  on: boolean;
  disabled: boolean;
  style: stylex.StyleXStyles;
  onChoose: () => void;
  children: ReactNode;
}) => (
  <label
    {...stylex.props(styles.pick, style, focusWithin, disabled && styles.still)}
  >
    {children}
    <input
      aria-label={name}
      checked={on}
      disabled={disabled}
      name={group}
      onChange={onChoose}
      type="radio"
      {...stylex.props(styles.native, disabled && styles.still)}
    />
  </label>
);

export const LookPicker = ({
  look: { shape: chosenShape, hue: chosenHue },
  disabled = false,
  onLook,
}: {
  look: Look;
  /** Shows the look, and takes no other for now. */
  disabled?: boolean;
  onLook: (look: Look) => void;
}) => {
  const { i18n, t } = useLingui();
  const id = useId();
  const plain = usePlain();
  return (
    <div {...stylex.props(styles.root)}>
      <div
        aria-label={t`Shape`}
        role="radiogroup"
        {...stylex.props(styles.row, styles.shapes)}
      >
        {shapes.map((shape) => (
          <Pick
            disabled={disabled}
            group={`${id}-shape`}
            key={shape}
            name={i18n._(shapeSays[shape])}
            on={shape === chosenShape}
            onChoose={() => {
              onLook({ shape, hue: chosenHue });
            }}
            style={styles.shape}
          >
            <SoulHead look={{ shape, hue: chosenHue }} size="md" tried />
            {shape === chosenShape ? (
              <svg
                aria-hidden="true"
                viewBox="0 0 100 100"
                {...stylex.props(styles.outline)}
              >
                {/* Where no shape can be drawn, every head is round (souls/plain-head.tsx). */}
                {plain ? (
                  <circle
                    cx="50"
                    cy="50"
                    r="53"
                    vectorEffect="non-scaling-stroke"
                  />
                ) : (
                  <path d={outlines[shape]} vectorEffect="non-scaling-stroke" />
                )}
              </svg>
            ) : null}
          </Pick>
        ))}
      </div>
      <div
        aria-label={t`Colour`}
        role="radiogroup"
        {...stylex.props(styles.row, styles.colours)}
      >
        {colours.map((hue) => {
          const [, light, middle, deep] = designOf({
            shape: chosenShape,
            hue,
          }).colours;
          return (
            <Pick
              disabled={disabled}
              group={`${id}-colour`}
              key={hue}
              name={i18n._(colourSays[hue])}
              on={hue === chosenHue}
              onChoose={() => {
                onLook({ shape: chosenShape, hue });
              }}
              style={styles.colour}
            >
              <span
                {...stylex.props(
                  styles.dot,
                  styles.sample(light, middle, deep),
                  hue === chosenHue && styles.dotOn
                )}
              />
            </Pick>
          );
        })}
      </div>
    </div>
  );
};
