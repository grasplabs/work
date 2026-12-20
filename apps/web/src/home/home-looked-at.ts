import { durations } from "@grasp-os/ui/lib/tokens.values";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import type { HomeItem } from "./home-items.ts";
import { slotOf } from "./home-mail-stack.ts";
import { mailToggle } from "./home-mail-tray.tsx";
import { useAddressChange } from "./use-address-change.ts";
import { paneOf, useSettledScroll } from "./use-settled-scroll.ts";

// Which card the person is looking at, so its row in the list stands out:
// the last card whose top has passed a line in the view, moved to only once
// it is a little past it (or the one before once the current one is a
// little back under it), so it never flickers. That line goes from the top
// of the view to its foot as the page does, so the first card and the last
// have their turn too, however short. Where each card starts is
// measured once, and again only when the cards change size or the window
// does; a scroll looks it up, so many cards cost no more than a few.
// A row picked, or the address, brings its card into view and holds the
// light on it until the person scrolls away; so does pressing or typing in
// a card, which moves nothing.

/** Where in the view a card is "the one you are looking at": its top past this share of the view's height. */
const lookLine = 0.3;
/** How far past that line a card must go before the light moves to it. */
const pastBy = 24;
/** How far someone scrolls from a card held before the light follows the view again. */
const leaveBy = 48;

const slotIn = (box: HTMLElement | null, slot: string) =>
  box?.querySelector<HTMLElement>(`[data-home-slot="${CSS.escape(slot)}"]`);

/** Where each card starts in `pane`'s content, in order. */
const measured = (box: HTMLElement, pane: HTMLElement) => {
  const from = pane.getBoundingClientRect().top - pane.scrollTop;
  return [...box.querySelectorAll<HTMLElement>("[data-home-slot]")].map(
    (card) => ({
      slot: card.dataset.homeSlot ?? "",
      top: card.getBoundingClientRect().top - from,
    })
  );
};

/**
 * The line in `pane`'s content that a card's top must have passed: at the
 * view's top on the first of the page, so the first card is lit there, then
 * a share of the view down, and at its foot once the page ends.
 */
const lineOf = (pane: HTMLElement): number => {
  const { clientHeight, scrollHeight, scrollTop } = pane;
  const down = Math.min(scrollTop, clientHeight * lookLine);
  const left = scrollHeight - clientHeight - scrollTop;
  const last = Math.min(clientHeight, scrollHeight - clientHeight);
  const done = last <= 0 ? 0 : Math.max(0, 1 - left / last);
  return scrollTop + down + (clientHeight - down) * done;
};

/** A card led to: a new object each time, so the same one comes into view again. */
interface Led {
  slot: string;
  /** The mail of it led to. */
  mail?: string | undefined;
}

