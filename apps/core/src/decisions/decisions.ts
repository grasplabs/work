import type { AuditActor, AuditEntry } from "@grasp-os/shared/audit";
import { actorOf } from "@grasp-os/shared/audit";
import {
  decisionErrors,
  decisionLimits,
  maxDeciders,
} from "@grasp-os/shared/decisions";
import type {
  DecisionAnswerInput,
  DecisionConfirmation,
  DecisionReview,
  DecisionView,
} from "@grasp-os/shared/decisions";
import {
  identifierSchema,
  runIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { executionErrors } from "@grasp-os/shared/workflows";
import {
  and,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { z } from "zod";

import type { AppSources } from "../app-provenance.ts";
import {
  auditedBatch,
  outboxed,
  outboxedIfChanged,
  outboxedWhere,
} from "../audit-outbox.ts";
import { mayAct, organizationId } from "../auth/auth.ts";
import { signInConfig } from "../auth/config.ts";
import type { Member } from "../auth/identity.ts";
import { tellInChat } from "../channels/reach.ts";
import { say } from "../channels/words.ts";
import {
  members,
  teamMembers,
  teams,
  users,
  workflowDecisionConfirmations,
  workflowDecisionRecipients,
  workflowDecisions,
  workflowResourceRuns,
  workflowResources,
  workflowStartReceipts,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { value } from "../db/insert-where.ts";
import {
  workflowSourcesHold,
  workflowPolicyHolds,
} from "../workflow-source-access.ts";
import { takesExactly } from "../workflows/exact-values.ts";
import { runsEvidenceWithSources } from "../workflows/resource-reads.ts";
import type { EvidenceState } from "../workflows/resource-reads.ts";
import { detailsRemoved, removedText } from "../workflows/retention.ts";
import { tellDecisionFollowers } from "../workflows/run-changes.ts";
import { oweWake, sendWake } from "../workflows/wakes.ts";
import type { Wake } from "../workflows/wakes.ts";
import {
  confirmationHash,
  confirmationTtlMs,
  contextFingerprint,
  newConfirmationToken,
  normalizedAnswer,
  responseFingerprint,
} from "./confirmations.ts";
import type { ReviewContext } from "./confirmations.ts";

// Decisions workflow runs wait for (`ctx.decisions.<alias>.ask`), and the only ways to
// answer one. Threat model R3, R8 and WF1 to WF4:
//
// - Preparation is private. Only the authorized write that records the
//   ask moves it to open. Replays use the same ID and deadline and cannot
//   publish twice. Historical views also exclude prepared decisions.
// - Only a signed-in member the decision is from answers it, as they are
//   at that moment: who may answer is part of the one conditional update
//   that takes the answer (`mayAnswer`), so someone removed, demoted or
//   taken out of the team since they were asked can't, even mid-request.
//   Grasp staff, who aren't members, are asked nothing.
// - Nobody answers their own request (R8): the person the run acts for
//   (`principal_id`) can't answer its decisions, unless the decision names
//   exactly them (`person:<them>`), which is their own explicit
//   confirmation.
// - A decision link is plain (`/decisions/<id>`) and grants nothing: it
//   only leads there. Whoever opens it must still be signed in and one who
//   may answer. Every answer is audited under who gave it.
// - The first answer is the decision: the same update moves the row from
//   `open`, only before its deadline and while its run hasn't ended.
//   A run that stops waiting closes its decision the same way, so an answer
//   and a timeout can't both count.
// - The run takes the answer from the row, never from the event that wakes
//   it: the event only says "look now". The wake is owed in the same batch
//   as the answer, and sent until the engine takes it
//   (workflows/wakes.ts), so a lost wake never leaves the run waiting out
//   its deadline. One answer owes one wake, whose key is the decision.
// - Who answered is taken from the session, never from the request. The
//   audit log records the answer under them, without its payload (R16).
// - No answer is recorded without the person's one-use confirmation of
//   exactly that answer, against exactly the review context they saw,
//   given in the trusted host decision UI (confirmations.ts, GRA-624):
//   the answer's update requires it, and the same batch takes it. An App's
//   page never holds one, and agents never reach this service: it is
//   answered through a person's session only. A context that changed
//   since it was reviewed is a `decision.conflict`, never an approval.
// - A workflow's run (a JSON workflow's decision step,
//   workflows/sealed-run.ts) is named by `resource_run_id`, and goes on
//   while it hasn't ended and no cancel or termination of it was
//   admitted. What the decision is about (`input`) is part of the review
//   context.
// - What a run asks rests on what it read (GRA-1988): a passage it
//   recalled, a card, what the chat that started it had read. Every read
//   of a decision checks the run's evidence again (`runsEvidence`, as its
//   output and files are checked). Once the check refuses it, the
//   decision is shown withheld (`withheldAskText`, no input), its review
//   context too, so neither its words nor a fingerprint of them reach
//   anyone; nobody approves what they can't read, so it takes a rejection
//   alone (`decision.withheld`). A reviewer can lose access even when the
//   run keeps it. The approval write checks the source audiences and the
//   generation read before the source check, so a change to the audience
//   or a new source cannot slip in. One whose check fails otherwise (a
//   database or the Brain away) shows nothing of what it asks either
//   (`uncheckedAskText`), and takes no answer at all
//   (`decision.unavailable`): an outage is no reason to reject. The next
//   read whose check succeeds shows it as it is.

type DecisionRow = typeof workflowDecisions.$inferSelect;

/**
 * The run a decision belongs to (a JSON workflow's `grasp.decision` call):
 * `workflow` is the workflow resource's ID.
 */
export interface DecisionRun {
  runId: string;
  workflow: string;
  version: number;
}

/**
 * Who a run acting on its own is in the audit log: the system, the run its
 * events' target (as its other events are).
 */
const runActor: AuditActor = { type: "system" };

/** That a decision is `run`'s, as a condition on its row. */
const ofRun = (run: DecisionRun): SQL =>
  eq(workflowDecisions.resourceRunId, run.runId);

/** How a decision stands for the run waiting on it. */
export type DecisionOutcome =
  | { answered: true; approved: boolean; by: string; payload: Json | null }
  | { answered: false };

const decisionEventPrefix = "grasp-decision-";

/** The event that wakes a run waiting on `decision`: core's own type. */
export const decisionEventType = (decision: string): string =>
  `${decisionEventPrefix}${decision}`;

/**
 * The decision an event type of `decisionEventType` wakes a run for;
 * nothing for any other type.
 */
export const decisionOfEventType = (type: string): string | undefined =>
  type.startsWith(decisionEventPrefix) &&
  type.length > decisionEventPrefix.length
    ? type.slice(decisionEventPrefix.length)
    : undefined;

/**
 * A decision's description as kept: at most a prompt's length, counted
 * as a prompt is (`decisionPromptSchema`, in code points), the rest cut,
 * never a character in half. A workflow's prompt is refused before it is
 * longer, so only an App's description is ever cut.
 */
const descriptionOf = (description: string): string =>
  // oxlint-disable-next-line typescript/no-misused-spread -- whole code points, as a prompt's length counts them
  [...description].slice(0, decisionLimits.promptLength).join("");

/** The largest payload an answer carries, in bytes of JSON text. */
const maxPayloadBytes = 4096;

const answerSchema = z.strictObject({
  approved: z.boolean(),
  payload: z.json().optional(),
});

const notFound = () => decisionErrors.create("decision.not_found");

/** The audit entry of something that happened to a decision. */
/**
 * Where a person answered when not on the decision's own page: on one of
 * App `app`'s pages. The audit log names that App, an independent run's
 * decision having none of its own.
 */
export interface PageVia {
  readonly app: string;
}

/** What an audit entry's detail says of `via`. */
const viaDetail = (via: PageVia | undefined): Record<string, string> =>
  via === undefined ? {} : { via: "page", app: via.app };

const decisionEntry = (
  actor: AuditActor,
  action: `workflow.decision.${string}`,
  run: DecisionRun,
  row: Pick<DecisionRow, "id" | "step">,
  detail: Record<string, string | number | boolean> = {}
): AuditEntry => ({
  actor,
  action,
  target: { type: "workflow_decision", id: row.id },
  detail: {
    workflowResource: run.workflow,
    version: run.version,
    run: run.runId,
    step: row.step,
    ...detail,
  },
});

/** A table of decisions, or an alias of it, as `stillOpen` reads it. */
interface DecisionColumns {
  status: SQLiteColumn;
  expiresAt: SQLiteColumn;
}

/**
 * The database's own time as a statement runs, in milliseconds: what a
 * write checks a deadline or an expiry against, so time spent between
 * reading and writing never stretches either.
 */
const databaseNow = sql`CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)`;

/**
 * Only a committed ask is visible, including in historical projections.
 * Keep SQLite on the run or decision index instead of scanning the
 * organization's decisions by status.
 */
export const publishedDecision = sql`+${workflowDecisions.status} IN (
  'open', 'approved', 'rejected', 'timed_out', 'binding_withdrawn', 'evidence_withdrawn'
)`;

/**
 * That a decision can still be answered at `now`, as a condition on
 * `decisions` (the table, or an alias of it): it is open, and its deadline
 * hasn't passed. One the run hasn't timed out yet, past its deadline, is
 * answered by nobody. The one place this rule lives: answering, and
 * whether a run waits for anyone (workflows/overview.ts), go by it.
 */
export const stillOpen = (decisions: DecisionColumns, now: Date): SQL =>
  and(eq(decisions.status, "open"), gt(decisions.expiresAt, now)) ?? sql`0`;

/**
 * That the independent run `id` names goes on, as a condition: it hasn't
 * ended, paused or not (a paused run takes a timely answer, which it reads
 * once resumed), and no cancel of it was admitted (page-workflows.ts),
 * which the engine applies later, the run showing as running until then.
 */
const resourceRunGoesOn = (id: SQL | SQLiteColumn | string): SQL => sql`EXISTS (
  SELECT 1 FROM ${workflowResourceRuns}
  WHERE ${workflowResourceRuns.id} = ${id}
    AND ${workflowResourceRuns.status} IN ('starting', 'running', 'paused')
    AND ${workflowResourceRuns.endedAt} IS NULL
    AND NOT EXISTS (SELECT 1 FROM workflow_resource_run_controls AS control
      WHERE control.run_id = ${workflowResourceRuns.id}
        AND control.kind = 'cancel' AND control.state <> 'superseded')
)`;

/** That the decision's run goes on, as a condition (`resourceRunGoesOn`). */
const runUnended = (): SQL =>
  resourceRunGoesOn(workflowDecisions.resourceRunId);

/** That `run` goes on, as a condition: as `runUnended`, for one run. */
const liveRunOf = (run: DecisionRun): SQL => resourceRunGoesOn(run.runId);

// Run side: the host (workflows/host.ts) calls these for its run only.

/**
 * The statements that store `recipients` as decision `id`'s, while
 * `stands`: none for a decision of one recipient.
 */
const recipientsStored = (
  db: DrizzleD1Database,
  id: string,
  recipients: readonly string[],
  stands: SQL
) =>
  recipients.length < 2
    ? []
    : [
        db
          .insert(workflowDecisionRecipients)
          .select(
            db
              .select({
                decisionId: value(id, "decision_id"),
                deciders: sql<string>`value`.as("deciders"),
              })
              .from(sql`json_each(${JSON.stringify(recipients)})`)
              .where(stands)
          )
          .onConflictDoNothing(),
      ];

/**
 * Privately prepares one decision per run and step. After a crash the
 * step finds the same decision with its original deadline.
 */
export const prepareDecision = async (
  env: Env,
  run: DecisionRun,
  request: {
    step: string;
    from: string;
    /**
     * Everyone it is asked of, when more than one (an independent run's
     * call naming several): any of them answers it, the first answer the
     * only one. `from` is the first of them.
     */
    recipients?: readonly string[];
    description: string;
    timeout: number;
    /** Never answered by the run's starter (`eligibleMembers`). */
    starterExcluded: boolean;
    /** What it is about, shown with it: an independent run's only. */
    input?: Json;
    /**
     * The descriptor text of what an answer's payload must be (an
     * independent run's contract's response schema): none takes any.
     */
    response?: string;
  }
): Promise<{ decision: string; deadline: number }> => {
  const db = drizzle(env.DB);
  const now = Date.now();
  const row: DecisionRow = {
    id: crypto.randomUUID(),
    resourceRunId: run.runId,
    step: request.step,
    deciders: request.from,
    starterExcluded: request.starterExcluded,
    description: descriptionOf(request.description),
    status: "prepared",
    openedAt: new Date(now),
    expiresAt: new Date(now + request.timeout),
    decidedBy: null,
    decidedAt: null,
    payload: null,
    input: request.input ?? null,
    response: request.response ?? null,
  };
  // Prepared only for a run that goes on, as the batch finds it: a decision
  // of a run cancelled meanwhile is taken out again in the same batch, and
  // neither audited nor told of.
  const liveRun = liveRunOf(run);
  const stands = sql`EXISTS (SELECT 1 FROM ${workflowDecisions} WHERE ${workflowDecisions.id} = ${row.id})`;
  await auditedBatch(env, db, [
    // One per run and step, whichever of the two unique indexes its run
    // falls under: a replay keeps the original decision.
    db.insert(workflowDecisions).values(row).onConflictDoNothing(),
    db
      .delete(workflowDecisions)
      .where(and(eq(workflowDecisions.id, row.id), sql`NOT ${liveRun}`)),
    // Its recipients, with the decision or not at all: never another
    // decision's, which a step run again finds instead of this one.
    ...recipientsStored(db, row.id, request.recipients ?? [], stands),
    outboxedWhere(
      db,
      decisionEntry(runActor, "workflow.decision.prepared", run, row, {
        from: request.from,
        ...(request.recipients === undefined
          ? {}
          : { recipients: request.recipients.length }),
      }),
      stands
    ),
  ]);
  const live = await db.get<{ live: number }>(sql`SELECT ${liveRun} AS live`);
  if (live.live === 0) {
    throw executionErrors.create("execution.stale_attempt");
  }
  const prepared = await db
    .select({
      id: workflowDecisions.id,
      expiresAt: workflowDecisions.expiresAt,
    })
    .from(workflowDecisions)
    .where(and(ofRun(run), eq(workflowDecisions.step, request.step)))
    .get();
  if (!prepared) {
    throw new Error(`Decision ${request.step} of run ${run.runId} is missing`);
  }
  return { decision: prepared.id, deadline: prepared.expiresAt.getTime() };
};

/** Apply the sweep's redaction even if cleanup has yet to reach the run. */
const retainedDecision = (found: {
  decision: DecisionRow;
  endedAt: Date | null;
  detailsRemovedAt: Date | null;
}): DecisionRow =>
  detailsRemoved(found)
    ? { ...found.decision, description: "", input: null, payload: null }
    : found.decision;

/** The run's decision `decision`; `decision.not_found` for any other. */
const runDecision = async (
  env: Env,
  run: DecisionRun,
  decision: string
): Promise<DecisionRow> => {
  const row = await drizzle(env.DB)
    .select({
      decision: workflowDecisions,
      endedAt: workflowResourceRuns.endedAt,
      detailsRemovedAt: workflowStartReceipts.detailsRemovedAt,
    })
    .from(workflowDecisions)
    .innerJoin(
      workflowResourceRuns,
      eq(workflowResourceRuns.id, workflowDecisions.resourceRunId)
    )
    .leftJoin(
      workflowStartReceipts,
      eq(workflowStartReceipts.id, workflowResourceRuns.id)
    )
    .where(and(eq(workflowDecisions.id, decision), ofRun(run)))
    .get();
  if (!row) {
    throw notFound();
  }
  return retainedDecision(row);
};

/**
 * What the run's decision `decision` asks, as its row keeps it: whom, what
 * and about what. Its reviewer sees exactly this.
 */
export const decisionAsks = async (
  env: Env,
  run: DecisionRun,
  decision: string
): Promise<{
  deciders: string;
  recipients: string[];
  description: string;
  input: Json | null;
}> => {
  const { deciders, description, input } = await runDecision(
    env,
    run,
    decision
  );
  const stored = await drizzle(env.DB)
    .select({ deciders: workflowDecisionRecipients.deciders })
    .from(workflowDecisionRecipients)
    .where(eq(workflowDecisionRecipients.decisionId, decision))
    .orderBy(workflowDecisionRecipients.deciders);
  return {
    deciders,
    recipients:
      stored.length === 0 ? [deciders] : stored.map((row) => row.deciders),
    description,
    input: input ?? null,
  };
};

/** The deadline of the run's decision `decision`, in milliseconds. */
export const decisionDeadline = async (
  env: Env,
  run: DecisionRun,
  decision: string
): Promise<number> => {
  const row = await runDecision(env, run, decision);
  return row.expiresAt.getTime();
};

/**
 * Stored deciders (`role:admin`, `decidersSchema`) as their kind and ID:
 * the ID is everything after the first `:`.
 */
const decidersOf = (deciders: string): { kind: string; id: string } => {
  const colon = deciders.indexOf(":");
  return colon === -1
    ? { kind: "", id: "" }
    : { kind: deciders.slice(0, colon), id: deciders.slice(colon + 1) };
};

/** Members the deciders name, as a condition on `members`. */
const decidersCondition = (deciders: string): SQL => {
  const { kind, id } = decidersOf(deciders);
  switch (kind) {
    case "person": {
      return eq(members.userId, id);
    }
    case "role": {
      return eq(members.role, id);
    }
    case "team": {
      return sql`EXISTS (
        SELECT 1 FROM ${teamMembers}
        INNER JOIN ${teams} ON ${teams.id} = ${teamMembers.teamId}
        WHERE ${teamMembers.userId} = ${members.userId}
          AND ${teamMembers.teamId} = ${id}
          AND ${teams.organizationId} = ${organizationId}
      )`;
    }
    default: {
      return sql`0`;
    }
  }
};

/**
 * Members a decision row's deciders column names, as a condition on
 * `members`: `decidersCondition` for a column, so one statement holds many
 * decisions to it, each by its own deciders.
 */
const decidersColumnCondition = (deciders: SQLiteColumn): SQL => sql`(
  (substr(${deciders}, 1, 7) = 'person:'
    AND substr(${deciders}, 8) = ${members.userId})
  OR (substr(${deciders}, 1, 5) = 'role:'
    AND substr(${deciders}, 6) = ${members.role})
  OR (substr(${deciders}, 1, 5) = 'team:' AND EXISTS (
    SELECT 1 FROM ${teamMembers}
    INNER JOIN ${teams} ON ${teams.id} = ${teamMembers.teamId}
    WHERE ${teamMembers.userId} = ${members.userId}
      AND ${teamMembers.teamId} = substr(${deciders}, 6)
      AND ${teams.organizationId} = ${organizationId}))
)`;

/**
 * Members one of decision `decision`'s recipients names, when it has more
 * than one (`workflow_decision_recipients`), as a condition on `members`.
 */
const recipientsCondition = (
  decision: string | SQLiteColumn
): SQL => sql`EXISTS (
  SELECT 1 FROM ${workflowDecisionRecipients} AS named
  WHERE named.decision_id = ${decision}
    AND (
      (substr(named.deciders, 1, 7) = 'person:'
        AND substr(named.deciders, 8) = ${members.userId})
      OR (substr(named.deciders, 1, 5) = 'role:'
        AND substr(named.deciders, 6) = ${members.role})
      OR (substr(named.deciders, 1, 5) = 'team:' AND EXISTS (
        SELECT 1 FROM ${teamMembers}
        INNER JOIN ${teams} ON ${teams.id} = ${teamMembers.teamId}
        WHERE ${teamMembers.userId} = ${members.userId}
          AND ${teamMembers.teamId} = substr(named.deciders, 6)
          AND ${teams.organizationId} = ${organizationId}))
    )
)`;

/**
 * The members who may answer a decision now, as a condition on `members`:
 * active members of the organization its deciders name, but never whoever
 * started its run (R8). A `person:` decision names one person, so it only
 * leaves out its starter by naming someone else; one naming exactly the
 * starter is their own confirmation, and stands, unless the decision
 * excludes its starter (`starterExcluded`: its reviewer was chosen at run
 * time, perhaps by the starter themselves). The one place these rules
 * live: who is asked, who counts toward the cap, and who may answer all go
 * by it. A run's starter is the person it acts for.
 */
const eligibleMembers = (
  deciders: string | SQLiteColumn,
  run: {
    /** The decision's ID: its recipients, if it has more than one. */
    id: string | SQLiteColumn;
    resourceRunId: string | null | SQLiteColumn;
  },
  starterExcluded: boolean | SQLiteColumn
): SQL => {
  const notStarter = sql`NOT EXISTS (
    SELECT 1 FROM ${workflowResourceRuns}
    WHERE ${workflowResourceRuns.id} = ${run.resourceRunId}
      AND ${workflowResourceRuns.principalId} = ${members.userId}
  )`;
  let starter: SQL | undefined = notStarter;
  if (typeof deciders !== "string") {
    // As below, read from the row: a `person:` decision leaves out its
    // starter only when it excludes them.
    starter = sql`((substr(${deciders}, 1, 7) = 'person:' AND ${starterExcluded} = 0) OR ${notStarter})`;
  } else if (decidersOf(deciders).kind === "person") {
    if (typeof starterExcluded === "boolean") {
      starter = starterExcluded ? notStarter : undefined;
    } else {
      starter = sql`(${starterExcluded} = 0 OR ${notStarter})`;
    }
  }
  const named =
    typeof deciders === "string"
      ? decidersCondition(deciders)
      : decidersColumnCondition(deciders);
  return (
    and(
      eq(members.organizationId, organizationId),
      mayAct(members.userId),
      or(named, recipientsCondition(run.id)),
      starter
    ) ?? sql`0`
  );
};

/**
 * That `userId` may answer the decision of each row now, as a condition on
 * `workflow_decisions` (`eligibleMembers`, by each row's own deciders): for
 * a statement that lists decisions, so one nobody asks of them never
 * shapes its page. Staff, who aren't members, are asked nothing.
 */
export const answerableByNow = (db: DrizzleD1Database, userId: string): SQL =>
  exists(
    db
      .select({ one: sql`1` })
      .from(members)
      .where(
        and(
          eq(members.userId, userId),
          eligibleMembers(
            workflowDecisions.deciders,
            {
              id: workflowDecisions.id,
              resourceRunId: workflowDecisions.resourceRunId,
            },
            workflowDecisions.starterExcluded
          )
        )
      )
  );

/**
 * That the decision of each row of an independent run goes on and still
 * takes answers at `now`, as a condition on `workflow_decisions`: open,
 * before its deadline, its run going on (`resourceRunGoesOn`). The one
 * rule for whether a run waits for an answer, wherever it is shown
 * (workflows/run-view.ts, overview.ts, today.ts): a run
 * whose cancel was admitted takes no answer, so waits for none, and shows
 * as running until the engine stops it.
 */
export const resourceDecisionPending = (now: Date): SQL =>
  and(
    stillOpen(workflowDecisions, now),
    resourceRunGoesOn(workflowDecisions.resourceRunId)
  ) ?? sql`0`;

/**
 * That `userId` may answer the decision now, as a condition on its row
 * (`eligibleMembers`), so it holds in the very statement that answers.
 */
const mayAnswer = (
  db: DrizzleD1Database,
  userId: string,
  deciders: string
): SQL =>
  and(
    eq(workflowDecisions.deciders, deciders),
    exists(
      db
        .select({ one: sql`1` })
        .from(members)
        .where(
          and(
            eq(members.userId, userId),
            eligibleMembers(
              deciders,
              {
                id: workflowDecisions.id,
                resourceRunId: workflowDecisions.resourceRunId,
              },
              workflowDecisions.starterExcluded
            )
          )
        )
    )
  ) ?? sql`0`;

/**
 * Tells each of `userIds` who has a chat with Stephen in a chat app of
 * decision `decisionId`, once, with its link (channels/reach.ts); the
 * rest find it in their inbox alone. Never fails the ask.
 */
const tellInTheirChats = async (
  env: Env,
  decisionId: string,
  userIds: readonly string[]
): Promise<void> => {
  const origin = signInConfig(env)?.origin;
  if (origin === undefined) {
    return;
  }
  const link = new URL(`/decisions/${encodeURIComponent(decisionId)}`, origin)
    .href;
  await Promise.all(
    userIds.map(
      async (userId) =>
        await tellInChat(env, userId, `decision:${decisionId}`, (locale) =>
          say("decisionWaiting", locale, { link })
        )
    )
  );
};

/**
 * A lost reply can outlive the access change that caused the refusal.
 * Throw the reason recorded with the receipt, even if access changed again.
 */
const checkAskRefusal = async (
  env: Env,
  runId: string,
  status: DecisionRow["status"]
): Promise<void> => {
  if (status === "binding_withdrawn" || status === "evidence_withdrawn") {
    await tellDecisionFollowers(env, runId);
  }
  if (status === "binding_refused" || status === "binding_withdrawn") {
    throw workflowResourceErrors.create("workflow.call_denied");
  }
  if (status === "evidence_refused" || status === "evidence_withdrawn") {
    throw workflowResourceErrors.create("brain.revoked");
  }
};

/**
 * Publishes a private decision under the current authority and lease.
 * An expired preparation stays private and the run takes its timeout.
 * List and message up to {@link maxDeciders} people. Larger groups get
 * the inbox alone and the audit records only their size.
 */
export const askDecision = async (
  env: Env,
  run: DecisionRun,
  decision: string,
  authorityOf: () => Promise<{
    allowed: SQL;
    code: "workflow.call_denied" | "brain.revoked";
    receipt: AuditEntry;
  }>,
  requireLease: () => void
): Promise<void> => {
  const db = drizzle(env.DB);
  // Read only routing and state. A cancelled run no longer owns the ask,
  // even when a previous attempt left a refusal to replay.
  const row = await db
    .select({
      id: workflowDecisions.id,
      resourceRunId: workflowDecisions.resourceRunId,
      step: workflowDecisions.step,
      deciders: workflowDecisions.deciders,
      starterExcluded: workflowDecisions.starterExcluded,
      status: workflowDecisions.status,
      expiresAt: workflowDecisions.expiresAt,
      live: sql<number>`${liveRunOf(run)}`,
      policyGeneration: workflowResources.policyGeneration,
    })
    .from(workflowDecisions)
    .leftJoin(workflowResources, eq(workflowResources.id, run.workflow))
    .where(and(eq(workflowDecisions.id, decision), ofRun(run)))
    .get();
  if (!row) {
    throw notFound();
  }
  if (!row.live) {
    throw executionErrors.create("execution.stale_attempt");
  }
  await checkAskRefusal(env, run.runId, row.status);
  if (
    (row.status !== "prepared" && row.status !== "open") ||
    row.expiresAt.getTime() <= Date.now()
  ) {
    return;
  }
  // A replay of a settled ask needs no evidence service to recover its outcome.
  const authority = await authorityOf();
  const eligible = eligibleMembers(row.deciders, row, row.starterExcluded);
  const people = await db
    .select({ userId: members.userId })
    .from(members)
    .where(eligible)
    .orderBy(members.userId)
    .limit(maxDeciders + 1);
  const whom =
    people.length <= maxDeciders
      ? people.map(({ userId }) => userId)
      : undefined;
  const recipients = whom?.length ?? (await db.$count(members, eligible));
  const entry = decisionEntry(runActor, "workflow.decision.asked", run, row, {
    recipients,
    listed: whom !== undefined,
  });
  // A share can change the policy without withdrawing access. Neither
  // publish nor permanently refuse a decision using a stale source check.
  const liveDecision = and(eq(workflowDecisions.id, row.id), liveRunOf(run));
  const checkedDecision = and(
    liveDecision,
    workflowPolicyHolds(run.workflow, row.policyGeneration)
  );
  const timely = sql`${workflowDecisions.expiresAt} > ${databaseNow}`;
  const denied = and(
    checkedDecision,
    timely,
    inArray(workflowDecisions.status, ["prepared", "open"]),
    sql`NOT (${authority.allowed})`
  );
  const evidenceRevoked = authority.code === "brain.revoked";
  // Only the transition records an ask. If the host restarts after commit,
  // replay still refreshes inboxes and delivers the same keyed chat message.
  requireLease();
  const {
    4: [current],
  } = await auditedBatch(env, db, [
    db
      .update(workflowDecisions)
      .set({ status: "open", openedAt: new Date() })
      .where(
        and(
          checkedDecision,
          eq(workflowDecisions.status, "prepared"),
          timely,
          authority.allowed
        )
      ),
    outboxedIfChanged(
      db,
      whom === undefined ? entry : { ...entry, provenance: whom }
    ),
    // A catch can keep the run alive. Withdraw an open ask, or keep
    // a refused preparation private. Only the transition earns a receipt,
    // even after a lost reply and an outbox drain.
    db
      .update(workflowDecisions)
      .set({
        status: sql`CASE WHEN ${workflowDecisions.status} = 'prepared'
          THEN ${evidenceRevoked ? "evidence_refused" : "binding_refused"}
          ELSE ${evidenceRevoked ? "evidence_withdrawn" : "binding_withdrawn"} END`,
      })
      .where(denied),
    outboxedIfChanged(db, {
      ...authority.receipt,
      detail: { ...authority.receipt.detail, decision: row.id },
    }),
    db
      .select({
        status: workflowDecisions.status,
        timely: sql<number>`${timely}`.as("timely"),
        policyGeneration: workflowResources.policyGeneration,
      })
      .from(workflowDecisions)
      .innerJoin(workflowResources, eq(workflowResources.id, run.workflow))
      .where(and(liveDecision, isNull(workflowResources.deletedAt))),
  ]);
  if (!current) {
    throw executionErrors.create("execution.stale_attempt");
  }
  if (current.policyGeneration !== row.policyGeneration) {
    await askDecision(env, run, decision, authorityOf, requireLease);
    return;
  }
  await checkAskRefusal(env, run.runId, current.status);
  if (current.timely && current.status === "open") {
    await tellDecisionFollowers(env, run.runId);
    if (whom !== undefined) {
      await tellInTheirChats(env, row.id, whom);
    }
  }
};

/**
 * How the run's decision stands now. With `close`, an open one is closed
 * first, timed out, in the same one conditional update an answer uses: an
 * answer that lands first is the outcome instead.
 */
export const decisionOutcome = async (
  env: Env,
  run: DecisionRun,
  decision: string,
  close: boolean
): Promise<DecisionOutcome> => {
  const found = await runDecision(env, run, decision);
  if (close && found.status === "open") {
    const db = drizzle(env.DB);
    const [[closed]] = await auditedBatch(env, db, [
      db
        .update(workflowDecisions)
        .set({ status: "timed_out" })
        .where(
          and(
            eq(workflowDecisions.id, found.id),
            eq(workflowDecisions.status, "open")
          )
        )
        .returning({ id: workflowDecisions.id }),
      outboxedIfChanged(
        db,
        decisionEntry(runActor, "workflow.decision.timed_out", run, found)
      ),
    ]);
    if (closed) {
      await tellDecisionFollowers(env, run.runId);
    }
  }
  const row = close ? await runDecision(env, run, decision) : found;
  if (
    (row.status === "approved" || row.status === "rejected") &&
    row.decidedBy !== null
  ) {
    return {
      answered: true,
      approved: row.status === "approved",
      by: row.decidedBy,
      payload: row.payload ?? null,
    };
  }
  return { answered: false };
};

// Person side: the `decisions` RPC (rpc.ts).

/** What a decision shows when the reviewer or the run lacks access. */
export const withheldAskText =
  "Grasp can't show what this decision asks because access to its sources is restricted.";

/**
 * What a decision shows in place of what it asks while its run's
 * evidence can't be checked (`runsEvidence`): for now.
 */
export const uncheckedAskText =
  "What this decision asks can't be shown right now. Try again in a moment.";

/**
 * Why `found` takes no `answer` for what it asks, if it takes none: any
 * answer while its run's evidence can't be checked
 * (`decision.unavailable`), and an approval of what is withheld from
 * whoever gives it (`decision.withheld`), a rejection alone taken. An
 * answer is an approval or a rejection, whatever the contract's response
 * schema asks besides (`payload`), so every decision has a rejection.
 */
const askRefusal = (
  found: Pick<DecisionWithRun, "evidence">,
  answer: DecisionAnswerInput
): "decision.unavailable" | "decision.withheld" | undefined => {
  if (found.evidence === "unchecked") {
    return "decision.unavailable";
  }
  return found.evidence === "refused" && answer.approved
    ? "decision.withheld"
    : undefined;
};

/** A decision with what the people who answer it see of it. */
interface DecisionWithRun {
  decision: DecisionRow;
  run: DecisionRun;
  /** The name of the run's workflow. */
  name: string;
  /** Whether its run goes on (`runUnended`): an open one takes answers. */
  goesOn: boolean;
  decidedByName: string | null;
  /**
   * How its run's evidence stands (`runsEvidence`), as decided as it was
   * read: unless it holds, what it asks is not shown.
   */
  evidence: EvidenceState;
  policyGeneration: number | null;
  sources: AppSources | undefined;
}

/** A decision's row with its run's, as `decisionWithRun` reads them. */
const decisionRead = async (db: DrizzleD1Database, id: string) =>
  await db
    .select({
      decision: workflowDecisions,
      endedAt: workflowResourceRuns.endedAt,
      detailsRemovedAt: workflowStartReceipts.detailsRemovedAt,
      resourceId: workflowResourceRuns.workflowResourceId,
      resourceName: workflowResources.name,
      policyGeneration: workflowResources.policyGeneration,
      resourceVersion: workflowResourceRuns.version,
      principalId: workflowResourceRuns.principalId,
      goesOn: sql<number>`${runUnended()}`,
      decidedByName: users.name,
    })
    .from(workflowDecisions)
    .leftJoin(
      workflowResourceRuns,
      eq(workflowResourceRuns.id, workflowDecisions.resourceRunId)
    )
    .leftJoin(
      workflowResources,
      eq(workflowResources.id, workflowResourceRuns.workflowResourceId)
    )
    .leftJoin(
      workflowStartReceipts,
      eq(workflowStartReceipts.id, workflowResourceRuns.id)
    )
    .leftJoin(users, eq(users.id, workflowDecisions.decidedBy))
    .where(and(eq(workflowDecisions.id, id), publishedDecision))
    .get();

/**
 * The run `found` names, with its workflow's name and its person, if it
 * has one.
 */
const runOfRead = (
  found: NonNullable<Awaited<ReturnType<typeof decisionRead>>>
):
  | (Pick<DecisionWithRun, "run" | "name"> & { principal: string })
  | undefined => {
  const { decision: row } = found;
  if (
    row.resourceRunId !== null &&
    found.resourceId !== null &&
    found.resourceVersion !== null &&
    found.principalId !== null
  ) {
    return {
      run: {
        runId: row.resourceRunId,
        workflow: found.resourceId,
        version: found.resourceVersion,
      },
      name: found.resourceName ?? "",
      principal: found.principalId,
    };
  }
  return undefined;
};

/** A decision as `decisionWithRun` reads it, before its run is checked. */
type DecisionRead = Omit<DecisionWithRun, "evidence" | "sources"> & {
  principal: string;
};

/** Decision `decision` as read, its run unchecked; `decision.not_found` for none. */
const decisionUnchecked = async (
  env: Env,
  decision: unknown
): Promise<DecisionRead> => {
  const id = identifierSchema.safeParse(decision);
  if (!id.success) {
    throw notFound();
  }
  const found = await decisionRead(drizzle(env.DB), id.data);
  const ran = found === undefined ? undefined : runOfRead(found);
  if (found === undefined || ran === undefined) {
    throw notFound();
  }
  return {
    ...ran,
    decision: retainedDecision(found),
    policyGeneration: found.policyGeneration,
    goesOn: found.goesOn === 1,
    decidedByName: found.decidedByName,
  };
};

/**
 * `read`, each with how its run's evidence stands: checked together with
 * the others' (`runsEvidence`), each run once however many of them it
 * asked.
 */
const checkedAll = async (
  env: Env,
  by: Identity,
  read: readonly DecisionRead[]
): Promise<DecisionWithRun[]> => {
  const { states, readable } = await runsEvidenceWithSources(
    env,
    by.userId,
    read.map(({ run, principal }) => ({
      runId: run.runId,
      workflowId: run.workflow,
      principal,
    }))
  );
  return read.map(({ principal: _principal, ...found }) => ({
    ...found,
    evidence: states.get(found.run.runId) ?? "unchecked",
    sources: readable.get(found.run.workflow),
  }));
};

const decisionWithRun = async (
  env: Env,
  by: Identity,
  decision: unknown
): Promise<DecisionWithRun> => {
  const [found] = await checkedAll(env, by, [
    await decisionUnchecked(env, decision),
  ]);
  if (found === undefined) {
    throw notFound();
  }
  return found;
};

/** Whether `by` may answer the decision now (`mayAnswer`). */
const mayAnswerNow = async (
  env: Env,
  by: Identity,
  row: DecisionRow
): Promise<boolean> => {
  const db = drizzle(env.DB);
  const found = await db
    .select({ id: workflowDecisions.id })
    .from(workflowDecisions)
    .where(
      and(
        eq(workflowDecisions.id, row.id),
        mayAnswer(db, by.userId, row.deciders)
      )
    )
    .get();
  return found !== undefined;
};

/** The decision, if `by` may answer it now. */
const allowedDecision = async (
  env: Env,
  by: Identity,
  decision: unknown
): Promise<DecisionWithRun> => {
  const found = await decisionWithRun(env, by, decision);
  if (!(await mayAnswerNow(env, by, found.decision))) {
    throw decisionErrors.create("decision.forbidden");
  }
  return found;
};

/**
 * Where a decision stands as its page shows it: an open decision of a run
 * that has ended, or that someone asked to cancel, takes no answer
 * (`runUnended`), and shows as `closed`.
 */
const statusOf = ({
  decision,
  goesOn,
}: DecisionWithRun): DecisionView["status"] =>
  decision.status === "approved" ||
  decision.status === "rejected" ||
  decision.status === "timed_out" ||
  (decision.status === "open" && goesOn)
    ? decision.status
    : "closed";

/** Where the decision's run is, as its page names it. */
const sourceOf = ({
  run,
  name,
}: DecisionWithRun): Pick<DecisionView, "workflowResource" | "workflow"> => ({
  workflowResource: {
    id: workflowResourceIdSchema.parse(run.workflow),
    name,
  },
  workflow: workflowIdSchema.parse(name),
});

/**
 * What a decision asks as it is shown: withheld once its run may no
 * longer read what it read, not shown while that can't be checked, or
 * gone with its run's details (workflows/retention.ts), which empties it
 * (none is asked with an empty description), each saying so.
 */
const askedOf = ({
  decision,
  evidence,
}: DecisionWithRun): Pick<
  DecisionView,
  "description" | "input" | "withheld"
> => {
  if (evidence === "refused") {
    return { description: withheldAskText, withheld: "revoked" };
  }
  if (evidence === "unchecked") {
    return { description: uncheckedAskText, withheld: "unchecked" };
  }
  return {
    description:
      decision.description === "" ? removedText : decision.description,
    ...(decision.input === null ? {} : { input: decision.input }),
  };
};

/**
 * The pinned fields of the decision a person reviews before answering:
 * what it asks as it is shown (`askedOf`), so its fingerprint holds
 * nothing of what one that isn't shown asks.
 */
const contextOf = (found: DecisionWithRun): ReviewContext => {
  const { decision, run } = found;
  const asked = askedOf(found);
  return {
    decision: decision.id,
    run: run.runId,
    workflow: run.workflow,
    version: run.version,
    step: decision.step,
    deciders: decision.deciders,
    description:
      asked.withheld === undefined ? decision.description : asked.description,
    expiresAt: decision.expiresAt,
    input: asked.withheld === undefined ? (decision.input ?? null) : null,
  };
};

const toView = async (
  env: Env,
  found: DecisionWithRun
): Promise<DecisionView> => {
  const { decision, run, decidedByName } = found;
  return {
    id: decision.id,
    ...sourceOf(found),
    run: runIdSchema.parse(run.runId),
    ...askedOf(found),
    status: statusOf(found),
    expiresAt: decision.expiresAt.toISOString(),
    revision: await contextFingerprint(contextOf(found)),
    ...(decision.decidedBy !== null && decision.decidedAt !== null
      ? {
          decided: {
            by: { userId: decision.decidedBy, name: decidedByName ?? "" },
            at: decision.decidedAt.toISOString(),
          },
        }
      : {}),
  };
};

/** A decision `by` may answer. */
export const decisionFor = async (
  env: Env,
  by: Identity,
  decision: unknown
): Promise<DecisionView> =>
  await toView(env, await allowedDecision(env, by, decision));

/**
 * Of `decisions`, the ones `by` may answer now (`mayAnswer`). One query
 * per distinct set of deciders among them, all in one batch: one round
 * trip, and one snapshot.
 */
export const answerableBy = async (
  env: Env,
  by: Member,
  decisions: readonly { id: string; deciders: string }[]
): Promise<Set<string>> => {
  if (decisions.length === 0) {
    return new Set();
  }
  const byDeciders = new Map<string, string[]>();
  for (const { id, deciders } of decisions) {
    byDeciders.set(deciders, [...(byDeciders.get(deciders) ?? []), id]);
  }
  const db = drizzle(env.DB);
  const [first, ...rest] = [...byDeciders].map(([deciders, ids]) =>
    db
      .select({ id: workflowDecisions.id })
      .from(workflowDecisions)
      .where(
        and(
          inList(workflowDecisions.id, ids),
          publishedDecision,
          mayAnswer(db, by.userId, deciders)
        )
      )
  );
  // Never without one: there is a decision (see above).
  if (first === undefined) {
    return new Set();
  }
  const found = await db.batch([first, ...rest]);
  return new Set(found.flat().map(({ id }) => id));
};

/**
 * The decisions waiting for `by` (`waitingDecisions`): the latest that many
 * listed at once, each its own read.
 */
export const maxWaitingDecisions = 50;

/** Open decisions `waitingDecisions` reads at once. */
const waitingPageRows = 100;

/**
 * The most open decisions `waitingDecisions` reads for one person: past
 * that, older ones they may answer wait for newer ones to close.
 */
const waitingScanMax = 2000;

/**
 * The open decisions `by` may answer now, latest first, at most
 * {@link maxWaitingDecisions}, so a person asked by a JSON workflow,
 * which has no App code of its own to tell them, finds it waiting for
 * them (their inbox). Read by
 * the deciders that could name them (themselves, their role, their teams),
 * a page at a time, then held to who may answer each now (`answerableBy`),
 * as answering is. Given `workflow`, the ID of a live workflow `by` was
 * checked to have a role in, only its runs' decisions, for its page, or
 * those of its `run`.
 */
export const waitingDecisions = async (
  env: Env,
  by: Identity,
  workflow?: string,
  run?: string
): Promise<DecisionView[]> => {
  const db = drizzle(env.DB);
  const naming = [
    `person:${by.userId}`,
    `role:${by.role}`,
    ...by.teams.map(({ id }) => `team:${id}`),
  ];
  const now = new Date();
  const ids: string[] = [];
  let after: { openedAt: Date; id: string } | undefined;
  // A page at a time, latest first, until a page's worth they may answer:
  // decisions naming them they don't answer (their own run's, R8) never
  // hide older ones they do. At most `waitingScanMax` rows are read.
  for (let scanned = 0; scanned < waitingScanMax;) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    const page = await db
      .select({
        id: workflowDecisions.id,
        deciders: workflowDecisions.deciders,
        openedAt: workflowDecisions.openedAt,
      })
      .from(workflowDecisions)
      .where(
        and(
          stillOpen(workflowDecisions, now),
          or(
            inList(workflowDecisions.deciders, naming),
            // One asked of several, them among them.
            inArray(
              workflowDecisions.id,
              db
                .select({ id: workflowDecisionRecipients.decisionId })
                .from(workflowDecisionRecipients)
                .where(inList(workflowDecisionRecipients.deciders, naming))
            )
          ),
          runUnended(),
          workflow === undefined
            ? undefined
            : inArray(
                workflowDecisions.resourceRunId,
                db
                  .select({ id: workflowResourceRuns.id })
                  .from(workflowResourceRuns)
                  .where(eq(workflowResourceRuns.workflowResourceId, workflow))
              ),
          run === undefined
            ? undefined
            : eq(workflowDecisions.resourceRunId, run),
          after === undefined
            ? undefined
            : sql`(${workflowDecisions.openedAt}, ${workflowDecisions.id}) < (${after.openedAt.getTime()}, ${after.id})`
        )
      )
      .orderBy(desc(workflowDecisions.openedAt), desc(workflowDecisions.id))
      .limit(waitingPageRows);
    // oxlint-disable-next-line no-await-in-loop -- as its page was read
    const answerable = await answerableBy(env, by, page);
    for (const { id } of page) {
      if (answerable.has(id) && ids.length < maxWaitingDecisions) {
        ids.push(id);
      }
    }
    scanned += page.length;
    const last = page.at(-1);
    if (
      last === undefined ||
      page.length < waitingPageRows ||
      ids.length >= maxWaitingDecisions
    ) {
      break;
    }
    after = { openedAt: last.openedAt, id: last.id };
  }
  const read = await Promise.all(
    ids.map(async (id) => {
      try {
        return [await decisionUnchecked(env, id)];
      } catch (error) {
        // One gone since it was listed leaves the rest of the inbox.
        if (decisionErrors.codeOf(error) === "decision.not_found") {
          return [];
        }
        throw error;
      }
    })
  );
  const checked = await checkedAll(env, by, read.flat());
  return await Promise.all(
    checked.map(async (found) => await toView(env, found))
  );
};

/** Why an answer, or its confirmation, was refused, as audited. */
type RefusalCode =
  | "decision.closed"
  | "decision.withheld"
  | "decision.unavailable"
  | "decision.forbidden"
  | "decision.unconfirmed"
  | "decision.conflict";

/**
 * Records that `by`'s answer to a decision, or its confirmation
 * (`stage: "confirm"`), was refused (`code`): nobody may answer it, or
 * nobody may any more (it was answered, it timed out, its run ended or a
 * cancel of it was admitted), the answer wasn't confirmed as given, or
 * the decision changed since it was reviewed. Who tried, and why, never
 * what they answered nor their confirmation. A refusal that can't be
 * recorded fails the call as one to try again: none goes unrecorded.
 */
const auditRefusal = async (
  env: Env,
  by: Identity,
  found: DecisionWithRun,
  code: RefusalCode,
  where: { via?: PageVia; stage?: "confirm" }
): Promise<void> => {
  const db = drizzle(env.DB);
  const { run } = found;
  await auditedBatch(env, db, [
    outboxed(
      db,
      decisionEntry(
        actorOf(by),
        "workflow.decision.answer_refused",
        run,
        found.decision,
        {
          errorCode: code,
          ...viaDetail(where.via),
          ...(where.stage === undefined ? {} : { stage: where.stage }),
        }
      )
    ),
  ]);
};

/**
 * `answer` as an answer to decision `row`, normalized as it is recorded
 * (`normalizedAnswer`); `decision.invalid` for anything else, and for a
 * payload (none being `null`) the decision's response schema doesn't take
 * exactly (an independent run's, from its contract): an answer its run
 * couldn't take is never recorded, so it never closes the decision.
 */
const answerOf = (
  answer: unknown,
  row: Pick<DecisionRow, "response">
): DecisionAnswerInput => {
  const parsed: DecisionAnswerInput = decisionErrors.parse(
    "decision.invalid",
    answerSchema,
    answer
  );
  const normalized = normalizedAnswer(parsed);
  if (
    normalized.payload !== undefined &&
    new TextEncoder().encode(JSON.stringify(normalized.payload)).length >
      maxPayloadBytes
  ) {
    throw decisionErrors.create("decision.invalid", {
      issues: [`payload: at most ${maxPayloadBytes} bytes of JSON`],
    });
  }
  if (
    row.response !== null &&
    !takesExactly(row.response, normalized.payload ?? null)
  ) {
    throw decisionErrors.create("decision.invalid", {
      issues: ["payload: Not what this decision takes as an answer."],
    });
  }
  return normalized;
};

/**
 * Whether the decision already holds exactly `answer`, given by `by`: the
 * answer is recorded, and giving it again asks nothing and writes nothing.
 */
const recordedFor = async (
  found: DecisionWithRun,
  by: Identity,
  answer: DecisionAnswerInput
): Promise<boolean> => {
  const { decision } = found;
  if (
    decision.decidedBy !== by.userId ||
    (decision.status !== "approved" && decision.status !== "rejected")
  ) {
    return false;
  }
  const [recorded, given] = await Promise.all([
    responseFingerprint({
      approved: decision.status === "approved",
      payload: decision.payload ?? null,
    }),
    responseFingerprint(answer),
  ]);
  return recorded === given;
};

/** Whether the decision takes an answer at `now`, as its page shows it. */
const takesAnswers = (found: DecisionWithRun, now: Date): boolean =>
  statusOf(found) === "open" &&
  found.decision.expiresAt.getTime() > now.getTime();

/**
 * What the trusted host decision UI shows `by` before they confirm
 * `answer`: the decision with its review context, and the answer as it
 * would be recorded. `recorded` when they already gave exactly that
 * answer, which asks nothing more. Only someone who may answer the
 * decision sees it; one that takes no answer is `decision.closed`.
 */
export const reviewDecision = async (
  env: Env,
  by: Identity,
  decision: unknown,
  answer: unknown
): Promise<DecisionReview> => {
  const found = await allowedDecision(env, by, decision);
  const response = answerOf(answer, found.decision);
  if (await recordedFor(found, by, response)) {
    return { state: "recorded", decision: await toView(env, found) };
  }
  if (!takesAnswers(found, new Date())) {
    throw decisionErrors.create("decision.closed");
  }
  const refused = askRefusal(found, response);
  if (refused !== undefined) {
    throw decisionErrors.create(refused);
  }
  return { state: "review", decision: await toView(env, found), response };
};

/**
 * Mints `by`'s one-use confirmation of `answer` to a decision, as they
 * reviewed it at `revision`, once they confirmed it in the trusted host
 * decision UI: bound to them, the decision, its review context and that
 * answer, for {@link confirmationTtlMs}. It replaces any earlier one of
 * theirs for the decision; expired ones are dropped on the way. A context
 * that changed since `revision` is a `decision.conflict`. Refusals are
 * audited as the answer's would be. The token is handed back once and
 * kept only as its hash.
 */
export const confirmDecision = async (
  env: Env,
  by: Identity,
  decision: unknown,
  revision: unknown,
  answer: unknown,
  via?: PageVia
): Promise<DecisionConfirmation> => {
  const found = await decisionWithRun(env, by, decision);
  const where = via === undefined ? {} : { via };
  const refuse = async (code: RefusalCode) => {
    await auditRefusal(env, by, found, code, { ...where, stage: "confirm" });
    return decisionErrors.create(code);
  };
  if (!(await mayAnswerNow(env, by, found.decision))) {
    throw await refuse("decision.forbidden");
  }
  const response = answerOf(answer, found.decision);
  const now = new Date();
  if (!takesAnswers(found, now)) {
    throw await refuse("decision.closed");
  }
  const refused = askRefusal(found, response);
  if (refused !== undefined) {
    throw await refuse(refused);
  }
  const context = await contextFingerprint(contextOf(found));
  if (revision !== context) {
    throw await refuse("decision.conflict");
  }
  const { token, hash } = await newConfirmationToken();
  const expiresAt = new Date(now.getTime() + confirmationTtlMs);
  const db = drizzle(env.DB);
  const { run } = found;
  await auditedBatch(env, db, [
    db
      .delete(workflowDecisionConfirmations)
      .where(lte(workflowDecisionConfirmations.expiresAt, now)),
    db
      .delete(workflowDecisionConfirmations)
      .where(
        and(
          eq(workflowDecisionConfirmations.decisionId, found.decision.id),
          eq(workflowDecisionConfirmations.userId, by.userId)
        )
      ),
    db.insert(workflowDecisionConfirmations).values({
      tokenHash: hash,
      decisionId: found.decision.id,
      userId: by.userId,
      contextFingerprint: context,
      responseFingerprint: await responseFingerprint(response),
      createdAt: now,
      expiresAt,
    }),
    // Who confirmed, where, and until when: never the token, nor what
    // they answer (the answer's own entry says that).
    outboxed(
      db,
      decisionEntry(
        actorOf(by),
        "workflow.decision.confirmed",
        run,
        found.decision,
        { ...viaDetail(via), expiresAt: expiresAt.toISOString() }
      )
    ),
  ]);
  return { confirmation: token, expiresAt: expiresAt.toISOString() };
};

/**
 * Why `by`'s confirmed answer wasn't taken, as the decision stands now,
 * or nothing when exactly that answer of theirs is the decision.
 */
const refusalOf = async (
  env: Env,
  by: Identity,
  found: DecisionWithRun,
  answer: DecisionAnswerInput,
  confirmed?: { context: string }
): Promise<RefusalCode | undefined> => {
  if (!(await mayAnswerNow(env, by, found.decision))) {
    return "decision.forbidden";
  }
  if (await recordedFor(found, by, answer)) {
    return undefined;
  }
  if (!takesAnswers(found, new Date())) {
    return "decision.closed";
  }
  const refused = askRefusal(found, answer);
  if (refused !== undefined) {
    return refused;
  }
  if (confirmed === undefined) {
    return "decision.unconfirmed";
  }
  return confirmed.context === (await contextFingerprint(contextOf(found)))
    ? "decision.unconfirmed"
    : "decision.conflict";
};

/**
 * Answers a decision for `by`, if they may, once, with their one-use
 * `confirmation` of exactly this answer against the decision as it stands
 * (`confirmDecision`): the first answer, before the deadline and while
 * the run goes on, is the decision, and anything after it is
 * `decision.closed`. Exactly that answer again, by them, is the recorded
 * decision, and needs no confirmation. The answer's update requires the
 * confirmation, and the same batch takes it, audits the answer and owes
 * the run its wake: all of them, or none. `via` says where they answered,
 * when not on the decision's own page: on one of the App's pages
 * (`page`). The audit log says so.
 */
export const answerDecision = async (
  env: Env,
  by: Identity,
  decision: unknown,
  answer: unknown,
  confirmation: unknown,
  via?: PageVia
): Promise<DecisionView> => {
  const found = await decisionWithRun(env, by, decision);
  const refuse = async (code: RefusalCode) => {
    await auditRefusal(env, by, found, code, via === undefined ? {} : { via });
    return decisionErrors.create(code);
  };
  if (!(await mayAnswerNow(env, by, found.decision))) {
    throw await refuse("decision.forbidden");
  }
  const response = answerOf(answer, found.decision);
  const row = found.decision;
  // Why the answer isn't taken, as the decision stands now, read afresh:
  // another request may have answered it meanwhile. Exactly this answer
  // of theirs being the decision now (a retry racing its original) is
  // that decision, given back.
  const notTaken = async (confirmed?: {
    context: string;
  }): Promise<DecisionView> => {
    const current = await decisionWithRun(env, by, row.id);
    const code = await refusalOf(env, by, current, response, confirmed);
    if (code === undefined) {
      return await toView(env, current);
    }
    throw await refuse(code);
  };
  const now = new Date();
  const hash = await confirmationHash(confirmation);
  const confirmed =
    hash === undefined
      ? undefined
      : await drizzle(env.DB)
          .select({
            context: workflowDecisionConfirmations.contextFingerprint,
            response: workflowDecisionConfirmations.responseFingerprint,
          })
          .from(workflowDecisionConfirmations)
          .where(
            and(
              eq(workflowDecisionConfirmations.tokenHash, hash),
              eq(workflowDecisionConfirmations.decisionId, row.id),
              eq(workflowDecisionConfirmations.userId, by.userId),
              gt(workflowDecisionConfirmations.expiresAt, now)
            )
          )
          .get();
  const given = await responseFingerprint(response);
  const matching =
    confirmed === undefined || confirmed.response !== given
      ? undefined
      : confirmed;
  if (hash === undefined || matching === undefined) {
    return await notTaken();
  }
  const context = await contextFingerprint(contextOf(found));
  // Never an answer to what isn't shown that it doesn't take: confirming
  // one is refused already, and one confirmed while it was shown was
  // confirmed against another context.
  if (
    matching.context !== context ||
    askRefusal(found, response) !== undefined
  ) {
    return await notTaken(matching);
  }
  const { run } = found;
  const status = response.approved ? "approved" : "rejected";
  const db = drizzle(env.DB);
  const wake: Wake = {
    id: `decision:${row.id}`,
    runId: run.runId,
    type: decisionEventType(row.id),
  };
  // The row this batch's update wrote: by whoever answered here, now.
  const answeredHere = sql`EXISTS (SELECT 1 FROM ${workflowDecisions} WHERE ${and(
    eq(workflowDecisions.id, row.id),
    eq(workflowDecisions.status, status),
    eq(workflowDecisions.decidedBy, by.userId),
    eq(workflowDecisions.decidedAt, now)
  )})`;
  const [[answered]] = await auditedBatch(env, db, [
    db
      .update(workflowDecisions)
      .set({
        status,
        decidedBy: by.userId,
        decidedAt: now,
        payload: response.payload ?? null,
      })
      .where(
        and(
          eq(workflowDecisions.id, row.id),
          stillOpen(workflowDecisions, now),
          // Before the deadline as the write runs, not only as it was read.
          sql`${workflowDecisions.expiresAt} > ${databaseNow}`,
          runUnended(),
          mayAnswer(db, by.userId, row.deciders),
          response.approved
            ? workflowSourcesHold(
                found.run.workflow,
                found.policyGeneration,
                found.sources,
                by.userId
              )
            : undefined,
          // The review context the confirmation was given against, as it
          // was read: what the person saw is what they answer.
          eq(workflowDecisions.description, row.description),
          eq(workflowDecisions.expiresAt, row.expiresAt),
          exists(
            db
              .select({ one: sql`1` })
              .from(workflowDecisionConfirmations)
              .where(
                and(
                  eq(workflowDecisionConfirmations.tokenHash, hash),
                  eq(workflowDecisionConfirmations.decisionId, row.id),
                  eq(workflowDecisionConfirmations.userId, by.userId),
                  eq(workflowDecisionConfirmations.contextFingerprint, context),
                  eq(workflowDecisionConfirmations.responseFingerprint, given),
                  sql`${workflowDecisionConfirmations.expiresAt} > ${databaseNow}`
                )
              )
          )
        )
      )
      .returning(),
    outboxedIfChanged(
      db,
      decisionEntry(
        actorOf(by),
        `workflow.decision.${status}`,
        run,
        row,
        viaDetail(via)
      )
    ),
    // Owed with this answer only.
    oweWake(db, wake, answeredHere, { now: now.getTime() }),
    // Taken with this answer only: one use, and never without the answer.
    // Anyone else's for the decision goes too: it answers nothing now.
    db
      .delete(workflowDecisionConfirmations)
      .where(
        and(eq(workflowDecisionConfirmations.decisionId, row.id), answeredHere)
      ),
  ]);
  if (!answered) {
    // Who may answer, the decision or its context can have changed since
    // they were read above, or another answer came first.
    return await notTaken(matching);
  }
  await sendWake(env, wake.id);
  await tellDecisionFollowers(env, run.runId);
  return await toView(env, {
    ...found,
    decision: answered,
    decidedByName: by.name,
  });
};
