import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  ArrowLeftIcon,
  CircleHelpIcon,
  EllipsisIcon,
  Icon,
  LogOutIcon,
  VolumeIcon,
  VolumeOffIcon,
} from "@grasp-os/ui/lib/icons";
import { duration, media, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";

import { signOut } from "../core/core-connection.ts";
import { useCore } from "../core/use-core.ts";
import { TopErrorBar } from "../frame/top-error.tsx";
import { useMediaQuery } from "../hooks/use-media-query.ts";
import { face } from "../interview/face.stylex.ts";
import { FlagMenu } from "../interview/flag-menu.tsx";
import {
  lightRoom,
  roomColours,
  visibleRoom,
} from "../interview/light-room.ts";
import { Stage, useSeat } from "../interview/stage/stage.tsx";
import { NARROW, stephen } from "../interview/stage/stephen.ts";
import { fits } from "../interview/talk.stylex.ts";
import {
  allowSound,
  setVoiceOn,
  useVoice,
  voiceLevel,
} from "../voice/voice.ts";
import { roomWindows } from "./room-windows.ts";
import { SetupCard } from "./setup-card.tsx";
import type { SetupStep } from "./setup.ts";
import { StartOver } from "./start-over.tsx";
import { useWhatIsKept } from "./what-is-kept.tsx";
import type { Erasable } from "./what-is-kept.tsx";

// The room the setup is done in, full screen, outside the app: Stephen
// across from the admin, as he sits in everyone's interview
// (interview/stage/), and before him the one card with the step
// (setup-card.tsx). Over them the way back and how far along, the language,
// and behind three dots his voice and the way out. Leaving signs out: the
// admin can't use Grasp before the setup is done, so a way "home" would
// only lead back here; everything finished is kept, and signing in again
// goes on there.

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
    color: face.ink,
  },
  // The setup's own title, smaller than the interview's; and on a phone what is pressed is a thumb high.
  sizes: {
    "--damsko-heading-xl": "1.75rem",
    "--damsko-heading-xl-line": "1.15",
    "--damsko-heading-lg": "1.625rem",
    "--damsko-heading-lg-line": "1.15",
    "--damsko-control-default": {
      default: null,
      "@media (width < 760px)": "44px",
    },
  },
  errors: { gridRow: "1", position: "relative", zIndex: 2 },
  header: {
    gridRow: "2",
    position: "relative",
    zIndex: 3,
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    boxSizing: "border-box",
    minHeight: { default: "64px", [fits.narrow]: "56px" },
    paddingInline: { default: "20px", [fits.narrow]: space["2"] },
    pointerEvents: "none",
  },
  steps: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    marginInlineEnd: "auto",
    pointerEvents: "auto",
  },
  tools: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    gap: "2px",
    pointerEvents: "auto",
  },
  dots: {
    display: "flex",
    gap: { default: "6px", [fits.narrow]: "4px" },
    paddingInlineStart: space["2"],
  },
  // On a phone the way to the end takes their place.
  dotsGiveWay: { display: { default: "flex", [fits.narrow]: "none" } },
  dot: {
    display: "block",
    width: { default: "22px", [fits.narrow]: "14px" },
    height: "5px",
    borderRadius: radius.full,
    backgroundColor: "rgb(30 30 110 / 0.16)",
    transitionProperty: {
      default: "background-color",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.open,
  },
  dotOn: { backgroundColor: face.pill },
  // The card on it takes its measure from the room left here, not from the window.
  main: {
    gridRow: "3",
    position: "relative",
    minHeight: 0,
    containerType: "size",
  },
});

/** Stephen's voice, on or off, remembered in this browser; while the browser still holds sound back, a press lets him be heard. */
export const useSound = () => {
  const { t } = useLingui();
  const { on, blocked } = useVoice();
  const heard = on && !blocked;
  return {
    heard,
    name: heard ? t`Turn my voice off` : t`Turn my voice on`,
    onSwitch: () => {
      if (on && blocked) {
        void allowSound();
        return;
      }
      setVoiceOn(!on);
    },
  };
};

/** Signs out; nothing is lost. Where signing out didn't work, they stay. */
export const useLeave = (): (() => Promise<void>) => {
  const core = useCore();
  return async () => {
    try {
      await signOut(core);
    } catch {
      // Still signed in: the page stays as it was.
    }
  };
};

/** What each connection to files reads and never reads, and how to take it away again: on Grasp's support site. */
const aboutConnections = "https://support.joingrasp.com/connections/documents";

/** What is seldom needed: his voice, more about what a screen connects, what can be erased, and the way out. */
const More = ({
  kept,
  screen,
}: {
  kept: Erasable;
  screen: SetupStep | undefined;
}) => {
  const { t } = useLingui();
  const { items, windows } = useWhatIsKept(kept);
  const { heard, name, onSwitch } = useSound();
  const leave = useLeave();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button aria-label={t`More`} size="icon" variant="ghost">
            <Icon icon={EllipsisIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            icon={heard ? VolumeIcon : VolumeOffIcon}
            onSelect={onSwitch}
          >
            {name}
          </DropdownMenuItem>
          {screen === "sources" ? (
            <DropdownMenuItem asChild icon={CircleHelpIcon}>
              <a href={aboutConnections} rel="noreferrer" target="_blank">
                {t`How connecting your files works`}
              </a>
            </DropdownMenuItem>
          ) : null}
          {items}
          <DropdownMenuItem
            icon={LogOutIcon}
            onSelect={() => {
              void leave();
            }}
          >
            {t`Leave for now`}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {windows}
    </>
  );
};

/** Back a step, and, once the setup is finished, straight to its last screen. */
export interface Ways {
  onBack?: (() => void) | undefined;
  onEnd?: (() => void) | undefined;
}

