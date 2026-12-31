import type { Public as Teammate } from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import type { Look } from "@grasp-os/souls/design";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { edgeFade, scrollbarHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { useOpensChat } from "../chat/chat-soul.ts";
import { useCore } from "../core/use-core.ts";
import { useRail } from "../frame/use-rail.tsx";
import { SoulFigure } from "../souls/soul-figure.tsx";
import { GetSoul } from "./get-soul.tsx";
import { look } from "./look-styles.ts";
import { pressed, QuietSection } from "./quiet-rows.tsx";
import { take, useReady } from "./ready.ts";

// Rows of Souls, each a card in its own colours, the same in light and dark:
// the company's to meet, with whose each is and "Get" at its foot, and those
// that are ready made, with what each does.

/** No fewer than this make a row, and no more than this stand in it. */
export const FEW = 4;
const MANY = 12;

const styles = stylex.create({
  row: {
    display: "flex",
    flexDirection: "row",
    gap: 12,
    // The row would cut the cards' focus rings.
    padding: space["1"],
    margin: `calc(-1 * ${space["1"]})`,
    overflowX: "auto",
    overscrollBehaviorX: "contain",
    scrollSnapType: "x proximity",
  },
  // Five and most of a sixth beside each other on a wide page, two and a bit on a phone.
  place: {
    flexShrink: 0,
    flexBasis: { default: 188, [media.maxSm]: 168 },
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
    borderRadius: 24,
    color: { default: "#fff", [media.forcedColors]: "CanvasText" },
    backgroundImage: {
      default: `linear-gradient(transparent 58%, color-mix(in oklch, ${floor}, #1d0a33 30%) 97%), radial-gradient(80% 48% at 50% 34%, color-mix(in oklab, color-mix(in oklab, ${light}, #fff 62%), transparent 12%), transparent 82%), linear-gradient(172deg, ${light}, ${middle} 62%, ${floor})`,
      [media.forcedColors]: "none",
    },
    outline: {
      default: "none",
      ":has(:is(a, button):focus-visible)": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: size.ringOffset,
  }),
  figure: {
    position: "absolute",
    zIndex: -1,
    insetInline: "-2%",
    insetBlockStart: "2%",
    aspectRatio: "1",
  },
  // Clear of the lines that say what it does.
  high: { insetInline: "10%", insetBlockStart: "3%" },
  // Not placed: the name's link reaches over the nearest box that is, the card.
  foot: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 8,
    paddingInlineStart: 16,
    paddingInlineEnd: 12,
    paddingBlockEnd: 12,
  },
  // Dark under all of its words, on however many lines, and over who stands there.
  shaded: (dark: string) => ({
    paddingBlockStart: 76,
    backgroundImage: {
      default: `linear-gradient(transparent, 48px, ${dark} 76px)`,
      [media.forcedColors]: "none",
    },
  }),
  name: {
    margin: 0,
    fontSize: 18,
    lineHeight: "24px",
    letterSpacing: font.trackingUiTitle,
  },
  // The name's link is the whole card, and "Get" stands over it.
  link: {
    color: "inherit",
    textDecorationLine: "none",
    outline: "none",
    "::after": { content: '""', position: "absolute", inset: 0 },
  },
  // The same over the whole card, where a press on it does something.
  press: {
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
  },
  whose: { opacity: 0.82 },
  // What it does, on as many lines as that takes.
  does: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: "19px",
    textWrap: "pretty",
  },
  plus: {
    position: "absolute",
    insetBlockStart: 12,
    insetInlineEnd: 12,
    display: "grid",
    placeItems: "center",
    width: 32,
    height: 32,
    borderRadius: "50%",
    backgroundColor: {
      default: "rgb(255 255 255 / 22%)",
      [stylex.when.ancestor(":hover")]: "#fff",
    },
    color: {
      default: "#fff",
      [stylex.when.ancestor(":hover")]: "#111",
    },
    transitionProperty: "background-color, color",
    transitionDuration: duration.popup,
  },
  get: { position: "relative", zIndex: 1, flexShrink: 0 },
});

