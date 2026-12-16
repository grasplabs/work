import { duration, media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import type { Locale } from "../i18n.ts";
import de from "./assets/flag-de.png";
import en from "./assets/flag-en.png";
import es from "./assets/flag-es.png";
import fr from "./assets/flag-fr.png";
import nl from "./assets/flag-nl.png";

const flags = { de, en, es, fr, nl };

// Extend the fabric past the clipped edges, including through the wave.
const wave = stylex.keyframes({
  from: { transform: "none" },
  "45%": { transform: "scaleX(1.09) skewY(-2deg) translateY(-2%)" },
  to: { transform: "scaleX(1.06) skewY(0.5deg)" },
});

const styles = stylex.create({
  flag: {
    position: "absolute",
    right: "-6%",
    top: "-50%",
    width: "65%",
    height: "200%",
    pointerEvents: "none",
    maskImage: "linear-gradient(to right, transparent 11%, black 76%)",
    filter: "saturate(1.18)",
    transformOrigin: "right center",
    transitionProperty: { default: "transform", [media.reducedMotion]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  lit: {
    animationName: { default: wave, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.easeInOut,
    transform: {
      default: "scaleX(1.06) skewY(0.5deg)",
      [media.reducedMotion]: "none",
    },
  },
});

export const InterviewFlag = ({
  locale,
  lit = false,
}: {
  locale: Locale;
  lit?: boolean;
}) => (
  <img
    alt=""
    draggable={false}
    src={flags[locale]}
    {...stylex.props(styles.flag, lit && styles.lit)}
  />
);
