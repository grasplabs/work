// Home when all is done: a person's Souls lie in one heap round Stephen for as
// long as nothing waits, and leave as something does
// (engine/film/together/home.js).
import { mountHome as mount } from "#engine/home.js";
import type { Home } from "#engine/home.js";

import { watchCard } from "./card.ts";
import type { SoulDesign } from "./design.ts";

export type { Home } from "#engine/home.js";

/** One who lies there, by the name the page has for it. */
export interface Mate {
  id: string;
  design: SoulDesign;
}

export const mountHome = (
  host: HTMLElement,
  team: readonly Mate[],
  how: Parameters<typeof mount>[2]
): Home => {
  const mounted = mount(
    host,
    team.map(({ id, design: { soul, colours } }) => ({
      id,
      design: { soul, palette: colours },
    })),
    how
  );
  watchCard();
  return mounted;
};
