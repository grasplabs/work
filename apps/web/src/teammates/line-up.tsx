import type { Entrance, SoulDesign } from "@grasp-os/souls/draw";
import {
  markScrollEdges,
  useScrollEdges,
} from "@grasp-os/ui/hooks/use-scroll-edges";
import {
  edgeFade,
  focusCarrier,
  focusLabel,
  scrollbarHidden,
} from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { focusMarker } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState } from "react";

import { SoulFigure } from "../souls/soul-figure.tsx";
import type { InLine } from "../souls/soul-figure.tsx";
import { SoulRing } from "../souls/soul-ring.tsx";
import { useNarrow } from "../use-narrow.ts";
import { look } from "./look-styles.ts";
import type { Leads } from "./quiet-rows.tsx";
import { useHug } from "./use-hug.ts";

// The person's Souls beside each other on the page itself, Stephen in their
// middle. The one that is pointed at waves on its ring, and in a short line
// the others look its way. They stand as large as there is room for; where
// they don't all fit, the line is swept sideways. On a phone it is one at a
// time: the one in the middle of the screen is the one that is pointed at.

/** One who stands in the line. */
export interface Standing {
  id: string;
  name: string;
  /** Under its name, in a few words, and the same where there is little room for it. */
  line: string;
  short: string;
  design: SoulDesign;
  asleep: boolean;
  to: Leads;
}

/** The place of the one that isn't made yet. */
export const UNMADE = "new";
/** In a line of more Souls than this the others don't turn to the one pointed at. */
const FEW = 5;
/** Stephen's place is this much wider than another's. */
const WIDER = 1.35;
/** How wide a place is at least and at most, in px, and by how much more than the least they stand at their largest. */
const LEAST = 96;
const MOST = 240;
const ROOM = 54;
/** On a phone: how wide a place is, in rem, and how large they stand, in px of that room. */
const PHONE_PLACE = 9.5;
const PHONE_ROOM = "30px";

/** From `small` px to `large`, by how much room there is. */
const between = (small: number, large: number): string =>
  `calc(${small}px + var(--room) * ${((large - small) / ROOM).toFixed(4)})`;

/** The figure's box and its foot, the ring's width and its middle, and the name's size. */
const sizes = {
  soul: {
    box: between(172, 262),
    foot: between(54, 63),
    ring: between(70, 108),
    ground: between(60.75, 73.5),
    name: between(15, 18),
  },
  stephen: {
    box: between(214, 320),
    foot: between(55, 64),
    ring: between(104, 150),
    ground: between(65, 78.75),
    name: between(17, 22),
  },
} as const;
const lineHeight = between(270, 384);
const wordsHeight = between(40, 48);
const nameHeight = between(20, 26);

const styles = stylex.create({
  // To the page's own edges, so an arm that reaches out isn't cut off.
  scroller: {
    position: "relative",
    marginInline: `calc(-1 * ${size.appShellPageInline})`,
    overflowX: "auto",
    overflowY: "hidden",
    overscrollBehaviorX: "contain",
    scrollSnapType: { default: null, [media.maxSm]: "x mandatory" },
  },
  line: (
    room: string,
    columns: string,
    phoneColumns: string,
    width: string
  ) => ({
    "--room": { default: room, [media.maxSm]: PHONE_ROOM },
    display: "grid",
    gridTemplateColumns: { default: columns, [media.maxSm]: phoneColumns },
    boxSizing: "content-box",
    width: { default: width, [media.maxSm]: "max-content" },
    height: lineHeight,
    marginBlock: 0,
    marginInline: "auto",
    paddingBlock: 0,
    // On a phone the first and the last come to the middle too.
    paddingInline: {
      default: size.appShellPageInline,
      [media.maxSm]: `calc(50cqw + ${size.appShellPageInline} - ${PHONE_PLACE / 2}rem)`,
    },
    listStyle: "none",
    overflowX: "clip",
  }),
  place: { minWidth: 0, scrollSnapAlign: "center" },
  link: {
    position: "relative",
    display: "block",
    height: "100%",
    borderRadius: radius.xl,
    color: colors.foreground,
    fontFamily: font.sans,
    textAlign: "center",
    textDecorationLine: "none",
    outline: "none",
  },
  figure: (box: string, foot: string) => ({
    position: "absolute",
    insetInlineStart: "50%",
    insetBlockEnd: foot,
    width: box,
    height: box,
    translate: "-50% 0",
    pointerEvents: "none",
  }),
  // Never up against its neighbour's.
  words: {
    position: "absolute",
    insetInline: space["2"],
    insetBlockEnd: 0,
    height: wordsHeight,
  },
  // As wide as the name, for the ring round it.
  name: (fontSize: string) => ({
    width: "fit-content",
    maxWidth: "100%",
    marginInline: "auto",
    fontSize,
    lineHeight: nameHeight,
    letterSpacing: font.trackingUiTitle,
  }),
  // The whole of what it says from half the room on, and under that the short of it.
  whole: {
    maxHeight: `clamp(0px, (var(--room) - ${ROOM / 2}px) * 9999, 20px)`,
  },
  short: {
    maxHeight: `clamp(0px, (${ROOM / 2}px - var(--room)) * 9999, 20px)`,
  },
});

/** Which way, and how far, one looks at another so many places along. */
const towards = (places: number): number =>
  Math.sign(places) * Math.min(1, 0.55 + 0.15 * Math.abs(places));

