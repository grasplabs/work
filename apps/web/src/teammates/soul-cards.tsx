import type { Public as Teammate } from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import { scrollbarHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { SoulFigure } from "../souls/soul-figure.tsx";
import { GetSoul } from "./get-soul.tsx";
import { look } from "./look-styles.ts";

// A few of the company's Souls to meet, each a card in its own colours, the
// same in light and dark, with its name, whose it is and "Get" at its foot.

/** Too narrow for four beside each other: a strip that snaps, edge to edge. */
const STRIP = "@container agents (width < 58rem)";

/** So many stand on a card. */
export const CARDS = 4;

const styles = stylex.create({
  row: {
    display: { default: "grid", [STRIP]: "flex" },
    flexDirection: "row",
    gridTemplateColumns: `repeat(${CARDS}, minmax(0, 1fr))`,
    gap: 14,
    // Nearer to the pills than words would stand.
    marginBlockStart: {
      default: `calc(-1 * ${space["4"]})`,
      [media.maxSm]: space["2"],
    },
    marginInline: {
      default: 0,
      [STRIP]: `calc(-1 * ${size.appShellPageInline})`,
    },
    // The strip would cut the cards' focus rings.
    paddingBlock: { default: 0, [STRIP]: space["1"] },
    paddingInline: { default: 0, [STRIP]: size.appShellPageInline },
    overflowX: { default: "visible", [STRIP]: "auto" },
    scrollSnapType: { default: "none", [STRIP]: "x mandatory" },
    scrollPaddingInline: size.appShellPageInline,
  },
  place: {
    flexShrink: 0,
    flexBasis: 238,
    minWidth: 0,
    scrollSnapAlign: "start",
  },
  card: (light: string, middle: string, floor: string) => ({
    position: "relative",
    isolation: "isolate",
    display: "flex",
    flexDirection: "column",
    justifyContent: "flex-end",
    overflow: "hidden",
    aspectRatio: "1 / 1.32",
    borderRadius: 28,
    color: { default: "#fff", [media.forcedColors]: "CanvasText" },
    backgroundImage: {
      default: `linear-gradient(transparent 58%, color-mix(in oklch, ${floor}, #1d0a33 30%) 97%), radial-gradient(80% 48% at 50% 34%, color-mix(in oklab, color-mix(in oklab, ${light}, #fff 62%), transparent 12%), transparent 82%), linear-gradient(172deg, ${light}, ${middle} 62%, ${floor})`,
      [media.forcedColors]: "none",
    },
    outline: {
      default: "none",
      ":has(a:focus-visible)": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: size.ringOffset,
  }),
  shadow: (deep: string) => ({
    position: "absolute",
    zIndex: -1,
    insetInline: "29%",
    insetBlockStart: "75.5%",
    height: "4.5%",
    opacity: 0.5,
    backgroundImage: `radial-gradient(closest-side, color-mix(in oklab, ${deep}, #000 50%), transparent)`,
  }),
  figure: {
    position: "absolute",
    zIndex: -1,
    insetInline: "-2%",
    insetBlockStart: "2%",
    aspectRatio: "1",
  },
  // Not placed: the name's link reaches over the nearest box that is, the card.
  foot: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 10,
    paddingInlineStart: 20,
    paddingInlineEnd: 16,
    paddingBlockEnd: 16,
  },
  name: {
    margin: 0,
    fontSize: 22,
    lineHeight: "28px",
    letterSpacing: font.trackingUiTitle,
  },
  // The name's link is the whole card, and "Get" stands over it.
  link: {
    color: "inherit",
    textDecorationLine: "none",
    outline: "none",
    "::after": { content: '""', position: "absolute", inset: 0 },
  },
  whose: { opacity: 0.82 },
  get: { position: "relative", zIndex: 1, flexShrink: 0 },
});

const SoulCard = ({
  teammate,
  canGet,
}: {
  teammate: Teammate;
  canGet: boolean;
}) => {
  const { teammateId, name, ownerName, shared } = teammate;
  const design = designOf(teammate);
  const [, light, middle, deep] = design.colours;
  return (
    <div
      data-soul-row=""
      {...stylex.props(
        styles.card(
          light,
          middle,
          `color-mix(in oklab, ${middle}, ${deep} 30%)`
        )
      )}
    >
      <span {...stylex.props(styles.shadow(deep))} />
      <span {...stylex.props(styles.figure)}>
        <SoulFigure design={design} size="fill" still />
      </span>
      <div {...stylex.props(styles.foot)}>
        <div {...stylex.props(look.stack)}>
          <h3 {...stylex.props(look.line, look.medium, styles.name)}>
            <Link
              search={{ item: teammateId }}
              to="/teammates"
              {...stylex.props(styles.link)}
            >
              {name}
            </Link>
          </h3>
          <span {...stylex.props(look.line, look.small, styles.whose)}>
            {ownerName ?? <Trans>No owner</Trans>}
          </span>
        </div>
        {canGet && shared !== null ? (
          <span {...stylex.props(styles.get)}>
            <GetSoul blueprint={shared.id} name={name} place="card" />
          </span>
        ) : null}
      </div>
    </div>
  );
};

/** One of each owner first, then the others. */
const oneEach = (souls: readonly Teammate[]): Teammate[] => {
  const met = new Set<string | null>();
  const firsts = souls.filter(({ ownerId }) => {
    const fresh = !met.has(ownerId);
    met.add(ownerId);
    return fresh;
  });
  return [...new Set([...firsts, ...souls])];
};

/** Those to meet: colleagues' Souls that are awake, those they share first. */
export const toMeet = (souls: readonly Teammate[], you: string): Teammate[] => {
  const theirs = souls.filter(
    ({ ownerId, state }) =>
      ownerId !== null && ownerId !== you && state === "active"
  );
  const got = theirs.filter(({ shared }) => shared !== null);
  return [...new Set([...oneEach(got), ...oneEach(theirs)])].slice(0, CARDS);
};

export const SoulCards = ({
  teammates,
  canGet,
}: {
  teammates: readonly Teammate[];
  canGet: boolean;
}) => {
  const { t } = useLingui();
  return (
    <section aria-label={t`Get to know them`}>
      <ul
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(look.list, styles.row, scrollbarHidden)}
      >
        {teammates.map((teammate) => (
          <li key={teammate.teammateId} {...stylex.props(styles.place)}>
            <SoulCard canGet={canGet} teammate={teammate} />
          </li>
        ))}
      </ul>
    </section>
  );
};