/** How far along: which of how many screens, the welcome not counted. */
export interface SetupProgress {
  at: number;
  of: number;
}

const Dots = ({
  progress: { at, of },
  givesWay,
}: {
  progress: SetupProgress;
  givesWay: boolean;
}) => {
  const { t } = useLingui();
  return (
    <span
      aria-label={t`Step ${at} of ${of}`}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- drawn from a few boxes, no picture to load
      role="img"
      {...stylex.props(styles.dots, givesWay && styles.dotsGiveWay)}
    >
      {Array.from({ length: of }, (_, dot) => (
        <span
          key={dot}
          {...stylex.props(styles.dot, dot < at && styles.dotOn)}
        />
      ))}
    </span>
  );
};

const nothingKept: Erasable = { kickoff: null, teamsInBrain: null };

/** What he feels on each screen, and the room with him. */
const feelings = {
  welcome: "calm",
  ai: "calm",
  company: "happy",
  sources: "curious",
  documents: "surprised",
  leads: "shy",
  team: "proud",
  about: "proud",
} as const satisfies Record<SetupStep, string>;

/** He takes up what the screen is about; at the welcome he waits with a wave, at the end his arms go up. */
const takesMood = (screen: SetupStep | undefined): void => {
  if (screen === undefined) {
    stephen.feels("happy", true);
  } else if (screen === "welcome") {
    stephen.waits(true);
  } else {
    stephen.feels(feelings[screen], screen === "about");
  }
  if (screen === "about") {
    stephen.soon([
      0.5,
      () => {
        stephen.acts("cheer");
      },
    ]);
  }
};

/** A way back within the step on the card, which the header's Back takes first. */
const InnerBack = createContext<
  ((back: { onBack: () => void } | null) => void) | null
>(null);

/** While `onBack` is given, the header's Back does that instead of leaving the step: out of a part of it that was opened. */
export const useInnerBack = (onBack: (() => void) | null): void => {
  const set = use(InnerBack);
  const latest = useEffectEvent(() => {
    onBack?.();
  });
  const opened = onBack !== null;
  useEffect(() => {
    if (!opened || set === null) {
      return () => {
        // Nothing opened.
      };
    }
    set({
      onBack: () => {
        latest();
      },
    });
    return () => {
      set(null);
    };
  }, [opened, set]);
};

/** The setup's frame: the room, what stands over it, and the card with the screen on it. */
export const SetupFrame = ({
  ways,
  progress,
  screen,
  index = 0,
  language = true,
  kept = nothingKept,
  children,
}: {
  ways: Ways;
  /** How far along; none before the first thing that is asked, and on the wait at the end. */
  progress?: SetupProgress | undefined;
  /** Which screen stands on the card; none is the wait for Grasp's go. */
  screen?: SetupStep;
  /** Its place among the screens: a lower one than before is come back to. */
  index?: number;
  /** The language in the header: not on the screen that asks for it. */
  language?: boolean;
  /** What Grasp keeps that the admin can have erased; nothing on the wait at the end. */
  kept?: Erasable;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const height = useSyncExternalStore(
    visibleRoom.subscribe,
    visibleRoom.height,
    () => null
  );
  const narrow = useMediaQuery(`(width < ${NARROW}px)`);
  const [was, setWas] = useState({ index, back: false });
  if (was.index !== index) {
    setWas({ index, back: index < was.index });
  }
  useEffect(lightRoom, []);
  useEffect(roomWindows, []);
  const beside = screen !== undefined && screen !== "welcome";
  let seat: Parameters<typeof useSeat>[0] = "behind";
  if (beside && !narrow) {
    seat = "across";
  } else if (beside || screen === undefined) {
    seat = "end";
  }
  useSeat(seat);
  useEffect(() => {
    takesMood(screen);
  }, [screen]);
  // His mouth goes with what he says.
  useEffect(() => {
    stephen.hears({ his: voiceLevel, theirs: () => 0 });
    return () => {
      stephen.hears({ his: () => 0, theirs: () => 0 });
    };
  }, []);
  const [inner, setInner] = useState<{ onBack: () => void } | null>(null);
  const { onEnd } = ways;
  const onBack = inner?.onBack ?? ways.onBack;
  return (
    <div
      {...stylex.props(
        styles.frame,
        roomColours.on,
        styles.sizes,
        height !== null && styles.visible(height)
      )}
    >
      <Stage />
      <div {...stylex.props(styles.errors)}>
        <TopErrorBar />
      </div>
      <header {...stylex.props(styles.header)}>
        <nav aria-label={t`Steps`} {...stylex.props(styles.steps)}>
          {onBack === undefined ? null : (
            <Button
              aria-label={t`Back`}
              onClick={onBack}
              size="icon"
              variant="ghost"
            >
              <Icon icon={ArrowLeftIcon} />
            </Button>
          )}
          {progress === undefined ? null : (
            <Dots givesWay={onEnd !== undefined} progress={progress} />
          )}
          {/* A finished setup: back to its last screen, without the steps between. */}
          {onEnd === undefined ? null : (
            <Button onClick={onEnd} variant="ghost">
              {t`Skip to the end`}
            </Button>
          )}
        </nav>
        <span {...stylex.props(styles.tools)}>
          <StartOver size="icon" />
          {language ? <FlagMenu /> : null}
          <More kept={kept} screen={screen} />
        </span>
      </header>
      <main {...stylex.props(styles.main)}>
        <SetupCard back={was.back} place={beside ? "beside" : "low"}>
          <InnerBack value={setInner}>{children}</InnerBack>
        </SetupCard>
      </main>
    </div>
  );
};
