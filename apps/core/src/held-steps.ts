import { defineSignal } from "@earendil-works/pi-durable";
import type { SignalState } from "@earendil-works/pi-durable";
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { connectErrors, wasTaken } from "@grasp-os/shared/connect";
import type {
  ConnectionPerson,
  HeldOutcome,
  PendingAction,
} from "@grasp-os/shared/connect";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { Identity } from "@grasp-os/shared/rpc";
import { z } from "zod";

import {
  declineHeld,
  declineIn,
  heldReadOf,
  keepHeldAnswer,
} from "./agent-connections.ts";
import { connectionRead } from "./agent-scope.ts";
import type { AgentScope } from "./agent-scope.ts";
import { codeRunStatuses } from "./code-run-statuses.ts";
import type { CodeRunStatus } from "./code-run-statuses.ts";
import { memberOf } from "./connections.ts";
import { confirmHeld } from "./pending-actions.ts";
import { ungrantedRead } from "./ungranted-reads.ts";

// A code step that held calls for its person waits in place for their
// decision (agent.ts `executeCode`): the step's pi tool call parks on one
// signal per held call, keyed by the call (`HeldDecision`), and holds no
// process meanwhile. A decision reaches the chat's own object as that
// signal (chat-harness.ts `decide`, `heldDecided`); once every call of the
// step is decided, the step runs those approved, declines the rest, and
// returns one result with each call's answer, and the same run makes its
// next model request. Nothing is told the agent as a note, and no turn
// starts for a decision.
//
// What holds wherever it stops:
// - Connect takes a held action once, and its key runs the call once: a
//   step cut off after the take runs again, finds the action taken, and
//   reads its stored answer by its key (`storedAnswer`), so nothing is
//   sent twice and nothing taken is dropped unanswered.
// - A signal key holds one value: a second press, a second tab, or a
//   decision told twice is a duplicate, decided once by pi.
// - Only the chat's own person decides: the chat's object takes a decision
//   only from its Workspace, which checks the chat is theirs, or from core
//   once connect decided it on their behalf (pending-actions.ts). The
//   decision runs the call with a capability core signs again for them
//   (`confirmHeld`), never one the agent's code can reach.

/**
 * How often a step reads the answer of a call connect is still carrying
 * out, and how long it first waits between reads, doubling after: about
 * half a minute in all, past which it says the call still waits.
 */
const outcomeReads = 7;
const outcomeWaitMs = 250;

/** Most characters of a person's message a call declined by it quotes. */
const reasonMaxChars = 200;

/** What a decision on one held call says, as its signal carries it. */
export const HeldDecision = defineSignal({
  name: "grasp.held-decision",
  version: 1,
  schema: obj({
    decision: oneOf(["approve", "decline", "settled", "expired"]),
    /** For `approve`: the input the person was shown, as connect hashed it. */
    inputHash: opt(str()),
    /** For `decline`: what the person wrote instead, if a message declined it. */
    reason: opt(str()),
  }),
});

/**
 * A decision: run it with the input the person saw (`approve`), don't
 * (`decline`, with what they wrote instead when their message declined
 * it), or read how connect ended it (`settled`): decided outside the chat,
 * on a Teams card, in the Inbox, or by a page of the release before; or
 * ended there with its day (`expired`), which connect keeps as declined.
 */
export interface HeldDecisionValue {
  decision: "approve" | "decline" | "settled" | "expired";
  inputHash?: string;
  reason?: string;
}

/** `value` as a decision, for a message that declined the step's calls. */
export const declinedBy = (message: string): HeldDecisionValue => ({
  decision: "decline",
  reason: message.slice(0, reasonMaxChars),
});

/**
 * One held call's answer, as the step's result hands it to the model:
 * what it returned; why it failed, or that its outcome is unknown, with
 * what it said; or why it was not run.
 */
export type HeldAnswer =
  | { id: string; action: string; output: unknown }
  | { id: string; action: string; error: string; output: unknown }
  | { id: string; action: string; notRun: string };

/** One held call of a waiting step, as its checkpoint keeps it. */
export interface HeldStepCall {
  id: string;
  /** The signal key its decision comes under now: a new one each wait. */
  key: string;
  /** Why it waits again: its confirmation was refused as it ran. */
  reason: string | null;
  /** Its answer, once it has one. */
  answer: HeldAnswer | null;
}

/** The run a waiting step's code ran, as describing it takes. */
export interface HeldStepRun {
  status: CodeRunStatus;
  logs: string[];
  result: string | null;
  error: string | null;
  cut: boolean;
}

