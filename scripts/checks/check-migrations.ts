/**
 * Keeps migrations safe to apply. A migration that main already has is
 * applied somewhere, so it must never change: fix it with a new migration.
 * And each journal lists its migrations in order (index 0, 1, 2, … with
 * rising timestamps), so a migration regenerated on a branch can't land
 * behind one main already shipped.
 *
 * Compares with `origin/main`; CI fetches it first. What main gained after
 * the branch left it isn't the branch's doing: a migration main added since
 * reads as one the branch "deleted" when diffed against main's tip, so the
 * branch's own changes are read against where it left main (the merge
 * base). A journal the branch changed is still held to main's tip, so new
 * migrations are rebased behind the ones main shipped since; the merge
 * queue tests every pull request on the latest main besides.
 *
 * Last, each migration applies after the ones before it, each the branch
 * adds applies to rows as main's migrations leave them and loses no data
 * it does not ask to lose, and each folder holds exactly its journal's
 * migrations (every `.sql` in it ships, and a Durable Object applies what
 * its `migrations.js` lists) (scripts/checks/migration-safety.ts,
 * scripts/checks/migration-data.ts).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { platformDatabaseName, stages } from "@grasp-os/shared/names";

import { fileAt } from "../git-file.ts";
import { checkDatabase, journalErrors } from "./migration-safety.ts";
import {
  namesKey,
  ofRemovedDatabase,
  replacedDirs,
  storageOf,
} from "./removed-databases.ts";
import type { BranchView } from "./removed-databases.ts";

/** What git prints, a path outside ASCII in it as it is, not quoted. */
const git = (...args: string[]): string =>
  execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    encoding: "utf-8",
  });

/** The paths `command` lists, each as it is whatever it holds: quoted, no check would find its file. */
const pathsOf = (command: string, ...args: string[]): string[] =>
  git(command, "-z", ...args)
    .split("\0")
    .filter(Boolean);

interface Journal {
  entries: { idx: number; when: number; tag: string }[];
}

const isJournal = (value: unknown): value is Journal =>
  typeof value === "object" &&
  value !== null &&
  "entries" in value &&
  Array.isArray(value.entries);

const readJournal = (file: string, text: string): Journal => {
  const journal: unknown = JSON.parse(text);
  if (!isJournal(journal)) {
    throw new Error(`${file} is not a drizzle-kit journal`);
  }
  return journal;
};

/** The journal as main has it, or undefined when main has none yet. */
const mainJournal = (file: string): Journal | undefined => {
  const text = fileAt("origin/main", file);
  return text === undefined ? undefined : readJournal(file, text);
};

const errors: string[] = [];

/** Where the branch left main: its own changes are read against this. */
const base = git("merge-base", "origin/main", "HEAD").trim();

/** Whether the branch changed `file` since it left main. */
const changedHere = (file: string): boolean =>
  git("diff", "--name-only", base, "--", file).trim() !== "";

/** What every `wrangler.jsonc` deletes and applies at `ref`. */
const storageAt = (ref: string, configs: readonly string[]) =>
  configs.map((file) => storageOf(file, fileAt(ref, file)));

/** The `wrangler.jsonc` files at main or at HEAD. */
const wranglerConfigs = [
  ...new Set(
    [base, "HEAD"].flatMap((ref) =>
      pathsOf("ls-tree", "-r", "--name-only", ref).filter((file) =>
        file.endsWith("wrangler.jsonc")
      )
    )
  ),
];
const storageAtBase = storageAt(base, wranglerConfigs);
const storageAtHead = storageAt("HEAD", wranglerConfigs);
const deletedBefore = new Set(
  storageAtBase.flatMap(({ deletedClasses }) => deletedClasses)
);
const dirsNow = new Set(
  storageAtHead.flatMap(({ migrationDirs }) => migrationDirs)
);
/**
 * The platform Workers that keep a database of their own, by config: only
 * theirs may start again with a fresh database, by the names module's
 * name for it in every stage. A client's databases are named per client,
 * so their configs name placeholders, whose rename replaces nothing.
 * Both guards stay, as neither holds alone: the configs alone would let
 * the admin's or deployer's folder start again under any new name (only
 * check:wrangler-configs holds those to the names module), and the names
 * alone would let a client's config renamed to a platform name pass.
 */
const platformDatabases = {
  "apps/admin/wrangler.jsonc": "admin",
  "apps/deployer/wrangler.jsonc": "deployer",
} as const;
const platformConfigs = Object.keys(platformDatabases);
const freshPlatformDatabases = new Set(
  Object.values(platformDatabases).map((worker) =>
    namesKey(stages.map((stage) => platformDatabaseName(worker, stage)))
  )
);
/** Migration folders whose database the branch replaced with a fresh one. */
const replaced = replacedDirs(
  storageAt(base, platformConfigs).flatMap(({ databases }) => databases),
  storageAt("HEAD", platformConfigs).flatMap(({ databases }) => databases),
  freshPlatformDatabases
);

