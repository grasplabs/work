import type { HomePreferences } from "@grasp-os/shared/home-preferences";
import { dismissItemSchema } from "@grasp-os/shared/waiting";
import type { HomeItemStateEntry } from "@grasp-os/shared/waiting";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, Ref, RefObject } from "react";
import type { z } from "zod";

import type { Session } from "../core.ts";
import type { Directory } from "../directory.ts";
import { useCore } from "../use-core.ts";
import { arrival, CollapsibleSection } from "./collapsible-section.tsx";
import { give } from "./give-core.ts";
import { HomeActionBody } from "./home-action-body.tsx";
import { HomeAnswers } from "./home-answers.tsx";
import { CardHead } from "./home-card-head.tsx";
import { cardStyles } from "./home-card-styles.ts";
import { CardTools } from "./home-card-tools.tsx";
import { HomeDecisionBody } from "./home-decision-body.tsx";
import type { DepartStage } from "./home-departed.ts";
import type { HomeItem } from "./home-items.ts";
import { HomeMailBody } from "./home-mail-body.tsx";
import { DraftRow, MailTray } from "./home-mail-card.tsx";
import type { Disclosure } from "./home-mail-card.tsx";
import type { ReceiptProps } from "./home-mail-parts.tsx";
import { isMail } from "./home-mail-stack.ts";
import type { MailItem, MailReply } from "./home-mail-stack.ts";
import { HomeMeetingBody } from "./home-meeting-body.tsx";
import { HomeNoticeBody } from "./home-notice-body.tsx";
import type { SentReply } from "./home-send-grace.ts";
import { hasLiveFocus, useRestsIn } from "./use-rests-in.ts";

// A card on Home: its head (home-card-head.tsx), its body by its kind,
// and at its foot its answers and its own tools (ask in chat, remind me
// later, mark done), with why core refused what was asked at the row's
// end; pressed again, it tries again. Settled, its body folds away and its
// head says in a word what was done, and when: a verdict acts outside
// Grasp and is never undone here, so there is no Undo. Put off until later
// or marked done, its head says so, with Undo, which puts it back; an Undo
// core refused says why beside it. A mail is drawn its own way
// (home-mail-card.tsx), by the same acts.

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

// Mail can move between an individual card and the bundle during an RPC.
// Store its request beside the edits. Other cards keep their own state.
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

export interface MailAction {
  bundled: boolean;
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

/** The kinds whose body draws its own foot: the card's tools stand under it. */
const ownFoot = new Set<HomeItem["subject"]["kind"]>([
  "decision",
  "openQuestion",
  "bindingApproval",
]);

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

/** The card's body, chosen by its kind, with shared footer answers when needed. */
const HomeCardBody = ({
  item,
  directory,
  act,
}: {
  item: HomeItem;
  directory: Directory;
  act: CardAct;
}) => (
  <div {...stylex.props(cardStyles.body)}>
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
        prep={item.subject.meetingPrep}
      />
    ) : null}
    {ownFoot.has(item.subject.kind) ? (
      <HomeAnswers act={act} answers={[]} />
    ) : null}
  </div>
);

/** A card's place in the stream, which closes up without a jump as it fades out. */
const CardSlot = ({
  itemId,
  stage,
  mail = false,
  children,
}: {
  itemId: string;
  stage: DepartStage | undefined;
  mail?: boolean;
  children: ReactNode;
}) => {
  const leaving = stage === "leaving";
  return (
    <li
      aria-hidden={leaving ? true : undefined}
      data-home-item={itemId}
      data-home-mail={mail ? "" : undefined}
      data-home-card-stage={stage ?? "open"}
      inert={leaving}
      {...stylex.props(
        cardStyles.slot,
        !leaving && arrival.rise,
        leaving && cardStyles.slotLeaving
      )}
    >
      <div
        {...stylex.props(
          cardStyles.slotInner,
          leaving && cardStyles.slotClipping
        )}
      >
        {children}
      </div>
    </li>
  );
};

/** A mail, in a tray of its own or as a draft of the bundle: what waits of it, or the line it left. */
const MailCard = ({
  item,
  stage,
  disclosure,
  receipt,
  ref,
  children,
}: {
  item: MailItem;
  stage: DepartStage | undefined;
  disclosure: Disclosure | undefined;
  receipt: ReceiptProps | undefined;
  ref: Ref<HTMLElement & HTMLLIElement>;
  children: ReactNode;
}) =>
  disclosure === undefined ? (
    <CardSlot itemId={item.id} mail stage={stage}>
      <MailTray item={item} receipt={receipt} ref={ref}>
        {children}
      </MailTray>
    </CardSlot>
  ) : (
    <DraftRow disclosure={disclosure} item={item} receipt={receipt} ref={ref}>
      {children}
    </DraftRow>
  );

/** Whether `outcome` can be undone: never a verdict, which acted already, nor a reply core has. */
const isUndoable = (
  outcome: CardOutcome | undefined,
  takesBack: boolean
): boolean =>
  outcome?.kind === "setAside" ||
  outcome?.kind === "muted" ||
  (outcome?.kind === "sending" && takesBack);

/**
 * A card on Home. `outcome`: how it left what waits this visit, kept in
 * place until it fades out; `stage`: where it is in the two-beat leave;
 * `onOutcome` hears it, as the page reads what waits again.
 */
