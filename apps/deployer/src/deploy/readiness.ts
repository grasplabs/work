/**
 * Platform's Readiness: whether the deployer can onboard an organization
 * now, one check a line, each with a plain status and what to do next.
 * Every check reads what the admin reads when it acts (its vars, Secrets
 * Store, its releases, the Cloudflare API as the
 * deployer), so a red line is the reason the action would fail, before
 * anyone tries it. Required lines that aren't ready put a banner on Home.
 *
 * Nothing secret leaves here: a secret is named, never its value, and an
 * API failure is its code.
 */
import { configuredClientDomain } from "@grasp-os/shared/deployer/client-domain";
import type {
  Readiness,
  ReadinessCheck,
} from "@grasp-os/shared/deployer/platform";
import { ifStored, storeSecret } from "@grasp-os/shared/deployer/secrets-store";
import {
  clientDomain,
  clientsNamespace,
  platformAccountId,
  stageNamed,
} from "@grasp-os/shared/names";
import { count, desc } from "drizzle-orm";
import { z } from "zod";

import { adminDatabase } from "../db/act.ts";
import { releases } from "../db/schema.ts";
import { importFailures } from "../releases/queries.ts";
import { deployerApi } from "./context.ts";
import { errorCode } from "./errors.ts";

/** A step that ends at Deploy platform, for a var in apps/deployer/wrangler.jsonc. */
const varStep = (names: string): string =>
  `Set ${names} in apps/deployer/wrangler.jsonc for this stage, then run Deploy platform.`;

/** A step that ends at Deploy platform, for secrets. */
const secretStep = (names: readonly string[]): string =>
  `Add ${names.join(", ")} to the stage's 1Password Environment, then run Deploy platform.`;

/** The Secrets Store secrets a provisioning reads: none may be missing. */
const requiredSecrets = [
  "DEPLOYER_API_TOKEN",
  "ROUTER_KEY",
  "CLIENT_KEY",
  "ADMIN_KEY",
] as const;

/** How long the deployer's call may take before the check says it couldn't tell. */
const reachTimeoutMs = 5000;

const stageCheck = (envOf: Env): ReadinessCheck => {
  const stage = stageNamed(envOf.STAGE);
  return stage === undefined
    ? {
        id: "stage",
        title: "Stage",
        required: true,
        status: "blocked",
        words: `STAGE is unset or names no stage, so no operation runs anywhere. ${varStep("STAGE to staging or production")}`,
      }
    : {
        id: "stage",
        title: "Stage",
        required: true,
        status: "ready",
        words: `The deployer serves ${stage}.`,
      };
};

const domainCheck = (envOf: Env): ReadinessCheck => {
  const domain = configuredClientDomain(envOf);
  const stage = stageNamed(envOf.STAGE);
  const expected = stage === undefined ? null : clientDomain(stage);
  if (domain === null) {
    return {
      id: "client_domain",
      title: "Client domain",
      required: true,
      status: "blocked",
      words: `CLIENT_DOMAIN isn't set, so no organization has a hostname. ${varStep(`CLIENT_DOMAIN${expected === null ? "" : ` to ${expected}`}`)}`,
    };
  }
  if (expected !== null && domain !== expected) {
    return {
      id: "client_domain",
      title: "Client domain",
      required: true,
      status: "blocked",
      words: `CLIENT_DOMAIN is ${domain}, but ${stage} serves organizations under ${expected}. ${varStep(`CLIENT_DOMAIN to ${expected}`)}`,
    };
  }
  return {
    id: "client_domain",
    title: "Client domain",
    required: true,
    status: "ready",
    words: `Organizations are served as <id>.${domain}.`,
  };
};

/** The newest imported release's id; null before any. */
const newestRelease = async (envOf: Env): Promise<string | null> => {
  const [row] = await adminDatabase(envOf.DB)
    .select({ id: releases.id })
    .from(releases)
    .orderBy(desc(releases.builtAt))
    .limit(1);
  return row?.id ?? null;
};

const releaseCheck = (
  imported: number,
  newest: string | null
): ReadinessCheck =>
  imported === 0 || newest === null
    ? {
        id: "release",
        title: "Imported release",
        required: true,
        status: "blocked",
        words:
          "No release is imported yet. CI publishes a release for most merges to main, a few minutes after the merge, and it is imported at once; a merge main moves past before it's published goes out in the next release.",
        link: "releases",
      }
    : {
        id: "release",
        title: "Imported release",
        required: true,
        status: "ready",
        words: `${imported} ${imported === 1 ? "release is" : "releases are"} imported, the newest ${newest}.`,
        link: "releases",
      };

