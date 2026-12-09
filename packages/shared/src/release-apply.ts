import type { ReleaseManifest } from "./release.ts";

// How one deployment goes from one release to another, wherever it runs:
// the steps in order, whether a move may be made at all, and whether what
// the deployment answers once moved is that release. Pure, with
// no Cloudflare API, so the admin applies a release to a hosted client by
// these rules and an on-premises install can apply one by them on plain
// workerd.

/**
 * A release's steps at one deployment, in order: check the move may be
 * made, keep a restore point of its data, migrate its databases, install
 * its Workers, and probe what answers.
 */
export const releaseSteps = [
  "preflight",
  "snapshot",
  "migrate",
  "install",
  "probe",
] as const;
export type ReleaseStep = (typeof releaseSteps)[number];

/**
 * The step from which a failure puts the release before back, and probes
 * it: once `install` started, the deployment may run part or all of the
 * new release (one Worker live, another not), so any failure in it or
 * after it restores, unless the release before can't take the deployment
 * back (`canMove`). A failure before it leaves the release before
 * running: nothing is restored, and its migrations are never undone (a
 * release that changes a database is put right by one that rolls
 * forward).
 */
export const restoresFrom: ReleaseStep = "install";

/**
 * The package that stores core's chats: pi-durable keeps a chat's records
 * in its Durable Object, each record at a version of its own, and a later
 * minor may write versions an earlier one refuses to read (Pi 1.6 did:
 * `pi.live` 3, `pi.tool` 4 and `pi.generation` 3, none of which Pi 1.4
 * opens). Chord and pi-schema are pinned with it, and move with it.
 */
const chatStorePackage = "@earendil-works/pi-durable";

/** A release's major and minor of pi-durable, as `packages` records it; null when it names none. */
const chatStorageOf = (
  manifest: ReleaseManifest
): readonly [number, number] | null => {
  const [major, minor] = (manifest.packages[chatStorePackage] ?? "")
    .split(".")
    .map(Number);
  return major === undefined ||
    minor === undefined ||
    !Number.isInteger(major) ||
    !Number.isInteger(minor)
    ? null
    : [major, minor];
};

/**
 * Whether a deployment on release `to` still opens every chat its core
 * stored on release `from`: `to` runs at least `from`'s major and minor of
 * pi-durable. A patch never changes how chats are stored, and every minor
 * may, so each new minor is a boundary a deployment never goes back
 * across. Read from what every manifest has recorded since the first, the
 * installed versions of its packages, so it holds for releases imported
 * before this rule too. A release that names no pi-durable counts as
 * storing no chats, and one that names it never goes to one without it.
 */
const readsChatsOf = (to: ReleaseManifest, from: ReleaseManifest): boolean => {
  const stored = chatStorageOf(from);
  if (stored === null) {
    return true;
  }
  const reads = chatStorageOf(to);
  if (reads === null) {
    return false;
  }
  return reads[0] === stored[0] ? reads[1] >= stored[1] : reads[0] > stored[0];
};

/** Each database's migrations, by name, as release `manifest` lists them. */
const migrationsOf = (
  manifest: ReleaseManifest
): ReadonlyMap<string, ReadonlySet<string>> =>
  new Map(
    Object.values(manifest.workers).flatMap((worker) =>
      worker.d1Databases.map(
        ({ databaseName, migrations }) =>
          [databaseName, new Set(migrations.map(({ name }) => name))] as const
      )
    )
  );

/**
 * A database release `to` uses that holds a migration of `from`'s which
 * `to` doesn't list, once `from` migrated it: nothing confirms `to` reads
 * it. Undefined when `to` lists every one. A database `to` doesn't use
 * holds nothing back.
 */
const changedDatabaseOf = (
  from: ReleaseManifest,
  to: ReleaseManifest
): string | undefined => {
  const ran = migrationsOf(from);
  return [...migrationsOf(to)].find(([name, lists]) =>
    [...(ran.get(name) ?? [])].some((migration) => !lists.has(migration))
  )?.[0];
};

/** What is known of a deployment beyond the release it runs. */
export interface ObservedDeployment {
  /**
   * The last Durable Object migration each Worker's script ran, by
   * Worker, as it was observed; null for one that ran none. A Worker left
   * out is not known to have run any.
   */
  migrated: Readonly<Record<string, string | null>>;
}

/**
 * Why a move is refused: `behind_migration`, `to` lacks a Durable Object
 * migration `worker`'s script ran, and a script never goes back past one;
 * `behind_database`, `to` lacks a migration `from` lists for `database`;
 * `behind_chat_storage`, `to` can't read the chats `from` stores.
 */
export type MoveRefusal =
  | { reason: "behind_migration"; worker: string }
  | { reason: "behind_database"; database: string }
  | { reason: "behind_chat_storage" };

/**
 * Whether a deployment on release `from`, as `observed`, may go to
 * release `to`, newer or older: null when it may, else why not. Every
 * Durable Object migration a script ran must be in `to`; every migration
 * `from` lists for a database `to` uses must be in `to` too, as the
 * deployment's databases count as `from` migrated them (pre-launch, a
 * release that changes a database is never gone back from: a fix rolls
 * forward); and `to` must read the chats `from` stores.
 */
export const canMove = (
  from: ReleaseManifest,
  to: ReleaseManifest,
  observed: ObservedDeployment
): MoveRefusal | null => {
  const behind = Object.entries(observed.migrated).find(
    ([worker, tag]) =>
      tag !== null &&
      !(
        to.workers[worker]?.durableObjectMigrations.some(
          (step) => step.tag === tag
        ) ?? false
      )
  )?.[0];
  if (behind !== undefined) {
    return { reason: "behind_migration", worker: behind };
  }
  const database = changedDatabaseOf(from, to);
  if (database !== undefined) {
    return { reason: "behind_database", database };
  }
  return readsChatsOf(to, from) ? null : { reason: "behind_chat_storage" };
};

/**
 * What a deployment's core says it runs, as its probe answers
 * (@grasp-os/shared/provision-probe): the release its deploy named, and
 * each database's last migration by binding. Either absent from a core
 * of a release from before it, which says nothing of it.
 */
export interface InstalledAnswer {
  release?: string | null;
  schema?: Readonly<Record<string, string | null>>;
}

/**
 * Why `answered` isn't release `to` installed, as Worker `worker` of it
 * says: `release`, it names another release or none; `schema`, the
 * database `binding` isn't at `to`'s last migration for it. Null when
 * it is, or when it says nothing (a core from before it). A database the
 * answer names none for, where it names some, counts as having none.
 */
export const installMismatch = (
  to: ReleaseManifest,
  worker: string,
  answered: InstalledAnswer
): { reason: "release" } | { reason: "schema"; binding: string } | null => {
  if (answered.release !== undefined && answered.release !== to.releaseId) {
    return { reason: "release" };
  }
  const { schema } = answered;
  if (schema === undefined) {
    return null;
  }
  const off = to.workers[worker]?.d1Databases.find(
    ({ binding, migrations }) => {
      const last = migrations.at(-1)?.name;
      return last !== undefined && (schema[binding] ?? null) !== last;
    }
  );
  return off === undefined ? null : { reason: "schema", binding: off.binding };
};
