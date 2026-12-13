import { durations } from "@grasp-os/ui/lib/tokens.values";

export interface Point {
  x: number;
  y: number;
}

export interface GlanceCard {
  paused: boolean;
  /** Orb centre and card dimensions in viewport pixels, measured only at a glance. */
  position: () => Point & { width: number; height: number };
  lookAt: (point: Point | null) => void;
}

interface Clock {
  now: () => number;
  after: (ms: number, run: () => void) => () => void;
}

// The gap between cards is small compared with a card. Never look through a
// missing or sleeping card, diagonally, or from the end of one row to the next.
const neighbours = (a: ReturnType<GlanceCard["position"]>, b: Point) => {
  const x = Math.abs(a.x - b.x);
  const y = Math.abs(a.y - b.y);
  return (x < 1 && y < a.height * 1.5) || (y < 1 && x < a.width * 1.5);
};

/** One timer for the page. Only the stage paints the shifts between stills. */
export const directGlances = (clock: Clock, random: () => number) => {
  let visible = new Set<GlanceCard>();
  const restingUntil = new WeakMap<GlanceCard, number>();
  const looking = new Set<GlanceCard>();
  const returning = new Map<GlanceCard, number>();
  let cancel: (() => void) | undefined;
  let pointed: GlanceCard | undefined;

  const later = (ms: number, run: () => void) => {
    cancel?.();
    cancel = clock.after(ms, () => {
      cancel = undefined;
      run();
    });
  };

  const rest = (card: GlanceCard) => {
    if (looking.delete(card)) {
      card.lookAt(null);
      returning.set(card, clock.now() + durations.open);
    }
  };

  const look = (card: GlanceCard, point: Point) => {
    returning.delete(card);
    looking.add(card);
    card.lookAt(point);
  };

  const pick = <T>(choices: readonly T[]) =>
    choices[Math.floor(random() * choices.length)];

  const glance = (wait: () => void) => {
    const now = clock.now();
    returning.clear();
    const ready = [...visible].filter(
      (card) => (restingUntil.get(card) ?? 0) <= now
    );
    const first = pick(ready);
    if (first === undefined) {
      wait();
      return;
    }
    const here = first.position();
    const other =
      random() < 0.18
        ? pick(
            ready.filter(
              (card) => card !== first && neighbours(here, card.position())
            )
          )
        : undefined;
    if (other === undefined) {
      const angle = random() * Math.PI * 2;
      look(first, {
        x: here.x + Math.cos(angle) * 20,
        y: here.y + Math.sin(angle) * 14,
      });
    } else {
      look(first, other.position());
      look(other, here);
    }
    for (const card of looking) {
      restingUntil.set(card, now + 14_000 + random() * 9000);
    }
    // Both hold their gaze, then one breaks eye contact a beat before the other.
    later(900 + random() * 650, () => {
      rest(first);
      if (other === undefined) {
        wait();
      } else {
        later(420, () => {
          rest(other);
          wait();
        });
      }
    });
  };

  const wait = () => {
    if (visible.size > 0 && pointed === undefined) {
      later(2800 + random() * 3400, () => {
        glance(wait);
      });
    }
  };

  // A fast sweep over several cards can catch two still returning to centre.
  // Keep the latest pointer position and wait only for the first free place.
  const aim = (card: GlanceCard, point: Point) => {
    const now = clock.now();
    for (const [each, until] of returning) {
      if (until <= now) {
        returning.delete(each);
      }
    }
    if (returning.size === 2 && !returning.has(card)) {
      later(Math.min(...returning.values()) - now, () => {
        aim(card, point);
      });
    } else {
      look(card, point);
    }
  };

  return {
    update(cards: readonly GlanceCard[], reduced: boolean, hidden: boolean) {
      visible = new Set(
        reduced || hidden ? [] : cards.filter((card) => !card.paused)
      );
      if (
        visible.size === 0 ||
        [...looking].some((card) => !visible.has(card)) ||
        (pointed !== undefined && !visible.has(pointed))
      ) {
        cancel?.();
        cancel = undefined;
        pointed = undefined;
        for (const card of looking) {
          rest(card);
        }
      }
      if (cancel === undefined) {
        wait();
      }
    },
    point: (card: GlanceCard, point: Point | null) => {
      if (!visible.has(card) || (point === null && card !== pointed)) {
        return;
      }
      cancel?.();
      cancel = undefined;
      for (const each of looking) {
        if (each !== card || point === null) {
          rest(each);
        }
      }
      if (point === null) {
        pointed = undefined;
        wait();
      } else {
        pointed = card;
        aim(card, point);
      }
    },
  };
};
