import type { ModelRequest } from "@grasp-os/brain/contract";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import type { Acting } from "../src/auth/identity.ts";
import { memberOf } from "../src/auth/identity.ts";
import { alarmHostOf, eraseSource, workBrain } from "../src/brain/index.ts";
import { producersOf, relayHandOvers } from "../src/brain/source-producers.ts";
import { drainAuditOutboxes } from "../src/clock/audit-drains.ts";
import { skillDeletions } from "../src/db/core/schema.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { proposalRunsFor } from "../src/skills/proposals.ts";
import {
  shareWorkflowResource,
  unshareWorkflowResource,
} from "../src/workflows/members.ts";
import { createWorkflowResource } from "../src/workflows/resources.ts";
import { startWorkflow } from "../src/workflows/starts.ts";
import { mockIdp } from "./idp.ts";
import { answeringProvider } from "./model-provider.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";
import { definitionOf, ended } from "./workflow-resource-runs-harness.ts";

// A skill's draft is drawn from its person's own runs, picked as the draft
// runs, and the draft's request then waits on reads of the runs, a turn at
// the model and the gateway's own reads before it goes. Threat model: the
// person loses a run's workflow in that time (unshared, a team left, a
// role or membership gone), or a run it rests on is erased, and the runs'
// results still reach the provider in the request; or the draft's stop
// reads as the model's trouble and pauses the person's whole queue. So the
// runs are decided again as the gateway sends (`ModelRequest.reauthorize`):
// here the access changes just before the gateway's last read before it
// sends, through core's real gateway, connect and a faked provider.

const idp = mockIdp();

/** The words of a draft's request: the drafting prompt alone has them. */
const draftingWords = "You draft a skill";

/** Someone signed in with `role`: who they act as, and their API. */
const person = async (role: "builder" | "user") => {
  const { userId, api } = await signedInApi(idp, role);
  const by = await memberOf(env, userId);
  if (by === undefined) {
    throw new Error("Expected a member");
  }
  return { by, api };
};

/**
 * A workflow `builder` published, shared with `user`, whose result reads
 * `who` in capitals.
 */
const workflowOf = async (builder: Acting, user: string) => {
  const workflow = await createWorkflowResource(
    env,
    builder,
    `send-report-${unique()}`
  );
  await publishDefinition(
    env,
    builder,
    workflow.id,
    definitionOf([idleStep], {
      value: { status: { $expr: "args.who.toUpperCase()" } },
    })
  );
  await shareWorkflowResource(env, builder, workflow.id, {
    type: "person",
    id: user,
    role: "user",
  });
  return workflow;
};

/** `by` runs workflow `id` for `who` until it ended: its ID. */
const runOnce = async (by: Acting, id: string, who: string) => {
  const started = await startWorkflow(env, { type: "person", person: by }, id, {
    expected: 1,
    args: { who },
    key: unique(),
  });
  await ended(by, id, started.runId);
  if (started.runId === null) {
    throw new Error("Expected a run");
  }
  return started.runId;
};

/**
 * Hands over what ended into its person's own store, as core's clock does,
 * which asks that store for a draft once a streak is long enough: nothing
 * of that store's own work runs.
 */
const handedOver = async (): Promise<void> => {
  for (let tick = 0; tick < 3; tick += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one tick after the other
    await drainAuditOutboxes(env);
    // oxlint-disable-next-line no-await-in-loop -- one tick after the other
    await relayHandOvers(env);
    // oxlint-disable-next-line no-await-in-loop -- one tick after the other
    await workBrain(env, new Date(), producersOf(env));
  }
};

/**
 * Core's env whose database runs `change` once, before the second read of
 * the organization's AI settings once armed (`arm`): of a Brain model
 * call, the gateway's own as it routes the call, after `askModel`'s, and
 * the last statement before the request goes to connect. Whether it ran:
 * `ran()`.
 */
