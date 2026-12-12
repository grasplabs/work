import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

// Which card the person is looking at, so its row in the list stands out
// (`selected`): the last card whose top has passed a line near the top of
// the view, moved to only once it is a little past it (or the one before
// once the current one is a little back under it), so it never flickers.
// A row picked (`pick`) brings its card into view with a ring for a
// moment, and holds the light on it until the person scrolls away.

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
  useEffect(() => {
    const list = stream.current;
    if (list === null) {
      return () => {
        picked.current = null;
      };
    }
    const scroller = scrollerOf(list);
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
      const view =
        scroller === document.documentElement
          ? { top: 0, height: window.innerHeight }
          : scroller.getBoundingClientRect();
      const line = view.top + view.height * lookLine;
      const cards = [...list.querySelectorAll<HTMLElement>("[data-home-item]")];
      const tops = cards.map((card) => card.getBoundingClientRect().top);
      const under = Math.max(
        tops.findLastIndex((top) => top <= line),
        0
      );
      setSelected((was) => {
        const now = cards.findIndex((card) => card.dataset.homeItem === was);
        const next = cards[under]?.dataset.homeItem;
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
    const settled = () => {
      const pin = picked.current;
      if (pin !== null && pin.top === undefined) {
        picked.current = { ...pin, top: scroller.scrollTop };
      }
    };
    const target = scroller === document.documentElement ? window : scroller;
    target.addEventListener("scroll", soon, { passive: true });
    target.addEventListener("scrollend", settled);
    window.addEventListener("resize", soon);
    return () => {
      cancelAnimationFrame(frame);
      target.removeEventListener("scroll", soon);
      target.removeEventListener("scrollend", settled);
      window.removeEventListener("resize", soon);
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
    // A card already in place moves nothing, so no scroll ends.
    setTimeout(() => {
      const pin = picked.current;
      const list = stream.current;
      if (pin?.id === id && pin.top === undefined && list !== null) {
        picked.current = { id, top: scrollerOf(list).scrollTop };
      }
    }, durations.hold);
    setSelected(id);
    setFlash(undefined);
    cardIn(stream.current, id)?.scrollIntoView({
      block: "start",
      behavior: still ? "auto" : "smooth",
    });
    // The ring comes on the next frame, so a second pick lights it again.
    requestAnimationFrame(() => {
      setFlash(id);
    });
  };
  // The card the address picked comes into view as Home opens.
  useEffect(() => {
    if (first.current !== undefined) {
      cardIn(stream.current, first.current)?.scrollIntoView({
        block: "start",
      });
    }
  }, [stream]);
  return { selected, flash, pick };
};
