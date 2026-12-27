/**
 * Keeps each database's migrations applicable: each applies after the ones
 * before it, the branch's as they are deployed (scripts/checks/migration-data.ts
 * `asDeployed`, in one transaction, so a `BEGIN`, `COMMIT` or `VACUUM` in
 * one is caught too); each the branch adds applies to rows as main's
 * migrations leave them, and loses no row and changes no value of a table
 * it does not itself delete from, update, drop or drop a column of
 * (scripts/checks/migration-data.ts); and each folder holds exactly what its
 * journal lists.
 */
import { DatabaseSync } from "node:sqlite";

import { asDeployed, dataChanges, seed, snapshotOf } from "./migration-data.ts";
import type { DataChange, Rows, Skipped } from "./migration-data.ts";

/** One migration as its journal orders it. */
export interface Migration {
  tag: string;
  sql: string;
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Runs `sql` as it is deployed: foreign keys on, in one transaction. */
const runDeployed = (db: DatabaseSync, sql: string): void => {
  db.exec("BEGIN");
  try {
    db.exec(asDeployed(sql));
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) {
      db.exec("ROLLBACK");
    }
    throw error;
  }
};

/**
 * How rows are written for a replay, in order: JSON objects with one row
 * of empty text, then without it (empty text is no JSON), as JSON strings
 * and as lists of objects.
 */
const ROW_SHAPES: readonly Rows[] = [
  { style: "object", empty: true },
  { style: "object", empty: false },
  { style: "string", empty: false },
  { style: "list", empty: false },
];

const replayOnRows = (
  migrations: readonly Migration[],
  added: number,
  shape: Rows
): { results: Map<number, DataChange[] | string>; skipped: Skipped[] } => {
  const results = new Map<number, DataChange[] | string>();
  const db = new DatabaseSync(":memory:");
  try {
    for (const { sql } of migrations.slice(0, added)) {
      db.exec(asDeployed(sql));
    }
    db.exec("PRAGMA foreign_keys = ON");
    const { skipped } = seed(db, shape);
    // The rows and columns main has: what the branch adds is its own.
    const main = snapshotOf(db);
    let followed = main;
    for (const [at, { sql }] of migrations.entries()) {
      if (at < added) {
        continue;
      }
      try {
        runDeployed(db, sql);
      } catch (error) {
        results.set(at, message(error));
        break;
      }
      const compared = dataChanges(followed, db, main);
      results.set(at, compared.changes);
      ({ followed } = compared);
    }
    return { results, skipped };
  } finally {
    db.close();
  }
};

/** Whether every migration of a replay applied to its rows. */
const appliesToRows = ({
  results,
}: {
  results: ReadonlyMap<number, DataChange[] | string>;
}): boolean =>
  ![...results.values()].some((result) => typeof result === "string");

/**
 * The database as main has it (`migrations` before `added`), with a few
 * rows in every table, and what the branch's migrations do to them: what
 * each changes of the rows before it, or why it does not apply to them,
 * and the tables those rows left out that JSON string text would not.
 */
const dataOfAdded = (
  migrations: readonly Migration[],
  added: number
): {
  results: Map<number, DataChange[] | string>;
  leftOut: Skipped[];
  skipped: Skipped[];
} => {
  if (migrations.length <= added) {
    return { results: new Map(), leftOut: [], skipped: [] };
  }
  // A migration the rows refuse gets rows of the next shape, so it is not
  // refused for their shape alone (ROW_SHAPES).
  const [firstShape = {}, ...otherShapes] = ROW_SHAPES;
  const first = replayOnRows(migrations, added, firstShape);
  let chosen = first;
  // Each next shape is replayed only while the rows refuse a migration.
  for (const shape of otherShapes) {
    if (appliesToRows(chosen)) {
      break;
    }
    chosen = replayOnRows(migrations, added, shape);
  }
  if (!appliesToRows(chosen)) {
    chosen = first;
  }
  const skippedFirst = new Set(first.skipped.map(({ table }) => table));
  return {
    results: chosen.results,
    leftOut: chosen.skipped.filter(({ table }) => !skippedFirst.has(table)),
    skipped: chosen.skipped,
  };
};

