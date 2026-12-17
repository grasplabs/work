import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import {
  colors,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { StephenSpot } from "./stephen-spot.tsx";
import type { WelcomeDirection } from "./welcome-direction.ts";

// The welcome in three directions, the same words in each (start.tsx),
// while one is being chosen:
//   1 Quiet page: one centred column, set as a title page is.
//   2 Folded letter: a sheet folded once, the words over the crease and the
//     answer under it; Stephen stands on its top edge.
//   3 Same room: Stephen as large as someone across the table, the words at
//     his feet's height beside him.

/** What the welcome says, whatever it looks like. */
export interface WelcomeWords {
  /** The title, in its two lines. */
  lines: readonly string[];
  lead: ReactNode;
  /** The yes and "Not right now". */
  reply: ReactNode;
  /** What becomes of their answers. */
  answers: ReactNode;
}

/** A laptop's low window: he and the gaps draw in, so the whole of it is seen at once. */
const low = "@media (max-height: 720px)";

/**
 * What Stephen's box has under the ground he stands on: the rest of `stephenGround`
 * (stephen-actor.tsx), written out as StyleX reads no value of another module's.
 */
const underFeet = 0.145;

// ---- The title on two whole lines ----

const titleStyles = stylex.create({
  // The room it is measured in: all of its column, however short its words.
  room: { width: "100%" },
  line: { display: { default: "inline", [media.sm]: "block" } },
  whole: { whiteSpace: { default: null, [media.sm]: "nowrap" } },
});

/** The title's sizes, from the largest: a step down before a line of it would break. */
const titleSizes = ["xl", "lg", "default"] as const;
const sizeNames: readonly string[] = titleSizes;

const nothing = (): void => {
  // No title to measure.
};

/**
 * The title's size: the largest at which each of its two lines stands whole
 * in the room. A new width of the room starts again from the largest; a
 * line that runs over takes the next size down. On a phone the lines are
 * one run of words, which never runs over.
 */
const useTitleSize = () => {
  const [step, setStep] = useState(0);
  const firstLine = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const title = firstLine.current?.parentElement;
    const room = title?.parentElement;
    if (
      title === null ||
      title === undefined ||
      room === null ||
      room === undefined
    ) {
      return nothing;
    }
    // The room's width, not the title's: the title is only as wide as its words.
    let width = -1;
    const runsOver = (): boolean =>
      [...title.children].some((line) => line.scrollWidth > line.clientWidth);
    const fit = (): void => {
      const at = sizeNames.indexOf(title.dataset.size ?? "");
      if (room.clientWidth !== width && at > 0) {
        width = room.clientWidth;
        setStep(0);
        return;
      }
      width = room.clientWidth;
      if (runsOver()) {
        setStep(Math.min(at + 1, titleSizes.length - 1));
      }
    };
    const watch = new ResizeObserver(fit);
    watch.observe(room);
    watch.observe(title);
    let current = true;
    // The serif arrives after the first measure, a little wider or narrower: measured again.
    const settle = async (): Promise<void> => {
      try {
        await document.fonts.ready;
      } catch {
        // A page without the fonts' API measures once, as it is.
        return;
      }
      if (current) {
        width = -1;
        fit();
      }
    };
    void settle();
    return () => {
      current = false;
      watch.disconnect();
    };
  }, []);
  return {
    size: titleSizes[step] ?? "xl",
    // At the smallest size a line that still runs over wraps, rather than leave the window.
    whole: step < titleSizes.length - 1,
    firstLine,
  };
};

/** The title's two lines, each whole from a small laptop up; on a phone one balanced run. */
const Title = ({ lines }: { lines: readonly string[] }) => {
  const { size, whole, firstLine } = useTitleSize();
  return (
    <div {...stylex.props(titleStyles.room)}>
      <Heading level={1} size={size}>
        {lines.map((line, at) => (
          <span
            key={line}
            ref={at === 0 ? firstLine : undefined}
            {...stylex.props(titleStyles.line, whole && titleStyles.whole)}
          >
            {/* On a phone the two lines are one run of words: a space between them. */}
            {at === 0 ? "" : " "}
            {line}
          </span>
        ))}
      </Heading>
    </div>
  );
};

// ---- 1. Quiet page ----

const quiet = stylex.create({
  page: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "safe center",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    boxSizing: "border-box",
    paddingInline: { default: space["5"], [media.sm]: space["10"] },
    // The header's height again under it, so the words stand in the window's middle and Stephen
    // where he stood over the languages.
    paddingBlockEnd: {
      default: "4rem",
      [media.sm]: { default: "7.5rem", [low]: space["10"] },
    },
    textAlign: "center",
  },
  column: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    width: "100%",
    maxWidth: "48rem",
  },
  stephen: {
    width: {
      default: "112px",
      [media.sm]: { default: "128px", [low]: "96px" },
    },
    height: {
      default: "112px",
      [media.sm]: { default: "128px", [low]: "96px" },
    },
    marginBlockEnd: space["2"],
  },
  lead: {
    maxWidth: "33rem",
    marginBlockStart: space["4"],
    textWrap: "balance",
  },
  reply: {
    width: "100%",
    marginBlockStart: { default: space["8"], [low]: space["6"] },
  },
  answers: {
    maxWidth: { default: "22rem", [media.sm]: "none" },
    marginBlockStart: { default: space["8"], [low]: space["6"] },
    textWrap: "balance",
  },
});

