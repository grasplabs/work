import nodePath from "node:path";

import { z } from "zod";

import { parseJsonc } from "../jsonc.ts";

/**
 * Which deleted migrations belong to a database a branch removes whole, or
 * replaces with a fresh one, so check-migrations.ts lets them go: a
 * database whose storage the same branch deletes, or no Worker binds any
 * more, has nothing left to apply its migrations to. Only a removal that
 * leaves no trace and deletes the storage counts, never a move, a journal
 * deleted on its own, or a folder gone while its storage lives on; and a
 * replacement only where the binding names another database exactly, by
 * its `database_name`, so the folder's migrations start again for a
 * database that has none applied.
 */

/** What HEAD and the branch's diff say, as the rule reads them. */
export interface BranchView {
  /** The files the branch deleted since it left main. */
  deleted: ReadonlySet<string>;
  /** Whether HEAD has anything under `dir`. */
  hasTree: (dir: string) => boolean;
  /** Whether a `wrangler.jsonc` or `package.json` at HEAD has `text` in it. */
  configNames: (text: string) => boolean;
  /** Durable Object classes a `deleted_classes` step the branch added deletes. */
  deletedClasses: ReadonlySet<string>;
  /** The `migrations_dir` of every D1 binding the branch removed. */
  removedMigrationDirs: ReadonlySet<string>;
  /**
   * The `migrations_dir` of every D1 binding whose database the branch
   * replaced: still bound, but by another `database_name` than every one
   * it applied to before.
   */
  replacedMigrationDirs: ReadonlySet<string>;
}

/** A database folder's Durable Object class, by Wrangler's naming: `model-ledger` is `ModelLedger`. */
const classOf = (name: string): string =>
  name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

/**
 * Whether deleted migration `file` is one of a database removed whole: its
 * folder (`src/db/<name>/`) gone at HEAD, its journal deleted in the same
 * branch, no Worker config or package script still naming it, and its
 * storage deleted by the same branch: its Durable Object class in a new
 * `deleted_classes` step, or the D1 binding that applied these migrations
 * removed.
 */
export const ofRemovedDatabase = (file: string, view: BranchView): boolean => {
  const at = file.lastIndexOf("/migrations/");
  if (at === -1 || !view.deleted.has(file)) {
    return false;
  }
  const dir = file.slice(0, at);
  // A database replaced by a fresh one, its folder starting again.
  if (view.replacedMigrationDirs.has(`${dir}/migrations`)) {
    return true;
  }
  // The database's own folder, as `src/db/<name>/` lays it out. A package
  // that keeps its migrations at `src/db/migrations` (Knowledge's,
  // removed in GRA-1941) has none: its name reads `db`, and the config check below
  // searches `db/db/`, which names nothing. That is harmless: such a folder
  // counts as removed only through `removedMigrationDirs`, the D1 bindings
  // every Worker config removed, read across all of them.
  const name = dir.slice(dir.lastIndexOf("/") + 1);
  const storageDeleted =
    view.deletedClasses.has(classOf(name)) ||
    view.removedMigrationDirs.has(`${dir}/migrations`);
  return (
    storageDeleted &&
    !view.hasTree(dir) &&
    view.deleted.has(`${dir}/migrations/meta/_journal.json`) &&
    !view.configNames(`db/${name}/`)
  );
};

const wranglerSchema = z.looseObject({
  migrations: z
    .array(z.looseObject({ deleted_classes: z.array(z.string()).optional() }))
    .optional(),
  d1_databases: z
    .array(
      z.looseObject({
        database_name: z.string().optional(),
        migrations_dir: z.string().optional(),
      })
    )
    .optional(),
  env: z
    .record(
      z.string(),
      z.looseObject({
        d1_databases: z
          .array(
            z.looseObject({
              database_name: z.string().optional(),
              migrations_dir: z.string().optional(),
            })
          )
          .optional(),
      })
    )
    .optional(),
});

/** A D1 database a config binds, by name, and the folder its migrations are in. */
export interface BoundDatabase {
  dir: string;
  name: string;
}

/**
 * What a `wrangler.jsonc` at `path` deletes and applies: its deleted
 * classes, its D1 migration folders, relative to the repository, and the
 * databases it binds with them, in every env.
 */
export const storageOf = (
  path: string,
  text: string | undefined
): {
  deletedClasses: string[];
  migrationDirs: string[];
  databases: BoundDatabase[];
} => {
  if (text === undefined) {
    return { deletedClasses: [], migrationDirs: [], databases: [] };
  }
  const config = wranglerSchema.parse(parseJsonc(text));
  const base = path.slice(0, path.lastIndexOf("/") + 1);
  const databases = [
    ...(config.d1_databases ?? []),
    ...Object.values(config.env ?? {}).flatMap(
      ({ d1_databases: bound = [] }) => bound
    ),
  ].flatMap(({ migrations_dir: dir, database_name: name }) =>
    // Resolved from the config's folder, as Wrangler resolves it: a
    // folder outside it (`../../packages/…`) by its own path.
    dir === undefined
      ? []
      : [{ dir: nodePath.posix.join(base, dir), name: name ?? "" }]
  );
  return {
    deletedClasses: (config.migrations ?? []).flatMap(
      ({ deleted_classes: deleted = [] }) => deleted
    ),
    migrationDirs: [...new Set(databases.map(({ dir }) => dir))],
    databases,
  };
};

/** A set of database names as one key: sorted, tab-separated. */
export const namesKey = (names: Iterable<string>): string =>
  [...new Set(names)].toSorted().join("\t");

/**
 * The migration folders still bound in `now` whose databases in `before`
 * none of `now`'s bindings name: each replaced by a fresh database. Only
 * a folder whose bindings now name exactly one of `fresh` (`namesKey`, a
 * platform Worker's own database in every stage) counts: a client's
 * databases are named per client, so a rename of their placeholder in a
 * config replaces nothing that runs.
 */
export const replacedDirs = (
  before: readonly BoundDatabase[],
  now: readonly BoundDatabase[],
  fresh: ReadonlySet<string>
): Set<string> => {
  const namedNow = new Map<string, string[]>();
  for (const { dir, name } of now) {
    namedNow.set(dir, [...(namedNow.get(dir) ?? []), name]);
  }
  const kept = new Set(
    before
      .filter(({ dir, name }) => namedNow.get(dir)?.includes(name) === true)
      .map(({ dir }) => dir)
  );
  return new Set(
    before
      .map(({ dir }) => dir)
      .filter((dir) => {
        const names = namedNow.get(dir);
        return (
          names !== undefined && !kept.has(dir) && fresh.has(namesKey(names))
        );
      })
  );
};
