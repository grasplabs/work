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
import { surface } from "./tray-styles.ts";

// The frame every screen of someone's interview link stands in, full
// screen, outside the app: the plain page, with Grasp's mark and the few
// controls in a quiet bar along its top, and in its middle one soft tray,
// as Home's (tray-styles.ts). A screen puts its blocks in the tray, and its
// promise and its presses in the tray's foot (band.tsx).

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
/** The header's height, kept under the tray too where the window has it to spare. */
const bar = "3.5rem";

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
    paddingInline: { default: space["3"], [media.sm]: space["6"] },
    paddingBlockStart: { default: space["1"], [short]: 0 },
    paddingBlockEnd: {
      default: space["3"],
      [roomy]: bar,
      [short]: space["2"],
    },
  },
  // Never taller than its room: its blocks scroll in themselves.
  tray: {
    width: "100%",
    minHeight: 0,
    maxHeight: "100%",
    maxWidth: "44rem",
    transitionProperty: {
      default: "max-width",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // While they talk it keeps one height, whatever is said in it.
  talk: {
    height: "100%",
    maxHeight: { default: "100%", [media.sm]: "min(100%, 42rem)" },
  },
  // Opened for the transcript beside the stage.
  wide: { maxWidth: "62rem" },
  // Only its place: the screen draws the tray itself.
  bare: { display: "flex", flexDirection: "column" },
  main: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    gap: space["2"],
    minHeight: 0,
  },
  // Over the blocks, so what they say stands over the block above it (heard.tsx).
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
    padding: space["2"],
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

/** How the tray stands: as tall as its screen, drawn by the screen itself, or at one height while they talk. */
export type TrayShape = "calm" | "bare" | "talk";

/** The frame: the header, and under it the tray with the screen in it and its foot. */
export const Frame = ({
  language = true,
  startOver = true,
  actions,
  scene,
  shape = "calm",
  wide = false,
  children,
}: {
  shape?: TrayShape;
  /** The transcript stands beside the stage. */
  wide?: boolean;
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
        <div {...stylex.props(styles.room)}>
          <div
            {...stylex.props(
              shape === "bare" ? styles.bare : surface.tray,
              styles.tray,
              shape === "talk" && styles.talk,
              wide && styles.wide
            )}
          >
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
            <footer ref={setBand} {...stylex.props(styles.band)} />
          </div>
        </div>
      </div>
    </StephenStage>
  );
};