const QuietPage = ({ lines, lead, reply, answers }: WelcomeWords) => (
  <div {...stylex.props(quiet.page)}>
    <div {...stylex.props(quiet.column)}>
      <StephenSpot
        id="welcome"
        layer="over"
        step="welcome"
        style={quiet.stephen}
      />
      <Title lines={lines} />
      <div {...stylex.props(quiet.lead)}>
        <Text as="div" size="lg">
          {lead}
        </Text>
      </div>
      <div {...stylex.props(quiet.reply)}>{reply}</div>
      <div {...stylex.props(quiet.answers)}>
        <Text as="div" color="muted" size="sm">
          {answers}
        </Text>
      </div>
    </div>
  </div>
);

// ---- 2. Folded letter ----

/** The paper's tooth: fractal noise, tiled, at the strength it is seen at. */
const tooth = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='t'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='1.2' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0.5 0 0 0 0 0.5 0 0 0 0 0.5 0.34 0 0 0 -0.1'/%3E%3C/filter%3E%3Crect width='180' height='180' filter='url%28%23t%29'/%3E%3C/svg%3E")`;
const ink = (strength: number) =>
  `color-mix(in oklab, ${colors.brandNight} ${strength}%, transparent)`;

const letter = stylex.create({
  page: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "safe center",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    boxSizing: "border-box",
    paddingInline: { default: space["4"], [media.sm]: space["10"] },
    // His height over the sheet, which he stands on.
    paddingBlockStart: { default: "6rem", [media.sm]: "7rem" },
    paddingBlockEnd: {
      default: space["8"],
      [media.sm]: { default: "6rem", [low]: space["8"] },
    },
  },
  sheet: {
    position: "relative",
    flexShrink: 0,
    width: "100%",
    maxWidth: "45rem",
  },
  stephen: {
    position: "absolute",
    width: { default: "112px", [media.sm]: "136px" },
    height: { default: "112px", [media.sm]: "136px" },
    insetInlineEnd: { default: space["3"], [media.sm]: space["10"] },
    // His feet on the edge of the sheet, a little over its box as the paper leans.
    insetBlockEnd: {
      default: `calc(100% - 112px * ${underFeet} + 2px)`,
      [media.sm]: `calc(100% - 136px * ${underFeet} + 2px)`,
    },
  },
  // Either side of the fold, its paper drawn behind the words: each half leans a little towards
  // whoever reads it, so the sheet is at its narrowest at the crease, and the words stay flat.
  half: {
    position: "relative",
    isolation: "isolate",
    paddingInline: { default: space["6"], [media.sm]: "3.5rem" },
    "::before": {
      content: '""',
      position: "absolute",
      inset: 0,
      zIndex: -1,
      backgroundColor: `light-dark(${colors.card}, color-mix(in oklab, ${colors.brandPine} 34%, ${colors.card}))`,
    },
  },
  // It turns from the light as it nears the crease.
  upper: {
    paddingBlockStart: { default: space["8"], [media.sm]: "3.25rem" },
    paddingBlockEnd: { default: space["7"], [media.sm]: space["10"] },
    "::before": {
      transform: "perspective(1200px) rotateX(-2.5deg)",
      transformOrigin: "50% 100%",
      borderStartStartRadius: radius.xs,
      borderStartEndRadius: radius.xs,
      backgroundImage: `linear-gradient(to top, light-dark(${ink(5)}, rgb(0 0 0 / 0.22)), transparent 3.5rem), ${tooth}`,
      boxShadow: `inset 0 1px 0 light-dark(white, rgb(255 255 255 / 0.12)), 0 0 0 0.5px ${ink(10)}, 0 8px 28px -10px light-dark(${ink(12)}, rgb(0 0 0 / 0.4))`,
    },
  },
  // It catches the light there, and carries the sheet's thickness and its shadow.
  lower: {
    paddingBlockStart: { default: space["7"], [media.sm]: space["8"] },
    paddingBlockEnd: { default: space["7"], [media.sm]: space["8"] },
    "::before": {
      transform: "perspective(1200px) rotateX(2.5deg)",
      transformOrigin: "50% 0%",
      borderEndStartRadius: radius.xs,
      borderEndEndRadius: radius.xs,
      backgroundImage: `linear-gradient(to bottom, light-dark(rgb(255 255 255 / 0.9), rgb(255 255 255 / 0.035)), transparent 3rem), linear-gradient(light-dark(${ink(1.5)}, transparent), light-dark(${ink(1.5)}, transparent)), ${tooth}`,
      boxShadow: [
        `0 0.5px 0 0.5px ${ink(10)}`,
        `0 1px 0 light-dark(${ink(16)}, black)`,
        `0 3px 5px -1px ${ink(8)}`,
        `0 20px 36px -14px light-dark(${ink(18)}, rgb(0 0 0 / 0.55))`,
        `0 48px 80px -32px light-dark(${ink(26)}, rgb(0 0 0 / 0.6))`,
      ].join(", "),
    },
  },
  // Pressed into the paper: the light catches the lower edge of every letter.
  pressed: {
    textShadow:
      "0 1px 0 light-dark(rgb(255 255 255 / 0.95), rgb(0 0 0 / 0.55))",
  },
  lead: { marginBlockStart: space["4"], textWrap: "balance" },
  answers: { marginBlockStart: space["6"], textWrap: "balance" },
});

