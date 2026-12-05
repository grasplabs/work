import { MissingStoreSecretError } from "@grasp-os/shared/deployer/secrets-store";
import { operationErrorWords } from "@grasp-os/shared/deployer/stop-words";
import { NonRetryableError } from "@grasp-os/workerflow/errors";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";

import { CloudflareApiError } from "../src/cloudflare/api.ts";
import { auditEvents, clients } from "../src/db/schema.ts";
import { DeployError } from "../src/deploy/errors.ts";
import { recordUnstarted } from "../src/hosting/operation.ts";
import { provisioningProgress } from "../src/hosting/progress.ts";
import { provisionPlacedClient } from "../src/hosting/workflow.ts";
import { getProvisioning } from "../src/provision/queries.ts";
import { takeAttempt } from "../src/runners.ts";
import { adminWorkflows } from "../src/workflow-runs.ts";
import { asStepError, endedEarlier } from "../src/workflow-steps.ts";
import {
  token,
  cloudflare,
  importRelease,
  setUp,
  operationOf,
  readMigrations,
  provisioned,
  once,
  heldAfter,
  attemptEnded,
} from "./client-provision-harness.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { graspAccount } from "./grasp-account.ts";
import { db, destination, placedClient, staff } from "./hosting.ts";
import {
  deliverAlarm,
  ended,
  holdBatchOf,
  holdFirstBatchOf,
  hurry,
  journalOf,
  startsOf,
  timeOutAttempt,
} from "./runs.ts";
import type { LostWrite } from "./runs.ts";
import {
  emptyStoreSecret,
  setStoreSecret,
  useStoreSecrets,
} from "./secrets-store.ts";

// Here: the operation run as a workflow, its attempts stopping, dying or
// timing out; the rest in the other client-provision-*.test.ts files.

mockCloudflareApi(token, cloudflare);

