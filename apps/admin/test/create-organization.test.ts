import { clientsNamespace } from "@grasp-os/shared/names";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { cloudflareApi } from "../../deployer/src/cloudflare/api.ts";
import {
  clientPlacements,
  clientProvisions,
  clients,
} from "../../deployer/src/db/schema.ts";
import { signInApps } from "../../deployer/src/deploy/context.ts";
import type { DeploySecrets } from "../../deployer/src/deploy/secrets.ts";
import {
  episodeOf,
  markNeedsAttention,
} from "../../deployer/src/hosting/attention.ts";
import {
  runClientProvision,
  provisionSteps,
} from "../../deployer/src/hosting/operation.ts";
import {
  cloudLines,
  provisioningProgress,
} from "../../deployer/src/hosting/progress.ts";
import { claimRun } from "../../deployer/src/runners.ts";
import {
  adminWorkflow,
  adminWorkflows,
} from "../../deployer/src/workflow-runs.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { db, onChannel, smoke, staff } from "../../deployer/test/hosting.ts";
import { ended, startsOf } from "../../deployer/test/runs.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import { detectSignInFn } from "../src/admin/create-functions.ts";
import { startClient } from "../src/admin/deployer-acts.ts";
import { checkClientIdFn } from "../src/admin/deployer-reads.ts";
import { mockCloudflare } from "./cloudflare.ts";
import { namespaceRelease } from "./namespace-release.ts";
import { graspAccount, ownId } from "./own-destination.ts";
import { callServerFn } from "./pages.ts";

// Creating an organization from its three fields (src/routes/new-organization.tsx):
// its web address checked as it is typed, how its people sign in found
// from its email domain, and creating it, which sets it up with nothing
// else asked of anyone. How it can fail, each tried below:
// - A web address taken, reserved or malformed let through.
// - Sign-in guessed wrong from a domain, or a lookup that fails taken for
//   an answer (DNS-over-HTTPS and Microsoft's sign-in service are outside
//   systems here, answered by stand-ins).
// - Creating it leaving anything for staff to do before it is live.
// - Its progress drifting from the steps that actually run.

const token = "test-deployer-token-create-org-91d2";
const cloudflare = mockCloudflare(token);
mockAccess();

const tenant = "4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

/** What the stand-ins for DNS and Microsoft answer, by domain. */
const mailHosts: Readonly<Record<string, string[]>> = {
  "acme.test": ["1 aspmx.l.google.com."],
  "contoso.test": ["0 contoso-test.mail.protection.outlook.com."],
  "plain.test": ["10 mx.plain.test."],
};

/** Answers DNS-over-HTTPS and Microsoft's OpenID configuration; the rest goes to the fake Cloudflare API. */
const standInsForLookups = () => {
  const earlier = vi.mocked(globalThis.fetch).getMockImplementation();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(new Request(input, init).url);
    if (url.host === "cloudflare-dns.com") {
      const name = url.searchParams.get("name") ?? "";
      if (name === "down.test") {
        return new Response("unavailable", { status: 503 });
      }
      return Response.json({
        Status: 0,
        Answer: (mailHosts[name] ?? []).map((data) => ({ type: 15, data })),
      });
    }
    if (url.host === "login.microsoftonline.com") {
      return url.pathname.startsWith("/contoso.test/")
        ? Response.json({
            issuer: `https://login.microsoftonline.com/${tenant}/v2.0`,
          })
        : new Response("not found", { status: 400 });
    }
    if (earlier === undefined) {
      throw new Error(`Unexpected request to ${url.href}`);
    }
    return await earlier(input, init);
  });
};

const secrets: DeploySecrets = {
  routerKey: "test-router-key",
  clientKey: "test-client-key",
  adminKey: "test-admin-key",
  shared: { connect: { COMPOSIO_API_KEY: "composio" } },
};

