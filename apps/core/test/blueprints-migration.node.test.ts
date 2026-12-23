import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vite-plus/test";

import { asDeployed } from "../../../scripts/migration-data.ts";

describe("the blueprint migration", () => {
  it(
    "keeps built-ins and marked versions, including a removed App's, and guards new marks",
    { timeout: 30_000 },
    () => {
      const dir = path.join(import.meta.dirname, "../src/db/core/migrations");
      const db = new DatabaseSync(":memory:");
      const apply = (file: string) => {
        const sql = asDeployed(readFileSync(path.join(dir, file), "utf-8"));
        db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
      };
      try {
        const files = readdirSync(dir)
          .filter((file) => file.endsWith(".sql"))
          .toSorted();
        const at = files.findIndex((file) =>
          file.endsWith("_teammate_blueprints.sql")
        );
        const migration = files.at(at);
        if (at === -1 || migration === undefined) {
          throw new Error("Missing teammate blueprints migration");
        }
        for (const file of files.slice(0, at)) {
          apply(file);
        }
        db.exec(`
      INSERT INTO apps(id,name,description,owner_id,created_at) VALUES ('a','Notes','Notes','u',1);
      INSERT INTO blueprints(id,name,description,tree,definition,app_id,version,permissions,workflows,marked_by,marked_at) VALUES
        ('builtin','Hello','Welcome','t1','{}',NULL,NULL,'[]','[{"alias":"run"}]',NULL,2),
        ('marked','Notes','Take notes','t2','{"v":1}','a',3,'[{"binding":"docs"}]','[]','u',4);
      UPDATE apps SET removed_at=5, removed_by='u' WHERE id='a';
    `);
        const before = db.prepare("SELECT * FROM blueprints ORDER BY id").all();
        apply(migration);
        expect(
          db
            .prepare(
              "SELECT id,name,description,tree,definition,app_id,version,permissions,workflows,marked_by,marked_at FROM blueprints WHERE teammate_id IS NULL ORDER BY id"
            )
            .all()
        ).toStrictEqual(before);
        expect(db.prepare("PRAGMA foreign_key_check").all()).toStrictEqual([]);
        expect(() => {
          db.exec(
            "UPDATE blueprints SET definition_hash='mixed' WHERE id='builtin'"
          );
        }).toThrow("blueprints_kind");
        expect(() => {
          db.exec(
            "INSERT INTO blueprints(id,name,description,tree,definition,app_id,version,permissions,workflows,marked_by,marked_at) VALUES ('later','Notes','Notes','t3','{}','a',4,'[]','[]','u',6)"
          );
        }).toThrow("removed App");
      } finally {
        db.close();
      }
    }
  );
});
