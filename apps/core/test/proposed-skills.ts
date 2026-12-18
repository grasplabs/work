import type { Identity, SessionApi } from "@grasp-os/shared/rpc";
import type { SkillProposal } from "@grasp-os/shared/skills";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";

import { drainAuditOutboxes } from "../src/audit-drains.ts";
import type { Acting } from "../src/auth/identity.ts";
import { memberOf } from "../src/auth/identity.ts";
import { workBrain } from "../src/brain-next.ts";
import { producersOf, relayHandOvers } from "../src/brain-sources.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { shareWorkflowResource } from "../src/workflow-members.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { startWorkflow } from "../src/workflow-starts.ts";
import { ownAlarmRun } from "./brain-worked.ts";
import { createIdp } from "./fake-idp.ts";
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply, SentRequest } from "./model-provider.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";
import { definitionOf, ended } from "./workflow-resource-runs-harness.ts";

// Skills proposed from a person's own runs, as the tests of proposals
// (skill-proposals.test.ts) and of updates from them
// (skill-updates.test.ts) set them up: people signed in, a workflow of
// theirs, its runs handed over to their own store as core's clock does
// it, and a provider that drafts. Each file answers core's IdP calls
// with `proposalsIdp` (`mockIdpWith`).

/** The IdP the people here sign in with. */
export const proposalsIdp = createIdp();

/** Signing people in, running workflows and drafting can be slow on CI. */
export const setUpTime = { timeout: 180_000 };

/**
 * A definition that completes for a `who` of four letters or more, and
 * fails for a shorter one: its output reads `who`'s fourth letter, then
 * `who` in capitals, then `tail`.
 */
export const pickyDefinition = (tail = "") =>
  definitionOf([idleStep], {
    value: {
      status: {
        $expr: `args.who.split("")[3].toUpperCase() + args.who.toUpperCase() + "${tail}"`,
      },
    },
  });

/** Someone signed in with `role`, their API and who they act as. */
export const person = async (role: "admin" | "builder" | "user") => {
  const signed = await signedInApi(proposalsIdp, role);
  const by = await memberOf(env, signed.userId);
  if (by === undefined) {
    throw new Error("Expected a member");
  }
  return { ...signed, by };
};

/** `by` as a session names them. */
export const identityOf = (by: Acting): Acting & Identity => ({
  email: `${by.userId}@example.test`,
  name: by.userId,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  ...by,
});

/** A workflow `builder` published from the picky definition, shared with `userIds` as users. */
export const workflowOf = async (
  builder: Acting,
  userIds: readonly string[]
) => {
  const workflow = await createWorkflowResource(
    env,
    builder,
    `send-report-${unique()}`
  );
  await publishDefinition(env, builder, workflow.id, pickyDefinition());
  for (const id of userIds) {
    // oxlint-disable-next-line no-await-in-loop -- a few, in turn
    await shareWorkflowResource(env, builder, workflow.id, {
      type: "person",
      id,
      role: "user",
    });
  }
  return workflow;
};

/** The clock's time for the Brain's ticks here: only forward. */
const clock = { at: Date.now() };

/** `personId`'s own store, as core names it. */
export const ownStore = (personId: string) =>
  inJurisdiction(env, env.BRAIN_STORE).getByName(`person:${personId}`);

/**
 * Hands over what ended, as core's clock does (drain, relay, a tick of the
 * shared store, a few times), then runs `personId`'s own store's alarm
 * until it has nothing left due, at most 10 times.
 */
