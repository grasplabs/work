import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

// Which card the person is looking at, so its row in the list stands out
// (`selected`): the last card whose top has passed a line near the top of
// the view, moved to only once it is a little past it (or the one before
// once the current one is a little back under it), so it never flickers.
// Where each card starts is measured once, and again only when the cards
// change size or the window does; a scroll looks it up (a binary search),
// so a long feed costs no more on each frame than a short one.
// A row picked (`pick`) brings its card into view with a ring for a
// moment, and holds the light on it until the person scrolls away. A card
// more than a view away comes into view at once, never in a long glide.

/** Where in the view a card is "the one you are looking at": its top past this share of the view's height. */
const lookLine = 0.3;
/** How far past that line a card must go before the light moves to it. */
const pastBy = 24;
/** How far someone scrolls from a picked card before the light follows the view again. */
const leaveBy = 48;

/** The element Home scrolls in: its pane, or the page. */
const scrollerOf = (from: HTMLElement): HTMLElement => {
  for (let at = from.parentElement; at !== null; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (overflowY === "auto" || overflowY === "scroll") {
      return at;
    }
  }
  return document.documentElement;
};

/** The card of `id` in `list`. */
const cardIn = (list: HTMLElement | null, id: string) =>
  [...(list?.querySelectorAll<HTMLElement>("[data-home-item]") ?? [])].find(
    (card) => card.dataset.homeItem === id
  );

/** The view `scroller` shows: its top on the screen, and its height. */
const viewOf = (scroller: HTMLElement) =>
  scroller === document.documentElement
    ? { top: 0, height: window.innerHeight }
    : scroller.getBoundingClientRect();

/** Where each card starts, by its item, in `scroller`'s content, in order. */
const measured = (list: HTMLElement, scroller: HTMLElement) => {
  const { top } = viewOf(scroller);
  const scrolled = scroller.scrollTop;
  const cards = [...list.querySelectorAll<HTMLElement>("[data-home-item]")];
  return {
    ids: cards.map((card) => card.dataset.homeItem),
    tops: cards.map(
      (card) => card.getBoundingClientRect().top - top + scrolled
    ),
  };
};

/** The last of `tops` (ascending) at or above `line`; the first when none is. */
const lastAtOrAbove = (tops: readonly number[], line: number): number => {
  let low = 0;
  let high = tops.length - 1;
  let found = 0;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if ((tops[middle] ?? line) <= line) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
};

/** The card looked at, the one just picked, and picking one; `initial` picked by the address. */
export const useLookedAt = (
  stream: RefObject<HTMLElement | null>,
  initial: string | undefined
) => {
  const still = useReducedMotion();
  const [selected, setSelected] = useState(initial);
  const [flash, setFlash] = useState<string>();
  const first = useRef(initial);
  const picked = useRef<{ id: string; top?: number } | null>(null);
  // A pick's own timer and frame: a new pick, or leaving Home, ends them.
  const pickTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pickFrame = useRef(0);
  useEffect(() => {
    const list = stream.current;
    if (list === null) {
      return () => {
        picked.current = null;
      };
    }
    const scroller = scrollerOf(list);
    let layout: ReturnType<typeof measured> | undefined;
    let frame = 0;
    const follow = () => {
      frame = 0;
      const pin = picked.current;
      if (pin !== null) {
        if (
          pin.top === undefined ||
          Math.abs(scroller.scrollTop - pin.top) < leaveBy
        ) {
          return;
        }
        picked.current = null;
      }
      const known = layout ?? measured(list, scroller);
      layout = known;
      const { ids, tops } = known;
      const line = scroller.scrollTop + viewOf(scroller).height * lookLine;
      const under = lastAtOrAbove(tops, line);
      setSelected((was) => {
        const now = ids.indexOf(was);
        const next = ids[under];
        if (now === -1 || now === under) {
          return next;
        }
        const far =
          under > now
            ? (tops[under] ?? line) <= line - pastBy
            : (tops[now] ?? line) >= line + pastBy;
        return far ? next : was;
      });
    };
    const soon = () => {
      if (frame === 0) {
        frame = requestAnimationFrame(follow);
      }
    };
    /** The cards moved or changed size: measured again when next needed. */
    const moved = () => {
      layout = undefined;
      soon();
    };
    const settled = () => {
      const pin = picked.current;
      if (pin !== null && pin.top === undefined) {
        picked.current = { ...pin, top: scroller.scrollTop };
      }
    };
    // The cards, and all the scroller holds: what grows above the cards
    // (the list over them on a phone) moves them too.
    const resized = new ResizeObserver(moved);
    resized.observe(list);
    // Cards that come, go or change places at the same height: in the
    // list of cards (a child of `list`, there only while it has cards), or
    // that list itself coming or going; never what changes inside a card.
    const reordered = new MutationObserver((records) => {
      if (
        records.some(
          ({ target }) => target === list || target.parentNode === list
        )
      ) {
        moved();
      }
    });
    reordered.observe(list, { childList: true, subtree: true });
    const content =
      scroller === document.documentElement
        ? document.body
        : scroller.firstElementChild;
    if (content !== null) {
      resized.observe(content);
    }
    const target = scroller === document.documentElement ? window : scroller;
    target.addEventListener("scroll", soon, { passive: true });
    target.addEventListener("scrollend", settled);
    window.addEventListener("resize", moved);
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      reordered.disconnect();
      target.removeEventListener("scroll", soon);
      target.removeEventListener("scrollend", settled);
      window.removeEventListener("resize", moved);
      clearTimeout(pickTimer.current);
      cancelAnimationFrame(pickFrame.current);
    };
  }, [stream]);
  useEffect(() => {
    const timer =
      flash === undefined
        ? undefined
        : setTimeout(() => {
            setFlash(undefined);
          }, durations.hold);
    return () => {
      clearTimeout(timer);
    };
  }, [flash]);
  /** Brings `id`'s card into view, holds the light on it, and rings it. */
  const pick = (id: string) => {
    picked.current = { id };
    clearTimeout(pickTimer.current);
    cancelAnimationFrame(pickFrame.current);
    // A card already in place moves nothing, so no scroll ends.
    pickTimer.current = setTimeout(() => {
      const pin = picked.current;
      const list = stream.current;
      if (pin?.id === id && pin.top === undefined && list !== null) {
        picked.current = { id, top: scrollerOf(list).scrollTop };
      }
    }, durations.hold);
    setSelected(id);
    setFlash(undefined);
    const list = stream.current;
    const card = cardIn(list, id);
    if (list !== null && card !== undefined) {
      const scroller = scrollerOf(list);
      const view = viewOf(scroller);
      const away = Math.abs(card.getBoundingClientRect().top - view.top);
      const jump = still || away > view.height;
      card.scrollIntoView({
        block: "start",
        behavior: jump ? "auto" : "smooth",
      });
      // A jump is over at once: the pin holds from where it landed.
      if (jump) {
        clearTimeout(pickTimer.current);
        picked.current = { id, top: scroller.scrollTop };
      }
    }
    // The ring comes on the next frame, so a second pick lights it again.
    pickFrame.current = requestAnimationFrame(() => {
      setFlash(id);
    });
  };
  // The card the address picked comes into view as Home opens, and stays
  // the one looked at until the person scrolls away from it.
  useEffect(() => {
    const id = first.current;
    const list = stream.current;
    const card = id === undefined ? undefined : cardIn(list, id);
    if (id !== undefined && list !== null && card !== undefined) {
      card.scrollIntoView({ block: "start" });
      picked.current = { id, top: scrollerOf(list).scrollTop };
    }
  }, [stream]);
  return { selected, flash, pick };
};
