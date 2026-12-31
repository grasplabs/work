// The reader's filter, part of nearly every statement of the Brain, never
// has SQLite plan the statement again on each run (reader-sets.ts
// `readableSql` says what does, and what that costs). No answer shows it
// and workerd doesn't tell, so this counts what SQLite asks an authorizer,
// which it does only as it plans. The filter alone: Node's SQLite refuses
// the memories statement (memories.ts) as nested too deep.
import { readdirSync, readFileSync } from "node:fs";
import { constants, DatabaseSync } from "node:sqlite";
import { URL } from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { readableSql } from "../src/reader-sets.ts";

const migrations = new URL("../src/db/migrations/", import.meta.url);

describe("planning a statement with the reader's filter", () => {
  it("happens once, whoever reads next", () => {
    const db = new DatabaseSync(":memory:");
    for (const file of readdirSync(migrations).toSorted()) {
      if (file.endsWith(".sql")) {
        db.exec(readFileSync(new URL(file, migrations), "utf-8"));
      }
    }
    let asked = 0;
    db.setAuthorizer(() => {
      asked += 1;
      return constants.SQLITE_OK;
    });
    /** Whether SQLite plans `sql` again as it runs with other values. */
    const plansAgain = (sql: string): boolean => {
      const statement = db.prepare(sql);
      // From 1 to 2: of a bare parameter of an `=`, SQLite tells only 0 and
      // 1 from every other value. workerd clears the values between runs,
      // which counts as a change whatever they are.
      statement.all(null, 1, "[]");
      asked = 0;
      statement.all(null, 2, "[]");
      return asked > 0;
    };
    const filtered = `WITH ${readableSql} SELECT ?1, reader_set FROM readable`;

    expect({
      filter: plansAgain(filtered),
      // The count sees a statement planned again.
      bare: plansAgain(filtered.replaceAll("+?2", "?2")),
    }).toStrictEqual({ filter: false, bare: true });
  });
});
