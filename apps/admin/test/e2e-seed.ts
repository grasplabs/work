/**
 * What the browser journeys' admin starts from (e2e/admin/*.e2e.ts), made
 * as the admin's tests make it: its database migrated, its Secrets Store
 * filled with every secret it binds, and a client on Stable, placed in the
 * stage's destination on the fake Cloudflare API, provisioned on Stable's
 * release, with a newer release on Edge to promote.
 */
import { clientsNamespace, platformAccountId } from "@grasp-os/shared/names";
import { env } from "cloudflare:workers";
import { eq, ne } from "drizzle-orm";

import { adminDatabase } from "../../deployer/src/db/act.ts";
import { clients, releases } from "../../deployer/src/db/schema.ts";
import type { CoreState } from "../../deployer/test/cloudflare-api-kit.ts";
import type { fakeCloudflareApi } from "../../deployer/test/cloudflare-api.ts";
import { promote, releaseToEdge } from "../../deployer/test/edge.ts";
import { onChannel, staff } from "../../deployer/test/hosting.ts";
import {
  deployPlaced,
  placedClientRecord,
  placedRelease,
} from "../../deployer/test/placed.ts";
import {
  adminOf,
  adminSecrets,
} from "../../deployer/test/secrets-store-admin.ts";
import { namespaceRelease } from "./namespace-release.ts";

/** What a seed made, for the journeys to find on the admin's pages. */
export interface Seeded {
  clientId: string;
  /** The newest release, on Edge only. */
  releaseId: string;
  /** The release it runs: Stable's, after Edge and Beta. */
  previousReleaseId: string;
}

/** Takes `releaseId` through Edge and Beta to Stable, as staff promote it. */
const toStable = async (releaseId: string): Promise<void> => {
  await releaseToEdge(env, [releaseId]);
  await promote(env, staff, { channel: "beta", releaseId });
  await promote(env, staff, { channel: "stable", releaseId });
};