export const HomeCard = ({
  item,
  directory,
  outcome,
  stage,
  flash,
  muteFull = false,
  reply,
  disclosure,
  regroupFocus,
  onOutcome,
  onSend,
  onTakeBack,
  onNext,
  onHold,
}: {
  item: HomeItem;
  /** Who and what the read names, by ID. */
  directory: Directory;
  outcome: CardOutcome | undefined;
  /** Departure stage: body stays open during `striking`, settles in `done`, collapses in `leaving`. */
  stage?: DepartStage | undefined;
  /** Its row was just picked: a ring for a moment. A mail has none: it is the one shown. */
  flash: boolean;
  /** True when the person already keeps 20 "Don't show me" topics. */
  muteFull?: boolean;
  /** A mail's reply: what was prepared, and what the person did to it. */
  reply?: MailReply | undefined;
  /** Given for a draft in the bundle: whether it is open there. */
  disclosure?: Disclosure;
  /** Focus inside a standalone mail just before it joins a bundle. */
  regroupFocus?: RefObject<string | undefined> | undefined;
  /** It left what waits (or came back, `undefined`), saying `said`. */
  onOutcome: (
    item: HomeItem,
    outcome: CardOutcome | undefined,
    said: string,
    mail?: MailAction
  ) => Promise<void>;
  /** Sends a mail's reply, once Undo no longer takes it back. */
  onSend?: (reply: SentReply, mail: MailAction) => void;
  /** Takes the reply back while that can still be done. */
  onTakeBack?: ((mail: MailAction) => void) | undefined;
  /** On to the next item that waits, from what is left of a mail. */
  onNext?: (() => void) | undefined;
  /** Pauses or resumes the 15 s hold timer while the done card is hovered or focused. */
  onHold?: (id: string, held: boolean) => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const titleId = useId();
  const resultId = useId();
  const cardRef = useRef<HTMLElement & HTMLLIElement>(null);
  const heading = useRef<HTMLSpanElement>(null);
  const pendingFocus = useRef<HTMLElement | null>(null);
  const { id: itemId, title } = item;
  // Beat 1 (`striking`): the left row strikes first while the card holds briefly.
  // Beat 2 (`done` / `leaving`): the card settles into its done form with Undo.
  const shownOutcome = stage === "striking" ? undefined : outcome;
  const open = shownOutcome === undefined;
  const { request, update } = useCardState(reply, open);
  const { busy, refused, closed = false } = request;
  const problem =
    open === (request.undoing === true) ? undefined : request.problem;
  const effectiveBusy = busy || stage === "striking";
  const byPointer = useCardInteraction(
    cardRef,
    itemId,
    stage === "done",
    busy || problem !== undefined,
    onHold
  );
  useLayoutEffect(() => {
    const node = cardRef.current;
    return () => {
      if (regroupFocus !== undefined && hasLiveFocus(node)) {
        regroupFocus.current = itemId;
      }
    };
  }, [regroupFocus, itemId]);
  /** Where focus was, if an act from the keyboard takes away what had it. */
  const focusNow = (): MailAction => ({
    bundled: disclosure !== undefined,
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
    const mail =
      reply === undefined
        ? undefined
        : { ...focusNow(), focusFrom: pendingFocus.current };
    await onOutcome(item, result, words, mail);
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
      return given.code;
    }
    pendingFocus.current = from;
    await after(given.value);
    update({ busy: false });
    return undefined;
  };
  // Mail focus follows the current stack, even if this instance unmounts.
  useEffect(() => {
    if (
      reply !== undefined ||
      pendingFocus.current === null ||
      stage === "striking"
    ) {
      return;
    }
    pendingFocus.current = null;
    heading.current?.focus();
  }, [stage, reply]);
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
      busy={effectiveBusy}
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
    busy: effectiveBusy,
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
      void onOutcome(item, { kind: "settled", result, said, at }, said);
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
  if (isMail(item) && reply !== undefined) {
    return (
      <MailCard
        disclosure={disclosure}
        item={item}
        receipt={
          shownOutcome === undefined
            ? undefined
            : {
                item,
                outcome: shownOutcome,
                busy,
                problem,
                onUndo: isUndoable(outcome, onTakeBack !== undefined)
                  ? undo
                  : undefined,
                onNext,
              }
        }
        ref={cardRef}
        stage={stage}
      >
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
      </MailCard>
    );
  }
  return (
    <CardSlot itemId={itemId} stage={stage}>
      <div {...stylex.props(cardStyles.frame, flash && cardStyles.flash)}>
        {/* Named by what to do while it waits; once it left, by that and what became of it. */}
        <section
          aria-labelledby={open ? titleId : `${titleId} ${resultId}`}
          ref={cardRef}
          {...stylex.props(cardStyles.stack)}
        >
          <CardHead
            busy={busy}
            heading={heading}
            item={item}
            onUndo={undo}
            outcome={
              shownOutcome?.kind === "sending" ? undefined : shownOutcome
            }
            problem={problem}
            resultId={resultId}
            titleId={titleId}
          />
          <CollapsibleSection open={open} style={cardStyles.under}>
            <HomeCardBody act={act} directory={directory} item={item} />
          </CollapsibleSection>
        </section>
      </div>
    </CardSlot>
  );
};
