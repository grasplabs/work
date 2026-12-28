import { waitingOf } from "@grasp-os/shared/chat";
import type { ChatWaits, ChatWaitsPart } from "@grasp-os/shared/chat";
import type {
  ChatHeldDecision,
  ChatHeldStep,
  HeldAppCall,
} from "@grasp-os/shared/chat-held";
import { expectedMessageOf } from "@grasp-os/shared/errors";
import type { PendingAction } from "@grasp-os/shared/held-actions";
import { editedInput } from "@grasp-os/shared/held-edits";
import type { HeldStart } from "@grasp-os/shared/held-starts";
import { isRecord } from "@grasp-os/shared/json";

import { codeText } from "../../errors/error-words.ts";
import type { SourceName } from "../thread/sources.tsx";
import {
  connectCall,
  keptCall,
  keptOf,
  keptOfRecord,
} from "./approval-calls.ts";
import type { Kept, Listed, Words } from "./approval-calls.ts";
import type { CallDecision, CallState, CardCall } from "./approval-parts.tsx";

// How what waits for the person's OK stands (approvals.tsx): what each read
// of core and each press of the person's makes of the cards, as functions of
// what was shown before, with nothing asked of core here.

/**
 * How the person decided a call here, before core says how it stands; or
 * approved and sent, with no word of whether it took effect (`unknown`).
 */
export type Choice = "approve" | "decline" | "elsewhere" | "unknown";

/** A press of the person's, and from which change of what waits a read shows core's answer to it. */
interface Press {
  choice: Choice;
  /**
   * None while core hasn't answered it: no read shows it yet. Then the
   * change whose reads show it (`ChatHeldAnswer.at`), or, where core
   * couldn't say, the one after the last read seen; 0 for an App write's,
   * as a decided write never waits again.
   */
  answered?: number;
}

/** Why connect refused a decision, in the page's words for its code. */
export const reasonText = (code: string): string =>
  codeText(code, expectedMessageOf(code) ?? code, "own");

/** Whether `at` (ISO 8601) is past. */
const isPast = (at: string | undefined): boolean =>
  at !== undefined && Date.parse(at) <= Date.now();

/** How a held call stands in connect's record of it (`ChatHeldStep`). */
type HeldState = ChatHeldStep["calls"][number]["state"];

/** One call of a step the page showed. */
interface StepCall {
  id: string;
  /** The step that held it. */
  step: string;
  /** How connect's record of it said it stands, as the last read of the step had it. */
  state?: HeldState;
  /** Why it failed, as connect's record says (`ChatHeldStep`). */
  reason?: string;
  /** What connect holds of it, while the last read of connect returned it. */
  action?: PendingAction;
  /** What shows of it without its content, once connect gave it. */
  kept?: Kept;
}

/**
 * The calls of the step the page shows, in its order, kept once the step
 * goes on so the card says how each ended. `ended`: core no longer waits
 * on the step. `unread`: core or connect couldn't be read, so no call's
 * content shows.
 */
interface Group {
  step: string;
  ended: boolean;
  unread: boolean;
  calls: StepCall[];
}

/** A step's call without its content: what the page keeps of it. */
const contentless = ({
  id,
  step,
  state,
  reason,
  kept,
}: StepCall): StepCall => ({
  id,
  step,
  ...(state === undefined ? {} : { state }),
  ...(reason === undefined ? {} : { reason }),
  ...(kept === undefined ? {} : { kept }),
});

/** The group with no call's content: none can be shown now. */
const withoutContent = (group: Group, over: Partial<Group>): Group => ({
  ...group,
  ...over,
  calls: group.calls.map(contentless),
});

/**
 * The group after a read of the waiting `step`, with what connect holds of
 * its calls now (`actions`, none when connect couldn't be read): each call
 * with what connect returned of it and nothing else. A new step starts
 * afresh, but for the calls before it whose decision didn't go through
 * (`failed`), which keep their places on every read of it while their
 * reason lasts.
 */
