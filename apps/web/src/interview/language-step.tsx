import { Text } from "@grasp-os/ui/components/text";
import { fadeIn, focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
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
import { Title } from "./title.tsx";
import { surface } from "./tray-styles.ts";

// The first step: the language they talk in, on five tiles in one tray, each
// a flag over the language's own name. Stephen rests centered above the heading,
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
    textAlign: "center",
  },
  intro: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["2"],
  },
  // The tray, its five tiles in one row; two and two on a phone, with the last across.
  cards: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [media.sm]: "repeat(5, minmax(0, 1fr))",
    },
    flexShrink: 0,
    width: "100%",
    margin: 0,
    listStyle: "none",
  },
  place: {
    display: "grid",
    gridColumn: {
      default: null,
      ":last-child": { default: "1 / -1", [media.sm]: "auto" },
    },
  },
  card: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: space["3"],
    width: "100%",
    height: { default: "7rem", [media.sm]: "8.5rem" },
    margin: 0,
    padding: space["3"],
    borderColor: {
      default: colors.border,
      [media.hover]: {
        default: colors.border,
        ":hover": colors.controlBorderHover,
      },
    },
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    fontWeight: font.weightMedium,
    lineHeight: font.textSmLine,
    cursor: "pointer",
    transitionProperty: {
      default: "border-color",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  // Told by a firmer edge alone.
  chosen: { borderColor: colors.mutedForeground },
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
    <div data-stephen-room="" {...stylex.props(styles.page, fadeIn)}>
      <div {...stylex.props(styles.intro)}>
        <StephenSpot here id="home" step="language" style={styles.atHome} />
        <Title>{t`Pick your language`}</Title>
        <Text color="muted">{t`A spoken interview about your work`}</Text>
      </div>
      <ul
        aria-label={t`Your language`}
        {...stylex.props(surface.tray, styles.cards)}
      >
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
                surface.block,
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
    </div>
  );
};