/** The card looked at, and leading to one; `chosen` is led to by the address. */
export const useLookedAt = (
  box: RefObject<HTMLElement | null>,
  cards: readonly HomeItem[],
  chosen: string | undefined
) => {
  const slots = [...new Set(cards.map(slotOf))];
  const ledTo = (id: string | undefined): Led | undefined => {
    const item = cards.find((each) => each.id === id);
    if (item === undefined) {
      return undefined;
    }
    const slot = slotOf(item);
    // The mail card's own row goes by its first mail: it leads to its top.
    const first = cards.find((each) => slotOf(each) === slot);
    return { slot, mail: first === item ? undefined : item.id };
  };
  const [led, setLed] = useState(() => ledTo(chosen));
  const [looked, setLooked] = useState(led?.slot);
  // What goes from Home leads on to the next after where it was.
  const [order, setOrder] = useState<readonly string[]>(slots);
  const after = order.slice(order.indexOf(looked ?? "") + 1);
  const selected =
    looked !== undefined && slots.includes(looked)
      ? looked
      : (after.find((slot) => slots.includes(slot)) ??
        (looked === undefined ? slots[0] : slots.at(-1)));
  if (selected !== looked) {
    setLooked(selected);
  }
  if (order.join(" ") !== slots.join(" ")) {
    setOrder(slots);
  }
  useAddressChange(chosen, (id) => {
    const to = ledTo(id);
    // The row pressed led there already.
    if (to !== undefined && (to.slot !== led?.slot || to.mail !== led.mail)) {
      setLed(to);
      setLooked(to.slot);
    }
  });
  /** The card held, and how far the page was scrolled then: none while it is on its way. */
  const held = useRef<{ top: number | undefined } | null>(null);
  useEffect(() => {
    const list = box.current;
    if (list === null) {
      return nothing;
    }
    const heard = new AbortController();
    /** Someone is at a card: the light is on it, and nothing moves. */
    const at = ({ target }: Event) => {
      const card =
        target instanceof Element
          ? target.closest<HTMLElement>("[data-home-slot]")
          : null;
      if (card !== null) {
        held.current = { top: paneOf(list)?.scrollTop ?? 0 };
        setLooked(card.dataset.homeSlot);
      }
    };
    const { signal } = heard;
    list.addEventListener("pointerdown", at, { signal });
    list.addEventListener("focusin", at, { signal });
    return () => {
      heard.abort();
    };
  }, [box]);
  useEffect(() => {
    const list = box.current;
    const pane = list === null ? undefined : paneOf(list);
    if (list === null || pane === undefined) {
      return nothing;
    }
    let tops: ReturnType<typeof measured> | undefined;
    let frame = 0;
    const follow = () => {
      frame = 0;
      if (held.current !== null) {
        const { top } = held.current;
        if (top === undefined || Math.abs(pane.scrollTop - top) < leaveBy) {
          return;
        }
        held.current = null;
      }
      const known = tops ?? measured(list, pane);
      tops = known;
      const line = lineOf(pane);
      const under = Math.max(
        0,
        known.findLastIndex(({ top }) => top <= line)
      );
      setLooked((was) => {
        const now = known.findIndex(({ slot }) => slot === was);
        if (now === -1 || now === under) {
          return known[under]?.slot ?? was;
        }
        const far =
          under > now
            ? (known[under]?.top ?? line) <= line - pastBy
            : (known[now]?.top ?? line) >= line + pastBy;
        return far ? known[under]?.slot : was;
      });
    };
    const soon = () => {
      if (frame === 0) {
        frame = requestAnimationFrame(follow);
      }
    };
    const settled = () => {
      if (held.current !== null && held.current.top === undefined) {
        held.current = { top: pane.scrollTop };
      }
    };
    // The cards, and all the pane holds: what grows above the cards (the
    // list over them on a phone) moves them too.
    const moved = () => {
      tops = undefined;
      soon();
    };
    const resized = new ResizeObserver(moved);
    for (const part of [list, pane, pane.firstElementChild]) {
      if (part !== null) {
        resized.observe(part);
      }
    }
    // Cards that come, go or change places at the same height.
    const reordered = new MutationObserver(moved);
    reordered.observe(list, { childList: true });
    const heard = new AbortController();
    const { signal } = heard;
    pane.addEventListener("scroll", soon, { passive: true, signal });
    pane.addEventListener("scrollend", settled, { signal });
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      reordered.disconnect();
      heard.abort();
    };
  }, [box]);
  useSettledScroll(
    led,
    box,
    () =>
      led === undefined
        ? undefined
        : ((led.mail === undefined
            ? null
            : mailToggle(box.current, led.mail)) ??
          slotIn(box.current, led.slot)),
    "start"
  );
  useEffect(() => {
    if (led === undefined) {
      return nothing;
    }
    const mine = { top: undefined };
    held.current = mine;
    // A card in its place already scrolls nothing, and not every browser says a scroll ended.
    const timer = setTimeout(() => {
      const pane = box.current === null ? undefined : paneOf(box.current);
      if (held.current === mine && pane !== undefined) {
        held.current = { top: pane.scrollTop };
      }
    }, durations.hold);
    return () => {
      clearTimeout(timer);
    };
  }, [box, led]);
  return {
    selected,
    /** Brings the card of `id` into view, and its mail in it. */
    lead: (id: string) => {
      const to = ledTo(id);
      setLed(to);
      setLooked(to?.slot);
    },
  };
};