/** A table name as SQL may write it: bare, or in backticks, quotes or brackets. */
const NAME = String.raw`[\x60"\[]?(\w+)[\x60"\]]?`;

/** A string literal, a quoted name, or a comment, each read whole. */
const TOKEN =
  /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/gu;

/**
 * The statements of `sql`, without its comments and with each string
 * literal emptied: a trigger's body stays one statement with its trigger.
 */
const statementsOf = (sql: string): string[] => {
  const code = sql.replaceAll(TOKEN, (token) => {
    if (token.startsWith("'")) {
      return "''";
    }
    return token.startsWith("-") || token.startsWith("/") ? " " : token;
  });
  const statements: string[] = [];
  let trigger: string | undefined;
  for (const piece of code.split(";")) {
    if (trigger !== undefined) {
      trigger += `;${piece}`;
      if (/^\s*end\b/iu.test(piece)) {
        statements.push(trigger);
        trigger = undefined;
      }
    } else if (/^\s*create\s+(?:temp\w*\s+)?trigger\b/iu.test(piece)) {
      trigger = piece;
    } else {
      statements.push(piece);
    }
  }
  return statements.map((statement) => statement.trim());
};

/**
 * The tables `sql` itself deletes from, updates, or drops a column of, by
 * its statements: what it changes of their rows is what it asks for. A
 * table it drops whole has no rows left to compare; one it drops and
 * makes again (a rebuild) is not named, so what the rebuild loses shows.
 */
export const namedTables = (sql: string): Set<string> => {
  const patterns = [
    new RegExp(String.raw`^delete\s+from\s+${NAME}`, "iu"),
    new RegExp(String.raw`^update\s+(?:or\s+\w+\s+)?${NAME}`, "iu"),
    new RegExp(String.raw`^alter\s+table\s+${NAME}\s+drop\b`, "iu"),
  ];
  return new Set(
    statementsOf(sql).flatMap((statement) =>
      patterns.flatMap((pattern) => {
        const name = pattern.exec(statement)?.[1];
        return name === undefined ? [] : [name.toLowerCase()];
      })
    )
  );
};

/**
 * What is wrong with the migrations of one database, applied in order, the
 * branch's (from `added`, the number main has) as deployed and to rows;
 * and which tables took no generated row.
 */
export const checkDatabase = (
  dir: string,
  migrations: readonly Migration[],
  added: number
): { errors: string[]; skipped: Skipped[] } => {
  const errors: string[] = [];
  const db = new DatabaseSync(":memory:");
  try {
    for (const [at, { tag, sql }] of migrations.entries()) {
      try {
        if (at < added) {
          db.exec(sql);
        } else {
          db.exec("PRAGMA foreign_keys = ON");
          runDeployed(db, sql);
        }
      } catch (error) {
        return {
          errors: [
            `${dir}/${tag}.sql does not apply after the migrations before it: ${message(error)}`,
          ],
          skipped: [],
        };
      }
    }
  } finally {
    db.close();
  }
  const { results, leftOut, skipped } = dataOfAdded(migrations, added);
  if (leftOut.length > 0) {
    errors.push(
      `${dir}: the branch's migrations apply only to rows whose text is JSON of another shape, which ${leftOut.map(({ table, reason }) => `${table} (${reason})`).join(", ")} refuse: what they do to those tables is not checked.`
    );
  }
  for (const [at, result] of results) {
    const { tag = "", sql = "" } = migrations[at] ?? {};
    const file = `${dir}/${tag}.sql`;
    if (typeof result === "string") {
      errors.push(
        `${file} does not apply to the rows main's migrations leave: ${result}`
      );
      continue;
    }
    const named = namedTables(sql);
    const unasked = result.filter(
      ({ table }) => !named.has(table.toLowerCase())
    );
    if (unasked.length > 0) {
      errors.push(
        [
          `${file} loses rows or values of tables it does not delete from, update or drop a column of (a rebuild that copies less, or a parent's rebuild whose children go with it through ON DELETE):`,
          ...unasked.map(
            ({ subject, detail }) =>
              `  - ${subject}${detail === undefined ? "" : ` (${detail})`}`
          ),
        ].join("\n")
      );
    }
  }
  return { errors, skipped };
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
