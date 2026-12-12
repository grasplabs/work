import { getTableColumns, is, SQL, sql } from "drizzle-orm";
import type { BaseSQLiteDatabase, SQLiteTable } from "drizzle-orm/sqlite-core";

// Every insert from a select names each column. Drizzle writes an
// insert's column list from the table, every column in its order, so a
// select that passed its values by position would take the wrong columns
// once one is added or moved, and nothing would say so. A statement that
// reads other tables is a typed select, `db.select({ column: … })`, whose
// fields drizzle checks against the table's, by name and in order. One
// row of values under a condition is `insertWhere`.

/** A driver-ready value to insert, as a column of the select that inserts it. */
export const value = <T extends string | number | null>(
  literal: T,
  column: string
): SQL.Aliased<T> => sql<T>`${literal}`.as(column);

/** A row of `table`: each column's value as the table reads it, or as SQL. */
export type InsertedRow<TTable extends SQLiteTable> = {
  [Key in keyof TTable["$inferSelect"]]: TTable["$inferSelect"][Key] | SQL;
};

/**
 * Inserts `row` into `table` only while `condition` holds as the
 * statement runs: one statement, so nothing lands between the check and
 * the insert. Each column's value as the table stores it, named by the
 * table's own columns. `outboxedIfChanged` after it records it only if it
 * landed.
 */
export const insertWhere = <
  TTable extends SQLiteTable,
  TResultKind extends "sync" | "async",
  TRunResult,
>(
  db: Pick<BaseSQLiteDatabase<TResultKind, TRunResult>, "insert">,
  table: TTable,
  row: InsertedRow<TTable>,
  condition: SQL | undefined
) => {
  if (condition === undefined) {
    throw new Error("insertWhere requires a condition");
  }
  const values = Object.entries(getTableColumns(table)).map(([key, column]) => {
    const stored: unknown = Reflect.get(row, key);
    if (stored === undefined) {
      throw new Error(`insertWhere missing value for column ${key}`);
    }
    if (is(stored, SQL)) {
      return stored;
    }
    return stored === null
      ? sql`NULL`
      : sql`${column.mapToDriverValue(stored)}`;
  });
  // Each value by its column, every column of the table's in its order:
  // what drizzle names the insert's columns by.
  return db
    .insert(table)
    .select(sql`SELECT ${sql.join(values, sql`, `)} WHERE ${condition}`);
};
