import { actorOf, delegateActorOf } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { ConfirmedStart, HeldStart } from "@grasp-os/shared/held-starts";
import type { ChatId, ChatRef } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  coreStartKeyPrefix,
  workflowLabel,
  workflowResourceErrors,
} from "@grasp-os/shared/workflow-resources";
import {
  and,
  asc,
  count,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxedIfChanged } from "../../audit/outbox.ts";
import type { Member } from "../../auth/identity.ts";
import type { Swept } from "../../clock/cleanup.ts";
import {
  agentHeldStarts,
  workflowResources,
  workflowStartReceipts,
} from "../../db/core/schema.ts";
import { chatSession } from "../../platform/durable-objects.ts";
import { startResourceRun } from "../../workflows/resource-run-starts.ts";
import { requireWorkflowRole } from "../../workflows/resources.ts";
import {
  decideWorkflowStart,
  isStaleRefusal,
  refusedForNow,
  receiptOf,
  startWorkflow,
} from "../../workflows/starts.ts";
import type { StartInvoker } from "../../workflows/starts.ts";
import { chatAuthority, chatContext } from "../assistant/scope.ts";
import type { AgentScope } from "../assistant/scope.ts";
import { requireWorkContext } from "../assistant/work-contexts.ts";
import { chatRefOf, ofChat } from "../ref.ts";

// Starts of independent workflows a chat's agent asks for
// (chat/assistant/workflows.ts, `start`), held until the person it acts for
// confirms them in Grasp, as an agent's writes to outside systems are (GRA-51):
// a start runs with its workflow's own grants, so nothing the agent read,
// however it was steered, starts one without its person. Threat model, and how
// each is closed:
//
// - A start without its person: the agent's start only holds; the run
//   starts when the person it acts for confirms it, through their own
//   session (`confirmHeldStart`), never the agent's. Nobody else sees or
//   decides it.
// - A confirmation of something other than what was shown: the person
//   confirms the input's SHA-256 as they saw it; the held input never
//   changes after it is held. What starts is the workflow's version live
//   as it is confirmed, as for every start: a hold names the workflow,
//   never a version, and the version published since checks the input
//   again (`workflow.start_invalid` if it no longer takes it).
// - Authority lost between asking and confirming: holding checks the
//   agent's grant, the person's role and the input as a start would
//   (`decideWorkflowStart`), so a start that couldn't run is refused at
//   once; confirming starts it through `startWorkflow` as the agent acting
//   for the person, all of it read again as it is admitted.
// - A start held twice, or confirmed twice: one per chat and key, decided
//   once, in the statement that decides it; the start it makes is keyed as
//   the agent's (`chat:<chat>:<key>`), so a confirmation sent again is the
//   same start.
// - A held start waiting for ever: it lapses after `heldStartMs`, and is
//   neither listed nor confirmable after.
// - A second copy of what the person put in, kept for ever: the input is
//   kept only while the start is open. Starting, refusing or declining it
//   empties it in the same write (a started run keeps its input under run
//   retention, workflows/retention.ts); the clock empties a lapsed one's
//   (`sweepHeldStartInputs`); and the rows go with their chat
//   (`dropHeldStarts`, chat/workspace.ts) and their person's erasure
//   (organization/erasure/person-erasure.ts).
// - A start whose input came from what its chat can no longer read: once
//   the chat finds something it read erased (chat/assistant/conversation.ts
//   `withholdErased`), its open held starts are withdrawn
//   (`withdrawHeldStarts`), as its held App writes are, and a confirmation
//   has the chat check first (`erasureChecked`).
// - A decision nobody can trace: holding is audited as the agent's
//   (`workflow.start.held`), confirming and declining as the person's
//   (`workflow.start.confirmed`, `workflow.start.declined`), with the
//   start's own `workflow.start.admitted` as the agent's for its person.

/** How long a held start waits for its person before it lapses. */
export const heldStartMs = 24 * 60 * 60 * 1000;

/** Longest key an agent names for a start. */
export const maxStartKeyLength = 128;

