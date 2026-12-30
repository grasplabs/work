// Where a Soul is made: it is dark, and Stephen has a small light on his hand.
// The light grows with every answer, until somebody is
// born out of it and it is day (engine/film/making.js).
import { mountMaking as mount } from "#engine/making.js";
import type { Making as Film } from "#engine/making.js";

import { cardGone, onCard, watchCard } from "./card.ts";
import { stephen, worn } from "./design.ts";
import type { SoulDesign } from "./design.ts";

export type { Place } from "#engine/making.js";

export interface Making extends Omit<Film, "born" | "grow"> {
  /** After the first, second and third answer: it gets a skin, it lies on the floor, it is nearly as large as it gets. */
  grow: (answers: 1 | 2 | 3, design: SoulDesign) => Promise<boolean>;
  born: (design: SoulDesign, dark: boolean) => Promise<boolean>;
}

/** Live scenes that wait on the graphics card; told when it goes. */
const onCardGone = new Set<() => void>();
let watching = false;
const watchCardGone = (hear: () => void): (() => void) => {
  if (!watching) {
    watching = true;
    onCard((here) => {
      if (!here) {
        for (const each of onCardGone) {
          each();
        }
      }
    });
  }
  onCardGone.add(hear);
  return () => {
    onCardGone.delete(hear);
  };
};

/** Asked here as well as on the page, which hears of it a moment later: the engine's own clock never starts then, and nothing live would ever be over. */
const lessMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const runSafe = async (run: () => Promise<boolean>): Promise<boolean> => {
  try {
    return await run();
  } catch {
    return false;
  }
};

export const mountMaking = (
  host: HTMLElement,
  {
    dark,
    calm,
  }: {
    /** Whether the page it ends on is. */
    dark: boolean;
    /** Nothing moves: a still picture for each step. */
    calm: boolean;
  }
): Making => {
  const still = calm || lessMotion() || cardGone();
  const film = mount(host, {
    look: { stephen: worn(stephen) },
    theme: dark ? "dark" : "light",
    calm: still,
    // The page has a night of its own: the stage is only as large as they need it.
    bare: true,
  });
  watchCard();

  let stopped = false;
  let ended = Promise.withResolvers<boolean>();
  const settle = () => {
    ended.resolve(false);
    ended = Promise.withResolvers<boolean>();
  };
  const unwatch = watchCardGone(() => {
    // Only the live WebGL film waits on the graphics card; the still 2D picture settles at once.
    if (!still) {
      settle();
    }
  });
  // Answers never hang when the scene stops, its graphics card goes, or the engine throws.
  const wait = async (run: () => Promise<boolean>): Promise<boolean> => {
    if (stopped || (!still && cardGone())) {
      return false;
    }
    return await Promise.race([runSafe(run), ended.promise]);
  };
  return {
    ...film,
    there: film.there,
    get soul() {
      return film.soul;
    },
    name: async (text) => await wait(async () => await film.name(text)),
    grow: async (answers, design) =>
      await wait(
        async () => await film.grow(answers, { design: worn(design) })
      ),
    born: async (design, darkNow) =>
      await wait(
        async () =>
          await film.born({
            design: worn(design),
            theme: darkNow ? "dark" : "light",
          })
      ),
    home: async () => await wait(async () => await film.home()),
    stop: () => {
      if (stopped) {
        return;
      }
      stopped = true;
      unwatch();
      settle();
      film.stop();
    },
  };
};