const nextGroup = (
  was: Group | undefined,
  step: ChatHeldStep,
  actions: readonly PendingAction[] | undefined,
  failed: ReadonlySet<string>
): Group => {
  const same = was?.step === step.step && !was.ended;
  const before = new Map(was?.calls.map((call) => [call.id, call]));
  const byId = new Map(actions?.map((action) => [action.id, action]));
  const holds = new Set(step.calls.map(({ id }) => id));
  const carried = (was?.calls ?? [])
    .filter(({ id }) => !holds.has(id) && failed.has(id))
    .map(contentless);
  return {
    step: step.step,
    ended: false,
    unread: actions === undefined,
    calls: [
      ...carried,
      ...step.calls.map(({ id, state, named, reason }): StepCall => {
        const action = byId.get(id);
        // What connect returned of it, else what the page kept of that (a
        // visit's, its end), else what connect's record names it by.
        const kept =
          action === undefined
            ? ((same ? before.get(id) : undefined)?.kept ??
              (named === undefined ? undefined : keptOfRecord(named)))
            : keptOf(action);
        return {
          id,
          step: step.step,
          state,
          ...(reason === undefined ? {} : { reason }),
          ...(action === undefined ? {} : { action }),
          ...(kept === undefined ? {} : { kept }),
        };
      }),
    ],
  };
};

/** How a call stands on its card, as connect's record says it does. */
const recordedStates: Readonly<Record<HeldState, CallState>> = {
  waiting: { is: "waiting" },
  sending: { is: "running" },
  done: { is: "done" },
  declined: { is: "declined" },
  expired: { is: "expired" },
  failed: { is: "ended" },
  unknown: { is: "unknown" },
  // Its person said what became of it, after its outcome was unknown.
  resolved: { is: "decided" },
};

/**
 * Why a call connect's record says failed or is of unknown outcome did,
 * in the page's words, as a press of it here would have said: on every
 * page, a reload too, until the person dismisses it.
 */
const recordedReason = ({ state, reason }: StepCall): string | undefined => {
  if (state === "failed") {
    return reasonText(reason ?? "connect.action_failed");
  }
  return state === "unknown"
    ? reasonText("connect.outcome_unknown")
    : undefined;
};

/**
 * How a call of the step stands: as connect's record of it last said
 * (`StepCall.state`) once that says it no longer waits, so every tab and
 * a reload draw it alike, as long as the card shows it, the step gone on
 * too (but for one the last read said was being sent); the person's press
 * here over one the record says waits, until a read shows core's answer
 * to it. Once the step went on with no such word, by what was pressed
 * here, else decided (here or elsewhere, by a stop or a message), past
 * its end expired, and not done when a press of it here didn't go through
 * (`failed`). `all`: every call of the step is pressed here.
 */
const stepState = (
  call: StepCall,
  holds: boolean,
  choice: Choice | undefined,
  { all, failed }: { all: boolean; failed: boolean }
): CallState => {
  if (
    call.state !== undefined &&
    call.state !== "waiting" &&
    (holds || call.state !== "sending")
  ) {
    return recordedStates[call.state];
  }
  if (choice === "unknown") {
    return { is: "unknown" };
  }
  if (!holds) {
    if (choice === "approve") {
      return { is: "done" };
    }
    if (choice === "decline") {
      return { is: "declined" };
    }
    if (isPast(call.kept?.endsAt)) {
      return { is: "expired" };
    }
    return failed && choice === undefined ? { is: "ended" } : { is: "decided" };
  }
  if (choice === undefined) {
    return { is: "waiting" };
  }
  if (choice === "approve") {
    return all ? { is: "running" } : { is: "approved" };
  }
  return choice === "decline" ? { is: "declined" } : { is: "decided" };
};

/**
 * How a write to an App or a start stands: by what was pressed here, else
 * waiting while core lists it; past its end expired, else decided, or,
 * while core can't be read (`unread`), not done as far as the page knows.
 */
