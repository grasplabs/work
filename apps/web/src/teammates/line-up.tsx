import { bodyOf } from "@grasp-os/souls/design";
import type { SoulDesign } from "@grasp-os/souls/draw";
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
import { pressed } from "./quiet-rows.tsx";
import type { Leads } from "./quiet-rows.tsx";
import { useHug } from "./use-hug.ts";

// The person's Souls beside each other on the page itself, Stephen in their
// middle and a head taller. The one that is pointed at stands on its ring, and
// in a short line the others look its way. A press opens the chat with it. Each has the room its own body
// takes, and they stand as large as there is room for: in less than that they
// stand partly behind each other, and where even so they don't all fit, the
// line is swept sideways. On a phone it is one at a time: the one in the
// middle of the screen is the one that is pointed at.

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
  /** What a press does in place of going there. */
  onOpen?: (() => void) | undefined;
}

/** In a line of more Souls than this the others don't turn to the one pointed at. */
const FEW = 5;
/** In px: the side of a figure's box at its smallest and at its largest. */
const boxes = { soul: [172, 262], stephen: [224, 340] } as const;
/** How much room there is for them, from none to spare, in px. */
const ROOM = 54;
/** Between two of them, in px: at least, and where there is more than enough room. Stephen has more. */
const AIR = 16;
const STEPHENS_AIR = 36;
const SPACE = 48;
/** How wide the place of a slender one is at least, for its words, at its smallest and at its largest. */
const words = [96, 156] as const;
/** So much of its room each keeps where they stand behind each other. */
const BEHIND = 0.6;
/** On a phone: how large they stand, in px of that room, and what is between them. */
const PHONE = 4;
const PHONE_AIR = 6;

/** Of that room, in px, what Stephen takes while he stands alone: what comes under him shows too. */
const ALONE = 8;

/** From `small` px to `large`, by how much room there is. */
const between = (small: number, large: number): string =>
  `calc(${small}px + var(--room) * ${((large - small) / ROOM).toFixed(4)})`;

/** The figure's box and where its foot is, so that all stand on one line, and the name's size. */
const sizes = {
  soul: {
    box: between(...boxes.soul),
    foot: between(54, 63),
    name: between(15, 18),
  },
  stephen: {
    box: between(...boxes.stephen),
    foot: between(50, 57),
    name: between(17, 22),
  },
} as const;
/** The floor under the middle of each, where the ring lies. */
const ground = between(66.8, 82.4);
/** How high a line of its words is, in px: a second one goes on under the line-up. */
const WORDS_LINE = 20;
const lineHeight = between(270, 384);
const wordsHeight = between(40, 48);
const nameHeight = between(20, 26);

