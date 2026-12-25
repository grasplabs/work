import { needsAnswer } from "@grasp-os/shared/home-preferences";
import type { HomePreferences } from "@grasp-os/shared/home-preferences";
import type { Card as TeammateCard } from "@grasp-os/shared/teammates";
import { dismissItemSchema } from "@grasp-os/shared/waiting";
import type { HomeItemStateEntry } from "@grasp-os/shared/waiting";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import type { z } from "zod";

import type { Session } from "../core.ts";
import type { Directory } from "../directory.ts";
import { undoDraft } from "../teammates/undo-draft.ts";
import { useCore } from "../use-core.ts";
import { give } from "./give-core.ts";
import { HomeActionBody } from "./home-action-body.tsx";
import { CardSlot } from "./home-card-slot.tsx";
import { cardStyles } from "./home-card-styles.ts";
import { CardTools } from "./home-card-tools.tsx";
import { HomeDecisionBody } from "./home-decision-body.tsx";
import type { DepartStage } from "./home-departed.ts";
import { HomeDraftBody } from "./home-draft-body.tsx";
import { HomeHandoverBody } from "./home-handover-body.tsx";
import type { HomeItem } from "./home-items.ts";
import { HomeMailBody } from "./home-mail-body.tsx";
import { CardTray, MailRow } from "./home-mail-card.tsx";
import type { Disclosure } from "./home-mail-card.tsx";
import { isMail, pickedOf } from "./home-mail-stack.ts";
import type { MailReply } from "./home-mail-stack.ts";
import { HomeMeetingBody } from "./home-meeting-body.tsx";
import { HomeNoticeBody } from "./home-notice-body.tsx";
import type { SentReply } from "./home-send-grace.ts";
import { isToCheck } from "./home-writer.tsx";
import { hasLiveFocus, useRestsIn } from "./use-rests-in.ts";

// A card on Home, in the contrast tray (home-mail-card.tsx): its head, its
// body by its kind, and at its foot its answers and its own tools (ask in
// chat, remind me later, mark done), with why core refused what was asked
// under them; pressed again, it tries again. Settled, it is the one line it
// leaves: a verdict acts outside Grasp and is never undone here, so it has
// no Undo. Put off until later or marked done it has, which puts it back; an
// Undo core refused says why under it.

/** What became of a settled card, in a word: approved, declined, answered or its reply sent. */
export type SettledResult = "approved" | "declined" | "answered" | "sent";

/** How a card left what waits, this visit. */
export type CardOutcome =
  | {
      kind: "settled";
      result: SettledResult;
      said: string;
      at: string;
      /** Who a reply went to, in words. */
      to?: string;
    }
  /** A teammate's draft finished or dismissed; `by`: whoever did, where it wasn't this person. */
  | { kind: "checked"; card: TeammateCard; by?: string }
  /** A reply on its way to these, which core hasn't answered yet. */
  | { kind: "sending"; to: string }
  | {
      kind: "setAside";
      state: HomeItemStateEntry;
      /** A mail dismissed because it needs nothing, not because it was done. */
      unneeded?: boolean;
    }
  | {
      kind: "muted";
      rule: string;
      added: boolean;
      preferences: HomePreferences;
      version: number;
      state: HomeItemStateEntry;
    };

/** The kinds of notice of what waits a person may mark done. */
export type DismissibleKind = z.input<typeof dismissItemSchema>["kind"];

export interface CardRequest {
  busy: boolean;
  problem?: string;
  refused?: string | undefined;
  /** For a mail send refusal: the prepared draft revision it belongs to. */
  revision?: string;
  closed?: boolean;
  /** What was asked was to put it back: its receipt says why not, never the card. */
  undoing?: boolean;
}

// Home can go and come back while a mail's request is on its way: it is
// kept beside the edits. Other cards keep their own state.
const useCardState = (reply: MailReply | undefined, open: boolean) => {
  const [local, setLocal] = useState<CardRequest>({ busy: false });
  // Reopening a card clears a refusal from its receipt.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    setLocal({ busy: local.busy });
  }
  const mailRequest = reply?.work.request;
  const activeMailRequest =
    mailRequest !== undefined &&
    mailRequest.revision !== undefined &&
    mailRequest.revision !== reply?.prepared?.revision
      ? { busy: mailRequest.busy }
      : mailRequest;
  return {
    request: activeMailRequest ?? local,
    update: (request: CardRequest) => {
      if (reply === undefined) {
        setLocal(request);
      } else {
        reply.onRequest(request);
      }
    },
  };
};

/** How something was asked of a card. */
export interface MailAction {
  /** The card, where it was asked with the keys: focus goes on from it. */
  focusFrom: HTMLElement | null;
}