/** What HEAD and the branch's diff say of a database removed whole. */
const branchView: BranchView = {
  deletedClasses: new Set(
    storageAtHead
      .flatMap(({ deletedClasses }) => deletedClasses)
      .filter((name) => !deletedBefore.has(name))
  ),
  removedMigrationDirs: new Set(
    storageAtBase
      .flatMap(({ migrationDirs }) => migrationDirs)
      .filter((dir) => !dirsNow.has(dir))
  ),
  replacedMigrationDirs: replaced,
  deleted: new Set(
    pathsOf("diff", "--name-only", "--find-renames", "--diff-filter=D", base)
  ),
  hasTree: (dir) => git("ls-tree", "HEAD", "--", dir).trim() !== "",
  configNames: (text) => {
    try {
      git(
        "grep",
        "-q",
        "-F",
        text,
        "HEAD",
        "--",
        "*wrangler.jsonc",
        "*package.json"
      );
      return true;
    } catch (error) {
      // `git grep` exits 1 when nothing matches, and otherwise couldn't look.
      if (error instanceof Error && Reflect.get(error, "status") === 1) {
        return false;
      }
      throw error;
    }
  },
};

// A migration moved unchanged with its app (a rename at 100% similarity)
// is still the one main shipped: only its path changed.
const changed = git(
  "diff",
  "--name-status",
  "--find-renames",
  "--diff-filter=MDR",
  base,
  "--",
  "*/migrations/*.sql"
)
  .split("\n")
  .filter(
    (line) =>
      line !== "" &&
      !line.startsWith("R100\t") &&
      // A migration of a database the branch removes whole.
      !(line.startsWith("D\t") && ofRemovedDatabase(line.slice(2), branchView))
  );
for (const line of changed) {
  errors.push(
    `${line.split("\t").at(-1)} is on main already: add a new migration instead of changing it.`
  );
}

/** Where main has each journal that moved with its app, by its path now. */
const movedJournals = new Map(
  git(
    "diff",
    "--name-status",
    "--find-renames",
    "--diff-filter=R",
    base,
    "--",
    "*/migrations/meta/_journal.json"
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [, from = "", to = ""] = line.split("\t");
      return [to, from] as const;
    })
);

/** How many migrations a database had where the branch left main. */
const countAtBase = (dir: string): number => {
  const atBase = fileAt(base, `${dir}/meta/_journal.json`);
  return atBase === undefined ? 0 : readJournal(dir, atBase).entries.length;
};

const journals = pathsOf("ls-files", "*/migrations/meta/_journal.json");
for (const file of journals) {
  const { entries } = readJournal(file, readFileSync(file, "utf-8"));
  // Objects record each applied migration by index and tag, so the entries
  // main has must stay exactly as they are, in front of any new ones. A
  // journal the branch left alone is main's as it was: nothing to hold,
  // nor one of a database the branch replaced, which starts again.
  const dir = path.dirname(path.dirname(file));
  const fresh = replaced.has(dir);
  const shippedEntries =
    changedHere(file) && !fresh
      ? (mainJournal(movedJournals.get(file) ?? file)?.entries ?? [])
      : [];
  for (const [position, shipped] of shippedEntries.entries()) {
    const entry = entries[position];
    if (
      entry?.idx !== shipped.idx ||
      entry.tag !== shipped.tag ||
      entry.when !== shipped.when
    ) {
      errors.push(
        `${file}: migration ${shipped.idx} (${shipped.tag}) is on main already; keep its journal entry as it is.`
      );
    }
  }
  for (const [position, entry] of entries.entries()) {
    const previous = entries[position - 1];
    if (entry.idx !== position) {
      errors.push(`${file}: entry ${position} has index ${entry.idx}.`);
    }
    if (previous !== undefined && entry.when <= previous.when) {
      errors.push(
        `${file}: migration ${entry.idx} is older than the one before it; rebase on main and generate it again.`
      );
    }
  }
  // And each applies after the ones before it, none shipping beside its
  // journal unchecked.
  const tags = entries.map(({ tag }) => tag);
  const folderErrors = journalErrors(
    dir,
    tags,
    readdirSync(dir).filter((name) => name.endsWith(".sql")),
    existsSync(`${dir}/migrations.js`)
      ? readFileSync(`${dir}/migrations.js`, "utf-8")
      : undefined
  );
  errors.push(...folderErrors);
  if (folderErrors.length === 0) {
    const migrations = entries.map(({ tag }) => ({
      tag,
      sql: readFileSync(`${dir}/${tag}.sql`, "utf-8"),
    }));
    const { errors: found, skipped } = checkDatabase(
      dir,
      migrations,
      fresh ? 0 : countAtBase(dir)
    );
    errors.push(...found);
    if (skipped.length > 0) {
      console.info(
        [
          `${dir}: ${skipped.length} tables take no generated row`,
          ...skipped.map(({ table, reason }) => `  ${table}: ${reason}`),
        ].join("\n")
      );
    }
  }
}

const journalDirs = new Set(
  journals.map((file) => path.dirname(path.dirname(file)))
);
// A migration folder without a journal would ship its SQL unchecked.
const sqlDirs = new Set(
  pathsOf(
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    ":(glob)**/src/db/**/migrations/*.sql"
  )
    .filter((file) => existsSync(file))
    .map((file) => path.dirname(file))
);
for (const dir of sqlDirs) {
  if (!journalDirs.has(dir)) {
    errors.push(
      `${dir} has migrations but no journal (meta/_journal.json): generate them with \`vp run -r db:generate\`.`
    );
  }
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}
