import { useMessageScrollerScrollable } from "@grasp-os/ui/components/message-scroller";
import { font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { TurningWords } from "../chat/thread/working-words.tsx";
import { SoulHead } from "../souls/soul-head.tsx";
import { face } from "./face.stylex.ts";
import { fits } from "./talk.stylex.ts";

// The one line Stephen works on, under the last message: his small living
// head, and beside it what he does now. It is there from the first word to
// the last, and only its words change.

/** What he does, as the line says it; nothing while it isn't the time for it. */
export type Work = "listens" | "talks" | "thinks";

/** He is at it this long before the line comes, in ms. */
const comesAfter = 400;
/** It stays over a gap this short. */
const staysFor = 200;
/** What it says stands at least this long. */
const standsFor = 1200;
/** What he does that lasts shorter than this is never said. */
const lastsFor = 800;
/** That he listens is said sooner: it is their turn. */
const listensAfter = 200;
/** It is gone once it has faded. */
const leavesIn = 250;

interface Stands {
  says: Work | null;
  since: number;
  leaving: boolean;
}

/** What comes after how the line `stands` while he is at `work` since `began`, and how long from `now`. */
export const nextOf = (
  { says, since, leaving }: Stands,
  work: Work | null,
  began: number,
  now: number
): { next: Omit<Stands, "since">; after: number } | null => {
  if (work === null) {
    if (says === null) {
      return null;
    }
    return leaving
      ? { next: { says: null, leaving: false }, after: leavesIn }
      : { next: { says, leaving: true }, after: staysFor };
  }
  if (says === null) {
    return { next: { says: work, leaving: false }, after: comesAfter };
  }
  if (leaving) {
    return { next: { says, leaving: false }, after: 0 };
  }
  if (says === work) {
    return null;
  }
  const lasts = work === "listens" ? listensAfter : lastsFor;
  return {
    next: { says: work, leaving: false },
    after: Math.max(0, since + standsFor - now, began + lasts - now),
  };
};

const useStands = (work: Work | null): Stands => {
  const [stands, setStands] = useState<Stands>({
    says: null,
    since: 0,
    leaving: false,
  });
  const at = useRef<{ work: Work | null; began: number }>({
    work: null,
    began: 0,
  });
  useEffect(() => {
    if (at.current.work !== work) {
      at.current = { work, began: performance.now() };
    }
    const coming = nextOf(stands, work, at.current.began, performance.now());
    const timer =
      coming === null
        ? undefined
        : window.setTimeout(() => {
            setStands((was) => ({
              ...coming.next,
              since:
                was.says === coming.next.says ? was.since : performance.now(),
            }));
          }, coming.after);
    return () => {
      window.clearTimeout(timer);
    };
  }, [stands, work]);
  return stands;
};

/** A message comes over it, and it glides down to make way, never a jump. */
const glides = (line: HTMLElement | null): (() => void) | undefined => {
  if (line === null) {
    return undefined;
  }
  const room = line.parentElement;
  const content = room?.parentElement ?? null;
  if (room === null || content === null) {
    return undefined;
  }
  // Where it stands in the log: on a phone the log itself moves as it opens,
  // and on desktop a hidden log (cards up) measures zero so it returns null.
  const log = content.parentElement ?? content;
  const placed = (): number | null => {
    const own = room.getBoundingClientRect();
    const box = log.getBoundingClientRect();
    if (
      (own.width === 0 && own.height === 0) ||
      (box.width === 0 && box.height === 0)
    ) {
      return null;
    }
    return own.top - box.top;
  };
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (still.matches) {
    return undefined;
  }
  let frame = 0;
  let last = 0;
  let stood = placed();
  let behind = 0;
  const stop = (): void => {
    cancelAnimationFrame(frame);
    frame = 0;
  };
  const reset = (): void => {
    stop();
    behind = 0;
    stood = null;
    line.style.transform = "";
  };
  const step = (now: number): void => {
    frame = 0;
    const top = placed();
    if (still.matches || top === null || stood === null) {
      reset();
      return;
    }
    behind += stood - top;
    stood = top;
    behind *= Math.exp(-(now - last) / 70);
    last = now;
    if (Math.abs(behind) < 0.3) {
      behind = 0;
      line.style.transform = "";
      return;
    }
    line.style.transform = `translateY(${behind}px)`;
    frame = requestAnimationFrame(step);
  };
  const moved = (): void => {
    const top = placed();
    if (still.matches || top === null) {
      reset();
      return;
    }
    if (stood === null) {
      stood = top;
      return;
    }
    if (top === stood) {
      return;
    }
    behind += stood - top;
    stood = top;
    line.style.transform = `translateY(${behind}px)`;
    if (frame === 0) {
      last = performance.now();
      frame = requestAnimationFrame(step);
    }
  };
  const sized = new ResizeObserver(moved);
  sized.observe(content);
  sized.observe(room);
  // A short talk doesn't fill the log: only what is said in it grows then.
  const watches = (rows: Iterable<Node>): void => {
    for (const row of rows) {
      if (row instanceof Element && row !== room) {
        sized.observe(row);
      }
    }
  };
  watches(content.children);
  const added = new MutationObserver((changes) => {
    watches(changes.flatMap(({ addedNodes }) => [...addedNodes]));
  });
  added.observe(content, { childList: true });
  return () => {
    stop();
    sized.disconnect();
    added.disconnect();
    line.style.transform = "";
  };
};

const comes = stylex.keyframes({ from: { opacity: 0 } });
const grows = stylex.keyframes({ from: { transform: "scale(0.82)" } });

const styles = stylex.create({
  // There from the start, so nothing moves as the line comes and goes.
  room: {
    position: "sticky",
    insetBlockEnd: { default: 0, [fits.narrow]: "44px" },
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    height: { default: "64px", [fits.narrow]: "56px" },
    marginBlockStart: "-6px",
    paddingInlineStart: { default: "15px", [fits.narrow]: "11px" },
    pointerEvents: "none",
  },
  // Scrolled back, it stands over what was said.
  over: { zIndex: 2 },
  // Under the last of it, on a phone, what the box stands over.
  under: {
    flexShrink: 0,
    display: { default: "none", [fits.narrow]: "block" },
    height: "44px",
  },
  line: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    height: "38px",
    paddingInline: `5px 14px`,
    borderRadius: "99px",
    fontFamily: font.sans,
    fontSize: "14.5px",
    lineHeight: "20px",
    color: face.soft,
    transitionProperty: "opacity",
    transitionDuration: "250ms",
    transitionTimingFunction: "ease-in",
    animationName: comes,
    animationDuration: "300ms",
  },
  leaving: { opacity: 0 },
  lifted: {
    backgroundColor: "#fff",
    boxShadow: "0 8px 24px -12px rgb(30 30 120 / 0.5)",
  },
  head: {
    display: "flex",
    flexShrink: 0,
    animationName: { default: grows, [media.reducedMotion]: "none" },
    animationDuration: "300ms",
  },
});

export const WorkingLine = ({ work }: { work: Work | null }) => {
  const { t } = useLingui();
  const { says, leaving } = useStands(work);
  const { end: away } = useMessageScrollerScrollable();
  const words: Record<Work, string> = {
    listens: t({ message: "Listening", context: "what Stephen does now" }),
    talks: t({ message: "Talking", context: "what Stephen does now" }),
    thinks: t({ message: "Thinking", context: "what Stephen does now" }),
  };
  return (
    <>
      <div
        aria-hidden="true"
        {...stylex.props(styles.room, away && styles.over)}
      >
        {says === null ? null : (
          <div
            ref={glides}
            {...stylex.props(
              styles.line,
              away && styles.lifted,
              leaving && styles.leaving
            )}
          >
            <span {...stylex.props(styles.head)}>
              <SoulHead look="stephen" mood="working" size="sm" />
            </span>
            <TurningWords words={words[says]} />
          </div>
        )}
      </div>
      <div aria-hidden="true" {...stylex.props(styles.under)} />
    </>
  );
};
