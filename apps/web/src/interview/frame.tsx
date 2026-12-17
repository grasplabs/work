import { Icon } from "@grasp-os/ui/lib/icons";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { GraspLogo } from "../connections/brand-logos.ts";
import { LightDarkButton } from "../frame/light-dark-button.tsx";
import { TopErrorBar } from "../frame/top-error.tsx";
import { LanguagePicker } from "../onboarding/language-picker.tsx";
import { StartOver } from "../onboarding/start-over.tsx";
import { BandContext } from "./band.tsx";
import { StephenSpot } from "./stephen-spot.tsx";
import { StephenStage } from "./stephen-stage.tsx";

// The frame every screen of someone's interview link stands in, full
// screen, outside the app: one soft block as large as the window. A mat of
// mint, as wide at the top as at the sides; on it a sheet with round
// corners, with Grasp's mark and the few controls in its top edge and the
// screen under them; and under the sheet the mat's wider band, where a
// screen puts its promise and its presses (band.tsx). From the languages
// to the goodbye only what is on the sheet and in the band changes.

// A phone keyboard can shrink just the visual viewport, leaving dvh and media
// queries unchanged. Keep pinch zoom independent of the page layout.
const visibleHeight = () => {
  const viewport = window.visualViewport;
  return viewport?.scale === 1 ? viewport.height : null;
};

const watchViewport = (resize: () => void) => {
  const viewport = window.visualViewport;
  viewport?.addEventListener("resize", resize);
  return () => viewport?.removeEventListener("resize", resize);
};

const touch = "@media (pointer: coarse) and (min-width: 23rem)";
const short = "@container interview (max-height: 32rem)";

/** How much of the mat shows round the sheet. */
const rim = { default: "0.5rem", [media.sm]: "0.875rem" };
const corner = `calc(${radius["2xl"]} * 1.5)`;

const styles = stylex.create({
  visible: (height: number) => ({ maxHeight: height }),
  frame: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, 1fr) auto",
    boxSizing: "border-box",
    height: "100dvh",
    paddingBlockStart: rim,
    paddingInline: rim,
    containerType: "size",
    containerName: "interview",
    overflow: "hidden",
    // Over Stephen, or under him (stephen-stage.tsx).
    position: "relative",
    zIndex: 1,
    isolation: "isolate",
    color: colors.bodyForeground,
  },
  // The mat is drawn round the sheet, never under it: Stephen may stand behind what is on the
  // sheet, and the sheet's own ground is the stage's, behind him.
  mat: {
    gridArea: "1 / 1",
    zIndex: 0,
    pointerEvents: "none",
    borderRadius: corner,
    cornerShape: radius.shape,
    boxShadow: `inset 0 0 0 1px light-dark(color-mix(in oklab, ${colors.brandPine} 7%, transparent), color-mix(in oklab, ${colors.brandMint} 12%, transparent)), 0 0 0 100vmax light-dark(color-mix(in oklab, ${colors.brandPine} 5%, color-mix(in oklab, ${colors.brandSea} 40%, ${colors.background})), color-mix(in oklab, ${colors.brandPine} 42%, ${colors.background}))`,
  },
  // Over the band, so the guide's light (guide.tsx), drawn from here, dims the band with the rest.
  sheet: {
    gridArea: "1 / 1",
    position: "relative",
    zIndex: 1,
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    // Never scrolled, not even by a focus moving to what is cut off.
    overflow: "clip",
    borderRadius: corner,
    cornerShape: radius.shape,
  },
  // Every error is said at the sheet's very top, above the header.
  errors: { position: "relative", zIndex: 2, flexShrink: 0 },
  header: {
    position: "relative",
    zIndex: 1,
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    minHeight: { default: "3.5rem", [media.sm]: "4.5rem", [short]: "3rem" },
    paddingInline: { default: space["4"], [media.sm]: space["6"] },
  },
  // The header's controls: one quiet family, one gap.
  end: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    columnGap: { default: space["1"], [touch]: space["3"] },
    // Damsko extends each touch target halfway into the gap.
    "--tap-room-inline": {
      default: `calc(${space["1"]} / 2)`,
      [touch]: `calc(${space["3"]} / 2)`,
    },
    rowGap: space["3"],
  },
  tool: { display: "inline-flex" },
  // Where Stephen waits while a screen has no place for him: beside the mark, taking no room of its own.
  aside: {
    position: "absolute",
    insetBlockStart: "50%",
    insetInlineStart: `calc(100% + ${space["1"]})`,
    width: "52px",
    height: "52px",
    marginBlockStart: "-26px",
  },
  // The website's mark, as the sign-in page has it.
  brand: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    [iconVars.size]: "21px",
    color: colors.foreground,
    fontFamily: font.sans,
  },
  main: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  // As tall with nothing in it, so no screen moves the sheet's edge as it comes.
  band: {
    position: "relative",
    zIndex: 0,
    display: "flex",
    flexDirection: { default: "column", [media.md]: "row" },
    alignItems: "center",
    justifyContent: { default: "center", [media.md]: "space-between" },
    columnGap: space["8"],
    rowGap: space["3"],
    boxSizing: "border-box",
    minHeight: { default: "3.5rem", [media.md]: "5rem", [short]: "3rem" },
    paddingBlock: { default: space["3"], [short]: space["2"] },
    paddingInline: { default: space["2"], [media.sm]: space["6"] },
  },
});

