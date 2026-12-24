// Where a Soul is made: it is dark, and Stephen has a small light on his hand.
// Every answer goes into the light, and the light grows, until somebody is
// born out of it and it is day (engine/film/making.js).
import { mountMaking as mount } from "#engine/making.js";
import type { Making as Film } from "#engine/making.js";

import { stephen, worn } from "./design.ts";
import type { SoulDesign } from "./design.ts";

export type { Place } from "#engine/making.js";

export interface Making extends Omit<Film, "born" | "grow"> {
  /** After the first, second and third answer: it gets a skin, it lies on the floor, it has hands. */
  grow: (answers: 1 | 2 | 3, design: SoulDesign) => Promise<boolean>;
  born: (design: SoulDesign, dark: boolean) => Promise<boolean>;
}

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
  const film = mount(host, {
    look: { stephen: worn(stephen) },
    theme: dark ? "dark" : "light",
    calm,
  });
  return {
    ...film,
    there: film.there,
    get soul() {
      return film.soul;
    },
    grow: async (answers, design) =>
      await film.grow(answers, { design: worn(design) }),
    born: async (design, darkNow) =>
      await film.born({
        design: worn(design),
        theme: darkNow ? "dark" : "light",
      }),
  };
};
