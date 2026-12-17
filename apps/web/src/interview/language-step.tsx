import { Heading } from "@grasp-os/ui/components/heading";
import { fadeIn, focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { FocusEvent, PointerEvent } from "react";

import { chooseLocale, keptLocale, localeNames } from "../i18n.ts";
import type { Locale } from "../i18n.ts";
import { FlagCloth } from "./flag-cloth.tsx";
import { useResearch } from "./research.tsx";
import { StephenSpot } from "./stephen-spot.tsx";

// The first step: the language they talk in, on five cards, each a flag
// over the language's own name. The sixth place in the grid is Stephen's:
// he waits there until a card is pointed at or reached with the keyboard,
// and hops onto it while its flag waves. He goes back as it is left, to
// the card that is chosen when one is. A press chooses, and takes him on
// to the next step. A finger has no hover: its press brings him to the
// card, and then on.

const styles = stylex.create({
  // Generous breathing room under the title so Stephen never collides with the heading even mid-hop.
  page: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "safe center",
    gap: { default: "4.75rem", [media.sm]: "6.5rem" },
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    boxSizing: "border-box",
    paddingInline: { default: space["4"], [media.sm]: space["8"] },
    paddingBlockStart: space["4"],
    paddingBlockEnd: { default: space["10"], [media.sm]: "5rem" },
    textAlign: "center",
  },
  intro: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
  },
  cards: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [media.sm]: "repeat(5, minmax(0, 1fr))",
    },
    columnGap: { default: space["3"], [media.sm]: space["4"] },
    rowGap: { default: space["4"], [media.sm]: space["4"] },
    width: "100%",
    maxWidth: "46rem",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  place: { position: "relative", display: "grid" },
  card: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: { default: space["2"], [media.sm]: space["3"] },
    boxSizing: "border-box",
    width: "100%",
    height: { default: "7.25rem", [media.sm]: "8.25rem" },
    margin: 0,
    padding: space["3"],
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.controlBorder,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: {
      default: colors.card,
      [media.hover]: {
        default: colors.card,
        ":hover": colors.muted,
      },
    },
    boxShadow: {
      default: "none",
      [media.hover]: {
        default: "none",
        ":hover": `0 6px 18px -4px ${colors.shadowColorSoft}`,
      },
    },
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    fontWeight: 500,
    lineHeight: font.textSmLine,
    cursor: "pointer",
    transitionProperty: {
      default: "background-color, box-shadow, border-color",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  // The brand's lime by day, its pine by night, with a soft accent edge instead of a harsh dark line.
  chosen: {
    borderColor: `light-dark(color-mix(in oklab, ${colors.brandPine} 32%, transparent), color-mix(in oklab, ${colors.brandMint} 55%, transparent))`,
    backgroundColor: `light-dark(${colors.brandLime}, ${colors.brandPine})`,
  },
  // On a card's top edge, to the right, where he covers neither its flag nor the name over him.
  onCard: {
    position: "absolute",
    insetInlineEnd: { default: "6px", [media.sm]: "8px" },
    // His box runs on a little under the ground he stands on.
    insetBlockEnd: {
      default: "calc(100% - 10px)",
      [media.sm]: "calc(100% - 11px)",
    },
    width: { default: "64px", [media.sm]: "76px" },
    height: { default: "64px", [media.sm]: "76px" },
  },
  atHome: {
    width: { default: "96px", [media.sm]: "112px" },
    height: { default: "96px", [media.sm]: "112px" },
  },
});

/** English, Dutch, German, Spanish, French: the order they are read in, whatever order the catalogs have. */
const order = ["en", "nl", "de", "es", "fr"] as const satisfies Locale[];
// Every language of the product has its card: one added there without a place here doesn't compile.
type Missing = Exclude<Locale, (typeof order)[number]>;
const cards: readonly ([Missing] extends [never] ? Locale : never)[] = order;

/** Long enough for him to land on a card before it takes him on. */
const landed = async (): Promise<void> => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  const { promise, resolve } = Promise.withResolvers<null>();
  window.setTimeout(() => {
    resolve(null);
  }, 420);
  await promise;
};

/**
 * The very first step: a press chooses the language and goes on to the
 * welcome in it; the header keeps the picker for later.
 */
export const LanguageStep = ({
  onPicked,
  onChosen,
}: {
  /** Called before the language changes, which draws the page afresh. */
  onPicked: () => void;
  /** Called once the language is in place, when the page is still the same one. */
  onChosen: () => void;
}) => {
  const { t } = useLingui();
  // The language they chose before, as they come back to the step; none on a first visit.
  const chosen = useResearch()?.locale ?? keptLocale();
  // The card under the pointer or the keyboard's focus: its flag waves.
  const [lit, setLit] = useState<Locale | null>(null);
  // The card he was last called to. Between two cards he waits, rather than set off home and back.
  const [called, setCalled] = useState<Locale | null>(null);
  const [picked, setPicked] = useState<Locale | null>(null);
  const selected = picked ?? chosen;
  const at = picked ?? called ?? chosen;
  const come = (code: Locale) => {
    setLit(code);
    setCalled(code);
  };
  const leave = (code: Locale) => {
    setLit((was) => (was === code ? null : was));
  };
  const pick = async (code: Locale): Promise<void> => {
    if (picked !== null) {
      return;
    }
    setPicked(code);
    if (at !== code) {
      await landed();
    }
    onPicked();
    try {
      await chooseLocale(code);
    } catch {
      // Its words didn't load: the cards stand as they were, to press again.
      setPicked(null);
      return;
    }
    onChosen();
  };
  return (
    <div {...stylex.props(styles.page, fadeIn)}>
      <div
        onPointerEnter={() => {
          setCalled(null);
        }}
        {...stylex.props(styles.intro)}
      >
        <StephenSpot
          here={at === null}
          id="home"
          layer="over"
          step="language"
          style={styles.atHome}
        />
        <Heading level={1} size="xl">{t`Pick your language`}</Heading>
      </div>
      <ul
        aria-label={t`Your language`}
        onPointerLeave={() => {
          setCalled(null);
        }}
        {...stylex.props(styles.cards)}
      >
        {cards.map((code) => (
          <li key={code} {...stylex.props(styles.place)}>
            <button
              {...(selected === code && { "aria-current": true })}
              onBlur={() => {
                leave(code);
                setCalled(null);
              }}
              onClick={() => {
                void pick(code);
              }}
              onFocus={(event: FocusEvent) => {
                // Only as the keyboard brings it: a press focuses a card too.
                if (event.target.matches(":focus-visible")) {
                  come(code);
                }
              }}
              onPointerEnter={(event: PointerEvent) => {
                // A finger scrolling past points at nothing.
                if (event.pointerType !== "touch") {
                  come(code);
                }
              }}
              onPointerLeave={() => {
                leave(code);
              }}
              type="button"
              {...stylex.props(
                styles.card,
                selected === code && styles.chosen,
                focusRing
              )}
            >
              <FlagCloth locale={code} waves={lit === code} />
              <span lang={code}>{localeNames[code]}</span>
            </button>
            <StephenSpot
              here={at === code}
              id={`card:${code}`}
              layer="over"
              step="language"
              style={styles.onCard}
            />
          </li>
        ))}
      </ul>
    </div>
  );
};
