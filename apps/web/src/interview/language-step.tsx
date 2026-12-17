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
import { BandNote } from "./band.tsx";
import { FlagCloth } from "./flag-cloth.tsx";
import { useResearch } from "./research.tsx";
import { StephenSpot } from "./stephen-spot.tsx";

// The first step: the language they talk in, on five cards, each a flag
// over the language's own name. Stephen rests centered above the heading,
// watching as the pointer moves across the cards while the hovered flag
// waves. A press chooses the language and carries him straight onto the
// welcome screen.

const styles = stylex.create({
  page: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "safe center",
    gap: { default: space["6"], [media.sm]: space["8"] },
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    boxSizing: "border-box",
    paddingInline: { default: space["4"], [media.sm]: space["8"] },
    // As much again under them as the header takes above, so they stand in the sheet's middle.
    paddingBlockEnd: { default: space["5"], [media.sm]: "4.5rem" },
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
      default: `0 2px 10px -2px ${colors.shadowColorSoft}`,
      [media.hover]: {
        default: `0 2px 10px -2px ${colors.shadowColorSoft}`,
        ":hover": `0 8px 22px -6px ${colors.shadowColorSoft}`,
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
  atHome: {
    width: { default: "92px", [media.sm]: "128px" },
    height: { default: "92px", [media.sm]: "128px" },
  },
});

/** English, Dutch, German, Spanish, French: the order they are read in, whatever order the catalogs have. */
const order = ["en", "nl", "de", "es", "fr"] as const satisfies Locale[];
// Every language of the product has its card: one added there without a place here doesn't compile.
type Missing = Exclude<Locale, (typeof order)[number]>;
const cards: readonly ([Missing] extends [never] ? Locale : never)[] = order;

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
  const [picked, setPicked] = useState<Locale | null>(null);
  const selected = picked ?? chosen;
  const leave = (code: Locale) => {
    setLit((was) => (was === code ? null : was));
  };
  const pick = async (code: Locale): Promise<void> => {
    if (picked !== null) {
      return;
    }
    setPicked(code);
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
      <div {...stylex.props(styles.intro)}>
        <StephenSpot
          here
          id="home"
          layer="over"
          step="language"
          style={styles.atHome}
        />
        <Heading level={1} size="xl">{t`Pick your language`}</Heading>
      </div>
      <ul aria-label={t`Your language`} {...stylex.props(styles.cards)}>
        {cards.map((code) => (
          <li key={code} {...stylex.props(styles.place)}>
            <button
              {...(selected === code && { "aria-current": true })}
              onBlur={() => {
                leave(code);
              }}
              onClick={() => {
                void pick(code);
              }}
              onFocus={(event: FocusEvent) => {
                // Only as the keyboard brings it: a press focuses a card too.
                if (event.target.matches(":focus-visible")) {
                  setLit(code);
                }
              }}
              onPointerEnter={(event: PointerEvent) => {
                // A finger scrolling past points at nothing.
                if (event.pointerType !== "touch") {
                  setLit(code);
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
          </li>
        ))}
      </ul>
      {/* The band stands from here on, so the welcome comes without moving anything. */}
      <BandNote>{t`A spoken interview about your work`}</BandNote>
    </div>
  );
};
