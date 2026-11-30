import { describe, expect, it } from "vite-plus/test";

import { checkDatabase, journalErrors } from "./migration-safety.ts";

const base = `CREATE TABLE \`chats\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`title\` text,
	\`kind\` text DEFAULT 'chat' NOT NULL,
	\`owner_id\` text NOT NULL,
	\`created_at\` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE \`people\` (\`id\` text PRIMARY KEY NOT NULL);`;

describe(checkDatabase, () => {
  const checked = (next: string) =>
    checkDatabase(
      "db",
      [
        { tag: "0000_base", sql: base },
        { tag: "0001_next", sql: next },
      ],
      1
    ).errors;

  it("passes migrations that apply in order, drops among them", () => {
    expect(
      checked("DROP TABLE `people`;\nALTER TABLE `chats` DROP COLUMN `title`;")
    ).toStrictEqual([]);
  });

  it("names the migration that does not apply", () => {
    expect(checked("ALTER TABLE `nothing` ADD `x` text;")).toStrictEqual([
      "db/0001_next.sql does not apply after the migrations before it: no such table: nothing",
    ]);
  });
});

describe(journalErrors, () => {
  const tags = ["0000_chats", "0001_titles"];
  const migrationsJs = (
    names: string[]
  ) => `import journal from './meta/_journal.json';
${tags.map((tag, at) => `import m000${at} from './${tag}.sql';`).join("\n")}

  export default {
    journal,
    migrations: {
      ${names.join(",\n")}
    }
  }
`;

  it("passes a folder, and a Durable Object's migrations.js, that match the journal", () => {
    expect(
      journalErrors(
        "db",
        tags,
        ["0001_titles.sql", "0000_chats.sql"],
        migrationsJs(["m0000", "m0001"])
      )
    ).toStrictEqual([]);
  });

  it("refuses a .sql the journal does not list, and an entry without its .sql", () => {
    expect(
      journalErrors("db", tags, ["0000_chats.sql", "0002_orphan.sql"])
    ).toStrictEqual([
      "db/0002_orphan.sql is not in its journal, so nothing checks it but it would ship: generate migrations with `vp run -r db:generate`, or remove it.",
      "db/meta/_journal.json lists 0001_titles, which has no .sql file.",
    ]);
  });

  it("refuses a migrations.js that leaves one out or reorders them", () => {
    for (const names of [["m0000"], ["m0001", "m0000"]]) {
      expect(
        journalErrors(
          "db",
          tags,
          ["0000_chats.sql", "0001_titles.sql"],
          migrationsJs(names)
        )
      ).toStrictEqual([
        "db/migrations.js does not apply the journal's migrations, in its order: generate it again with `vp run -r db:generate`.",
      ]);
    }
  });
});