/** What a card's body acts with. */
export interface CardAct {
  /** While something of the card's is on its way to core. */
  busy: boolean;
  /** The question was closed by another answer first: nothing more is asked of it. */
  closed: boolean;
  /** Why core refused what was last asked, until it is asked again. */
  problem: string | undefined;
  /** The code of that refusal, for an answer that differs by it. */
  refused: string | undefined;
  /** The card's own tools, after the body's answers at its foot. */
  tools: ReactNode;
  /**
   * Gives `work` (a verdict, an answer) to core. Through, the card settles
   * as `result`, saying `said` (the whole of it, with its title, for a
   * screen reader); or, `keep`, it stays, as something of it still waits.
   * Refused, it stays, saying why, and the refusal's code is given back.
   */
  settle: (
    work: (session: Session) => Promise<unknown>,
    said: string,
    result: SettledResult,
    keep?: boolean
  ) => Promise<string | undefined>;
  /** Settled already where it was answered: the card settles as `result`, saying `said`. */
  settled: (said: string, result: SettledResult) => void;
  /** Changed elsewhere, as core said: what waits is read again, saying `said`, the card staying while it still waits. */
  reread: (said: string) => void;
}

/**
 * Marks `item` done, for the person alone: only a notice of what waits,
 * never what waits on a decision.
 */
const doneCall = (item: HomeItem) => {
  const notice = dismissItemSchema.shape.kind.safeParse(item.subject.kind);
  const itemId = item.id;
  return notice.success
    ? async (session: Session) =>
        await session.waiting.dismiss({ itemId, kind: notice.data })
    : undefined;
};

/**
 * Holds a card that left for as long as someone rests on it, and knows
 * whether the last act on it was the pointer's. Heard on the card itself,
 * as it is no control.
 */
const useCardInteraction = (
  cardRef: RefObject<HTMLElement | null>,
  itemId: string,
  active: boolean,
  engaged: boolean,
  onHold: ((id: string, held: boolean) => void) | undefined
) => {
  const byPointer = useRef(false);
  useEffect(() => {
    const node = cardRef.current;
    if (node === null) {
      return nothing;
    }
    const onPointerDown = () => {
      byPointer.current = true;
    };
    const onKeyDown = () => {
      byPointer.current = false;
    };
    node.addEventListener("pointerdown", onPointerDown);
    node.addEventListener("keydown", onKeyDown);
    return () => {
      node.removeEventListener("pointerdown", onPointerDown);
      node.removeEventListener("keydown", onKeyDown);
    };
  }, [cardRef]);
  const rests = useRestsIn(cardRef, active);
  const held = active && (engaged || rests);
  useEffect(() => {
    onHold?.(itemId, held);
    return () => {
      onHold?.(itemId, false);
    };
  }, [onHold, itemId, held]);
  return byPointer;
};

/** The body of a card that is no mail, chosen by its kind. */
const HomeCardBody = ({
  item,
  directory,
  act,
  you,
  onChecked,
  onGoing,
}: {
  item: HomeItem;
  directory: Directory;
  act: CardAct;
  you: string;
  onChecked: (card: TeammateCard) => void;
  onGoing: (delivery: TeammateCard["delivery"]) => void;
}) => (
  <div {...stylex.props(cardStyles.body)}>
    {item.subject.kind === "teammateDraft" ? (
      <HomeDraftBody
        draft={item.subject.draft}
        onGoing={onGoing}
        onSettled={onChecked}
        you={you}
      />
    ) : null}
    {item.subject.kind === "teammateHandover" ? (
      <HomeHandoverBody teammate={item.subject.teammate} />
    ) : null}
    {item.body === "action" ? (
      <HomeActionBody act={act} directory={directory} item={item} />
    ) : null}
    {item.body === "decision" ? (
      <HomeDecisionBody act={act} item={item} />
    ) : null}
    {item.body === "notice" ? <HomeNoticeBody act={act} item={item} /> : null}
    {item.subject.kind === "brief" && item.subject.entry.kind === "meeting" ? (
      <HomeMeetingBody
        act={act}
        entry={item.subject.entry}
        mail={item.subject.meetingMail}
        prep={item.subject.meetingPrep}
      />
    ) : null}
  </div>
);

/** What a folded mail still needs, in a word or two: a choice, a look at what its Soul wasn't sure of, or a moment; nothing once its reply is ready, or while the person has to ask for it. */
const useNeeds = (reply: MailReply | undefined): string | undefined => {
  const { t } = useLingui();
  if (reply === undefined) {
    return undefined;
  }
  const { prepared, preparing, canPrepare, work } = reply;
  if (prepared === null) {
    return canPrepare && preparing.state === "busy" ? t`Preparing…` : undefined;
  }
  if (needsAnswer(prepared) || prepared.options.length > 0) {
    return t({
      message: "Your choice",
      context: "a mail that needs a decision",
    });
  }
  return isToCheck(prepared, pickedOf(prepared, work).text)
    ? t`To check`
    : undefined;
};

