import { keptWord } from "../stored-preference.ts";
import { forgetStoredUnder } from "../stored.ts";

// What a person keeps of the Apps page in this browser, as the chat's pins
// (chat/list/pins.ts) and its box (chat/composer/composer-light.ts) are kept:
// one word each, one entry per person (stored-preference.ts). Their pinned
// Apps, the most recently pinned first, and whether they look at the Apps as a
// grid or a list.

const pinsName = "grasp.apps.pins";
const pins = keptWord(pinsName, "[]");

/** How the Apps are laid out. */
export type AppsView = "grid" | "list";

const view = keptWord("grasp.apps.view", "grid");

/** Forgets the pinned Apps kept here, but `except`'s. */
export const forgetAppPins = (except?: string): void => {
  forgetStoredUnder(
    () => localStorage,
    `${pinsName}:`,
    (key) => except !== undefined && key === `${pinsName}:${except}`
  );
};

const idsOf = (raw: string): string[] => {
  try {
    const ids: unknown = JSON.parse(raw);
    return Array.isArray(ids)
      ? ids.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
};

/**
 * `userId`'s pinned Apps, the most recently pinned first, and how to pin or
 * unpin one. An App no longer listed keeps its pin until it is unpinned:
 * it only orders what is listed.
 */
export const usePinnedApps = (userId: string) => {
  const pinned = idsOf(pins.useWord(userId));
  return {
    pinned,
    /** Pins `id` first, or unpins it; whether it is pinned now. */
    togglePin: (id: string): boolean => {
      const pin = !pinned.includes(id);
      const next = pin ? [id, ...pinned] : pinned.filter((each) => each !== id);
      pins.keep(userId, JSON.stringify(next));
      return pin;
    },
  };
};

/** How `userId` looks at the Apps, and how to change it. */
export const useAppsView = (userId: string) => {
  const word = view.useWord(userId);
  const chosen: AppsView = word === "list" ? "list" : "grid";
  return {
    view: chosen,
    choose: (next: AppsView): void => {
      view.keep(userId, next);
    },
  };
};
