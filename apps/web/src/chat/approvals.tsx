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
import { useEffect, useEffectEvent, useState } from "react";

import { toolWords } from "../connections/tool-choices.ts";
import type { CoreConnection } from "../core-connection.ts";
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
// call's input couldn't be checked (`withheld: "unchecked"`) or connect
// couldn't be read; so a call whose input was withheld
// since drops it at once, and one checked since shows it. A press flips
// its call at once, before core answers, and back with core's reason when
// core refuses it; nothing is read again for it, and nothing pauses. Once
// nothing waits and the turn no longer runs, the card goes: what came of
// it the agent says.

/** How the person decided a call here, before core says how it stands. */
type Choice = "approve" | "decline" | "elsewhere";

/** What the page read of what waits in the chat. */
interface Read {
  step: ChatHeldStep | null;
  /** What connect holds of the step's waiting calls, by ID. */
  actions: readonly PendingAction[];
  calls: readonly HeldAppCall[];
  /** Why the writes to Apps couldn't be read, connect's shown all the same. */
  callsRefused?: string;
  /**
   * Connect's side couldn't be read: the step stands as core says all the
   * same, its calls as the page last saw them.
   */
  actionsRefused?: true;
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

/** How long a call whose input couldn't be checked waits to be read again. */
const uncheckedAgainMs = 5000;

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

/**
 * What waits in chat `chatId`: its step, what connect holds of its calls
 * now, and its App writes. Outside the component, as the React Compiler
 * can't compile `try`.
 */
const readWaiting = async (
  core: CoreConnection,
  chatId: string
): Promise<Read | { refused: string }> => {
  try {
    return await core.withSession(async (session) => {
      const [step, calls] = await Promise.all([
        session.chats.heldStep(chatId),
        heldCallsOf(session, chatId).then(
          (found) => ({ found }),
          (error: unknown) => ({ refused: failureText(error) })
        ),
      ]);
      const actions = await actionsOf(
        session,
        new Set(step?.calls.map(({ id }) => id))
      );
      return {
        step,
        actions: actions ?? [],
        ...(actions === undefined ? { actionsRefused: true } : {}),
        ...("found" in calls
          ? { calls: calls.found }
          : { calls: [], callsRefused: calls.refused }),
      };
    });
  } catch (error) {
    return { refused: failureText(error) };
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
    return { failed: failureText(error) };
  }
};

/** Why a confirmation core refused as it ran waits again, in core's words. */
const reasonText = (code: string): string => expectedMessageOf(code) ?? code;

/** Where a held call acts, as the chat names its connections; never by an ID alone. */
const whereOf = (
  action: PendingAction,
  sourceNames: ReadonlyMap<string, SourceName>,
  unnamed: string
): CardCall["where"] => {
  const source = sourceNames.get(action.connectionId);
  return {
    name: shownVisibly(source?.name ?? action.connectionName ?? unnamed),
    provider: source?.provider ?? action.connectionName ?? "",
    logo: source?.logo ?? null,
  };
};

/** Words of a held call: what it does and its plain name, a visit by its hosts. */
const useWords = () => {
  const { t } = useLingui();
  return {
    unnamed: t`A connection`,
    removedApp: t`An App that was removed`,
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
 * A call the step holds, as the card shows it, standing as `state`;
 * `failure`: why a decision of it didn't go through.
 */
const connectCall = (
  action: PendingAction,
  state: CallState,
  failure: string | undefined,
  sourceNames: ReadonlyMap<string, SourceName>,
  words: Words
): CardCall => {
  const where = whereOf(action, sourceNames, words.unnamed);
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
    private: action.restricted,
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
 * A write to an App the chat holds, as the card shows it, standing as
 * `state`; `failure`: why a decision of it didn't go through.
 */
const appCall = (
  call: HeldAppCall,
  state: CallState,
  failure: string | undefined,
  words: Words
): CardCall => {
  const what = words.app(call.kind);
  const app = shownVisibly(call.appName ?? words.removedApp);
  return {
    id: call.id,
    where: { name: app, provider: call.appId, logo: null },
    what,
    // Held because the chat read what only its person may read (GRA-1843).
    private: true,
    endsAt: call.expiresAt,
    summary: summaryOf(argsOf(call.request)),
    exact: call.request,
    technical: shownVisibly(call.function),
    state,
    ...(failure === undefined ? {} : { failure }),
  };
};

/** Whether `at` (ISO 8601) is past. */
const isPast = (at: string | undefined): boolean =>
  at !== undefined && Date.parse(at) <= Date.now();

/**
 * How call `id` of the step stands: as core says (`step`, while it is the
 * step that waits), with the person's press here over a read from before
 * it; once the step went on, by what was pressed.
 */
const stepState = (
  id: string,
  step: ChatHeldStep | null,
  choice: Choice | undefined,
  endsAt: string | undefined
): CallState => {
  const held = step?.calls.find((call) => call.id === id);
  if (step === null || held === undefined) {
    if (choice === "approve") {
      return { is: "done" };
    }
    if (choice === "decline") {
      return { is: "declined" };
    }
    if (choice === "elsewhere") {
      return { is: "decided" };
    }
    return isPast(endsAt) ? { is: "expired" } : { is: "ended" };
  }
  if (
    held.state === "waiting" &&
    (choice === undefined || held.reason !== null)
  ) {
    return { is: "waiting" };
  }
  if (choice === "approve") {
    const all = step.calls.every(({ state }) => state === "decided");
    return all ? { is: "running" } : { is: "approved" };
  }
  return choice === "decline" ? { is: "declined" } : { is: "decided" };
};

/** How a write to an App stands: waiting while core holds it, else by what was pressed. */
const appState = (
  call: HeldAppCall,
  waiting: boolean,
  choice: Choice | undefined,
  running: boolean
): CallState => {
  if (choice === "approve") {
    return running ? { is: "running" } : { is: "done" };
  }
  if (choice === "decline") {
    return { is: "declined" };
  }
  if (waiting) {
    return { is: "waiting" };
  }
  return isPast(call.expiresAt) ? { is: "expired" } : { is: "decided" };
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

/** The step's calls as the page last saw them, in the step's order. */
interface Group {
  step: string;
  actions: PendingAction[];
}

/**
 * The group after a read of `step`: the same step's calls keep what the
 * page knew of them, with what connect holds of them now over it; a new
 * step starts afresh.
 */
const nextGroup = (
  was: Group | undefined,
  step: ChatHeldStep,
  actions: readonly PendingAction[]
): Group => {
  const same = was?.step === step.step ? was.actions : [];
  const byId = new Map(
    [...same, ...actions].map((action) => [action.id, action])
  );
  return {
    step: step.step,
    actions: step.calls.flatMap(({ id }) => {
      const action = byId.get(id);
      return action === undefined ? [] : [action];
    }),
  };
};

/** `step` while it is the group's, else none: the group's step went on. */
const sameStep = (
  step: ChatHeldStep | null,
  group: Group | undefined
): ChatHeldStep | null =>
  step !== null && step.step === group?.step ? step : null;

/** Why a press didn't go through, and in which of the chat's turns. */
interface Failure {
  reason: string;
  turn: number;
}

/** What the person pressed here, and why a press of theirs didn't go through. */
interface Presses {
  choices: ReadonlyMap<string, Choice>;
  failures: ReadonlyMap<string, Failure>;
  /** How many of the chat's turns began while the card was drawn. */
  turn: number;
}

/**
 * The person's presses: each shown at once (`choose`), back with core's
 * reason when it was refused (`rollBack`), a call decided elsewhere as
 * that (`elsewhere`), a call that waits again as theirs again (`forget`).
 * A reason lasts a turn's worth of time: the turn it is told in ends
 * (`settle`) with it still shown, and the next one without it, unless the
 * person dismisses it first (`dismiss`).
 */
const usePresses = () => {
  const [presses, setPresses] = useState<Presses>({
    choices: new Map(),
    failures: new Map(),
    turn: 0,
  });
  const change = (
    ids: readonly string[],
    {
      choice,
      reasons,
    }: { choice?: Choice; reasons?: ReadonlyMap<string, string> } = {}
  ) => {
    setPresses((was) => {
      const choices = new Map(was.choices);
      const failures = new Map(was.failures);
      for (const id of ids) {
        if (choice === undefined) {
          choices.delete(id);
        } else {
          choices.set(id, choice);
        }
        const reason = reasons?.get(id);
        if (reason === undefined) {
          failures.delete(id);
        } else {
          failures.set(id, { reason, turn: was.turn });
        }
      }
      return { ...was, choices, failures };
    });
  };
  return {
    ...presses,
    choose: (decisions: readonly CallDecision[]) => {
      const ids = (approve: boolean) =>
        decisions
          .filter((each) => each.approve === approve)
          .map(({ id }) => id);
      change(ids(true), { choice: "approve" });
      change(ids(false), { choice: "decline" });
    },
    rollBack: (failed: readonly { id: string; reason: string }[]) => {
      change(
        failed.map(({ id }) => id),
        { reasons: new Map(failed.map(({ id, reason }) => [id, reason])) }
      );
    },
    elsewhere: (ids: readonly string[]) => {
      change(ids, { choice: "elsewhere" });
    },
    forget: (ids: readonly string[]) => {
      change(ids);
    },
    dismiss: (id: string) => {
      setPresses((was) => {
        const failures = new Map(was.failures);
        failures.delete(id);
        return { ...was, failures };
      });
    },
    /** The calls whose reason was told in the turn that runs or ran last. */
    lasting: (): ReadonlySet<string> =>
      new Set(
        [...presses.failures]
          .filter(([, { turn }]) => turn === presses.turn)
          .map(([id]) => id)
      ),
    begin: () => {
      setPresses((was) => ({ ...was, turn: was.turn + 1 }));
    },
    /** The turn ended with nothing waiting: only its own reasons stay. */
    settle: () => {
      setPresses((was) => ({
        choices: new Map(),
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
  actions: readonly PendingAction[]
): ChatHeldDecision[] =>
  decisions.map(({ id, approve }) => {
    const inputHash =
      actions.find((action) => action.id === id)?.inputHash ?? "";
    return approve
      ? { id, decision: "approve", inputHash }
      : { id, decision: "decline" };
  });

/** The card's data for one chat (`ChatApprovals`). */
const Approvals = ({
  chatId,
  version,
  running,
  sourceNames,
  onConfirmed,
}: {
  chatId: string;
  version: number;
  running: boolean;
  sourceNames: ReadonlyMap<string, SourceName>;
  onConfirmed: () => void;
}) => {
  const core = useCore();
  const words = useWords();
  const presses = usePresses();
  const [read, setRead] = useState<Read>();
  const [refused, setRefused] = useState<string>();
  const [reads, setReads] = useState(0);
  // The step's calls as the page last saw them, kept once the step goes
  // on so the card says how each ended; the App writes seen, likewise.
  const [group, setGroup] = useState<Group>();
  const [apps, setApps] = useState<HeldAppCall[]>([]);
  // App writes whose confirmation core is still carrying out.
  const [carrying, setCarrying] = useState<ReadonlySet<string>>(new Set());
  // Whether the turn ran when last drawn: once it no longer does and
  // nothing waits, the card goes.
  const [ran, setRan] = useState(running);
  const forget = useEffectEvent((ids: readonly string[]) => {
    presses.forget(ids);
  });
  const groupNow = useEffectEvent(() => group);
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
      }, uncheckedAgainMs);
    };
    const unchecked = (seen: Group | undefined): boolean =>
      seen?.actions.some(({ withheld }) => withheld === "unchecked") ?? false;
    const readNow = async (): Promise<void> => {
      const found = await readWaiting(core, chatId);
      if (!current) {
        return;
      }
      if ("refused" in found) {
        setRefused(found.refused);
        if (unchecked(groupNow())) {
          readSoon();
        }
        return;
      }
      setRefused(undefined);
      setRead(found);
      const { step } = found;
      let seen = groupNow();
      if (step !== null) {
        seen = nextGroup(seen, step, found.actions);
        setGroup(seen);
        // A call that waits again, refused as it ran, is the person's again.
        forget(
          step.calls.filter(({ reason }) => reason !== null).map(({ id }) => id)
        );
      }
      if (unchecked(seen) || found.actionsRefused === true) {
        readSoon();
      }
      setApps((was) => [
        ...was.filter(({ id }) => !found.calls.some((call) => call.id === id)),
        ...found.calls,
      ]);
    };
    void readNow();
    return () => {
      current = false;
      clearTimeout(again);
      document.removeEventListener("visibilitychange", readAgain);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `version` and `reads` say when to read again
  }, [core, chatId, version, reads]);
  const step = read?.step ?? null;
  const settled =
    !running &&
    step === null &&
    (read?.calls.length ?? 0) === 0 &&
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
          : {
              ...was,
              actions: was.actions.filter(({ id }) => lasting.has(id)),
            }
      );
      setApps((was) => was.filter(({ id }) => lasting.has(id)));
      presses.settle();
    }
  }
  const decideStep = async (decisions: CallDecision[]): Promise<void> => {
    if (group === undefined) {
      return;
    }
    presses.choose(decisions);
    const answer = await decided(
      core,
      async (session): Promise<ChatHeldDecided[]> =>
        await session.chats.decide(
          chatId,
          group.step,
          decisionsOf(decisions, group.actions)
        )
    );
    if ("failed" in answer) {
      presses.rollBack(
        decisions.map(({ id }) => ({ id, reason: answer.failed }))
      );
      return;
    }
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
        .map(({ id }) => id)
    );
  };
  const decideApps = async (decisions: CallDecision[]): Promise<void> => {
    presses.choose(decisions);
    const approving = new Set(
      decisions.filter(({ approve }) => approve).map(({ id }) => id)
    );
    setCarrying((was) => new Set([...was, ...approving]));
    const answers = await Promise.all(
      decisions.map(async ({ id, approve }) => {
        const call = apps.find((each) => each.id === id);
        const answer = await decided(core, async (session) => {
          await (approve
            ? session.chats.confirmHeldCall(chatId, id, call?.requestHash ?? "")
            : session.chats.declineHeldCall(chatId, id));
        });
        return { id, approve, answer };
      })
    );
    setCarrying((was) => new Set([...was].filter((id) => !approving.has(id))));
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
  const ofGroup = sameStep(step, group);
  const stepCalls = (group?.actions ?? []).map((action) => {
    // Refused as it ran, it waits again with core's reason.
    const refusal = ofGroup?.calls.find(({ id }) => id === action.id)?.reason;
    return connectCall(
      action,
      stepState(
        action.id,
        ofGroup,
        presses.choices.get(action.id),
        action.endsAt
      ),
      refusal === null || refusal === undefined
        ? presses.failures.get(action.id)?.reason
        : reasonText(refusal),
      sourceNames,
      words
    );
  });
  const waitingApps = new Set(read?.calls.map(({ id }) => id));
  const appCalls = apps.map((call) =>
    appCall(
      call,
      appState(
        call,
        waitingApps.has(call.id),
        presses.choices.get(call.id),
        carrying.has(call.id)
      ),
      presses.failures.get(call.id)?.reason,
      words
    )
  );
  // A card stays while a decision of it didn't go through, nothing waiting
  // on it and the turn over too, so its person sees why (`usePresses`).
  const shows = (calls: readonly CardCall[]): boolean =>
    calls.length > 0 &&
    (!settled || calls.some(({ failure }) => failure !== undefined));
  return (
    <>
      <FailureLine>{refused}</FailureLine>
      {read?.callsRefused === undefined ? null : (
        <CallsRefused
          onRetry={() => {
            setReads((count) => count + 1);
          }}
          reason={read.callsRefused}
        />
      )}
      {shows(stepCalls) ? (
        <ApprovalCard
          calls={stepCalls}
          onDecide={(decisions) => {
            void decideStep(decisions);
          }}
          onDismiss={(id) => {
            presses.dismiss(id);
          }}
        />
      ) : null}
      {shows(appCalls) ? (
        <ApprovalCard
          calls={appCalls}
          onDecide={(decisions) => {
            void decideApps(decisions);
          }}
          onDismiss={(id) => {
            presses.dismiss(id);
          }}
        />
      ) : null}
    </>
  );
};

/**
 * What of chat `chatId` waits for its person's OK, each on its card. Read
 * again when `version` changes (`ChatUpdate.held`). `running`: whether
 * the chat's turn runs, which keeps a card that nothing waits on any more
 * until it ends. `onConfirmed` is told once a confirmation of App writes
 * went through: the agent goes on in a new turn for them.
 */
export const ChatApprovals = ({
  chatId,
  ...rest
}: {
  chatId: string;
  version: number;
  running: boolean;
  sourceNames: ReadonlyMap<string, SourceName>;
  onConfirmed: () => void;
}) => (
  // One per chat: what it read and pressed are that chat's, never shown
  // or pressed in the next one opened.
  <Approvals chatId={chatId} key={chatId} {...rest} />
);