describe("provisioning a placed client", () => {
  useStoreSecrets({ deployer: token });

  it("runs as a workflow, and starting it again resumes the one operation", async () => {
    const manifest = await importRelease();
    const account = graspAccount(cloudflare);
    const destinationId = await destination({ accountId: account.id });
    const { clientId } = await placedClient(destinationId);
    using attempts = startsOf(adminWorkflows.provisionPlacedClient);
    // The first attempt is refused connect's upload, and stops.
    cloudflare.failNext(
      (call) => call.method === "PUT" && call.path.endsWith("-connect"),
      400
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await provisionPlacedClient(env, staff, clientId, manifest.releaseId);
    await attemptEnded(attempts.started[0], "errored");
    errors.mockRestore();
    await expect(operationOf(clientId)).resolves.toMatchObject({
      status: "failed",
      step: "migrations",
      error: "cloudflare_400_10000",
    });

    // Started again, a new attempt resumes it.
    await provisionPlacedClient(env, staff, clientId, manifest.releaseId);
    await attemptEnded(attempts.started[1], "complete");
    await expect(provisioned(account, clientId)).resolves.toMatchObject(
      once(clientId)
    );
  });

  it("tries its step again only past Cloudflare's five-minute block when a 429 refused it, as applying does, then provisions", async () => {
    const manifest = await importRelease();
    const account = graspAccount(cloudflare);
    const destinationId = await destination({ accountId: account.id });
    const { clientId } = await placedClient(destinationId);
    // Connect's upload is refused: the deployer token is blocked.
    cloudflare.failNext(
      (call) => call.method === "PUT" && call.path.endsWith("-connect"),
      { retryAfter: "300" }
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const runId = await provisionPlacedClient(
        env,
        staff,
        clientId,
        manifest.releaseId
      );
      const waits = await vi.waitFor(
        async () => {
          const { attempts } = await journalOf(
            adminWorkflows.provisionPlacedClient,
            runId
          );
          const refused = attempts.filter(
            ({ error }) => error?.includes("cloudflare_429") === true
          );
          if (refused.length === 0) {
            throw new Error(`Run ${runId} hasn't met the block yet`);
          }
          return refused.map(({ retry_at: retryAt, ended_at: endedAt }) =>
            retryAt === null || endedAt === null ? null : retryAt - endedAt
          );
        },
        { timeout: 20_000, interval: 50 }
      );
      const status = await vi.waitFor(
        async () => {
          await hurry(adminWorkflows.provisionPlacedClient, runId);
          const run = await ended(
            adminWorkflows.provisionPlacedClient,
            runId,
            200
          );
          return run.status;
        },
        { timeout: 20_000, interval: 50 }
      );
      const operation = await operationOf(clientId);

      expect({
        waits,
        status,
        operation: operation?.status,
      }).toStrictEqual({
        // Past the block, from when the attempt failed: not 1 minute.
        waits: [300_000],
        status: "complete",
        operation: "done",
      });
    } finally {
      errors.mockRestore();
    }
  });

  it("records why an attempt stopped before its operation could run, a secret missing from Secrets Store by name, for Setup to say, and resumes once it's back", async () => {
    const manifest = await importRelease();
    const account = graspAccount(cloudflare);
    const destinationId = await destination({ accountId: account.id });
    const { clientId } = await placedClient(destinationId);
    using attempts = startsOf(adminWorkflows.provisionPlacedClient);
    await emptyStoreSecret(env.DEPLOYER_API_TOKEN, "DEPLOYER_API_TOKEN");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await provisionPlacedClient(env, staff, clientId, manifest.releaseId);
    await attemptEnded(attempts.started[0], "errored");
    errors.mockRestore();

    const code = "store_secret_missing: DEPLOYER_API_TOKEN";
    const view = await getProvisioning(env, clientId);
    const failed = await db
      .select({ detail: auditEvents.detail })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.clientId, clientId),
          eq(auditEvents.action, "provision.fail")
        )
      );
    expect({
      operation: await operationOf(clientId),
      stopped: view?.stopped,
      phase: view?.phase,
      audited: failed.map(({ detail }): unknown => JSON.parse(detail ?? "{}")),
      calls: account.d1.length,
    }).toMatchObject({
      operation: { status: "failed", step: null, error: code },
      stopped: { step: "validated", error: code },
      phase: "failed",
      audited: [{ step: "validated", error: code }],
      calls: 0,
    });
    expect(operationErrorWords(code)).toContain(
      "Secrets Store has no DEPLOYER_API_TOKEN"
    );

    // Back in the store, a new attempt resumes it.
    await setStoreSecret(env.DEPLOYER_API_TOKEN, "DEPLOYER_API_TOKEN", token);
    await provisionPlacedClient(env, staff, clientId, manifest.releaseId);
    await attemptEnded(attempts.started[1], "complete");
    await expect(operationOf(clientId)).resolves.toMatchObject({
      status: "done",
      error: null,
    });
  });

  it("records a failure before the operation ran as that attempt alone: an old attempt's never lands over the retry that took the client over", async () => {
    const manifest = await importRelease();
    const { clientId, held } = await setUp(manifest);
    const attemptKey = `${held.runId}-provision`;
    const old = { ...held, attempt: 1, attemptKey };
    const retry = { ...held, attempt: 2, attemptKey };
    await takeAttempt(db, old);
    // The old attempt timed out, and its retry took the client.
    await takeAttempt(db, retry);
    const code = "store_secret_missing: ROUTER_KEY";

    await recordUnstarted(db, old, code);
    const afterOld = await operationOf(clientId);
    await recordUnstarted(db, retry, code);
    const afterRetry = await operationOf(clientId);
    const failed = await db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.clientId, clientId),
          eq(auditEvents.action, "provision.fail")
        )
      );

    expect({
      afterOld: [afterOld?.status, afterOld?.error],
      afterRetry: [afterRetry?.status, afterRetry?.error],
      audited: failed.length,
    }).toStrictEqual({
      afterOld: ["running", null],
      afterRetry: ["failed", code],
      audited: 1,
    });
  });

  it("migrates a client once when its attempt times out mid-migration and its retry runs, saying on Setup that the lost attempt stopped", async () => {
    const manifest = await importRelease();
    const account = graspAccount(cloudflare);
    const destinationId = await destination({ accountId: account.id });
    const { clientId } = await placedClient(destinationId);
    using attempts = startsOf(adminWorkflows.provisionPlacedClient);
    // Each attempt is held once it read which migrations a database still
    // needs: the first times out there, and its retry starts.
    const first = heldAfter(readMigrations);
    const retry = heldAfter(readMigrations);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    // Both released however the checks go: a held caller left behind
    // would block the run's object for the rest of the file.
    try {
      await provisionPlacedClient(env, staff, clientId, manifest.releaseId);
      const [timingOut] = attempts.started;
      if (timingOut === undefined) {
        throw new Error("No attempt was started");
      }
      await first.read();
      const { retried } = await timeOutAttempt(
        adminWorkflows.provisionPlacedClient,
        timingOut
      );
      await retry.read();
      const whileRetrying = await provisioningProgress(env, clientId);
      // Both read the same migrations as still needed. The one that timed
      // out goes on first, while its retry still holds the client.
      first.release();
      await vi.waitFor(() => {
        const stopped = errors.mock.calls.some((logged) =>
          JSON.stringify(logged).includes("runner_replaced")
        );
        if (!stopped) {
          throw new Error("The attempt that timed out hasn't stopped yet");
        }
      });
      retry.release();
      await retried;
      await attemptEnded(timingOut, "complete");

      const applies = cloudflare.calls.filter(
        (call) =>
          call.path.endsWith("/query") &&
          JSON.stringify(call.body).includes("INSERT INTO d1_migrations")
      );
      expect({
        applies: applies.length,
        provisioned: await provisioned(account, clientId),
        // What Setup says while it's tried again: where the lost one stopped.
        noticeSaysStopped: whileRetrying?.notice?.startsWith(
          "It stopped without saying why, most often because it ran out of time or memory."
        ),
      }).toMatchObject({
        applies: 2,
        provisioned: once(clientId),
        noticeSaysStopped: true,
      });
    } finally {
      first.release();
      retry.release();
      errors.mockRestore();
    }
  });

  it("reports a provision done when its attempt loses the step's result after the operation completed", async () => {
    const manifest = await importRelease();
    const account = graspAccount(cloudflare);
    const destinationId = await destination({ accountId: account.id });
    const { clientId } = await placedClient(destinationId);
    let held: LostWrite | undefined;
    // Held once the operation is done: its last write, which also gave the
    // client's claim back.
    using attempts = startsOf(
      adminWorkflows.provisionPlacedClient,
      async (stub) => {
        held = await holdBatchOf(stub, async (database) => {
          const status = await database
            .prepare("SELECT status FROM client_provisions WHERE client_id = ?")
            .bind(clientId)
            .first<string>("status");
          return status === "done";
        });
      }
    );
    try {
      await provisionPlacedClient(env, staff, clientId, manifest.releaseId);
      const [finished] = attempts.started;
      if (finished === undefined || held === undefined) {
        throw new Error("No attempt was started");
      }
      await held.committed;
      // The activation is lost before the step's result is kept: the step
      // runs again, finds the operation done, and the run succeeds.
      await deliverAlarm(adminWorkflows.provisionPlacedClient, finished);
      await attemptEnded(finished, "complete");

      await expect(provisioned(account, clientId)).resolves.toMatchObject(
        once(clientId)
      );
    } finally {
      held?.lose();
    }
  });

  it("stops at once, running nothing again, when its attempt loses the step's end after the operation failed for good", async () => {
    const manifest = await importRelease();
    const account = graspAccount(cloudflare);
    const destinationId = await destination({ accountId: account.id });
    const { clientId } = await placedClient(destinationId);
    // A company that starts closed, on a core that starts open: its probe
    // refuses it, which no retry fixes.
    await db
      .update(clients)
      .set({ closedFrom: new Date() })
      .where(eq(clients.id, clientId));
    cloudflare.coreOf(clientId).coreProbe = { beforeStartingClosed: true };
    let held: LostWrite | undefined;
    // Held once the operation records it failed.
    using attempts = startsOf(
      adminWorkflows.provisionPlacedClient,
      async (stub) => {
        held = await holdBatchOf(stub, async (database) => {
          const status = await database
            .prepare("SELECT status FROM client_provisions WHERE client_id = ?")
            .bind(clientId)
            .first<string>("status");
          return status === "failed";
        });
      }
    );
    try {
      await provisionPlacedClient(env, staff, clientId, manifest.releaseId);
      const [lostOne] = attempts.started;
      if (lostOne === undefined || held === undefined) {
        throw new Error("No attempt was started");
      }
      await held.committed;
      const before = cloudflare.calls.length;
      // The activation is lost before the step's end is kept, as when a
      // deploy resets the run's object: the step runs again.
      await deliverAlarm(adminWorkflows.provisionPlacedClient, lostOne);
      await attemptEnded(lostOne, "errored");

      const journal = await journalOf(
        adminWorkflows.provisionPlacedClient,
        lostOne
      );
      expect({
        provision: journal.steps.map(({ name, state, attempt: tried }) => ({
          name,
          state,
          tried,
        })),
        calls: cloudflare.calls.length - before,
        operation: await operationOf(clientId),
      }).toMatchObject({
        provision: [{ name: "provision", state: "failed", tried: 2 }],
        calls: 0,
        operation: { status: "failed", error: "probe_starts_open" },
      });
    } finally {
      held?.lose();
    }
  });

  it("provisions a client once when its attempt loses its step's result after the step's first write", async () => {
    const manifest = await importRelease();
    const account = graspAccount(cloudflare);
    const destinationId = await destination({ accountId: account.id });
    const { clientId } = await placedClient(destinationId);
    let held: LostWrite | undefined;
    using attempts = startsOf(
      adminWorkflows.provisionPlacedClient,
      async (stub) => {
        held = await holdFirstBatchOf(stub);
      }
    );

    try {
      await provisionPlacedClient(env, staff, clientId, manifest.releaseId);
      const [lostOne] = attempts.started;
      if (lostOne === undefined || held === undefined) {
        throw new Error("No attempt was started");
      }
      // The step wrote, and its activation is lost before it hears back: a
      // duplicate delivery takes the attempt over, and the step runs again,
      // resuming the operation.
      await held.committed;
      await deliverAlarm(adminWorkflows.provisionPlacedClient, lostOne);
      await attemptEnded(lostOne, "complete");

      const journal = await journalOf(
        adminWorkflows.provisionPlacedClient,
        lostOne
      );
      expect({
        provision: journal.steps.map(({ name, state, attempt: tried }) => ({
          name,
          state,
          tried,
        })),
        provisioned: await provisioned(account, clientId),
      }).toMatchObject({
        provision: [{ name: "provision", state: "succeeded", tried: 2 }],
        provisioned: once(clientId),
      });
    } finally {
      held?.lose();
    }
  });

  // Its later releases and rollbacks (spec 40.3, 40.4): the same
  // operation, run again for the release, onto the same stable scripts
  // and the client's own resources. How they can fail, each tried below:
  // - a release of a client not live yet, or over an operation still
  //   running another release, or two at once;
  // - a script taken back past a Durable Object migration it ran, by a
  //   rollback or a release to an older one, refused before any upload;
  // - a rollback with nothing before to go back to;
  // - a release that stops part way, resumed: nothing made twice, and its
  //   hostname not moved until it passes its probe.
});

