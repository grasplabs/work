import type { Public } from "@grasp-os/shared/teammates";
import type { Look } from "@grasp-os/souls/design";
import { useMessageScrollerScrollable } from "@grasp-os/ui/components/message-scroller";
import { messageScrollerVars } from "@grasp-os/ui/components/message-scroller.stylex";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";

import { panelFoot } from "../../frame/panels/open-margin.stylex.ts";
import { SoulHead } from "../../souls/soul-head.tsx";
import { nextStand } from "./soul-work.ts";
import type { SoulWork, Stands } from "./soul-work.ts";
import { TurningWords } from "./working-words.tsx";

// The one line a Soul works on, in its chat, from the question to its last
// word: its own head, alive, and beside it what it does. It is no row of the
// thread: it stands under the last message, in room that is always there. What
// it says comes over it and pushes what was said up; the line stays where it
// is, and only its words change. No head stands beside a message. What the
// line says is decided in soul-work.ts.

/** What it says stands at least this long, in ms. */
const STANDS = 1200;
/** Nothing is said that takes less than this, in ms: a short answer comes over the words that were there. */
const LASTS = 800;

const comes = stylex.keyframes({ from: { opacity: 0 } });
const grows = stylex.keyframes({ from: { transform: "scale(0.82)" } });

const styles = stylex.create({
  room: {
    flexShrink: 0,
    boxSizing: "border-box",
    height: `calc(${space["12"]} + ${space["4"]})`,
    // A living head is drawn larger than it stands: what goes out under the room
    // is cut, or the thread would grow by it and the line jump. Above, it has some.
    marginBlockStart: `calc(-1 * ${space["4"]})`,
    overflowY: "clip",
    pointerEvents: "none",
    // Its head stands as far in as the thread's rows put their words
    // (MessageScrollerItem), in the round of its own ground.
    display: "flex",
    alignItems: "center",
    paddingInline: space["3"],
    paddingBlock: `${space["4"]} ${space["2"]}`,
    // Wherever the thread is read, and however fast it grows, the line stands at
    // the foot of its view, over the box.
    position: "sticky",
    insetBlockEnd: messageScrollerVars.foot,
  },
  line: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    maxWidth: "100%",
    paddingInline: `${space["1"]} ${space["3"]}`,
    paddingBlock: space["1"],
    // What is said comes from behind it, never over the line: its ground is the chat's own.
    borderRadius: radius.full,
    backgroundColor: panelFoot.ground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    opacity: 1,
    animationName: comes,
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
    transitionProperty: "opacity, box-shadow",
    transitionDuration: duration.ui,
    transitionTimingFunction: "ease-in",
  },
  gone: { opacity: 0 },
  // Over what is read further up, it stands on a pill, as the way down does.
  // What it says is cut before that way, which stands in the middle, or at the
  // end where the thread is narrow (`toEnd` in thread.tsx).
  over: {
    boxShadow: size.borderStrong,
    maxWidth: {
      default: `calc(50% - ${space["8"]})`,
      "@container (width < 36rem)": `calc(100% - ${space["12"]})`,
    },
  },
  head: {
    display: "flex",
    flexShrink: 0,
    animationName: { default: grows, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
  },
  words: { display: "flex", minWidth: 0 },
});

/** Who answers in a chat with a Soul, or with Stephen: its name, and its head at work. */
export type ThreadSoul = { name: string } & (
  | (Look & Partial<Pick<Public, "ownerName" | "state" | "teammateId">>)
  | { stephen: true }
);

/** How `soul` is drawn. */
export const lookOf = (soul: ThreadSoul): Look | "stephen" =>
  "stephen" in soul ? "stephen" : soul;

/** The line glides no further than this, in px, some lines of words: over more than that, it is simply there. */
const GLIDES = 160;

/** Where the line's `room` stands in the thread's `view`, wherever that is on the page. */
const placeOf = (room: HTMLElement, view: HTMLElement) => ({
  // Where it is laid out: a glide under way has no say.
  at: room.offsetTop - view.scrollTop,
  /** What moves it with the view itself, as the box to write in grows: it goes along at once. */
  held: `${view.clientHeight} ${getComputedStyle(room).bottom}`,
});

/**
 * In a thread shorter than its view the line makes way for what comes over it:
 * it glides there. The thread is as tall as its view then, so its rows tell.
 */