const seenState = (
  seen: Listed<unknown>,
  choice: Choice | undefined,
  running: boolean,
  unread: boolean
): CallState => {
  if (choice === "approve") {
    return running ? { is: "running" } : { is: "done" };
  }
  if (choice === "decline") {
    return { is: "declined" };
  }
  if (seen.item !== undefined) {
    return { is: "waiting" };
  }
  if (isPast(seen.expiresAt)) {
    return { is: "expired" };
  }
  return unread ? { is: "ended" } : { is: "decided" };
};

/** Why a press didn't go through, as core answered it, and in which of the chat's turns. */
interface Failure {
  reason: string;
  turn: number;
}

/** The step as a read showed it, and the change of what waits it began after (`ChatWaits.at`). */
interface Seen {
  step: ChatHeldStep;
  at: number;
}

/** What the person pressed here, and why a press of theirs didn't go through. */
export interface Presses {
  choices: ReadonlyMap<string, Press>;
  failures: ReadonlyMap<string, Failure>;
  /** The calls whose reason the person dismissed here, connect's record's too. */
  dismissed: ReadonlySet<string>;
  /** How many of the chat's turns began while the card was drawn. */
  turn: number;
  /** The step as the last read showed it. */
  seen?: Seen;
}

/** Presses as one change takes them, to change in place. */
export type Changing = Presses & {
  choices: Map<string, Press>;
  failures: Map<string, Failure>;
  dismissed: Set<string>;
};

/**
 * What read `seen` says of the step's calls `ids`, over each press it
 * shows core's answer to: a call core says still waits waits again.
 */
export const readInto = (
  { choices }: Changing,
  seen: Seen,
  ids: ReadonlySet<string>
): void => {
  for (const { id } of seen.step.calls) {
    const press = choices.get(id);
    const older =
      press !== undefined &&
      (press.answered === undefined || seen.at < press.answered);
    // One sent with no word of how it went never waits again: kept so.
    if (ids.has(id) && !older && press?.choice !== "unknown") {
      choices.delete(id);
    }
  }
};

/**
 * The step's decisions, as `chats.decide` takes them: each yes for the
 * input shown, with the texts the person changed in it.
 */
export const decisionsOf = (
  decisions: readonly CallDecision[],
  calls: readonly StepCall[]
): ChatHeldDecision[] =>
  decisions.map(({ id, approve, edits }) => {
    const inputHash =
      calls.find((call) => call.id === id)?.action?.inputHash ?? "";
    return approve
      ? {
          id,
          decision: "approve",
          inputHash,
          ...(edits === undefined ? {} : { edits }),
        }
      : { id, decision: "decline" };
  });

/** A value as a tool's description has it (connect's `shownValue`), for one its person changed. */
const describedValue = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value, null, 2);

/**
 * `action` as its person decided it, for its card to show it once it waits
 * no more: their changes in its input and in how its tool
 * describes it, and nothing of what only a waiting one says (when it ends,
 * what to check first).
 */
export const decidedAction = (
  { endsAt: _ends, warning: _warning, ...action }: PendingAction,
  { edits }: CallDecision
): PendingAction => {
  if (edits === undefined) {
    return action;
  }
  const text = editedInput(action.input, edits) ?? action.input;
  const input: unknown = JSON.parse(text);
  const changed = new Set(edits.map(({ path: [first] }) => first));
  const { description } = action;
  return {
    ...action,
    input: text,
    ...(description === undefined
      ? {}
      : {
          description: {
            ...description,
            fields: description.fields.map((field) =>
              changed.has(field.input) && isRecord(input)
                ? { ...field, value: describedValue(input[field.input]) }
                : field
            ),
          },
        }),
  };
};

/**
 * What the person decided here, as they decided it, by call: the step's
 * writes, the writes to Apps and the starts (`decidedAction`).
 */