const Place = ({
  soul,
  middle,
  inLine,
  entrance,
  onPoint,
}: {
  soul: Standing;
  /** Stephen's place. */
  middle: boolean;
  inLine: InLine;
  /** What it takes part in Stephen's hug with. */
  entrance: Entrance | undefined;
  onPoint: (on: boolean) => void;
}) => {
  const { id, name, line, short, design, asleep, to } = soul;
  const {
    box,
    foot,
    ring,
    ground,
    name: letters,
  } = sizes[middle ? "stephen" : "soul"];
  return (
    <li data-place={id} {...stylex.props(styles.place)}>
      <Link
        {...to}
        aria-label={line === "" ? name : `${name}, ${line}`}
        onBlur={() => {
          onPoint(false);
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) {
            onPoint(true);
          }
        }}
        onPointerEnter={({ pointerType }) => {
          // A finger points at nobody: it sweeps, or it presses.
          if (pointerType !== "touch") {
            onPoint(true);
          }
        }}
        onPointerLeave={() => {
          onPoint(false);
        }}
        {...stylex.props(styles.link, focusMarker, focusCarrier)}
      >
        <SoulRing
          colours={design.colours}
          ground={ground}
          shown={inLine.chosen}
          width={ring}
        />
        <span data-part="figure" {...stylex.props(styles.figure(box, foot))}>
          <SoulFigure
            asleep={asleep}
            design={design}
            entrance={entrance}
            inLine={inLine}
            size="fill"
          />
        </span>
        <span data-part="words" {...stylex.props(styles.words)}>
          <span
            {...stylex.props(
              look.line,
              look.medium,
              styles.name(letters),
              focusLabel
            )}
          >
            {name}
          </span>
          <span
            {...stylex.props(look.line, look.small, look.muted, styles.whole)}
          >
            {line}
          </span>
          <span
            {...stylex.props(look.line, look.tiny, look.muted, styles.short)}
          >
            {short}
          </span>
        </span>
      </Link>
    </li>
  );
};

/** `souls` on both sides of Stephen, the first of them nearest him. */
const roundStephen = (
  stephen: Standing,
  souls: readonly Standing[]
): Standing[] => [
  ...souls.filter((_, index) => index % 2 === 1).toReversed(),
  stephen,
  ...souls.filter((_, index) => index % 2 === 0),
];

/** Whose place is nearest the middle of what shows of `scroller`. */
const inTheMiddle = (scroller: HTMLElement): string | undefined => {
  const at = scroller.scrollLeft + scroller.clientWidth / 2;
  const off = (place: HTMLElement) =>
    Math.abs(place.offsetLeft + place.offsetWidth / 2 - at);
  const [nearest] = [
    ...scroller.querySelectorAll<HTMLElement>("[data-place]"),
  ].toSorted((a, b) => off(a) - off(b));
  return nearest?.dataset.place;
};

export const LineUp = ({
  label,
  you,
  stephen,
  souls,
}: {
  label: string;
  /** Whose line it is. */
  you: string;
  stephen: Standing;
  /** Nearest Stephen first. */
  souls: readonly Standing[];
}) => {
  const phone = useNarrow();
  const [pointed, setPointed] = useState<string>();
  const [middle, setMiddle] = useState<string>();
  const scroller = useRef<HTMLElement>(null);
  const edges = useScrollEdges({
    onChange: (found, element) => {
      markScrollEdges(found, element);
      setMiddle(inTheMiddle(element));
    },
  });
  const line = roundStephen(stephen, souls);
  const middleAt = line.indexOf(stephen);
  const hug = useHug(scroller, {
    you,
    // On a phone not two of them show whole.
    souls: phone ? [] : line.filter(({ id }) => id !== UNMADE),
    stephen: stephen.id,
    pointed: pointed !== undefined,
  });
  // Narrow, it is the middle one, unless the keyboard or a mouse is on another. While they hug each has
  // left its place: what is pointed at there is not who shows.
  const chosen =
    hug === undefined ? (pointed ?? (phone ? middle : undefined)) : undefined;
  const at = line.findIndex(({ id }) => id === chosen);
  const turn = !phone && at !== -1 && souls.length <= FEW;

  // Stephen in the middle of what shows, again when one joins or leaves.
  useLayoutEffect(() => {
    const box = scroller.current;
    const place = box?.querySelectorAll("li")[middleAt];
    if (box && place) {
      box.scrollLeft =
        place.offsetLeft + place.offsetWidth / 2 - box.clientWidth / 2;
    }
  }, [middleAt]);

  const wide = (soul: Standing) => (soul === stephen ? WIDER : 1);
  const places = souls.length + WIDER;
  return (
    <div
      ref={(element) => {
        scroller.current = element;
        return edges(element);
      }}
      {...stylex.props(styles.scroller, scrollbarHidden, edgeFade)}
    >
      <ul
        aria-label={label}
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(
          styles.line(
            `clamp(0px, 100cqw / ${places} - ${LEAST}px, ${ROOM}px)`,
            line.map((soul) => `minmax(0, ${wide(soul)}fr)`).join(" "),
            line.map((soul) => `${wide(soul) * PHONE_PLACE}rem`).join(" "),
            `max(min(100cqw, ${places * MOST}px), ${places * LEAST}px)`
          )
        )}
      >
        {line.map((soul, index) => (
          <Place
            entrance={hug?.get(soul.id)}
            inLine={{
              chosen: soul.id === chosen,
              toward: turn && index !== at ? towards(at - index) : undefined,
            }}
            key={soul.id}
            middle={soul === stephen}
            onPoint={(on) => {
              setPointed((was) => {
                if (on) {
                  return soul.id;
                }
                return was === soul.id ? undefined : was;
              });
            }}
            soul={soul}
          />
        ))}
      </ul>
    </div>
  );
};