const changedBeforeRouting = (change: () => Promise<void>) => {
  let reads: number | undefined;
  let ran = false;
  /** `statement`, each call of it once `change` ran. */
  const afterChange = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get: (target, key): unknown => {
        const value: unknown = Reflect.get(target, key);
        if (typeof value !== "function") {
          return value;
        }
        return async (...args: unknown[]): Promise<unknown> => {
          if (!ran) {
            ran = true;
            await change();
          }
          const result: unknown = await Reflect.apply(value, target, args);
          return result;
        };
      },
    });
  const db = new Proxy(env.DB, {
    get: (target, name): unknown => {
      if (name !== "prepare") {
        const member: unknown = Reflect.get(target, name);
        return typeof member === "function" ? member.bind(target) : member;
      }
      return (query: string) => {
        const prepared = target.prepare(query);
        if (reads === undefined || !/from "org_settings"/iu.test(query)) {
          return prepared;
        }
        reads += 1;
        if (reads !== 2) {
          return prepared;
        }
        return new Proxy(prepared, {
          get: (inner, key): unknown =>
            key === "bind"
              ? (...values: unknown[]) => afterChange(inner.bind(...values))
              : Reflect.get(inner, key),
        });
      };
    },
  });
  return {
    env: { ...env, DB: db },
    arm: () => {
      reads = 0;
    },
    ran: () => ran,
  };
};

/**
 * The fake provider's answer to `body`: a draft for a draft's request, and
 * nothing found for the Brain's extraction of the runs.
 */
const answerTo = (body: string): string => {
  if (body.includes(draftingWords)) {
    return "---\nname: weekly-report\ndescription: When you ask for the weekly report.\n---\nAsk which week, then send it.";
  }
  if (body.includes("You check statements")) {
    return JSON.stringify({ supported: [] });
  }
  return JSON.stringify({ entities: [], memories: [] });
};

const draftProvider = async () =>
  await answeringProvider((requests) => ({
    text: answerTo(JSON.stringify(requests.at(-1)?.body)),
    inputTokens: 50,
    outputTokens: 20,
  }));

