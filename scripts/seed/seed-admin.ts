/**
 * `vp run seed:admin [running|done]`: fills the admin's local
 * database (`vp -C apps/admin dev`) with the prototype's sample platform
 * (grasplabs/prototype `data/admin-platform-sample.ts`), so the admin's
 * Platform page shows what the prototype's does: four releases, four
 * companies on Edge, Beta and Stable (one still being provisioned, one
 * whose last deploy failed), and the newest release promoted through Edge
 * and Beta to Stable, its Stable company deploying it or, with `done`,
 * done, its Workers and operation then on that release too. Each company
 * is placed in one made-up destination, its release recorded as its
 * operation (src/hosting/operation.ts) left it: done, failed, or still
 * provisioning.
 *
 * Run it while the admin's dev server runs: it writes only that server's
 * local state, the D1 of the deployer, which runs beside the admin there,
 * applying its migrations first, and each release's manifest in its
 * releases bucket, through the server's local explorer: it never reaches
 * an account. It can run again: each run
 * replaces what the last one wrote. The channels' releases
 * are every client's, so it refuses a database with clients of its own
 * rather than move them. The destination's account is made up, so the
 * page's live reads find none of the companies; the page says so.
 */
import { createHash } from "node:crypto";
import path from "node:path";

import { coreConfigShape } from "@grasp-os/shared/deployment-config";
import {
  MANIFEST_VERSION,
  manifestKey,
  releaseManifestSchema,
} from "@grasp-os/shared/release";
import { z } from "zod";

import {
  appliedMigrationsQuery,
  pendingMigrations,
} from "../dev/d1-local-migrations.ts";

const deployerDir = path.join(import.meta.dirname, "../../apps/deployer");

const mode = process.argv[2] ?? "running";
if (mode !== "running" && mode !== "done") {
  throw new Error("Usage: vp run seed:admin [running|done]");
}

/** A day of October 2026 at `time`, as the admin stores it: ms since the epoch. */
const at = (day: number, time = "08:00"): number =>
  Date.parse(`2026-10-${String(day).padStart(2, "0")}T${time}:00Z`);

const releases = [
  {
    id: "26.10.4",
    commit: "3f9c2ab000000000000000000000000000000000",
    day: 14,
    notes: "feat(core): draw workflows left to right",
  },
  {
    id: "26.10.3",
    commit: "91d0e47000000000000000000000000000000000",
    day: 7,
    notes: "feat(core): answer with where the brain read it",
  },
  {
    id: "26.09.12",
    commit: "c27b18f000000000000000000000000000000000",
    day: 0,
    notes: "feat(core): sign in with Google Workspace",
  },
  {
    id: "26.09.11",
    commit: "0a6e5d3000000000000000000000000000000000",
    day: -7,
    notes: "feat(connect): run connect as a Worker of its own",
  },
];

/** A day `day` of October, or the last days of September for those before the 1st. */
const releaseAt = (day: number): number =>
  day >= 1 ? at(day) : Date.parse("2026-09-30T08:00:00Z") + day * 86_400_000;

/**
 * Each release's manifest as CI's publish writes it, held to the schema
 * the admin reads it with: the commits up to its own, newest first, and no
 * Workers, assets or model files, as nothing local deploys one. Stored in
 * the local releases bucket, and its SHA-256 recorded with the release, as
 * an import records it: a release's pages read its manifest.
 */
const manifests = new Map(
  releases.map(({ id, commit, day, notes }, index) => {
    const createdAt = new Date(releaseAt(day)).toISOString();
    const manifest = releaseManifestSchema.parse({
      manifestVersion: MANIFEST_VERSION,
      releaseId: id,
      commit,
      createdAt,
      notes,
      commits: releases
        .slice(index)
        .map((each) => ({ commit: each.commit, subject: each.notes })),
      wranglerVersion: "local",
      compatibilityDate: createdAt.slice(0, 10),
      packages: {},
      workers: {},
      assets: {},
      modelFiles: [],
      coreConfigShape,
    });
    const bytes = new TextEncoder().encode(JSON.stringify(manifest));
    return [
      id,
      { bytes, sha256: createHash("sha256").update(bytes).digest("hex") },
    ] as const;
  })
);