interface DecidedHere {
  actions: ReadonlyMap<string, PendingAction>;
  apps: ReadonlyMap<string, HeldAppCall>;
  starts: ReadonlyMap<string, HeldStart>;
}

/** Nothing decided here yet. */
export const noneDecided: DecidedHere = {
  actions: new Map(),
  apps: new Map(),
  starts: new Map(),
};

/** `was` with each of `decisions`' items as `item` finds it, where it does. */
export const withDecided = <T>(
  was: ReadonlyMap<string, T>,
  decisions: readonly CallDecision[],
  item: (decision: CallDecision) => T | undefined
): ReadonlyMap<string, T> => {
  const now = new Map(was);
  for (const decision of decisions) {
    const found = item(decision);
    if (found !== undefined) {
      now.set(decision.id, found);
    }
  }
  return now;
};

/** What the person pressed and why a press didn't go through, by call (`usePresses`). */
type Pressed = Pick<Presses, "choices" | "failures" | "dismissed">;

/** The step's calls as its card shows them, each as it stands. */
export const stepCardOf = (
  group: Group,
  { choices, failures, dismissed }: Pressed,
  decidedHere: DecidedHere["actions"],
  sourceNames: ReadonlyMap<string, SourceName>,
  words: Words
): CardCall[] => {
  const holding = (call: StepCall): boolean =>
    !group.ended && call.step === group.step;
  const all = group.calls.filter(holding).every(({ id }) => choices.has(id));
  // A call of a step before stays only while its reason does.
  const shown = group.calls.filter(
    (call) => call.step === group.step || failures.has(call.id)
  );
  return shown.map((call) => {
    const standing = stepState(
      call,
      holding(call),
      choices.get(call.id)?.choice,
      { all, failed: failures.has(call.id) }
    );
    // Gone from connect past its end, it expired, though the step may not
    // have gone on yet.
    const state: CallState =
      standing.is === "waiting" &&
      call.action === undefined &&
      !group.unread &&
      isPast(call.kept?.endsAt)
        ? { is: "expired" }
        : standing;
    // Connect's reason for a call of the step stays while the card shows
    // it, the step gone on too, until dismissed.
    const failure =
      failures.get(call.id)?.reason ??
      (call.step === group.step && !dismissed.has(call.id)
        ? recordedReason(call)
        : undefined);
    // One decided here shows as it was decided; nothing shows while what
    // the chat holds can't be read.
    const action =
      state.is === "waiting" ||
      group.unread ||
      failures.has(call.id) ||
      choices.get(call.id)?.choice === "elsewhere"
        ? call.action
        : (decidedHere.get(call.id) ?? call.action);
    return action === undefined
      ? keptCall(
          call.id,
          call.kept,
          state,
          failure,
          group.unread,
          sourceNames,
          words
        )
      : connectCall(action, state, failure, sourceNames, words);
  });
};

/**
 * What is decided one by one, as its card shows it (`call`). One core no
 * longer lists shows only as the person's own decision of it, while that
 * is carried out (`carrying`), past its end, or with why a decision of it
 * didn't go through: anything else of it may be gone. `unread`: its read
 * was refused.
 */
export const seenCardOf = <T>(
  seen: readonly Listed<T>[],
  { choices, failures }: Pressed,
  decidedHere: ReadonlyMap<string, T>,
  carrying: ReadonlySet<string>,
  unread: boolean,
  call: (seen: Listed<T>, state: CallState, failure?: string) => CardCall
): CardCall[] =>
  seen
    .filter(
      ({ id, item, expiresAt }) =>
        item !== undefined ||
        choices.has(id) ||
        failures.has(id) ||
        carrying.has(id) ||
        isPast(expiresAt)
    )
    .map((each) => {
      const item =
        each.item ??
        (failures.has(each.id) ? undefined : decidedHere.get(each.id));
      return call(
        item === undefined || unread ? each : { ...each, item },
        seenState(
          each,
          choices.get(each.id)?.choice,
          carrying.has(each.id),
          unread
        ),
        failures.get(each.id)?.reason
      );
    });