/** The admin's migrations, as drizzle-kit writes them (src/db/migrations). */
const adminMigrations = import.meta.glob<string>("../src/db/migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** The deployer's, likewise. */
const deployerMigrations = import.meta.glob<string>(
  "../../deployer/src/db/migrations/*.sql",
  { query: "?raw", import: "default", eager: true }
);

/**
 * Applies `migrations` not applied yet to `database`, each recorded in
 * `d1_migrations` as `wrangler d1 migrations apply` records it.
 */
const migrateOne = async (
  database: D1Database,
  migrations: Record<string, string>
): Promise<void> => {
  await database.exec(
    "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)"
  );
  const { results } = await database
    .prepare("SELECT name FROM d1_migrations")
    .all<{ name: string }>();
  const applied = new Set(results.map(({ name }) => name));
  const files = Object.entries(migrations)
    .map(([path, sql]) => ({
      name: path.slice(path.lastIndexOf("/") + 1),
      sql,
    }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
  for (const { name, sql } of files.filter((file) => !applied.has(file.name))) {
    const statements = sql
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement !== "");
    // oxlint-disable-next-line no-await-in-loop -- in order, each in one batch
    await database.batch([
      ...statements.map((statement) => database.prepare(statement)),
      database
        .prepare("INSERT INTO d1_migrations (name) VALUES (?)")
        .bind(name),
    ]);
  }
};

/** Brings the deployer's database and the admin's up to their migrations. */
const migrate = async (): Promise<void> => {
  await migrateOne(env.DB, deployerMigrations);
  await migrateOne(env.ADMIN_DB, adminMigrations);
};

/** Puts every secret the admin reads in its store, unless it's there. */
const fillStore = async (tokens: { deployer: string }): Promise<void> => {
  for (const [binding, value] of adminSecrets(tokens)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- a few, in order
      await binding.get();
    } catch {
      // Not in the store yet: a store's secret reads only once it's there.
      // oxlint-disable-next-line no-await-in-loop -- a few, in order
      const admin = await adminOf(binding);
      // oxlint-disable-next-line no-await-in-loop -- a few, in order
      await admin.create(value);
    }
  }
};

/**
 * Where every seed starts: the databases migrated and the store filled,
 * every client an earlier journey made offboarded, whatever it was doing
 * (one still being set up included, which would otherwise go live later
 * with nothing of it left in the fake), and the fake emptied, so its few
 * client databases are free again. The journeys share one admin: each
 * reaches only what its own seed made, in any order.
 */
const startOver = async (
  cloudflare: ReturnType<typeof fakeCloudflareApi>,
  tokens: { deployer: string }
): Promise<void> => {
  await migrate();
  await fillStore(tokens);
  await adminDatabase(env.DB)
    .update(clients)
    .set({ status: "offboarded" })
    .where(ne(clients.status, "offboarded"));
  cloudflare.reset();
};

/**
 * Seeds the admin: a new client on Stable, placed in the stage's
 * destination on the fake and provisioned on Stable's release, and a
 * newer release on Edge.
 */
export const seed = async (
  cloudflare: ReturnType<typeof fakeCloudflareApi>,
  tokens: { deployer: string }
): Promise<Seeded> => {
  await startOver(cloudflare, tokens);
  const previous = await placedRelease(
    "feat(chat): answers cite the documents they come from",
    {
      core: "export default { core: 1 };",
      connect: "export default { connect: 1 };",
    }
  );
  await toStable(previous);
  const { clientId } = await placedClientRecord(cloudflare);
  await deployPlaced(clientId, previous);
  const stored = await adminDatabase(env.DB)
    .select({ commitSha: releases.commitSha })
    .from(releases)
    .where(eq(releases.id, previous))
    .get();
  // The merges since, some with no release of their own, as main's are.
  const next = await placedRelease(
    "feat(workflows): run a workflow on a schedule",
    {
      core: "export default { core: 2 };",
      connect: "export default { connect: 2 };",
      earlier: [
        {
          commit: "e".repeat(40),
          subject: "fix(connect): Outlook invites keep their time zone",
        },
        {
          commit: "d".repeat(40),
          subject: "feat(chat): search across every conversation",
        },
        {
          commit: "c".repeat(40),
          subject: "fix(web): the sidebar keeps its width after a reload",
        },
        { commit: "b".repeat(40), subject: "chore(deps): a newer zod" },
        {
          commit: stored?.commitSha ?? "",
          subject: "feat(chat): answers cite the documents they come from",
        },
      ],
    }
  );
  await releaseToEdge(env, [next]);
  return { clientId, releaseId: next, previousReleaseId: previous };
};

/** What a placed seed made, for the placed-client journey to find on the admin's pages. */
export interface SeededPlaced {
  /** A client live on Stable's release, in the stage's destination. */
  clientId: string;
  /** Stable's release, then a newer one on Edge to pin it to. */
  releaseIds: [string, string];
}

/**
 * Seeds the admin for the placed-client journey: a client placed in the
 * stage's destination on the fake, live on Stable's release, and a newer
 * release on Edge.
 */
export const seedPlaced = async (
  cloudflare: ReturnType<typeof fakeCloudflareApi>,
  tokens: { deployer: string }
): Promise<SeededPlaced> => {
  await startOver(cloudflare, tokens);
  const first = await placedRelease("feat(core): what it starts on", {
    core: "export default { core: 1 };",
    connect: "export default { connect: 1 };",
  });
  await toStable(first);
  const { clientId } = await placedClientRecord(cloudflare);
  await deployPlaced(clientId, first);
  const second = await placedRelease("feat(core): what it's pinned to", {
    core: "export default { core: 2 };",
    connect: "export default { connect: 2 };",
  });
  await releaseToEdge(env, [second]);
  return { clientId, releaseIds: [first, second] };
};

/** What the organizations seed made: a client whose core answers. */
export interface SeededOrganizations {
  /** Live, its core answering the admin's snapshot. */
  answered: { clientId: string; core: CoreState };
}

/** Seeds the admin for an organization's journeys: one client live on a release. */
export const seedOrganizations = async (
  cloudflare: ReturnType<typeof fakeCloudflareApi>,
  tokens: { deployer: string }
): Promise<SeededOrganizations> => {
  await startOver(cloudflare, tokens);
  const release = await placedRelease("feat(core): the sections", {
    core: "export default { core: 1 };",
    connect: "export default { connect: 1 };",
  });
  const answered = await placedClientRecord(cloudflare, {
    name: "Answering Acme",
  });
  await deployPlaced(answered.clientId, release);
  return { answered: { clientId: answered.clientId, core: answered.core } };
};

/**
 * Seeds the admin for the create journey: Grasp's own account in the
 * fake, with its stage's clients' namespace, where a new organization
 * goes, and a release that can run there.
 */
export const seedCreate = async (
  cloudflare: ReturnType<typeof fakeCloudflareApi>,
  tokens: { deployer: string }
): Promise<{ releaseId: string }> => {
  await startOver(cloudflare, tokens);
  const account = cloudflare.addAccount("Grasp", undefined, platformAccountId);
  if (!account.namespaces.has(clientsNamespace("production"))) {
    account.namespaces.set(clientsNamespace("production"), new Map());
  }
  const manifest = await namespaceRelease();
  // On Stable, which a new organization follows: what it's provisioned on.
  await onChannel(manifest.releaseId);
  return { releaseId: manifest.releaseId };
};