/** `endedEarlier` of an operation `status` by run `runId` with `error`, for run-1's try. */
const endedAs = (status: string, error: string | null, runId = "run-1") =>
  endedEarlier({ status, error, runId }, "run-1");

/** What `endedEarlier` stops run-1's try with, for an operation failed with `code`; null when it goes on. */
const stoppedWith = (code: string): string | null => {
  try {
    endedAs("failed", code);
    return null;
  } catch (error) {
    return error instanceof NonRetryableError ? error.message : "other";
  }
};

describe("a try that finds its operation ended by an earlier try of its run", () => {
  it("succeeds at once when it's done, stops again on a code that stops a run, and goes on otherwise, never on another run's", () => {
    expect({
      done: endedAs("done", null),
      running: endedAs("running", null),
      passing: endedAs("failed", "smoke_check_failed"),
      unexpected: endedAs("failed", "unexpected"),
      anotherRun: endedAs("failed", "probe_starts_open", "run-0"),
      forGood: stoppedWith("probe_starts_open"),
      inventory: stoppedWith("resource_conflict"),
      none: endedEarlier(undefined, "run-1"),
    }).toStrictEqual({
      done: true,
      running: false,
      passing: false,
      unexpected: false,
      anotherRun: false,
      forGood: "probe_starts_open",
      inventory: "resource_conflict",
      none: false,
    });
  });
});

