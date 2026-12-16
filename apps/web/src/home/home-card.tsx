import { isExpectedError } from "@grasp-os/shared/errors";
import type { HomePreferences } from "@grasp-os/shared/home-preferences";
import { dismissItemSchema } from "@grasp-os/shared/waiting";
import type { HomeItemStateEntry } from "@grasp-os/shared/waiting";
import { Card } from "@grasp-os/ui/components/card";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import type { z } from "zod";

import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import type { Directory } from "../directory.ts";
import { codeOf } from "../error-words.ts";
import { useCore } from "../use-core.ts";
import { arrival, CollapsibleSection } from "./collapsible-section.tsx";
import { HomeActionBody } from "./home-action-body.tsx";
import { HomeAnswers } from "./home-answers.tsx";
import { CardHead } from "./home-card-head.tsx";
import { cardStyles } from "./home-card-styles.ts";
import { CardTools } from "./home-card-tools.tsx";
import { HomeDecisionBody } from "./home-decision-body.tsx";
import type { DepartStage } from "./home-departed.ts";
import { DraftRow } from "./home-draft-bundle.tsx";
import type { Disclosure } from "./home-draft-bundle.tsx";
import type { HomeItem } from "./home-items.ts";
import { HomeMailBody, useMailQuestion } from "./home-mail-body.tsx";
import { isMail } from "./home-mail-stack.ts";
import type { MailReply } from "./home-mail-stack.ts";
import { HomeMeetingBody } from "./home-meeting-body.tsx";
import { HomeNoticeBody } from "./home-notice-body.tsx";

// A card on Home: its head (home-card-head.tsx), its body by its kind,
// and at its foot its answers and its own tools (ask in chat, remind me
// later, mark done), with why core refused what was asked at the row's
// end; pressed again, it tries again. Settled, its body folds away and its
// head says in a word what was done, and when: a verdict acts outside
// Grasp and is never undone here, so there is no Undo. Put off until later
// or marked done, its head says so, with Undo, which puts it back; an Undo
// core refused says why beside it.

/** What became of a settled card, in a word: approved, declined, answered or its reply sent. */
export type SettledResult = "approved" | "declined" | "answered" | "sent";

/** How a card left what waits, this visit. */
export type CardOutcome =
  | { kind: "settled"; result: SettledResult; said: string; at: string }
  | { kind: "setAside"; state: HomeItemStateEntry }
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
  "everyonesOutcome",
]);

/**
 * Gives `work` to core: what it answered once through, else why it
 * wasn't. Outside components, as the React Compiler can't compile `try`.
 */
const give = async <T,>(
  core: ReturnType<typeof useCore>,
  work: (session: Session) => Promise<T>
): Promise<
  | { went: true; value: T }
  | { went: false; reason: string; code: string | undefined; closed: boolean }
> => {
  try {
    return { went: true, value: await core.withSession(work) };
  } catch (error) {
    return {
      went: false,
      reason: changeFailureText(error),
      code: codeOf(error),
      closed: isExpectedError(error) && error.code === "brain.gap_closed",
    };
  }
};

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

/** True when focus currently sits on a live (non-inert) descendant of `node`. */
const hasLiveFocus = (node: HTMLElement | null): boolean => {
  const { activeElement } = document;
  return (
    node !== null &&
    activeElement instanceof Element &&
    node.contains(activeElement) &&
    activeElement.closest("[inert]") === null
  );
};

/**
 * Tracks pointer vs keyboard interaction and focus inside a card without
 * attaching interactive listeners to non-interactive JSX elements.
 */
const useCardInteraction = (
  cardRef: React.RefObject<HTMLElement | null>,
  itemId: string,
  active: boolean,
  hovered: boolean,
  onHold: ((id: string, held: boolean) => void) | undefined
) => {
  const byPointer = useRef(false);
  const [focused, setFocused] = useState(false);
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) {
    setWasActive(active);
    setFocused(false);
  }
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
  useEffect(() => {
    const node = cardRef.current;
    if (!active || node === null) {
      return nothing;
    }
    setFocused(hasLiveFocus(node));
    const onFocusIn = (event: FocusEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("[inert]") !== null
      ) {
        return;
      }
      setFocused(true);
    };
    const onFocusOut = (event: FocusEvent) => {
      if (!(
        event.relatedTarget instanceof Element &&
        node.contains(event.relatedTarget) &&
        event.relatedTarget.closest("[inert]") === null
      )) {
        setFocused(false);
      }
    };
    node.addEventListener("focusin", onFocusIn);
    node.addEventListener("focusout", onFocusOut);
    return () => {
      node.removeEventListener("focusin", onFocusIn);
      node.removeEventListener("focusout", onFocusOut);
    };
  }, [cardRef, active]);
  const held = active && (hovered || focused);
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
  muteFull,
  onMute,
  reply,
}: {
  item: HomeItem;
  directory: Directory;
  act: CardAct;
  muteFull: boolean;
  reply: MailReply | undefined;
  onMute: () => void;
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
    {isMail(item) && reply !== undefined ? (
      <HomeMailBody
        act={act}
        item={item}
        muteFull={muteFull}
        onMute={onMute}
        reply={reply}
      />
    ) : null}
    {ownFoot.has(item.subject.kind) ? (
      <HomeAnswers act={act} answers={[]} />
    ) : null}
  </div>
);