/**
 * The start key of the agent's `key` in chat `chatId`, which the run is
 * admitted under: its receipts are its person's (`principal_id`), whose
 * one workspace holds the chat, so the chat's ID alone tells it apart.
 */
const startKeyOf = (chatId: ChatId, key: string): string =>
  `chat:${chatId}:${key}`;

/** The agent of `row` acting for its person, in its chat. */
const invokerOf = (
  row: Pick<AgentScope, "agentId" | "personId" | "workspaceId" | "chatId">,
  evidence: { hold: string } | { release: string }
): StartInvoker => ({
  evidence,
  type: "agent",
  authority: chatAuthority(row),
  context: chatContext(row),
});

/** Where an agent's start stands, as the agent is told. */
export type AgentStart =
  | {
      status: "waiting";
      held: string;
      workflow: string;
      expiresAt: string;
    }
  | {
      status: "started";
      held: string;
      workflow: string;
      start: string;
    }
  | {
      status: "refused";
      held: string;
      workflow: string;
      /** Why it was refused as it started: the agent's grant or the person's role gone, say. */
      code: string;
    }
  | {
      status: "declined" | "lapsed";
      held: string;
      workflow: string;
    };

type Row = typeof agentHeldStarts.$inferSelect;

/**
 * `row`, with the start it made once confirmed, read from the start's own
 * receipt where it stopped before noting it.
 */
const withStart = async (env: Env, row: Row): Promise<Row> => {
  if (row.decision !== "confirmed" || row.startId !== null) {
    return row;
  }
  const receipt = await receiptOf(
    env,
    { type: "agent", id: row.agentId },
    row.personId,
    startKeyOf(row.chatId, row.key)
  );
  if (receipt === undefined) {
    return row;
  }
  await drizzle(env.DB)
    .update(agentHeldStarts)
    .set({ startId: receipt.id, input: null })
    .where(eq(agentHeldStarts.id, row.id));
  return { ...row, startId: receipt.id, input: null };
};

/**
 * That a held start is open to its person, as SQL: undecided, or
 * confirmed and stopped before it started, neither started nor refused;
 * and not lapsed.
 */
const openSql = () =>
  and(
    or(
      isNull(agentHeldStarts.decision),
      and(
        eq(agentHeldStarts.decision, "confirmed"),
        isNull(agentHeldStarts.startId),
        isNull(agentHeldStarts.refusal)
      )
    ),
    gt(agentHeldStarts.expiresAt, new Date()),
    // Emptied only once it is no longer open; never confirmed without it.
    isNotNull(agentHeldStarts.input)
  );

/** Where held start `row` stands, as of `now`. */
const standingOf = (row: Row, now: number): AgentStart => {
  const base = { held: row.id, workflow: row.workflowResourceId };
  if (row.decision === "confirmed" && row.startId !== null) {
    return { status: "started", ...base, start: row.startId };
  }
  if (row.refusal !== null) {
    return { status: "refused", ...base, code: row.refusal };
  }
  if (row.decision === "declined") {
    return { status: "declined", ...base };
  }
  if (row.expiresAt.getTime() <= now) {
    return { status: "lapsed", ...base };
  }
  return {
    status: "waiting",
    ...base,
    expiresAt: row.expiresAt.toISOString(),
  };
};

/**
 * Tells the chat of held start `row` (one in Grasp: a chat app's chat
 * offers starts instead) what waits in it changed: its page reads it
 * again. Never fails what told it: its chat may be gone.
 */
const tellChat = async (
  env: Env,
  row: Pick<Row, "workspaceId" | "chatId" | "personId">
) => {
  try {
    await chatSession(env, row).heldChanged(row.personId);
  } catch (error) {
    log.warn("workflow.start_held_untold", errorFields(error));
  }
};

/**
 * Holds a start of workflow `workflowId` with `input` that the agent of
 * `scope` asks for under `key`, for `person` (its person) to confirm:
 * checked first as a start of the version live now would be, so one that
 * couldn't run is refused now. `admit` is the last check before it is
 * held. The same key in the chat answers where that start stands.
 */
