import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useLayoutEffect, useRef } from "react";

// A question sent flies from the box it was typed in to its place in the
// thread: a copy of its bubble starts as wide as the box, right over it,
// draws in towards its words from the left, its right edge where it was,
// and rises to where the bubble stands, while the box under it is already
// empty. A copy over the page, not the bubble itself: the thread scrolls
// at the same time, and a row of it is cut to its own box. Where the
// bubble is read again each frame, so the two meet wherever the thread
// has scrolled to by then. None with reduced motion, nor into a thread that
// is out of reach.

/** How long the bubble takes to draw in to its words; it rises a little longer. */
const drawIn = durations.mark;
const rise = durations.open;

/** Fast away, then settling softly: the last third is nearly still. */
const settle = (share: number): number => 1 - (1 - share) ** 3;

/** Slow to start and to end, for the edge that draws in. */
const smooth = (share: number): number => share * share * (3 - 2 * share);

const between = (from: number, to: number, share: number): number =>
  from + (to - from) * share;

/** The box nearest to the thread: the one under it, in what holds them both. */
const boxNear = (log: HTMLElement): HTMLElement | null => {
  for (
    let around = log.parentElement;
    around !== null;
    around = around.parentElement
  ) {
    const editor = around.querySelector<HTMLElement>('[role="textbox"]');
    if (editor !== null) {
      return editor.closest<HTMLElement>("fieldset") ?? editor;
    }
  }
  return null;
};

/** Flies a copy of row `id`'s bubble from the box to where the bubble stands. */
const fly = (log: HTMLElement, id: string): void => {
  const bubbleOf = (): HTMLElement | null =>
    log.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(id)}"] [data-slot="bubble-content"]`
    );
  const bubble = bubbleOf();
  const box = boxNear(log);
  if (bubble === null || box === null) {
    return;
  }
  const start = box.getBoundingClientRect();
  const { width, height } = bubble.getBoundingClientRect();
  const copy = bubble.cloneNode(true);
  if (!(copy instanceof HTMLElement)) {
    return;
  }
  // The words keep their lines as the bubble around them draws in.
  const look = getComputedStyle(bubble);
  Object.assign(copy.style, {
    position: "fixed",
    zIndex: "40",
    insetInline: "auto",
    top: "0",
    left: "0",
    margin: "0",
    maxWidth: "none",
    boxSizing: "border-box",
    overflow: "hidden",
    padding: "0",
    pointerEvents: "none",
    willChange: "transform, width, height",
    color: look.color,
    backgroundColor: look.backgroundColor,
    // A Soul chat's bubble is filled by one, in a colour its row gives it.
    backgroundImage: look.backgroundImage,
    font: look.font,
  });
  copy.setAttribute("aria-hidden", "true");
  const words = document.createElement("div");
  Object.assign(words.style, {
    boxSizing: "border-box",
    width: `${Math.ceil(width)}px`,
    padding: look.padding,
  });
  words.append(...copy.childNodes);
  copy.append(words);
  // What lies over the page, such as an open document, is over its body too.
  (log.closest("dialog") ?? document.body).append(copy);
  const began = performance.now();
  let frame = 0;
  let hidden: HTMLElement | null = null;
  const show = () => {
    if (hidden !== null) {
      hidden.style.visibility = "";
      hidden = null;
    }
  };
  const end = () => {
    cancelAnimationFrame(frame);
    copy.remove();
    show();
  };
  const step = (now: number) => {
    const place = bubbleOf();
    const past = Math.max(0, now - began);
    if (place === null || past >= rise) {
      end();
      return;
    }
    // Core's copy of the question may take the bubble's place on the way.
    if (place !== hidden) {
      show();
      place.style.visibility = "hidden";
      hidden = place;
    }
    const to = place.getBoundingClientRect();
    const up = settle(past / rise);
    const across = smooth(Math.min(1, past / drawIn));
    const wide = between(start.width, to.width, across);
    const right = between(start.right, to.right, across);
    const tall = between(Math.max(start.height, height), to.height, up);
    const bottom = between(start.bottom, to.bottom, up);
    copy.style.width = `${wide}px`;
    copy.style.height = `${tall}px`;
    copy.style.transform = `translate(${right - wide}px, ${bottom - tall}px)`;
    frame = requestAnimationFrame(step);
  };
  step(began);
};

/**
 * Flies the question just sent (`id`, its row) into the thread with ID
 * `logId`; nothing for one that was already there as the thread opened.
 */
export const useSendFlight = (logId: string, id: string | undefined): void => {
  const before = useRef<string | undefined | null>(null);
  useLayoutEffect(() => {
    const opened = before.current === null;
    const same = before.current === id;
    before.current = id;
    const log = document.querySelector<HTMLElement>(`#${CSS.escape(logId)}`);
    if (
      opened ||
      same ||
      id === undefined ||
      log === null ||
      // Out of sight: folded, or its page under an open document.
      log.closest("[inert]") !== null ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    fly(log, id);
  }, [id, logId]);
};
