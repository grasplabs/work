import type { Public as Soul } from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import type { SoulDesign } from "@grasp-os/souls/draw";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { sidebarWrapperMarker } from "@grasp-os/ui/components/sidebar.stylex";
import {
  duration,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { SoulFigure } from "../souls/soul-figure.tsx";
import { useArrival } from "./use-arrival.tsx";

// The top of a Soul's own page, from edge to edge: the Soul whole in a night
// of its own colours, the same in light and dark, with its name beside it.
// The first time it is opened in a window it arrives there in its own way;
// after that it comes up from behind the stage's own edge.

const PHONE = "@container agents (width < 40rem)";
/** The frame's sidebar is open beside the page, so the back row needs no clearance above it. */
const EXPANDED = ':has([data-slot="sidebar"][data-state="expanded"])';
/** Where the 28 px corner buttons end in the 48 px bar (10 + 28 px), so neither dark-on-dark nor white-on-white lingers. */
const CORNER_MARGIN = "-38px 0px 0px 0px";
/** Where the page's column begins, and how wide it is. */
const COLUMN = `max(${size.appShellPageInline}, (100cqw - 70rem) / 2)`;
const WIDE = `(100cqw - 2 * ${COLUMN})`;
/** Where across the stage the Soul stands, and how wide the words beside it may be. */
const HOME = `calc(${COLUMN} + ${WIDE} * 0.74)`;
const WORDS = `min(35rem, ${WIDE} * 0.74 - 140px)`;

const rise = stylex.keyframes({
  from: { transform: "translate(-50%, 60%)" },
  to: { transform: "translate(-50%, 0)" },
});

const styles = stylex.create({
  stage: (sky: string) => ({
    // How high the Soul's own part of it is: on a phone its words stand over that.
    "--room": { default: "400px", [PHONE]: "260px" },
    "--home": { default: HOME, [PHONE]: "50cqw" },
    [ghostVars.ink]: "#fff",
    [ghostVars.hover]: "rgb(255 255 255 / 14%)",
    [ghostVars.active]: "rgb(255 255 255 / 20%)",
    // Failures on the always-dark stage take the dark theme's red (tokens.css).
    "--damsko-destructive": "oklch(0.76 0.14 28)",
    position: "relative",
    isolation: "isolate",
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    boxSizing: "border-box",
    minHeight: { default: "var(--room)", [PHONE]: 0 },
    overflow: "hidden",
    // Keep the title clear of the back row, which adds space["6"] when the sidebar is closed.
    paddingBlockStart: {
      default: `calc(4.5rem + ${space["6"]})`,
      [stylex.when.ancestor(EXPANDED, sidebarWrapperMarker)]: "4.5rem",
    },
    paddingBlockEnd: { default: "2.5rem", [PHONE]: "calc(var(--room) + 8px)" },
    paddingInline: { default: COLUMN, [PHONE]: size.appShellPageInline },
    color: { default: "#fff", [media.forcedColors]: "CanvasText" },
    backgroundImage: { default: sky, [media.forcedColors]: "none" },
  }),
  // The way back stands on the line the page's column begins on.
  back: {
    position: "absolute",
    zIndex: 2,
    insetBlockStart: 0,
    insetInline: `calc(${COLUMN} - ${size.appShellPageInline})`,
  },
  // Before the Soul, however near that comes.
  words: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    maxWidth: { default: WORDS, [PHONE]: "none" },
  },
  // As large as it fits on a line or two.
  name: (letters: number) => ({
    fontSize: {
      default: `clamp(32px, calc(${WORDS} / ${letters * 0.52}), 64px)`,
      [PHONE]: `clamp(32px, calc(100cqw / ${letters * 0.52}), 48px)`,
    },
  }),
  title: {
    margin: 0,
    fontFamily: font.serif,
    fontWeight: font.weightNormal,
    lineHeight: 1.04,
    letterSpacing: "-0.02em",
    overflowWrap: "anywhere",
  },
  figure: {
    // Not a line of text, which would lift it off its place.
    display: "grid",
    position: "absolute",
    insetInlineStart: "var(--home)",
    insetBlockEnd: 0,
    width: "calc(var(--room) * 1.06)",
    aspectRatio: "1",
    transform: "translate(-50%, 0)",
  },
  rises: {
    animationName: { default: rise, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
  },
  // Until it arrives.
  unseen: { opacity: 0 },
  arrives: {
    transitionProperty: "opacity",
    transitionDuration: duration.popup,
    transitionTimingFunction: "ease-out",
  },
});

/** How wide the piece of night is that repeats, in px, and how many stars are in it. */
const NIGHT = 1186;
const STARS = 44;

/** A few still stars, the same on every stage. */
const stars = (() => {
  let seed = 7;
  const next = () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
  const dots = Array.from(
    { length: STARS },
    () =>
      `<circle cx="${(next() * NIGHT).toFixed(0)}" cy="${(next() * 400).toFixed(0)}" r="${(0.6 + next() * 0.8).toFixed(1)}" opacity="${(0.15 + next() * 0.35).toFixed(2)}"/>`
  ).join("");
  const night = `<svg xmlns="http://www.w3.org/2000/svg" width="${NIGHT}" height="400" fill="#fff">${dots}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(night)}")`;
})();

/** The night it stands in: dark over its head, and lit in its own colours where it stands. */
const skyOf = ([, light, middle, deep]: SoulDesign["colours"]): string =>
  [
    stars,
    `radial-gradient(calc(1.14 * var(--room)) calc(0.74 * var(--room)) at var(--home) calc(100% - 0.54 * var(--room)), color-mix(in oklab, ${middle} 62%, transparent), transparent 75%)`,
    `radial-gradient(calc(2.2 * var(--room)) calc(0.42 * var(--room)) at var(--home) calc(100% + 0.05 * var(--room)), color-mix(in oklab, ${light} 46%, transparent), transparent 70%)`,
    `linear-gradient(to top, color-mix(in oklab, ${middle}, #07060f 38%), color-mix(in oklab, ${deep}, #07060f 66%) var(--room))`,
  ].join(", ");

export const SoulStage = ({
  soul,
  back,
  children,
}: {
  soul: Soul;
  /** The way back, over its corner. */
  back: ReactNode;
  /** What stands under its name. */
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const stage = useRef<HTMLElement>(null);
  /** The stage has scrolled above the frame's corner buttons, leaving light page behind them. */
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const element = stage.current;
    if (element === null) {
      return nothing;
    }
    const seen = new IntersectionObserver(
      (entries) => {
        setGone(entries.at(-1)?.isIntersecting === false);
      },
      {
        root: element.closest('[data-slot="app-shell-page"]'),
        rootMargin: CORNER_MARGIN,
      }
    );
    seen.observe(element);
    return () => {
      seen.disconnect();
    };
  }, []);
  const { teammateId, name, state } = soul;
  const design = designOf(soul);
  const asleep = state === "paused";
  const { phase, round, entrance, onDrawn } = useArrival({
    id: teammateId,
    design,
    asleep,
  });
  return (
    <section
      aria-label={t`About ${name}`}
      data-night={gone ? undefined : ""}
      ref={stage}
      {...stylex.props(styles.stage(skyOf(design.colours)))}
    >
      {round}
      <span
        {...stylex.props(
          styles.figure,
          phase === "rises" && styles.rises,
          phase === "waits" && styles.unseen,
          phase === "comes" && styles.arrives
        )}
      >
        <SoulFigure
          asleep={asleep}
          design={design}
          entrance={entrance}
          ground="stage"
          onDrawn={onDrawn}
          size="fill"
        />
      </span>
      <div {...stylex.props(styles.back)}>{back}</div>
      <div data-words="" {...stylex.props(styles.words)}>
        <h1 {...stylex.props(styles.title, styles.name(name.length))}>
          {name}
        </h1>
        {children}
      </div>
    </section>
  );
};
