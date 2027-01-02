import {
  defineExtension,
  defineSignal,
  defineTask,
  GenerationTask,
  hook,
  hookTask,
  ToolTask,
} from "@earendil-works/pi-durable";
import type {
  Extension,
  JsonObject,
  RunningTask,
  SubmissionDraft,
  TaskRuntime,
  Tx,
} from "@earendil-works/pi-durable";
import { obj, oneOf, opt } from "@earendil-works/pi-schema";
import type { ChatHeldStep } from "@grasp-os/shared/chat-held";
import { connectErrors } from "@grasp-os/shared/connect";
import type {
  HeldOutcome as ConnectOutcome,
  HeldCall,
} from "@grasp-os/shared/held-actions";

import { routineDecidedText } from "../assistant/agent.ts";
import { heldCallOf, heldReadOf } from "../assistant/connections.ts";
import type { HeldRead } from "../assistant/connections.ts";
import {
  nothingNewName,
  proposeSoulName,
  reactName,
  teammateWriteName,
  writeAppPlanName,
} from "../assistant/messages.ts";
import type { AgentScope } from "../assistant/scope.ts";
import type { HeldOutcome } from "./calls.ts";
import type { PendingWriteRow } from "./pending-write.ts";

// A script that made a change needing its person's OK ends with it: the
// call answered `pending` at once, and nothing after it in the script
// runs. Its run then waits on its person, in pi itself (`heldWaits`):
// the round that held the change ends on a task that sleeps until the
// person decided it, holding no process meanwhile, through any number of
// restarts and any wait; the chat waits on one such change at a time
// (pending-write.ts). What becomes of it is its holder's alone: connect's,
// which takes a held action once, whoever decides it (the chat's card,
// the Inbox, a Teams card, its day's end), and keeps how it ended by its
// key. Told of a decision, the chat wakes the task (`HeldDecided`), which
// asks connect what became of it (`connectionAnswer`) and, in its last
// commit, has the agent read it as a note: the same run goes on, and
// answers what its person sent meanwhile, which pi kept queued.
//
// A routine's run (routines.ts) waits the same way, on the same task, only
// later: its person reads its answer when they come by, so it goes on past
// the change and waits once it gave its whole answer (`answersFirst`).

/**
 * One held call's answer, as the step's result hands it to the model:
 * what it returned, and that its person changed its text first, if they
 * did (`edited`); why it failed, or that its outcome is unknown, with
 * what it said; or why it was not run.
 */
export type HeldAnswer =
  | { id: string; action: string; output: unknown; edited?: string }
  | { id: string; action: string; error: string; output: unknown }
  | { id: string; action: string; notRun: string };

/** The answer of a call whose wait ended with its company's day. */
const expired = (id: string, action: string): HeldAnswer => ({
  id,
  action,
  notRun:
    "it waited past the end of the company's day, so it ended: ask for it afresh, with today's values, if it is still wanted",
});

/** Why a call that connect says was declined was not run, by what it told the chat. */
const declinedWords: Partial<Record<HeldOutcome, string>> = {
  skipped: "not run: an earlier change on its card didn't work",
  answersOnly: "not run: in this chat app you only answer questions",
};

/**
 * The answer of a call its person declined; or, as connect `told` the
 * chat, one its chat app card left unrun (`declinedWords`).
 */
const declined = (
  id: string,
  action: string,
  told?: HeldOutcome
): HeldAnswer => ({
  id,
  action,
  notRun:
    (told === undefined ? undefined : declinedWords[told]) ??
    "the person declined it",
});

/**
 * The answer of a call whose outcome isn't known: it may have gone out,
 * so never that it didn't run, which would invite sending it again.
 */
const unknownAnswer = (id: string, action: string): HeldAnswer => ({
  id,
  action,
  error: "connect.outcome_unknown",
  output: null,
});

/**
 * What its agent reads of a call its person changed before they approved
 * it: never what they wrote, which is theirs to share.
 */
const editedWords =
  "the person changed its text before they approved it, so what went out differs from what you wrote: don't quote your own text as sent";

/**
 * What the step hands on of how connect ended the held call `id`, `told`
 * what connect told the chat of it.
 */
