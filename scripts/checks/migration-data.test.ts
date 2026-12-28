import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vite-plus/test";

import { asDeployed, seed } from "./migration-data.ts";
import { checkDatabase, namedTables } from "./migration-safety.ts";

const base = `CREATE TABLE \`chats\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`title\` text,
	\`kind\` text DEFAULT 'chat' NOT NULL,
	\`owner_id\` text NOT NULL,
	\`created_at\` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE \`people\` (\`id\` text PRIMARY KEY NOT NULL, \`name\` text);
--> statement-breakpoint
CREATE TABLE \`notes\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`person_id\` text NOT NULL REFERENCES \`people\`(\`id\`) ON DELETE cascade,
	\`body\` text
);`;

/** What the check finds of `next`, the branch's migration over `before`. */
const found = (next: string, before = base): string[] =>
  checkDatabase(
    "db",
    [
      { tag: "0000_base", sql: before },
      { tag: "0001_next", sql: next },
    ],
    1
  ).errors.flatMap((message) =>
    message
      .split("\n")
      .map((line) =>
        line.startsWith("  - ")
          ? line.slice(4).replace(/ \(.*\)$/u, "")
          : line.replace(/:.*$/su, "")
      )
  );

/** The line the check opens a migration's lost data with. */
const loses =
  "db/0001_next.sql loses rows or values of tables it does not delete from, update or drop a column of (a rebuild that copies less, or a parent's rebuild whose children go with it through ON DELETE)";

/** drizzle-kit's rebuild of `chats`, copying `copy` (an INSERT … SELECT). */
const rebuildChats = (
  copy: string
) => `PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE \`__new_chats\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`title\` text,
	\`kind\` text DEFAULT 'chat' NOT NULL,
	\`owner_id\` text NOT NULL,
	\`created_at\` integer NOT NULL,
	\`summary\` text
);
--> statement-breakpoint
${copy}
DROP TABLE \`chats\`;--> statement-breakpoint
ALTER TABLE \`__new_chats\` RENAME TO \`chats\`;--> statement-breakpoint
PRAGMA foreign_keys=ON;`;

const copyAll =
  "INSERT INTO `__new_chats`(id, title, kind, owner_id, created_at) SELECT id, title, kind, owner_id, created_at FROM `chats`;--> statement-breakpoint";

/** drizzle-kit's rebuild of `people`, a parent whose `notes` cascade. */
const rebuildPeople = `PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE \`__new_people\` (\`id\` text PRIMARY KEY NOT NULL, \`name\` text, \`kind\` text DEFAULT 'a' NOT NULL);
--> statement-breakpoint
INSERT INTO \`__new_people\`(id, name) SELECT id, name FROM \`people\`;--> statement-breakpoint
DROP TABLE \`people\`;--> statement-breakpoint
ALTER TABLE \`__new_people\` RENAME TO \`people\`;--> statement-breakpoint
PRAGMA foreign_keys=ON;`;

describe("what a migration does to rows already written", () => {
  it("passes a faithful rebuild, drops, and the deletes and updates it writes itself", () => {
    expect(found(rebuildChats(copyAll))).toStrictEqual([]);
    expect(
      found(
        "DROP TABLE `notes`;--> statement-breakpoint\nALTER TABLE `chats` DROP COLUMN `title`;"
      )
    ).toStrictEqual([]);
    expect(
      found(
        "DELETE FROM `notes`;--> statement-breakpoint\nUPDATE `chats` SET `kind` = 'task';"
      )
    ).toStrictEqual([]);
  });

  it("refuses a parent's rebuild whose children go with it through ON DELETE, as deployed", () => {
    expect(found(rebuildPeople)).toStrictEqual([loses, "delete rows notes"]);
  });

  it("refuses a delete that reaches a table it does not name, through ON DELETE", () => {
    expect(found("DELETE FROM `people`;")).toStrictEqual([
      loses,
      "delete rows notes",
    ]);
  });

  it("refuses a rebuild that copies nothing", () => {
    expect(found(rebuildChats(""))).toStrictEqual([loses, "delete rows chats"]);
  });

  it("refuses a rebuild that swaps two columns", () => {
    expect(
      found(
        rebuildChats(
          "INSERT INTO `__new_chats`(id, title, kind, owner_id, created_at) SELECT id, title, owner_id, kind, created_at FROM `chats`;--> statement-breakpoint"
        )
      )
    ).toStrictEqual([
      loses,
      "change values chats.kind",
      "change values chats.owner_id",
    ]);
  });

  it("refuses dropping a table and creating it again as it was", () => {
    expect(
      found(`DROP TABLE \`chats\`;--> statement-breakpoint
CREATE TABLE \`chats\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`title\` text,
	\`kind\` text DEFAULT 'chat' NOT NULL,
	\`owner_id\` text NOT NULL,
	\`created_at\` integer NOT NULL
);`)
    ).toStrictEqual([loses, "delete rows chats"]);
  });

  it("refuses a dedupe of rows that differ only by key", () => {
    expect(
      found(
        `CREATE TABLE \`__new_tags\` (\`name\` text NOT NULL, \`color\` text, CONSTRAINT \`tags_name\` UNIQUE(\`name\`));--> statement-breakpoint
INSERT OR IGNORE INTO \`__new_tags\` SELECT \`name\`, \`color\` FROM \`tags\`;--> statement-breakpoint
DROP TABLE \`tags\`;--> statement-breakpoint
ALTER TABLE \`__new_tags\` RENAME TO \`tags\`;`,
        "CREATE TABLE `tags` (`name` text NOT NULL, `color` text);"
      )
    ).toContain("delete rows tags");
  });

  it("names a migration that applies to an empty database but not to the rows", () => {
    expect(
      found("CREATE UNIQUE INDEX `notes_body` ON `notes` (`body`);")
    ).toStrictEqual([
      "db/0001_next.sql does not apply to the rows main's migrations leave",
    ]);
  });

  it("names a migration that opens or ends a transaction of its own", () => {
    expect(found("COMMIT;--> statement-breakpoint\nVACUUM;")).toStrictEqual([
      "db/0001_next.sql does not apply after the migrations before it",
    ]);
  });

  it("judges no data of a migration main already has", () => {
    expect(
      checkDatabase(
        "db",
        [
          { tag: "0000_base", sql: base },
          { tag: "0001_next", sql: rebuildPeople },
        ],
        2
      ).errors
    ).toStrictEqual([]);
  });
});

