import type {
  ChatHeldDecided,
  ChatHeldDecision,
  ChatHeldStep,
  HeldAppCall,
} from "@grasp-os/shared/chat";
import { heldAppCallsPage, shownVisibly } from "@grasp-os/shared/chat";
import { visitedHosts } from "@grasp-os/shared/connect";
import type { PendingAction } from "@grasp-os/shared/connect";
import { expectedMessageOf, failureText } from "@grasp-os/shared/errors";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { PauseNote } from "../answer-pause.tsx";
import type { AnswersPause } from "../answer-pause.tsx";
import { toolWords } from "../connections/tool-choices.ts";
import type { CoreConnection } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import { formatList } from "../format.ts";
import { useCore } from "../use-core.ts";
import { ApprovalCard } from "./approval-card.tsx";
import type { CallDecision, CallState, CardCall } from "./approval-parts.tsx";
import { FailureLine } from "./failure-line.tsx";
import { draftOf } from "./held-drafts.ts";
import { summaryOf } from "./held-summary.ts";
import type { SourceName } from "./sources.tsx";

// What of the chat waits for its person's OK, on one card each: the calls
// the turn's code step holds (`chats.heldStep`), each with what connect
// holds of it (`pendingActions`: its tool, its exact input), decided by
// one `chats.decide` for a press or for Approve all; and the writes to
// Apps the chat holds (`chats.heldCalls`), decided one by one. Read again,
// what connect holds of each call too, whenever core says what waits
// changed (`ChatUpdate.held`, which every decision, the step's waiting and
// its end bump), and a moment later, while the tab is seen, as long as a
// call's input couldn't be checked (`withheld: "unchecked"`) or a read
// was refused.
//
// What a call holds (its input, its addresses, its App's name, its
// request) shows only while the last read returned it: a call a read no
// longer returns, or one whose read was refused (core's erasure check, say),
// drops it at once. A call that still waits then says it can't be shown and
// can only be declined; one the person decided here, or whose decision
// didn't go through, keeps its place as one line in the page's own words
// (its tool's name, how it stands); any other App write goes.
//
// A press flips its call at once, before core answers, over every read
// begun before core answered it; a read begun after says how it stands,
// back to waiting with core's reason when core refused it as it ran. Each
// change of the card's shape holds every answer in the chat a moment (the
// chat's pause, answer-pause.tsx), so the second press of a double click
// never answers what moved under the pointer. Once nothing waits and the
// turn no longer runs, the card goes: what came of it the agent says.

/** How the person decided a call here, before core says how it stands. */
type Choice = "approve" | "decline" | "elsewhere";

/** A press of the person's, and the last read begun before core answered it. */
interface Press {
  choice: Choice;
  /** None while core hasn't answered it: every read so far is older. */
  answered?: number;
}

/** What a read gave of one part of what waits, or why it couldn't. */
type Got<T> = { found: T } | { refused: string };

/** What the page read of what waits in the chat. */
interface Read {
  step: Got<ChatHeldStep | null>;
  /** What connect holds of the step's waiting calls; none when it couldn't be read. */
  actions: PendingAction[] | undefined;
  calls: Got<HeldAppCall[]>;
}

/** Every App write held in chat `chatId`, oldest first, page after page. */
const heldCallsOf = async (
  session: Session,
  chatId: string
): Promise<HeldAppCall[]> => {
  const calls: HeldAppCall[] = [];
  let page = await session.chats.heldCalls(chatId);
  calls.push(...page);
  while (page.length === heldAppCallsPage) {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    page = await session.chats.heldCalls(chatId, page.at(-1)?.id);
    calls.push(...page);
  }
  return calls;
};

/** How long a read that couldn't show everything waits to be made again. */
const againMs = 5000;

