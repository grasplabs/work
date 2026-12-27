import {
  triggerIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { Authority } from "@grasp-os/shared/permissions";
import type { Identity, SessionApi } from "@grasp-os/shared/rpc";
import type { SkillProposal } from "@grasp-os/shared/skills";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";

import type { Acting } from "../src/auth/identity.ts";
import { memberOf } from "../src/auth/identity.ts";
import {
  addSource,
  alarmHostOf,
  eraseSource,
  personalSourceAccess,
  workBrain,
} from "../src/brain/index.ts";
import { chatSource, chatTurnSource } from "../src/brain/origins.ts";
import { skillsFor } from "../src/brain/skill-selection.ts";
import { producersOf, relayHandOvers } from "../src/brain/source-producers.ts";
import { drainAuditOutboxes } from "../src/clock/audit-drains.ts";
import { skillDeletions } from "../src/db/core/schema.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import {
  acceptProposal,
  dismissProposal,
  proposalRunsFor,
  skillProposalsFor,
} from "../src/skills/proposals.ts";
import {
  shareWorkflowResource,
  unshareWorkflowResource,
} from "../src/workflows/members.ts";
import { createWorkflowResource } from "../src/workflows/resources.ts";
import { sweepWorkflowStartDetails } from "../src/workflows/retention.ts";
import { startWorkflow } from "../src/workflows/starts.ts";
import { createTriggerResource } from "../src/workflows/trigger-resources.ts";
import { chooseAudience } from "./brain-audiences.ts";
import { ownAlarmRun } from "./brain-worked.ts";
import { actingFor } from "./contexts.ts";
import { mockIdp } from "./idp.ts";
import { objectIn } from "./loaded-object.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import { answeringProvider } from "./model-provider.ts";
import type { SentRequest } from "./model-provider.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { webhookConfig } from "./source-config.ts";
import { startedChat } from "./started-chats.ts";
import { storedGrant } from "./stored-grants.ts";
import { holdsNothing } from "./stored-skills.ts";
import { joinTeam, leaveTeam, newTeam } from "./teams.ts";
import { granted } from "./workflow-calls.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";
import {
  definitionOf,
  ended,
  oldStarts,
} from "./workflow-resource-runs-harness.ts";

// Skills proposed from a person's own runs that keep succeeding (GRA-1756;
// the design is on the issue), through core's real boundaries: real runs,
// core's hand-over of each into its person's own store as the clock does
// it, the store's own alarm drafting through core's model gateway to a
// faked provider, and the person's session. What could go wrong: a
// proposal used before its person adds it; one built from, or shown to,
// someone other than the person whose runs they were; one that outlives
// the access or the runs it rests on; the model asked again for nothing
// new; a dismissed one coming back for the same version.

const idp = mockIdp();

/** Signing people in, running workflows and drafting can be slow on CI. */
const setUpTime = { timeout: 180_000 };

/**
 * A definition that completes for a `who` of four letters or more, and
 * fails for a shorter one: its output reads `who`'s fourth letter, then
 * `who` in capitals, then `tail`.
 */
const pickyDefinition = (tail = "") =>
  definitionOf([idleStep], {
    value: {
      status: {
        $expr: `args.who.split("")[3].toUpperCase() + args.who.toUpperCase() + "${tail}"`,
      },
    },
  });

/** Someone signed in with `role`, their API and who they act as. */
const person = async (role: "admin" | "builder" | "user") => {
  const signed = await signedInApi(idp, role);
  const by = await memberOf(env, signed.userId);
  if (by === undefined) {
    throw new Error("Expected a member");
  }
  return { ...signed, by };
};

/** `by` as a session names them. */
const identityOf = (by: Acting): Acting & Identity => ({
  email: `${by.userId}@example.test`,
  name: by.userId,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  ...by,
});

