import type { ProviderTrouble } from "@grasp-os/shared/ai-providers";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { wakeAiWaits } from "../src/workflows/ai-waits.ts";
import { modelCallsIn } from "../src/workflows/run-object.ts";
import { mockIdp } from "./idp.ts";
import {
  askedModel,
  askingWorkflow,
  askTask,
  endedRun,
  endLiveResourceRuns,
  jsonWorkflowAppsOf,
  runFor,
  runOnce,
  settles,
  startedBy,
} from "./json-workflow-apps.ts";
import type { Person } from "./json-workflow-apps.ts";
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { withQuotas } from "./quota-limits.ts";
import { runObject } from "./runs.ts";

// A JSON workflow's model call when the organization's own AI provider
// fails it: it refuses the key (401/403), it isn't answering (5xx, an
// outage), or it is limiting requests (429, a rate or spending limit). A
// call bound to its model never falls back to another, so the run must
// neither fail nor spend its tries on a provider that may come back. The
// ways it can fail come first: it waits for good, unseen; it waits on
// after the key is replaced, for someone to restart it; it keeps showing
// the wait once its call failed for another reason; it waits past any
// deadline; it spends none of the run's model calls on its tries; its hold
// runs out on the run's clock. The provider behind connect is the outside system
// (test/model-provider.ts); the rest is real, down to the engine's durable
// waits and wakes.
//
// A run held while the key is refused and going on once an admin replaces
// it, and one held through an outage going on by itself, are
// workflow-calls' "waits while the provider refuses the key…" and "waits
// while the provider fails its call with a 5xx…".

const idp = mockIdp();
const { signedIn } = jsonWorkflowAppsOf(idp);

/** What the provider answers while it fails, by what it shows. */
const failures: Readonly<Record<ProviderTrouble, ProviderReply>> = {
  refused: {
    status: 401,
    body: {
      type: "error",
      error: { type: "authentication_error", message: "invalid api key" },
    },
  },
  not_answering: { status: 503, errorType: "overloaded_error" },
  // An account at its spending limit: never waited out as a rate limit,
  // which the gateway retries within the attempt when its wait fits.
  limiting: {
    status: 429,
    body: {
      error: {
        type: "insufficient_quota",
        code: "insufficient_quota",
        message: "You exceeded your current quota.",
      },
    },
  },
};

/** The call's answer, once calls work. */
const line: ProviderReply = {
  text: '{ "line": "Hello Ada" }',
  inputTokens: 10,
  outputTokens: 5,
};

/**
 * A workflow of a builder's that asks its model, running `tasks` and
 * ending with `status` if given; the provider failing as `shows` says
 * until `provider.working`, then answering `answer`, counting what it was
 * asked.
 */
const heldWorkflow = async (
  provider: { working: boolean; asked: number },
  shows: ProviderTrouble,
  {
    tasks,
    status,
    answer = line,
  }: { tasks?: unknown[]; status?: unknown; answer?: ProviderReply } = {}
) => {
  const admin = await signedIn("admin");
  const builder = await signedIn("builder");
  const fake = await answeringProvider(
    () => {
      provider.asked += 1;
      return provider.working ? answer : failures[shows];
    },
    { models: [askedModel] }
  );
  const { id } = await askingWorkflow(
    admin,
    builder,
    tasks,
    askedModel,
    status
  );
  return { admin, builder, fake, id };
};

/** What run `runId` of workflow `id` says it waits for, once it waits for its AI provider. */
const waitingFor = async (by: Person, id: string, runId: string) => {
  const run = await runOnce(
    by,
    id,
    runId,
    ({ aiProvider }) => aiProvider !== undefined
  );
  return {
    status: run.status,
    provider: run.aiProvider?.provider,
    trouble: run.aiProvider?.trouble,
  };
};

/** Sets the deployment's `name` to `value` for `run`, then back. */
const withEnv = async <T>(
  name: "WORKFLOW_OFF_WAIT_MS" | "WORKFLOW_AI_KEY_HOLD_MS",
  value: string,
  run: () => Promise<T>
): Promise<T> => {
  const before = env[name];
  env[name] = value;
  try {
    return await run();
  } finally {
    env[name] = before;
  }
};

/**
 * Moves run `runId`'s clock `ms` on, as an App's test moves its run's
 * (workerflow's `advanceClock`, which refuses any other run): the offset
 * workerflow's run-time.ts keeps in the run's object.
 */
const movedOn = async (runId: string, ms: number): Promise<void> => {
  await runInDurableObject(runObject(runId), (_object, state) => {
    state.storage.kv.put("workerflow_clock_offset_ms", ms);
  });
};

