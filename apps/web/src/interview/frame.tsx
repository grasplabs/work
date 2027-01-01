import {
  colors,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import {
  createContext,
  use,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { onResolvedThemeChange } from "../frame/theme.ts";
import { TopErrorBar } from "../frame/top-error.tsx";
import { roomWindows } from "../onboarding/room-windows.ts";
import { StartOver } from "../onboarding/start-over.tsx";
import { face } from "./face.stylex.ts";
import { FlagMenu } from "./flag-menu.tsx";
import { Stage } from "./stage/stage.tsx";
import { fits } from "./talk.stylex.ts";

// The frame every screen of someone's interview link stands in, full
// screen, outside the app: the room with Stephen in it (stage/), at its
// top end what the screen adds and the language, and the screen itself on
// glass before him. The room is a light one, whatever someone chose for the
// app.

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

const short = "@container interview (max-height: 32rem)";

const styles = stylex.create({
  visible: (height: number) => ({ maxHeight: height }),
  frame: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "auto auto minmax(0, 1fr)",
    boxSizing: "border-box",
    height: "100svh",
    containerType: "size",
    containerName: "interview",
    overflow: "hidden",
    isolation: "isolate",
    backgroundColor: face.ground,
    color: colors.bodyForeground,
    // Damsko's parts in the room's own colours.
    "--damsko-foreground": face.ink,
    "--damsko-body-foreground": face.ink,
    "--damsko-muted-foreground": face.soft,
    "--damsko-ring": face.mark,
    "--damsko-primary": face.pill,
    "--damsko-primary-hover": face.pillLit,
    "--damsko-primary-active": face.pill,
    "--damsko-primary-foreground": "#fff",
    "--damsko-primary-light": "none",
    "--damsko-primary-light-hover": `linear-gradient(${face.pillLit}, ${face.pillLit})`,
    "--damsko-primary-light-press": "none",
    "--damsko-bevel-ink": "none",
    "--damsko-bevel-ink-hover": "none",
    "--damsko-bevel-ink-press": "none",
    "--damsko-heading-xl": "clamp(1.9rem, 3cqw, 2.6rem)",
    "--damsko-heading-xl-line": "1.1",
    "--damsko-heading-lg": "clamp(1.8rem, 2.6cqw, 2.2rem)",
    "--damsko-heading-lg-line": "1.12",
    // On a phone what is pressed is a thumb high.
    "--damsko-control-default": {
      default: null,
      "@media (width < 760px)": "44px",
    },
  },
  // The bar every error is said in, at the very top, above the header.
  errors: { gridRow: "1", position: "relative", zIndex: 2 },
  header: {
    position: "relative",
    zIndex: 3,
    gridRow: "2",
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["1"],
    minHeight: { default: "3.625rem", [media.sm]: "4.625rem", [short]: "3rem" },
    boxSizing: "border-box",
    paddingInline: {
      default: space["3"],
      [media.sm]: space["6"],
      [fits.tight]: "6px",
    },
    pointerEvents: "none",
    fontFamily: font.sans,
  },
  // Reserves room at the header's start for controls placed there (the phone transcript toggle).
  start: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    marginInlineEnd: "auto",
    pointerEvents: "auto",
  },
  tool: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["1"],
    minWidth: 0,
    flexShrink: 1,
    borderRadius: radius.full,
    pointerEvents: "auto",
  },
  flag: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    borderRadius: radius.full,
    pointerEvents: "auto",
  },
  main: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gridRow: "3",
    minHeight: 0,
  },
});

/**
 * The size of every tool a screen adds to the header, so they can't drift
 * apart.
 */
export const tool = {
  button: "icon",
  select: "sm",
} as const;

/** Light, and in blue, for as long as it stands: dialogs and menus too, which open outside the frame. */
const lightRoom = (): (() => void) => {
  const root = document.documentElement;
  const light = () => {
    root.dataset.mode = "light";
    root.dataset.accent = "cobalt";
    root.classList.remove("dark");
  };
  light();
  const stop = onResolvedThemeChange(light);
  return () => {
    stop();
    // Back to what this person chose (src/theme.js).
    document.dispatchEvent(new Event("grasp-theme"));
  };
};

const HeaderStartContext = createContext<HTMLElement | null>(null);
const HeaderEndContext = createContext<HTMLElement | null>(null);

/** What a screen has to say in the header, for as long as it stands. */
export const InHeader = ({
  at = "end",
  children,
}: {
  at?: "start" | "end";
  children: ReactNode;
}): ReactNode => {
  const start = use(HeaderStartContext);
  const end = use(HeaderEndContext);
  const header = at === "start" ? start : end;
  return header === null ? null : createPortal(children, header);
};

/** The frame: the room, the header over it, and the screen. */
export const Frame = ({
  language = true,
  startOver = true,
  actions,
  children,
}: {
  /** The header's language; not on the screen where the language is first picked. */
  language?: boolean;
  /** Only the company onboarding flow can be reset on a local stack. */
  startOver?: boolean;
  /** What the screen adds to the header, before the language. */
  actions?: ReactNode;
  children: ReactNode;
}) => {
  const height = useSyncExternalStore(watchViewport, visibleHeight, () => null);
  const [start, setStart] = useState<HTMLElement | null>(null);
  const [end, setEnd] = useState<HTMLElement | null>(null);
  useEffect(lightRoom, []);
  useEffect(roomWindows, []);
  return (
    <div
      {...stylex.props(styles.frame, height !== null && styles.visible(height))}
    >
      <Stage />
      <div {...stylex.props(styles.errors)}>
        <TopErrorBar />
      </div>
      <header {...stylex.props(styles.header)}>
        <span ref={setStart} {...stylex.props(styles.start)} />
        <span ref={setEnd} {...stylex.props(styles.tool)}>
          {startOver ? <StartOver size="icon" /> : null}
          {actions}
        </span>
        {language ? (
          <span {...stylex.props(styles.flag)}>
            <FlagMenu />
          </span>
        ) : null}
      </header>
      <main {...stylex.props(styles.main)}>
        <HeaderStartContext value={start}>
          <HeaderEndContext value={end}>{children}</HeaderEndContext>
        </HeaderStartContext>
      </main>
    </div>
  );
};