/**
 * A step that waits for its person's decision on the calls its code held,
 * as it parks (`ToolPark.checkpoint`): how its code ran, the run its
 * answers so far rest on (the code's, or the last one that carried it
 * on), its calls, and when its wait ends, if it does.
 */
export interface HeldStep {
  run: HeldStepRun;
  runId: string;
  calls: HeldStepCall[];
  until: number | null;
}

const heldAnswerSchema = z.union([
  z.object({ id: z.string(), action: z.string(), notRun: z.string() }),
  z.object({
    id: z.string(),
    action: z.string(),
    error: z.string(),
    output: z.json(),
  }),
  z.object({ id: z.string(), action: z.string(), output: z.json() }),
]);

/** A waiting step as its checkpoint keeps it, checked as it wakes. */
const heldStepSchema = z.object({
  run: z.object({
    status: z.enum(codeRunStatuses),
    logs: z.array(z.string()),
    result: z.string().nullable(),
    error: z.string().nullable(),
    cut: z.boolean(),
  }),
  runId: z.string(),
  calls: z.array(
    z.object({
      id: z.string(),
      key: z.string(),
      reason: z.string().nullable(),
      answer: heldAnswerSchema.nullable(),
    })
  ),
  until: z.number().nullable(),
});

/** The waiting step a park's checkpoint holds. */
export const heldStepIn = (checkpoint: unknown): HeldStep =>
  heldStepSchema.parse(checkpoint);

/** `value`, a step's checkpoint or its details, as pi keeps it: JSON. */
export const jsonOf = (value: HeldStep | object) => z.json().parse(value);

/** A held call of a waiting step, as its chat shows it (the step's details). */
export interface HeldStepView {
  id: string;
  key: string;
  state: "waiting" | "decided";
  reason: string | null;
}

/**
 * The calls of `step` as its chat shows them: decided once answered, or
 * once `decided` holds their key.
 */
export const heldViewOf = (
  step: HeldStep,
  decided: ReadonlySet<string>
): HeldStepView[] =>
  step.calls.map(({ id, key, reason, answer }) => ({
    id,
    key,
    state: answer !== null || decided.has(key) ? "decided" : "waiting",
    reason,
  }));

const heldViewSchema = z.object({
  id: z.string(),
  key: z.string(),
  state: z.enum(["waiting", "decided"]),
  reason: z.string().nullable(),
});

/** The held calls a step's details show, if it waits on any. */
export const heldViewIn = (details: unknown): HeldStepView[] | undefined => {
  const parsed = z.object({ held: z.array(heldViewSchema) }).safeParse(details);
  return parsed.success ? parsed.data.held : undefined;
};

/** Who decides a step's calls, as core and connect know them. */
interface Decider {
  identity: Identity;
  person: ConnectionPerson;
}

/**
 * What a call of a step comes to: an answer, or a wait again, with why
 * when its confirmation was refused.
 */
type Carried = { answer: HeldAnswer } | { refused: string | null };

/** Why a call was refused, in core's words. */
const reasonOf = (error: unknown): string =>
  isExpectedError(error) ? error.code : "internal.unexpected";

/** What the step hands on of how connect ended the held call `id`. */
const answerOf = (
  id: string,
  action: string,
  outcome: HeldOutcome
): HeldAnswer => {
  if (outcome.state === "done") {
    return { id, action, output: JSON.parse(outcome.result.output) };
  }
  if (outcome.state === "failed") {
    return {
      id,
      action,
      error: outcome.reason,
      output: outcome.output === null ? null : JSON.parse(outcome.output),
    };
  }
  if (outcome.state === "unknown" || outcome.state === "resolved") {
    return { id, action, error: outcome.reason, output: null };
  }
  return {
    id,
    action,
    notRun:
      outcome.state === "declined"
        ? "the person declined it"
        : "it still waits for the person",
  };
};

/**
 * How connect ended the held call `id`, read by its key, with what it
 * answered kept as a direct call's is (`keepHeldAnswer`): the one way to
 * an answer once connect took the action, whoever took it.
 */