const answerOf = (
  id: string,
  action: string,
  outcome: Exclude<ConnectOutcome, { state: "waiting" | "sending" }>,
  told: HeldOutcome | undefined
): HeldAnswer => {
  if (outcome.state === "done") {
    return {
      id,
      action,
      output: JSON.parse(outcome.result.output),
      ...(told === "edited" ? { edited: editedWords } : {}),
    };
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
  return outcome.state === "expired"
    ? expired(id, action)
    : declined(id, action);
};

/** What a held call's answer rests on, to keep as a direct call's is. */
export interface HeldKept {
  connectionId: string;
  action: string;
  /** The grant the read was allowed under (`HeldRead.read`). */
  read: string;
}

/** What connect told the chat of a held call, as the state it read. */
const toldState = (
  told: HeldOutcome | undefined
): HeldCall["state"] | undefined => {
  if (told === "declined" || told === "skipped" || told === "answersOnly") {
    return "declined";
  }
  if (told === "expired") {
    return told;
  }
  return told === undefined ? undefined : "unknown";
};

/** Whether connect has no record of a held call at all, as `failure` says. */
const notFound = (failure: unknown): boolean =>
  connectErrors.codeOf(failure) === "connect.pending_not_found";

/**
 * How long the chat waits before it asks connect again after a held call
 * that is being sent, one it couldn't ask after, or one still waiting past
 * its end by the chat's clock: connect tells it once the call ended, so
 * this only stands in for a word of it lost, or a clock behind.
 */
export const heldAskAgainMs = 60_000;

/**
 * What the chat hears of a held call: its answer, and, for one that ran,
 * what to keep of it; or that it still waits, until `until` at most, when
 * it is asked again (none: until connect tells it).
 */
export type HeldHeard =
  | { answer: HeldAnswer; kept?: HeldKept }
  | { waits: { until?: number } };

/**
 * Asked again later (`heldAskAgainMs`): being sent, out of reach, or past
 * its end by the chat's clock only.
 */
const askAgain = (now: number): HeldHeard => ({
  waits: { until: now + heldAskAgainMs },
});

/**
 * The answer of the held call `id` that ended as connect says (`state`,
 * with why one that failed did, `reason`; or, connect out of reach, as it
 * `told` the chat) but whose answer can't be read now (its permission or
 * connection gone, connect out of reach): declined, expired or dropped
 * unsent as connect says, else of unknown outcome; asked again later while
 * neither connect nor its word says it ended.
 */
const unreadAnswer = (
  id: string,
  action: string,
  state: HeldCall["state"] | undefined,
  told: HeldOutcome | undefined,
  now: number,
  reason?: string
): HeldHeard => {
  if (state === undefined || state === "waiting" || state === "sending") {
    return askAgain(now);
  }
  if (state === "declined") {
    return { answer: declined(id, action, told) };
  }
  // Dropped before it went out (its connection disconnected, its tool
  // taken away), as connect says why (calls/pending.ts `declinedAs`): only one
  // that ran failed as `connect.action_failed`.
  if (
    state === "failed" &&
    reason !== undefined &&
    reason !== "connect.action_failed"
  ) {
    return { answer: { id, action, error: reason, output: null } };
  }
  return {
    answer:
      state === "expired" ? expired(id, action) : unknownAnswer(id, action),
  };
};

/**
 * How the held call `id` of the chat of `scope` stands, as connect's one
 * record of it says now (`heldCallOf`, which needs no capability), with
 * what that record names it by and why one that failed did: what the
 * chat's pages draw its card from (`ChatHeldStep`), so a decided one says
 * what was decided on any page, a reload too. One connect has no record
 * of at all is of unknown outcome, never "not done", and named by nothing.
 */
export const heldStateOf = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  id: string
): Promise<Omit<ChatHeldStep["calls"][number], "id">> => {
  let held: HeldCall;
  try {
    held = await heldCallOf(env, scope, id);
  } catch (error) {
    if (notFound(error)) {
      return { state: "unknown" };
    }
    throw error;
  }
  const { state, action, connectionId, connectionName, title, makes, reason } =
    held;
  return {
    state,
    named: {
      action,
      connectionId,
      connectionName,
      ...(title === undefined ? {} : { title }),
      ...(makes === undefined ? {} : { makes }),
    },
    ...(state === "failed" && reason !== undefined ? { reason } : {}),
  };
};

/**
 * What the chat hears of the held call `id` of the chat of `scope`, as
 * connect's one record of it says at `now`, `told` what connect told the
 * chat of it, if anything (`HeldHeard`):
 * - still waiting for its person: it waits, until its day ends, if it
 *   does; past that, by the chat's clock while connect's lags, asked
 *   again later: only connect says it ended unconfirmed (`expired`), once
 *   it expired it;
 * - being sent: asked again later;
 * - ended: its answer, read by its key (`heldReadOf`), with what to keep
 *   of it for one that ran; one whose answer can't be read now as
 *   `unreadAnswer` says.
 * A call connect has no record of at all is of unknown outcome, never
 * "not run".
 */