const useGlides = (line: RefObject<HTMLElement | null>) => {
  const reduced = useReducedMotion();
  /** Where it stood last. */
  const stood = useRef<ReturnType<typeof placeOf>>(undefined);
  const glide = useEffectEvent((room: HTMLElement, view: HTMLElement) => {
    const before = stood.current;
    const now = placeOf(room, view);
    stood.current = now;
    const moved = before?.held === now.held ? before.at - now.at : 0;
    if (Math.abs(moved) > 1 && Math.abs(moved) <= GLIDES && !reduced) {
      // Its room goes with it: the room cuts what is drawn outside it.
      room.animate(
        { transform: [`translateY(${moved}px)`, "translateY(0)"] },
        {
          duration: durations.ui,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          composite: "add",
        }
      );
    }
  });
  useLayoutEffect(() => {
    const room = line.current?.parentElement;
    const thread = room?.parentElement;
    const view = thread?.parentElement;
    if (!room || !thread || !view) {
      return () => {
        // Nothing to watch.
      };
    }
    // Before the page is painted.
    const sizes = new ResizeObserver(() => {
      glide(room, view);
    });
    const watch = () => {
      sizes.disconnect();
      sizes.observe(view);
      for (const row of thread.children) {
        sizes.observe(row);
      }
    };
    watch();
    const rows = new MutationObserver(watch);
    rows.observe(thread, { childList: true });
    return () => {
      sizes.disconnect();
      rows.disconnect();
    };
  }, [line]);
};

/** How the line stands, from whether there is work; `fresh`: what the Soul was asked is only just on its way. */
const useStands = (works: boolean, fresh: boolean): Stands => {
  // In a chat opened while the Soul is at it, it is there from the start.
  const [stands, setStands] = useState<Stands>(
    works && !fresh ? "there" : "nothing"
  );
  const now = nextStand(stands, works, durations.ui);
  if (now?.after === 0) {
    setStands(now.next);
  }
  useEffect(() => {
    const later = nextStand(stands, works, durations.ui);
    const timer =
      later === undefined
        ? undefined
        : setTimeout(() => {
            setStands(later.next);
          }, later.after);
    return () => {
      clearTimeout(timer);
    };
  }, [stands, works]);
  return stands;
};

/** What the line says: only what lasts, each thing long enough to be read, and the last until it is gone. */
const useSaid = (work: SoulWork, shows: boolean): SoulWork => {
  const [said, setSaid] = useState(work);
  /** That, once it stood long enough: then the next may come. */
  const [read, setRead] = useState<string>();
  /** What it does, once it has done so for a moment. */
  const [lasts, setLasts] = useState<string>();
  if (
    work !== undefined &&
    work !== said &&
    (!shows || (said === read && work === lasts))
  ) {
    setSaid(work);
    setRead(undefined);
  }
  useEffect(() => {
    const timer = shows
      ? setTimeout(() => {
          setRead(said);
        }, STANDS)
      : undefined;
    return () => {
      clearTimeout(timer);
    };
  }, [said, shows]);
  useEffect(() => {
    const timer = setTimeout(() => {
      setLasts(work);
    }, LASTS);
    return () => {
      clearTimeout(timer);
    };
  }, [work]);
  return said;
};

const Line = ({
  soul,
  words,
  leaving,
}: {
  soul: ThreadSoul;
  words: string;
  leaving: boolean;
}) => {
  const line = useRef<HTMLDivElement>(null);
  useGlides(line);
  const { end: over } = useMessageScrollerScrollable();
  return (
    <div
      data-slot="soul-line"
      ref={line}
      {...stylex.props(
        styles.line,
        over && styles.over,
        leaving && styles.gone
      )}
    >
      <span {...stylex.props(styles.head)}>
        <SoulHead beside={words} look={lookOf(soul)} mood="working" size="sm" />
      </span>
      <span {...stylex.props(styles.words)}>
        <TurningWords words={words} />
      </span>
    </div>
  );
};

/** The line of the Soul the chat is with, in its room under the last message; for the eye alone. */
export const SoulLine = ({
  soul,
  work,
  fresh,
}: {
  /** None until it is known who that is: the room is there already. */
  soul: ThreadSoul | undefined;
  work: SoulWork;
  /** What it was asked is only just on its way. */
  fresh: boolean;
}) => {
  const stands = useStands(work !== undefined, fresh);
  /** The rows have told what they see: only then is it known what it says first. */
  const [told, setTold] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setTold(true);
    }, 0);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  const shows = told && stands !== "nothing";
  const said = useSaid(work, shows);
  return (
    <div aria-hidden="true" {...stylex.props(styles.room)}>
      {soul === undefined || said === undefined || !shows ? null : (
        <Line leaving={stands === "leaving"} soul={soul} words={said} />
      )}
    </div>
  );
};