/** What of a card's calls changes its shape: how each stands and what it shows. */
export const shapeOf = (calls: readonly CardCall[]): string =>
  calls
    .map((call) =>
      [
        call.id,
        call.state.is,
        call.draft === undefined ? "" : "draft",
        call.exact === undefined ? "" : "shown",
        call.withheld ?? "",
        call.failure === undefined ? "" : "failed",
      ].join(":")
    )
    .join(" ");

/**
 * The step's group after core sent `waits` (`nextGroup`): without any
 * call's content while the step or connect couldn't be read, ended once
 * no step waits.
 */
const groupAfter = (
  was: Group | undefined,
  waits: ChatWaits,
  failed: ReadonlySet<string>
): Group | undefined => {
  const step = waitingOf(waits, "step");
  if ("refused" in step) {
    return was && withoutContent(was, { unread: true });
  }
  const [found] = step.found;
  if (found === undefined) {
    return was && withoutContent(was, { ended: true, unread: false });
  }
  const actions = waitingOf(waits, "action");
  return nextGroup(
    was,
    found,
    "found" in actions ? actions.found : undefined,
    failed
  );
};

/**
 * What the card saw, `before`, after core sent `found` of it: each with
 * its item while core lists it, those new after them (`kept`: what shows
 * of one without its content).
 */
const seenAfter = <T extends { id: string; expiresAt: string }>(
  before: readonly Listed<T>[],
  found: ChatWaitsPart<T[]>,
  keptFor: (item: T) => string
): Listed<T>[] => {
  const listed = new Map(
    ("found" in found ? found.found : []).map((item) => [item.id, item])
  );
  const known = new Set(before.map(({ id }) => id));
  return [
    // What shows of one listed again is read from it again: a workflow
    // renamed since shows by its new name.
    ...before.map((was): Listed<T> => {
      const item = listed.get(was.id);
      return item === undefined
        ? { id: was.id, kept: was.kept, expiresAt: was.expiresAt }
        : {
            id: item.id,
            kept: keptFor(item),
            expiresAt: item.expiresAt,
            item,
          };
    }),
    ...[...listed.values()]
      .filter(({ id }) => !known.has(id))
      .map((item) => ({
        id: item.id,
        kept: keptFor(item),
        expiresAt: item.expiresAt,
        item,
      })),
  ];
};

/** What the cards show: the step's calls, and the App writes and starts they saw. */
export interface Card {
  group: Group | undefined;
  apps: Listed<HeldAppCall>[];
  starts: Listed<HeldStart>[];
}

/** `card` after core sent `waits` (`groupAfter`, `seenAfter`). */
export const cardAfter = (
  { group, apps, starts }: Card,
  waits: ChatWaits,
  failed: ReadonlySet<string>
): Card => ({
  group: groupAfter(group, waits, failed),
  apps: seenAfter(apps, waitingOf(waits, "appWrite"), ({ kind }) => kind),
  starts: seenAfter(
    starts,
    waitingOf(waits, "start"),
    ({ workflowName }) => workflowName
  ),
});

/** `card` once its turn ended with nothing waiting: only the calls whose reason lasts. */
export const lastingOf = (
  { group, apps, starts }: Card,
  lasting: ReadonlySet<string>
): Card => ({
  group: group && {
    ...group,
    calls: group.calls.filter(({ id }) => lasting.has(id)),
  },
  apps: apps.filter(({ id }) => lasting.has(id)),
  starts: starts.filter(({ id }) => lasting.has(id)),
});

/**
 * Whether nothing of `card` waits: no step, no App write or start core
 * lists, and none whose decision core is still carrying out.
 */
export const nothingWaits = (
  { group, apps, starts }: Card,
  carrying: ReadonlySet<string>
): boolean =>
  (group === undefined || group.ended) &&
  ![...apps, ...starts].some(({ item }) => item !== undefined) &&
  carrying.size === 0;
