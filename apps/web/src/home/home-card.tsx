import { isExpectedError } from "@grasp-os/shared/errors";
import type {
  dismissItemSchema,
  HomeItemStateEntry,
} from "@grasp-os/shared/waiting";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import { Text } from "@grasp-os/ui/components/text";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useRef, useState } from "react";
import type { z } from "zod";

import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";
import type { Directory } from "../directory.ts";
import { formatDateTime } from "../format.ts";
import { useCore } from "../use-core.ts";
import { arrival, CollapsibleSection } from "./collapsible-section.tsx";
import { CompletionCheckmark } from "./completion-checkmark.tsx";
import { CardBody, CardFailure, CardMeta } from "./home-card-parts.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { HomeItem } from "./home-items.ts";
import { LaterMenu } from "./home-later-menu.tsx";
import { HomeSourceBadge } from "./home-source-badge.tsx";

// A card on Home: its head (where it comes from, what to do, when it came
// in, and Later), its body by its kind and, when core refused what was
// asked, why, with Retry (home-card-parts.tsx). Settled, its body folds
// away and its head says what was done, ticked: a verdict acts outside
// Grasp and is never undone here, so there is no Undo. Put off until later
// or dismissed, its head says so, with Undo, which puts it back.

/** How a card left what waits, this visit. */
export type CardOutcome =
  | { kind: "settled"; said: string }
  | { kind: "setAside"; state: HomeItemStateEntry };

/** The kinds of notice a person may dismiss. */
export type DismissibleKind = z.input<typeof dismissItemSchema>["kind"];

/** What a card's body acts with. */
export interface CardAct {
  /** While something of the card's is on its way to core. */
  busy: boolean;
  closed: boolean;
  /**
   * Gives `work` (a verdict, an answer) to core. Through, the card settles,
   * saying `said`; or, `keep`, it stays, as something of it still waits.
   * Refused, it stays, saying why, with Retry.
   */
  settle: (
    work: (session: Session) => Promise<unknown>,
    said: string,
    keep?: boolean
  ) => Promise<void>;
  /** Settled already where it was answered: the card settles, saying `said`. */
  settled: (said: string) => void;
  /** Dismisses the notice, of `kind`, for the person alone. */
  dismiss: (kind: DismissibleKind) => void;
}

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
  const heading = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{
    reason: string;
    closed: boolean;
    retry: () => void;
  }>();
  const { title } = item;
  /** What the head says of the card once it left what waits. */
  const resultOf = (left: CardOutcome): string => {
    if (left.kind === "settled") {
      return left.said;
    }
    const { state } = left;
    if (state.status === "dismissed") {
      return t`Dismissed: ${title}`;
    }
    const when = formatDateTime(state.snoozeUntil);
    return t`Snoozed until ${when}: ${title}`;
  };
  /** Gives `work` to core, then `after` with its answer; refused, says why, with Retry. */
  const attempt = async <T,>(
    work: (session: Session) => Promise<T>,
    after: (value: T) => Promise<void>
  ): Promise<void> => {
    setBusy(true);
    setFailure(undefined);
    const given = await give(core, work);
    if (given.went) {
      await after(given.value);
      // The button pressed went with the body: focus stays on the card.
      heading.current?.focus();
    } else {
      setFailure({
        reason: given.reason,
        closed: given.closed,
        retry: () => {
          void attempt(work, after);
        },
      });
    }
    setBusy(false);
  };
  /** Sets the card aside as core keeps it, saying `said`. */
  const setAside = async (state: HomeItemStateEntry): Promise<void> => {
    const aside: CardOutcome = { kind: "setAside", state };
    await onOutcome(item, aside, resultOf(aside));
  };
  const act: CardAct = {
    busy,
    closed: failure?.closed === true,
    settle: async (work, said, keep = false) => {
      await attempt(work, async () => {
        await onOutcome(
          item,
          keep ? undefined : { kind: "settled", said },
          said
        );
      });
    },
    settled: (said) => {
      void onOutcome(item, { kind: "settled", said }, said);
    },
    dismiss: (kind) => {
      void attempt(
        async (session) =>
          await session.waiting.dismiss({ itemId: item.id, kind }),
        setAside
      );
    },
  };
  const snooze = (until: Date) => {
    void attempt(
      async (session) =>
        await session.waiting.snooze({
          itemId: item.id,
          snoozeUntil: until.toISOString(),
        }),
      setAside
    );
  };
  const undo = () => {
    void attempt(
      async (session) => {
        await session.waiting.reopen({ itemId: item.id });
      },
      async () => {
        await onOutcome(item, undefined, t`Back on Home: ${title}`);
      }
    );
  };
  const open = outcome === undefined;
  const settled = outcome?.kind === "settled";
  return (
    <Card asChild padding="none">
      <li
        data-home-item={item.id}
        {...stylex.props(
          cardStyles.card,
          flash && cardStyles.flash,
          step !== undefined && arrival.rise(step)
        )}
      >
        {/* Named by what to do while it waits; once it left, by what became of it. */}
        <section
          aria-labelledby={open ? titleId : resultId}
          {...stylex.props(cardStyles.stack)}
        >
          <div {...stylex.props(cardStyles.head, !open && cardStyles.headDone)}>
            <span
              key={settled ? "done" : "open"}
              {...stylex.props(cardStyles.mark)}
            >
              {settled ? (
                <CompletionCheckmark scale="md" />
              ) : (
                <HomeSourceBadge source={item.source} />
              )}
            </span>
            <div {...stylex.props(cardStyles.heading)}>
              <div
                id={titleId}
                ref={heading}
                tabIndex={-1}
                {...stylex.props(focusRingText)}
              >
                <Text as="span" color={open ? "default" : "muted"} size="lg">
                  <span
                    {...stylex.props(
                      cardStyles.title,
                      settled && cardStyles.struck
                    )}
                  >
                    {title}
                  </span>
                </Text>
              </div>
              <CardMeta
                item={item}
                result={outcome === undefined ? undefined : resultOf(outcome)}
                resultId={resultId}
              />
            </div>
            <span {...stylex.props(cardStyles.end)}>
              {open && item.snoozable ? (
                <LaterMenu busy={busy} onSnooze={snooze} />
              ) : null}
              {/* Only what was put off or dismissed is undone: a verdict acted already. */}
              {outcome?.kind === "setAside" ? (
                <Button
                  disabled={busy}
                  onClick={undo}
                  size="sm"
                  variant="ghost"
                >
                  {t({
                    message: "Undo",
                    context: "puts a card set aside back on Home",
                  })}
                </Button>
              ) : null}
            </span>
          </div>
          <CollapsibleSection open={open} style={cardStyles.under}>
            <CardBody act={act} directory={directory} item={item} />
          </CollapsibleSection>
          {failure === undefined ? null : (
            <CardFailure
              busy={busy}
              onRetry={
                item.subject.kind === "openQuestion" ? undefined : failure.retry
              }
              reason={failure.reason}
            />
          )}
        </section>
      </li>
    </Card>
  );
};
