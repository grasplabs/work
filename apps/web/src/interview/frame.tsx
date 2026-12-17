import { Icon } from "@grasp-os/ui/lib/icons";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, pixel } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { GraspLogo } from "../connections/brand-logos.ts";
import { LightDarkButton } from "../frame/light-dark-button.tsx";
import { TopErrorBar, useAlarmed } from "../frame/top-error.tsx";
import type { Pose } from "../onboarding/field/engine.ts";
import { aside } from "../onboarding/field/poses.ts";
import { StephenField } from "../onboarding/field/stephen-field.tsx";
import { LanguagePicker } from "../onboarding/language-picker.tsx";
import { StartOver } from "../onboarding/start-over.tsx";
import { StephenSpot } from "./stephen-spot.tsx";
import { StephenStage } from "./stephen-stage.tsx";

// The frame every screen of someone's interview link stands in, full
// screen, outside the app, as the sign-in page before it: Grasp's mark at
// the window's top start, at its top end the language, light or dark and what the
// screen adds (as the setup's bar has them), Damsko's calm dither behind the header, and the page.
// A calm screen with nothing of its own to draw (the sign-in, a notice)
// stands on Stephen's living field instead, as the setup's screens do.

// A phone keyboard can shrink just the visual viewport, leaving svh and media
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

const styles = stylex.create({
  visible: (height: number) => ({ maxHeight: height }),
  frame: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "auto auto 1fr",
    boxSizing: "border-box",
    height: "100svh",
    containerType: "size",
    containerName: "interview",
    overflow: "hidden",
    // Stephen's field lies under the page, inside the frame; he himself under it or over it
    // (stephen-stage.tsx), on the stage's own ground.
    position: "relative",
    zIndex: 1,
    isolation: "isolate",
    color: colors.bodyForeground,
  },
  header: {
    position: "relative",
    zIndex: 1,
    gridColumn: "1 / -1",
    gridRow: "2",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    alignSelf: "start",
    minHeight: { default: "4rem", [media.sm]: "5rem", [short]: "3rem" },
    paddingInline: { default: space["4"], [media.sm]: space["10"] },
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
  // Over the texture, the mark and the controls stand on a soft patch of the page's own ground, so
  // no dot lies behind them and their words keep their contrast, the red of an alarm too.
  clear: {
    borderRadius: radius.full,
    backgroundColor: colors.background,
    boxShadow: `0 0 ${space["4"]} ${space["3"]} ${colors.background}`,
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
  // The texture's room: the page's own ground, the texture over it.
  field: {
    position: "relative",
    isolation: "isolate",
    overflow: "hidden",
  },
  // The texture behind the header, across the window, at every width.
  strip: {
    gridColumn: "1 / -1",
    gridRow: "2",
    height: { default: "6rem", [media.sm]: "8rem", [short]: "3rem" },
  },
  // The calm dither: mint light falling from the top, seen through the system's one pixel (a 2px
  // square in every 3px), at the texture's faint strength, on the ground under it. Decoration:
  // hidden from assistive tech, never moves, not drawn in forced colours.
  texture: {
    position: "absolute",
    inset: 0,
    zIndex: -1,
    pointerEvents: "none",
    opacity: size.textureStrength,
    // Through the pixel, edge to edge, the same at every width: the header's on a phone as on a
    // desktop, and the suggested time's on its card.
    maskImage: pixel.mask,
    maskSize: "3px 3px",
    display: { default: "block", [media.forcedColors]: "none" },
    backgroundImage: `linear-gradient(to bottom, ${colors.mint}, transparent 95%)`,
  },
  // The same texture in the system's red, over it while an error shows in the bar at the top.
  alarm: {
    backgroundImage: `linear-gradient(to bottom, ${colors.destructive}, transparent 95%)`,
    opacity: 0,
    transitionProperty: { default: "opacity", [media.reducedMotion]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  alarmOn: { opacity: size.textureStrength },
  // The mint goes as the red comes, so the two never mix into a third colour.
  calmGoing: {
    transitionProperty: { default: "opacity", [media.reducedMotion]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  calmGone: { opacity: 0 },
  // The bar every error is said in, at the very top, above the header.
  errors: {
    gridColumn: "1 / -1",
    gridRow: "1",
    position: "relative",
    zIndex: 2,
  },
  // On a surface (an Item): over its fill, under its words, in its own corner. Painted in the
  // surface's order rather than behind it, so the words that follow it must stand above it.
  onSurface: {
    zIndex: "auto",
    borderRadius: "inherit",
    cornerShape: "inherit",
  },
  main: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gridColumn: "1 / -1",
    gridRow: "3",
    minHeight: 0,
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

/**
 * The calm dither on a surface (the suggested reminder time): the header's touch, nothing new.
 * Its surface's first child, in its corner, over its fill. The words after it need a layer of their
 * own to stand above it: on an Item, its ItemContent's `zIndex: 0` (start.tsx).
 */
export const DitherOver = () => (
  <span
    aria-hidden="true"
    {...stylex.props(styles.texture, styles.onSurface)}
  />
);

/**
 * The frame: the header across the window, the calm dither behind it, and
 * the screen; on Stephen's field
 * instead, resting where `pose` says, for a calm screen.
 */
export const Frame = ({
  language = true,
  startOver = true,
  pose,
  plain = false,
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
  /** Where Stephen's field rests behind the screen; left out, he keeps out of the way and the header has its texture. */
  pose?: Pose;
  /** On the page's clean ground: no texture behind the header and none of his light, only Stephen himself. */
  plain?: boolean;
  /** More at the header's end, after the language and light or dark, as the setup's bar ends with its way out. */
  actions?: ReactNode;
  children: ReactNode;
}) => {
  // The screen it opened on is there at once; after a change (a pause, back from it), each fades in.
  const [seen, setSeen] = useState({ scene, moved: false });
  const alarmed = useAlarmed();
  const height = useSyncExternalStore(watchViewport, visibleHeight, () => null);
  if (seen.scene !== scene) {
    setSeen({ scene, moved: true });
  }
  const textured = pose === undefined && !plain;
  const screen = (
    <>
      <div {...stylex.props(styles.errors)}>
        <TopErrorBar />
      </div>
      <header {...stylex.props(styles.header)}>
        {/* Grasp's mark alone: "Grasp" is its name. */}
        <span {...stylex.props(styles.brand, textured && styles.clear)}>
          <Icon icon={GraspLogo} label="Grasp" />
          <StephenSpot fallback id="aside" step="aside" style={styles.aside} />
        </span>
        <div {...stylex.props(styles.end, textured && styles.clear)}>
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
      {textured ? (
        <div
          aria-hidden="true"
          {...stylex.props(styles.field, styles.strip, seen.moved && fadeIn)}
        >
          <span
            {...stylex.props(
              styles.texture,
              styles.calmGoing,
              alarmed && styles.calmGone
            )}
          />
          <span
            {...stylex.props(
              styles.texture,
              styles.alarm,
              alarmed && styles.alarmOn
            )}
          />
        </div>
      ) : null}
      <main key={scene} {...stylex.props(styles.main, seen.moved && fadeIn)}>
        {children}
      </main>
    </>
  );
  // Always on his field, so a screen that changes to or from the conversation never takes the
  // page out from under him (React lost track of it when it did).
  return (
    <StephenStage>
      <div
        {...stylex.props(
          styles.frame,
          height !== null && styles.visible(height)
        )}
      >
        <StephenField pose={plain ? aside : (pose ?? aside)} unseen={plain}>
          {screen}
        </StephenField>
      </div>
    </StephenStage>
  );
};