const FoldedLetter = ({ lines, lead, reply, answers }: WelcomeWords) => (
  <div {...stylex.props(letter.page)}>
    <div {...stylex.props(letter.sheet)}>
      <StephenSpot
        id="welcome:letter"
        layer="over"
        step="welcome"
        style={letter.stephen}
      />
      <div {...stylex.props(letter.half, letter.upper, letter.pressed)}>
        <Title lines={lines} />
        <div {...stylex.props(letter.lead)}>
          <Text as="div" size="lg">
            {lead}
          </Text>
        </div>
      </div>
      <div {...stylex.props(letter.half, letter.lower)}>
        {reply}
        <div {...stylex.props(letter.answers, letter.pressed)}>
          <Text as="div" color="muted" size="sm">
            {answers}
          </Text>
        </div>
      </div>
    </div>
  </div>
);

// ---- 3. Same room ----

/** His box, beside the words and, on a narrow window, over them. */
const besideWords = "min(37vw, 60svh, 37rem)";
const overWords = "min(68vw, 38svh, 26rem)";
/** What his box has under the ground he stands on. */
const underGround = (box: string) => `calc(${box} * ${-underFeet})`;

const room = stylex.create({
  page: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.lg]: "minmax(0, 1fr) auto",
    },
    gridTemplateRows: { default: "1fr auto auto", [media.lg]: "1fr auto" },
    flexGrow: 1,
    minHeight: 0,
    overflowX: "hidden",
    overflowY: "auto",
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "100rem",
    marginInline: "auto",
    // The header's own edges: the words start under Grasp's mark.
    paddingInline: { default: space["5"], [media.sm]: space["10"] },
    paddingBlockEnd: {
      default: `max(${space["5"]}, env(safe-area-inset-bottom))`,
      [media.sm]: { default: space["10"], [low]: space["6"] },
    },
  },
  stephen: {
    gridColumn: { default: "1", [media.lg]: "2" },
    gridRow: "1",
    alignSelf: "end",
    justifySelf: "end",
    width: { default: overWords, [media.lg]: besideWords },
    height: { default: overWords, [media.lg]: besideWords },
    marginBlockEnd: {
      default: underGround(overWords),
      [media.lg]: underGround(besideWords),
    },
    // On a narrow window the sphere, not its box, stands against the page's edge.
    marginInlineEnd: {
      default: `calc(${overWords} * -0.155)`,
      [media.lg]: "1vw",
    },
  },
  words: {
    gridColumn: "1",
    gridRow: { default: "2", [media.lg]: "1" },
    alignSelf: "end",
    paddingBlockStart: { default: space["6"], [media.lg]: "0" },
  },
  // Larger than any title of the product: here the page is the title. In Damsko's serif, as its
  // titles are drawn.
  title: {
    margin: 0,
    maxWidth: "13em",
    color: colors.foreground,
    fontFamily: font.serif,
    fontSize: {
      default: "clamp(2.25rem, 10.5vw, 3.5rem)",
      [media.lg]: "clamp(3rem, min(4.9vw, 9svh), 5.25rem)",
    },
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingTitle,
    lineHeight: 1.04,
    overflowWrap: "break-word",
    textWrap: "balance",
  },
  lead: {
    maxWidth: "31rem",
    marginBlockStart: { default: space["4"], [media.lg]: space["6"] },
    textWrap: "balance",
  },
  reply: { marginBlockStart: { default: space["6"], [media.lg]: space["8"] } },
  answers: {
    gridColumn: "1 / -1",
    gridRow: { default: "3", [media.lg]: "2" },
    paddingBlockStart: { default: space["6"], [media.lg]: space["12"] },
    textWrap: "pretty",
  },
});

const SameRoom = ({ lines, lead, reply, answers }: WelcomeWords) => (
  <div {...stylex.props(room.page)}>
    <StephenSpot
      id="welcome:room"
      layer="over"
      step="welcome"
      style={room.stephen}
    />
    <div {...stylex.props(room.words)}>
      <h1 {...stylex.props(room.title)}>{lines.join(" ")}</h1>
      <div {...stylex.props(room.lead)}>
        <Text as="div" size="lg">
          {lead}
        </Text>
      </div>
      <div {...stylex.props(room.reply)}>{reply}</div>
    </div>
    <div {...stylex.props(room.answers)}>
      <Text as="div" color="muted" size="sm">
        {answers}
      </Text>
    </div>
  </div>
);

export const welcomeLayouts: Record<
  WelcomeDirection,
  (words: WelcomeWords) => ReactNode
> = { 1: QuietPage, 2: FoldedLetter, 3: SameRoom };