/** Release `id`'s manifest, as the seed stores it. */
const manifestOf = (id: string): { bytes: Uint8Array; sha256: string } => {
  const manifest = manifests.get(id);
  if (manifest === undefined) {
    throw new Error(`The seed has no release ${id}`);
  }
  return manifest;
};

const companies = [
  {
    id: "hartog",
    name: "Hartog Groothandel",
    channel: "edge",
    status: "active",
    release: "26.10.4",
    // Its last change, its settings and new secrets, failed at its probe.
    lastDeploy: { status: "failed", kind: "settings_and_secrets", day: 15 },
  },
  {
    id: "noordkade",
    name: "Noordkade Finance",
    channel: "beta",
    status: "active",
    release: "26.10.4",
    lastDeploy: { status: "done", kind: "release", day: 14 },
  },
  {
    id: "veldkamp",
    name: "Veldkamp Installatietechniek",
    channel: "stable",
    status: "active",
    // Deploying Stable's new release, or, with `done`, on it.
    release: mode === "done" ? "26.10.4" : "26.10.3",
    lastDeploy: {
      status: "done",
      kind: "release",
      day: mode === "done" ? 14 : 9,
    },
  },
  {
    id: "vanrijn",
    name: "Van Rijn Advocaten",
    channel: "stable",
    status: "provisioning",
    release: null,
    lastDeploy: null,
  },
] as const;

/** The release a company still being provisioned is provisioned with. */
const provisioning = "26.10.4";

/** The made-up destination every company is placed in. */
const destinationId = "seed-eu-dedicated";

const staff = "nick@grasp.test";

/** The newest release, on every channel: the one promoted through them. */
const promoted = "26.10.4";

/**
 * Each channel's rollout of `promoted`, by whoever promoted it there and
 * when (as the audit events below say). Edge's and Beta's companies run
 * it; Stable's is still deploying it, or, with `done`, runs it too.
 */
const rollouts = [
  { channel: "edge", by: "system", startedAt: at(13), done: true },
  { channel: "beta", by: staff, startedAt: at(13, "12:00"), done: true },
  { channel: "stable", by: staff, startedAt: at(14), done: mode === "done" },
] as const;

const sqlString = (value: string | null): string =>
  value === null ? "NULL" : `'${value.replaceAll("'", "''")}'`;

const row = (values: (string | number | null)[]): string =>
  `(${values
    .map((value) =>
      typeof value === "number" ? String(value) : sqlString(value)
    )
    .join(", ")})`;

// The seed's own companies: each has one operation and one placement,
// which the seed replaces.
const companyIds = companies.map(({ id }) => sqlString(id)).join(", ");