/** The edges of the cards that wait under this one, two at most. */
const PileEdges = ({ count = 0 }: { count: number | undefined }) => (
  <>
    {count > 0 ? (
      <span aria-hidden="true" {...stylex.props(cardStyles.pileEdge)} />
    ) : null}
    {count > 1 ? (
      <span
        aria-hidden="true"
        {...stylex.props(cardStyles.pileEdge, cardStyles.pileEdgeLast)}
      />
    ) : null}
  </>
);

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
  focusNext,
  pile,
  onOutcome,
  onHold,
}: {
  item: HomeItem;
  /** Who and what the read names, by ID. */
  directory: Directory;
  outcome: CardOutcome | undefined;
  /** Departure stage: body stays open during `striking`, settles in `done`, collapses in `leaving`. */
  stage?: DepartStage | undefined;
  /** Its row was just picked: a ring for a moment. */
  flash: boolean;
  /** True when the person already keeps 20 "Don't show me" topics. */
  muteFull?: boolean;
  /** A mail's reply: what was prepared, and what the person did to it. */
  reply?: MailReply | undefined;
  disclosure?: Disclosure;
  /** Where focus goes once the card left, when another takes its place. */
  focusNext?: RefObject<HTMLElement | null> | undefined;
  /** How many more wait under it: the edges of two at most show. */
  pile?: number;
  /** It left what waits (or came back, `undefined`), saying `said`. */
  onOutcome: (
    item: HomeItem,
    outcome: CardOutcome | undefined,
    said: string
  ) => Promise<void>;
  /** Pauses or resumes the 15 s hold timer while the done card is hovered or focused. */
  onHold?: (id: string, held: boolean) => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const titleId = useId();
  const resultId = useId();
  const cardRef = useRef<HTMLElement>(null);
  const heading = useRef<HTMLSpanElement>(null);
  const pendingFocus = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [refused, setRefused] = useState<string>();
  const [closed, setClosed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const { id: itemId, title } = item;
  // Beat 1 (`striking`): the left row strikes first while the card holds briefly.
  // Beat 2 (`done` / `leaving`): the card settles into its done form with Undo.
  const shownOutcome = stage === "striking" ? undefined : outcome;
  const open = shownOutcome === undefined;
  const done = stage === "done";
  const leaving = stage === "leaving";
  const effectiveBusy = busy || stage === "striking";
  const byPointer = useCardInteraction(
    cardRef,
    itemId,
    done,
    hovered || busy || problem !== undefined,
    onHold
  );
  /** Gives `work` to core, then `after` with its answer; refused, says why, and gives the code back. */
  const attempt = async <T,>(
    work: (session: Session) => Promise<T>,
    after: (value: T) => Promise<void>
  ): Promise<string | undefined> => {
    const keepFocus =
      !byPointer.current &&
      cardRef.current?.contains(document.activeElement) === true;
    setBusy(true);
    setProblem(undefined);
    setRefused(undefined);
    const given = await give(core, work);
    if (given.went) {
      pendingFocus.current = keepFocus;
      await after(given.value);
    } else {
      setProblem(given.reason);
      setRefused(given.code);
      setClosed(given.closed);
    }
    setBusy(false);
    return given.went ? undefined : given.code;
  };
  // Keyboard or screen-reader activation whose button left with the body
  // keeps focus on the card heading once the card settles (or reopens on
  // Undo), or goes on to what took its place (`focusNext`).
  useEffect(() => {
    if (!pendingFocus.current || stage === "striking") {
      return;
    }
    pendingFocus.current = false;
    // When the mail bar itself disappears, Home focuses the next item.
    const next = stage === undefined ? heading : (focusNext ?? heading);
    next.current?.focus();
  }, [stage, focusNext]);
  /** Sets the card aside as core keeps it. */
  const setAside = async (state: HomeItemStateEntry) => {
    await onOutcome(
      item,
      { kind: "setAside", state },
      state.status === "dismissed"
        ? t`Marked done: ${title}`
        : t`Put off until later: ${title}`
    );
  };
  const doneAction = doneCall(item);
  const question = useMailQuestion(item, reply);
  const tools = (
    <CardTools
      busy={effectiveBusy}
      item={item}
      question={question}
      onDone={
        doneAction === undefined
          ? undefined
          : () => {
              void attempt(doneAction, setAside);
            }
      }
      onSnooze={(until) => {
        void attempt(
          async (session) =>
            await session.waiting.snooze({
              itemId,
              snoozeUntil: until.toISOString(),
            }),
          setAside
        );
      }}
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
        await onOutcome(
          item,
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
        await onOutcome(
          item,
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
        await onOutcome(item, undefined, t`Back on Home: ${title}`);
      }
    );
  };
  // Back among what waits (Bring back, or a reminder come due): what was
  // refused while it was away no longer stands.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    setProblem(undefined);
    setRefused(undefined);
    setClosed(false);
    if (open) {
      setHovered(false);
    }
  }
  if (disclosure !== undefined && isMail(item) && reply !== undefined) {
    return (
      <DraftRow disclosure={disclosure} item={item} ref={cardRef} reply={reply}>
        <HomeMailBody
          act={act}
          bundled
          item={item}
          muteFull={muteFull}
          onMute={mute}
          reply={reply}
        />
      </DraftRow>
    );
  }
  return (
    <li
      aria-hidden={leaving ? true : undefined}
      data-home-item={itemId}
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
        <Card asChild padding="none">
          <div {...stylex.props(cardStyles.card, flash && cardStyles.flash)}>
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
                onHoverChange={(over) => {
                  setHovered(over);
                }}
                onUndo={undo}
                outcome={shownOutcome}
                problem={problem}
                resultId={resultId}
                titleId={titleId}
              />
              <CollapsibleSection open={open} style={cardStyles.under}>
                <HomeCardBody
                  act={act}
                  directory={directory}
                  item={item}
                  muteFull={muteFull}
                  onMute={mute}
                  reply={reply}
                />
              </CollapsibleSection>
            </section>
          </div>
        </Card>
        <PileEdges count={open ? pile : 0} />
      </div>
    </li>
  );
};
