import { isExpectedError } from "@grasp-os/shared/errors";
import { dismissItemSchema } from "@grasp-os/shared/waiting";
import type { HomeItemStateEntry } from "@grasp-os/shared/waiting";
import { Card } from "@grasp-os/ui/components/card";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { z } from "zod";

import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import type { Directory } from "../directory.ts";
import { useCore } from "../use-core.ts";
import { arrival, CollapsibleSection } from "./collapsible-section.tsx";
import { HomeActionBody } from "./home-action-body.tsx";
import { HomeAnswers } from "./home-answers.tsx";
import { CardHead } from "./home-card-head.tsx";
import { cardStyles } from "./home-card-styles.ts";
import { CardTools } from "./home-card-tools.tsx";
import { HomeDecisionBody } from "./home-decision-body.tsx";
import { briefStateOf } from "./home-items.ts";
import type { HomeItem } from "./home-items.ts";
import { HomeNoticeBody } from "./home-notice-body.tsx";

// A card on Home: its head (home-card-head.tsx), its body by its kind,
// and at its foot its answers and its own tools (ask in chat, remind me
// later, mark done), with why core refused what was asked at the row's
// end; pressed again, it tries again. Settled, its body folds away and its
// head says what was done, ticked: a verdict acts outside Grasp and is
// never undone here, so there is no Undo. Put off until later or marked
// done, its head says so, with Undo, which puts it back.

/** How a card left what waits, this visit. */
export type CardOutcome =
  | { kind: "settled"; said: string; at: string }
  | { kind: "setAside"; state: HomeItemStateEntry };

/** The kinds of notice of what waits a person may dismiss. */
export type DismissibleKind = z.input<typeof dismissItemSchema>["kind"];

