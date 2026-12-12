import { useEffect } from "react";

import { forgetStoredUnder } from "../stored.ts";
import { keptWord } from "./kept-word.ts";

const name = "grasp.chat.pins";
const pins = keptWord(name, "[]");

export const forgetPins = (except?: string): void => {
  forgetStoredUnder(
    () => localStorage,
    `${name}:`,
    (key) => except !== undefined && key === `${name}:${except}`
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

/** Pins order only the person's own list. Core confirms removals, including in other tabs. */
export const usePinnedChatIds = (userId: string, gone: ReadonlySet<string>) => {
  const raw = pins.useWord(userId);
  const pinnedIds = idsOf(raw).filter((id) => !gone.has(id));
  useEffect(() => {
    if (idsOf(raw).some((id) => gone.has(id))) {
      pins.keep(userId, JSON.stringify(pinnedIds));
    }
  }, [gone, pinnedIds, raw, userId]);
  return {
    pinnedIds,
    togglePin: (id: string): boolean => {
      const pin = !pinnedIds.includes(id);
      const next = pin
        ? [id, ...pinnedIds]
        : pinnedIds.filter((each) => each !== id);
      pins.keep(userId, JSON.stringify(next));
      return pin;
    },
  };
};