/** The names of `names` Secrets Store doesn't have. */
const missingSecrets = async (
  envOf: Env,
  names: readonly (typeof requiredSecrets)[number][]
): Promise<string[]> => {
  const read = await Promise.all(
    names.map(async (name) => ({
      name,
      value: await ifStored(async () => await storeSecret(envOf, name)),
    }))
  );
  return read.filter(({ value }) => value === null).map(({ name }) => name);
};

const secretsCheck = (missing: string[]): ReadinessCheck =>
  missing.length === 0
    ? {
        id: "secrets",
        title: "Secrets",
        required: true,
        status: "ready",
        words: "Every secret a provisioning reads is in Secrets Store.",
      }
    : {
        id: "secrets",
        title: "Secrets",
        required: true,
        status: "blocked",
        words: `Secrets Store has no ${missing.join(", ")}, so provisioning stops at its first step. ${secretStep(missing)}`,
      };

/** The deployer check, waiting for a line above it, saying for which. */
const deployerWaiting = (words: string): ReadinessCheck => ({
  id: "deployer",
  title: "Deployer token",
  required: true,
  status: "waiting",
  words,
});

/**
 * Why the deployer's check of `namespace` failed, by its code: only
 * Cloudflare's refusal (a 4xx but 429) says anything of the token; a 429
 * or 5xx is Cloudflare failing the check for now; a secret missing from
 * Secrets Store means it never ran; anything else (a timeout among them)
 * is the check itself not finishing.
 */
export const deployerCheckFailure = (
  namespace: string,
  code: string
): string => {
  if (/^cloudflare_4(?!29)/u.test(code)) {
    return `The deployer's token can't reach ${namespace} in Grasp's account (${code}). Give the token Workers for Platforms edit on that account, or put the right one in the stage's 1Password Environment as DEPLOYER_API_TOKEN, then run Deploy platform.`;
  }
  if (code.startsWith("cloudflare_")) {
    return `Cloudflare failed the check of ${namespace} for now (${code}). Reload the page to check again.`;
  }
  const secret = /^store_secret_missing: (?<name>\w+)$/u.exec(code)?.groups
    ?.name;
  if (secret !== undefined) {
    return `Secrets Store has no ${secret}, so ${namespace} wasn't checked: add it (Deploy platform copies the store's secrets from 1Password), then reload the page.`;
  }
  return `The check of ${namespace} didn't finish (${code}): it timed out or failed in the admin. Reload the page to check again; the admin Worker's logs say why if it keeps failing.`;
};

/**
 * Whether the deployer's token reaches the stage's destination: Grasp's
 * account and the stage's clients' Workers for Platforms namespace
 * (@grasp-os/shared/names), read as the deployer.
 */
const deployerCheck = async (
  envOf: Env,
  tokenMissing: boolean
): Promise<ReadinessCheck> => {
  if (tokenMissing) {
    return deployerWaiting(
      "Checked once DEPLOYER_API_TOKEN is in Secrets Store."
    );
  }
  const stage = stageNamed(envOf.STAGE);
  if (stage === undefined) {
    return deployerWaiting("Checked once STAGE names a stage.");
  }
  const namespace = clientsNamespace(stage);
  const check = {
    id: "deployer",
    title: "Deployer token",
    required: true,
  } as const;
  try {
    const api = await deployerApi(envOf, {
      waitBudgetMs: 0,
      signal: AbortSignal.timeout(reachTimeoutMs),
    });
    await api.call(
      {
        method: "GET",
        path: `/accounts/${platformAccountId}/workers/dispatch/namespaces/${encodeURIComponent(namespace)}`,
      },
      z.unknown()
    );
    return {
      ...check,
      status: "ready",
      words: `The deployer's token reaches ${namespace} in Grasp's account.`,
    };
  } catch (error) {
    return {
      ...check,
      status: "blocked",
      words: deployerCheckFailure(namespace, errorCode(error)),
    };
  }
};

/** The checklist, as the deployer stands now. */
export const readinessOf = async (envOf: Env): Promise<Readiness> => {
  const db = adminDatabase(envOf.DB);
  const [[imported], failed, newestId, missing] = await Promise.all([
    db.select({ n: count() }).from(releases),
    importFailures(db),
    newestRelease(envOf),
    missingSecrets(envOf, requiredSecrets),
  ]);
  const deployer = await deployerCheck(
    envOf,
    missing.includes("DEPLOYER_API_TOKEN")
  );
  const checks: ReadinessCheck[] = [
    stageCheck(envOf),
    domainCheck(envOf),
    releaseCheck(imported?.n ?? 0, newestId),
    secretsCheck(missing),
    deployer,
  ];
  return {
    checks,
    blocking: checks.filter(
      ({ required, status }) => required && status !== "ready"
    ).length,
    importFailures: failed.length,
  };
};