/** The card itself: whoever it is of, over what stands at its foot. */
const Card = ({
  soul,
  high = false,
  children,
}: {
  soul: Look;
  /** More than a line stands at its foot. */
  high?: boolean;
  children: ReactNode;
}) => {
  const design = designOf(soul);
  const [, light, middle, deep] = design.colours;
  const floor = `color-mix(in oklab, ${middle}, ${deep} 30%)`;
  // Dark enough for small white words, in each of the colours.
  const dark = `color-mix(in oklab, color-mix(in oklab, ${middle}, ${deep} 45%), #1a0052 36%)`;
  return (
    <div
      data-soul-row=""
      {...stylex.props(
        stylex.defaultMarker(),
        styles.card(light, middle, floor)
      )}
    >
      <span {...stylex.props(styles.figure, high && styles.high)}>
        <SoulFigure design={design} ground="plate" size="fill" still />
      </span>
      <div {...stylex.props(styles.foot, high && styles.shaded(dark))}>
        {children}
      </div>
    </div>
  );
};

/** The cards beside each other, and the way along them. */
const Row = ({
  name,
  children,
}: {
  name: string;
  /** Each a place of its own ({@link Place}). */
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const { onRow, steps } = useRail({
    previous: t`Previous Souls`,
    next: t`Next Souls`,
  });
  return (
    <QuietSection end={steps} name={name}>
      <ul
        ref={onRow}
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(look.list, styles.row, scrollbarHidden, edgeFade)}
      >
        {children}
      </ul>
    </QuietSection>
  );
};
const Place = ({ children }: { children: ReactNode }) => (
  <li {...stylex.props(styles.place)}>{children}</li>
);

const SoulCard = ({
  teammate,
  canGet,
}: {
  teammate: Teammate;
  canGet: boolean;
}) => {
  const { teammateId, name, ownerName, shared } = teammate;
  const opens = useOpensChat();
  return (
    <Card soul={teammate}>
      <div {...stylex.props(look.stack)}>
        <h3 {...stylex.props(look.line, look.medium, styles.name)}>
          <Link
            onClick={pressed(opens(teammate))}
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
    </Card>
  );
};

/** Those that are ready made: a press on one, and it is yours, in its own chat. */
export const ReadyCards = ({
  mine,
  you,
}: {
  mine: readonly Teammate[];
  you: string;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const navigate = useNavigate();
  const ready = useReady(mine);
  return ready.length === 0 ? null : (
    <Row name={t`Ready-made Souls`}>
      {ready.map((soul) => {
        const { name } = soul;
        const does = `ready-${soul.id}`;
        return (
          <Place key={soul.id}>
            <Card high soul={soul.look}>
              <div {...stylex.props(look.stack)}>
                <h3 {...stylex.props(look.medium, styles.name)}>
                  <button
                    aria-describedby={does}
                    aria-label={t`Get ${name}`}
                    onClick={() => {
                      take(core, you, soul);
                      void navigate({
                        to: "/teammates",
                        search: { view: "new" },
                      });
                    }}
                    type="button"
                    {...stylex.props(styles.link, styles.press)}
                  >
                    {name}
                  </button>
                </h3>
                <p id={does} {...stylex.props(styles.does)}>
                  {soul.about}
                </p>
              </div>
              <span aria-hidden="true" {...stylex.props(styles.plus)}>
                <Icon icon={PlusIcon} />
              </span>
            </Card>
          </Place>
        );
      })}
    </Row>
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
  return [...new Set([...oneEach(got), ...oneEach(theirs)])].slice(0, MANY);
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
    <Row name={t`Get to know them`}>
      {teammates.map((teammate) => (
        <Place key={teammate.teammateId}>
          <SoulCard canGet={canGet} teammate={teammate} />
        </Place>
      ))}
    </Row>
  );
};
