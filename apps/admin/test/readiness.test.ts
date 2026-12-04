/**
 * Platform's Readiness (apps/deployer/src/deploy/readiness.ts), through the admin's
 * entry, written from how onboarding fails when nobody looked first: a
 * stage or domain misset, no shared destination, no release, a
 * secret missing from Secrets Store, a deployer token that can't reach the
 * namespace.
 */
import type { Readiness } from "@grasp-os/shared/deployer/platform";
import { clientsNamespace, platformAccountId } from "@grasp-os/shared/names";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { releases } from "../../deployer/src/db/schema.ts";
import { deployerCheckFailure } from "../../deployer/src/deploy/readiness.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { graspAccount } from "../../deployer/test/grasp-account.ts";
import { db } from "../../deployer/test/hosting.ts";
import { placedRelease } from "../../deployer/test/placed.ts";
import {
  emptyStoreSecret,
  useStoreSecrets,
} from "../../deployer/test/secrets-store.ts";
import { fetchReadiness } from "../src/admin/deployer-reads.ts";
import { mockCloudflare } from "./cloudflare.ts";
import { callServerFn } from "./pages.ts";

const token = "test-deployer-token-readiness-5b8e21";
const cloudflare = mockCloudflare(token);
// After the fake API: Access's keys are served, the rest goes to the fake.
mockAccess();

/** Runs `run` with the admin's vars as `vars` set them, as a deploy would. */
const withVars = async <T>(
  vars: Partial<Pick<Env, "STAGE" | "CLIENT_DOMAIN">>,
  run: () => Promise<T>
): Promise<T> => {
  const before = { ...env };
  Object.assign(env, vars);
  try {
    return await run();
  } finally {
    env.STAGE = before.STAGE;
    env.CLIENT_DOMAIN = before.CLIENT_DOMAIN;
  }
};

/** Production's own client domain, as its admin is deployed with it. */
const production = { STAGE: "production", CLIENT_DOMAIN: "joingrasp.app" };

/** The readiness, as Platform reads it for staff. */
const readiness = async (): Promise<Readiness> =>
  await callServerFn(fetchReadiness);

/** Each check's status, by its id. */
const statuses = ({ checks }: Readiness): Record<string, string> =>
  Object.fromEntries(checks.map(({ id, status }) => [id, status]));

/** Check `id`'s words. */
const wordsOf = ({ checks }: Readiness, id: string): string =>
  checks.find((check) => check.id === id)?.words ?? "";

