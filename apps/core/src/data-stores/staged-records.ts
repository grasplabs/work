import { canonicalJson } from "@grasp-os/shared/json";
import { storedFieldsSchema } from "@grasp-os/shared/stores";
import type { StoreFields } from "@grasp-os/shared/stores";

import type { records } from "../db/data-store/schema.ts";

// A store's record as a commit stages it, and its fields as a row stores
// them: what the commit (host.ts) and its cascades (cascades.ts) share.

/** A store's record, as staged in a commit. */
export interface Staged {
  /** Its table's name, for what a refusal says. */
  table: string;
  tableId: string;
  recordId: string;
  /** The row as committed before this commit; none for a record it inserted. */
  base: typeof records.$inferSelect | undefined;
  /** Its fields as staged so far; null once the commit deleted it. */
  fields: StoreFields | null;
  /** Whether a cascade deleted it (cascades.ts), not one of the commit's writes. */
  cascaded?: true;
}

/** Where a staged record is kept: its table and ID, which can't collide. */
export const keyOf = (tableId: string, recordId: string): string =>
  JSON.stringify([tableId, recordId]);

/** A record's fields as stored: canonical, so equal fields store equal text. */
export const storedText = (fields: StoreFields): string =>
  canonicalJson(fields);

/** The fields a row stores. Its JSON is an object, as SQLite checks. */
export const fieldsOf = (row: { valueJson: string }): StoreFields =>
  storedFieldsSchema.parse(JSON.parse(row.valueJson));