/**
 * The size of every tool in the header, all Damsko's `sm` (32), as the
 * setup's bar has them (onboarding/calm-frame.tsx): the language, light or
 * dark, and what a screen adds (`actions`). Every tool takes its size from
 * here, never its own, so they can't drift apart.
 */
export const tool = {
  button: "icon-sm",
  select: "sm",
} as const;

/**
 * Whose light or dark the header keeps: the link opens outside the app,
 * before and after signing in, without the account's id, so the choice
 * made here is this browser's for the interview.
 */
const themeOwner = "interview";

/** The frame: the mat, the sheet with the header and the screen on it, and the band under it. */
export const Frame = ({
  language = true,
  startOver = true,
  actions,
  scene,
  children,
}: {
  /** Which screen this is, as far as a change of it should be seen: once it changes, each screen fades in. */
  scene?: string;
  /** The header's language picker; not on the screen where the language is first picked. */
  language?: boolean;
  /** Only the company onboarding flow can be reset on a local stack. */
  startOver?: boolean;
  /** More at the header's end, after the language and light or dark, as the setup's bar ends with its way out. */
  actions?: ReactNode;
  children: ReactNode;
}) => {
  // The screen it opened on is there at once; after a change (a pause, back from it), each fades in.
  const [seen, setSeen] = useState({ scene, moved: false });
  const [band, setBand] = useState<HTMLElement | null>(null);
  const height = useSyncExternalStore(watchViewport, visibleHeight, () => null);
  if (seen.scene !== scene) {
    setSeen({ scene, moved: true });
  }
  return (
    <StephenStage>
      <div
        {...stylex.props(
          styles.frame,
          height !== null && styles.visible(height)
        )}
      >
        <div aria-hidden="true" {...stylex.props(styles.mat)} />
        <div {...stylex.props(styles.sheet)}>
          <div {...stylex.props(styles.errors)}>
            <TopErrorBar />
          </div>
          <header {...stylex.props(styles.header)}>
            {/* Grasp's mark alone: "Grasp" is its name. */}
            <span {...stylex.props(styles.brand)}>
              <Icon icon={GraspLogo} label="Grasp" />
              <StephenSpot
                fallback
                id="aside"
                step="aside"
                style={styles.aside}
              />
            </span>
            <div {...stylex.props(styles.end)}>
              {/* Its own box, so the guide's light can find it (guide.tsx). */}
              {language ? (
                <span data-guide="language" {...stylex.props(styles.tool)}>
                  <LanguagePicker />
                </span>
              ) : null}
              <LightDarkButton owner={themeOwner} size={tool.button} />
              {startOver ? <StartOver size="icon-sm" /> : null}
              {actions}
            </div>
          </header>
          <main
            key={scene}
            {...stylex.props(styles.main, seen.moved && fadeIn)}
          >
            {/* The screen comes once its band is there, before anything is painted: what it puts
                in the band is on the page with it, for a cursor to stand in and the guide to find. */}
            {band === null ? null : (
              <BandContext value={band}>{children}</BandContext>
            )}
          </main>
        </div>
        <footer ref={setBand} {...stylex.props(styles.band)} />
      </div>
    </StephenStage>
  );
};
