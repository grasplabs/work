import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { URL } from "node:url";

import { describe, expect, it } from "vite-plus/test";

// What the schema itself refuses, whatever the code above it does: a
// version or a memory changed once written, and evidence that names no
// passage. Asked of the schema as every migration leaves it.

const directory = new URL("../src/db/migrations/", import.meta.url);

/** An empty store of today's schema. */
const emptyStore = (): DatabaseSync => {
  const db = new DatabaseSync(":memory:");
  for (const name of readdirSync(directory).toSorted()) {
    if (name.endsWith(".sql")) {
      db.exec(readFileSync(new URL(name, directory), "utf-8"));
    }
  }
  return db;
};

describe("a source's kept version", () => {
  it("takes a new evidence week, and no other change", () => {
    using db = emptyStore();
    db.exec(`INSERT INTO reader_sets(id,key) VALUES(1,'members');
      INSERT INTO files(hash,refs,written_at) VALUES('file',1,1);
      INSERT INTO source_versions(source,version,file,reader_set,added_at)
      VALUES('claim:team',1,'file',1,42)`);

    db.exec("UPDATE source_versions SET evidence_week='2026-W08'");

    expect(() => {
      db.exec("UPDATE source_versions SET version=2, evidence_week=NULL");
    }).toThrow("never updated");
    expect(
      db
        .prepare(
          "SELECT source, version, added_at, evidence_week FROM source_versions"
        )
        .get()
    ).toMatchObject({
      source: "claim:team",
      version: 1,
      added_at: 42,
      evidence_week: "2026-W08",
    });
  });
});

describe("a memory's evidence", () => {
  it("names a whole passage or none, and never changes once written", () => {
    using db = emptyStore();
    db.exec(`INSERT INTO entities(id,kind) VALUES ('customer','customer');
      INSERT INTO memories(id,entity,value_key,one_value,type,statement,writer,lineage,lineage_order,speaker,learned_at,readers,said_at)
      VALUES ('note',1,'key',0,'fact','Earlier note','author','writer',1,'{}',1,'[]',42)`);
    const judgment =
      db.prepare(`INSERT INTO memory_ins(memory,source,chunk_position,quote_start,quote_end)
      VALUES(1,'doc',?,?,?)`);
    const memory =
      db.prepare(`INSERT INTO memories(id,entity,value_key,one_value,type,statement,writer,lineage,lineage_order,
      speaker,learned_at,readers,chunk_position,quote_start,quote_end)
      VALUES ('bad',1,'key',0,'fact','Invalid','author','writer',2,'{}',1,'[]',?,?,?)`);

    for (const coordinates of [
      [0, null, 1],
      [null, 0, 1],
      [0, 0, null],
      [-1, 0, 1],
      [0, -1, 1],
      [0, 2, 2],
      [0, 2, 1],
    ]) {
      for (const insert of [judgment, memory]) {
        expect(() => {
          insert.run(...coordinates);
        }).toThrow("CHECK");
      }
    }
    for (const column of [
      "chunk_position",
      "quote_start",
      "quote_end",
      "said_at",
    ]) {
      expect(() => {
        db.exec(`UPDATE memories SET ${column}=1`);
      }).toThrow("memories are added");
    }
    db.exec("UPDATE memories SET retired_at=2");
    expect(
      db.prepare("SELECT statement, said_at, retired_at FROM memories").all()
    ).toMatchObject([
      { statement: "Earlier note", said_at: 42, retired_at: 2 },
    ]);
  });
});