const statements = [
  // What the last run wrote, children first.
  `DELETE FROM audit_events WHERE id LIKE 'seed-%'`,
  `DELETE FROM client_deploys WHERE client_id IN (${companyIds})`,
  `DELETE FROM client_deploys WHERE rollout_id LIKE 'seed-%'`,
  `DELETE FROM rollouts WHERE id LIKE 'seed-%'`,
  `DELETE FROM client_provisions WHERE client_id IN (${companyIds})`,
  `DELETE FROM client_placements WHERE client_id IN (${companyIds})`,
  // The companies, releases and workers in place, as anything else a local
  // admin made of them (another rollout's targets, say) may name them.
  `INSERT INTO releases (id, commit_sha, notes, manifest_sha256, built_at, imported_at) VALUES ${releases
    .map(({ id, commit, day, notes }) =>
      row([
        id,
        commit,
        notes,
        manifestOf(id).sha256,
        releaseAt(day),
        releaseAt(day),
      ])
    )
    .join(
      ", "
    )} ON CONFLICT(id) DO UPDATE SET commit_sha = excluded.commit_sha, notes = excluded.notes, manifest_sha256 = excluded.manifest_sha256, built_at = excluded.built_at, imported_at = excluded.imported_at`,
  `INSERT INTO hosting_destinations (id, account_id, namespace, created_at, updated_at) VALUES ${row(
    [destinationId, "seed-account", "seed-clients", at(1), at(1)]
  )} ON CONFLICT(id) DO UPDATE SET account_id = excluded.account_id, namespace = excluded.namespace, updated_at = excluded.updated_at`,
  `INSERT INTO clients (id, name, channel, status, created_by, created_at, updated_at) VALUES ${companies
    .map(({ id, name, channel, status }) =>
      row([id, name, channel, status, staff, at(1), at(1)])
    )
    .join(
      ", "
    )} ON CONFLICT(id) DO UPDATE SET name = excluded.name, channel = excluded.channel, status = excluded.status, created_by = excluded.created_by, created_at = excluded.created_at, updated_at = excluded.updated_at, generation = 1, rotated_at = NULL, rotation_live_at = NULL, sign_in = NULL, config_changed_at = NULL, pinned_release_id = NULL`,
  `INSERT INTO client_placements (client_id, deployment_id, destination_id, placed_by, placed_at) VALUES ${companies
    .map(({ id }) => row([id, `seed${id}`, destinationId, staff, at(1)]))
    .join(", ")}`,
  ...companies.flatMap(({ id, release }) =>
    release === null
      ? []
      : [
          `INSERT INTO client_workers (client_id, worker, script_name, release_id, version_id, deployed_at) VALUES ${[
            "core",
            "connect",
          ]
            .map((worker) =>
              row([
                id,
                worker,
                `grasp-${worker}`,
                release,
                `${worker}-${release}`,
                at(14),
              ])
            )
            .join(
              ", "
            )} ON CONFLICT(client_id, worker) DO UPDATE SET script_name = excluded.script_name, release_id = excluded.release_id, version_id = excluded.version_id, deployed_at = excluded.deployed_at`,
        ]
  ),
  // Each company's operation, as it left the company: its last change
  // done or failed, or, still being provisioned, at its migrations.
  `INSERT INTO client_provisions (id, client_id, release_id, status, step, error, change, what, run_id, started_by, created_at, updated_at) VALUES ${companies
    .map(({ id, release, lastDeploy }) => {
      if (lastDeploy === null || release === null) {
        return row([
          `seed-operation-${id}`,
          id,
          provisioning,
          "running",
          "migrations",
          null,
          1,
          "release",
          `seed-run-${id}`,
          staff,
          at(1),
          at(1, "08:10"),
        ]);
      }
      const failed = lastDeploy.status === "failed";
      return row([
        `seed-operation-${id}`,
        id,
        release,
        lastDeploy.status,
        failed ? "secrets" : "route",
        failed ? "probe_unanswered" : null,
        2,
        lastDeploy.kind,
        `seed-run-${id}`,
        staff,
        at(lastDeploy.day),
        at(lastDeploy.day, "08:10"),
      ]);
    })
    .join(", ")}`,
  // Each channel's rollout of the promoted release, as its promotion
  // started it, with the move: any live one before it superseded.
  `UPDATE rollouts SET status = 'superseded', ended_at = ${at(13)} WHERE channel IN ('edge', 'beta', 'stable') AND status IN ('running', 'halted')`,
  `INSERT INTO rollouts (id, channel, release_id, status, started_by, started_at, ended_at, halted_reason, resumed_at, done, failed) VALUES ${rollouts
    .map(({ channel, by, startedAt, done }) =>
      row([
        `seed-rollout-${channel}`,
        channel,
        promoted,
        done ? "done" : "running",
        by,
        startedAt,
        done ? at(14, "09:10") : null,
        null,
        null,
        done ? 1 : 0,
        0,
      ])
    )
    .join(", ")}`,
  `INSERT INTO channels (id, release_id, updated_at) VALUES ${rollouts
    .map(({ channel, startedAt }) => row([channel, promoted, startedAt]))
    .join(
      ", "
    )} ON CONFLICT(id) DO UPDATE SET release_id = excluded.release_id, updated_at = excluded.updated_at`,
  `INSERT INTO client_deploys (client_id, release_id, run_id, status, error, started_at, ended_at, rollout_id) VALUES ${row(
    [
      "veldkamp",
      promoted,
      "seed-deploy-veldkamp",
      mode === "running" ? "deploying" : "done",
      null,
      at(14, "09:00"),
      mode === "running" ? null : at(14, "09:10"),
      "seed-rollout-stable",
    ]
  )}`,
  `INSERT INTO audit_events (id, at, actor, action, client_id, target, detail) VALUES ${[
    row([
      "seed-promote-edge",
      at(13),
      "system",
      "channel.promote",
      null,
      promoted,
      JSON.stringify({ channel: "edge", back: false }),
    ]),
    row([
      "seed-promote-beta",
      at(13, "12:00"),
      staff,
      "channel.promote",
      null,
      promoted,
      JSON.stringify({ channel: "beta", back: false }),
    ]),
    row([
      "seed-promote-stable",
      at(14),
      staff,
      "channel.promote",
      null,
      promoted,
      JSON.stringify({ channel: "stable", back: false }),
    ]),
    row([
      "seed-channel",
      at(12),
      staff,
      "client.channel",
      "veldkamp",
      null,
      JSON.stringify({ channel: "stable" }),
    ]),
    row(["seed-create", at(1), staff, "client.create", "vanrijn", null, null]),
  ].join(", ")}`,
];

