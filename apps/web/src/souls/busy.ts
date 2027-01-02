// Where somebody is busy on the page: their pointer, or the box they type in.
// The Souls standing there may look that way (life.ts). Nothing is heard
// while none of them asks.

export interface Busy {
  x: number;
  y: number;
  /** It is a box somebody types in. */
  typed: boolean;
}

/** So often at most they are told, in ms. */
const EVERY = 120;

const heard = new Set<(busy: Busy) => void>();
let told = Number.NEGATIVE_INFINITY;
const tell = (find: () => Busy) => {
  const now = performance.now();
  if (now - told >= EVERY) {
    told = now;
    const busy = find();
    for (const hear of heard) {
      hear(busy);
    }
  }
};
const moved = ({ clientX: x, clientY: y, pointerType }: PointerEvent) => {
  if (pointerType === "mouse") {
    tell(() => ({ x, y, typed: false }));
  }
};
const typed = ({ target }: Event) => {
  if (target instanceof HTMLElement) {
    tell(() => {
      const { left, top, width, height } = target.getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2, typed: true };
    });
  }
};

/** Calls `hear` with where that is, until what it gives is called. */
export const onBusy = (hear: (busy: Busy) => void): (() => void) => {
  if (heard.size === 0) {
    told = Number.NEGATIVE_INFINITY;
    window.addEventListener("pointermove", moved, { passive: true });
    document.addEventListener("input", typed);
  }
  heard.add(hear);
  return () => {
    heard.delete(hear);
    if (heard.size === 0) {
      window.removeEventListener("pointermove", moved);
      document.removeEventListener("input", typed);
    }
  };
};
