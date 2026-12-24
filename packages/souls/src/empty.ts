// Where a page has nothing to show, one of the Souls plays in a few seconds
// why that is, and then rests there (engine/film/empty.js).
import { mountEmpty as mount } from "#engine/empty.js";
import type { EmptyScreen } from "#engine/empty.js";

import { watchCard } from "./card.ts";

export type { EmptyScreen } from "#engine/empty.js";

export const mountEmpty = (
  host: HTMLElement,
  how: Parameters<typeof mount>[1]
): EmptyScreen => {
  const mounted = mount(host, how);
  watchCard();
  return mounted;
};
