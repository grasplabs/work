import type { HeadDesign, LookName } from "@grasp-os/souls/design";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { focusCarrier, focusLabel } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import {
  focusMarker,
  iconVars,
  motionVars,
} from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { SoulPortrait } from "../souls/soul-portrait.tsx";
import { look } from "./look-styles.ts";
import { pressed } from "./quiet-rows.tsx";
import type { Leads } from "./quiet-rows.tsx";

// Souls beside each other, each a round portrait it comes out of with its name
// under it, as many in a row as there is room for. On a phone they are smaller,
// and under a name stands only what there is to know now.

const styles = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    columnGap: { default: space["2"], [media.maxSm]: 0 },
    rowGap: { default: "2.75rem", [media.maxSm]: "1.75rem" },
    width: "100%",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  place: {
    position: "relative",
    flexShrink: 0,
    width: { default: "9rem", [media.maxSm]: "5.25rem" },
  },
  wide: {
    width: { default: "12.5rem", [media.maxSm]: "50%" },
  },
  link: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    color: colors.foreground,
    fontFamily: font.sans,
    textAlign: "center",
    textDecorationLine: "none",
    outline: "none",
  },
  circle: {
    display: "block",
    width: { default: "7.25rem", [media.maxSm]: "4rem" },
    marginBlockEnd: { default: "1.125rem", [media.maxSm]: "0.75rem" },
    borderRadius: "50%",
    transform: {
      default: null,
      [stylex.when.ancestor(":active")]: {
        default: "scale(0.97)",
        [media.reducedMotion]: null,
      },
    },
    transitionProperty: "transform",
    transitionDuration: duration.press,
  },
  // Round it, with some air between: the page's own ground shows there.
  ring: {
    outlineWidth: { default: 4, [media.maxSm]: 2.5 },
    outlineOffset: { default: 5, [media.maxSm]: 3 },
    outlineColor: colors.mint,
    outlineStyle: "solid",
  },
  begun: {
    outlineWidth: 1.5,
    outlineOffset: { default: 5, [media.maxSm]: 3 },
    outlineColor: colors.mutedForeground,
    outlineStyle: "dashed",
    opacity: 0.72,
  },
  plus: {
    [iconVars.size]: { default: "1.375rem", [media.maxSm]: "1.125rem" },
    display: "grid",
    placeItems: "center",
    aspectRatio: "1",
    backgroundColor: {
      default: colors.accent,
      [stylex.when.ancestor(":hover")]: {
        default: null,
        [media.hover]: colors.secondary,
      },
    },
    transitionProperty: "background-color, transform",
    transitionDuration: motionVars.hover,
  },
  name: {
    maxWidth: "100%",
    fontSize: { default: "1rem", [media.maxSm]: font.textSm },
    lineHeight: { default: "1.375rem", [media.maxSm]: font.textSmLine },
  },
  line: {
    display: "-webkit-box",
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    fontSize: { default: font.textSm, [media.maxSm]: font.textXs },
    lineHeight: { default: font.textSmLine, [media.maxSm]: font.textXsLine },
    textWrap: "balance",
  },
  // What it is for is known by who has it: there is no room for that on a phone.
  spare: { display: { default: "-webkit-box", [media.maxSm]: "none" } },
  // On one line, also on a phone, where that takes a little of the room between them.
  news: { marginInline: { default: null, [media.maxSm]: "-0.5rem" } },
  good: { color: colors.pine, fontWeight: font.weightMedium },
  corner: {
    position: "absolute",
    insetBlockStart: "-0.5rem",
    insetInlineEnd: { default: "0.25rem", [media.maxSm]: "-0.25rem" },
  },
});

/** The Souls in it, and what else stands among them, each a `li`. */
export const RoundSouls = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <ul
    aria-label={label}
    // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
    role="list"
    {...stylex.props(styles.row)}
  >
    {children}
  </ul>
);

/** One of them. */
export const RoundSoul = ({
  name,
  design,
  line,
  news = false,
  state = "awake",
  wide = false,
  to,
  onOpen,
  corner,
}: {
  name: string;
  design: HeadDesign<LookName>;
  /** What it is for, or what there is to know of it now. */
  line: string;
  /** It is the latter: that is told on a phone too. */
  news?: boolean;
  /** It has something ready, sleeps, or isn't one of theirs yet. */
  state?: "asleep" | "awake" | "begun" | "ready" | undefined;
  /** What it is for is what it is chosen by: it has more room, on a phone too. */
  wide?: boolean;
  to: Leads;
  /** What a press does in place of going there. */
  onOpen?: (() => void) | undefined;
  /** What else can be done with it. */
  corner?: ReactNode;
}) => (
  <li {...stylex.props(styles.place, wide && styles.wide)}>
    <Link
      {...to}
      aria-label={`${name}, ${line}`}
      onClick={pressed(onOpen)}
      {...stylex.props(
        stylex.defaultMarker(),
        styles.link,
        focusMarker,
        focusCarrier
      )}
    >
      <span
        {...stylex.props(
          styles.circle,
          state === "ready" && styles.ring,
          state === "begun" && styles.begun
        )}
      >
        <SoulPortrait asleep={state === "asleep"} design={design} />
      </span>
      <span {...stylex.props(look.line, look.medium, styles.name, focusLabel)}>
        {name}
      </span>
      <span
        {...stylex.props(
          look.muted,
          styles.line,
          !news && !wide && styles.spare,
          news && styles.news,
          state === "ready" && styles.good
        )}
      >
        {line}
      </span>
    </Link>
    {corner === undefined ? null : (
      <span {...stylex.props(styles.corner)}>{corner}</span>
    )}
  </li>
);

/** The way to one more. */
export const RoundNew = () => {
  const { t } = useLingui();
  return (
    <li {...stylex.props(styles.place)}>
      <Link
        search={{ view: "new" }}
        to="/teammates"
        {...stylex.props(
          stylex.defaultMarker(),
          styles.link,
          focusMarker,
          focusCarrier
        )}
      >
        <span {...stylex.props(styles.circle, styles.plus)}>
          <Icon icon={PlusIcon} />
        </span>
        <span
          {...stylex.props(look.line, look.medium, styles.name, focusLabel)}
        >
          {t`New Soul`}
        </span>
      </Link>
    </li>
  );
};