export const connectionAnswer = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  id: string,
  told: HeldOutcome | undefined,
  now: number
): Promise<HeldHeard> => {
  let held: HeldCall;
  try {
    held = await heldCallOf(env, scope, id);
  } catch (error) {
    return notFound(error)
      ? { answer: unknownAnswer(id, "") }
      : unreadAnswer(id, "", toldState(told), told, now);
  }
  // Expired needs nothing read: connect says so once it expired it, and
  // only then, as a Confirm may take it to send up to its very end.
  if (held.state === "expired") {
    return { answer: expired(id, held.action) };
  }
  if (held.state === "waiting") {
    // Past its end by the chat's clock, not yet by connect's: asked again.
    if (held.endsAt !== undefined && held.endsAt <= now) {
      return askAgain(now);
    }
    return { waits: held.endsAt === undefined ? {} : { until: held.endsAt } };
  }
  if (held.state === "sending") {
    return askAgain(now);
  }
  let read: HeldRead;
  try {
    read = await heldReadOf(env, scope, held);
  } catch {
    return unreadAnswer(id, held.action, held.state, told, now, held.reason);
  }
  const { outcome, connectionId, action } = read;
  if (outcome.state === "waiting" || outcome.state === "sending") {
    return askAgain(now);
  }
  const answer =
    outcome.state === "declined"
      ? declined(id, action, told)
      : answerOf(id, action, outcome, told);
  // Only what the call itself answered rests on what it read.
  const answered =
    outcome.state === "done" ||
    (outcome.state === "failed" && outcome.output !== null);
  return answered
    ? { answer, kept: { connectionId, action, read: read.read } }
    : { answer };
};

/** What connect told the chat of a held call (`HeldDecided`), as it says it. */
const toldOutcomes = [
  "confirmed",
  "edited",
  "declined",
  "skipped",
  "answersOnly",
  "expired",
  "unknown",
  "failed",
] as const satisfies readonly HeldOutcome[];

/**
 * That the person decided the write a task waits on (`heldWaits`), as
 * the chat delivers it: what connect told the chat of it, if anything.
 * The task asks connect what became of it either way.
 */
export const HeldDecided = defineSignal({
  name: "grasp.held-decided",
  version: 1,
  schema: obj({ told: opt(oneOf(toldOutcomes)) }),
});

/**
 * What a held write's waiting task hears of it (`HeldWaitsHost.hear`): the
 * note its agent reads of what became of it, a write for pi to place; or
 * that it still waits, until `until` at most.
 */
export type HeldNote =
  | { note: SubmissionDraft }
  | { waits: { until?: number } };

/** What the task that waits on a held write needs of its chat. */
export interface HeldWaitsHost {
  /** Whether the run gives its whole answer before it waits: a routine's. */
  answersFirst: boolean;
  /** The write the turn's code held that waits on its person, if any. */
  waiting: () => PendingWriteRow | undefined;
  /**
   * What became of write `held`, as its holder says now, `told` what it
   * told the chat (`HeldNote`). Never throws: one it couldn't ask after
   * waits, to be asked again later.
   */
  hear: (
    held: PendingWriteRow,
    told: HeldOutcome | undefined
  ) => Promise<HeldNote>;
  /** In the commit that ends a wait: it lasted `ms`. */
  waited: (tx: Tx, ms: number) => Promise<void>;
  /** Write `id`'s note is in pi, just committed: the chat waits on it no more. */
  heard: (id: string) => void;
}

/** What a wait ends with: what a run that answered already goes on with (pi's `YieldDecision`). */
type WaitEnd = { continue: string } | null;

/** A held write's waiting task, at its checkpoint. */
type WaitTask = RunningTask<PendingWriteRow, WaitState, WaitEnd>;
type WaitRuntime = TaskRuntime<PendingWriteRow, WaitState, WaitEnd, object>;

/**
 * Where a held write's waiting task stands: about to ask connect, the
 * `HeldDecided` key it sleeps on next `key`.
 */
interface WaitState extends JsonObject {
  phase: "hear";
  key: number;
}

/** What connect told the chat, as the signal that woke `task` carries it. */
const toldIn = async (
  task: WaitTask,
  runtime: WaitRuntime,
  context: Parameters<WaitRuntime["commit"]>[1]
): Promise<HeldOutcome | undefined> => {
  const { wake } = task.state;
  if (wake?.reason !== "signal") {
    return undefined;
  }
  const state = await runtime.readSignal(HeldDecided, wake.key, context);
  return state?.kind === "value" ? state.value.told : undefined;
};

/**
 * How long the task `task` has waited by now (`now`), from its first run:
 * never less than none, should the clock step back.
 */
const waitedOf = (task: { readonly startedAt?: number }, now: number): number =>
  task.startedAt === undefined ? 0 : Math.max(0, now - task.startedAt);

/** The kind of the task that waits on a held write, as pi keeps it. */
export const heldWaitsName = "grasp.held-waits";

