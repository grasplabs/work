import type { BrainStoreCursor } from "@grasp-os/shared/brain-memories";

// Where a listing of the Brain's stores goes on, as whoever asked holds it
// between two pages: the store's own cursor, its moments as text. The one
// list of which fields hold a moment.

/** The fields of the Brain's cursors that hold a moment. */
const momentFields = new Set(["at", "learned", "learnedAt"]);

/** A field of a store's cursor as the page holds it: a moment as ISO 8601. */
const fieldOut = (value: unknown): string | boolean | null => {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return typeof value === "string" || typeof value === "boolean" ? value : null;
};

/** A store's cursor as the page holds it (`fieldOut`). */
export const cursorOut = (cursor: object): BrainStoreCursor =>
  Object.fromEntries(
    Object.entries(cursor).map(([field, value]: [string, unknown]) => [
      field,
      fieldOut(value),
    ])
  );

/**
 * A cursor as it was sent back, its moments as dates again, for the
 * Brain's own schema to check (memory-listing.ts, code-entities.ts):
 * anything else as it came, refused there.
 */
export const cursorIn = (cursor: unknown): unknown =>
  typeof cursor === "object" && cursor !== null && !Array.isArray(cursor)
    ? Object.fromEntries(
        Object.entries(cursor).map(([field, value]: [string, unknown]) => [
          field,
          momentFields.has(field) && typeof value === "string"
            ? new Date(value)
            : value,
        ])
      )
    : cursor;