export const holdStart = async (
  env: Env,
  scope: AgentScope,
  person: Member,
  {
    workflow: workflowId,
    input,
    key,
  }: { workflow: unknown; input: unknown; key: unknown },
  admit: () => Promise<void>
): Promise<AgentStart> => {
  if (
    typeof key !== "string" ||
    key.length === 0 ||
    key.length > maxStartKeyLength ||
    key.startsWith(coreStartKeyPrefix)
  ) {
    throw workflowResourceErrors.create("workflow.start_invalid", {
      issues: [`key: A key of 1 to ${maxStartKeyLength} characters.`],
    });
  }
  const db = drizzle(env.DB);
  const now = Date.now();
  const byKey = and(
    ofChat(agentHeldStarts, scope),
    eq(agentHeldStarts.key, key)
  );
  const before = await db.select().from(agentHeldStarts).where(byKey).get();
  if (before !== undefined) {
    return standingOf(await withStart(env, before), now);
  }
  // What the person sees, as they'd see it: a workflow they have no role
  // in is one that doesn't exist.
  const workflow = await requireWorkflowRole(env, person, workflowId, "user");
  const id = crypto.randomUUID();
  const invoker = invokerOf(scope, { hold: id });
  // As the start would be decided, admitting nothing: its grant, its
  // person's role, its input as the version takes it.
  const decided = await decideWorkflowStart(env, invoker, workflow.id, {
    args: input,
    key: startKeyOf(scope.chatId, key),
  });
  const accepted =
    "authorization" in decided ? decided.authorization.input : undefined;
  const text = accepted ?? canonicalJson(z.json().parse(input));
  const entry: AuditEntry = {
    actor: delegateActorOf(chatAuthority(scope)),
    action: "workflow.start.held",
    target: { type: "workflow_resource", id: workflow.id },
    detail: { held: id, workspace: scope.workspaceId, chat: scope.chatId },
  };
  const inputHash = await sha256Hex(text);
  await admit();
  await auditedBatch(env, db, [
    db
      .insert(agentHeldStarts)
      .values({
        id,
        ...chatRefOf(scope),
        agentId: scope.agentId,
        personId: scope.personId,
        workflowResourceId: workflow.id,
        input: text,
        inputHash,
        key,
        createdAt: new Date(now),
        expiresAt: new Date(now + heldStartMs),
      })
      .onConflictDoNothing(),
    outboxedIfChanged(db, entry),
  ]);
  const held = await db.select().from(agentHeldStarts).where(byKey).get();
  if (held === undefined) {
    // Its chat deleted meanwhile, its held starts with it.
    throw workflowResourceErrors.create("workflow.start_held_gone");
  }
  await tellChat(env, held);
  return standingOf(held, now);
};

/**
 * The input of open held start `row`. An open start always has one; one
 * emptied as it stopped being open is gone.
 */
const inputOf = (row: Row) => {
  if (row.input === null) {
    throw workflowResourceErrors.create("workflow.start_held_gone");
  }
  return z.json().parse(JSON.parse(row.input));
};

/** That a held start waits for `by`, in chat `chat` when given, on a workflow not deleted, as SQL. */
const waitsFor = (by: Identity, chat?: ChatRef) =>
  and(
    eq(agentHeldStarts.personId, by.userId),
    chat === undefined ? undefined : ofChat(agentHeldStarts, chat),
    openSql(),
    isNull(workflowResources.deletedAt)
  );

/** The starts waiting for `by`, oldest first: in chat `chat` only, its first `page`, when given. */
export const heldStartsOf = async (
  env: Env,
  by: Identity,
  chat?: ChatRef,
  page?: number
): Promise<HeldStart[]> => {
  const listed = drizzle(env.DB)
    .select({
      row: agentHeldStarts,
      name: workflowResources.name,
      title: workflowResources.title,
    })
    .from(agentHeldStarts)
    .innerJoin(
      workflowResources,
      eq(workflowResources.id, agentHeldStarts.workflowResourceId)
    )
    .where(waitsFor(by, chat))
    .orderBy(asc(agentHeldStarts.createdAt));
  const rows = await (page === undefined ? listed : listed.limit(page));
  return rows.map(({ row, name, title }) => ({
    id: row.id,
    workflow: row.workflowResourceId,
    workflowName: workflowLabel({ name, title }),
    args: inputOf(row),
    argsHash: row.inputHash,
    chatId: row.chatId,
    requestedAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  }));
};