const storedAnswer = async (
  env: Env,
  scope: AgentScope,
  id: string,
  waitUntil: (work: Promise<unknown>) => void,
  /** Its action, where the step knows it: kept should the read fail. */
  known = ""
): Promise<HeldAnswer> => {
  try {
    let held = await heldReadOf(env, scope, id);
    // Taken, and still being carried out: by this step before a restart
    // cut it off, or by a press elsewhere. Read again as it ends.
    for (
      let read = 1;
      held.outcome.state === "waiting" && read < outcomeReads;
      read += 1
    ) {
      // oxlint-disable-next-line no-await-in-loop -- one read after another
      await scheduler.wait(outcomeWaitMs * 2 ** (read - 1));
      // oxlint-disable-next-line no-await-in-loop -- see above
      held = await heldReadOf(env, scope, id);
    }
    const { outcome, connectionId, action, read } = held;
    // Taken, and no answer yet: whether it took effect isn't known, and
    // its key keeps it from being sent again.
    if (outcome.state === "waiting") {
      return { id, action, error: "connect.outcome_unknown", output: null };
    }
    if (outcome.state === "done" || outcome.state === "failed") {
      await keepHeldAnswer(
        env,
        scope,
        {
          connectionId,
          action,
          read,
          ...(outcome.state === "done" ? { result: outcome.result } : {}),
        },
        waitUntil
      );
    }
    return answerOf(id, action, outcome);
  } catch {
    // Taken by connect, and how it ended can't be read: it may have gone
    // out, so its outcome isn't known, never that it didn't run.
    return {
      id,
      action: known,
      error: "connect.outcome_unknown",
      output: null,
    };
  }
};

/** The answer of a call whose wait ended with its company's day. */
const expired = (id: string, action: string): HeldAnswer => ({
  id,
  action,
  notRun:
    "it waited past the end of the company's day, so it ended: ask for it afresh, with today's values, if it is still wanted",
});

/** What a call's grant is, as its answer's source names it. */
const readOf = (held: PendingAction): string =>
  held.permissionId === null
    ? ungrantedRead(held.connectionId)
    : connectionRead(held.connectionId, held.action, held.resource);

/**
 * Runs the held action `held` its person approved, with the input they
 * saw: its answer, or, refused before it ran while connect keeps it
 * waiting (its permission gone, its input changed, its provider out of
 * reach), why, to wait again.
 */
const approved = async (
  env: Env,
  scope: AgentScope,
  { identity, person }: Decider,
  held: PendingAction,
  inputHash: string,
  waitUntil: (work: Promise<unknown>) => void
): Promise<Carried> => {
  try {
    const result = await confirmHeld(env, identity, held, {
      person,
      id: held.id,
      inputHash,
    });
    await keepHeldAnswer(
      env,
      scope,
      {
        connectionId: held.connectionId,
        action: held.action,
        read: readOf(held),
        input: JSON.parse(held.input),
        result,
      },
      waitUntil
    );
    return {
      answer: {
        id: held.id,
        action: held.action,
        output: JSON.parse(result.output),
      },
    };
  } catch (error) {
    const code = connectErrors.codeOf(error);
    // Taken already, or taken now and sent: connect keeps its answer.
    if (code === "connect.pending_not_found" || wasTaken(error)) {
      return {
        answer: await storedAnswer(env, scope, held.id, waitUntil, held.action),
      };
    }
    if (code === "connect.pending_expired") {
      return { answer: expired(held.id, held.action) };
    }
    const still = await env.CONNECT.pendingAction({ person, id: held.id });
    // No longer held: taken, here or elsewhere, or declined meanwhile, as
    // connect keeps it.
    return still === null
      ? {
          answer: await storedAnswer(
            env,
            scope,
            held.id,
            waitUntil,
            held.action
          ),
        }
      : { refused: reasonOf(error) };
  }
};

/**
 * Declines the held action `held` in connect, then answers `answer`; or,
 * when connect had it decided meanwhile (a press elsewhere took it, and
 * it may have run), as it ended there.
 */
const declined = async (
  env: Env,
  scope: AgentScope,
  person: ConnectionPerson,
  held: PendingAction,
  answer: HeldAnswer,
  waitUntil: (work: Promise<unknown>) => void
): Promise<Carried> => ({
  answer: (await declineIn(env, person, held.id))
    ? answer
    : await storedAnswer(env, scope, held.id, waitUntil, held.action),
});

/**
 * Carries out one held call of a step, as its person decided it
 * (`decided`: their decision, the wait's end, or none, for a step whose
 * run a revocation closed): its answer, or why it waits again.
 */
