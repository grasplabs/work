/**
 * What the deployer runs with in tests beyond its wrangler.jsonc, in
 * Miniflare's shape: in its own tests (vite.test.config.ts), and in the
 * admin's, which run it beside the admin (apps/admin/vite.test.config.ts).
 * Imported by both configs (Node), so it only holds data.
 */
import { readdirSync, readFileSync } from "node:fs";

import { readD1Migrations } from "@cloudflare/vitest-plugin";
import type { cloudflareTest } from "@cloudflare/vitest-plugin";
import { unstable_getMiniflareWorkerOptions } from "wrangler";

import { accessTeam } from "./access-config.ts";
import { mailControlStandInScript } from "./mail-control-stand-in.ts";

const root = `${import.meta.dirname}/..`;

/** The deployer's migrations, which test/apply-migrations.ts applies. */
const migrations = await readD1Migrations(`${root}/src/db/migrations`);

/**
 * Core's migrations as their files hold them, for the test that applies
 * real migrations through the deployer's client (triggers, comments).
 */
const coreMigrationsDir = `${root}/../core/src/db/core/migrations`;
const coreMigrationFiles = readdirSync(coreMigrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .toSorted()
  .map((name) => ({
    name,
    sql: readFileSync(`${coreMigrationsDir}/${name}`, "utf-8"),
  }));

/** The deployer's wrangler.jsonc. */
export const deployerConfigPath = `${root}/wrangler.jsonc`;

/** The test pool's options. */
type PoolOptions = Exclude<
  Parameters<typeof cloudflareTest>[0],
  (...args: never[]) => unknown
>;

/** What the test pool takes in Miniflare's shape. */
type MiniflareOptions = NonNullable<PoolOptions["miniflare"]>;

/**
 * The deployer's bindings as its wrangler.jsonc gives them, in Miniflare's
 * shape: what the admin's tests add to the admin's, as they run both.
 */
export const deployerBindings = (): Required<
  Pick<
    MiniflareOptions,
    | "r2Buckets"
    | "kvNamespaces"
    | "durableObjects"
    | "dispatchNamespaces"
    | "secretsStoreSecrets"
  >
> & {
  bindings: Record<string, unknown>;
  d1Databases: Record<string, string>;
  serviceBindings: Record<string, unknown>;
} => {
  const { workerOptions } =
    unstable_getMiniflareWorkerOptions(deployerConfigPath);
  // SAFETY: wrangler converts a config with Miniflare's own conversion,
  // the shape the test pool takes: the pool's own conversion of a
  // wrangler.jsonc is this call (its `wrangler.configPath`). Wrangler's
  // and the pool's Miniflare are two versions, whose types don't meet.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return {
    bindings: workerOptions.bindings,
    d1Databases: workerOptions.d1Databases,
    r2Buckets: workerOptions.r2Buckets,
    kvNamespaces: workerOptions.kvNamespaces,
    durableObjects: workerOptions.durableObjects,
    dispatchNamespaces: workerOptions.dispatchNamespaces,
    secretsStoreSecrets: workerOptions.secretsStoreSecrets,
    serviceBindings: workerOptions.serviceBindings,
  } as never;
};

/** The deployer's settings in tests, over its wrangler.jsonc's. */
export const deployerTestOptions = {
  bindings: {
    // The Access team test/access.ts stands in for, and its applications.
    CF_ACCESS_AUD: accessTeam.audience,
    CF_ACCESS_MCP_AUD: accessTeam.mcpAudience,
    CF_ACCESS_ISS: accessTeam.issuer,
    // Off whatever a developer's .dev.vars sets.
    DEV_ACCESS_EMAIL: "",
    // workerd has no jurisdictions (src/env.d.ts).
    DURABLE_OBJECT_JURISDICTION: "none",
    // Where provisioned clients are served (src/deploy/context.ts), which
    // no stage's OAuth relay serves: no relay mode, but where a test asks
    // for it.
    CLIENT_DOMAIN: "grasp.test",
    // No admin hostname for alerts to link to, but where a test sets one.
    ADMIN_HOST: "",
    // Grasp's OAuth apps, which clients' sign-in names (src/deploy/core-config.ts).
    ENTRA_CLIENT_ID: "test-entra-app",
    GOOGLE_CLIENT_ID: "test-google-app.apps.googleusercontent.com",
    DEPLOYER_MIGRATIONS: migrations,
    CORE_MIGRATION_FILES: coreMigrationFiles,
  },
  // Runs a script as uploaded to the fake Cloudflare API, in workerd: an
  // offboarded client's stopped version (test/client-offboarding.test.ts).
  workerLoaders: { LOADER: {} },
  // The gateway's mail quotas, kept by a stand-in for it
  // (test/mail-control-stand-in.ts).
  serviceBindings: {
    MAIL_CONTROL: { name: "mail-control", entrypoint: "MailControl" },
  },
  workers: [
    {
      name: "mail-control",
      modules: true,
      script: mailControlStandInScript,
      compatibilityDate: "2026-09-15",
    },
  ],
  // Where the fake Cloudflare API runs client D1 queries, one for each
  // database it holds at once (test/cloudflare-api-workers.ts).
  d1Databases: Object.fromEntries(
    Array.from({ length: 24 }, (_, slot) => [
      `CLIENT_D1_${slot}`,
      `client-d1-${slot}`,
    ])
  ),
};