/** How many starts wait for `by` in chat `chat` (`heldStartsOf`). */
export const heldStartsWaiting = async (
  env: Env,
  by: Identity,
  chat: ChatRef
): Promise<number> => {
  const [counted] = await drizzle(env.DB)
    .select({ waiting: count() })
    .from(agentHeldStarts)
    .innerJoin(
      workflowResources,
      eq(workflowResources.id, agentHeldStarts.workflowResourceId)
    )
    .where(waitsFor(by, chat));
  return counted?.waiting ?? 0;
};

/** Held start `id` of `by`'s that is still open to them, or `workflow.start_held_gone`. */
const waitingFor = async (env: Env, by: Identity, id: unknown) => {
  if (typeof id !== "string") {
    throw workflowResourceErrors.create("workflow.start_held_gone");
  }
  const row = await drizzle(env.DB)
    .select()
    .from(agentHeldStarts)
    .where(
      and(
        eq(agentHeldStarts.id, id),
        eq(agentHeldStarts.personId, by.userId),
        openSql()
      )
    )
    .get();
  if (row === undefined) {
    throw workflowResourceErrors.create("workflow.start_held_gone");
  }
  return row;
};

/** That held start `id` still waits undecided, as SQL. */
const stillWaiting = (id: string) =>
  and(
    eq(agentHeldStarts.id, id),
    isNull(agentHeldStarts.decision),
    gt(agentHeldStarts.expiresAt, new Date())
  );

/** That held start `id` is still open to its person, as SQL. */
const stillOpen = (id: string) => and(eq(agentHeldStarts.id, id), openSql());

/**
 * That held start `row`'s start was never admitted, noted yet or not, as
 * SQL: once it is, the start stands.
 */
const notAdmitted = (
  row: Pick<Row, "agentId" | "personId" | "chatId" | "key">
) =>
  sql`NOT EXISTS (SELECT 1 FROM ${workflowStartReceipts} WHERE ${workflowStartReceipts.invokerType} = 'agent' AND ${workflowStartReceipts.invokerId} = ${row.agentId} AND ${workflowStartReceipts.principalId} = ${row.personId} AND ${workflowStartReceipts.idempotencyKey} = ${startKeyOf(row.chatId, row.key)})`;

