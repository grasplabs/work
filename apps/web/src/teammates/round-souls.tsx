import type { HeadDesign, LookName } from "@grasp-os/souls/design";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { focusCarrier, focusLabel } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  size,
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

// Souls beside each other, each by its head in a round portrait with its name
// under it, as many in a row as there is room for, or a few that fill it. On a
// phone they are smaller. Under a name of the person's own stands only what
// there is to know now: what it is for, they know, and see where they point at it.

const ONE = "@container agents (width < 44rem)";
/** Between two of them. */
const GAP = "0.625rem";
/** How far the keyboard focus outline stands below a name. */
const RING = `${size.ringOffsetText} + ${size.ringWidth}`;

const styles = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    columnGap: { default: GAP, [media.maxSm]: 0 },
    rowGap: { default: "2.25rem", [media.maxSm]: "1.5rem" },
    width: "100%",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // Every row of it full, so none has one alone under the others.
  few: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(6, minmax(0, 1fr))",
      [ONE]: "repeat(3, minmax(0, 1fr))",
    },
    columnGap: space["2"],
    // What grows on a head comes out of its circle: under the words over it there is air.
    paddingBlockStart: space["3"],
  },
  place: {
    position: "relative",
    flexShrink: 0,
    width: { default: "8rem", [media.maxSm]: "5.25rem" },
  },
  // Room for the two-line hint and the keyboard focus outline above it, so
  // pointing moves nothing and neither the next row nor what follows is covered.
  withHint: {
    paddingBlockEnd: `calc(${RING} + 2 * ${font.textXsLine})`,
  },
  wide: {
    width: { default: "12.5rem", [media.maxSm]: "50%" },
  },
  cell: { width: "100%" },
  link: {
    position: "relative",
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
    width: { default: "6rem", [media.maxSm]: "3.5rem" },
    marginBlockEnd: { default: "0.875rem", [media.maxSm]: "0.625rem" },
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
    outlineWidth: { default: 3.5, [media.maxSm]: 2.5 },
    outlineOffset: { default: 4, [media.maxSm]: 3 },
    outlineColor: colors.mint,
    outlineStyle: "solid",
  },
  begun: {
    outlineWidth: 1.5,
    outlineOffset: { default: 4, [media.maxSm]: 3 },
    outlineColor: colors.mutedForeground,
    outlineStyle: "dashed",
    opacity: 0.72,
  },
  plus: {
    [iconVars.size]: { default: "1.25rem", [media.maxSm]: "1.125rem" },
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
    fontSize: { default: font.textBase, [media.maxSm]: font.textSm },
    lineHeight: { default: font.textBaseLine, [media.maxSm]: font.textSmLine },
  },
  line: {
    display: "-webkit-box",
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    textWrap: "balance",
    // A long word may take the room between them, and never runs into the next.
    maxWidth: { default: `calc(100% + ${GAP})`, [media.maxSm]: "100%" },
    marginInline: { default: `calc(${GAP} / -2)`, [media.maxSm]: 0 },
    hyphens: "auto",
    hyphenateLimitChars: "18",
    overflowWrap: "break-word",
  },
  // A sentence is there to its end.
  sentence: {
    display: "block",
    fontSize: { default: font.textSm, [media.maxSm]: font.textXs },
    lineHeight: { default: font.textSmLine, [media.maxSm]: font.textXsLine },
  },
  // In the air under its name, so nothing moves for it. Who can't point sees it in its chat.
  hint: {
    position: "absolute",
    insetBlockStart: `calc(100% + ${RING})`,
    insetInline: { default: `calc(${GAP} / -2)`, [media.maxSm]: 0 },
    maxWidth: "none",
    marginInline: 0,
    pointerEvents: "none",
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover")]: {
        default: null,
        [media.hover]: 1,
      },
      [stylex.when.ancestor(":focus-visible")]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
  },
  // On one line, also on a phone, where that takes a little of the room between them.
  news: {
    maxWidth: {
      default: `calc(100% + ${GAP})`,
      [media.maxSm]: "calc(100% + 1rem)",
    },
    marginInline: {
      default: `calc(${GAP} / -2)`,
      [media.maxSm]: "-0.5rem",
    },
  },
  good: { color: colors.pine, fontWeight: font.weightMedium },
  corner: {
    position: "absolute",
    insetBlockStart: "-0.5rem",
    insetInlineEnd: { default: "0.375rem", [media.maxSm]: 0 },
  },
});

/** The Souls in it, and what else stands among them, each a `li`. */
export const RoundSouls = ({
  label,
  few = false,
  children,
}: {
  label: string;
  /** Six fill a row, or three where there is less room. */
  few?: boolean;
  children: ReactNode;
}) => (
  <ul
    aria-label={label}
    // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
    role="list"
    {...stylex.props(styles.row, few && styles.few)}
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
  chosen,
  to,
  onOpen,
  corner,
}: {
  name: string;
  design: HeadDesign<LookName>;
  /** What it is for, or what there is to know of it now. */
  line: string;
  /** It is the latter: that always stands there. */
  news?: boolean;
  /** It has something ready, sleeps, or isn't one of theirs yet. */
  state?: "asleep" | "awake" | "begun" | "ready" | undefined;
  /** What it is for is what it is chosen by, so that always stands there too: among a few, or with room for a sentence. */
  chosen?: "few" | "wide";
  to: Leads;
  /** What a press does in place of going there. */
  onOpen?: (() => void) | undefined;
  /** What else can be done with it. */
  corner?: ReactNode;
}) => {
  const hasHint = !news && chosen === undefined;
  return (
    <li
      {...stylex.props(
        styles.place,
        chosen === "wide" && styles.wide,
        chosen === "few" && styles.cell,
        hasHint && styles.withHint
      )}
    >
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
        <span
          {...stylex.props(look.line, look.medium, styles.name, focusLabel)}
        >
          {name}
        </span>
        <span
          {...stylex.props(
            look.muted,
            styles.line,
            hasHint && styles.hint,
            chosen === "wide" && styles.sentence,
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
};

/** The way to one more. */
export const RoundNew = () => {
  const { t } = useLingui();
  return (
    <li {...stylex.props(styles.place)}>
      <Link
        search={{ view: "new" }}
        to="/souls"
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
