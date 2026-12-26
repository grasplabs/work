import { readFileSync } from "node:fs";

import * as brainStore from "@grasp-os/brain/schema";
import { personColumn } from "@grasp-os/shared/person-columns";
import { is } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vite-plus/test";

import * as auditLog from "../src/db/audit-log/schema.ts";
import * as chat from "../src/db/chat/schema.ts";
import * as core from "../src/db/core/schema.ts";
import * as dataStore from "../src/db/data-store/schema.ts";
import * as draftStore from "../src/db/draft-store/schema.ts";
import * as onboarding from "../src/db/onboarding/schema.ts";
import * as teammate from "../src/db/teammate/schema.ts";
import * as workspace from "../src/db/workspace/schema.ts";
import {
  erasureAreas,
  erasureInventory,
  noPerson,
  reviewedPersonColumns,
  storesWithoutTables,
} from "../src/organization/erasure/person-erasure-inventory.ts";

// What erasing a person does to every place core keeps data, about them
// or not (GRA-903, GRA-1189): each table of core's databases is classified
// in organization/erasure/person-erasure-inventory.ts. A new one, or one gone,
// fails here, so the inventory keeps up with the schemas. So does every other
// store core keeps, held to wrangler.jsonc.

// Every database core keeps: a new one goes here too, or the guard can't see it.
// `brainStore` is the new Brain's shared store (its `BrainStore` named
// `brain`); a person's own store has the same tables and is erased whole
// (organization/erasure/person-erasure-inventory.ts).
const schemas = {
  teammate,
  core,
  workspace,
  chat,
  onboarding,
  dataStore,
  draftStore,
  auditLog,
  brainStore,
};

/** The Durable Object classes whose storage is one of `schemas`. */
const classesWithTables = [
  "Workspace",
  "ChatSession",
  "ChannelConversation",
  "Teammate",
  "Onboarding",
  "DataStore",
  // Each keeps a draft (`draftStore`).
  "AppPreview",
  "DraftWatch",
  "ConnectorDraft",
  "AuditLog",
  "BrainStore",
];

/** Core's configuration, as it deploys. */
const configuration = readFileSync(
  `${import.meta.dirname}/../wrangler.jsonc`,
  "utf-8"
);

/** Every table of core's databases, by `<database>.<table>`. */
const tables = new Map<string, SQLiteTable>(
  Object.entries(schemas).flatMap(([database, schema]) =>
    Object.values(schema).flatMap((value) =>
      is(value, SQLiteTable)
        ? [[`${database}.${getTableConfig(value).name}`, value] as const]
        : []
    )
  )
);

describe("the inventory of what erasing a person does", () => {
  it("classifies every table, and lists none that doesn't exist", () => {
    const listed = new Set(Object.keys(erasureInventory));
    expect({
      unclassified: [...tables.keys()]
        .filter((table) => !listed.has(table))
        .toSorted(),
      stale: [...listed].filter((table) => !tables.has(table)).toSorted(),
    }).toStrictEqual({ unclassified: [], stale: [] });
  });

  it("classifies every Durable Object without tables of ours, and every bucket", () => {
    const listed = Object.keys(storesWithoutTables);
    const classes = [
      ...configuration.matchAll(/"class_name": "(?<name>\w+)"/gu),
    ].map(({ groups }) => groups?.name ?? "");
    const buckets = [
      ...configuration.matchAll(/"binding": "(?<name>\w+)",\s+"bucket_name"/gu),
    ].map(({ groups }) => groups?.name ?? "");
    expect({
      objects: [
        ...classesWithTables,
        ...listed
          .filter((store) => store.startsWith("object."))
          .map((store) => store.slice("object.".length)),
      ].toSorted(),
      buckets: new Set(
        listed
          .filter((store) => store.includes("/"))
          .map((store) => store.slice(0, store.indexOf("/")))
      ),
    }).toStrictEqual({
      objects: classes.toSorted(),
      buckets: new Set(buckets),
    });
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

  it("names a known erasure area for everything it erases", () => {
    const areas = new Set<string>(erasureAreas);
    const unknown = Object.entries({
      ...erasureInventory,
      ...storesWithoutTables,
    }).flatMap(([store, kind]) =>
      "erased" in kind && !areas.has(kind.erased) ? [store] : []
    );
    expect(unknown).toStrictEqual([]);
  });

  it("erases a table with the one it names when that one's deletes cascade to it", () => {
    const loose = Object.entries(erasureInventory).flatMap(([name, kind]) => {
      if (!("erased" in kind && kind.via !== undefined)) {
        return [];
      }
      const table = tables.get(name);
      const cascades =
        table !== undefined &&
        getTableConfig(table).foreignKeys.some((key) => {
          const { foreignTable } = key.reference();
          return (
            getTableConfig(foreignTable).name === kind.via &&
            key.onDelete === "cascade"
          );
        });
      return cascades ? [] : [name];
    });
    expect(loose).toStrictEqual([]);
  });
});
