import { durations } from "@grasp-os/ui/lib/tokens.values";

export interface Point {
  x: number;
  y: number;
}

export interface GlanceCard {
  paused: boolean;
  /** Orb centre and card dimensions in viewport pixels, measured only at a glance. */
  position: () => Point & { width: number; height: number };
  title: () => Point;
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
  let focused: GlanceCard | undefined;
  let pointer: { card: GlanceCard; point: Point } | undefined;

  const target = () =>
    pointer?.card ??
    (focused !== undefined && visible.has(focused) ? focused : undefined);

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
            ready
              .filter((card) => card !== first)
              .map((card) => ({ card, position: card.position() }))
              .filter(({ position }) => neighbours(here, position))
          )
        : undefined;
    if (other === undefined) {
      const angle = random() * Math.PI * 2;
      look(first, {
        x: here.x + Math.cos(angle) * 20,
        y: here.y + Math.sin(angle) * 14,
      });
    } else {
      look(first, other.position);
      look(other.card, here);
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
          rest(other.card);
          wait();
        });
      }
    });
  };

  const wait = () => {
    if (visible.size > 0 && target() === undefined) {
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

  const respond = () => {
    cancel?.();
    cancel = undefined;
    const card = target();
    for (const each of looking) {
      if (each !== card) {
        rest(each);
      }
    }
    if (card === undefined) {
      wait();
    } else {
      aim(card, pointer?.point ?? card.title());
    }
  };

  return {
    update(cards: readonly GlanceCard[], reduced: boolean, hidden: boolean) {
      const previous = target();
      visible = new Set(
        reduced || hidden ? [] : cards.filter((card) => !card.paused)
      );
      if (pointer !== undefined && !visible.has(pointer.card)) {
        pointer = undefined;
      }
      if (
        previous !== target() ||
        visible.size === 0 ||
        [...looking].some((card) => !visible.has(card))
      ) {
        respond();
      } else if (cancel === undefined) {
        wait();
      }
    },
    // Tab can focus a card before the browser scrolls it into view. Remember
    // focus independently and measure the title only when the Orb is visible.
    focus: (card: GlanceCard, active: boolean) => {
      if (!active && focused !== card) {
        return;
      }
      const previous = target();
      focused = active ? card : undefined;
      if (previous !== target()) {
        respond();
      }
    },
    point: (card: GlanceCard, point: Point | null) => {
      if (!visible.has(card) || (point === null && card !== pointer?.card)) {
        return;
      }
      pointer = point === null ? undefined : { card, point };
      respond();
    },
  };
};
