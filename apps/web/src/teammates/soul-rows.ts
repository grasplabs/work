import { useState } from "react";

// The rows of a Soul's own page, and which of them are open.

/** By the name an address opens them with. */
export const soulRows = [
  "work",
  "how",
  "can",
  "routines",
  "apps",
  "checks",
  "may",
  "calendars",
  "looks",
  "sharing",
  "delete",
] as const;
export type RowId = (typeof soulRows)[number];

const idOf = (id: RowId) => `soul-${id}`;

/** Which rows are open: those the person opened, and the one that is as the page opens. */
export const useRows = (first: RowId | undefined) => {
  const [open, setOpen] = useState<ReadonlySet<RowId>>(
    new Set(first === undefined ? [] : [first])
  );
  const turn = (id: RowId, on: boolean) => {
    setOpen((before) => {
      const after = new Set(before);
      if (on) {
        after.add(id);
      } else {
        after.delete(id);
      }
      return after;
    });
  };
  return {
    /** What the row `id` is told. */
    row: (id: RowId) => ({
      id: idOf(id),
      open: open.has(id),
      onOpen: (on: boolean) => {
        turn(id, on);
      },
    }),
    /** Opens it from another part of the page, and goes there. */
    leadTo: (id: RowId) => {
      turn(id, true);
      document.querySelector<HTMLElement>(`#${idOf(id)}`)?.focus();
    },
  };
};
export type SoulRows = ReturnType<typeof useRows>;
