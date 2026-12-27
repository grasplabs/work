import { personColumn } from "@grasp-os/shared/person-columns";
import { is } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vite-plus/test";

import {
  erasureInventory,
  noPerson,
  reviewedPersonColumns,
} from "../src/erasure/person-erasure-inventory.ts";

// What erasing a person does to every place connect keeps data, about them
// or not (GRA-903, GRA-1189): each table is classified in
// erasure/person-erasure-inventory.ts. A new one, or one gone, fails here.

/** Not a schema: Drizzle Kit's config and its generated migrations. */
const notSchema = (file: string): boolean =>
  file.endsWith("/drizzle.config.ts") || file.includes("/migrations/");

/**
 * Every module under src/db/ but `notSchema`, found by Vite (and loaded,
 * only those), so a Durable Object's schema added later is read too,
 * whatever its file's name: connect's database's tables by name, an
 * object's as `<folder>.<table>`, the folder's dashes as underscores.
 */
const schemas = await Promise.all(
  Object.entries(import.meta.glob("../src/db/**/*.ts"))
    .filter(([file]) => !notSchema(file))
    .map(async ([file, load]) => {
      const folder = /^\.\.\/src\/db\/(?<folder>.+)\/[^/]+\.ts$/u.exec(file)
        ?.groups?.folder;
      const prefix =
        folder === undefined ? "" : `${folder.replaceAll("-", "_")}.`;
      const loaded: unknown = await load();
      return {
        prefix,
        values:
          typeof loaded === "object" && loaded !== null
            ? Object.values(loaded)
            : [],
      };
    })
);

/**
 * Every table of connect's database and of its objects' schemas, by name:
 * one a module re-exports from another counts once.
 */
const tables = new Map<string, SQLiteTable>(
  schemas.flatMap(({ prefix, values }) =>
    values.flatMap((value: unknown) =>
      is(value, SQLiteTable)
        ? [[`${prefix}${getTableConfig(value).name}`, value] as const]
        : []
    )
  )
);

describe("the inventory of what erasing a person does in connect", () => {
  it("classifies every table, and lists none that doesn't exist", () => {
    const listed = new Set(Object.keys(erasureInventory));
    expect({
      unclassified: [...tables.keys()]
        .filter((table) => !listed.has(table))
        .toSorted(),
      stale: [...listed].filter((table) => !tables.has(table)).toSorted(),
    }).toStrictEqual({ unclassified: [], stale: [] });
  });

  it("says why a table whose columns name a person holds none", () => {
    const unexplained = [...tables].flatMap(([name, table]) =>
      erasureInventory[name] === noPerson &&
      getTableConfig(table).columns.some((column) =>
        personColumn.test(column.name)
      )
        ? [name]
        : []
    );
    expect(unexplained).toStrictEqual([]);
  });

  it("has reviewed every column that names a person, on every table", () => {
    const changed = [...tables].flatMap(([name, table]) => {
      const columns = getTableConfig(table)
        .columns.map((column) => column.name)
        .filter((column) => personColumn.test(column))
        .toSorted();
      const reviewed = reviewedPersonColumns[name] ?? [];
      return columns.join(",") === [...reviewed].toSorted().join(",")
        ? []
        : [{ table: name, columns, reviewed }];
    });
    const stale = Object.keys(reviewedPersonColumns).filter(
      (name) => !tables.has(name)
    );
    expect({ changed, stale }).toStrictEqual({ changed: [], stale: [] });
  });
});
