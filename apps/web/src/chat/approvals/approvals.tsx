import { waitingOf } from "@grasp-os/shared/chat";
import type { ChatWaits } from "@grasp-os/shared/chat";
import type { ChatHeldAnswer } from "@grasp-os/shared/chat-held";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Text } from "@grasp-os/ui/components/text";
import { Plural, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import type { CoreConnection } from "../../core/core-connection.ts";
import { changeFailureText } from "../../core/core-dropped-error.ts";
import type { Session } from "../../core/core.ts";
import { useCore } from "../../core/use-core.ts";
import { failureText } from "../../errors/error-words.ts";
import { FailureLine } from "../failure-line.tsx";
import type { SourceName } from "../thread/sources.tsx";
import { PauseNote } from "./answer-pause.tsx";
import type { AnswersPause } from "./answer-pause.tsx";
import { appCall, startCall, useWords } from "./approval-calls.ts";
import { ApprovalCard } from "./approval-card.tsx";
import type { CallDecision, CardCall } from "./approval-parts.tsx";
import {
  cardAfter,
  decidedAction,
  decisionsOf,
  lastingOf,
  noneDecided,
  nothingWaits,
  readInto,
  reasonText,
  seenCardOf,
  shapeOf,
  stepCardOf,
  withDecided,
} from "./approval-state.ts";
import type { Card, Changing, Choice, Presses } from "./approval-state.ts";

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

/** Why core couldn't read `kind` of what waits last time, in the page's words. */
const refusedOf = (
  waits: ChatWaits | undefined,
  kind: "step" | "appWrite" | "start"
): string | undefined => {
  const stop = waits?.refused.find((each) => each.kind === kind)?.stop;
  return stop ? failureText(stop) : undefined;
};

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
 * every change of holds the chat's answers' pause (`pause`,
 * waiting-for-you.tsx). `running`: whether the chat's turn runs, which keeps a
 * card that nothing waits on any more until it ends. `onConfirmed` is told once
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