/** A workflow `builder` published from the picky definition, shared with `userIds` as users. */
const workflowOf = async (builder: Acting, userIds: readonly string[]) => {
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

/** With a team connection, hand-over keeps only how subsequent runs ended. */
const connectMail = async (
  workflowId: string,
  builder: string,
  member: string
) => {
  const teamId = await newTeam(builder, member);
  const mail = await appConnection([], mailWithSearch, {
    audience: { teamId },
  });
  await storedGrant(
    { type: "workflow", id: workflowId },
    { type: "connection", id: mail.id },
    ["mail.search"],
    "MAIL"
  );
  return teamId;
};

/** The clock's time for the Brain's ticks here: only forward. */
const clock = { at: Date.now() };

/** `personId`'s own store, as core names it. */
const ownStore = (personId: string) =>
  inJurisdiction(env, env.BRAIN_STORE).getByName(`person:${personId}`);

/**
 * Hands over what ended, as core's clock does (drain, relay, a tick of the
 * shared store, a few times), then runs `personId`'s own store's alarm
 * until it has nothing left due, at most 10 times.
 */
const handedOver = async (personId: string): Promise<void> => {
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
const runs = async (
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
const drafts = (request: SentRequest): boolean =>
  JSON.stringify(request.body).includes(draftingWords);

/**
 * A provider that drafts a skill named `name` or declines, and finds
 * nothing for the Brain's extraction of the runs. Records draft requests.
 */
const draftingProvider = async (
  name: string | (() => string),
  {
    numbered = false,
    decline = false,
  }: { numbered?: boolean; decline?: boolean } = {}
) => {
  const provider = await answeringProvider((requests) => {
    const body = JSON.stringify(requests.at(-1)?.body);
    if (body.includes(draftingWords)) {
      // Numbered: each draft's text its own, by how many came before it.
      const draft = numbered
        ? ` Draft ${requests.filter((request) => drafts(request)).length}.`
        : "";
      return {
        text: decline
          ? "NO_SKILL"
          : `---\nname: ${typeof name === "string" ? name : name()}\ndescription: When you ask for the weekly report.\n---\nAsk which week, then send it.${draft}`,
        inputTokens: 50,
        outputTokens: 20,
      };
    }
    return {
      text: body.includes("You check statements")
        ? JSON.stringify({ supported: [] })
        : JSON.stringify({ entities: [], memories: [] }),
      inputTokens: 50,
      outputTokens: 20,
    };
  });
  return {
    drafted: () => provider.requests.filter((request) => drafts(request)),
  };
};

type WorkflowProposal = SkillProposal & {
  basis: Extract<SkillProposal["basis"], { kind: "workflow" }>;
};

/** What `api`'s skills page proposes from workflow `id`. */
const proposedFrom = async (
  api: SessionApi,
  id: string
): Promise<WorkflowProposal[]> => {
  const proposals = await api.skills.proposals();
  return proposals.filter(
    (proposal): proposal is WorkflowProposal =>
      proposal.basis.kind === "workflow" && proposal.basis.workflow.id === id
  );
};

/**
 * Core's env, with its lookups of connections' owners failing while
 * `gate.failing`, and the next one held once `gate.armed`, until
 * `gate.released`: `gate.held` while it waits.
 */
const connectGated = (gate: {
  failing: boolean;
  armed: boolean;
  held: boolean;
  released: boolean;
}): Env => ({
  ...env,
  CONNECT: new Proxy(env.CONNECT, {
    get: (target, name): unknown => {
      if (name !== "connectionOwners") {
        return Reflect.get(target, name);
      }
      return async (ids: string[]) => {
        if (gate.failing) {
          throw new Error("connect is unreachable");
        }
        if (gate.armed) {
          gate.armed = false;
          gate.held = true;
          while (!gate.released) {
            // oxlint-disable-next-line no-await-in-loop -- until the competing change commits
            await scheduler.wait(10);
          }
        }
        return await target.connectionOwners(ids);
      };
    },
  }),
});

/** The scopes of the skills named `name` that `userId`'s own chat may use. */
const usableIn = async (userId: string, name: string): Promise<string[]> => {
  const agent: Authority = actingFor(
    { type: "agent", agentId: `agent-${unique()}` },
    userId
  );
  const listed = await skillsFor(env, agent, "person", holdsNothing);
  return listed
    .filter((skill) => skill.name === name)
    .map(({ scope }) => scope);
};

/** Hold the proposed file in R2 until the competing change commits. */
const acceptDuring = async (
  { userId, api }: { userId: string; api: SessionApi },
  proposalKey: string,
  change: () => Promise<void>
) => {
  const gate = { writing: false, released: false };
  const store = ownStore(userId);
  await runInDurableObject(store, (instance) => {
    const bucket = env.BRAIN_OBJECTS;
    const original: unknown = Reflect.get(objectIn(instance), "env");
    Reflect.set(objectIn(instance), "env", {
      ...env,
      BRAIN_OBJECTS: {
        get: async (key: string) => await bucket.get(key),
        head: async (key: string) => await bucket.head(key),
        put: async (
          key: string,
          value: ArrayBufferView,
          options?: R2PutOptions
        ) => {
          Reflect.set(objectIn(instance), "env", original);
          gate.writing = true;
          while (!gate.released) {
            // oxlint-disable-next-line no-await-in-loop -- until the competing change commits
            await scheduler.wait(10);
          }
          return await bucket.put(key, value, options);
        },
      },
    });
  });
  const accepting = outcome(api.skills.acceptProposal(proposalKey));
  try {
    await vi.waitFor(() => {
      expect(gate.writing).toBeTruthy();
    });
    await change();
  } finally {
    gate.released = true;
    await accepting;
  }
  return await accepting;
};

const saveReport = (api: SessionApi, name: string) => async (body: string) =>
  await api.skills.save(
    `---\nname: ${name}\ndescription: Check the weekly report before filing.\n---\n${body}\n`
  );

describe("skill proposals", setUpTime, () => {
  it("drafts from three distinct live private chats, and withdraws the draft with any chat", async () => {
    const name = `order-report-${unique()}`;
    const { drafted } = await draftingProvider(name);
    const ada = await person("user");
    const other = await person("admin");
    const { userId, api } = ada;
    const add = async (id: string, answer: number) =>
      await addSource(env, {
        source: chatTurnSource(userId, id, answer),
        group: chatSource(userId, id),
        change: "answer",
        text: "Collect the orders, then check the totals and prepare a weekly report.",
        readers: { kind: "owner", personId: userId },
      });
    const first = await startedChat(ada, "One");
    const second = await startedChat(ada, "Two");
    await add(first.id, 1);
    await add(first.id, 2);
    await add(second.id, 1);
    await handedOver(userId);
    expect(drafted()).toHaveLength(0);
    const third = await startedChat(ada, "Three");
    await add(third.id, 1);
    await handedOver(userId);
    const [proposal] = await api.skills.proposals();
    expect({
      proposal,
      other: await other.api.skills.proposals(),
      active: await usableIn(userId, name),
    }).toMatchObject({
      proposal: { name, basis: { kind: "chats" } },
      other: [],
      active: [],
    });
    const unrelated = await startedChat(ada, "Unrelated");
    expect({
      library: await api.skills.suggestedSkill(),
      here: await api.skills.suggestedSkill(first.id),
      also: await api.skills.suggestedSkill(third.id),
      unrelated: await api.skills.suggestedSkill(unrelated.id),
      malformed: await api.skills.suggestedSkill(`${first.id}/1`),
      tooLong: await api.skills.suggestedSkill("a".repeat(256)),
      malformedText: await api.skills.suggestedSkill("\uD800"),
      stranger: await other.api.skills.suggestedSkill(first.id),
    }).toStrictEqual({
      library: proposal?.key,
      here: proposal?.key,
      also: proposal?.key,
      unrelated: null,
      malformed: null,
      tooLong: null,
      malformedText: null,
      stranger: null,
    });
    await add(first.id, 3);
    await handedOver(userId);
    expect(drafted()).toHaveLength(1);
    await api.chats.remove(second.id);
    expect({
      here: await api.skills.suggestedSkill(first.id),
      library: await api.skills.suggestedSkill(),
      proposals: await api.skills.proposals(),
      accept: await outcome(api.skills.acceptProposal(proposal?.key ?? "")),
    }).toStrictEqual({
      here: null,
      library: null,
      proposals: [],
      accept: "skills.not_found",
    });
  });

  it("refines only the reviewed private version after two distinct edits and resets after dismissal or approval", async () => {
    const name = `private-report-${unique()}`;
    const { drafted } = await draftingProvider(name);
    const { userId, api } = await person("user");
    const save = saveReport(api, name);
    await save("Make it.");
    await save("Check it.");
    await save("Check it.");
    await handedOver(userId);
    expect(drafted()).toHaveLength(0);
    await save("Check the date. Check the date.");
    await handedOver(userId);
    const [first] = await api.skills.proposals();
    const before = await api.skills.read("own", name);
    const suggested = await api.skills.suggestedSkill();
    await api.skills.dismissProposal(first?.key ?? "");
    await save("Check the date. Check the date.");
    await handedOver(userId);
    expect({
      basis: first?.basis,
      suggested,
      dismissed: await api.skills.suggestedSkill(),
      before,
      calls: drafted().length,
      after: await api.skills.proposals(),
    }).toMatchObject({
      basis: { kind: "edits", version: 3, current: before.text },
      suggested: first?.key,
      dismissed: null,
      before: { version: 3 },
      calls: 1,
      after: [],
    });
    await save("Check the week. Check the week.");
    await handedOver(userId);
    expect({
      calls: drafted().length,
      after: await api.skills.proposals(),
    }).toStrictEqual({ calls: 1, after: [] });
    await save("Check the month. Check the month.");
    await handedOver(userId);
    const [current] = await api.skills.proposals();
    const accepted = await api.skills.acceptProposal(current?.key ?? "");
    expect({
      basis: current?.basis,
      suggested: await api.skills.suggestedSkill(),
      accepted,
      saved: await api.skills.read("own", name),
    }).toMatchObject({
      basis: { kind: "edits", version: 5 },
      suggested: null,
      accepted: {
        name,
        version: 6,
        description: "Check the weekly report before filing.",
      },
      saved: { version: 6, text: current?.text },
    });
    await save("Check it again.");
    await handedOver(userId);
    const oneEdit = await api.skills.proposals();
    await save("Check it again twice.");
    await handedOver(userId);
    const twoEdits = await api.skills.proposals();
    await api.skills.remove(name);
    expect({
      oneEdit,
      twoEdits: twoEdits.length,
      removed: await api.skills.proposals(),
    }).toStrictEqual({ oneEdit: [], twoEdits: 1, removed: [] });
  });

  it.each(["manual edit", "pending deletion"])(
    "refuses an in-flight refinement after a %s and hides it on subsequent reads",
    async (event) => {
      const name = `private-report-${unique()}`;
      await draftingProvider(name);
      const owner = await person("user");
      const { api, userId } = owner;
      const save = saveReport(api, name);
      await save("Original.");
      await save("First edit.");
      await save("Second edit.");
      await handedOver(userId);
      const [proposal] = await api.skills.proposals();
      if (!proposal) {
        throw new Error("Expected an open refinement");
      }
      const accepted = await acceptDuring(owner, proposal.key, async () => {
        if (event === "manual edit") {
          await save("Third edit.");
          return;
        }
        // removeOwnSkill committed to D1, but eraseOwnSkill has yet to finish.
        await drizzle(env.DB)
          .insert(skillDeletions)
          .values({ personId: userId, name });
      });
      const { version } = await api.skills.read("own", name);
      expect({
        accepted,
        listed: await api.skills.proposals(),
        retried: await outcome(api.skills.acceptProposal(proposal.key)),
        version,
      }).toStrictEqual({
        accepted: "skills.not_found",
        listed: [],
        retried: "skills.not_found",
        version: event === "manual edit" ? 4 : 3,
      });
      await api.skills.remove(name);
    }
  );

  it("drafts a skill from a person's own runs that keep succeeding, for them alone, from what they read", async () => {
    const name = `weekly-report-${unique()}`;
    const { drafted } = await draftingProvider(name);
    const [builder, ada] = await Promise.all([
      person("builder"),
      person("user"),
    ]);
    const workflow = await workflowOf(builder.by, [ada.userId]);
    // The builder's own runs of it, holding a word Ada never runs with.
    const theirs = `Bertholde${unique()}`;
    await runs(builder.by, workflow.id, 2, { who: theirs });
    // Four of her runs succeeding aren't enough.
    const first = await runs(ada.by, workflow.id, 4);
    const afterFour = await proposedFrom(ada.api, workflow.id);
    const fifth = await runs(ada.by, workflow.id, 1);
    const proposed = await proposedFrom(ada.api, workflow.id);
    const [draft] = drafted();
    expect({
      afterFour,
      // What it rests on: her runs, at the version they ran.
      proposed: proposed.map(({ name: named, text, basis }) => ({
        name: named,
        text,
        version: basis.version,
        workflow: basis.workflow.name,
        runs: basis.runs.map(({ id }) => id),
      })),
      // One draft, from her runs' results, never the builder's.
      draftsAsked: drafted().length,
      readHers: JSON.stringify(draft?.body).includes("ADALBERT"),
      readTheirs: JSON.stringify(draft?.body).includes(theirs.toUpperCase()),
      // The builder, who can see her runs, is proposed nothing from them,
      // and can't add one from them.
      toBuilder: await proposedFrom(builder.api, workflow.id),
      builderAdds: await outcome(
        builder.api.skills.acceptProposal(proposed[0]?.key ?? "")
      ),
    }).toStrictEqual({
      afterFour: [],
      proposed: [
        {
          name,
          text: `---\nname: ${name}\ndescription: When you ask for the weekly report.\n---\nAsk which week, then send it.\n`,
          version: 1,
          workflow: workflow.name,
          runs: [...fifth, ...first],
        },
      ],
      draftsAsked: 1,
      readHers: true,
      readTheirs: false,
      toBuilder: [],
      builderAdds: "skills.not_found",
    });
  });

  it("skips drafting when all five runs handed over only their status", async () => {
    const { drafted } = await draftingProvider(`weekly-report-${unique()}`);
    const builder = await person("builder");
    const ada = await person("user");
    const workflow = await workflowOf(builder.by, [ada.userId]);
    await connectMail(workflow.id, builder.userId, ada.userId);
    const ids = await runs(ada.by, workflow.id, 5);
    const eligible = await proposalRunsFor(env, ada.userId, `${workflow.id}@1`);
    expect({
      eligible: eligible.map(({ id }) => id),
      drafts: drafted().length,
      proposed: await proposedFrom(ada.api, workflow.id),
    }).toStrictEqual({ eligible: ids, drafts: 0, proposed: [] });
  });

  it("lets the model decline a weak example without sending the other runs' statuses or withheld results", async () => {
    const { drafted } = await draftingProvider(`weekly-report-${unique()}`, {
      decline: true,
    });
    const builder = await person("builder");
    const ada = await person("user");
    const workflow = await workflowOf(builder.by, [ada.userId]);
    await runs(ada.by, workflow.id, 1);
    await connectMail(workflow.id, builder.userId, ada.userId);
    await runs(ada.by, workflow.id, 4, { who: "Withheld" });
    const requests = drafted().map(({ body }) => JSON.stringify(body));
    expect({
      examples: requests.map((body) => ({
        result: body.includes("ADALBERT"),
        withheld: body.includes("WITHHELD"),
        status: body.includes("Workflow run completed."),
      })),
      proposed: await proposedFrom(ada.api, workflow.id),
    }).toStrictEqual({
      examples: [{ result: true, withheld: false, status: false }],
      proposed: [],
    });
  });

  it("keeps the approved instructions as a private skill after workflow access and a source are gone", async () => {
    const name = `weekly-report-${unique()}`;
    const { drafted } = await draftingProvider(name);
    const [builder, ada] = await Promise.all([
      person("builder"),
      person("user"),
    ]);
    const workflow = await workflowOf(builder.by, [ada.userId]);
    const [run] = await runs(ada.by, workflow.id, 5);
    const [proposal] = await proposedFrom(ada.api, workflow.id);
    const before = await usableIn(ada.userId, name);
    const added = await ada.api.skills.acceptProposal(proposal?.key ?? "");
    const { own } = await ada.api.skills.overview();
    // A sixth run that succeeds proposes nothing more, and asks nothing.
    await runs(ada.by, workflow.id, 1);
    await unshareWorkflowResource(env, builder.by, workflow.id, {
      type: "person",
      id: ada.userId,
    });
    await eraseSource(env, {
      source: { producer: "run", id: run ?? "" },
      readers: { kind: "owner", personId: ada.userId },
      reason: "deleted",
    });
    const saved = await ada.api.skills.read("own", name);
    expect({
      before,
      added: added.name,
      after: await usableIn(ada.userId, name),
      saved: saved.text,
      toBuilder: await usableIn(builder.userId, name),
      own: own.filter((skill) => skill.name === name).length,
      proposed: await proposedFrom(ada.api, workflow.id),
      again: await outcome(ada.api.skills.acceptProposal(proposal?.key ?? "")),
      draftsAsked: drafted().length,
    }).toStrictEqual({
      before: [],
      added: name,
      after: ["person"],
      saved: proposal?.text,
      toBuilder: [],
      own: 1,
      proposed: [],
      again: "skills.not_found",
      draftsAsked: 1,
    });
  });

  it("drafts nothing once a run among the last fails, or from runs a trigger started", async () => {
    const { drafted } = await draftingProvider(`weekly-report-${unique()}`);
    const [admin, builder, ada] = await Promise.all([
      person("admin"),
      person("builder"),
      person("user"),
    ]);
    const workflow = await workflowOf(builder.by, [ada.userId]);
    await runs(ada.by, workflow.id, 4);
    // "Ada" is too short: the run fails.
    await runs(ada.by, workflow.id, 1, { who: "Ada" });
    const afterFailure = await proposedFrom(ada.api, workflow.id);
    // Five runs a trigger started for the builder, all completed.
    const trigger = await createTriggerResource(env, builder.by, {
      kind: "webhook",
      workflowId: workflow.id,
      config: await webhookConfig(),
    });
    await granted(identityOf(builder.by), identityOf(admin.by), {
      subject: {
        type: "trigger",
        triggerId: triggerIdSchema.parse(trigger.id),
      },
      object: {
        type: "workflow",
        workflowId: workflowResourceIdSchema.parse(workflow.id),
      },
      actions: ["start"],
      binding: `START_${unique().toUpperCase().replaceAll(/\W/gu, "_")}`,
    });
    for (let run = 0; run < 5; run += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      const started = await startWorkflow(
        env,
        { type: "trigger", triggerId: trigger.id },
        workflow.id,
        { expected: 1, args: { who: "Adalbert" }, key: unique() }
      );
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      await ended(builder.by, workflow.id, started.runId);
    }
    await handedOver(builder.userId);
    expect({
      afterFailure,
      fromTrigger: await proposedFrom(builder.api, workflow.id),
      draftsAsked: drafted().length,
    }).toStrictEqual({ afterFailure: [], fromTrigger: [], draftsAsked: 0 });
  });

  it("hides a proposal once its person loses the workflow, and deletes it when a run it rests on is erased", async () => {
    await draftingProvider(`weekly-report-${unique()}`);
    const [builder, ada, bea] = await Promise.all([
      person("builder"),
      person("user"),
      person("user"),
    ]);
    const workflow = await workflowOf(builder.by, [ada.userId, bea.userId]);
    await runs(ada.by, workflow.id, 5);
    const [held] = await proposedFrom(ada.api, workflow.id);
    await unshareWorkflowResource(env, builder.by, workflow.id, {
      type: "person",
      id: ada.userId,
    });
    const lost = await proposedFrom(ada.api, workflow.id);
    const adds = await outcome(ada.api.skills.acceptProposal(held?.key ?? ""));
    // Bea's proposal, and one of the runs it rests on erased.
    const beas = await runs(bea.by, workflow.id, 5);
    const [beaHeld] = await proposedFrom(bea.api, workflow.id);
    await eraseSource(env, {
      source: { producer: "run", id: beas[2] ?? "" },
      readers: { kind: "owner", personId: bea.userId },
      reason: "deleted",
    });
    const kept = await runInDurableObject(
      ownStore(bea.userId),
      (_store, state) =>
        state.storage.sql
          .exec<{ count: number }>(
            "SELECT count(*) AS count FROM skill_proposals"
          )
          .one().count
    );
    expect({
      held: held === undefined,
      lost,
      adds,
      beaHeld: beaHeld === undefined,
      afterErasure: await proposedFrom(bea.api, workflow.id),
      kept,
    }).toStrictEqual({
      held: false,
      lost: [],
      adds: "skills.not_found",
      beaHeld: false,
      afterErasure: [],
      kept: 0,
    });
  });

  it("requires a fresh decision when an erased proposal is replaced for the same workflow version", async () => {
    const name = `weekly-report-${unique()}`;
    await draftingProvider(name, { numbered: true });
    const builder = await person("builder");
    const ada = await person("user");
    const workflow = await workflowOf(builder.by, [ada.userId]);
    const ids = await runs(ada.by, workflow.id, 5);
    const [original] = await proposedFrom(ada.api, workflow.id);
    await eraseSource(env, {
      source: { producer: "run", id: ids.at(-1) ?? "" },
      readers: { kind: "owner", personId: ada.userId },
      reason: "deleted",
    });
    await runs(ada.by, workflow.id, 1);
    const [replacement] = await proposedFrom(ada.api, workflow.id);
    const staleAdd = await outcome(
      ada.api.skills.acceptProposal(original?.key ?? "")
    );
    const staleDismiss = await outcome(
      ada.api.skills.dismissProposal(original?.key ?? "")
    );
    const usable = await usableIn(ada.userId, name);
    await ada.api.skills.acceptProposal(replacement?.key ?? "");
    const saved = await ada.api.skills.read("own", name);
    expect({ staleAdd, staleDismiss, usable, saved: saved.text }).toStrictEqual(
      {
        staleAdd: "skills.not_found",
        staleDismiss: "skills.not_found",
        usable: [],
        saved: replacement?.text,
      }
    );
  });

  it("requires the workflow's current source audience to draft, list and add a skill", async () => {
    await draftingProvider(`weekly-report-${unique()}`);
    const [builder, ada] = await Promise.all([
      person("builder"),
      person("user"),
    ]);
    const workflow = await workflowOf(builder.by, [ada.userId]);
    const examples = await runs(ada.by, workflow.id, 3);
    const teamId = await connectMail(workflow.id, builder.userId, ada.userId);
    const statuses = await runs(ada.by, workflow.id, 2);
    const ids = [...statuses, ...examples];
    const [proposal] = await proposedFrom(ada.api, workflow.id);
    // The alarm must recheck the streak even if the request was queued
    // while Ada could still read it.
    const draftRuns = async () =>
      await proposalRunsFor(env, ada.userId, `${workflow.id}@1`);
    const before = await draftRuns();
    // Another draft picked these same runs while Ada could read them.
    // Revoke access between the pick and dispatch through the real store.
    const store = ownStore(ada.userId);
    await store.proposeSkill({
      person: ada.userId,
      key: "a".repeat(64),
      about: workflow.name,
      subject: `${workflow.id}@1`,
    });
    let sent = 0;
    await store.work({
      at: new Date(),
      // A host's gateway: the work's last word before the request goes.
      ask: async ({ reauthorize }) => {
        await reauthorize?.();
        sent += 1;
        return await Promise.resolve({
          kind: "answer",
          text: "NO_SKILL",
          model: "test/model",
        });
      },
      embedders: {
        model: null,
        embed: async () => await Promise.resolve({ kind: "unavailable" }),
      },
      handOvers: {
        handOver: async (sources) =>
          await Promise.resolve(
            sources.map(() => ({ kind: "nothing" as const }))
          ),
      },
      contextTokens: null,
      proposalSources: async () => {
        await leaveTeam(teamId, ada.userId);
        return before.map(({ id }) => `run:${id}`);
      },
    });
    const lost = {
      sent,
      draft: await draftRuns(),
      listed: await proposedFrom(ada.api, workflow.id),
      added: await outcome(ada.api.skills.acceptProposal(proposal?.key ?? "")),
    };
    await joinTeam(teamId, ada.userId);
    const back = await proposedFrom(ada.api, workflow.id);
    expect({
      before: before.map(({ id }) => id),
      basis: proposal?.basis.runs.map(({ id }) => id),
      lost,
      back: back.map(({ key }) => key),
    }).toStrictEqual({
      before: ids,
      basis: ids,
      lost: { sent: 0, draft: [], listed: [], added: "skills.not_found" },
      back: [proposal?.key],
    });
  });

  it("finds a later actionable draft past a page of skills already in use", async () => {
    const taken = `weekly-report-${unique()}`;
    const available = `monthly-report-${unique()}`;
    let name = taken;
    await draftingProvider(() => name);
    const builder = await person("builder");
    const ada = await person("user");
    const workflow = await workflowOf(builder.by, [ada.userId]);
    await runs(ada.by, workflow.id, 5);
    const store = ownStore(ada.userId);
    const queue = async (prefix: string) => {
      await store.proposeSkill({
        person: ada.userId,
        key: prefix.repeat(64),
        about: workflow.name,
        subject: `${workflow.id}@1`,
      });
    };
    await Promise.all(["1", "2", "3", "4"].map(queue));
    await handedOver(ada.userId);
    const early = await ada.api.skills.proposals();
    expect(early.length).toBeGreaterThanOrEqual(4);
    await saveReport(ada.api, taken)("My way.");
    name = available;
    await queue("f");
    await handedOver(ada.userId);
    const later = await ada.api.skills.proposals();
    expect(later).toMatchObject([{ name: available }]);
    await expect(ada.api.skills.suggestedSkill()).resolves.toBe(later[0]?.key);
  });

  it("never shows or adds a proposal named as a skill of the person's own, which keeps its text", async () => {
    const name = `weekly-report-${unique()}`;
    const { drafted } = await draftingProvider(name);
    const [builder, ada] = await Promise.all([
      person("builder"),
      person("user"),
    ]);
    const mine = `---\nname: ${name}\ndescription: My own way.\n---\nMine.\n`;
    const workflow = await workflowOf(builder.by, [ada.userId]);
    await runs(ada.by, workflow.id, 5);
    const [proposal] = await proposedFrom(ada.api, workflow.id);
    // The person saves their own skill after opening the proposal.
    await ada.api.skills.save(mine);
    const adds = await outcome(
      ada.api.skills.acceptProposal(proposal?.key ?? "")
    );
    const { own } = await ada.api.skills.overview();
    const { text } = await ada.api.skills.read("own", name);
    expect({
      draftsAsked: drafted().length,
      proposed: await proposedFrom(ada.api, workflow.id),
      suggested: await ada.api.skills.suggestedSkill(),
      adds,
      own: own
        .filter((skill) => skill.name === name)
        .map(({ version }) => version),
      text,
    }).toStrictEqual({
      draftsAsked: 1,
      proposed: [],
      suggested: null,
      adds: "skills.name_taken",
      own: [1],
      text: mine,
    });
  });

  it("never writes a draft over a skill of its name, though the person saves one or accepts another of it at the same moment", async () => {
    const name = `weekly-report-${unique()}`;
    await draftingProvider(name, { numbered: true });
    const [builder, ada] = await Promise.all([
      person("builder"),
      person("user"),
    ]);
    // Two workflows, each proposing a draft of the same name, other text.
    const [first, second] = [
      await workflowOf(builder.by, [ada.userId]),
      await workflowOf(builder.by, [ada.userId]),
    ];
    await runs(ada.by, first.id, 5);
    await runs(ada.by, second.id, 5);
    const [one] = await proposedFrom(ada.api, first.id);
    const [two] = await proposedFrom(ada.api, second.id);
    const mine = `---\nname: ${name}\ndescription: My own way.\n---\nMine.\n`;
    // Both accepted, and her own saved in another tab, all at once.
    const [acceptedOne, acceptedTwo, saved] = await Promise.all([
      outcome(ada.api.skills.acceptProposal(one?.key ?? "")),
      outcome(ada.api.skills.acceptProposal(two?.key ?? "")),
      outcome(ada.api.skills.save(mine)),
    ]);
    const { own } = await ada.api.skills.overview();
    const { text, version } = await ada.api.skills.read("own", name);
    const outcomes = [acceptedOne, acceptedTwo];
    expect({
      distinct: one !== undefined && two !== undefined && one.text !== two.text,
      saved,
      // At most one draft landed, and only where nothing of the name was:
      // her save, always hers to make, is the current text either way.
      accepted: outcomes.filter((each) => each === "ok").length <= 1,
      refused: outcomes.every((each) =>
        ["ok", "skills.name_taken"].includes(each)
      ),
      // A draft that landed is version 1; her save made the next.
      versions: version === (outcomes.includes("ok") ? 2 : 1),
      listed: own.filter((skill) => skill.name === name).length,
      text,
    }).toStrictEqual({
      distinct: true,
      saved: "ok",
      accepted: true,
      refused: true,
      versions: true,
      listed: 1,
      text: mine,
    });
  });

  it.each(["dismissal", "team revocation"])(
    "refuses acceptance after %s while the skill file is being saved",
    async (event) => {
      const name = `weekly-report-${unique()}`;
      await draftingProvider(name);
      const builder = await person("builder");
      const ada = await person("user");
      const workflow = await workflowOf(builder.by, [ada.userId]);
      await runs(ada.by, workflow.id, 5);
      const teamId =
        event === "team revocation"
          ? await connectMail(workflow.id, builder.userId, ada.userId)
          : undefined;
      const [proposal] = await proposedFrom(ada.api, workflow.id);
      if (!proposal) {
        throw new Error("Expected an open proposal");
      }
      const accepted = await acceptDuring(ada, proposal.key, async () => {
        await (teamId === undefined
          ? ada.api.skills.dismissProposal(proposal.key)
          : leaveTeam(teamId, ada.userId));
      });
      // Restoring access reveals the same open draft unless it was dismissed.
      if (teamId !== undefined) {
        await joinTeam(teamId, ada.userId);
      }
      expect({
        accepted,
        usable: await usableIn(ada.userId, name),
        proposed: await proposedFrom(ada.api, workflow.id),
      }).toStrictEqual({
        accepted: "skills.not_found",
        usable: [],
        proposed: teamId === undefined ? [] : [proposal],
      });
    }
  );

  it("draws a proposal only from runs that still have their details: what retention erased is never among its runs", async () => {
    const { drafted } = await draftingProvider(`weekly-report-${unique()}`);
    const [builder, ada] = await Promise.all([
      person("builder"),
      person("user"),
    ]);
    const workflow = await workflowOf(builder.by, [ada.userId]);
    // Two older runs, then their details removed and their sources erased
    // by run retention's own sweep, as for runs past the retention.
    const old = await runs(ada.by, workflow.id, 2);
    await sweepWorkflowStartDetails(env, new Date(), new Date());
    await handedOver(ada.userId);
    // Three newer: the latest five ended include the two older.
    const newer = await runs(ada.by, workflow.id, 3);
    const afterThree = await proposedFrom(ada.api, workflow.id);
    const draftsAfterThree = drafted().length;
    const naming = await runInDurableObject(
      ownStore(ada.userId),
      (_store, state) =>
        old.map(
          (id) =>
            state.storage.sql
              .exec<{ count: number }>(
                `SELECT
                  (SELECT count(*) FROM skill_proposals WHERE rests_on LIKE ?1)
                  + (SELECT count(*) FROM proposal_sources WHERE source = ?2)
                  + (SELECT count(*) FROM work_items WHERE payload LIKE ?1)
                  AS count`,
                `%${id}%`,
                `run:${id}`
              )
              .one().count
        )
    );
    // Two more: five with their details, which propose.
    const latest = await runs(ada.by, workflow.id, 2);
    const [proposal] = await proposedFrom(ada.api, workflow.id);
    expect({
      afterThree,
      draftsAfterThree,
      naming,
      runs: proposal?.basis.runs.map(({ id }) => id),
    }).toStrictEqual({
      afterThree: [],
      draftsAfterThree: 0,
      naming: [0, 0],
      runs: [...latest, ...newer],
    });
  });

  it("drafts nothing from a run past the retention that wasn't swept yet, though the Brain still holds it", async () => {
    const { drafted } = await draftingProvider(`weekly-report-${unique()}`);
    const [builder, ada] = await Promise.all([
      person("builder"),
      person("user"),
    ]);
    const workflow = await workflowOf(builder.by, [ada.userId]);
    // A run of hers that ended a year ago, past the retention, which no
    // sweep has reached: its details kept, and its source still in her own
    // store, as the hand-over left it.
    const [old = ""] = await oldStarts(ada.by, workflow.id, 1, true);
    await addSource(env, {
      source: { producer: "run", id: old },
      change: "end",
      text: "Workflow run completed.\n\nOld result.",
      readers: { kind: "owner", personId: ada.userId },
    });
    // Four more that succeed: the latest five ended hold the old one.
    await runs(ada.by, workflow.id, 4);
    expect({
      draftsAsked: drafted().length,
      proposed: await proposedFrom(ada.api, workflow.id),
    }).toStrictEqual({ draftsAsked: 0, proposed: [] });
  });

  it("neither shows nor adds a saved proposal once a run it rests on is past the retention, though no sweep has run yet", async () => {
    const name = `weekly-report-${unique()}`;
    const [builder, ada] = await Promise.all([
      person("builder"),
      person("user"),
    ]);
    const workflow = await workflowOf(builder.by, [ada.userId]);
    await draftingProvider(name);
    await runs(ada.by, workflow.id, 5);
    const [proposal] = await proposedFrom(ada.api, workflow.id);
    if (!proposal) {
      throw new Error("Expected an open proposal");
    }
    // Move past retention without sweeping or expiring the session we
    // used to obtain this exact decision key.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 365 * 86_400_000 });
    try {
      const by = identityOf(ada.by);
      const saved = await ownStore(ada.userId).skillProposals({
        reader: { person: ada.userId, groups: [] },
      });
      expect({
        saved: saved.map(({ text }) => text),
        proposed: await skillProposalsFor(env, by),
        adds: await outcome(acceptProposal(env, by, proposal.key)),
        dismisses: await outcome(dismissProposal(env, by, proposal.key)),
      }).toStrictEqual({
        saved: [proposal.text],
        proposed: [],
        adds: "skills.not_found",
        dismisses: "skills.not_found",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a dismissed proposal away for its version, and proposes again for a new one", async () => {
    const { drafted } = await draftingProvider(`weekly-report-${unique()}`);
    const [builder, ada] = await Promise.all([
      person("builder"),
      person("user"),
    ]);
    const workflow = await workflowOf(builder.by, [ada.userId]);
    await runs(ada.by, workflow.id, 5);
    const [first] = await proposedFrom(ada.api, workflow.id);
    await ada.api.skills.dismissProposal(first?.key ?? "");
    const dismissed = await proposedFrom(ada.api, workflow.id);
    await runs(ada.by, workflow.id, 1);
    const sixth = await proposedFrom(ada.api, workflow.id);
    await publishDefinition(
      env,
      builder.by,
      workflow.id,
      pickyDefinition(" again")
    );
    await runs(ada.by, workflow.id, 5, { version: 2 });
    const second = await proposedFrom(ada.api, workflow.id);
    expect({
      dismissed,
      sixth,
      again: await outcome(ada.api.skills.dismissProposal(first?.key ?? "")),
      versions: second.map(({ basis }) => basis.version),
      draftsAsked: drafted().length,
    }).toStrictEqual({
      dismissed: [],
      sixth: [],
      again: "skills.not_found",
      versions: [2],
      draftsAsked: 2,
    });
  });

  it("lists a proposal only while its person still holds every run it rests on, decided after connect answers", async () => {
    const name = `weekly-report-${unique()}`;
    await draftingProvider(name, { numbered: true });
    const [builder, admin, ada] = await Promise.all([
      person("builder"),
      person("admin"),
      person("user"),
    ]);
    // Two workflows, each proposing a draft of the same name.
    const [mailing, plain] = [
      await workflowOf(builder.by, [ada.userId]),
      await workflowOf(builder.by, [ada.userId]),
    ];
    await runs(ada.by, mailing.id, 5);
    await runs(ada.by, plain.id, 5);
    // A source everyone may read: whether Ada may read the mailing
    // workflow's sources waits on connect alone.
    const mail = await appConnection([], mailWithSearch, {
      audience: "everyone",
    });
    await storedGrant(
      { type: "workflow", id: mailing.id },
      { type: "connection", id: mail.id },
      ["mail.search"],
      "MAIL"
    );
    const by = identityOf(ada.by);
    const gate = { failing: false, armed: false, held: false, released: false };
    const listed = async () => {
      const proposals = await skillProposalsFor(connectGated(gate), by);
      return proposals
        .flatMap(({ basis }) =>
          basis.kind === "workflow" ? [basis.workflow.id] : []
        )
        .toSorted();
    };
    const both = await listed();
    // Connect can't name the connection's owner: only the proposal
    // resting on it is hidden, not the other of its name.
    gate.failing = true;
    const unreachable = await listed();
    gate.failing = false;
    // Ada's lookup waits on connect, and the mail connection is closed to
    // everyone meanwhile: only the proposal resting on it is hidden, until
    // it opens again.
    gate.armed = true;
    const narrowing = listed();
    await vi.waitUntil(() => gate.held, { timeout: 10_000 });
    await chooseAudience(admin.api, mail.id, { kind: "nobody" });
    gate.released = true;
    const narrowed = await narrowing;
    await chooseAudience(admin.api, mail.id, { kind: "everyone" });
    const reopened = await listed();
    // Again, and the plain workflow is unshared from her meanwhile.
    Object.assign(gate, { armed: true, held: false, released: false });
    const unsharing = listed();
    await vi.waitUntil(() => gate.held, { timeout: 10_000 });
    await unshareWorkflowResource(env, builder.by, plain.id, {
      type: "person",
      id: ada.userId,
    });
    gate.released = true;
    const unshared = await unsharing;
    // Again, and she is removed from the organization meanwhile.
    Object.assign(gate, { armed: true, held: false, released: false });
    const removing = listed();
    await vi.waitUntil(() => gate.held, { timeout: 10_000 });
    await admin.api.members.remove(ada.userId);
    gate.released = true;
    expect({
      both,
      unreachable,
      narrowed,
      reopened,
      unshared,
      removed: await removing,
    }).toStrictEqual({
      both: [mailing.id, plain.id].toSorted(),
      unreachable: [plain.id],
      narrowed: [plain.id],
      reopened: [mailing.id, plain.id].toSorted(),
      unshared: [mailing.id],
      removed: [],
    });
  });

  it("neither drafts from nor adds a proposal whose source is narrowed while connect names its owner", async () => {
    const name = `weekly-report-${unique()}`;
    await draftingProvider(name);
    const [builder, admin, ada] = await Promise.all([
      person("builder"),
      person("admin"),
      person("user"),
    ]);
    const workflow = await workflowOf(builder.by, [ada.userId]);
    const ids = await runs(ada.by, workflow.id, 5);
    const mail = await appConnection([], mailWithSearch, {
      audience: "everyone",
    });
    await storedGrant(
      { type: "workflow", id: workflow.id },
      { type: "connection", id: mail.id },
      ["mail.search"],
      "MAIL"
    );
    const [proposal] = await proposedFrom(ada.api, workflow.id);
    const gate = { failing: false, armed: false, held: false, released: false };
    /** `act`, while its next lookup of owners waits and the mail is closed to everyone. */
    const narrowedDuring = async <T>(act: () => Promise<T>): Promise<T> => {
      Object.assign(gate, { armed: true, held: false, released: false });
      const acting = act();
      await vi.waitUntil(() => gate.held, { timeout: 10_000 });
      await chooseAudience(admin.api, mail.id, { kind: "nobody" });
      gate.released = true;
      const done = await acting;
      await chooseAudience(admin.api, mail.id, { kind: "everyone" });
      return done;
    };
    // Her own store asks connect through the gate when it checks the runs
    // again: just before it asks the model for a draft, and as it saves a
    // proposal as her skill, after core decided it.
    const store = ownStore(ada.userId);
    await runInDurableObject(store, (instance) => {
      Reflect.set(
        objectIn(instance),
        "personalAccess",
        personalSourceAccess(connectGated(gate))
      );
    });
    const { drafted } = await draftingProvider(name, { decline: true });
    const { ask } = await alarmHostOf(
      env,
      store.id.name,
      async (personId, subject) => await proposalRunsFor(env, personId, subject)
    );
    /** How many times her store asks the model for a draft under `key`. */
    const draftsSent = async (key: string): Promise<number> => {
      await store.proposeSkill({
        person: ada.userId,
        key,
        about: workflow.name,
        subject: `${workflow.id}@1`,
      });
      const before = drafted().length;
      await store.work({
        at: new Date(),
        ask,
        embedders: {
          model: null,
          embed: async () => await Promise.resolve({ kind: "unavailable" }),
        },
        handOvers: {
          handOver: async (sources) =>
            await Promise.resolve(
              sources.map(() => ({ kind: "nothing" as const }))
            ),
        },
        contextTokens: null,
        proposalSources: async () =>
          await Promise.resolve(ids.map((id) => `run:${id}`)),
      });
      return drafted().length - before;
    };
    const drafting = await narrowedDuring(
      async () => await draftsSent("c".repeat(64))
    );
    const adding = await narrowedDuring(
      async () =>
        await outcome(acceptProposal(env, identityOf(ada.by), proposal?.key))
    );
    // Open all along: drafted, and still proposed.
    const open = await draftsSent("d".repeat(64));
    const listed = await proposedFrom(ada.api, workflow.id);
    expect({
      drafting,
      adding,
      open,
      listed: listed.map(({ key }) => key),
    }).toStrictEqual({
      drafting: 0,
      adding: "skills.not_found",
      open: 1,
      listed: [proposal?.key],
    });
  });
});