/** `confirmHeldStart`, of `row`, still open to `by`. */
const confirmedStart = async (
  env: Env,
  by: Identity,
  row: Row,
  argsHash: unknown
): Promise<ConfirmedStart> => {
  if (argsHash !== row.inputHash) {
    throw workflowResourceErrors.create("workflow.start_held_changed");
  }
  // Only the chat's agent works in it, as for a held App write or action:
  // one held under any other agent is refused (`permission.context_invalid`).
  await requireWorkContext(env, chatAuthority(row), chatContext(row));
  const db = drizzle(env.DB);
  if (row.decision === null) {
    const [decided] = await auditedBatch(env, db, [
      db
        .update(agentHeldStarts)
        .set({ decision: "confirmed", decidedAt: new Date() })
        .where(stillWaiting(row.id))
        .returning({ id: agentHeldStarts.id }),
      outboxedIfChanged(db, {
        actor: actorOf(by),
        action: "workflow.start.confirmed",
        target: { type: "workflow_resource", id: row.workflowResourceId },
        detail: { held: row.id },
      }),
    ]);
    if (decided.length === 0) {
      // Decided meanwhile: only a confirmation still open goes on.
      await waitingFor(env, by, row.id);
    }
  }
  // Admitted only while it is still confirmed: a decline that lands first
  // starts nothing (`declineHeldStart` declines only before admission).
  const stillConfirmed = sql`EXISTS (SELECT 1 FROM ${agentHeldStarts} WHERE ${agentHeldStarts.id} = ${row.id} AND ${agentHeldStarts.decision} = 'confirmed')`;
  let started: Awaited<ReturnType<typeof startWorkflow>>;
  try {
    // The version live as it is admitted: a publish since the start was
    // held starts the new one, and one landing between its decision and
    // its admission refuses it as stale, left open to confirm again.
    started = await startWorkflow(
      env,
      invokerOf(row, { release: row.id }),
      row.workflowResourceId,
      {
        args: inputOf(row),
        key: startKeyOf(row.chatId, row.key),
      },
      {
        requires: stillConfirmed,
        noted: { chat: row.chatId, workspace: row.workspaceId, held: row.id },
      }
    );
  } catch (error) {
    // Admitted before, where core stopped before noting it: that start
    // stands, whatever refuses a new one now.
    const receipt = await receiptOf(
      env,
      { type: "agent", id: row.agentId },
      row.personId,
      startKeyOf(row.chatId, row.key)
    );
    if (receipt !== undefined) {
      await db
        .update(agentHeldStarts)
        .set({ startId: receipt.id, input: null })
        .where(eq(agentHeldStarts.id, row.id));
      return {
        start: receipt.id,
        run: await startResourceRun(env, receipt.id),
      };
    }
    // Declined as it was admitted: it never starts.
    const now = await db
      .select({ decision: agentHeldStarts.decision })
      .from(agentHeldStarts)
      .where(eq(agentHeldStarts.id, row.id))
      .get();
    if (now?.decision === "declined") {
      throw workflowResourceErrors.create("workflow.start_held_gone");
    }
    if (
      isExpectedError(error) &&
      !isStaleRefusal(error) &&
      !refusedForNow(error)
    ) {
      // Refused for good: it never starts, and its agent is told why. One
      // refused for now (what the workflow keeps couldn't be checked) its
      // person may confirm again.
      await db
        .update(agentHeldStarts)
        .set({ refusal: error.code, input: null })
        .where(
          and(eq(agentHeldStarts.id, row.id), isNull(agentHeldStarts.startId))
        );
    }
    throw error;
  }
  // Its run keeps the input from here on.
  await db
    .update(agentHeldStarts)
    .set({ startId: started.id, input: null })
    .where(eq(agentHeldStarts.id, row.id));
  return { start: started.id, run: started.runId };
};

/**
 * Starts `by`'s held start `id`, with exactly the args of `argsHash`, as
 * its agent acting for them, on the workflow's version live now: decided
 * once, then started through `startWorkflow`, everything read again as it
 * is admitted, the input checked against that version. A start
 * refused for good then is noted with why (`refusal`), which its agent is
 * told; one that stopped on the way (a failure of core's) stays open, and
 * confirming it again starts it under the same key: the same start if it
 * had been admitted.
 */
export const confirmHeldStart = async (
  env: Env,
  by: Identity,
  id: unknown,
  argsHash: unknown
): Promise<ConfirmedStart> => {
  const found = await waitingFor(env, by, id);
  try {
    // Never started with what an erasure took, as a held App write isn't:
    // the chat checks what it read first, and withdraws its held starts if
    // anything is gone (`AgentConversation.erasureChecked`).
    await chatSession(env, found).erasureChecked(found.personId);
    const row = await waitingFor(env, by, found.id);
    return await confirmedStart(env, by, row, argsHash);
  } finally {
    await tellChat(env, found);
  }
};

/** Declines `by`'s held start `id`: it never starts. */
export const declineHeldStart = async (
  env: Env,
  by: Identity,
  id: unknown
): Promise<void> => {
  const row = await waitingFor(env, by, id);
  const db = drizzle(env.DB);
  const [decided] = await auditedBatch(env, db, [
    db
      .update(agentHeldStarts)
      .set({ decision: "declined", decidedAt: new Date(), input: null })
      .where(and(stillOpen(row.id), notAdmitted(row)))
      .returning({ id: agentHeldStarts.id }),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "workflow.start.declined",
      target: { type: "workflow_resource", id: row.workflowResourceId },
      detail: { held: row.id },
    }),
  ]);
  if (decided.length === 0) {
    throw workflowResourceErrors.create("workflow.start_held_gone");
  }
  await tellChat(env, row);
};

