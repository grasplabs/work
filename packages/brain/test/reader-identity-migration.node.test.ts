import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { URL } from "node:url";

import { describe, expect, it } from "vite-plus/test";

const directory = new URL("../src/db/migrations/", import.meta.url);
const migration = (name: string) =>
  readFileSync(new URL(name, directory), "utf-8");

const beforeMigration = (target: string) => {
  const db = new DatabaseSync(":memory:");
  for (const name of readdirSync(directory).toSorted()) {
    if (name.endsWith(".sql") && name < target) {
      db.exec(migration(name));
    }
  }
  return db;
};

const store = () => {
  const db = beforeMigration("0041");
  db.exec("INSERT INTO entities(id,kind) VALUES ('customer','customer')");
  const add = (name: string, correction?: string, marked = false) => {
    const attribute =
      correction === undefined || correction === "" ? null : "status";
    const { lastInsertRowid } = db
      .prepare(`INSERT INTO memories(id,entity,attribute,value,value_key,one_value,type,statement,writer,lineage,lineage_order,speaker,learned_at,readers,entity_by_evidence)
    SELECT 'note-'||count(*),1,?, ?, ?,?,'fact',?,'author','writer',count(*),'{}',count(*),'[]',? FROM memories`)
      .run(
        attribute,
        name,
        name,
        Number(Boolean(correction)),
        name,
        Number(marked)
      );
    const mention = db.prepare("INSERT INTO entity_names VALUES(1,?,?,?,?)");
    mention.run(lastInsertRowid, "name", name, name.toLowerCase());
    if (correction !== undefined) {
      const entity = "grasp:shared-entity:customer";
      mention.run(lastInsertRowid, "ref", entity, entity);
      if (correction) {
        const reference = `grasp:shared-memory:customer:${correction}`;
        mention.run(lastInsertRowid, "ref", reference, reference);
      }
    }
  };
  const migrate = () => {
    db.exec(migration("0041_reader_identity.sql"));
    expect(db.prepare("PRAGMA foreign_key_check").all()).toStrictEqual([]);
    return db
      .prepare(`SELECT group_concat(id,',') AS notes FROM
      (SELECT id,entity FROM memories ORDER BY row) GROUP BY entity ORDER BY entity`)
      .all()
      .map((row) => row.notes);
  };
  return { add, migrate, db };
};

describe("evidence weeks", () => {
  it("preserves existing citations and permits refreshing only their evidence week", () => {
    const db = beforeMigration("0047");
    try {
      db.exec(`INSERT INTO reader_sets(id,key) VALUES(1,'members');
        INSERT INTO files(hash,refs,written_at) VALUES('file',1,1);
        INSERT INTO source_versions(source,version,file,reader_set,added_at) VALUES('claim:team',1,'file',1,42)`);
      db.exec(migration("0047_evidence_week.sql"));
      const read = db.prepare(
        "SELECT source, version, added_at, evidence_week FROM source_versions"
      );
      const citation = { source: "claim:team", version: 1, added_at: 42 };
      expect(read.get()).toMatchObject({ ...citation, evidence_week: null });
      db.exec("UPDATE source_versions SET evidence_week='2026-W08'");
      expect(() => {
        db.exec("UPDATE source_versions SET version=2, evidence_week=NULL");
      }).toThrow("never updated");
      expect(read.get()).toMatchObject({
        ...citation,
        evidence_week: "2026-W08",
      });
    } finally {
      db.close();
    }
  });
});

describe("export format migrations", () => {
  it.each([
    "0041_reader_identity.sql",
    "0045_memory_vectors.sql",
    "0047_evidence_week.sql",
  ])("%s ends unfinished exports before writing the new format", (name) => {
    const db = beforeMigration(name);
    try {
      db.exec(`INSERT INTO exports(id,deployment,up_to,cursor,state,parts,versions,started_at)
        VALUES ('old','test',1,1,'writing',1,0,1),('complete','test',1,1,'done',1,0,1);
        INSERT INTO export_parts(export,part,hash,versions,bytes) VALUES
        ('old',1,'hash',0,1),('complete',1,'hash',0,1)`);
      db.exec(migration(name));
      expect(
        db
          .prepare(
            "SELECT state, finished_at IS NOT NULL AS finished FROM exports WHERE id='old'"
          )
          .get()
      ).toMatchObject({ state: "failed", finished: 1 });
      expect(
        db
          .prepare("SELECT export FROM export_parts")
          .all()
          .map((row) => row.export)
      ).toStrictEqual(["complete"]);
    } finally {
      db.close();
    }
  });
});

describe("evidence span migration", () => {
  it("keeps earlier memories and guards all evidence coordinates and assertion dates", () => {
    const db = beforeMigration("0046");
    try {
      db.exec(`INSERT INTO entities(id,kind) VALUES ('customer','customer');
 INSERT INTO memories(id,entity,value_key,one_value,type,statement,writer,lineage,lineage_order,speaker,learned_at,readers,said_at)
 VALUES ('note',1,'key',0,'fact','Earlier note','author','writer',1,'{}',1,'[]',42)`);
      db.exec(
        "INSERT INTO exports(id,deployment,up_to,cursor,state,parts,versions,started_at) VALUES ('active','test',1,1,'writing',1,0,1)"
      );
      db.exec(migration("0046_evidence_spans.sql"));
      expect
        .soft(db.prepare("SELECT state FROM exports WHERE id='active'").get())
        .toMatchObject({ state: "writing" });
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

      expect(
        db
          .prepare(
            "SELECT statement, said_at, chunk_position, quote_start, quote_end FROM memories"
          )
          .all()
      ).toMatchObject([
        {
          statement: "Earlier note",
          said_at: 42,
          chunk_position: null,
          quote_start: null,
          quote_end: null,
        },
      ]);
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
      expect(db.prepare("PRAGMA foreign_key_check").all()).toStrictEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("reader identity migration", () => {
  it("keeps single-word mentions together before the first marked memory", () => {
    const { db, add, migrate } = store();
    try {
      add("Acme");
      add("Acme");
      add("Acme Trading", undefined, true);
      expect(migrate()).toStrictEqual(["note-0,note-1", "note-2"]);
    } finally {
      db.close();
    }
  });

  it("preserves explicit named references when no add was linked by evidence", () => {
    const { db, add, migrate } = store();
    try {
      add("Acme Trading");
      add("Trading Company");
      expect(migrate()).toStrictEqual(["note-0,note-1"]);
    } finally {
      db.close();
    }
  });

  it("keeps private notes and each correction lineage together", () => {
    const { db, add, migrate } = store();
    try {
      db.exec(
        "INSERT INTO entities(id,kind) VALUES ('owner','person'); INSERT INTO own_entity(id,entity) VALUES(1,2)"
      );
      add("Note one", "");
      add("Old value", "first");
      add("Note two", "");
      add("New value", "first");
      add("Other value", "second");
      expect(migrate()).toStrictEqual([
        "note-0,note-2",
        "note-1,note-3",
        "note-4",
      ]);
      const current = db
        .prepare(`SELECT m.value FROM memories m WHERE m.one_value=1
    AND NOT EXISTS(SELECT 1 FROM memories later WHERE later.entity=m.entity AND later.lineage=m.lineage
      AND later.attribute=m.attribute AND later.lineage_order>m.lineage_order) ORDER BY m.row`)
        .all();
      expect(current.map((row) => row.value)).toStrictEqual([
        "New value",
        "Other value",
      ]);
    } finally {
      db.close();
    }
  });
});
