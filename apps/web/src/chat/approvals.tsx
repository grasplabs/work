import type {
  ChatHeldAnswer,
  ChatHeldDecision,
  ChatHeldStep,
  ChatWaits,
  ChatWaitsPart,
  HeldAppCall,
  HeldCallNamed,
} from "@grasp-os/shared/chat";
import { shownVisibly, waitingOf } from "@grasp-os/shared/chat";
import { visitedHosts } from "@grasp-os/shared/connect";
import type { PendingAction } from "@grasp-os/shared/connect";
import { expectedMessageOf } from "@grasp-os/shared/errors";
import { editedInput } from "@grasp-os/shared/held-edits";
import type { HeldStart } from "@grasp-os/shared/held-starts";
import { isRecord } from "@grasp-os/shared/json";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Text } from "@grasp-os/ui/components/text";
import { plural } from "@lingui/core/macro";
import { Plural, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { PauseNote } from "../answer-pause.tsx";
import type { AnswersPause } from "../answer-pause.tsx";
import type { Makes } from "../connections/products.ts";
import { toolWords } from "../connections/tool-choices.ts";
import type { CoreConnection } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import { codeText, failureText } from "../error-words.ts";
import { formatList } from "../format.ts";
import { useCore } from "../use-core.ts";
import { ApprovalCard } from "./approval-card.tsx";
import type { CallDecision, CallState, CardCall } from "./approval-parts.tsx";
import { FailureLine } from "./failure-line.tsx";
import { chatDraftOf } from "./held-drafts.ts";
import { draftSummaryOf, summaryOf } from "./held-summary.ts";
import type { SourceName } from "./sources.tsx";

// What of the chat waits for its person's OK, on one card each, as core
// sends it with the chat (`ChatWaits`): the call the turn's code step
// holds (`step`), with what connect holds of it (`action`: its tool, its
// exact input), decided by one `chats.decide`, which connect answers as
// it answers the Inbox's; and the writes to Apps the chat holds
// (`appWrite`), decided one by one. Core reads them again whenever what
// waits changes (every decision, the step's waiting and its end), and by
// itself a while later when a part couldn't be read.
//
// What a call holds (its input, its addresses, its App's name, its
// request) shows only while the last read returned it: a call a read no
// longer returns, or one whose read was refused (core's erasure check, say),
// drops it at once. A call that still waits then says it can't be shown and
// can only be declined; one whose decision didn't go through, or that was
// decided elsewhere, keeps its place as one line in the page's own words
// (its tool's name, how it stands); any other App write goes. One the
// person decided here keeps what they decided, their changes in it, so
// the card still opens on what was sent: in this page's memory alone,
// until the next question, a reload, or a read that is refused.
//
// How a step's call stands is connect's record of it, which core sends
// with the step (`ChatHeldStep`): being sent, done, declined, of unknown
// outcome, whatever tab decided it or wherever, so every tab and a reload
// draw it alike, and only one that waits has answers.
//
// A press flips its call at once, before core answers (an Approve shows
// it in progress until connect sent it), over every read that began
// before the decision (`ChatHeldAnswer.at`); one connect refused goes
// back to waiting with its reason, and a read after says how it stands.
// Each change of the card's shape holds every answer in the chat a moment
// (the chat's pause, answer-pause.tsx), so the second press of a double
// click never answers what moved under the pointer. Once nothing waits
// and the turn no longer runs, the card goes: what came of it the agent
// says.

/**
 * How the person decided a call here, before core says how it stands; or
 * approved and sent, with no word of whether it took effect (`unknown`).
 */
type Choice = "approve" | "decline" | "elsewhere" | "unknown";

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

/**
 * Runs `work` on the session: how each decision was taken, or why none
 * was. Outside the component, as the React Compiler can't compile `try`.
 */
const decided = async <T,>(
  core: CoreConnection,
  work: (session: Session) => Promise<T>
): Promise<{ done: T } | { failed: string }> => {
  try {
    return { done: await core.withSession(work) };
  } catch (error) {
    return { failed: changeFailureText(error) };
  }
};

/** Why connect refused a decision, in the page's words for its code. */
const reasonText = (code: string): string =>
  codeText(code, expectedMessageOf(code) ?? code, "own");

/**
 * What the page keeps of a step's call once connect gave it, to say how
 * it stands when its content can't be shown: the tool's name and title
 * (`describe`'s, fixed for the tool), where it acts and when it ends,
 * never what its input says.
 */
interface Kept {
  action: string;
  /** The tool's own title, the same for every call of it. */
  title?: string;
  /** What the tool makes, the same for every call of it. */
  makes?: Makes;
  visit: boolean;
  connectionId: string;
  connectionName: string | null;
  endsAt?: string;
}

/** What a held call makes, as its tool says, in a spread. */
const makesOf = (makes: Makes | undefined): { makes?: Makes } =>
  makes === undefined ? {} : { makes };

const keptOf = (action: PendingAction): Kept => ({
  action: action.action,
  ...(action.description === undefined
    ? {}
    : { title: action.description.title }),
  ...makesOf(action.description?.shows?.kind),
  visit: action.visits !== undefined,
  connectionId: action.connectionId,
  connectionName: action.connectionName,
  ...(action.endsAt === undefined ? {} : { endsAt: action.endsAt }),
});

/**
 * What connect's record names a step's call by (`ChatHeldStep`), as the
 * page keeps it: the same tool's name and title, and connection, as the
 * call it held showed, so a decided one says what was decided on any page.
 */
const keptOfRecord = ({
  action,
  title,
  makes,
  connectionId,
  connectionName,
}: HeldCallNamed): Kept => ({
  action,
  ...(title === undefined ? {} : { title }),
  ...makesOf(makes),
  visit: false,
  connectionId,
  connectionName,
});

/** Where a held call acts, as the chat names its connections; never by an ID alone. */
const whereOf = (
  kept: Kept | undefined,
  sourceNames: ReadonlyMap<string, SourceName>,
  unnamed: string
): CardCall["where"] => {
  const source =
    kept === undefined ? undefined : sourceNames.get(kept.connectionId);
  return {
    name: shownVisibly(source?.name ?? kept?.connectionName ?? unnamed),
    provider: source?.provider ?? kept?.connectionName ?? "",
    logo: source?.logo ?? null,
  };
};

/** Words of a held call: what it does and its plain name, a visit by its hosts. */
const useWords = () => {
  const { t } = useLingui();
  return {
    unnamed: t`A connection`,
    removedApp: t`an app that was removed`,
    someApp: t({ message: "an app", context: "a held write's App, unnamed" }),
    unknown: t`Do something outside Grasp`,
    aVisit: t`Open a web page`,
    visit: (hosts: readonly string[]) => {
      const where = formatList(hosts.map(shownVisibly));
      const count = hosts.length;
      return t`${plural(count, {
        one: `Open a web page on ${where}`,
        other: `Open web pages on ${where}`,
      })}`;
    },
    app: (kind: string, name: string) =>
      kind === "mutation" ? t`Update ${name}` : t`Run an action in ${name}`,
    start: (name: string) => t`Start ${name}?`,
  };
};

type Words = ReturnType<typeof useWords>;

/**
 * A call the step holds, as the card shows it while connect returns it,
 * standing as `state`; `failure`: why a decision of it didn't go through.
 */
const connectCall = (
  action: PendingAction,
  state: CallState,
  failure: string | undefined,
  sourceNames: ReadonlyMap<string, SourceName>,
  words: Words
): CardCall => {
  const where = whereOf(keptOf(action), sourceNames, words.unnamed);
  const { visits } = action;
  const draft = chatDraftOf(action, where.provider);
  const what =
    visits === undefined
      ? shownVisibly(
          action.description?.title ?? toolWords(action.action, where.provider)
        )
      : words.visit(visitedHosts(visits));
  const summary =
    draft === undefined
      ? summaryOf(
          action.input,
          action.description,
          (_key, value) =>
            typeof value === "string" && (visits?.includes(value) ?? false)
        )
      : draftSummaryOf(action.input, action.description, draft);
  return {
    id: action.id,
    where,
    what,
    ...makesOf(
      draft?.kind === "issue" || draft?.kind === "message"
        ? undefined
        : draft?.kind
    ),
    editable: visits === undefined && action.binding === null,
    ...(visits === undefined ? {} : { addresses: visits.map(shownVisibly) }),
    ...(action.paid === true ? { paid: true as const } : {}),
    ...(action.warning === undefined ? {} : { warning: action.warning }),
    ...(action.endsAt === undefined ? {} : { endsAt: action.endsAt }),
    ...(draft === undefined ? {} : { draft }),
    summary,
    exact: action.input,
    technical: shownVisibly(action.action),
    state,
    ...(failure === undefined ? {} : { failure }),
  };
};

/**
 * A call the step holds whose content the last read didn't return, as one
 * line in the page's words: its tool's name (a visit's without its hosts),
 * or, never shown, that it does something outside Grasp. While it waits,
 * it can only be declined: `unread` says its content couldn't be read,
 * else connect withholds it now.
 */
const keptCall = (
  id: string,
  kept: Kept | undefined,
  state: CallState,
  failure: string | undefined,
  unread: boolean,
  sourceNames: ReadonlyMap<string, SourceName>,
  words: Words
): CardCall => {
  const where = whereOf(kept, sourceNames, words.unnamed);
  let what = words.unknown;
  if (kept !== undefined) {
    what = kept.visit
      ? words.aVisit
      : shownVisibly(kept.title ?? toolWords(kept.action, where.provider));
  }
  return {
    id,
    where,
    what,
    ...makesOf(kept?.makes),
    technical: "",
    ...(state.is === "waiting"
      ? { withheld: unread ? "unchecked" : "revoked" }
      : {}),
    state,
    ...(failure === undefined ? {} : { failure }),
  };
};

/** The arguments of an App write's request, as the request holds them. */
const argsOf = (request: string): string => {
  try {
    const whole: unknown = JSON.parse(request);
    const args =
      typeof whole === "object" && whole !== null && "args" in whole
        ? whole.args
        : whole;
    return JSON.stringify(args);
  } catch {
    return request;
  }
};

/**
 * What the chat holds for its person to decide one by one, a write to an
 * App or a start of a workflow, as the page last saw it: what shows of it
 * without its content (`kept`: the write's kind, the workflow's name), and
 * the item itself while the last read listed it.
 */
interface Listed<T> {
  id: string;
  kept: string;
  expiresAt: string;
  item?: T;
}

/**
 * A write to an App, as the card shows it, standing as `state`; `failure`:
 * why a decision of it didn't go through. Its App, its function and its
 * request only while core lists it: else one line in the page's words.
 */
const appCall = (
  seen: Listed<HeldAppCall>,
  state: CallState,
  failure: string | undefined,
  words: Words
): CardCall => {
  const { item: call } = seen;
  const shown =
    call === undefined
      ? {
          where: { name: words.someApp, provider: "", logo: null },
          technical: "",
        }
      : {
          where: {
            name: shownVisibly(call.appName ?? words.removedApp),
            provider: call.appId,
            logo: null,
          },
          endsAt: call.expiresAt,
          summary: summaryOf(argsOf(call.request)),
          exact: call.request,
          technical: shownVisibly(call.function),
        };
  return {
    id: seen.id,
    what: words.app(seen.kept, shown.where.name),
    appWrite: true,
    // Held because the chat read what only its person may read, or what
    // others wrote (core's private-reads.ts).
    warning: "privateOrOutside",
    ...shown,
    state,
    ...(failure === undefined ? {} : { failure }),
  };
};

/**
 * A start of a workflow, as the card shows it, standing as `state`;
 * `failure`: why a decision of it didn't go through. What it starts with
 * only while core lists it.
 */
const startCall = (
  { id, kept, item }: Listed<HeldStart>,
  state: CallState,
  failure: string | undefined,
  words: Words
): CardCall => ({
  id,
  what: words.start(shownVisibly(kept)),
  where: { name: shownVisibly(kept), provider: "", logo: null },
  technical: "",
  ...(item === undefined
    ? {}
    : {
        endsAt: item.expiresAt,
        summary: summaryOf(JSON.stringify(item.args)),
        exact: JSON.stringify(item.args),
      }),
  state,
  ...(failure === undefined ? {} : { failure }),
});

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

/** Why the writes to Apps can't be shown now: core reads them again by itself. */
const CallsRefused = ({ reason }: { reason: string }) => {
  const { t } = useLingui();
  return (
    <Alert variant="warning">
      <AlertTitle>{t`The app changes waiting for you can't be shown right now.`}</AlertTitle>
      <AlertDescription>{reason}</AlertDescription>
    </Alert>
  );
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
interface Presses {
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
type Changing = Presses & {
  choices: Map<string, Press>;
  failures: Map<string, Failure>;
  dismissed: Set<string>;
};

/**
 * What read `seen` says of the step's calls `ids`, over each press it
 * shows core's answer to: a call core says still waits waits again.
 */
const readInto = (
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
 * The person's presses: each shown at once (`choose`), its old reason
 * gone; held over every read before core's answer to it (`answered`);
 * back with core's reason when it was refused (`rollBack`); a call decided
 * elsewhere as that (`elsewhere`); and, by a read that shows core's answer
 * (`read`, the last one again once an answer comes), a call core says
 * waits as waiting again (`readInto`). A reason lasts a turn's worth of
 * time: the turn it is told in ends (`settle`) with it still shown, and
 * the next one without it, unless the person dismisses it first
 * (`dismiss`).
 */
const usePresses = () => {
  const [presses, setPresses] = useState<Presses>({
    choices: new Map(),
    failures: new Map(),
    dismissed: new Set(),
    turn: 0,
  });
  const change = (work: (now: Changing) => void) => {
    setPresses((was) => {
      const now = {
        ...was,
        choices: new Map(was.choices),
        failures: new Map(was.failures),
        dismissed: new Set(was.dismissed),
      };
      work(now);
      return now;
    });
  };
  /**
   * Core answered the presses of `ids`, shown from change `at` on; with
   * none (`null`), from the chat's next change after the last read seen.
   */
  const answer = (
    ids: readonly string[],
    at: number | null,
    choice?: Choice
  ) => {
    change((now) => {
      for (const id of ids) {
        const press = now.choices.get(id);
        if (choice !== undefined || press !== undefined) {
          now.choices.set(id, {
            choice: choice ?? press?.choice ?? "elsewhere",
            answered: at ?? (now.seen?.at ?? 0) + 1,
          });
        }
      }
      if (now.seen !== undefined) {
        readInto(now, now.seen, new Set(ids));
      }
    });
  };
  return {
    ...presses,
    choose: (decisions: readonly CallDecision[]) => {
      change(({ choices, failures }) => {
        for (const { id, approve } of decisions) {
          choices.set(id, { choice: approve ? "approve" : "decline" });
          failures.delete(id);
        }
      });
    },
    answered: (ids: readonly string[], at: number | null) => {
      answer(ids, at);
    },
    rollBack: (failed: readonly { id: string; reason: string }[]) => {
      change(({ choices, failures, turn }) => {
        for (const { id, reason } of failed) {
          choices.delete(id);
          failures.set(id, { reason, turn });
        }
      });
    },
    elsewhere: (ids: readonly string[], at: number | null) => {
      answer(ids, at, "elsewhere");
    },
    /**
     * Approved and sent, with no word of whether it took effect: shown as
     * such, with why, never as not done.
     */
    unknown: (ids: readonly string[], at: number | null, reason: string) => {
      answer(ids, at, "unknown");
      change(({ failures, turn }) => {
        for (const id of ids) {
          failures.set(id, { reason, turn });
        }
      });
    },
    /** What core sent, `waits`, says of its step's calls, when it could read them. */
    read: (waits: ChatWaits) => {
      const read = waitingOf(waits, "step");
      const [step] = "found" in read ? read.found : [];
      if (step === undefined) {
        return;
      }
      const seen = { step, at: waits.at };
      change((now) => {
        now.seen = seen;
        readInto(now, seen, new Set(step.calls.map(({ id }) => id)));
      });
    },
    dismiss: (id: string) => {
      change(({ failures, dismissed }) => {
        failures.delete(id);
        dismissed.add(id);
      });
    },
    /**
     * The calls whose reason was told in the turn that runs or ran last,
     * and those whose press core hasn't answered yet: its answer may bring
     * one.
     */
    lasting: (): ReadonlySet<string> =>
      new Set([
        ...[...presses.failures]
          .filter(([, { turn }]) => turn === presses.turn)
          .map(([id]) => id),
        ...[...presses.choices]
          .filter(([, { answered }]) => answered === undefined)
          .map(([id]) => id),
      ]),
    begin: () => {
      setPresses((was) => ({ ...was, turn: was.turn + 1 }));
    },
    /**
     * The turn ended with nothing waiting: only its own reasons stay, and
     * the presses core hasn't answered yet.
     */
    settle: () => {
      setPresses((was) => ({
        ...was,
        // One sent with no word of how it went stays so while it shows.
        choices: new Map(
          [...was.choices].filter(
            ([, { answered, choice }]) =>
              answered === undefined || choice === "unknown"
          )
        ),
        failures: new Map(
          [...was.failures].filter(([, { turn }]) => turn === was.turn)
        ),
      }));
    },
  };
};

/**
 * The step's decisions, as `chats.decide` takes them: each yes for the
 * input shown, with the texts the person changed in it.
 */
const decisionsOf = (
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
const decidedAction = (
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
const noneDecided: DecidedHere = {
  actions: new Map(),
  apps: new Map(),
  starts: new Map(),
};

/** `was` with each of `decisions`' items as `item` finds it, where it does. */
const withDecided = <T,>(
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
const stepCardOf = (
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
const seenCardOf = <T,>(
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
const shapeOf = (calls: readonly CardCall[]): string =>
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

/** Why core couldn't read `kind` of what waits last time, in the page's words. */
const refusedOf = (
  waits: ChatWaits | undefined,
  kind: "step" | "appWrite" | "start"
): string | undefined => {
  const stop = waits?.refused.find((each) => each.kind === kind)?.stop;
  return stop === undefined ? undefined : failureText(stop);
};

/** What the cards show: the step's calls, and the App writes and starts they saw. */
interface Card {
  group: Group | undefined;
  apps: Listed<HeldAppCall>[];
  starts: Listed<HeldStart>[];
}

/** `card` after core sent `waits` (`groupAfter`, `seenAfter`). */
const cardAfter = (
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
const lastingOf = (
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
const nothingWaits = (
  { group, apps, starts }: Card,
  carrying: ReadonlySet<string>
): boolean =>
  (group === undefined || group.ended) &&
  ![...apps, ...starts].some(({ item }) => item !== undefined) &&
  carrying.size === 0;

/**
 * How many more of `kind` wait than core sent (`ChatWaits.more`), as one
 * plain line under those shown; nothing for none.
 */
const More = ({
  waits,
  kind,
}: {
  waits: ChatWaits | undefined;
  kind: "appWrite" | "start";
}) => {
  const more = waits?.more[kind] ?? 0;
  return more > 0 ? (
    <Text as="p" color="muted" size="xs">
      <Plural one="and # more" other="and # more" value={more} />
    </Text>
  ) : null;
};

/** One card of what waits (`useApprovals`): its calls, how they are decided, and of what kind. */
interface CardOf {
  calls: CardCall[];
  decide: (decisions: CallDecision[]) => Promise<void>;
  /** The kind decided one by one, of which core may send only some (`More`). */
  kind?: "appWrite" | "start";
  /** Why core couldn't read it, in the page's words. */
  refused: string | undefined;
}

/**
 * A card of held calls, while it shows any, what more of its kind waits,
 * and why core couldn't read it: an App write's as an alert of its own,
 * as nothing of them shows.
 */
const HeldCard = ({
  shown: { calls, decide, kind, refused },
  waits,
  onDismiss,
  pausedBy,
}: {
  shown: CardOf;
  waits: ChatWaits | undefined;
  onDismiss: (id: string) => void;
  pausedBy: string | undefined;
}) => (
  <>
    {calls.length === 0 ? null : (
      <ApprovalCard
        calls={calls}
        onDecide={(decisions) => {
          void decide(decisions);
        }}
        onDismiss={onDismiss}
        pausedBy={pausedBy}
      />
    )}
    {calls.length === 0 || kind === undefined ? null : (
      <More kind={kind} waits={waits} />
    )}
    {refused !== undefined && kind === "appWrite" ? (
      <CallsRefused reason={refused} />
    ) : (
      <FailureLine>{refused}</FailureLine>
    )}
  </>
);

/**
 * What of chat `chatId` waits for its person's OK, each on its card, as
 * core sends it (`waits`): the cards (`view`), and their shape, which
 * every change of holds the chat's answers' pause (`pause`, waiting-for-
 * you.tsx). `running`: whether the chat's turn runs, which keeps a card
 * that nothing waits on any more until it ends. `onConfirmed` is told once
 * a confirmation of App writes went through: the agent goes on in a new
 * turn for them. One per chat: what it read and pressed are that chat's.
 */
export const useApprovals = ({
  chatId,
  waits,
  running,
  sourceNames,
  pause,
  onConfirmed,
}: {
  chatId: string;
  waits: ChatWaits | undefined;
  running: boolean;
  sourceNames: ReadonlyMap<string, SourceName>;
  pause: AnswersPause;
  onConfirmed: () => void;
}): { shape: string; view: ReactNode } => {
  const core = useCore();
  const words = useWords();
  const presses = usePresses();
  const pauseId = useId();
  const [card, setCard] = useState<Card>({
    group: undefined,
    apps: [],
    starts: [],
  });
  const [decidedHere, setDecidedHere] = useState(noneDecided);
  // App writes and starts whose confirmation core is still carrying out.
  const [carrying, setCarrying] = useState<ReadonlySet<string>>(new Set());
  // Whether the turn ran when last drawn: once it no longer does and
  // nothing waits, the card goes.
  const [ran, setRan] = useState(running);
  // What core sent last that the card took in: each new read once, as it
  // is drawn.
  const [taken, setTaken] = useState<ChatWaits>();
  // What core sent, and the turn's end, taken in on the one card as this
  // render has it: a write sent as the turn ends is waiting, never dropped.
  let now = card;
  if (waits !== undefined && waits !== taken) {
    setTaken(waits);
    now = cardAfter(now, waits, new Set(presses.failures.keys()));
    presses.read(waits);
  }
  const settled = !running && nothingWaits(now, carrying);
  if (running !== ran) {
    setRan(running);
    if (running) {
      presses.begin();
    } else if (settled) {
      // Only the calls whose reason stays keep their place.
      now = lastingOf(now, presses.lasting());
      presses.settle();
    }
  }
  if (now !== card) {
    setCard(now);
  }
  const { group, apps, starts } = now;
  const stepRefused = refusedOf(taken, "step");
  const appsRefused = refusedOf(taken, "appWrite");
  const startsRefused = refusedOf(taken, "start");
  const decideStep = async (decisions: CallDecision[]): Promise<void> => {
    if (group === undefined || group.ended) {
      return;
    }
    presses.choose(decisions);
    setDecidedHere((was) => ({
      ...was,
      actions: withDecided(was.actions, decisions, (decision) => {
        const action = group.calls.find(({ id }) => id === decision.id)?.action;
        return action && decidedAction(action, decision);
      }),
    }));
    const answer = await decided(
      core,
      async (session): Promise<ChatHeldAnswer> =>
        await session.chats.decide(chatId, decisionsOf(decisions, group.calls))
    );
    if ("failed" in answer) {
      presses.rollBack(
        decisions.map(({ id }) => ({ id, reason: answer.failed }))
      );
      return;
    }
    const { decided: outcomes, at } = answer.done;
    presses.answered(
      outcomes.map(({ id }) => id),
      at
    );
    presses.rollBack(
      outcomes.flatMap((each) =>
        each.outcome === "refused" || each.outcome === "failed"
          ? [{ id: each.id, reason: reasonText(each.reason) }]
          : []
      )
    );
    // Taken and sent, with no word of whether it took effect.
    presses.unknown(
      outcomes
        .filter(({ outcome }) => outcome === "unknown")
        .map(({ id }) => id),
      at,
      reasonText("connect.outcome_unknown")
    );
    // Decided already, elsewhere: the decision that stands isn't known here.
    presses.elsewhere(
      outcomes
        .filter(({ outcome }) => outcome === "duplicate")
        .map(({ id }) => id),
      at
    );
  };
  /**
   * Decides each of `decisions` by `act`, one by one: shown at once, back
   * with why when one didn't go through. Whether a confirmation did.
   */
  const decideEach = async (
    decisions: CallDecision[],
    act: (session: Session, id: string, approve: boolean) => Promise<unknown>
  ): Promise<boolean> => {
    presses.choose(decisions);
    const approving = new Set(
      decisions.filter(({ approve }) => approve).map(({ id }) => id)
    );
    setCarrying((was) => new Set([...was, ...approving]));
    const answers = await Promise.all(
      decisions.map(async ({ id, approve }) => ({
        id,
        approve,
        answer: await decided(
          core,
          async (session) => await act(session, id, approve)
        ),
      }))
    );
    setCarrying((was) => new Set([...was].filter((id) => !approving.has(id))));
    presses.answered(
      decisions.map(({ id }) => id),
      0
    );
    presses.rollBack(
      answers.flatMap(({ id, answer }) =>
        "failed" in answer ? [{ id, reason: answer.failed }] : []
      )
    );
    return answers.some(({ approve, answer }) => approve && "done" in answer);
  };
  const decideApps = async (decisions: CallDecision[]): Promise<void> => {
    setDecidedHere((was) => ({
      ...was,
      apps: withDecided(
        was.apps,
        decisions,
        ({ id }) => apps.find((each) => each.id === id)?.item
      ),
    }));
    const confirmed = await decideEach(
      decisions,
      async (session, id, approve) => {
        const call = apps.find((each) => each.id === id)?.item;
        await (approve
          ? session.chats.confirmHeldCall(chatId, id, call?.requestHash ?? "")
          : session.chats.declineHeldCall(chatId, id));
      }
    );
    // Confirmed, the agent goes on in a turn the person's message starts:
    // the decision reaches it as a note (GRA-2224). Once for them all.
    if (confirmed) {
      onConfirmed();
    }
  };
  const decideStarts = async (decisions: CallDecision[]): Promise<void> => {
    setDecidedHere((was) => ({
      ...was,
      starts: withDecided(
        was.starts,
        decisions,
        ({ id }) => starts.find((each) => each.id === id)?.item
      ),
    }));
    await decideEach(decisions, async (session, id, approve) => {
      const start = starts.find((each) => each.id === id)?.item;
      await (approve
        ? session.heldStarts.confirm(id, start?.argsHash ?? "")
        : session.heldStarts.decline(id));
    });
  };
  const stepCalls =
    group === undefined
      ? []
      : stepCardOf(group, presses, decidedHere.actions, sourceNames, words);
  const appCalls = seenCardOf(
    apps,
    presses,
    decidedHere.apps,
    carrying,
    appsRefused !== undefined,
    (seen, state, failure) => appCall(seen, state, failure, words)
  );
  const startCalls = seenCardOf(
    starts,
    presses,
    decidedHere.starts,
    carrying,
    startsRefused !== undefined,
    (seen, state, failure) => startCall(seen, state, failure, words)
  );
  // A card stays while a decision of it didn't go through, nothing waiting
  // on it and the turn over too, so its person sees why (`usePresses`).
  // So does one whose decision core hasn't answered yet: its answer may
  // bring a reason.
  const inFlight = (id: string): boolean =>
    presses.choices.has(id) && presses.choices.get(id)?.answered === undefined;
  const shows = (calls: readonly CardCall[]): boolean =>
    calls.length > 0 &&
    (!settled ||
      calls.some(({ id, failure }) => failure !== undefined || inFlight(id)));
  // In their order: each card, what more of its kind waits, why it
  // couldn't be read (said once, by the step's, when the same).
  const given: CardOf[] = [
    { calls: stepCalls, decide: decideStep, refused: stepRefused },
    {
      calls: appCalls,
      decide: decideApps,
      kind: "appWrite",
      refused: appsRefused,
    },
    {
      calls: startCalls,
      decide: decideStarts,
      kind: "start",
      refused: startsRefused,
    },
  ];
  const cards = given.map((each): CardOf => ({
    ...each,
    calls: shows(each.calls) ? each.calls : [],
    refused:
      each.kind !== undefined && each.refused === stepRefused
        ? undefined
        : each.refused,
  }));
  return {
    // Every change of shape may move an answer under the pointer, the
    // card's first coming too (it pushes down what stands under it).
    shape: cards
      .map(({ calls, kind, refused }) =>
        [
          shapeOf(calls),
          // The line under a card that says how many more wait.
          calls.length === 0 || kind === undefined
            ? ""
            : String(taken?.more[kind] ?? 0),
          refused === undefined ? "" : "refused",
        ].join("|")
      )
      .join("|"),
    view: (
      <>
        {pause.held ? <PauseNote id={pauseId} /> : null}
        {cards.map((shown, at) => (
          <HeldCard
            // In a fixed order: the same card each time.
            key={at}
            onDismiss={(id) => {
              presses.dismiss(id);
            }}
            pausedBy={pause.held ? pauseId : undefined}
            shown={shown}
            waits={taken}
          />
        ))}
      </>
    ),
  };
};