describe("creating an organization", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(() => {
    standInsForLookups();
    // A run that stops logs why.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("finds how a company signs in from its domain, and finds nothing rather than guess", async () => {
    // Loaded once before the calls at once: in the test pool a server
    // function's module loads lazily through Vite's module runner, a round
    // trip of the first request's own, which requests at once can't share
    // (workerd refuses another request's I/O). A built Worker has every
    // module bundled, so production loads nothing this way.
    await callServerFn(
      detectSignInFn,
      { domain: "plain.test" },
      { email: staff.email }
    );
    const found = await Promise.all(
      [
        "acme.test",
        "contoso.test",
        "plain.test",
        "down.test",
        "not a domain",
      ].map(
        async (domain) =>
          await callServerFn(detectSignInFn, { domain }, { email: staff.email })
      )
    );

    expect(found).toStrictEqual([
      { provider: "google", googleHostedDomain: "acme.test" },
      { provider: "microsoft", entraTenantId: tenant },
      { provider: null },
      { provider: null },
      { provider: null },
    ]);
  });

  it("checks its web address as it is typed: free, taken, reserved or malformed", async () => {
    graspAccount(cloudflare);
    await namespaceRelease();
    const taken = `taken-${crypto.randomUUID().slice(0, 6)}`;
    await callServerFn(
      startClient,
      {
        clientId: taken,
        name: "Taken",
        hosting: "on_prem",
        signIn: {
          domains: ["acme.test"],
          admins: ["ada@acme.test"],
          googleHostedDomain: "acme.test",
        },
      },
      { email: staff.email }
    );

    const answers = await Promise.all(
      [
        `free-${crypto.randomUUID().slice(0, 6)}`,
        taken,
        "admin",
        "Acme Inc",
      ].map(async (clientId) => {
        const { problem } = await callServerFn(
          checkClientIdFn,
          { clientId },
          { email: staff.email }
        );
        return problem;
      })
    );

    expect(answers).toStrictEqual([
      null,
      `${taken} is taken: choose another.`,
      "admin is reserved for Grasp itself: choose another.",
      "Use only lowercase letters, digits and dashes.",
    ]);
  });

  it("sets it up end to end from its three fields, with nothing else asked of staff, and its progress follows every step", async () => {
    const account = graspAccount(cloudflare);
    const manifest = await namespaceRelease();
    // On Stable, which a new organization follows.
    await onChannel(manifest.releaseId);
    const clientId = `acme-${crypto.randomUUID().slice(0, 8)}`;
    const signIn = await callServerFn(
      detectSignInFn,
      { domain: "acme.test" },
      { email: staff.email }
    );
    // In the tests' pool its attempt can't reach Cloudflare's dispatch
    // namespace: its first migration fails, so the attempt waits after
    // its resources and its restore point (none, as nothing ran on it
    // yet), and is ended there; its step then runs on, as the
    // attempt would, with the fake namespace's dispatcher.
    cloudflare.failNext(
      (call) => call.path.endsWith("/query"),
      "statement-failed"
    );
    using attempts = startsOf(adminWorkflows.provisionPlacedClient);

    const created = await callServerFn(
      startClient,
      {
        clientId,
        name: "Acme",
        signIn: {
          domains: ["acme.test"],
          admins: ["ada@acme.test"],
          ...(signIn.provider === "google"
            ? { googleHostedDomain: signIn.googleHostedDomain }
            : {}),
        },
      },
      { email: staff.email }
    );
    const attemptId = attempts.started.at(-1) ?? "";
    const midway = await provisioningProgress(env, clientId);
    await vi.waitFor(async () => {
      const operation = await db
        .select({ step: clientProvisions.step })
        .from(clientProvisions)
        .where(eq(clientProvisions.clientId, clientId))
        .get();
      if (operation?.step !== "snapshot") {
        throw new Error("Its attempt hasn't made its resources yet");
      }
    });
    const attempt = await adminWorkflow(
      env,
      adminWorkflows.provisionPlacedClient
    ).get(attemptId);
    await attempt.terminate();
    // Ended before the step runs on: nothing of it is left going after.
    await ended(adminWorkflows.provisionPlacedClient, attemptId);
    const runId = await claimRun(
      db,
      "system",
      clientId,
      attemptId,
      { action: "client.provision_placed", clientId },
      { kind: "provision_placed", runId: `${clientId}-p2` }
    );
    await runClientProvision(
      {
        api: cloudflareApi({ token, retryDelayMs: 0 }),
        db,
        store: env.RELEASES,
        secrets,
        router: {
          hosts: env.ROUTER_HOSTS,
          domain: "grasp.test",
          smoke,
          namespace: clientsNamespace("production"),
          dispatcher: cloudflare.dispatcher(
            account.id,
            clientsNamespace("production")
          ),
        },
        observe: { retryDelayMs: 0 },
        signInApps: signInApps(env),
      },
      { clientId, runId: runId ?? "" }
    );
    const ready = await provisioningProgress(env, clientId);
    const operation = await db
      .select({ releaseId: clientProvisions.releaseId })
      .from(clientProvisions)
      .where(eq(clientProvisions.clientId, clientId))
      .get();

    expect({
      created: created.refused,
      placed: await db
        .select({ destinationId: clientPlacements.destinationId })
        .from(clientPlacements)
        .where(eq(clientPlacements.clientId, clientId))
        .get(),
      release: operation?.releaseId,
      midway: midway?.lines.map(({ id }) => id),
      ready: {
        state: ready?.state,
        hostname: ready?.hostname,
        admins: ready?.admins,
        lines: ready?.lines.map(({ label, state }) => [label, state]),
      },
    }).toStrictEqual({
      created: null,
      placed: { destinationId: ownId },
      release: manifest.releaseId,
      midway: [
        "reserve",
        "storage",
        "install",
        "reachable",
        "publish",
        "admins",
      ],
      ready: {
        state: "ready",
        hostname: `${clientId}.grasp.test`,
        admins: ["ada@acme.test"],
        lines: [
          [`Reserving ${clientId}.grasp.test`, "done"],
          ["Creating its databases and file storage", "done"],
          [
            "Installing Grasp and setting up sign-in with Google Workspace",
            "done",
          ],
          [
            `Making sure ${clientId}.grasp.test is reachable and everything answers`,
            "done",
          ],
          [`Publishing ${clientId}.grasp.test`, "done"],
          ["Inviting admins", "done"],
        ],
      },
    });
  });

  it("shows an on-premises organization the steps of its own install, waiting for GRA-1291", async () => {
    const clientId = `own-${crypto.randomUUID().slice(0, 8)}`;
    await callServerFn(
      startClient,
      {
        clientId,
        name: "Own Servers",
        hosting: "on_prem",
        signIn: {
          domains: ["contoso.test"],
          admins: ["ada@contoso.test"],
          entraTenantId: tenant,
        },
      },
      { email: staff.email }
    );

    const progress = await provisioningProgress(env, clientId);

    expect({
      state: progress?.state,
      notice: progress?.notice,
      lines: progress?.lines.map(({ label, state }) => [label, state]),
    }).toStrictEqual({
      state: "waiting",
      notice:
        "On-prem setup arrives with GRA-1291: its install will pair, connect and report here by itself.",
      lines: [
        ["Create pairing credential", "waiting"],
        ["Waiting for your install to connect", "waiting"],
        ["First heartbeat received", "waiting"],
        ["Up to date on the newest release", "waiting"],
      ],
    });
  });
});

