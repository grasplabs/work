import { mintRecordId } from "@grasp-os/shared/record-ids";

import type { Id } from "../common/value-types.ts";

/**
 * A new record's ID for `table`, made on the page as core makes one (a
 * lower-case UUIDv7): pass it to the mutation that adds the record, which
 * inserts it under it (`ctx.db.insert(table, fields, { id })`), and show
 * the record under it at once, so the page can act on it before the
 * mutation answers. An ID names a record and grants nothing: who may read
 * or change it is the table's access, as for any. Its time orders nothing:
 * a record's creation time is core's.
 */
export const newId = <TableName extends string>(
  table: TableName
): Id<TableName> => {
  if (table === "") {
    throw new TypeError("newId names the table the record is for.");
  }
  // SAFETY: core's own shape of a record ID, which `v.id` checks again.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return mintRecordId() as Id<TableName>;
};
