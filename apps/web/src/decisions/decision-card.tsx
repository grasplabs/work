import type { DecisionView } from "@grasp-os/shared/decisions";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { ClockIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { JsonFields } from "../components/json-fields.tsx";
import type { Session } from "../core/core.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { formatDateTime } from "../format.ts";
import {
  confirmAndAnswer,
  DecisionConfirmDialog,
  WithheldAskNote,
} from "./decision-confirmation.tsx";
import type { PendingConfirmation } from "./decision-confirmation.tsx";

// A decision as the person who answers it sees it, in #2503's shape for
// every approval: what is asked, where it comes from, what it is about,
// until when, and the answers core offers, or how it ended. The same card
// stands on its own page (routes/decisions.$decision.tsx), and without its
// frame in the tray of Home's. It shows what core serves, never more: once core refuses
// something because the decision changed (an ask withheld since it was
// read, GRA-1988), it reads the decision again and shows it as it is now.

const styles = stylex.create({
  card: { width: "100%", maxWidth: "36rem" },
  stack: { display: "flex", flexDirection: "column", gap: space["4"] },
  gap: { gap: space["4"] },
  // A little further off: until when belongs with the answers, not the facts.
  deadline: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    marginBlockStart: space["1"],
  },
  answers: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  push: { flexGrow: 1 },
});

/** The answers' row: what stands apart at its start, then the answers at its end. */
const Answers = ({
  extra,
  children,
}: {
  extra?: ReactNode;
  children?: ReactNode;
}) => (
  <div {...stylex.props(styles.answers)}>
    {extra}
    <span {...stylex.props(styles.push)} />
    {children}
  </div>
);

/** Why something failed, said as it appears; nothing when it didn't. */
const Failure = ({ children }: { children: string | undefined }) =>
  children === undefined ? null : (
    <Alert variant="destructive">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );

/** How a decision that is no longer open ended. */
const outcomeOf = (decision: DecisionView): string => {
  const { decided } = decision;
  // `closed` is only ever an open decision whose run has ended.
  if (decision.status === "closed") {
    return i18n._(
      msg`The workflow run that asked this has ended, so this decision has closed.`
    );
  }
  if (decision.status === "timed_out") {
    return i18n._(msg`Nobody answered in time, so this decision has closed.`);
  }
  if (decided === undefined) {
    return i18n._(msg`This decision has closed.`);
  }
  const { name } = decided.by;
  const date = formatDateTime(decided.at);
  return decision.status === "approved"
    ? i18n._(msg`Approved by ${name} on ${date}.`)
    : i18n._(msg`Declined by ${name} on ${date}.`);
};

/** Where it comes from, what it is about and until when. */
const WhatIsAsked = ({
  decision: { workflowResource, input, status, expiresAt },
  showSource,
}: {
  decision: DecisionView;
  showSource: boolean;
}) => {
  const { t } = useLingui();
  const date = formatDateTime(expiresAt);
  return (
    <>
      {showSource ? (
        <Text as="span" color="muted" size="sm">
          {workflowResource.name}
        </Text>
      ) : null}
      {input === undefined ? null : <JsonFields value={input} />}
      {status === "open" ? (
        <span {...stylex.props(styles.deadline)}>
          <Icon icon={ClockIcon} />
          <Text as="span" color="muted" size="sm">
            {t`No answer by ${date}: it closes.`}
          </Text>
        </span>
      ) : null}
    </>
  );
};

/**
 * How it ended, or why part of it isn't shown: withheld, nobody approves
 * what they can't read, so it can only be declined, and while that can't
 * be checked it takes no answer until a later read shows it.
 */
const Standing = ({ decision }: { decision: DecisionView }) => {
  if (decision.status !== "open") {
    return (
      <output>
        <Text as="span">{outcomeOf(decision)}</Text>
      </output>
    );
  }
  return decision.withheld === undefined ? null : (
    <Text color="muted">
      <WithheldAskNote withheld={decision.withheld} />
    </Text>
  );
};