const carryOut = async (
  env: Env,
  scope: AgentScope,
  decider: Decider,
  id: string,
  decided: SignalState<HeldDecisionValue> | "revoked",
  waitUntil: (work: Promise<unknown>) => void
): Promise<Carried> => {
  const held = await env.CONNECT.pendingAction({
    person: decider.person,
    id,
  });
  // Ended with its day: the step's wait ran out, or connect ended it as
  // it was asked to run it elsewhere (a Teams card, a page of the release
  // before). Connect keeps such a call as declined, which is never said
  // as the person's choice; one a press took meanwhile is as it ended.
  if (
    decided !== "revoked" &&
    (decided.kind === "expired" ||
      (decided.kind === "value" && decided.value.decision === "expired"))
  ) {
    if (held !== null) {
      return await declined(
        env,
        scope,
        decider.person,
        held,
        expired(id, held.action),
        waitUntil
      );
    }
    const ended = await storedAnswer(env, scope, id, waitUntil);
    return { answer: "notRun" in ended ? expired(id, ended.action) : ended };
  }
  // Decided in connect already, here or anywhere: as it ended there.
  if (held === null) {
    return { answer: await storedAnswer(env, scope, id, waitUntil) };
  }
  if (decided !== "revoked" && decided.kind === "value") {
    const { decision, inputHash, reason } = decided.value;
    if (decision === "approve") {
      return await approved(
        env,
        scope,
        decider,
        held,
        inputHash ?? "",
        waitUntil
      );
    }
    if (decision === "settled") {
      // Told decided while connect still holds it: it waits on.
      return { refused: null };
    }
    return await declined(
      env,
      scope,
      decider.person,
      held,
      {
        id,
        action: held.action,
        notRun:
          reason === undefined
            ? "the person declined it"
            : `the person wrote instead: ${reason}`,
      },
      waitUntil
    );
  }
  return await declined(
    env,
    scope,
    decider.person,
    held,
    {
      id,
      action: held.action,
      notRun: "the step's run was closed by a revocation",
    },
    waitUntil
  );
};

/**
 * Carries out the decided calls of a step (`decisions`, by call ID), each
 * at once, the rest of its calls as they were: each call with its answer,
 * or waiting again under a new key with why its confirmation was refused.
 * `scope.runId` is the run the answers are kept with. A person no longer
 * a member decides nothing: every call is not run.
 */
export const carryOutDecided = async (
  env: Env,
  scope: AgentScope,
  calls: readonly HeldStepCall[],
  decisions: ReadonlyMap<string, SignalState<HeldDecisionValue> | "revoked">,
  waitUntil: (work: Promise<unknown>) => void
): Promise<HeldStepCall[]> => {
  const decider = await memberOf(env, scope.personId);
  return await Promise.all(
    calls.map(async (call): Promise<HeldStepCall> => {
      const decided = decisions.get(call.id);
      if (call.answer !== null || decided === undefined) {
        return call;
      }
      if (decider === null) {
        return {
          ...call,
          answer: {
            id: call.id,
            action: "",
            notRun: "permission.person_inactive",
          },
        };
      }
      const carried = await carryOut(
        env,
        scope,
        decider,
        call.id,
        decided,
        waitUntil
      );
      if ("answer" in carried) {
        return { ...call, answer: carried.answer, reason: null };
      }
      // Waits again, on a key of its own: the one used served its wait.
      const [id, wait] = call.key.split("#");
      return {
        ...call,
        key: `${id}#${Number(wait ?? 0) + 1}`,
        reason: carried.refused,
      };
    })
  );
};

/**
 * Declines in connect every call of `calls` without an answer: the step
 * no longer waits on them (it was stopped, or ended some other way), so
 * nothing waits behind it. Idempotent: a call decided meanwhile stays as
 * it was decided. Never throws (`declineHeld`).
 */
export const declineWaiting = async (
  env: Env,
  personId: string,
  calls: readonly HeldStepCall[]
): Promise<void> => {
  await declineHeld(
    env,
    personId,
    calls.flatMap(({ id, answer }) => (answer === null ? [id] : []))
  );
};

/**
 * When the first of the held calls `ids` ends unconfirmed in connect, as
 * it was held (`PendingAction.endsAt`): the end of a step's wait on them,
 * none when none ends.
 */
export const heldEnd = async (
  env: Env,
  personId: string,
  ids: readonly string[]
): Promise<number | undefined> => {
  const decider = await memberOf(env, personId);
  if (decider === null) {
    return undefined;
  }
  const ends = await Promise.all(
    ids.map(async (id) => {
      const held = await env.CONNECT.pendingAction({
        person: decider.person,
        id,
      });
      return held?.endsAt === undefined ? [] : [Date.parse(held.endsAt)];
    })
  );
  const first = Math.min(...ends.flat());
  return Number.isFinite(first) ? first : undefined;
};
