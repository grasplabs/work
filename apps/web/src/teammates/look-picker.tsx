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

import { SoulHead } from "../souls/soul-head.tsx";
import { colours, shapes } from "./look.ts";
import type { Colour, DrawnShape, Look } from "./look.ts";

// What a teammate looks like, chosen by sight: a row of its colours and a
// row of its shapes, each shape in the colour it has now. Two groups of
// radios: one tab stop each, and arrows to move.

/** Only under a pointer that hovers, and where motion is welcome. */
const grows =
  "@media (hover: hover) and (prefers-reduced-motion: no-preference)";

/** Less room than all eight shapes in a row take: Details' panel, or a phone. */
const narrow = "@container (width < 24rem)";

const styles = stylex.create({
  // Its rows ask how wide it is.
  root: {
    containerType: "inline-size",
    width: "100%",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
  },
  row: {
    display: "grid",
    justifyItems: "center",
    gap: space["1"],
  },
  // Where it is narrow each row is two even ones.
  colours: {
    gridTemplateColumns: {
      default: "repeat(10, auto)",
      [narrow]: "repeat(5, auto)",
    },
  },
  shapes: {
    gridTemplateColumns: {
      default: "repeat(8, auto)",
      [narrow]: "repeat(4, auto)",
    },
  },
  pick: {
    position: "relative",
    display: "grid",
    padding: size.ringOffsetMark,
    borderWidth: size.ringWidth,
    borderStyle: "solid",
    borderColor: "transparent",
    cursor: "pointer",
    transitionProperty: "background-color, border-color, transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
    transform: {
      default: null,
      ":hover": { default: null, [grows]: "scale(1.08)" },
      ":active": { default: "scale(0.92)", [media.reducedMotion]: null },
    },
  },
  colour: { borderRadius: radius.circle },
  shape: {
    padding: space["1"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  // The page's ink round the chosen one, so it reads on any colour and any ground.
  on: {
    borderColor: {
      default: colors.foreground,
      [media.forcedColors]: "Highlight",
    },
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
    width: "1.375rem",
    height: "1.375rem",
    borderRadius: radius.circle,
    // A sample of a colour: it is the colour in forced colours too.
    forcedColorAdjust: "none",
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
  shape,
  onChoose,
  children,
}: {
  name: string;
  group: string;
  on: boolean;
  /** It stands for a shape, rather than for a colour. */
  shape: boolean;
  onChoose: () => void;
  children: ReactNode;
}) => (
  <label
    {...stylex.props(
      styles.pick,
      shape ? styles.shape : styles.colour,
      on && styles.on,
      focusWithin
    )}
  >
    {children}
    <input
      aria-label={name}
      checked={on}
      name={group}
      onChange={onChoose}
      type="radio"
      {...stylex.props(styles.native)}
    />
  </label>
);

export const LookPicker = ({
  look: { shape: chosenShape, hue: chosenHue },
  onLook,
}: {
  look: Look;
  onLook: (look: Look) => void;
}) => {
  const { i18n, t } = useLingui();
  const id = useId();
  return (
    <div {...stylex.props(styles.root)}>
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
              group={`${id}-colour`}
              key={hue}
              name={i18n._(colourSays[hue])}
              on={hue === chosenHue}
              onChoose={() => {
                onLook({ shape: chosenShape, hue });
              }}
              shape={false}
            >
              <span
                {...stylex.props(
                  styles.dot,
                  styles.sample(light, middle, deep)
                )}
              />
            </Pick>
          );
        })}
      </div>
      <div
        aria-label={t`Shape`}
        role="radiogroup"
        {...stylex.props(styles.row, styles.shapes)}
      >
        {shapes.map((shape) => (
          <Pick
            group={`${id}-shape`}
            key={shape}
            name={i18n._(shapeSays[shape])}
            on={shape === chosenShape}
            onChoose={() => {
              onLook({ shape, hue: chosenHue });
            }}
            shape
          >
            <SoulHead look={{ shape, hue: chosenHue }} size="pick" tried />
          </Pick>
        ))}
      </div>
    </div>
  );
};
