import { createContext, use, useEffect, useRef } from "react";
import type { ReactNode, RefObject } from "react";

import { seeded } from "../brain/reveal-motion.ts";
import { directGlances } from "./card-glances.ts";
import type { GlanceCard } from "./card-glances.ts";

const nothingToRemove = () => {
  // No observer or listener was attached.
};

const pageClock = {
  now: () => performance.now(),
  after: (ms: number, run: () => void) => {
    const timer = window.setTimeout(run, ms);
    return () => {
      window.clearTimeout(timer);
    };
  },
};

/** Share visibility and one sequence across the whole page, including a change of tab. */
const watchCards = () => {
  const director = directGlances(pageClock, seeded(18));
  const mounted = new Map<Element, GlanceCard>();
  const visible = new Set<GlanceCard>();
  let observer: IntersectionObserver | undefined;
  let reduced: MediaQueryList | undefined;
  const refresh = () => {
    director.update([...visible], reduced?.matches ?? true, document.hidden);
  };
  return {
    point: director.point,
    add(element: Element, card: GlanceCard) {
      mounted.set(element, card);
      observer?.observe(element);
      return () => {
        observer?.unobserve(element);
        mounted.delete(element);
        if (visible.delete(card)) {
          refresh();
        }
      };
    },
    start() {
      if (typeof IntersectionObserver === "undefined") {
        return nothingToRemove;
      }
      reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
      reduced.addEventListener("change", refresh);
      document.addEventListener("visibilitychange", refresh);
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const card = mounted.get(entry.target);
          if (card !== undefined) {
            if (entry.isIntersecting) {
              visible.add(card);
            } else {
              visible.delete(card);
            }
          }
        }
        refresh();
      });
      for (const element of mounted.keys()) {
        observer.observe(element);
      }
      return () => {
        observer?.disconnect();
        observer = undefined;
        reduced?.removeEventListener("change", refresh);
        document.removeEventListener("visibilitychange", refresh);
        visible.clear();
        refresh();
      };
    },
  };
};

const Cards = createContext<RefObject<ReturnType<typeof watchCards>> | null>(
  null
);

export const CardGlances = ({ children }: { children: ReactNode }) => {
  const cards = useRef(watchCards());
  useEffect(() => cards.current.start(), []);
  return <Cards value={cards}>{children}</Cards>;
};

/** The pointer belongs to this card alone. With the keyboard, look toward its name. */
export const useCardGaze = (paused: boolean) => {
  const page = use(Cards);
  const host = useRef<HTMLSpanElement>(null);
  const orb = useRef<HTMLSpanElement>(null);
  const gaze = useRef<Pick<GlanceCard, "lookAt"> | null>(null);
  useEffect(() => {
    const cards = page?.current ?? null;
    const element = host.current;
    const face = orb.current;
    if (paused || cards === null || element === null || face === null) {
      return nothingToRemove;
    }
    const card: GlanceCard = {
      paused,
      position: () => {
        const { width, height } = element.getBoundingClientRect();
        const box = face.getBoundingClientRect();
        return {
          width,
          height,
          x: box.x + box.width / 2,
          y: box.y + box.height / 2,
        };
      },
      lookAt: (point) => gaze.current?.lookAt(point),
    };
    const remove = cards.add(face, card);
    const pointer = (event: PointerEvent) => {
      if (event.pointerType !== "touch") {
        cards.point(card, { x: event.clientX, y: event.clientY });
      }
    };
    const focus = () => {
      const title = element.querySelector("h2")?.getBoundingClientRect();
      if (title !== undefined && element.matches(":has(:focus-visible)")) {
        cards.point(card, { x: title.left, y: title.top + title.height / 2 });
      } else {
        cards.point(card, null);
      }
    };
    const blur = () => {
      cards.point(card, null);
    };
    element.addEventListener("pointermove", pointer);
    element.addEventListener("pointerleave", focus);
    element.addEventListener("focusin", focus);
    element.addEventListener("focusout", blur);
    return () => {
      remove();
      element.removeEventListener("pointermove", pointer);
      element.removeEventListener("pointerleave", focus);
      element.removeEventListener("focusin", focus);
      element.removeEventListener("focusout", blur);
    };
  }, [page, paused]);
  return { host, orb, gaze };
};
