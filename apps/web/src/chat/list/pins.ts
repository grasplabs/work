import { useEffect } from "react";

import { keptWord } from "../../stored-preference.ts";
import { forgetStoredUnder } from "../../stored.ts";

// What a person pinned to their sidebar, by its ID, the newest pin first.

const names = { chat: "grasp.chat.pins", soul: "grasp.soul.pins" } as const;
const pins = {
  chat: keptWord(names.chat, "[]"),
  soul: keptWord(names.soul, "[]"),
};

export const forgetPins = (except?: string): void => {
  for (const name of Object.values(names)) {
    forgetStoredUnder(
      () => localStorage,
      `${name}:`,
      (key) => except !== undefined && key === `${name}:${except}`
    );
  }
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

const noneGone: ReadonlySet<string> = new Set();

/** Pins order only the person's own list. Core confirms removals (`gone`), including in other tabs. */
export const usePins = (
  kind: keyof typeof names,
  userId: string,
  gone = noneGone
) => {
  const raw = pins[kind].useWord(userId);
  const pinnedIds = idsOf(raw).filter((id) => !gone.has(id));
  useEffect(() => {
    if (idsOf(raw).some((id) => gone.has(id))) {
      pins[kind].keep(userId, JSON.stringify(pinnedIds));
    }
  }, [gone, kind, pinnedIds, raw, userId]);
  return {
    pinnedIds,
    togglePin: (id: string): boolean => {
      const pin = !pinnedIds.includes(id);
      const next = pin
        ? [id, ...pinnedIds]
        : pinnedIds.filter((each) => each !== id);
      pins[kind].keep(userId, JSON.stringify(next));
      return pin;
    },
  };
};