/**
 * The decision, as the prototype's card: what is asked, where it comes
 * from, until when, and the answers core offers, or how it ended.
 */
export const DecisionCard = ({
  decision,
  held = false,
  level = 2,
  renderFoot,
  showSource = true,
  style,
  onAnswered,
}: {
  decision: DecisionView;
  /** Its heading's level in the page's outline: under a panel's section, 4. */
  level?: 2 | 3 | 4;
  /** Its answers wait a moment: it opened in place of one just answered. */
  held?: boolean;
  /**
   * In a card that has its own tray (Home's), whose foot these answers go
   * in, their next step first; it draws no card of its own then.
   */
  renderFoot?: (answers: ReactNode) => ReactNode;
  /** Names the workflow it comes from; off where the place around it already does. */
  showSource?: boolean;
  /** The room round what is asked, in such a card. */
  style?: StyleXStyles;
  /** Called once an answer is recorded, with how it ended: Home lets the item go. */
  onAnswered?: (said: string) => void;
}) => {
  const { t } = useLingui();
  // What the card learned of the decision since it was given it, shown
  // only over the decision it learned it of: one given anew (a fresh load
  // after a cached one) is shown as given.
  const [learned, setLearned] = useState<{
    of: DecisionView;
    view: DecisionView;
  }>();
  const current = learned?.of === decision ? learned.view : decision;
  const setCurrent = (view: DecisionView): void => {
    setLearned({ of: decision, view });
  };
  const [comment, setComment] = useState("");
  const [pending, setPending] = useState<PendingConfirmation>();
  // Where focus stays as Confirm closes, its answer buttons off while
  // the answer is on its way: the card's heading, through the outcome or
  // a refusal; a place that lets the card go moves it on from there.
  const heading = useRef<HTMLDivElement>(null);
  const { busy, failure, run } = useCoreAction();
  const open = current.status === "open";
  const [commenting, setCommenting] = useState(false);
  const off = busy || held;
  /**
   * Reads the decision again and shows it as core serves it now: after
   * core refused something of it (what is asked may have changed since the
   * card was read: its ask withheld, `decision.withheld`, or
   * `decision.conflict`), or when the person tries again. One that can't
   * be read again shows nothing of what it asks, never what the card
   * showed before, and takes no answer; the read's failure is thrown.
   */
  const readAgain = async (session: Session): Promise<void> => {
    try {
      setCurrent(await session.decisions.get(current.id));
    } catch (error) {
      const { input: _input, ...rest } = current;
      setCurrent({
        ...rest,
        description: t`What this decision asks can't be shown right now.`,
        withheld: "unchecked",
      });
      throw error;
    }
  };
  /**
   * After core refused `error`: the decision as it is now, shown with why
   * it was refused, which is thrown again.
   */
  const refusedWith = async (
    session: Session,
    error: unknown
  ): Promise<never> => {
    try {
      await readAgain(session);
    } catch {
      // Shown as unreadable; why it was refused says more.
    }
    throw error;
  };
  // Core shows the answer as it would record it, and Grasp's own dialog
  // asks the person to confirm exactly that (decision-confirmation.tsx).
  // An answer already recorded, as after a lost reply, asks nothing more.
  // Either way the card shows the decision as the review served it.
  const answer = async (approved: boolean): Promise<void> => {
    const note = comment.trim();
    const given =
      note === "" ? { approved } : { approved, payload: { comment: note } };
    const review = await run(async (session) => {
      try {
        return await session.decisions.review(current.id, given);
      } catch (error) {
        return await refusedWith(session, error);
      }
    });
    if (review !== undefined) {
      setCurrent(review.decision);
      if (review.decision.status !== "open") {
        onAnswered?.(outcomeOf(review.decision));
      }
    }
    if (review?.state === "review") {
      setPending(review);
    }
  };
  const confirm = async (confirmed: PendingConfirmation): Promise<void> => {
    setPending(undefined);
    const answered = await run(async (session) => {
      try {
        return await confirmAndAnswer(
          session,
          confirmed,
          async (confirmation) =>
            await session.decisions.answer(
              confirmed.decision.id,
              confirmed.response,
              confirmation
            )
        );
      } catch (error) {
        return await refusedWith(session, error);
      }
    });
    if (answered !== undefined) {
      setCurrent(answered);
      if (answered.status !== "open") {
        onAnswered?.(outcomeOf(answered));
      }
    }
  };
  const tryAgain = (
    <Button
      disabled={off}
      onClick={() => {
        void run(readAgain);
      }}
      size="sm"
      variant="ghost"
    >
      {t`Try again`}
    </Button>
  );
  const addComment = commenting ? null : (
    <Button
      disabled={busy}
      onClick={() => {
        setCommenting(true);
      }}
      size="sm"
      variant="ghost"
    >
      {t`Add a comment`}
    </Button>
  );
  const decline = (
    <Button
      disabled={off}
      onClick={() => {
        void answer(false);
      }}
      size="sm"
      variant="ghost"
    >
      {t({
        message: "Decline",
        context: "a workflow's decision",
      })}
    </Button>
  );
  // Nobody approves what they can't read: a withheld decision can
  // only be declined.
  const approve =
    current.withheld === "revoked" ? null : (
      <Button
        disabled={off}
        onClick={() => {
          void answer(true);
        }}
        size="sm"
        variant={renderFoot === undefined ? "outline" : "default"}
      >
        {t({
          message: "Approve",
          context: "a workflow's decision",
        })}
      </Button>
    );
  const unchecked = current.withheld === "unchecked";
  const what = (
    <>
      <WhatIsAsked decision={current} showSource={showSource} />
      {open && !unchecked && commenting ? (
        <Field name="decision-comment">
          <FieldLabel>{t`Comment (optional)`}</FieldLabel>
          <Textarea
            disabled={busy}
            maxLength={2000}
            onValueChange={setComment}
            value={comment}
          />
        </Field>
      ) : null}
      {/* Closed, why a confirmed answer wasn't taken meanwhile. */}
      <Failure>{failure}</Failure>
      <Standing decision={current} />
    </>
  );
  const answers = unchecked ? (
    tryAgain
  ) : (
    <>
      {approve}
      {decline}
      {addComment}
    </>
  );
  const title = (children: ReactNode) => (
    // Where focus lands once an answer is confirmed.
    <div
      data-item-heading
      ref={heading}
      tabIndex={-1}
      {...stylex.props(focusRingText)}
    >
      {children}
    </div>
  );
  return (
    <>
      <DecisionConfirmDialog
        afterConfirm={() => heading.current ?? undefined}
        onCancel={() => {
          setPending(undefined);
        }}
        source="person"
        onConfirm={(confirmed) => {
          void confirm(confirmed);
        }}
        pending={pending}
      />
      {renderFoot === undefined ? (
        <div {...stylex.props(styles.card)}>
          <Card asChild>
            <section>
              <CardHeader>
                {title(
                  <CardTitle level={level}>{current.description}</CardTitle>
                )}
              </CardHeader>
              <CardContent>
                <div {...stylex.props(styles.stack)}>
                  {what}
                  {open ? (
                    <Answers extra={unchecked ? tryAgain : addComment}>
                      {unchecked ? null : (
                        <>
                          {decline}
                          {approve}
                        </>
                      )}
                    </Answers>
                  ) : null}
                </div>
              </CardContent>
            </section>
          </Card>
        </div>
      ) : (
        <>
          <div {...stylex.props(style, styles.gap)}>
            {title(
              <Heading level={level} size="2xs">
                {current.description}
              </Heading>
            )}
            {what}
          </div>
          {renderFoot(open ? answers : null)}
        </>
      )}
    </>
  );
};