/** What connect holds of the step's calls `ids` now, or none when that can't be read. */
const actionsOf = async (
  session: Session,
  ids: ReadonlySet<string>
): Promise<PendingAction[] | undefined> => {
  if (ids.size === 0) {
    return [];
  }
  try {
    const listed = await session.pendingActions.list();
    return listed.filter(({ id }) => ids.has(id));
  } catch {
    return undefined;
  }
};

/** `work`'s result, or why it was refused. */
const gotOf = async <T,>(work: Promise<T>): Promise<Got<T>> =>
  await work.then(
    (found) => ({ found }),
    (error: unknown) => ({ refused: failureText(error) })
  );

/**
 * What waits in chat `chatId`: its step, what connect holds of its calls
 * now, and its App writes, each refused on its own. Outside the
 * component, as the React Compiler can't compile `try`.
 */
const readWaiting = async (
  core: CoreConnection,
  chatId: string
): Promise<Read> => {
  try {
    return await core.withSession(
      async (session) => {
        const [step, calls] = await Promise.all([
          gotOf(session.chats.heldStep(chatId)),
          gotOf(heldCallsOf(session, chatId)),
        ]);
        const actions =
          "found" in step
            ? await actionsOf(
                session,
                new Set(step.found?.calls.map(({ id }) => id))
              )
            : undefined;
        return { step, actions, calls };
      },
      undefined,
      { repeatable: true }
    );
  } catch (error) {
    const refused = { refused: failureText(error) };
    return { step: refused, actions: undefined, calls: refused };
  }
};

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

/** Why a confirmation core refused as it ran waits again, in core's words. */
const reasonText = (code: string): string => expectedMessageOf(code) ?? code;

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
  visit: boolean;
  connectionId: string;
  connectionName: string | null;
  endsAt?: string;
}