describe(
  "a JSON workflow's model call when the organization's AI provider fails it",
  { timeout: 90_000 },
  () => {
    afterEach(endLiveResourceRuns);

    it("stops showing the run as waiting once its call, made again after the wait, fails and the workflow takes the failure", async () => {
      // Timed tries a minute apart: only the replacement's wake can resume
      // the run within the test.
      const result = await withEnv(
        "WORKFLOW_OFF_WAIT_MS",
        "59000",
        async () => {
          const provider = { working: false, asked: 0 };
          // Made again, the call answers, but nothing its schema takes: it
          // fails for good, and the workflow takes the failure and rests.
          const { admin, builder, fake, id } = await heldWorkflow(
            provider,
            "refused",
            {
              answer: {
                text: "No line here.",
                inputTokens: 10,
                outputTokens: 5,
              },
              tasks: [
                {
                  id: "guard",
                  type: "try",
                  try: [askTask],
                  catch: { do: [{ id: "rest", type: "wait", for: "1 day" }] },
                },
              ],
              status: "rested",
            }
          );
          const runId = await startedBy(builder, id);
          const held = await waitingFor(builder, id, runId);
          provider.working = true;
          await admin.api.aiProviders.add({
            provider: "mistral",
            key: fake.key,
          });
          // Once the call took its failure, the run rests, still under way.
          await vi.waitFor(() => {
            expect(provider.asked).toBeGreaterThanOrEqual(2);
          }, settles);
          const after = await runOnce(
            builder,
            id,
            runId,
            ({ aiProvider }) => aiProvider === undefined
          );
          await builder.api.workflowResources.terminateRun(id, runId);
          return { held, after };
        }
      );

      expect({
        held: result.held,
        status: result.after.status,
        waitingFor: result.after.aiProvider,
      }).toStrictEqual({
        held: { status: "running", provider: "mistral", trouble: "refused" },
        // Resting, as its workflow said: not waiting for the provider.
        status: "running",
        waitingFor: undefined,
      });
    });

    it("wakes every held run once a key is replaced, however many, reading them a page at a time", async () => {
      const result = await withEnv(
        "WORKFLOW_OFF_WAIT_MS",
        "59000",
        async () => {
          const provider = { working: false, asked: 0 };
          const { builder, id } = await heldWorkflow(provider, "refused");
          const runs = [
            await startedBy(builder, id),
            await startedBy(builder, id),
            await startedBy(builder, id),
          ];
          for (const runId of runs) {
            // oxlint-disable-next-line no-await-in-loop -- one at a time
            await waitingFor(builder, id, runId);
          }
          provider.working = true;
          // Two held runs a page: three of them take two pages.
          await wakeAiWaits(env, 2);
          const ended = [];
          for (const runId of runs) {
            // oxlint-disable-next-line no-await-in-loop -- one at a time
            ended.push(await endedRun(builder, id, runId));
          }
          return ended.map(({ status }) => status);
        }
      );

      expect(result).toStrictEqual(["completed", "completed", "completed"]);
    });

    it("holds the run while the provider limits requests, and completes by itself once it answers again, each try a request of its own", async () => {
      const provider = { working: false, asked: 0 };
      const { admin, builder, id } = await heldWorkflow(provider, "limiting");
      const runId = await startedBy(builder, id);
      const held = await waitingFor(builder, id, runId);
      // Requests sent while it was held: one per try, never sent again
      // within a try.
      await vi.waitFor(() => {
        expect(provider.asked).toBeGreaterThanOrEqual(2);
      }, settles);
      const { providers } = await admin.api.aiProviders.list();
      // The limit lifts: nobody touches Grasp.
      provider.working = true;
      const run = await endedRun(builder, id, runId);

      expect({
        held,
        shows: providers.find(({ provider: name }) => name === "mistral")
          ?.status?.failingClass,
        done: { status: run.status, output: run.result },
      }).toStrictEqual({
        held: { status: "running", provider: "mistral", trouble: "limiting" },
        shows: "limiting",
        done: { status: "completed", output: { status: "Hello Ada" } },
      });
    });

    it("spends none of the run's model calls on the tries it waited, the provider refusing the key unbilled, and completes once it answers", async () => {
      const result = await withEnv(
        "WORKFLOW_OFF_WAIT_MS",
        "50",
        async () =>
          await withQuotas({ lineageModelRequests: 2 }, async () => {
            // Refused for five rounds, then answering: past the run's two
            // model calls, had its tries spent them.
            const provider = {
              asked: 0,
              get working() {
                return this.asked > 5;
              },
            };
            const { builder, id } = await heldWorkflow(provider, "refused");
            const runId = await startedBy(builder, id);
            const run = await endedRun(builder, id, runId);
            const modelCalls = await runInDurableObject(
              runObject(runId),
              (_object, state) => modelCallsIn(state.storage.sql).count()
            );
            return { status: run.status, asked: provider.asked, modelCalls };
          })
      );

      expect(result).toStrictEqual({
        status: "completed",
        asked: 6,
        modelCalls: 1,
      });
    });

    it("fails the run once its clock moved past the hold, as a test's run's clock moves", async () => {
      const run = await withEnv(
        "WORKFLOW_AI_KEY_HOLD_MS",
        "600000",
        async () => {
          const { builder, id } = await heldWorkflow(
            { working: false, asked: 0 },
            "refused"
          );
          const runId = await startedBy(builder, id);
          await waitingFor(builder, id, runId);
          // Past the ten minutes' hold on the run's clock, a moment on the
          // wall's; within the most a model call's timeout may be (models.ts),
          // which its attempt's deadline, moved on with it, sets.
          await movedOn(runId, 12 * 60_000);
          await endedRun(builder, id, runId);
          return await runFor(builder, id, runId);
        }
      );

      expect({ status: run.status, code: run.error?.code }).toStrictEqual({
        status: "failed",
        code: "model.provider_key_failed",
      });
    });

    it.each([
      ["refused", "model.provider_key_failed"],
      ["not_answering", "model.provider_unavailable"],
      ["limiting", "model.rate_limited"],
    ] as const)(
      "fails the run once it waited as long as a call may, with what the provider showed (%s)",
      async (shows, code) => {
        const run = await withEnv(
          "WORKFLOW_AI_KEY_HOLD_MS",
          "1500",
          async () => {
            const { builder, id } = await heldWorkflow(
              { working: false, asked: 0 },
              shows
            );
            const runId = await startedBy(builder, id);
            await endedRun(builder, id, runId);
            return await runFor(builder, id, runId);
          }
        );

        expect({
          status: run.status,
          code: run.error?.code,
          waitingFor: run.aiProvider,
        }).toStrictEqual({ status: "failed", code, waitingFor: undefined });
      }
    );
  }
);