/** A Grasp Cloud client with an operation at its resources step, as `status` leaves it. */
const recorded = async (
  status: "running" | "done",
  clientStatus: "provisioning" | "offboarded" = "provisioning"
): Promise<string> => {
  const manifest = await namespaceRelease();
  const clientId = `acme-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();
  await db.insert(clients).values({
    id: clientId,
    name: clientId,
    status: clientStatus,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(clientProvisions).values({
    id: crypto.randomUUID(),
    clientId,
    releaseId: manifest.releaseId,
    status,
    step: status === "done" ? "route" : "resources",
    startedBy: staff.email,
    createdAt: now,
    updatedAt: now,
  });
  return clientId;
};

/** The first line of `progress` not done yet: where it stands now. */
const currentState = (
  progress: Awaited<ReturnType<typeof provisioningProgress>>
) => progress?.lines.find(({ state }) => state !== "done")?.state;

describe("an organization's progress, read from its records", () => {
  useStoreSecrets({ deployer: token });

  it("reads an operation left running by a run that's gone as failed where it stopped, never as tried again, and as needing a person once Grasp gives up", async () => {
    const clientId = await recorded("running");

    const tried = await provisioningProgress(env, clientId);
    await markNeedsAttention(db, clientId, await episodeOf(db, clientId), {
      reason: "stuck",
      code: "run_gone",
    });
    const givenUp = await provisioningProgress(env, clientId);

    expect({
      tried: [tried?.state, currentState(tried)],
      givenUp: [givenUp?.state, currentState(givenUp)],
    }).toStrictEqual({
      tried: ["needs_attention", "failed"],
      givenUp: ["needs_attention", "needs_attention"],
    });
  });

  it("shows no setting up for an offboarded organization, never ready to open", async () => {
    const clientId = await recorded("done", "offboarded");

    await expect(provisioningProgress(env, clientId)).resolves.toBeNull();
  });
});

describe("an organization's progress", () => {
  it("has every step of the operation in exactly one line, in order", () => {
    expect(cloudLines.flatMap(({ steps }) => steps)).toStrictEqual([
      ...provisionSteps,
    ]);
  });
});