/** The admin's Worker and the deployer's beside it, by their names in wrangler.jsonc. */
const adminWorker = "grasp-admin";
const deployerWorker = "grasp-deployer";

/** Where the Cloudflare Vite plugin serves its local explorer on the dev server. */
const explorerPath = "/cdn-cgi/local/explorer/api";

/**
 * The ports the admin's dev server takes: Vite's first, or the next ones
 * when another dev server (`vp run dev`'s frontend) has it.
 */
const devPorts = [5173, 5174, 5175, 5176, 5177, 5178, 5179];

const localWorkersSchema = z.object({
  result: z.array(
    z.object({
      isSelf: z.boolean(),
      name: z.string(),
      bindings: z.object({
        d1: z.array(z.object({ id: z.string(), bindingName: z.string() })),
        r2: z.array(z.object({ id: z.string(), bindingName: z.string() })),
      }),
    })
  ),
});

/** The admin's dev server: its explorer, and the deployer's database's and releases bucket's local IDs there. */
interface LocalAdmin {
  explorer: string;
  database: string;
  bucket: string;
}

/**
 * The admin's dev server at `origin`, if it is the one answering there:
 * its explorer's list of local Workers names the admin's own. Anything
 * else (`vp run dev`'s frontend answers every path with its page) is not.
 */
const adminAt = async (origin: string): Promise<LocalAdmin | undefined> => {
  const explorer = `${origin}${explorerPath}`;
  let workers: unknown;
  try {
    const response = await fetch(`${explorer}/local/workers`);
    workers = response.ok ? await response.json() : undefined;
  } catch {
    return undefined;
  }
  const parsed = localWorkersSchema.safeParse(workers);
  const self = parsed.data?.result.find(
    ({ isSelf, name }) => isSelf && name === adminWorker
  );
  const deployer = parsed.data?.result.find(
    ({ name }) => name === deployerWorker
  );
  const database =
    self === undefined
      ? undefined
      : deployer?.bindings.d1.find(({ bindingName }) => bindingName === "DB");
  const bucket = deployer?.bindings.r2.find(
    ({ bindingName }) => bindingName === "RELEASES"
  );
  return database === undefined || bucket === undefined
    ? undefined
    : { explorer, database: database.id, bucket: bucket.id };
};