describe(namedTables, () => {
  it("reads the tables a migration's statements delete from, update or drop a column of, quoted or not", () => {
    expect([
      ...namedTables(`DELETE FROM \`a\` WHERE 1;--> statement-breakpoint
UPDATE OR IGNORE "b" SET x = 1;
ALTER TABLE [c] DROP COLUMN \`x\`;
ALTER TABLE d ADD e text;
CREATE TABLE f (g text REFERENCES h(i) ON DELETE CASCADE);`),
    ]).toStrictEqual(["a", "b", "c"]);
  });

  it("names no table a string, a comment or a trigger's body mentions", () => {
    expect([
      ...namedTables(`SELECT 'DELETE FROM notes';
-- DELETE FROM notes;
/* DELETE FROM notes; */
CREATE TRIGGER \`t\` AFTER INSERT ON \`people\` BEGIN DELETE FROM \`notes\`; UPDATE \`chats\` SET title = ';'; END;`),
    ]).toStrictEqual([]);
  });
});

describe("a delete a migration only mentions", () => {
  it("refuses a rebuild whose cascade empties a table a string names", () => {
    expect(
      found(`SELECT 'DELETE FROM notes';--> statement-breakpoint
${rebuildPeople}`)
    ).toStrictEqual([loses, "delete rows notes"]);
  });

  it("refuses it when a line or block comment names the table", () => {
    expect(found(`-- DELETE FROM notes;\n${rebuildPeople}`)).toStrictEqual([
      loses,
      "delete rows notes",
    ]);
    expect(found(`/* DELETE FROM notes; */\n${rebuildPeople}`)).toStrictEqual([
      loses,
      "delete rows notes",
    ]);
  });

  it("passes it when the migration deletes from the table itself", () => {
    expect(
      found(`DELETE FROM \`notes\`;--> statement-breakpoint
${rebuildPeople}`)
    ).toStrictEqual([]);
  });
});

/** What `seed` writes to a database of `sql`: rows per table, and what it skips. */
const seeded = (sql: string) => {
  const db = new DatabaseSync(":memory:");
  db.exec(sql);
  const result = seed(db);
  const counts = Object.fromEntries(
    result.seeded.map((table) => [
      table,
      db.prepare(`SELECT count(*) AS n FROM "${table}"`).get()?.n,
    ])
  );
  const kinds = db
    .prepare("SELECT DISTINCT `kind` FROM `notes` ORDER BY `kind`")
    .all()
    .map(({ kind }) => kind);
  db.close();
  return { counts, kinds, skipped: result.skipped };
};

describe(seed, () => {
  it("writes rows parents first, every value a CHECK allows, a repeat, an empty one, and a table of one row", () => {
    expect(
      seeded(`CREATE TABLE \`notes\` (\`id\` text PRIMARY KEY, \`person_id\` text NOT NULL REFERENCES \`people\`(\`id\`), \`kind\` text NOT NULL, \`body\` text, CONSTRAINT "kinds" CHECK(\`kind\` IN ('a', 'b', 'c', 'd')));
CREATE TABLE \`people\` (\`id\` text PRIMARY KEY);
CREATE TABLE \`settings\` (\`id\` integer PRIMARY KEY, \`value\` text, CONSTRAINT "one_row" CHECK(\`id\` = 1));`)
    ).toStrictEqual({
      counts: { people: 5, notes: 6, settings: 1 },
      kinds: ["a", "b", "c", "d"],
      skipped: [],
    });
  });

  it("names each table that takes no row, and why", () => {
    expect(
      seeded(`CREATE TABLE \`notes\` (\`id\` text PRIMARY KEY, \`kind\` text);
CREATE TABLE \`locked\` (\`id\` text PRIMARY KEY);
CREATE TRIGGER \`locked_closed\` BEFORE INSERT ON \`locked\` BEGIN SELECT RAISE(ABORT, 'locked is closed'); END;
CREATE VIRTUAL TABLE \`words\` USING fts5(\`word\`);`).skipped
    ).toStrictEqual([
      { table: "words", reason: "a virtual table" },
      { table: "locked", reason: "locked is closed" },
    ]);
  });
});

describe(asDeployed, () => {
  it("drops foreign_keys toggles, which D1 and Durable Objects ignore", () => {
    expect(
      asDeployed(
        "PRAGMA foreign_keys=OFF;--> statement-breakpoint\nDROP TABLE `x`;\nPRAGMA foreign_keys = ON;"
      )
    ).toBe("--> statement-breakpoint\nDROP TABLE `x`;\n");
  });
});
