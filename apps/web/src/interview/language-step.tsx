import { Text } from "@grasp-os/ui/components/text";
import { fadeIn, focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { FocusEvent, PointerEvent } from "react";

import { chooseLocale, keptLocale, localeNames } from "../i18n.ts";
import type { Locale } from "../i18n.ts";
import { FlagFor } from "../onboarding/language-picker.tsx";
import { useShell } from "./band.tsx";
import { FlagCloth } from "./flag-cloth.tsx";
import { ground } from "./interview.stylex.ts";
import { useResearch } from "./research.tsx";
import { StephenSpot } from "./stephen-spot.tsx";
import { Title } from "./title.tsx";
import { surface } from "./tray-styles.ts";

// The first step: the language they talk in, on five tiles in the tray, each
// a flag over the language's own name; on a phone a plain list under the
// heading, a small flag before each name (Ruben, 2026-12-17: small and clean). Stephen rests centered above the heading,
// watching as the pointer moves across the cards while the hovered flag
// waves. A press chooses the language and carries him straight onto the
// welcome screen.

/** Smaller on a laptop's low window, where the tiles need the room. */
const homeSide = {
  default: "128px",
  "@container interview (max-height: 47.5rem)": {
    default: "92px",
    "@container interview (max-height: 40rem)": {
      default: "64px",
      [media.sm]: "92px",
    },
  },
};

const styles = stylex.create({
  // His question in a block of its own, over the tiles; scrolled as one where a window is low.
  page: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "safe center",
    gap: { default: space["4"], [media.sm]: space["2"] },
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    textAlign: "center",
  },
  intro: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: space["2"],
    flexGrow: { default: 0, [media.sm]: 1 },
    flexShrink: 0,
    padding: space["4"],
  },
  // The five tiles in one row; on a phone five rows.
  cards: {
    display: "grid",
    gap: { default: 0, [media.sm]: space["2"] },
    padding: 0,
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.sm]: "repeat(5, minmax(0, 1fr))",
    },
    flexShrink: 0,
    width: "100%",
    maxWidth: { default: "16rem", [media.sm]: "none" },
    marginBlock: 0,
    marginInline: "auto",
    listStyle: "none",
  },
  place: {
    display: "grid",
    borderColor: ground.edge,
    borderStyle: "solid",
    borderWidth: 0,
    borderBlockStartWidth: {
      default: size.hairline,
      ":first-child": 0,
      [media.sm]: 0,
    },
  },
  card: {
    display: "flex",
    flexDirection: { default: "row", [media.sm]: "column" },
    alignItems: "center",
    justifyContent: { default: "flex-start", [media.sm]: "center" },
    gap: space["3"],
    width: "100%",
    height: { default: "3rem", [media.sm]: "8.5rem" },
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
  small: { display: { default: "inline-flex", [media.sm]: "none" } },
  cloth: { display: { default: "none", [media.sm]: "block" } },
  atHome: {
    width: homeSide,
    height: homeSide,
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
  useShell();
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
      <div {...stylex.props(surface.block, styles.intro)}>
        <StephenSpot here id="home" step="language" style={styles.atHome} />
        <Title>{t`Pick your language`}</Title>
        <Text color="muted">{t`A spoken interview about your work`}</Text>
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
                surface.block,
                styles.card,
                selected === code && styles.chosen,
                focusRing
              )}
            >
              <span {...stylex.props(styles.small)}>
                <FlagFor locale={code} />
              </span>
              <span {...stylex.props(styles.cloth)}>
                <FlagCloth locale={code} waves={lit === code} />
              </span>
              <span lang={code}>{localeNames[code]}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};