/**
 * The admin's dev server on this machine (`vp -C apps/admin dev`), at
 * `ADMIN_DEV_URL` or on the first of `devPorts` it answers: its local
 * state is the dev server's alone (the plugin keeps it in
 * `.cloudflare/state`, under its own names), so the seed writes it
 * through the dev server's local explorer, never an account.
 */
const localAdmin = async (): Promise<LocalAdmin> => {
  const origins =
    process.env.ADMIN_DEV_URL === undefined
      ? devPorts.map((port) => `http://localhost:${port}`)
      : [process.env.ADMIN_DEV_URL];
  for (const origin of origins) {
    // oxlint-disable-next-line no-await-in-loop -- the first that answers
    const found = await adminAt(origin);
    if (found !== undefined) {
      return found;
    }
  }
  throw new Error(
    `No admin dev server answers on ${origins.join(", ")}: start it with \`vp -C apps/admin dev\`, or set ADMIN_DEV_URL to its address.`
  );
};

const rawSchema = z.object({
  success: z.boolean(),
  errors: z.array(z.object({ message: z.string() })).default([]),
  result: z
    .array(
      z.object({
        results: z.object({
          columns: z.array(z.string()),
          rows: z.array(z.array(z.unknown())),
        }),
      })
    )
    .default([]),
});

/** Runs `sql` on the deployer's local database: the last statement's rows. */
const query = async (
  { explorer, database }: LocalAdmin,
  sql: string
): Promise<unknown[][]> => {
  const response = await fetch(`${explorer}/d1/database/${database}/raw`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sql }),
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  const answer = rawSchema.safeParse(body);
  if (!response.ok || !answer.success || !answer.data.success) {
    const errors = answer.data?.errors.map(({ message }) => message) ?? [];
    const said = errors.length > 0 ? errors.join("; ") : text.slice(0, 500);
    throw new Error(
      `The deployer's local database refused the seed's SQL (${response.status}): ${said}`
    );
  }
  return answer.data.result.at(-1)?.results.rows ?? [];
};

/**
 * Applies the deployer's migrations the local database hasn't had, as
 * `vp run dev` applies core's (scripts/dev/d1-local-migrations.ts): in order,
 * each recorded right after it in Wrangler's `d1_migrations`.
 */
const migrate = async (admin: LocalAdmin): Promise<void> => {
  const recorded = await query(admin, appliedMigrationsQuery);
  const { query: pending } = pendingMigrations(
    path.join(deployerDir, "src/db/migrations"),
    new Set(recorded.map(([name]) => String(name)))
  );
  if (pending !== undefined) {
    await query(admin, pending);
  }
};

/** Stores each release's manifest in the deployer's local releases bucket, where CI's publish writes it. */
const storeManifests = async ({ explorer, bucket }: LocalAdmin) => {
  for (const { id } of releases) {
    const { bytes } = manifestOf(id);
    // oxlint-disable-next-line no-await-in-loop -- a few, one at a time
    const response = await fetch(
      `${explorer}/r2/buckets/${bucket}/objects/${encodeURIComponent(manifestKey(id))}`,
      { method: "PUT", body: bytes }
    );
    if (!response.ok) {
      throw new Error(
        `Storing release ${id}'s manifest failed: ${response.status}`
      );
    }
  }
};

const admin = await localAdmin();
await migrate(admin);
// The channels' releases are every client's: seeding moves them, so never
// on a database with clients of its own.
const otherRows = await query(
  admin,
  `SELECT id FROM clients WHERE id NOT IN (${companyIds})`
);
const others = otherRows.map(([id]) => String(id));
if (others.length > 0) {
  throw new Error(
    `The local admin has clients the seed didn't make (${others.join(", ")}): seeding sets every channel's release, so it would move them too. Start from an empty local database (stop the admin's dev server and delete apps/admin/.cloudflare/state) to seed.`
  );
}
await storeManifests(admin);
await query(admin, `${statements.join(";\n")};`);
console.log(`Seeded the admin's local platform, its rollout ${mode}.`);