const styles = stylex.create({
  // To the page's own edges, so an arm that reaches out isn't cut off.
  scroller: {
    position: "relative",
    marginInline: `calc(-1 * ${size.appShellPageInline})`,
    marginBlockEnd: -WORDS_LINE,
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
    "--room": { default: room, [media.maxSm]: `${PHONE}px` },
    display: "grid",
    gridTemplateColumns: { default: columns, [media.maxSm]: phoneColumns },
    boxSizing: "content-box",
    width: { default: width, [media.maxSm]: "max-content" },
    height: lineHeight,
    marginBlock: 0,
    marginInline: "auto",
    paddingBlockStart: 0,
    paddingBlockEnd: WORDS_LINE,
    listStyle: "none",
    overflowX: "clip",
    // The light on the floor of those at its ends runs out at the page's edge.
    maskImage: `linear-gradient(to right, transparent, #000 ${size.appShellPageInline}, #000 calc(100% - ${size.appShellPageInline}), transparent)`,
  }),
  // On a phone the first and the last come to the middle too.
  ends: (first: number, last: number) => ({
    paddingInlineStart: {
      default: size.appShellPageInline,
      [media.maxSm]: `calc(50cqw + ${size.appShellPageInline} - ${first / 2}px)`,
    },
    paddingInlineEnd: {
      default: size.appShellPageInline,
      [media.maxSm]: `calc(50cqw + ${size.appShellPageInline} - ${last / 2}px)`,
    },
  }),
  // Who stands nearer to the middle stands before the next.
  place: (depth: number) => ({
    minWidth: 0,
    scrollSnapAlign: "center",
    zIndex: depth,
  }),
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
  // Its outline is in the middle of its place, whichever way it leans.
  stands: (off: string) => ({
    position: "absolute",
    insetInline: 0,
    insetBlock: 0,
    translate: off,
    pointerEvents: "none",
  }),
  figure: (box: string, foot: string) => ({
    position: "absolute",
    insetInlineStart: "50%",
    insetBlockEnd: foot,
    width: box,
    height: box,
    translate: "-50% 0",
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
  // The whole of what it says, on two lines where it has to be, from half the room on, and under that the short of it.
  whole: {
    display: "-webkit-box",
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    maxHeight: `clamp(0px, (var(--room) - ${ROOM / 2}px) * 9999, ${2 * WORDS_LINE}px)`,
    textWrap: "balance",
  },
  short: {
    maxHeight: `clamp(0px, (${ROOM / 2}px - var(--room)) * 9999, 20px)`,
  },
});

/** Which way, and how far, one looks at another so many places along. */
const towards = (places: number): number =>
  Math.sign(places) * Math.min(1, 0.55 + 0.15 * Math.abs(places));

/** How wide its place is at its smallest, on a phone and at its largest, in px: its body, and some air. */
const widthsOf = ({ design }: Standing, middle: boolean) => {
  const { wide } = bodyOf(design);
  const [small, large] = boxes[middle ? "stephen" : "soul"];
  const [least, most] = words;
  const air = middle ? STEPHENS_AIR : AIR;
  return {
    small: Math.max(least, wide * small + air),
    narrow: wide * (small + ((large - small) * PHONE) / ROOM) + PHONE_AIR,
    large: Math.max(most, wide * large + air),
  };
};

const Place = ({
  soul,
  middle,
  depth,
  inLine,
  onPoint,
}: {
  soul: Standing;
  /** Stephen's place. */
  middle: boolean;
  /** How far before the others it stands. */
  depth: number;
  inLine: InLine;
  onPoint: (on: boolean) => void;
}) => {
  const { id, name, line, short, design, asleep, to, onOpen } = soul;
  const { box, foot, name: letters } = sizes[middle ? "stephen" : "soul"];
  const { off, floor } = bodyOf(design);
  return (
    <li data-place={id} {...stylex.props(styles.place(depth))}>
      <Link
        {...to}
        aria-label={line === "" ? name : `${name}, ${line}`}
        onClick={pressed(onOpen)}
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
        <span {...stylex.props(styles.stands(`calc(${box} * ${-off})`))}>
          <SoulRing
            colours={design.colours}
            ground={ground}
            shown={inLine.chosen}
            width={`calc(${box} * ${(floor + 0.16).toFixed(3)})`}
          />
          <span {...stylex.props(styles.figure(box, foot))}>
            <SoulFigure
              asleep={asleep}
              design={design}
              inLine={inLine}
              size="fill"
            />
          </span>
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
          <span {...stylex.props(look.small, look.muted, styles.whole)}>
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
  const hugging = useHug(scroller, {
    you,
    // On a phone not two of them show whole.
    souls: phone ? [] : line,
    stephen: stephen.id,
    pointed: pointed !== undefined,
  });
  // Narrow, it is the middle one, unless the keyboard or a mouse is on another. While they hug each has
  // left its place: what is pointed at there is not who shows.
  const chosen = hugging
    ? undefined
    : (pointed ?? (phone ? middle : undefined));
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

  const widths = line.map((soul) => widthsOf(soul, soul === stephen));
  const add = (of: (each: (typeof widths)[number]) => number): number =>
    Math.round(widths.reduce((sum, each) => sum + of(each), 0));
  /** What they take at their smallest, and how much more for each px of room. */
  const least = add(({ small }) => small);
  const more = add(({ small, large }) => large - small) / ROOM;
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
            `clamp(0px, (100cqw - ${least}px) / ${more.toFixed(3)}, ${souls.length === 0 ? ALONE : ROOM}px)`,
            widths
              .map(({ large }) => `minmax(0, ${Math.round(large)}fr)`)
              .join(" "),
            widths.map(({ narrow }) => `${Math.round(narrow)}px`).join(" "),
            `max(min(100cqw, ${add(({ large }) => large + SPACE)}px), ${add(({ small }) => BEHIND * small)}px)`
          ),
          styles.ends(
            Math.round(widths[0]?.narrow ?? 0),
            Math.round(widths.at(-1)?.narrow ?? 0)
          )
        )}
      >
        {line.map((soul, index) => (
          <Place
            depth={line.length - Math.abs(index - middleAt)}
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