/** Cloudflare answering a call with `status`, and `code` when given, with words never carried on. */
const answered = (status: number, code?: number) =>
  new CloudflareApiError(
    "PUT",
    "/workers/scripts/x",
    status,
    code === undefined ? [] : [{ code, message: "a body never carried" }]
  );

/** How a step fails with `error`: tried again, or stopped at once, and what it carries. */
const stepFailure = (error: unknown): string => {
  const failure = asStepError(error);
  return `${failure instanceof NonRetryableError ? "stops" : "retries"} ${failure.message}`;
};

describe("how a step fails with an error", () => {
  it("tries again what passes and stops at once on what a person or a release must fix, by the one rule", () => {
    expect([
      stepFailure(answered(0)),
      stepFailure(answered(429)),
      stepFailure(answered(503, 10_013)),
      stepFailure(answered(403, 10_000)),
      stepFailure(new DeployError("smoke_check_failed", "still starting")),
      stepFailure(new DeployError("startup_cpu_exceeded", "over its limit")),
      stepFailure(new DeployError("hostname_taken", "another client's")),
      stepFailure(new MissingStoreSecretError("CLIENT_KEY")),
      stepFailure(
        new Error("Failed query", {
          cause: new Error("D1 DB is overloaded. Too many resources consumed"),
        })
      ),
      stepFailure(
        new Error("Failed query", {
          cause: new Error("D1_ERROR: D1 DB is overloaded. Requests queued"),
        })
      ),
      stepFailure(new Error("a note quoting D1 DB is overloaded")),
      stepFailure(new Error("our own words")),
      stepFailure(new TypeError("a parse error quoting what it read")),
    ]).toStrictEqual([
      "retries cloudflare_0",
      "retries cloudflare_429",
      "retries cloudflare_503_10013",
      "stops cloudflare_403_10000",
      "retries smoke_check_failed: still starting",
      "retries startup_cpu_exceeded: over its limit",
      "stops hostname_taken: another client's",
      "stops store_secret_missing: CLIENT_KEY is missing from Secrets Store",
      "retries d1_overloaded",
      "retries d1_overloaded",
      "retries a note quoting D1 DB is overloaded",
      "retries our own words",
      "retries unexpected: TypeError",
    ]);
  });
});