describe("Platform's Readiness", () => {
  useStoreSecrets({ deployer: token });
  // The database outlives each test: each starts with no release, as an
  // admin set up from nothing.
  beforeEach(async () => {
    await db.delete(releases);
  });

  // What Home and Platform say of it is in src/admin/platform.test.tsx.
  it("says what stops onboarding on an admin with nothing set up", async () => {
    const read = await withVars(production, readiness);

    expect({
      statuses: statuses(read),
      blocking: read.blocking,
      release: wordsOf(read, "release"),
    }).toStrictEqual({
      statuses: {
        stage: "ready",
        client_domain: "ready",
        release: "blocked",
        secrets: "ready",
        // No account of Grasp's on the fake: the token reaches nothing.
        deployer: "blocked",
        composio: "ready",
      },
      blocking: 2,
      release:
        "No release is imported yet. CI publishes a release for most merges to main, a few minutes after the merge, and it is imported at once; a merge main moves past before it's published goes out in the next release.",
    });
  });

  it("names a stage, domain or secret that's wrong, and where to fix each", async () => {
    await emptyStoreSecret(env.ROUTER_KEY, "ROUTER_KEY");

    const read = await withVars(
      { STAGE: "prod", CLIENT_DOMAIN: "elsewhere.test" },
      readiness
    );
    const staging = await withVars(
      { STAGE: "staging", CLIENT_DOMAIN: "joingrasp.app" },
      readiness
    );

    expect({
      stage: statuses(read).stage,
      stageWords: wordsOf(read, "stage"),
      domain: wordsOf(staging, "client_domain"),
      secrets: wordsOf(read, "secrets"),
    }).toStrictEqual({
      stage: "blocked",
      stageWords:
        "STAGE is unset or names no stage, so no operation runs anywhere. Set STAGE to staging or production in apps/deployer/wrangler.jsonc for this stage, then run Deploy platform.",
      domain:
        "CLIENT_DOMAIN is joingrasp.app, but staging serves organizations under staging.joingrasp.app. Set CLIENT_DOMAIN to staging.joingrasp.app in apps/deployer/wrangler.jsonc for this stage, then run Deploy platform.",
      secrets:
        "Secrets Store has no ROUTER_KEY, so provisioning stops at its first step. Add ROUTER_KEY to the stage's 1Password Environment, then run Deploy platform.",
    });
  });

  it("is ready once a release is imported and the deployer reaches the stage's namespace in Grasp's account", async () => {
    graspAccount(cloudflare);
    await placedRelease("feat(core): ready");

    const read = await withVars(production, readiness);

    expect({
      statuses: statuses(read),
      blocking: read.blocking,
      deployer: wordsOf(read, "deployer"),
    }).toMatchObject({
      statuses: {
        stage: "ready",
        client_domain: "ready",
        release: "ready",
        secrets: "ready",
        deployer: "ready",
      },
      blocking: 0,
      deployer: `The deployer's token reaches ${clientsNamespace("production")} in Grasp's account.`,
    });
  });

  it("blocks on a deployer token that can't reach the namespace", async () => {
    // The deployer isn't a member of Grasp's account.
    const account = cloudflare.addAccount(
      "Grasp",
      "someone@else.test",
      platformAccountId
    );
    account.namespaces.set(clientsNamespace("production"), new Map());
    await placedRelease("feat(core): unreachable");

    const read = await withVars(production, readiness);

    expect({
      deployer: statuses(read).deployer,
      deployerWords: wordsOf(read, "deployer").includes(
        "The deployer's token can't reach"
      ),
    }).toStrictEqual({ deployer: "blocked", deployerWords: true });
  });

  it("blames the deployer's token only for Cloudflare's refusal, not for a failure, a missing secret or a check that didn't finish", () => {
    const namespace = clientsNamespace("production");
    const said = (code: string): string =>
      deployerCheckFailure(namespace, code);

    expect({
      refused: said("cloudflare_403_10000"),
      limited: said("cloudflare_429"),
      failed: said("cloudflare_502"),
      secret: said("store_secret_missing: DEPLOYER_API_TOKEN"),
      unfinished: said("unexpected"),
    }).toStrictEqual({
      refused: `The deployer's token can't reach ${namespace} in Grasp's account (cloudflare_403_10000). Give the token Workers for Platforms edit on that account, or put the right one in the stage's 1Password Environment as DEPLOYER_API_TOKEN, then run Deploy platform.`,
      limited: `Cloudflare failed the check of ${namespace} for now (cloudflare_429). Reload the page to check again.`,
      failed: `Cloudflare failed the check of ${namespace} for now (cloudflare_502). Reload the page to check again.`,
      secret: `Secrets Store has no DEPLOYER_API_TOKEN, so ${namespace} wasn't checked: add it (Deploy platform copies the store's secrets from 1Password), then reload the page.`,
      unfinished: `The check of ${namespace} didn't finish (unexpected): it timed out or failed in the admin. Reload the page to check again; the admin Worker's logs say why if it keeps failing.`,
    });
  });

  it("names each permission a Composio connection needs that Composio refuses the key, what to give it and where, asking with the shared key alone", async () => {
    cloudflare.composio.refused = new Set(["session_configs"]);

    const read = await withVars(production, readiness);
    cloudflare.composio.refused = new Set();
    const ready = await withVars(production, readiness);

    expect({
      composio: statuses(read).composio,
      words: wordsOf(read, "composio"),
      asked: cloudflare.composio.paths.toSorted(),
      keys: [...new Set(cloudflare.composio.keys)],
      // An optional feature: onboarding isn't held by it.
      required: read.checks.find(({ id }) => id === "composio")?.required,
      ready: statuses(ready).composio,
    }).toStrictEqual({
      composio: "blocked",
      words:
        "Composio refuses this key Session management (403), so every Composio connection fails. In Composio's dashboard, give the project a default API key, or a scoped one with Auth configs, Connected accounts and Session management each Read and write, Session tool execution Write only, and Toolkits and Tools Read only; MCP (Legacy) isn't needed, put it in the stage's 1Password Environment as COMPOSIO_API_KEY, then run Deploy platform and redeploy the organizations, so their connect gets it.",
      asked: [
        "auth_configs?limit=1",
        "auth_configs?limit=1",
        "connected_accounts?limit=1",
        "connected_accounts?limit=1",
        "session_configs?limit=1",
        "session_configs?limit=1",
      ],
      keys: ["composio-key"],
      required: false,
      ready: "ready",
    });
  });

  it("reads only for staff", async () => {
    await expect(
      callServerFn(fetchReadiness, undefined, { email: null })
    ).rejects.toThrow("The server function answered 403");
  });
});