/** Whether `outcome` can be undone: never a verdict, which acted already, nor a reply core has or a Soul's that was sent. */
const isUndoable = (
  outcome: CardOutcome | undefined,
  takesBack: boolean
): boolean =>
  outcome?.kind === "setAside" ||
  outcome?.kind === "muted" ||
  (outcome?.kind === "checked" && outcome.card.actions.includes("undoDraft")) ||
  (outcome?.kind === "sending" && takesBack);

/**
 * A card on Home. `outcome`: how it left what waits this visit, kept in
 * place until it fades out; `stage`: where it is in its leave; `onOutcome`
 * hears it, as the page reads what waits again.
 */
export const HomeCard = ({
  item,
  directory,
  you,
  outcome,
  stage,
  muteFull = false,
  reply,
  disclosure,
  onOutcome,
  onRefused,
  onSend,
  onTakeBack,
  onHold,
  onGoing,
}: {
  item: HomeItem;
  /** Who and what the read names, by ID. */
  directory: Directory;
  /** The person's own ID. */
  you: string;
  outcome: CardOutcome | undefined;
  /** Where it is in its leave: settled, or fading out. */
  stage?: DepartStage | undefined;
  /** True when the person already keeps 20 "Don't show me" topics. */
  muteFull?: boolean;
  /** A mail's reply: what was prepared, and what the person did to it. */
  reply?: MailReply | undefined;
  /** Given for a mail among others: whether it is open there. */
  disclosure?: Disclosure;
  /** It left what waits (or came back, `undefined`), saying `said`. */
  onOutcome: (
    item: HomeItem,
    outcome: CardOutcome | undefined,
    said: string,
    mail?: MailAction
  ) => Promise<void>;
  /** Core refused what was asked of it, for `reason`. */
  onRefused: (item: HomeItem, reason: string) => void;
  /** Sends a mail's reply, once Undo no longer takes it back. */
  onSend?: (reply: SentReply, mail: MailAction) => void;
  /** Takes the reply back while that can still be done. */
  onTakeBack?: ((mail: MailAction) => void) | undefined;
  /** Pauses or resumes the 15 s hold timer while the done card is hovered or focused. */
  onHold?: (id: string, held: boolean) => void;
  /** Whether a Soul's reply is on its way out, as its card read it (home-departed.ts). */
  onGoing: (item: HomeItem, delivery: TeammateCard["delivery"]) => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const cardRef = useRef<HTMLElement & HTMLLIElement>(null);
  const pendingFocus = useRef<HTMLElement | null>(null);
  const { id: itemId, title } = item;
  const open = outcome === undefined;
  const { request, update } = useCardState(reply, open);
  const { busy, refused, closed = false } = request;
  const problem =
    open === (request.undoing === true) ? undefined : request.problem;
  const byPointer = useCardInteraction(
    cardRef,
    itemId,
    stage === "done",
    busy || problem !== undefined,
    onHold
  );
  /** Where focus was, if an act from the keyboard takes away what had it. */
  const focusNow = (): MailAction => ({
    focusFrom:
      !byPointer.current && hasLiveFocus(cardRef.current)
        ? cardRef.current
        : null,
  });
  const finish = async (result: CardOutcome | undefined, words: string) => {
    if (
      reply &&
      result &&
      (result.kind !== "setAside" || result.state.status === "dismissed")
    ) {
      for (const row of reply.files) {
        row.controller.abort();
      }
      reply.onWork({ files: [] });
    }
    await onOutcome(item, result, words, {
      ...focusNow(),
      focusFrom: pendingFocus.current,
    });
  };
  /** Gives `work` to core, then `after` with its answer; refused, says why, and gives the code back. */
  const attempt = async <T,>(
    work: (session: Session) => Promise<T>,
    after: (value: T) => Promise<void>,
    undoing = false
  ): Promise<string | undefined> => {
    const { focusFrom: from } = focusNow();
    update({ busy: true, undoing });
    const given = await give(core, work);
    if (!given.went) {
      update({
        busy: false,
        problem: given.reason,
        refused: given.code,
        closed: given.closed,
        undoing,
      });
      onRefused(item, given.reason);
      return given.code;
    }
    pendingFocus.current = from;
    await after(given.value);
    update({ busy: false });
    return undefined;
  };
  /** Sets the card aside as core keeps it. */
  const setAside = async (state: HomeItemStateEntry, unneeded = false) => {
    let words = t`Put off until later: ${title}`;
    if (state.status === "dismissed") {
      words = unneeded ? t`Dismissed: ${title}` : t`Marked done: ${title}`;
    }
    await finish({ kind: "setAside", state, unneeded }, words);
  };
  const doneAction = doneCall(item);
  const dismiss = (unneeded: boolean) => {
    if (doneAction !== undefined) {
      void attempt(doneAction, async (state) => {
        await setAside(state, unneeded);
      });
    }
  };
  const snooze = (until: Date) => {
    void attempt(
      async (session) =>
        await session.waiting.snooze({
          itemId,
          snoozeUntil: until.toISOString(),
        }),
      setAside
    );
  };
  const tools = (
    <CardTools
      busy={busy}
      item={item}
      onDone={
        doneAction === undefined
          ? undefined
          : () => {
              dismiss(false);
            }
      }
      onSnooze={snooze}
    />
  );
  const act: CardAct = {
    busy,
    closed,
    problem,
    refused,
    tools,
    settle: async (work, said, result, keep = false) =>
      await attempt(work, async () => {
        const at = new Date().toISOString();
        await finish(
          keep ? undefined : { kind: "settled", result, said, at },
          said
        );
      }),
    settled: (said, result) => {
      const at = new Date().toISOString();
      void onOutcome(
        item,
        { kind: "settled", result, said, at },
        said,
        focusNow()
      );
    },
    reread: (said) => {
      void onOutcome(item, undefined, said);
    },
  };
  const mute = () => {
    void attempt(
      async (session) => await session.home.muteSimilar({ itemId }),
      async ({ rule, preferences, version, added, updatedAt }) => {
        await finish(
          {
            kind: "muted",
            rule,
            added,
            preferences,
            version,
            state: { status: "dismissed", updatedAt },
          },
          t`Added to Don't show me: ${rule}`
        );
      }
    );
  };
  const undo = () => {
    if (outcome?.kind === "sending") {
      onTakeBack?.(focusNow());
      return;
    }
    onHold?.(itemId, true);
    void attempt(
      async (session) => {
        if (outcome?.kind === "checked") {
          await undoDraft(core, session, outcome.card);
          return;
        }
        if (outcome?.kind === "muted" && outcome.added) {
          await session.home.setPreferences(
            {
              ...outcome.preferences,
              muteRules: outcome.preferences.muteRules.filter(
                (each) => each !== outcome.rule
              ),
            },
            outcome.version
          );
        }
        await session.waiting.reopen({ itemId });
      },
      async () => {
        await finish(undefined, t`Back on Home: ${title}`);
      },
      true
    );
  };
  const receipt =
    outcome === undefined
      ? undefined
      : {
          item,
          outcome,
          busy,
          problem,
          onUndo: isUndoable(outcome, onTakeBack !== undefined)
            ? undo
            : undefined,
        };
  const word = useNeeds(reply);
  const body =
    isMail(item) && reply !== undefined ? (
      <HomeMailBody
        act={act}
        item={item}
        onSend={(sent) => {
          onSend?.(sent, focusNow());
        }}
        reply={reply}
        settle={{
          muteFull,
          onMute: mute,
          onSnooze: snooze,
          onDone: () => {
            dismiss(false);
          },
          onDismiss: () => {
            dismiss(true);
          },
        }}
      />
    ) : (
      <HomeCardBody
        act={act}
        directory={directory}
        item={item}
        onChecked={(card) => {
          if (card.state === "review") {
            // Brought back from here, after someone else had put it away.
            act.reread(t`Back on Home: ${title}`);
            return;
          }
          const by = card.settled?.by ?? undefined;
          const colleague = by?.userId === you ? undefined : by?.name;
          let done = t`Marked done: ${title}`;
          if (card.delivery?.state === "sent" && by !== undefined) {
            done =
              colleague === undefined
                ? t`Sent your reply: ${title}`
                : t`Sent by ${colleague}: ${title}`;
          }
          void onOutcome(
            item,
            {
              kind: "checked",
              card,
              ...(colleague === undefined ? {} : { by: colleague }),
            },
            card.state === "done" ? done : t`Dismissed: ${title}`,
            focusNow()
          );
        }}
        onGoing={(delivery) => {
          onGoing(item, delivery);
        }}
        you={you}
      />
    );
  if (isMail(item)) {
    return (
      <MailRow
        disclosure={disclosure}
        item={item}
        receipt={receipt}
        ref={cardRef}
        word={word}
        writer={reply?.prepared?.writer}
      >
        {body}
      </MailRow>
    );
  }
  return (
    <CardSlot itemId={itemId} stage={stage}>
      <CardTray item={item} receipt={receipt} ref={cardRef}>
        {body}
      </CardTray>
    </CardSlot>
  );
};
