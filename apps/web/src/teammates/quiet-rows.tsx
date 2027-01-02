import { focusRingText } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { LinkProps } from "@tanstack/react-router";
import { useId } from "react";
import type { MouseEvent, ReactNode } from "react";

import { formatNumber } from "../format.ts";
import { SoulHead } from "../souls/soul-head.tsx";
import { look } from "./look-styles.ts";
import type { Look, Mood } from "./look.ts";
import type { Making } from "./ready-souls.ts";

// Rows on the page itself, no box or line, two beside each other where there
// is room: a head, a name, one grey line, two lines of words, and at its end
// what to do with it. On a phone a slim list: the head, the name and the
// line, with what must be known of a piece of work, the whole row a press.

/** What a plain press on a link does in place of following it; one that asks for another tab still gets its page there. */
export const pressed =
  (onOpen: (() => void) | undefined) =>
  (event: MouseEvent): void => {
    if (
      onOpen !== undefined &&
      !event.defaultPrevented &&
      event.button === 0 &&
      !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    ) {
      event.preventDefault();
      onOpen();
    }
  };

/** Where a press leads. */
export type Leads = Pick<LinkProps, "resetScroll" | "search" | "state" | "to">;

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** New Soul was pressed on the page under it: closing it goes back there. */
    overSouls?: true;
  }
}

/** Opens New Soul over the page of Souls it is pressed on, which stays as it is. */
export const makes = (make: Making): Leads => ({
  to: "/souls",
  search: (was: object) => ({ ...was, make }),
  state: { overSouls: true },
  resetScroll: false,
});

const ONE = "@container agents (width < 44rem)";
const INSET = "0.875rem";

const styles = stylex.create({
  section: { gap: space["3"] },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["4"],
    minHeight: "1.5rem",
  },
  heading: {
    display: "flex",
    alignItems: "baseline",
    gap: space["2"],
    margin: 0,
    fontSize: "1rem",
    lineHeight: "1.5rem",
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  count: {
    fontWeight: font.weightNormal,
    fontVariantNumeric: "tabular-nums",
  },
  all: {
    color: { default: colors.mutedForeground, ":hover": colors.foreground },
    textDecorationLine: "none",
  },
  rows: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [ONE]: "minmax(0, 1fr)",
    },
    columnGap: space["2"],
    rowGap: { default: "0.375rem", [media.maxSm]: 0 },
    marginInline: { default: `calc(-1 * ${INSET})`, [media.maxSm]: 0 },
  },
  row: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    columnGap: { default: space["4"], [media.maxSm]: space["3"] },
    alignItems: { default: "start", [media.maxSm]: "center" },
    minWidth: 0,
    padding: { default: INSET, [media.maxSm]: 0 },
    paddingBlock: { default: INSET, [media.maxSm]: space["2"] },
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    // One alone has the whole width.
    gridColumn: { default: null, ":only-child": "1 / -1" },
  },
  leads: {
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  title: {
    margin: 0,
    fontSize: "1rem",
    lineHeight: "1.375rem",
    color: colors.foreground,
    textWrap: "balance",
    overflowWrap: "anywhere",
  },
  // The name's link is the whole row.
  link: {
    color: "inherit",
    textDecorationLine: "none",
    "::after": {
      content: '""',
      position: "absolute",
      inset: 0,
      borderRadius: radius["2xl"],
    },
  },
  meta: { margin: 0 },
  words: {
    margin: 0,
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
    maxWidth: "58ch",
    paddingBlockStart: { default: space["2"], [media.maxSm]: 0 },
    fontSize: { default: font.textBase, [media.maxSm]: font.textSm },
    lineHeight: { default: font.textBaseLine, [media.maxSm]: font.textSmLine },
    textWrap: "balance",
  },
  about: { display: { default: "-webkit-box", [media.maxSm]: "none" } },
  // On a phone too with what it offers.
  roomy: { alignItems: "start", paddingBlock: { default: INSET } },
  stays: { display: "block" },
  // Over the name's link, so it is pressed on its own.
  action: {
    position: "relative",
    zIndex: 1,
    display: { default: "block", [media.maxSm]: "none" },
  },
});

/** The way to the rest of what a section begins, at its heading's end. */
export const SeeAll = ({ to, of }: { to: Leads; of?: string }) => {
  const { t } = useLingui();
  return (
    <Link
      {...to}
      // Several on a page are told apart by what they are of.
      aria-label={of === undefined ? undefined : t`See all: ${of}`}
      {...stylex.props(look.small, look.medium, styles.all, focusRingText)}
    >
      {t`See all`}
    </Link>
  );
};

/** A heading with its quiet count, over the rows it names. */
export const QuietSection = ({
  name,
  count,
  end,
  children,
}: {
  name: string;
  /** Left out where it isn't known. */
  count?: number | undefined;
  end?: ReactNode;
  children: ReactNode;
}) => {
  const id = useId();
  return (
    <section aria-labelledby={id} {...stylex.props(look.stack, styles.section)}>
      <div {...stylex.props(styles.head)}>
        <h2 id={id} {...stylex.props(styles.heading)}>
          {name}
          {count === undefined ? null : (
            <span {...stylex.props(look.small, look.muted, styles.count)}>
              {formatNumber(count)}
            </span>
          )}
        </h2>
        {end}
      </div>
      {children}
    </section>
  );
};

export const QuietRows = ({ children }: { children: ReactNode }) => (
  <ul
    // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
    role="list"
    {...stylex.props(look.list, styles.rows)}
  >
    {children}
  </ul>
);

/** One of them; `to` is where a press on it leads, if anywhere. */
export const QuietRow = ({
  soul,
  mood,
  name,
  meta,
  words,
  about,
  to,
  onOpen,
  action,
  roomy = false,
}: {
  soul: Look;
  mood: Mood;
  name: string;
  meta?: string | undefined;
  /** What must be known of it. */
  words?: string | undefined;
  /** What it does: left out on a phone. */
  about?: string | undefined;
  to?: Leads | undefined;
  /** What a press does in place of going there. */
  onOpen?: (() => void) | undefined;
  action?: ReactNode;
  /** What to do with it stays on a phone, where another row is only a press. */
  roomy?: boolean;
}) => (
  <li
    data-soul-row={to === undefined ? undefined : ""}
    {...stylex.props(
      styles.row,
      to !== undefined && styles.leads,
      roomy && styles.roomy
    )}
  >
    <SoulHead look={soul} mood={mood} size="row" />
    <div {...stylex.props(look.stack)}>
      <h3 {...stylex.props(look.medium, styles.title)}>
        {to === undefined ? (
          name
        ) : (
          <Link
            {...to}
            onClick={pressed(onOpen)}
            {...stylex.props(styles.link, focusRingText)}
          >
            {name}
          </Link>
        )}
      </h3>
      {meta === undefined ? null : (
        <p {...stylex.props(look.small, look.muted, styles.meta)}>{meta}</p>
      )}
      {words === undefined || words === "" ? null : (
        <p {...stylex.props(look.muted, styles.words)}>{words}</p>
      )}
      {about === undefined ? null : (
        <p {...stylex.props(look.muted, styles.words, styles.about)}>{about}</p>
      )}
    </div>
    {action === undefined ? null : (
      <span {...stylex.props(styles.action, roomy && styles.stays)}>
        {action}
      </span>
    )}
  </li>
);
