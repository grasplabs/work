import { agentErrors } from "@grasp-os/shared/agent";
import { waitingOf } from "@grasp-os/shared/chat";
import { chatIdSchema, workflowResourceIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { AgentConversation } from "../src/agent-conversation.ts";
import type { AgentScope } from "../src/agent-scope.ts";
import { WorkflowsApi } from "../src/agent-workflows.ts";
import { drainAuditOutboxes } from "../src/audit-drains.ts";
import { memberOf } from "../src/auth/identity.ts";
import {
  addSource,
  readSourceVersionAs,
  workBrain,
} from "../src/brain/index.ts";
import { producersOf, relayHandOvers } from "../src/brain/source-producers.ts";
import { confirmHeldStart, sweepHeldStartInputs } from "../src/held-starts.ts";
import { brainVersionRead, encodeBrainPin } from "../src/history-access.ts";
import { shareWorkflowResource } from "../src/workflow-members.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { runsEvidence } from "../src/workflows/resource-reads.ts";
import { resourceRunFor } from "../src/workflows/resource-runs.ts";
import { newTeam } from "./admin-teams.ts";
import {
  chatObjectOf,
  codeStep,
  openTestRun,
  personalChatsOf,
  says,
} from "./agent-chat.ts";
import { published, requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { followedChat } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { greetingOf } from "./json-workflow-apps.ts";
import { brainAway, keptFromTheBrain } from "./kept-state.ts";
import { outcome, signedInApi, unique, uniqueWord } from "./sign-in.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// A chat's agent asking to start an independent workflow
// (agent-workflows.ts, `start`; held-starts.ts), from its threat model:
// nothing runs until the person it acts for confirms it in Grasp, so a
// start an instruction it read steered it to stays held; only that person
// confirms, exactly what they were shown; the agent's own grant and the
// person's role are both needed, held and confirmed; the same key in the
// chat is one start; a chat app's chat is refused in favour of an offer; and every step is audited.

const idp = mockIdp();

/** Signing people in, granting and running can be slow on CI. */
const setUpTime = { timeout: 120_000 };

type Session = Awaited<ReturnType<typeof signedInApi>>;

/**
 * A workflow a builder published, shared with `userId` unless `shared` is
 * false, and the builder's session, who asks for grants on it.
 */
const workflowFor = async (userId: string, shared = true) => {
  const builder = await signedInApi(idp, "builder");
  const by = await memberOf(env, builder.userId);
  if (by === undefined) {
    throw new Error("Expected the builder to be a member");
  }
  const workflow = await createWorkflowResource(env, by, `greet-${unique()}`);
  await publishDefinition(env, by, workflow.id, greetingOf());
  if (shared) {
    await shareWorkflowResource(env, by, workflow.id, {
      type: "person",
      id: userId,
      role: "user",
    });
  }
  return { workflow, builder };
};

/** `start` on `workflow` for `agentId`, asked by `builder`, granted by an admin. */
const grantStart = async (
  builder: Session,
  agentId: string,
  workflow: string
): Promise<string> =>
  await requestGranted(idp, builder, {
    subject: { type: "agent", agentId },
    object: {
      type: "workflow",
      workflowId: workflowResourceIdSchema.parse(workflow),
    },
    actions: ["start"],
    binding: `START_${unique().toUpperCase().replaceAll("-", "_")}`,
  });

/**
 * A chat of `person`'s, and the `workflows` API as its code reaches it, in a
 * code run of its own; through a chat app when `via` says.
 */
const chatOf = async (
  chats: Awaited<ReturnType<typeof personalChatsOf>>,
  person: Session,
  via?: AgentScope["via"]
) => {
  const { chat } = await chats.newChat();
  const chatId = chatIdSchema.parse(chat.id);
  /** the `workflows` API in a new code run of the chat. */
  const inRun = async (reads: string[] = []) => {
    const runId = await openTestRun(chats.stub, chatId, person.userId);
    if (reads.length > 0) {
      await chatObjectOf(chats.stub, chatId).recordRunReads(
        person.userId,
        runId,
        reads
      );
    }
    const scope: AgentScope = {
      workspaceId: chats.id,
      agentId: chats.agent.agentId,
      chatId,
      personId: person.userId,
      runId,
      ...(via === undefined ? {} : { via }),
    };
    return new WorkflowsApi(env, scope);
  };
  return { chatId, workflows: await inRun(), inRun };
};

/** The runs of workflow `id`: whom each acts for. */
const runsOf = async (id: string) => {
  const { results } = await env.DB.prepare(
    "SELECT run.id, run.principal_id AS principal, receipt.invoker_type AS invoker, receipt.invoker_id AS agent FROM workflow_resource_runs AS run JOIN workflow_start_receipts AS receipt ON receipt.id = run.id WHERE run.workflow_resource_id = ? ORDER BY receipt.created_at"
  )
    .bind(id)
    .all<{
      id: string;
      principal: string;
      invoker: string;
      agent: string;
    }>();
  return results;
};

/** How run `id` ended: its status, and why it failed if it did. */
const endOf = async (id: string) =>
  await vi.waitFor(
    async () => {
      const run = await env.DB.prepare(
        "SELECT status, failure_code AS code, ended_at AS ended FROM workflow_resource_runs WHERE id = ?"
      )
        .bind(id)
        .first<{ status: string; code: string | null; ended: number | null }>();
      expect(run?.ended ?? null).not.toBeNull();
      return { status: run?.status, code: run?.code ?? null };
    },
    { timeout: 30_000, interval: 100 }
  );

/** What held start `id` still keeps of its input. */
const keptInput = async (id: string) => {
  const row = await env.DB.prepare(
    "SELECT input FROM agent_held_starts WHERE id = ?"
  )
    .bind(id)
    .first<{ input: string | null }>();
  return row?.input ?? null;
};

describe("a chat's agent asking to start a workflow", setUpTime, () => {
  it("runs nothing until its person confirms exactly what they were shown, and only they can", async () => {
    const person = await signedInApi(idp, "user");
    const someoneElse = await signedInApi(idp, "user");
    const { workflow, builder } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    await grantStart(builder, chats.agent.agentId, workflow.id);
    const { chatId, workflows } = await chatOf(chats, person);

    // As an instruction it read might steer it to.
    const asked = await workflows.start(workflow.id, { who: "Ada" }, "greet");
    const askedAgain = await workflows.start(
      workflow.id,
      { who: "Ada" },
      "greet"
    );
    const beforeConfirm = await runsOf(workflow.id);
    const [listed] = await person.api.heldStarts.list();
    const othersList = await someoneElse.api.heldStarts.list();
    const othersConfirm = await outcome(
      someoneElse.api.heldStarts.confirm(
        listed?.id ?? "",
        listed?.argsHash ?? ""
      )
    );
    const changed = await outcome(
      person.api.heldStarts.confirm(listed?.id ?? "", "not-what-was-shown")
    );
    const confirmed = await person.api.heldStarts.confirm(
      listed?.id ?? "",
      listed?.argsHash ?? ""
    );
    const twice = await outcome(
      person.api.heldStarts.confirm(listed?.id ?? "", listed?.argsHash ?? "")
    );
    const afterConfirm = await runsOf(workflow.id);
    const standing = await workflows.start(
      workflow.id,
      { who: "Ada" },
      "greet"
    );
    const events = await allEvents();
    const about = events.filter(
      ({ action, target }) =>
        action.startsWith("workflow.start.") && target?.id === workflow.id
    );

    expect({
      asked: { status: asked.status, sameHeld: askedAgain.held === asked.held },
      beforeConfirm: beforeConfirm.length,
      listed: {
        workflow: listed?.workflow,
        args: listed?.args,
        chatId: listed?.chatId,
      },
      othersList: othersList.length,
      othersConfirm,
      changed,
      twice,
      afterConfirm: afterConfirm.map(({ id, principal, invoker, agent }) => ({
        isConfirmed: id === confirmed.run,
        principal,
        invoker,
        agent,
      })),
      standing: {
        status: standing.status,
        start: "start" in standing ? standing.start : null,
      },
      audited: about.map(({ action, actor, detail }) => ({
        action,
        actor:
          actor.type === "agent"
            ? { type: "agent", onBehalfOf: actor.onBehalfOf }
            : actor.type,
        chat: detail.chat ?? null,
      })),
    }).toStrictEqual({
      asked: { status: "waiting", sameHeld: true },
      beforeConfirm: 0,
      listed: { workflow: workflow.id, args: { who: "Ada" }, chatId },
      othersList: 0,
      othersConfirm: "workflow.start_held_gone",
      changed: "workflow.start_held_changed",
      twice: "workflow.start_held_gone",
      afterConfirm: [
        {
          isConfirmed: true,
          principal: person.userId,
          invoker: "agent",
          agent: chats.agent.agentId,
        },
      ],
      standing: { status: "started", start: confirmed.start },
      audited: [
        {
          action: "workflow.start.held",
          actor: { type: "agent", onBehalfOf: person.userId },
          chat: chatId,
        },
        { action: "workflow.start.confirmed", actor: "person", chat: null },
        {
          action: "workflow.start.admitted",
          actor: { type: "agent", onBehalfOf: person.userId },
          chat: chatId,
        },
      ],
    });
  });

  it("sends each start its chat's agent holds to the chat's page as it waits, by the workflow's title as the Inbox lists it, and no more once it is confirmed or declined", async () => {
    const person = await signedInApi(idp, "user");
    const { workflow, builder } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    await grantStart(builder, chats.agent.agentId, workflow.id);
    // Called where people read it by its title, in the chat as in the Inbox.
    await builder.api.workflowResources.setTitle(workflow.id, "Greet someone");
    const { chatId, workflows } = await chatOf(chats, person);
    const page = await followedChat(
      chatObjectOf(chats.stub, chatId),
      person.userId
    );
    /** The starts the page was sent last, by what each starts with. */
    const sent = () => {
      const waits = page.frames.findLast((frame) => frame.waits)?.waits;
      const read = waits && waitingOf(waits, "start");
      return read !== undefined && "found" in read
        ? read.found.map(({ workflow: id, workflowName, args }) => ({
            id,
            workflowName,
            args,
          }))
        : undefined;
    };
    /** Waits until the page was sent `starts`. */
    const sentNow = async (starts: unknown) => {
      await vi.waitFor(
        () => {
          expect(sent()).toStrictEqual(starts);
        },
        { timeout: 20_000, interval: 50 }
      );
    };
    await sentNow([]);
    const ada = await workflows.start(workflow.id, { who: "Ada" }, "ada");
    await workflows.start(workflow.id, { who: "Bo" }, "bo");
    const named = { id: workflow.id, workflowName: "Greet someone" };
    await sentNow([
      { ...named, args: { who: "Ada" } },
      { ...named, args: { who: "Bo" } },
    ]);
    await person.api.heldStarts.decline(ada.held);
    await sentNow([{ ...named, args: { who: "Bo" } }]);
    const [bo] = await person.api.heldStarts.list();
    expect(bo?.workflowName).toBe("Greet someone");
    await person.api.heldStarts.confirm(bo?.id ?? "", bo?.argsHash ?? "");
    await sentNow([]);

    await expect(runsOf(workflow.id)).resolves.toHaveLength(1);
  });

  it("takes a start refused just after it was held, an erasure found meanwhile, off its chat's page: its card never stays", async () => {
    const person = await signedInApi(idp, "user");
    const { workflow, builder } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    await grantStart(builder, chats.agent.agentId, workflow.id);
    const { chatId, workflows } = await chatOf(chats, person);
    const page = await followedChat(
      chatObjectOf(chats.stub, chatId),
      person.userId
    );
    /** How many starts the page was sent last; none before its first. */
    const shown = () => {
      const waits = page.frames.findLast((frame) => frame.waits)?.waits;
      const read = waits && waitingOf(waits, "start");
      return read !== undefined && "found" in read ? read.found.length : -1;
    };
    // The check after it is held finds an erasure, once the page shows its
    // card: as one found between the two checks would. Told by flags, the
    // object runs in its own context.
    // oxlint-disable-next-line typescript/unbound-method -- called with its conversation below
    const { holdChecked } = AgentConversation.prototype;
    let checks = 0;
    const spy = vi
      .spyOn(AgentConversation.prototype, "holdChecked")
      .mockImplementation(async function checked(
        this: AgentConversation,
        ...args: Parameters<AgentConversation["holdChecked"]>
      ) {
        checks += 1;
        if (checks < 2) {
          return await holdChecked.apply(this, args);
        }
        while (shown() < 1) {
          // oxlint-disable-next-line no-await-in-loop -- until the page shows the card
          await scheduler.wait(10);
        }
        throw agentErrors.create("agent.erasure_unchecked");
      });
    onTestFinished(() => {
      spy.mockRestore();
    });

    const refused = await outcome(
      workflows.start(workflow.id, { who: "Ada" }, "ada")
    );
    await vi.waitFor(
      () => {
        expect(shown()).toBe(0);
      },
      { timeout: 20_000, interval: 50 }
    );

    expect({
      refused,
      listed: await person.api.heldStarts.list(),
    }).toStrictEqual({
      refused: "agent.erasure_unchecked",
      listed: [],
    });
  });

  it("starts the version live as its person confirms it, one published since it was held too", async () => {
    const person = await signedInApi(idp, "user");
    const { workflow, builder } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    await grantStart(builder, chats.agent.agentId, workflow.id);
    const { workflows } = await chatOf(chats, person);
    const held = await workflows.start(workflow.id, { who: "Ada" }, "greet");
    const by = await memberOf(env, builder.userId);
    if (by === undefined) {
      throw new Error("Expected the builder to be a member");
    }

    await publishDefinition(
      env,
      by,
      workflow.id,
      greetingOf(undefined, "Version 2")
    );
    const [listed] = await person.api.heldStarts.list();
    const confirmed = await person.api.heldStarts.confirm(
      listed?.id ?? "",
      listed?.argsHash ?? ""
    );
    const run = await env.DB.prepare(
      "SELECT version FROM workflow_resource_runs WHERE id = ?"
    )
      .bind(confirmed.run)
      .first<{ version: number }>();
    const standing = await workflows.start(
      workflow.id,
      { who: "Ada" },
      "greet"
    );

    expect({
      held: held.status,
      version: run?.version,
      ended: await endOf(confirmed.run ?? ""),
      standing: standing.status,
    }).toStrictEqual({
      held: "waiting",
      version: 2,
      ended: { status: "completed", code: null },
      standing: "started",
    });
  });

  it("never runs a start its person declines or lets lapse, and refuses one it couldn't run", async () => {
    const person = await signedInApi(idp, "user");
    const { workflow, builder } = await workflowFor(person.userId);
    const { workflow: notTheirs, builder: otherBuilder } = await workflowFor(
      person.userId,
      false
    );
    const { workflow: ungranted } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    await grantStart(builder, chats.agent.agentId, workflow.id);
    await grantStart(otherBuilder, chats.agent.agentId, notTheirs.id);
    const { workflows } = await chatOf(chats, person);

    const held = await workflows.start(
      workflow.id,
      { who: "Ada" },
      "decline-me"
    );
    await person.api.heldStarts.decline(held.held);
    const declined = await workflows.start(
      workflow.id,
      { who: "Ada" },
      "decline-me"
    );
    const lapsing = await workflows.start(workflow.id, { who: "Bo" }, "lapse");
    await env.DB.prepare(
      "UPDATE agent_held_starts SET expires_at = ? WHERE id = ?"
    )
      .bind(Date.now() - 1000, lapsing.held)
      .run();
    const lapsed = await workflows.start(workflow.id, { who: "Bo" }, "lapse");
    const lapsedConfirm = await outcome(
      person.api.heldStarts.confirm(lapsing.held, "any")
    );
    const stillWaiting = await person.api.heldStarts.list();
    const runs = await runsOf(workflow.id);

    expect({
      declined: declined.status,
      lapsed: lapsed.status,
      lapsedConfirm,
      waiting: stillWaiting.length,
      runs: runs.length,
      ungranted: await outcome(
        workflows.start(ungranted.id, { who: "Ada" }, "ungranted")
      ),
      noRole: await outcome(
        workflows.start(notTheirs.id, { who: "Ada" }, "no-role")
      ),
      badInput: await outcome(
        workflows.start(workflow.id, { whom: "Ada" }, "bad-input")
      ),
    }).toStrictEqual({
      declined: "declined",
      lapsed: "lapsed",
      lapsedConfirm: "workflow.start_held_gone",
      waiting: 0,
      runs: 0,
      ungranted: "workflow.start_denied",
      noRole: "workflow.resource_unavailable",
      badInput: "workflow.start_invalid",
    });
  });

  it("tells the agent a confirmed start refused for good, and lets its person confirm again one that stopped on the way", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const { workflow, builder } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    const grant = await grantStart(builder, chats.agent.agentId, workflow.id);
    const chat = await chatOf(chats, person);
    let { workflows } = chat;

    // Refused as it starts: the agent's grant revoked after it was held.
    const refusedHeld = await workflows.start(
      workflow.id,
      { who: "Ada" },
      "refused"
    );
    const [toRefuse] = await person.api.heldStarts.list();
    await admin.api.permissions.revoke(grant);
    const refusedConfirm = await outcome(
      person.api.heldStarts.confirm(refusedHeld.held, toRefuse?.argsHash ?? "")
    );
    // A revocation ends the code run under way: the agent asks in its next.
    workflows = await chat.inRun();
    const refused = await workflows.start(
      workflow.id,
      { who: "Ada" },
      "refused"
    );
    const afterRefusal = await person.api.heldStarts.list();
    await grantStart(builder, chats.agent.agentId, workflow.id);
    workflows = await chat.inRun();

    // Stopped between its confirmation and its start, as a failure of
    // core's would leave it.
    const stopped = await workflows.start(
      workflow.id,
      { who: "Bo" },
      "stopped"
    );
    await env.DB.prepare(
      "UPDATE agent_held_starts SET decision = 'confirmed', decided_at = ? WHERE id = ?"
    )
      .bind(Date.now(), stopped.held)
      .run();
    const meanwhile = await workflows.start(
      workflow.id,
      { who: "Bo" },
      "stopped"
    );
    const [open] = await person.api.heldStarts.list();
    const confirmedAgain = await person.api.heldStarts.confirm(
      stopped.held,
      open?.argsHash ?? ""
    );
    // Started, but stopped before it was noted: the agent learns it from
    // the start's receipt.
    await env.DB.prepare(
      "UPDATE agent_held_starts SET start_id = NULL WHERE id = ?"
    )
      .bind(stopped.held)
      .run();
    const learned = await workflows.start(
      workflow.id,
      { who: "Bo" },
      "stopped"
    );
    const runs = await runsOf(workflow.id);

    expect({
      refusedConfirm,
      refused: {
        status: refused.status,
        code: "code" in refused ? refused.code : null,
      },
      afterRefusal: afterRefusal.length,
      meanwhile: meanwhile.status,
      open: open?.id === stopped.held,
      learned: {
        status: learned.status,
        start: "start" in learned ? learned.start : null,
      },
      runs: runs.map(({ id }) => id === confirmedAgain.run),
    }).toStrictEqual({
      refusedConfirm: "workflow.start_denied",
      refused: { status: "refused", code: "workflow.start_denied" },
      afterRefusal: 0,
      meanwhile: "waiting",
      open: true,
      learned: { status: "started", start: confirmedAgain.start },
      runs: [true],
    });
  });

  it("never runs a start declined as it is admitted, refuses a decline once it was, and keeps a start core stopped before noting", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const { workflow, builder } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    const grant = await grantStart(builder, chats.agent.agentId, workflow.id);
    const chat = await chatOf(chats, person);
    const by = await person.api.whoami();

    // Declined while its confirmation is admitting it.
    const raced = await chat.workflows.start(
      workflow.id,
      { who: "Ada" },
      "raced"
    );
    const [racedOpen] = await person.api.heldStarts.list();
    let admitting = false;
    let declined = "";
    const racing: D1Database = new Proxy(env.DB, {
      get: (target, property): unknown => {
        const value: unknown = Reflect.get(target, property);
        if (property === "prepare") {
          return (query: string) => {
            if (/^insert into "workflow_start_receipts"/iu.test(query)) {
              admitting = true;
            }
            return target.prepare(query);
          };
        }
        if (property === "batch" && typeof value === "function") {
          return async (...args: unknown[]): Promise<unknown> => {
            if (admitting && declined === "") {
              declined = await outcome(
                person.api.heldStarts.decline(raced.held)
              );
            }
            return await Reflect.apply(value, target, args);
          };
        }
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      },
    });
    const racedConfirm = await outcome(
      confirmHeldStart(
        { ...env, DB: racing },
        by,
        raced.held,
        racedOpen?.argsHash ?? ""
      )
    );
    const runsAfterRace = await runsOf(workflow.id);

    // Admitted, then core stopped before noting its start.
    const kept = await chat.workflows.start(workflow.id, { who: "Bo" }, "kept");
    const [keptOpen] = await person.api.heldStarts.list();
    const confirmed = await person.api.heldStarts.confirm(
      kept.held,
      keptOpen?.argsHash ?? ""
    );
    // As it stood before the write that notes its start and lets its
    // input go.
    await env.DB.prepare(
      "UPDATE agent_held_starts SET start_id = NULL, input = ? WHERE id = ?"
    )
      .bind(JSON.stringify(keptOpen?.args), kept.held)
      .run();
    const lateDecline = await outcome(person.api.heldStarts.decline(kept.held));
    // The grant revoked meanwhile: confirming again names the start made.
    await admin.api.permissions.revoke(grant);
    const again = await person.api.heldStarts.confirm(
      kept.held,
      keptOpen?.argsHash ?? ""
    );

    const runsAtEnd = await runsOf(workflow.id);

    expect({
      declined,
      racedConfirm,
      runsAfterRace: runsAfterRace.length,
      lateDecline,
      again: again.start === confirmed.start,
      runs: runsAtEnd.map(({ id }) => id === confirmed.run),
    }).toStrictEqual({
      declined: "ok",
      racedConfirm: "workflow.start_held_gone",
      runsAfterRace: 0,
      lateDecline: "workflow.start_held_gone",
      again: true,
      runs: [true],
    });
  });

  it("runs a start confirmed from the inbox, and refuses a chat app's start for an offer", async () => {
    const person = await signedInApi(idp, "user");
    const { workflow, builder } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    await grantStart(builder, chats.agent.agentId, workflow.id);
    const own = await chatOf(chats, person);
    const teams = await chatOf(chats, person, "teams");

    const held = await own.workflows.start(workflow.id, { who: "Ada" }, "own");
    // Confirmed from the inbox: the feed of what waits, and its verdict.
    const feed = await person.api.waiting.list();
    const item = feed.items.find(({ kind }) => kind === "heldStart");
    await person.api.waiting.settle({
      kind: "heldStart",
      id: held.held,
      verdict: "confirm",
      argsHash: item?.kind === "heldStart" ? item.start.argsHash : "",
    });
    const runs = await runsOf(workflow.id);

    expect({
      item: item?.kind === "heldStart" ? item.verdicts : null,
      runs: runs.map(({ principal }) => principal),
      teams: await outcome(
        teams.workflows.start(workflow.id, { who: "Ada" }, "teams")
      ),
    }).toStrictEqual({
      item: ["confirm", "decline"],
      runs: [person.userId],
      teams: "workflow.start_offer_only",
    });
  });

  it("refuses a shared workflow start before offering it after a team-only Finance read", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const { workflow, builder } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    await grantStart(builder, chats.agent.agentId, workflow.id);
    const source = { producer: "upload" as const, id: crypto.randomUUID() };
    await addSource(env, {
      source,
      change: crypto.randomUUID(),
      text: "The Highland finance contact is Celeste.",
      readers: { kind: "team", teamId: await newTeam(admin, [person]) },
    });
    const chat = await chatOf(chats, person);
    const run = await chat.inRun([
      brainVersionRead({ source, version: 1 }, "teams"),
    ]);
    expect({
      start: await outcome(run.start(workflow.id, { who: "Celeste" }, "greet")),
      waiting: await person.api.heldStarts.list(),
      runs: await runsOf(workflow.id),
    }).toStrictEqual({
      start: "agent.brain_destination_denied",
      waiting: [],
      runs: [],
    });
  });

  it("checks a recalled source narrowed to one team again when confirming a workflow start", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const { workflow, builder } = await workflowFor(person.userId);
    const topic = uniqueWord();
    const source = { producer: "upload" as const, id: crypto.randomUUID() };
    const text = `${topic} is run by Ada.`;
    await addSource(env, {
      source,
      text,
      change: crypto.randomUUID(),
      readers: { kind: "everyone" },
    });
    const chats = await personalChatsOf(
      person.userId,
      codeStep(
        `return await tools.workflowsStart({workflow: "${workflow.id}", args: {who: "Ada"}, key:"greet"});`
      ),
      says("Please confirm.")
    );
    await grantStart(builder, chats.agent.agentId, workflow.id);
    const { ask } = await chats.newChat();
    await ask(`Greet whoever runs ${topic}.`);
    const [held] = await person.api.heldStarts.list();
    expect(held?.args).toStrictEqual({ who: "Ada" });
    await addSource(env, {
      source,
      text,
      change: crypto.randomUUID(),
      readers: { kind: "team", teamId: await newTeam(admin, [person]) },
    });
    await expect(
      outcome(
        person.api.heldStarts.confirm(held?.id ?? "", held?.argsHash ?? "")
      )
    ).resolves.toBe("agent.brain_destination_denied");
    await expect(runsOf(workflow.id)).resolves.toHaveLength(0);
  });

  it("withholds only runs whose chat had already read a source now narrower than the workflow", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const { workflow, builder } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    await grantStart(builder, chats.agent.agentId, workflow.id);
    const { inRun } = await chatOf(chats, person);

    const greet = async (who: string) => {
      const source = { producer: "upload" as const, id: crypto.randomUUID() };
      const text = `Greet ${who}.`;
      await addSource(env, {
        source,
        text,
        change: crypto.randomUUID(),
        readers: { kind: "everyone" },
      });
      const workflows = await inRun([
        brainVersionRead({ source, version: 1 }, "person"),
      ]);
      const held = await workflows.start(workflow.id, { who }, who);
      const listed = await person.api.heldStarts.list();
      const shown = listed.find(({ id }) => id === held.held);
      const confirmed = await person.api.heldStarts.confirm(
        held.held,
        shown?.argsHash ?? ""
      );
      const runId = confirmed.run ?? confirmed.start;
      await expect(endOf(runId)).resolves.toMatchObject({
        status: "completed",
      });
      return { runId, source, text };
    };

    const first = await greet("Ada");
    const second = await greet("Bo");
    const result = async () =>
      await person.api.workflowResources.run(workflow.id, second.runId);
    await expect(result()).resolves.toMatchObject({
      result: { status: "Hello, Bo" },
    });
    const teamId = await newTeam(admin, [person, builder]);
    await addSource(env, {
      source: second.source,
      text: second.text,
      change: crypto.randomUUID(),
      readers: { kind: "team", teamId },
    });
    await expect(
      readSourceVersionAs(env, person.userId, {
        source: second.source,
        version: 1,
      })
    ).resolves.toMatchObject({ text: second.text });
    const states = await runsEvidence(
      env,
      person.userId,
      [first, second].map(({ runId }) => ({
        runId,
        workflowId: workflow.id,
        principal: person.userId,
      }))
    );
    const after = await result();
    expect({
      first: states.get(first.runId),
      second: states.get(second.runId),
      result: after.result,
      error: after.error?.code,
    }).toStrictEqual({
      first: "holds",
      second: "refused",
      result: undefined,
      error: "brain.revoked",
    });

    // An App that can start this workflow makes the same team mandatory
    // for every reader of its runs.
    const app = await builder.api.apps.create({ name: "Greetings" });
    await published(app.id);
    const subject = { type: "app" as const, appId: app.id };
    await requestGranted(idp, builder, {
      subject,
      object: { type: "platform", teams: [teamId] },
      actions: ["brain"],
      binding: "TEAM_BRAIN",
    });
    await requestGranted(idp, builder, {
      subject,
      object: { type: "workflow", workflowId: workflow.id },
      actions: ["start"],
      binding: "GREET",
    });
    await expect(result()).resolves.toMatchObject({
      result: { status: "Hello, Bo" },
    });
  });

  it("holds a confirmed start to what its chat had read: refused once the agent may no longer read it", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const { workflow, builder } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    await grantStart(builder, chats.agent.agentId, workflow.id);
    const { chatId, inRun } = await chatOf(chats, person);
    const named = await signedInApi(idp, "user");
    const read = encodeBrainPin({ kind: "person", userId: named.userId });
    // What the chat had read before its agent asked: who knows about a
    // topic, which names a member.
    await runInDurableObject(
      chatObjectOf(chats.stub, chatId),
      (_object, state) => {
        state.storage.sql.exec(
          "INSERT INTO run_sources (run_id, source_id, withheld_at) VALUES ('run-1', ?, NULL)",
          read
        );
      }
    );
    /** A start the agent asks for under `key`, as its person confirms it. */
    const confirmedRun = async (key: string) => {
      // In a code run of its own: a revoke closes the one under way.
      const workflows = await inRun();
      const held = await workflows.start(workflow.id, { who: "Ada" }, key);
      const listed = await person.api.heldStarts.list();
      const shown = listed.find(({ id }) => id === held.held);
      const confirmed = await person.api.heldStarts.confirm(
        held.held,
        shown?.argsHash ?? ""
      );
      return await endOf(confirmed.run ?? confirmed.start);
    };

    const kept = await confirmedRun("kept");
    await admin.api.members.remove(named.userId);
    const revoked = await confirmedRun("revoked");
    const pinned = await env.DB.prepare(
      "SELECT DISTINCT source_id AS source, chat_id AS chat FROM run_chat_sources WHERE agent_id = ? AND person_id = ?"
    )
      .bind(chats.agent.agentId, person.userId)
      .all<{ source: string; chat: string }>();

    expect({ kept, revoked, pinned: pinned.results }).toStrictEqual({
      // Its chat's reads still readable: it runs to its end.
      kept: { status: "completed", code: null },
      // The member its chat was told of gone: its output, which its input
      // may have carried, never leaves it.
      revoked: { status: "failed", code: "brain.revoked" },
      pinned: [{ source: read, chat: chatId }],
    });
  });

  it("hands only how a confirmed start's run ended to its person's Brain, never what it returned, once its chat had read something", async () => {
    const person = await signedInApi(idp, "user");
    const { workflow, builder } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    await grantStart(builder, chats.agent.agentId, workflow.id);
    const { chatId, workflows } = await chatOf(chats, person);
    // What the chat had read before its agent asked, which its start pins
    // onto the run (workflow-starts.ts): who knows about a topic, which
    // names the person.
    await runInDurableObject(
      chatObjectOf(chats.stub, chatId),
      (_object, state) => {
        state.storage.sql.exec(
          "INSERT INTO run_sources (run_id, source_id, withheld_at) VALUES ('run-1', ?, NULL)",
          encodeBrainPin({ kind: "person", userId: person.userId })
        );
      }
    );
    const held = await workflows.start(workflow.id, { who: "Ada" }, "kept");
    const listed = await person.api.heldStarts.list();
    const shown = listed.find(({ id }) => id === held.held);
    const confirmed = await person.api.heldStarts.confirm(
      held.held,
      shown?.argsHash ?? ""
    );
    const runId = confirmed.run ?? confirmed.start;
    const ending = await endOf(runId);
    const by = await memberOf(env, person.userId);
    if (by === undefined) {
      throw new Error("Expected the person to be a member");
    }
    const run = await resourceRunFor(env, by, workflow.id, runId);
    await drainAuditOutboxes(env);
    await relayHandOvers(env);
    await workBrain(env, new Date(Date.now() + 60_000), producersOf(env));
    const kept = await readSourceVersionAs(env, person.userId, {
      source: { producer: "run", id: runId },
      version: 1,
    });

    expect({
      ending,
      returned: run.result !== undefined,
      kept: kept?.text,
    }).toStrictEqual({
      ending: { status: "completed", code: null },
      returned: true,
      kept: "Workflow run completed.",
    });
  });

  it("lets its person confirm again a start refused for now, as what the workflow keeps couldn't be checked", async () => {
    const person = await signedInApi(idp, "user");
    const { workflow, builder } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    await grantStart(builder, chats.agent.agentId, workflow.id);
    const chat = await chatOf(chats, person);
    const by = await person.api.whoami();
    await keptFromTheBrain(env, workflow.id);
    const held = await chat.workflows.start(
      workflow.id,
      { who: "Ada" },
      "later"
    );
    const [open] = await person.api.heldStarts.list();
    const away = await outcome(
      confirmHeldStart(brainAway(env), by, held.held, open?.argsHash ?? "")
    );
    const [stillOpen] = await person.api.heldStarts.list();
    const confirmed = await confirmHeldStart(
      env,
      by,
      held.held,
      stillOpen?.argsHash ?? ""
    );

    expect({
      away,
      stillOpen: stillOpen?.id === held.held,
      ended: await endOf(confirmed.run ?? confirmed.start),
    }).toStrictEqual({
      away: "workflow.state_unchecked",
      stillOpen: true,
      ended: { status: "completed", code: null },
    });
  });

  it("keeps a held start's input only while it is open: gone once it starts, is declined or lapses", async () => {
    const person = await signedInApi(idp, "user");
    const { workflow, builder } = await workflowFor(person.userId);
    const chats = await personalChatsOf(person.userId);
    await grantStart(builder, chats.agent.agentId, workflow.id);
    const { workflows } = await chatOf(chats, person);
    const confirming = await workflows.start(workflow.id, { who: "Ada" }, "c");
    const declining = await workflows.start(workflow.id, { who: "Bo" }, "d");
    const lapsing = await workflows.start(workflow.id, { who: "Cy" }, "l");
    const waiting = await workflows.start(workflow.id, { who: "Di" }, "w");
    const listed = await person.api.heldStarts.list();
    const whileOpen = await keptInput(confirming.held);

    await person.api.heldStarts.confirm(
      confirming.held,
      listed.find(({ id }) => id === confirming.held)?.argsHash ?? ""
    );
    await person.api.heldStarts.decline(declining.held);
    await env.DB.prepare(
      "UPDATE agent_held_starts SET expires_at = ? WHERE id = ?"
    )
      .bind(Date.now() - 1000, lapsing.held)
      .run();
    const lapsedBeforeSweep = await keptInput(lapsing.held);
    await sweepHeldStartInputs(env, new Date());
    const stillListed = await person.api.heldStarts.list();

    expect({
      whileOpen,
      confirmed: await keptInput(confirming.held),
      declined: await keptInput(declining.held),
      lapsedBeforeSweep,
      lapsed: await keptInput(lapsing.held),
      waiting: await keptInput(waiting.held),
      stillListed: stillListed.map(({ id }) => id),
    }).toStrictEqual({
      whileOpen: '{"who":"Ada"}',
      confirmed: null,
      declined: null,
      lapsedBeforeSweep: '{"who":"Cy"}',
      lapsed: null,
      waiting: '{"who":"Di"}',
      stillListed: [waiting.held],
    });
  });
});