const keptOf = (action: PendingAction): Kept => ({
  action: action.action,
  ...(action.description === undefined
    ? {}
    : { title: action.description.title }),
  visit: action.visits !== undefined,
  connectionId: action.connectionId,
  connectionName: action.connectionName,
  ...(action.endsAt === undefined ? {} : { endsAt: action.endsAt }),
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
    removedApp: t`An App that was removed`,
    someApp: t({ message: "An App", context: "a held write's App, unnamed" }),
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
    app: (kind: string) =>
      kind === "mutation"
        ? t`Make a change in this App`
        : t`Run an action in this App`,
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
  const shown = action.withheld === undefined;
  // Withheld, its addresses are its input too: nothing of them shows.
  const visits = shown ? action.visits : undefined;
  const draft = shown ? draftOf(action) : undefined;
  const what =
    visits === undefined
      ? shownVisibly(
          action.description?.title ?? toolWords(action.action, where.provider)
        )
      : words.visit(visitedHosts(visits));
  // What the row or the draft shows of it already isn't listed again.
  const elsewhere = (key: string, value: unknown): boolean =>
    (draft?.shown.includes(key) ?? false) ||
    (typeof value === "string" && (visits?.includes(value) ?? false));
  return {
    id: action.id,
    where,
    what,
    ...(visits === undefined ? {} : { addresses: visits.map(shownVisibly) }),
    ...(action.warning === undefined ? {} : { warning: action.warning }),
    ...(action.endsAt === undefined ? {} : { endsAt: action.endsAt }),
    ...(draft === undefined ? {} : { draft }),
    ...(shown
      ? {
          summary: summaryOf(action.input, action.description, elsewhere),
          exact: action.input,
        }
      : { withheld: action.withheld }),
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
 * A write to an App the chat holds, as the page last saw it: what isn't
 * its content, and the call itself while the last read listed it.
 */
interface AppSeen {
  id: string;
  kind: string;
  expiresAt: string;
  call?: HeldAppCall;
}

/**
 * A write to an App, as the card shows it, standing as `state`; `failure`:
 * why a decision of it didn't go through. Its App, its function and its
 * request only while core lists it: else one line in the page's words.
 */
const appCall = (
  seen: AppSeen,
  state: CallState,
  failure: string | undefined,
  words: Words
): CardCall => {
  const { call } = seen;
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
    what: words.app(seen.kind),
    // Held because the chat read what only its person may read (GRA-1843).
    warning: "privateRead",
    ...shown,
    state,
    ...(failure === undefined ? {} : { failure }),
  };
};

/** Whether `at` (ISO 8601) is past. */
const isPast = (at: string | undefined): boolean =>
  at !== undefined && Date.parse(at) <= Date.now();

/** One call of a step the page showed. */
interface StepCall {
  id: string;
  /** The step that held it. */
  step: string;
  /** How core said it stood when the step was last read. */
  seen: "waiting" | "decided";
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
const contentless = ({ id, step, seen, kept }: StepCall): StepCall => ({
  id,
  step,
  seen,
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
      ...step.calls.map(({ id, state }): StepCall => {
        const action = byId.get(id);
        const kept =
          action === undefined
            ? (same ? before.get(id) : undefined)?.kept
            : keptOf(action);
        return {
          id,
          step: step.step,
          seen: state,
          ...(action === undefined ? {} : { action }),
          ...(kept === undefined ? {} : { kept }),
        };
      }),
    ],
  };
};

/**
 * How a call of the step stands: as core says while it holds it
 * (`holds`), the person's press here over it until a read begun after
 * core answered it; once the step went on, by what was pressed or core
 * last said. `all`: every call of the step is decided, or pressed here.
 */
const stepState = (
  call: StepCall,
  holds: boolean,
  choice: Choice | undefined,
  all: boolean
): CallState => {
  if (!holds) {
    if (choice === "approve") {
      return { is: "done" };
    }
    if (choice === "decline") {
      return { is: "declined" };
    }
    if (choice === "elsewhere" || call.seen === "decided") {
      return { is: "decided" };
    }
    return isPast(call.kept?.endsAt) ? { is: "expired" } : { is: "ended" };
  }
  if (choice === undefined) {
    return call.seen === "waiting" ? { is: "waiting" } : { is: "decided" };
  }
  if (choice === "approve") {
    return all ? { is: "running" } : { is: "approved" };
  }
  return choice === "decline" ? { is: "declined" } : { is: "decided" };
};

/**
 * How a write to an App stands: by what was pressed here, else waiting
 * while core lists it; past its end expired, else decided, or, while core
 * can't be read (`unread`), not done as far as the page knows.
 */
const appState = (
  seen: AppSeen,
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
  if (seen.call !== undefined) {
    return { is: "waiting" };
  }
  if (isPast(seen.expiresAt)) {
    return { is: "expired" };
  }
  return unread ? { is: "ended" } : { is: "decided" };
};

/** Why the writes to Apps can't be shown now, with a way to read them again. */
const CallsRefused = ({
  reason,
  onRetry,
}: {
  reason: string;
  onRetry: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Alert variant="warning">
      <AlertTitle>{t`The writes to Apps waiting here can't be shown right now.`}</AlertTitle>
      <AlertDescription>{reason}</AlertDescription>
      <AlertAction>
        <Button onClick={onRetry} size="sm" variant="outline">
          <Trans>Try again</Trans>
        </Button>
      </AlertAction>
    </Alert>
  );
};

/**
 * Why a press didn't go through, and in which of the chat's turns: told by
 * core's answer to it, or by a read (why a call waits again, refused as it
 * ran), which never says it over an answer's: core keeps that reason on
 * the call until it is carried out.
 */
interface Failure {
  reason: string;
  turn: number;
  told: "answer" | "read";
}

/** What the person pressed here, and why a press of theirs didn't go through. */
interface Presses {
  choices: ReadonlyMap<string, Press>;
  failures: ReadonlyMap<string, Failure>;
  /** How many of the chat's turns began while the card was drawn. */
  turn: number;
}

/**
 * The person's presses: each shown at once (`choose`), its old reason
 * gone; held over every read begun before core answered it (`answered`);
 * back with core's reason when it was refused (`rollBack`); a call decided
 * elsewhere as that (`elsewhere`); and, by a read begun after core
 * answered (`read`), a call core says waits as waiting again, with core's
 * reason when it gives one and its answer gave none. A reason lasts a turn's worth of time: the
 * turn it is told in ends (`settle`) with it still shown, and the next one
 * without it, unless the person dismisses it first (`dismiss`).
 */
const usePresses = () => {
  const [presses, setPresses] = useState<Presses>({
    choices: new Map(),
    failures: new Map(),
    turn: 0,
  });
  const change = (
    work: (
      choices: Map<string, Press>,
      failures: Map<string, Failure>,
      turn: number
    ) => void
  ) => {
    setPresses((was) => {
      const choices = new Map(was.choices);
      const failures = new Map(was.failures);
      work(choices, failures, was.turn);
      return { ...was, choices, failures };
    });
  };
  return {
    ...presses,
    choose: (decisions: readonly CallDecision[]) => {
      change((choices, failures) => {
        for (const { id, approve } of decisions) {
          choices.set(id, { choice: approve ? "approve" : "decline" });
          failures.delete(id);
        }
      });
    },
    answered: (ids: readonly string[], read: number) => {
      change((choices) => {
        for (const id of ids) {
          const press = choices.get(id);
          if (press !== undefined) {
            choices.set(id, { ...press, answered: read });
          }
        }
      });
    },
    rollBack: (failed: readonly { id: string; reason: string }[]) => {
      change((choices, failures, turn) => {
        for (const { id, reason } of failed) {
          choices.delete(id);
          failures.set(id, { reason, turn, told: "answer" });
        }
      });
    },
    elsewhere: (ids: readonly string[], read: number) => {
      change((choices) => {
        for (const id of ids) {
          choices.set(id, { choice: "elsewhere", answered: read });
        }
      });
    },
    /** What read `read` says of `step`'s calls, over each press it is newer than. */
    read: (step: ChatHeldStep, read: number) => {
      change((choices, failures, turn) => {
        for (const { id, state, reason } of step.calls) {
          const press = choices.get(id);
          const older =
            press !== undefined &&
            (press.answered === undefined || read <= press.answered);
          if (!older && state === "waiting") {
            choices.delete(id);
            if (reason !== null && failures.get(id)?.told !== "answer") {
              failures.set(id, {
                reason: reasonText(reason),
                turn,
                told: "read",
              });
            }
          }
        }
      });
    },
    dismiss: (id: string) => {
      change((_, failures) => {
        failures.delete(id);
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
        choices: new Map(
          [...was.choices].filter(([, { answered }]) => answered === undefined)
        ),
        failures: new Map(
          [...was.failures].filter(([, { turn }]) => turn === was.turn)
        ),
        turn: was.turn,
      }));
    },
  };
};

/** The step's decisions, as `chats.decide` takes them: each yes for the input shown. */
const decisionsOf = (
  decisions: readonly CallDecision[],
  calls: readonly StepCall[]
): ChatHeldDecision[] =>
  decisions.map(({ id, approve }) => {
    const inputHash =
      calls.find((call) => call.id === id)?.action?.inputHash ?? "";
    return approve
      ? { id, decision: "approve", inputHash }
      : { id, decision: "decline" };
  });

/** What the person pressed and why a press didn't go through, by call (`usePresses`). */
type Pressed = Pick<Presses, "choices" | "failures">;

/** The step's calls as its card shows them, each as it stands. */
const stepCardOf = (
  group: Group,
  { choices, failures }: Pressed,
  sourceNames: ReadonlyMap<string, SourceName>,
  words: Words
): CardCall[] => {
  const holding = (call: StepCall): boolean =>
    !group.ended && call.step === group.step;
  const all = group.calls
    .filter(holding)
    .every(({ id, seen }) => seen === "decided" || choices.has(id));
  // A call of a step before stays only while its reason does.
  const shown = group.calls.filter(
    (call) => call.step === group.step || failures.has(call.id)
  );
  return shown.map((call) => {
    const standing = stepState(
      call,
      holding(call),
      choices.get(call.id)?.choice,
      all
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
    const failure = failures.get(call.id)?.reason;
    return call.action === undefined
      ? keptCall(
          call.id,
          call.kept,
          state,
          failure,
          group.unread,
          sourceNames,
          words
        )
      : connectCall(call.action, state, failure, sourceNames, words);
  });
};

/**
 * The App writes as their card shows them. One core no longer lists shows
 * only as the person's own decision of it, while that is carried out
 * (`carrying`), past its end, or with why a decision of it didn't go
 * through: anything else of it may be gone. `unread`: their read was
 * refused.
 */
const appCardOf = (
  apps: readonly AppSeen[],
  { choices, failures }: Pressed,
  carrying: ReadonlySet<string>,
  unread: boolean,
  words: Words
): CardCall[] =>
  apps
    .filter(
      ({ id, call, expiresAt }) =>
        call !== undefined ||
        choices.has(id) ||
        failures.has(id) ||
        carrying.has(id) ||
        isPast(expiresAt)
    )
    .map((seen) =>
      appCall(
        seen,
        appState(
          seen,
          choices.get(seen.id)?.choice,
          carrying.has(seen.id),
          unread
        ),
        failures.get(seen.id)?.reason,
        words
      )
    );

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

/** The card's data for one chat (`ChatApprovals`). */
const Approvals = ({
  chatId,
  version,
  running,
  sourceNames,
  pause,
  onConfirmed,
}: {
  chatId: string;
  version: number;
  running: boolean;
  sourceNames: ReadonlyMap<string, SourceName>;
  pause: AnswersPause;
  onConfirmed: () => void;
}) => {
  const core = useCore();
  const words = useWords();
  const presses = usePresses();
  const pauseId = useId();
  // The step core last said waits; none until read.
  const [step, setStep] = useState<ChatHeldStep | null>(null);
  const [group, setGroup] = useState<Group>();
  const [apps, setApps] = useState<AppSeen[]>([]);
  // Why core's step, or the writes to Apps, couldn't be read last time.
  const [stepRefused, setStepRefused] = useState<string>();
  const [appsRefused, setAppsRefused] = useState<string>();
  const [reads, setReads] = useState(0);
  // How many reads began: a press holds over each begun before core
  // answered it (`Press.answered`).
  const begun = useRef(0);
  // App writes whose confirmation core is still carrying out.
  const [carrying, setCarrying] = useState<ReadonlySet<string>>(new Set());
  // Whether the turn ran when last drawn: once it no longer does and
  // nothing waits, the card goes.
  const [ran, setRan] = useState(running);
  const readOf = useEffectEvent((found: ChatHeldStep, read: number) => {
    presses.read(found, read);
  });
  const groupNow = useEffectEvent(() => group);
  const failedNow = useEffectEvent(
    (): ReadonlySet<string> => new Set(presses.failures.keys())
  );
  useEffect(() => {
    let current = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const readAgain = () => {
      setReads((count) => count + 1);
    };
    // A moment later, or once the tab is seen again if it is hidden then.
    const readSoon = () => {
      again = setTimeout(() => {
        if (document.visibilityState === "hidden") {
          document.addEventListener("visibilitychange", readAgain, {
            once: true,
          });
        } else {
          readAgain();
        }
      }, againMs);
    };
    const readNow = async (): Promise<void> => {
      begun.current += 1;
      const read = begun.current;
      const found = await readWaiting(core, chatId);
      if (!current) {
        return;
      }
      const was = groupNow();
      let seen = was;
      if ("refused" in found.step) {
        seen =
          was === undefined ? undefined : withoutContent(was, { unread: true });
      } else if (found.step.found === null) {
        seen =
          was === undefined
            ? undefined
            : withoutContent(was, { ended: true, unread: false });
        setStep(null);
      } else {
        seen = nextGroup(was, found.step.found, found.actions, failedNow());
        setStep(found.step.found);
        readOf(found.step.found, read);
      }
      setGroup(seen);
      setStepRefused("refused" in found.step ? found.step.refused : undefined);
      const { calls } = found;
      setAppsRefused("refused" in calls ? calls.refused : undefined);
      setApps((before) => {
        const listed = new Map(
          ("found" in calls ? calls.found : []).map((call) => [call.id, call])
        );
        const known = new Set(before.map(({ id }) => id));
        return [
          ...before.map(({ id, kind, expiresAt }): AppSeen => {
            const call = listed.get(id);
            return {
              id,
              kind,
              expiresAt,
              ...(call === undefined ? {} : { call }),
            };
          }),
          ...[...listed.values()]
            .filter(({ id }) => !known.has(id))
            .map((call) => ({
              id: call.id,
              kind: call.kind,
              expiresAt: call.expiresAt,
              call,
            })),
        ];
      });
      const unchecked =
        seen?.calls.some(({ action }) => action?.withheld === "unchecked") ??
        false;
      if (
        unchecked ||
        seen?.unread === true ||
        "refused" in found.step ||
        "refused" in calls
      ) {
        readSoon();
      }
    };
    void readNow();
    return () => {
      current = false;
      clearTimeout(again);
      document.removeEventListener("visibilitychange", readAgain);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `version` and `reads` say when to read again
  }, [core, chatId, version, reads]);
  const settled =
    !running &&
    step === null &&
    !apps.some(({ call }) => call !== undefined) &&
    carrying.size === 0;
  if (running !== ran) {
    setRan(running);
    if (running) {
      presses.begin();
    } else if (settled) {
      // Only the calls whose reason stays keep their place.
      const lasting = presses.lasting();
      setGroup((was) =>
        was === undefined
          ? undefined
          : { ...was, calls: was.calls.filter(({ id }) => lasting.has(id)) }
      );
      setApps((was) => was.filter(({ id }) => lasting.has(id)));
      presses.settle();
    }
  }
  // Read again once core answered, if a read began while it hadn't: what
  // that read says of the calls pressed is older than the press.
  const readAfter = (from: number): void => {
    if (begun.current !== from) {
      setReads((count) => count + 1);
    }
  };
  const decideStep = async (decisions: CallDecision[]): Promise<void> => {
    if (group === undefined || group.ended) {
      return;
    }
    const from = begun.current;
    presses.choose(decisions);
    const answer = await decided(
      core,
      async (session): Promise<ChatHeldDecided[]> =>
        await session.chats.decide(
          chatId,
          group.step,
          decisionsOf(decisions, group.calls)
        )
    );
    if ("failed" in answer) {
      presses.rollBack(
        decisions.map(({ id }) => ({ id, reason: answer.failed }))
      );
      readAfter(from);
      return;
    }
    presses.answered(
      answer.done.map(({ id }) => id),
      begun.current
    );
    presses.rollBack(
      answer.done.flatMap((taken) =>
        taken.outcome === "refused"
          ? [{ id: taken.id, reason: taken.reason }]
          : []
      )
    );
    // Decided already, elsewhere: the decision that stands isn't known here.
    presses.elsewhere(
      answer.done
        .filter(({ outcome }) => outcome === "duplicate")
        .map(({ id }) => id),
      begun.current
    );
    readAfter(from);
  };
  const decideApps = async (decisions: CallDecision[]): Promise<void> => {
    presses.choose(decisions);
    const approving = new Set(
      decisions.filter(({ approve }) => approve).map(({ id }) => id)
    );
    setCarrying((was) => new Set([...was, ...approving]));
    const answers = await Promise.all(
      decisions.map(async ({ id, approve }) => {
        const call = apps.find((each) => each.id === id)?.call;
        const answer = await decided(core, async (session) => {
          await (approve
            ? session.chats.confirmHeldCall(chatId, id, call?.requestHash ?? "")
            : session.chats.declineHeldCall(chatId, id));
        });
        return { id, approve, answer };
      })
    );
    setCarrying((was) => new Set([...was].filter((id) => !approving.has(id))));
    presses.answered(
      decisions.map(({ id }) => id),
      begun.current
    );
    presses.rollBack(
      answers.flatMap(({ id, answer }) =>
        "failed" in answer ? [{ id, reason: answer.failed }] : []
      )
    );
    // Confirmed, the agent goes on in a turn the person's message starts:
    // the decision reaches it as a note (GRA-2224). Once for them all.
    if (answers.some(({ approve, answer }) => approve && "done" in answer)) {
      onConfirmed();
    }
    setReads((count) => count + 1);
  };
  const stepCalls =
    group === undefined ? [] : stepCardOf(group, presses, sourceNames, words);
  const appCalls = appCardOf(
    apps,
    presses,
    carrying,
    appsRefused !== undefined,
    words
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
  const showsStep = shows(stepCalls);
  const showsApps = shows(appCalls);
  // Every change of shape may move an answer under the pointer, the card's
  // first coming too (it pushes down what stands under it): every answer
  // in the chat holds a moment, before the page is drawn again. Only the
  // first drawing, before anything was read, holds nothing.
  const shape = [
    showsStep ? shapeOf(stepCalls) : "",
    stepRefused === undefined ? "" : "refused",
    showsApps ? shapeOf(appCalls) : "",
    appsRefused === undefined ? "" : "refused",
  ].join("|");
  const drawnAs = useRef(shape);
  const holdAnswers = useEffectEvent(() => {
    pause.hold();
  });
  useLayoutEffect(() => {
    if (drawnAs.current !== shape) {
      holdAnswers();
    }
    drawnAs.current = shape;
  }, [shape]);
  const pausedBy = pause.held ? pauseId : undefined;
  return (
    <>
      {pause.held ? <PauseNote id={pauseId} /> : null}
      {showsStep ? (
        <ApprovalCard
          calls={stepCalls}
          onDecide={(decisions) => {
            void decideStep(decisions);
          }}
          onDismiss={(id) => {
            presses.dismiss(id);
          }}
          pausedBy={pausedBy}
        />
      ) : null}
      <FailureLine>{stepRefused}</FailureLine>
      {showsApps ? (
        <ApprovalCard
          calls={appCalls}
          onDecide={(decisions) => {
            void decideApps(decisions);
          }}
          onDismiss={(id) => {
            presses.dismiss(id);
          }}
          pausedBy={pausedBy}
        />
      ) : null}
      {/* Core's own reason says it, when it couldn't be read at all. */}
      {appsRefused === undefined || appsRefused === stepRefused ? null : (
        <CallsRefused
          onRetry={() => {
            setReads((count) => count + 1);
          }}
          reason={appsRefused}
        />
      )}
    </>
  );
};

/**
 * What of chat `chatId` waits for its person's OK, each on its card. Read
 * again when `version` changes (`ChatUpdate.held`). `running`: whether
 * the chat's turn runs, which keeps a card that nothing waits on any more
 * until it ends. `pause`: the chat's answers' pause, which every change of
 * a card's shape holds and which holds the cards' answers.
 * `onConfirmed` is told once a confirmation of App writes went through:
 * the agent goes on in a new turn for them.
 */
export const ChatApprovals = ({
  chatId,
  ...rest
}: {
  chatId: string;
  version: number;
  running: boolean;
  sourceNames: ReadonlyMap<string, SourceName>;
  pause: AnswersPause;
  onConfirmed: () => void;
}) => (
  // One per chat: what it read and pressed are that chat's, never shown
  // or pressed in the next one opened.
  <Approvals chatId={chatId} key={chatId} {...rest} />
);