/** What a delete of `withdrawHeldStarts` returned: the IDs it deleted. */
const withdrawnSchema = z.array(z.object({ id: z.string() }));

/** That a held start keeps its input and was never started, as SQL. */
const unstartedSql = () =>
  and(isNotNull(agentHeldStarts.input), isNull(agentHeldStarts.startId));

/**
 * Withdraws the held starts of chat `chat` (only `id`, when given) that
 * keep their input and were never admitted, lapsed or not: deleted with
 * that input, which may come from what the chat can no longer read, each
 * recorded (`workflow.start.withdrawn`), as a held App write is withdrawn
 * (`ChatHeldCalls.withdraw`), all in one batch, its chat told. Asked
 * again, the same start is held afresh. The IDs it withdrew.
 */
export const withdrawHeldStarts = async (
  env: Env,
  chat: ChatRef,
  id?: string
): Promise<string[]> => {
  const db = drizzle(env.DB);
  const rows = await db
    .select()
    .from(agentHeldStarts)
    .where(
      and(
        ofChat(agentHeldStarts, chat),
        unstartedSql(),
        id === undefined ? undefined : eq(agentHeldStarts.id, id)
      )
    );
  const [first, ...rest] = rows.flatMap((row) => [
    db
      .delete(agentHeldStarts)
      .where(
        and(eq(agentHeldStarts.id, row.id), unstartedSql(), notAdmitted(row))
      )
      .returning({ id: agentHeldStarts.id }),
    outboxedIfChanged(db, {
      actor: { type: "system" },
      action: "workflow.start.withdrawn",
      target: { type: "workflow_resource", id: row.workflowResourceId },
      detail: { held: row.id, workspace: chat.workspaceId, chat: chat.chatId },
    }),
  ]);
  if (first === undefined) {
    return [];
  }
  const results = await auditedBatch(env, db, [first, ...rest]);
  const withdrawn = results.flatMap(
    (result) =>
      withdrawnSchema.safeParse(result).data?.map(({ id: gone }) => gone) ?? []
  );
  // Its page reads what waits again, without them.
  const [row] = rows;
  if (row !== undefined && withdrawn.length > 0) {
    await tellChat(env, row);
  }
  return withdrawn;
};

/** Most lapsed held starts emptied at once. */
export const heldInputsPerSweep = 500;

/**
 * Empties the input of the held starts lapsed by `now`, as the clock
 * does, at most {@link heldInputsPerSweep} of them: one can no longer be
 * confirmed (`openSql`), so nothing needs it.
 */
export const sweepHeldStartInputs = async (
  env: Env,
  now: Date
): Promise<Swept> => {
  const db = drizzle(env.DB);
  const emptied = await db
    .update(agentHeldStarts)
    .set({ input: null })
    .where(
      inArray(
        agentHeldStarts.id,
        db
          .select({ id: agentHeldStarts.id })
          .from(agentHeldStarts)
          .where(
            and(
              isNotNull(agentHeldStarts.input),
              lte(agentHeldStarts.expiresAt, now)
            )
          )
          .limit(heldInputsPerSweep)
      )
    );
  return {
    done: emptied.meta.changes,
    full: emptied.meta.changes === heldInputsPerSweep,
  };
};

/**
 * Deletes the held starts of chat `of.chat`, as it is deleted, or of
 * person `of.personId`, as they are erased: what they were asked to start
 * goes with them.
 */
export const dropHeldStarts = async (
  env: Env,
  of: { chat: ChatRef } | { personId: string }
): Promise<void> => {
  await drizzle(env.DB)
    .delete(agentHeldStarts)
    .where(
      "chat" in of
        ? ofChat(agentHeldStarts, of.chat)
        : eq(agentHeldStarts.personId, of.personId)
    );
};