/** What a card's body acts with. */
export interface CardAct {
  /** While something of the card's is on its way to core. */
  busy: boolean;
  closed: boolean;
  /** Why core refused what was last asked, until it is asked again. */
  problem: string | undefined;
  /** The card's own tools, after the body's answers at its foot. */
  tools: ReactNode;
  /**
   * Gives `work` (a verdict, an answer) to core. Through, the card settles,
   * saying `said`; or, `keep`, it stays, as something of it still waits.
   * Refused, it stays, saying why.
   */
  settle: (
    work: (session: Session) => Promise<unknown>,
    said: string,
    keep?: boolean
  ) => Promise<void>;
  /** Settled already where it was answered: the card settles, saying `said`. */
  settled: (said: string) => void;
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
  { went: true; value: T } | { went: false; reason: string; closed: boolean }
> => {
  try {
    return { went: true, value: await core.withSession(work) };
  } catch (error) {
    return {
      went: false,
      reason: changeFailureText(error),
      closed: isExpectedError(error) && error.code === "brain.gap_closed",
    };
  }
};

/** What setting `item` aside asks of core: its brief's own calls for a notice of the brief. */
const asideCalls = (item: HomeItem) => {
  const { subject } = item;
  if (subject.kind === "briefNotice") {
    const cardId = subject.card.id;
    return {
      snooze: async (session: Session, until: Date) =>
        briefStateOf(
          await session.home.snooze({
            cardId,
            snoozeUntil: until.toISOString(),
          })
        ),
      done: async (session: Session) =>
        briefStateOf(await session.home.dismiss({ cardId })),
      back: async (session: Session) => {
        await session.home.reopen({ cardId });
      },
    };
  }
  const itemId = item.id;
  // Only a notice of what waits is marked done: never what waits on a decision.
  const notice = dismissItemSchema.shape.kind.safeParse(subject.kind);
  return {
    snooze: async (session: Session, until: Date) =>
      await session.waiting.snooze({
        itemId,
        snoozeUntil: until.toISOString(),
      }),
    done: notice.success
      ? async (session: Session) =>
          await session.waiting.dismiss({ itemId, kind: notice.data })
      : undefined,
    back: async (session: Session) => {
      await session.waiting.reopen({ itemId });
    },
  };
};

/**
 * A card on Home. `outcome`: how it left what waits this visit, kept in
 * place; `onOutcome` hears it, as the page reads what waits again.
 */
export const HomeCard = ({
  item,
  directory,
  outcome,
  flash,
  step,
  onOutcome,
}: {
  item: HomeItem;
  /** Who and what the read names, by ID. */
  directory: Directory;
  outcome: CardOutcome | undefined;
  /** Its row was just picked: a ring for a moment. */
  flash: boolean;
  /** Its beat in the page's arrival, while it arrives. */
  step: number | undefined;
  /** It left what waits (or came back, `undefined`), saying `said`. */
  onOutcome: (
    item: HomeItem,
    outcome: CardOutcome | undefined,
    said: string
  ) => Promise<void>;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const titleId = useId();
  const resultId = useId();
  const heading = useRef<HTMLSpanElement>(null);
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState(false);
  const [problem, setProblem] = useState<string>();
  // A notice of the brief stands as its head alone until opened.
  const [folded, setFolded] = useState(
    item.subject.kind === "briefNotice" ? true : undefined
  );
  const calls = asideCalls(item);
  /** Gives `work` to core, then `after` with its answer; refused, says why. */
  const attempt = async <T,>(
    work: (session: Session) => Promise<T>,
    after: (value: T) => Promise<void>
  ): Promise<void> => {
    setBusy(true);
    setProblem(undefined);
    const given = await give(core, work);
    if (given.went) {
      await after(given.value);
      // The button pressed went with the body: focus stays on the card.
      heading.current?.focus();
    } else {
      setProblem(given.reason);
      setClosed(given.closed);
    }
    setBusy(false);
  };
  /** Sets the card aside as core keeps it. */
  const setAside = async (state: HomeItemStateEntry | undefined) => {
    if (state !== undefined) {
      const { title } = item;
      await onOutcome(
        item,
        { kind: "setAside", state },
        state.status === "dismissed"
          ? t`Marked done: ${title}`
          : t`Put off until later: ${title}`
      );
    }
  };
  const open = outcome === undefined;
  const { done } = calls;
  const tools = (
    <CardTools
      busy={busy}
      item={item}
      onDone={
        done === undefined
          ? undefined
          : () => {
              void attempt(done, setAside);
            }
      }
      onSnooze={(until) => {
        void attempt(
          async (session) => await calls.snooze(session, until),
          setAside
        );
      }}
    />
  );
  const act: CardAct = {
    closed,
    busy,
    problem,
    tools,
    settle: async (work, said, keep = false) => {
      await attempt(work, async () => {
        const at = new Date().toISOString();
        await onOutcome(
          item,
          keep ? undefined : { kind: "settled", said, at },
          said
        );
      });
    },
    settled: (said) => {
      const at = new Date().toISOString();
      void onOutcome(item, { kind: "settled", said, at }, said);
    },
  };
  const undo = () => {
    void attempt(calls.back, async () => {
      const { title } = item;
      await onOutcome(item, undefined, t`Back on Home: ${title}`);
    });
  };
  return (
    <Card asChild padding="none">
      <li
        data-home-item={item.id}
        {...stylex.props(
          cardStyles.card,
          flash && cardStyles.flash,
          stylex.defaultMarker(),
          step !== undefined && arrival.rise(step)
        )}
      >
        {/* Named by what to do while it waits; once it left, by what became of it. */}
        <section
          aria-labelledby={open ? titleId : resultId}
          {...stylex.props(cardStyles.stack)}
        >
          <CardHead
            busy={busy}
            folded={folded}
            heading={heading}
            item={item}
            onFold={() => {
              setFolded(folded !== true);
            }}
            onUndo={undo}
            outcome={outcome}
            resultId={resultId}
            titleId={titleId}
          />
          <CollapsibleSection
            open={open && folded !== true}
            style={cardStyles.under}
          >
            <div {...stylex.props(cardStyles.body)}>
              {item.body === "action" ? (
                <HomeActionBody act={act} directory={directory} item={item} />
              ) : null}
              {item.body === "decision" ? (
                <HomeDecisionBody act={act} item={item} />
              ) : null}
              {item.body === "notice" ? (
                <HomeNoticeBody act={act} item={item} />
              ) : null}
              {ownFoot.has(item.subject.kind) ? (
                <HomeAnswers act={act} answers={[]} />
              ) : null}
            </div>
          </CollapsibleSection>
        </section>
      </li>
    </Card>
  );
};