/**
 * The task that waits on the write `held` its turn's code held, at the
 * end of the round that held it: the round, and the run, go on only once
 * it ends. pi's own record of it is where the chat finds it (its task
 * graph, `ChatHarness`): from the commit that creates it, a decision told
 * reaches it, as pi keeps a signal sent before its sleep. It asks connect
 * what became of the write, and sleeps on its next `HeldDecided` key
 * until it is told, or until it must ask again (its day's end, a call
 * being sent), asking each time it wakes. Once connect says, its last
 * commit has the agent read it (`HeldNote`). Its abort (a stop) ends it
 * unheard.
 */
const waitTask = (host: HeldWaitsHost) =>
  defineTask<PendingWriteRow, WaitState, WaitEnd>({
    name: heldWaitsName,
    version: 1,
    initial: () => ({ phase: "hear", key: 0 }),
    phases: {
      hear: async (task, runtime, context) => {
        const { key } = task.state.checkpoint;
        const heard = await host.hear(
          task.input,
          await toldIn(task, runtime, context)
        );
        if ("waits" in heard) {
          const { until } = heard.waits;
          await runtime.commit(
            () => ({
              status: "sleeping",
              signals: [HeldDecided.key(String(key))],
              ...(until === undefined ? {} : { until }),
              checkpoint: { phase: "hear", key: key + 1 },
            }),
            context
          );
          return;
        }
        const handle = await runtime.conversation(
          runtime.conversationId,
          context
        );
        if (handle === undefined) {
          throw new Error("The chat's conversation is gone");
        }
        await runtime.commit(async (tx) => {
          // First, before the commit's own writes, as pi asks.
          await handle.admit(tx, heard.note);
          await host.waited(tx, waitedOf(task, runtime.now()));
          return {
            status: "terminal",
            outcome: {
              status: "completed",
              result: host.answersFirst
                ? { continue: routineDecidedText }
                : null,
            },
          };
        }, context);
        host.heard(task.input.id);
      },
    },
    abort: async (task, runtime, context) => {
      await runtime.commit(async (tx) => {
        await host.waited(tx, waitedOf(task, runtime.now()));
        return { status: "terminal", outcome: { status: "aborted" } };
      }, context);
    },
  });

/** What the model reads of a call refused while a change waits. */
const heldRefusal =
  "Not run: a change you asked for waits for the person's OK. You hear how they decided before you go on.";

/** The tools that end the turn at once, and with it what waits beside its answer. */
const endsTurn: ReadonlySet<string> = new Set([
  "askQuestions",
  "proposePlan",
  "requestSecret",
  nothingNewName,
  proposeSoulName,
  reactName,
  teammateWriteName,
  writeAppPlanName,
]);

/**
 * Before any other hook of a run that answers first
 * (`HeldWaitsHost.answersFirst`): while a change waits, no call ends the
 * turn before its answer, which would decline the change unseen.
 */
export const heldAnswers = ({
  waiting,
}: Pick<HeldWaitsHost, "waiting">): Extension =>
  defineExtension({
    name: "grasp.held-answers",
    hooks: [
      hook(ToolTask, {
        beforeTool: ({ name }) =>
          endsTurn.has(name) && waiting() !== undefined
            ? {
                block:
                  "Not run: a change waits for the person's OK, and this would end your turn before your answer. Give your whole answer, and say in it what you still need from them.",
              }
            : undefined,
      }),
    ],
  });

/**
 * Has the turn's run wait on its person once its code held a write for
 * them that still waits (`HeldWaitsHost.waiting`, read from the write's
 * record as each call asks): no other call of the model's runs after it
 * in the round that held it, and that round ends on the task that waits
 * (`waitTask`), so the run goes on, in the same turn, only once the
 * person decided it and the agent read how. A script's own calls after it
 * are refused by its run (chat/assistant/chat-code-runs.ts `keepHeld`).
 *
 * One that answers first (`HeldWaitsHost.answersFirst`) goes on past the
 * round, and it is its final answer that ends on that task: shown, and the
 * run goes on from it once the person decided. Until then the change is no
 * one's to approve, as the chat waits on nothing yet (`ChatHarness.heldChecked`).
 */
export const heldWaits = (host: HeldWaitsHost): Extension => {
  const Wait = waitTask(host);
  return defineExtension({
    name: "grasp.held-waits",
    tasks: [Wait],
    hooks: host.answersFirst
      ? [
          hook(GenerationTask, {
            onYield: (answer) => {
              const held =
                answer.stopReason === "stop" ? host.waiting() : undefined;
              return held === undefined
                ? undefined
                : { kind: "tasks" as const, tasks: [hookTask(Wait, held)] };
            },
          }),
        ]
      : [
          hook(ToolTask, {
            beforeTool: (call) =>
              call.parent === undefined && host.waiting() !== undefined
                ? { block: heldRefusal }
                : undefined,
          }),
          hook(GenerationTask, {
            afterTools: () => {
              const held = host.waiting();
              return held === undefined
                ? undefined
                : { tasks: [hookTask(Wait, held)] };
            },
          }),
        ],
  });
};
