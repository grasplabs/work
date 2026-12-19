import { Icon } from "@grasp-os/ui/lib/icons";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useReducer, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { GraspLogo } from "../connections/brand-logos.ts";
import { LightDarkButton } from "../frame/light-dark-button.tsx";
import { TopErrorBar } from "../frame/top-error.tsx";
import { LanguagePicker } from "../onboarding/language-picker.tsx";
import { StartOver } from "../onboarding/start-over.tsx";
import { FrameContext } from "./band.tsx";
import { StephenSpot } from "./stephen-spot.tsx";
import { StephenStage } from "./stephen-stage.tsx";
import { surface } from "./tray-styles.ts";

// The frame every screen of someone's interview link stands in, full
// screen, outside the app: the plain page, with Grasp's mark and the few
// controls in a quiet bar along its top, and in its middle one soft tray,
// as Home's (tray-styles.ts). A screen puts its blocks in the tray, and its
// promise and its presses in the tray's foot (band.tsx). The interview's own
// screens, from the languages to the thanks, share one tray that never
// moves or changes size from one to the next (`useShell`): only what is in
// it does, and Stephen, who stands on its edge and jumps down into it.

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
const roomy = "@media (min-width: 40rem) and (min-height: 800px)";
/** A laptop's low window: less room kept over and under the tray. */
const low = "@container interview (max-height: 47.5rem)";
/** The header's height, kept under the tray too where the window has it to spare. */
const bar = "3.5rem";

// The one tray of the interview's own screens, from a tablet up. It is at most `tallest`, and as tall as the window
// leaves it: over it the room Stephen stands in, under it a gap, the room for what stands there,
// and the window's foot. What is over of the window's height goes over and under it in equal
// parts. Counted from the room kept under the tray, never from what stands in it, so a tall
// answer box takes the spare room at the foot first, and the tray stays where it was.
// A phone has no tray (tray-styles.ts): the screen is all of the window under the header, what is
// pressed at its foot, under the thumb.
const foot = `max(${space["4"]}, env(safe-area-inset-bottom))`;
const spare = `100cqh - var(--bar) - var(--perch) - ${space["3"]} - var(--under) - ${foot} - var(--tallest)`;

const styles = stylex.create({
  visible: (height: number) => ({ maxHeight: height }),
  frame: {
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    height: "100dvh",
    containerType: "size",
    containerName: "interview",
    overflow: "hidden",
    // Under Stephen (stephen-stage.tsx).
    position: "relative",
    zIndex: 1,
    isolation: "isolate",
    color: colors.bodyForeground,
  },
  // Every error is said at the window's very top, above the header.
  errors: { position: "relative", zIndex: 2, flexShrink: 0 },
  header: {
    position: "relative",
    zIndex: 1,
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    minHeight: { default: bar, [short]: "3rem" },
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
  // What the header leaves: the tray in its middle, and in the window's where there is room.
  room: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "safe center",
    flexGrow: 1,
    minHeight: 0,
    boxSizing: "border-box",
    paddingInline: { default: 0, [media.sm]: space["6"] },
    paddingBlockStart: { default: 0, [media.sm]: space["1"], [short]: 0 },
    paddingBlockEnd: {
      default: foot,
      [media.sm]: space["3"],
      [roomy]: bar,
      [short]: space["2"],
    },
  },
  canvas: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    width: "100%",
  },
  roomShell: {
    // How long it clears for the summary (`useSummaryReady`, band.tsx).
    animationDuration: duration.open,
    "--bar": { default: bar, [short]: "3rem" },
    // The room Stephen stands in, let go of where a keyboard or a phone on its side leaves none.
    "--perch": {
      default: "9rem",
      [low]: { default: "6.5rem", [short]: space["1"] },
    },
    "--under": {
      default: "5rem",
      [low]: { default: "4.5rem", [short]: "0px" },
    },
    "--tallest": "35rem",
    justifyContent: "flex-start",
    paddingBlockStart: {
      default: 0,
      [media.sm]: `calc(var(--perch) + max(0px, (${spare}) / 2))`,
    },
    paddingBlockEnd: foot,
  },
  // Never taller than its room: its blocks scroll in themselves.
  tray: {
    position: "relative",
    flexGrow: { default: 1, [media.sm]: 0 },
    width: "100%",
    minHeight: 0,
    maxHeight: "100%",
    maxWidth: "44rem",
  },
  trayShell: {
    flexShrink: 1,
    flexBasis: { default: 0, [media.sm]: "var(--tallest)" },
    maxWidth: "62rem",
  },
  // Under the tray, its edges the tray's own.
  under: {
    display: "none",
    flexShrink: 0,
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "62rem",
  },
  underShell: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "flex-end",
    flexGrow: { default: 0, [media.sm]: 1 },
    minHeight: { default: 0, [media.sm]: "var(--under)" },
    marginBlockStart: { default: space["2"], [media.sm]: space["3"] },
    paddingInline: { default: space["4"], [media.sm]: 0 },
  },
  main: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    gap: space["2"],
    minHeight: 0,
  },
  band: {
    position: "relative",
    zIndex: 1,
    display: { default: "flex", ":empty": "none" },
    flexDirection: { default: "column", [media.sm]: "row" },
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    columnGap: space["6"],
    rowGap: space["3"],
    paddingBlock: space["2"],
    paddingInline: { default: space["4"], [media.sm]: space["2"] },
  },
  // As tall as its buttons from the first screen on, also while it holds less.
  bandShell: {
    boxSizing: "border-box",
    minHeight: "3.75rem",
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

/** The frame: the header, and under it the tray with the screen in it and its foot. */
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
  const [under, setUnder] = useState<HTMLElement | null>(null);
  // How many of the interview's own screens stand in it: between two of them, never none.
  const [held, hold] = useReducer((was: number, by: 1 | -1) => was + by, 0);
  const [canvas, setCanvas] = useState(false);
  const shell = held > 0;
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
        <div
          {...stylex.props(
            canvas ? styles.canvas : [styles.room, shell && styles.roomShell]
          )}
        >
          <div
            {...stylex.props(
              canvas
                ? styles.canvas
                : [surface.tray, styles.tray, shell && styles.trayShell]
            )}
          >
            <main
              key={scene}
              {...stylex.props(styles.main, seen.moved && fadeIn)}
            >
              {/* The screen comes once its band is there, before anything is painted: what it puts
                    in the band is on the page with it, for a cursor to stand in and the guide to find. */}
              {band === null || under === null ? null : (
                <FrameContext value={{ band, under, shell, hold, setCanvas }}>
                  {children}
                </FrameContext>
              )}
            </main>
            <footer
              ref={setBand}
              {...stylex.props(styles.band, shell && styles.bandShell)}
            />
          </div>
          <div
            ref={setUnder}
            {...stylex.props(
              styles.under,
              shell && !canvas && styles.underShell
            )}
          />
        </div>
      </div>
    </StephenStage>
  );
};