export const handedOver = async (personId: string): Promise<void> => {
  for (let tick = 0; tick < 3; tick += 1) {
    clock.at = Math.max(clock.at + 60_000, Date.now());
    // oxlint-disable-next-line no-await-in-loop -- one tick after the other
    await drainAuditOutboxes(env);
    // oxlint-disable-next-line no-await-in-loop -- one tick after the other
    await relayHandOvers(env);
    // oxlint-disable-next-line no-await-in-loop -- one tick after the other
    await workBrain(env, new Date(clock.at), producersOf(env));
  }
  for (let run = 0; run < 10; run += 1) {
    // Only an alarm due within the queue's own waits (its pacing and
    // backoff, minutes): one set for later (an erasure's files wait out
    // their 15 minutes' grace) is not this test's to run.
    // oxlint-disable-next-line no-await-in-loop -- one alarm after the other
    const due = await runInDurableObject(
      ownStore(personId),
      async (_store, state) => await state.storage.getAlarm()
    );
    if (due === null || due > Date.now() + 5 * 60_000) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- one alarm after the other
    if (!(await ownAlarmRun(ownStore(personId)))) {
      return;
    }
  }
  throw new Error("The person's own store kept waking");
};

/** `by` runs version `version` of workflow `id` for `who`, until it ended; its ID. */
const runOnce = async (
  by: Acting,
  id: string,
  who: string,
  version: number
): Promise<string> => {
  const started = await startWorkflow(env, { type: "person", person: by }, id, {
    expected: version,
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
 * `by` runs `id` `times` times for `who`, in turn, then everything is
 * handed over to them; their IDs, newest first.
 */
export const runs = async (
  by: Acting,
  id: string,
  times: number,
  { who = "Adalbert", version = 1 }: { who?: string; version?: number } = {}
): Promise<string[]> => {
  const ids: string[] = [];
  for (let run = 0; run < times; run += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one run after another, in order
    ids.unshift(await runOnce(by, id, who, version));
  }
  await handedOver(by.userId);
  return ids;
};

/** The words of the draft request: the drafting prompt alone has them. */
const draftingWords = "You draft a skill";

/** Whether `request` asks for a draft of a skill. */
export const drafts = (request: SentRequest): boolean =>
  JSON.stringify(request.body).includes(draftingWords);

/** The words of a skill test's request (src/skill-updates.ts): its instructions alone have them. */
const testingWords = "You follow a skill";

/** Whether `request` is a call of a skill test. */
export const tests = (request: SentRequest): boolean =>
  JSON.stringify(request.body).includes(testingWords);

/**
 * A provider that drafts a skill named `name` or declines, and finds
 * nothing for the Brain's extraction of the runs. Answers each call of a
 * skill test with `tested`, given its request's body and how many such
 * calls came, this one among them. Records draft and test requests.
 */
export const draftingProvider = async (
  name: string,
  {
    numbered = false,
    decline = false,
    tested,
    models,
  }: {
    numbered?: boolean;
    decline?: boolean;
    tested?: (body: string, count: number) => Promise<ProviderReply>;
    models?: readonly string[];
  } = {}
) => {
  const provider = await answeringProvider(
    async (requests) => {
      const body = JSON.stringify(requests.at(-1)?.body);
      if (tested !== undefined && body.includes(testingWords)) {
        return await tested(
          body,
          requests.filter((request) => tests(request)).length
        );
      }
      if (body.includes(draftingWords)) {
        // Numbered: each draft's text its own, by how many came before it.
        const draft = numbered
          ? ` Draft ${requests.filter((request) => drafts(request)).length}.`
          : "";
        return await Promise.resolve({
          text: decline
            ? "NO_SKILL"
            : `---\nname: ${name}\ndescription: When you ask for the weekly report.\n---\nAsk which week, then send it.${draft}`,
          inputTokens: 50,
          outputTokens: 20,
        });
      }
      return await Promise.resolve({
        text: body.includes("You check statements")
          ? JSON.stringify({ supported: [] })
          : JSON.stringify({ entities: [], memories: [] }),
        inputTokens: 50,
        outputTokens: 20,
      });
    },
    models === undefined ? {} : { models }
  );
  return {
    drafted: () => provider.requests.filter((request) => drafts(request)),
    tested: () => provider.requests.filter((request) => tests(request)),
  };
};

/** What `api`'s skills page proposes from workflow `id`. */
export const proposedFrom = async (
  api: SessionApi,
  id: string
): Promise<SkillProposal[]> => {
  const proposals = await api.skills.proposals();
  return proposals.filter(({ basis }) => basis.workflow.id === id);
};