describe("skill proposal sends", { timeout: 180_000 }, () => {
  it("withholds a private skill deleted while the gateway prepares its refinement", async () => {
    const provider = await draftProvider();
    const { by, api } = await person("user");
    const name = "weekly-report";
    const save = async (body: string) =>
      await api.skills.save(
        `---\nname: ${name}\ndescription: Check the weekly report before filing.\n---\n${body}\n`
      );
    await save("Original.");
    await save("First edit.");
    await save("Second edit.");
    const deleting = changedBeforeRouting(async () => {
      await drizzle(env.DB)
        .insert(skillDeletions)
        .values({ personId: by.userId, name });
    });
    const storeName = `person:${by.userId}`;
    const host = await alarmHostOf(
      deleting.env,
      storeName,
      async (who, subject) => await proposalRunsFor(env, who, subject)
    );
    const store = inJurisdiction(env, env.BRAIN_STORE).getByName(storeName);
    deleting.arm();
    await store.work({
      ask: host.ask,
      at: new Date(),
      embedders: host.embedders,
      handOvers: {
        handOver: async (sources) =>
          await Promise.resolve(
            sources.map(() => ({ kind: "nothing" as const }))
          ),
      },
      contextTokens: host.contextTokens,
    });
    expect({
      deleted: deleting.ran(),
      sent: provider.requests.filter(({ body }) =>
        JSON.stringify(body).includes(draftingWords)
      ),
      listed: await api.skills.proposals(),
    }).toStrictEqual({ deleted: true, sent: [], listed: [] });
  });

  it("sends no draft whose runs its person loses, or that is stopped, as the gateway prepares it, and drafts the rest in the same tick", async () => {
    const provider = await draftProvider();
    const [{ by: builder }, { by: ada, api }] = await Promise.all([
      person("builder"),
      person("user"),
    ]);
    // Three workflows of five runs each, each run's result a word of its
    // own: one Ada loses, one whose newest run is erased, and the control.
    const [unshared, erased, kept] = [
      await workflowOf(builder, ada.userId),
      await workflowOf(builder, ada.userId),
      await workflowOf(builder, ada.userId),
    ];
    const words = new Map([
      [unshared.name, `Unshared${unique()}`],
      [erased.name, `Erased${unique()}`],
      [kept.name, `Kept${unique()}`],
    ]);
    const newest = new Map<string, string>();
    for (const workflow of [unshared, erased, kept]) {
      for (let run = 0; run < 5; run += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one run after another
        const id = await runOnce(
          ada,
          workflow.id,
          words.get(workflow.name) ?? ""
        );
        newest.set(workflow.name, id);
      }
    }
    await handedOver();
    // Each draft of a changed workflow is asked through an env of its own,
    // which makes the change before the gateway's routing read.
    const unsharing = changedBeforeRouting(async () => {
      await unshareWorkflowResource(env, builder, unshared.id, {
        type: "person",
        id: ada.userId,
      });
    });
    const erasing = changedBeforeRouting(async () => {
      await eraseSource(env, {
        source: { producer: "run", id: newest.get(erased.name) ?? "" },
        readers: { kind: "owner", personId: ada.userId },
        reason: "deleted",
      });
    });
    const name = `person:${ada.userId}`;
    /** The person's own store's alarm host, as core makes it, on `on`. */
    const hostOn = async (on: Env) =>
      await alarmHostOf(
        on,
        name,
        async (who, subject) => await proposalRunsFor(on, who, subject)
      );
    const [host, unsharingHost, erasingHost] = await Promise.all([
      hostOn(env),
      hostOn(unsharing.env),
      hostOn(erasing.env),
    ]);
    unsharing.arm();
    erasing.arm();
    const asks = new Map([
      [unshared.name, unsharingHost.ask],
      [erased.name, erasingHost.ask],
    ]);
    // The person's own store's tick, with its own host's parts as its
    // alarm has them, but for the env of each draft's model call.
    const ask = async (request: ModelRequest) => {
      const [, chosen] =
        [...asks].find(([workflow]) => request.input.includes(workflow)) ?? [];
      return await (chosen ?? host.ask)(request);
    };
    const store = inJurisdiction(env, env.BRAIN_STORE).getByName(name);
    const tick = async (at: Date) => {
      await store.work({
        ask,
        at,
        embedders: host.embedders,
        handOvers: {
          handOver: async (sources) =>
            await Promise.resolve(
              sources.map(() => ({ kind: "nothing" as const }))
            ),
        },
        contextTokens: host.contextTokens,
        proposalSources: host.proposalSources,
      });
      const { waiting, parkedCount, paused } = await store.workOverview();
      return {
        waiting: waiting.map(({ kind, count }) => ({ kind, count })),
        parked: parkedCount,
        paused,
      };
    };
    const at = Date.now();
    const first = await tick(new Date(at));
    const proposed = await api.skills.proposals();
    // The erased draft's attempt, tried again once it is due: it finds a
    // run it rests on gone, and asks nothing.
    const again = await tick(new Date(at + 10 * 60_000));
    const drafts = provider.requests
      .map(({ body }) => JSON.stringify(body))
      .filter((body) => body.includes(draftingWords));
    expect({
      changed: [unsharing.ran(), erasing.ran()],
      // Only the control's draft reached the provider: nothing of the
      // others' runs, nor the drafting prompt for them.
      drafts: drafts.map((body) =>
        [...words]
          .filter(([, word]) => body.includes(word.toUpperCase()))
          .map(([workflow]) => workflow)
      ),
      // The tick went on past the drafts stopped, without pausing the
      // queue: the unshared one ended for good, and the erased one's
      // attempt was stopped, as an erasure stops any (`stopWorkOn`), to be
      // tried again.
      first,
      proposed: proposed.flatMap(({ basis }) =>
        basis.kind === "workflow" ? [basis.workflow.id] : []
      ),
      again,
    }).toStrictEqual({
      changed: [true, true],
      drafts: [[kept.name]],
      first: {
        waiting: [{ kind: "skill.propose", count: 1 }],
        parked: 0,
        paused: null,
      },
      proposed: [kept.id],
      again: { waiting: [], parked: 0, paused: null },
    });
  });
});
