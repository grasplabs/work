import { Icon } from "@grasp-os/ui/lib/icons";
import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { GraspLogo } from "../connections/brand-logos.ts";
import { LightDarkButton } from "../frame/light-dark-button.tsx";
import { TopErrorBar } from "../frame/top-error.tsx";
import { LanguagePicker } from "../onboarding/language-picker.tsx";
import { StartOver } from "../onboarding/start-over.tsx";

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

// Mist's two soft corners, in Stephen's mint regardless of the account accent.
const mist = `color-mix(in oklch, ${colors.brandMint} 15%, transparent)`;

const styles = stylex.create({
  languages: {
    backgroundImage: {
      default: `radial-gradient(75% 95% at 94% 0%, ${mist}, transparent), radial-gradient(70% 85% at 4% 100%, ${mist}, transparent)`,
      [media.forcedColors]: "none",
    },
  },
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
    backgroundColor: colors.background,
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
  tool: { display: "inline-flex" },
  // The website's mark, as the sign-in page has it.
  brand: {
    display: "inline-flex",
    alignItems: "center",
    [iconVars.size]: "21px",
    color: colors.foreground,
    fontFamily: font.sans,
  },
  // The bar every error is said in, at the very top, above the header.
  errors: {
    gridColumn: "1 / -1",
    gridRow: "1",
    position: "relative",
    zIndex: 2,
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

export const Frame = ({
  language = true,
  startOver = true,
  actions,
  children,
}: {
  /** The header's language picker; not on the screen where the language is first picked. */
  language?: boolean;
  /** Only the company onboarding flow can be reset on a local stack. */
  startOver?: boolean;
  /** More at the header's end, after the language and light or dark, as the setup's bar ends with its way out. */
  actions?: ReactNode;
  children: ReactNode;
}) => {
  const height = useSyncExternalStore(watchViewport, visibleHeight, () => null);
  return (
    <div
      {...stylex.props(
        styles.frame,
        !language && styles.languages,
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
      <main {...stylex.props(styles.main)}>{children}</main>
    </div>
  );
};
