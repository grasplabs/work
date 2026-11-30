/**
 * Keeps each database's migrations applicable: each applies to an empty
 * in-memory SQLite after the ones before it, and its folder holds exactly
 * what its journal lists.
 */
import { DatabaseSync } from "node:sqlite";

/** One migration as its journal orders it. */
export interface Migration {
  idx: number;
  tag: string;
  sql: string;
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Which migration of one database does not apply after the ones before it. */
export const checkDatabase = (
  dir: string,
  migrations: readonly Migration[]
): string[] => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const { tag, sql } of migrations) {
      try {
        db.exec(sql);
      } catch (error) {
        return [
          `${dir}/${tag}.sql does not apply after the migrations before it: ${message(error)}`,
        ];
      }
    }
    return [];
  } finally {
    db.close();
  }
};

/**
 * What is wrong between a database's journal and its folder: every `.sql`
 * in the folder ships with its release (a D1 database applies them in
 * name order), and a Durable Object applies what its `migrations.js`
 * lists, so each must be exactly the journal's, in order.
 */
export const journalErrors = (
  dir: string,
  tags: readonly string[],
  sqlFiles: readonly string[],
  migrationsJs?: string
): string[] => {
  const errors: string[] = [];
  const inJournal = new Set(tags);
  const inFolder = new Set(sqlFiles.map((file) => file.replace(/\.sql$/u, "")));
  for (const tag of inFolder) {
    if (!inJournal.has(tag)) {
      errors.push(
        `${dir}/${tag}.sql is not in its journal, so nothing checks it but it would ship: generate migrations with \`vp run -r db:generate\`, or remove it.`
      );
    }
  }
  for (const tag of tags) {
    if (!inFolder.has(tag)) {
      errors.push(
        `${dir}/meta/_journal.json lists ${tag}, which has no .sql file.`
      );
    }
  }
  if (migrationsJs !== undefined) {
    const imported = new Map(
      [
        ...migrationsJs.matchAll(
          /import\s+(?<name>\w+)\s+from\s+'\.\/(?<tag>[^']+)\.sql'/gu
        ),
      ].map((match) => [match.groups?.name, match.groups?.tag])
    );
    const listed = (
      /migrations\s*:\s*\{(?<names>[^}]*)\}/u.exec(migrationsJs)?.groups
        ?.names ?? ""
    )
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean)
      .map((name) => imported.get(name) ?? name);
    if (listed.join("\n") !== tags.join("\n")) {
      errors.push(
        `${dir}/migrations.js does not apply the journal's migrations, in its order: generate it again with \`vp run -r db:generate\`.`
      );
    }
  }
  return errors;
};
