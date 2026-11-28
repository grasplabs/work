import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { formatList } from "../format.ts";
import {
  Answers,
  DetailsPanel,
  DetailsToggle,
  EndsAt,
  PrivateLine,
  Status,
} from "./approval-parts.tsx";
import type { CallDecision, CardCall } from "./approval-parts.tsx";
import { DraftView } from "./draft-card.tsx";
import { FailureLine } from "./failure-line.tsx";
import { tellingOf } from "./held-summary.ts";

// The card a person sees when the chat's agent wants to do things that
// need their OK: every call one step of its code holds, together (core's
// held-steps.ts), or the writes to Apps the chat holds. As the reference
// agents ask, each call is one row in the conversation: the mark of where
// it acts, one sentence of what it does, at most one quiet line with the
// value that says most of it, and Decline and Approve; a call that makes
// an email, an event or a task shows as that thing instead (draft-card.tsx).
// What it sends, value by value and exactly, is one press away, closed.
// The one coloured line is the warning that the chat read private
// information this could pass on. Two or more waiting are approved at
// once from the card's corner. A decided call keeps its place, as one
// quiet line with how it stands, so no press lands on another.

const styles = stylex.create({
  card: { maxWidth: size.confirmationWidth, width: "100%" },
  // A value as the input holds it, never hyphenated.
  value: { hyphens: "none" },
  // The sentence and the chevron that opens Details, side by side: the
  // chevron never stands on a line of its own.
  title: { display: "flex", alignItems: "center", gap: space["1"] },
  // On a phone, where the answers go under the words, the mark stands by
  // the sentence's first line, not in the middle of the words.
  mark: {
    alignSelf: { default: null, "@media (width < 40rem)": "flex-start" },
  },
  // The quiet line: one line, cut with an ellipsis at the row's edge.
  line: {
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

/** Whether the person can still answer `call`. */
const isWaiting = (call: CardCall): boolean => call.state.is === "waiting";

/**
 * The quiet line under a call's sentence, on one line, cut with an
 * ellipsis: the value that says most of it, and when it ends unanswered;
 * none when it has neither.
 */
const Meta = ({ call }: { call: CardCall }) => {
  let telling =
    call.summary === undefined
      ? undefined
      : tellingOf(call.summary, formatList);
  if (call.addresses !== undefined) {
    telling = formatList(call.addresses);
  }
  if (telling === undefined && call.endsAt === undefined) {
    return null;
  }
  return (
    <ItemDescription>
      <span {...stylex.props(styles.line)}>
        {telling === undefined ? null : (
          <span {...stylex.props(styles.value)}>{telling}</span>
        )}
        {telling !== undefined && call.endsAt !== undefined ? " · " : null}
        {call.endsAt === undefined ? null : <EndsAt at={call.endsAt} />}
      </span>
    </ItemDescription>
  );
};

/** One call as a row: its mark, its sentence and quiet line, and its answers or how it stands. */
const CallRow = ({
  call,
  onDecide,
  alone,
}: {
  call: CardCall;
  onDecide: (decisions: CallDecision[]) => void;
  alone: boolean;
}) => {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const waiting = isWaiting(call);
  const reason = call.state.is === "waiting" ? call.state.reason : undefined;
  return (
    <Item
      size="sm"
      variant={alone ? "outline" : "default"}
      {...(alone ? { style: styles.card } : {})}
    >
      <ItemMedia align="center" style={styles.mark}>
        <ProviderMark
          id={call.where.provider}
          logo={call.where.logo}
          name={call.where.name}
        />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          <span {...stylex.props(styles.title)}>
            <span>{call.what}</span>
            {waiting && call.exact !== undefined ? (
              <DetailsToggle
                controls={detailsId}
                inline
                name={call.what}
                onToggle={() => {
                  setOpen(!open);
                }}
                open={open}
              />
            ) : null}
          </span>
        </ItemTitle>
        {waiting ? <Meta call={call} /> : null}
        {call.state.is === "approved" ? (
          <ItemDescription>
            <Trans>It runs once the rest is decided.</Trans>
          </ItemDescription>
        ) : null}
        {waiting && call.private ? <PrivateLine /> : null}
        {waiting && call.withheld !== undefined ? (
          <ItemDescription>
            {call.withheld === "revoked" ? (
              <Trans>
                Its details are withheld, so it can only be declined.
              </Trans>
            ) : (
              <Trans>
                Its details can&apos;t be shown right now, so it can only be
                declined.
              </Trans>
            )}
          </ItemDescription>
        ) : null}
        <FailureLine>{reason}</FailureLine>
      </ItemContent>
      <ItemActions>
        {waiting ? (
          <Answers call={call} onDecide={onDecide} />
        ) : (
          <Status name={call.what} state={call.state} />
        )}
      </ItemActions>
      {open && waiting ? (
        <ItemFooter>
          <DetailsPanel call={call} id={detailsId} values />
        </ItemFooter>
      ) : null}
    </Item>
  );
};

/** One call: as the thing it makes while it waits, else as its row. */
const Call = ({
  call,
  onDecide,
  alone,
}: {
  call: CardCall;
  onDecide: (decisions: CallDecision[]) => void;
  alone: boolean;
}) =>
  call.draft !== undefined && isWaiting(call) ? (
    <DraftView
      alone={alone}
      call={call}
      draft={call.draft}
      onDecide={onDecide}
    />
  ) : (
    <CallRow alone={alone} call={call} onDecide={onDecide} />
  );

/**
 * Every call one step holds: one alone as its row or draft, two or more
 * on one card, approved all at once from its corner. `onDecide` is told
 * each answer as it is pressed; the card shows what it is then given.
 */
export const ApprovalCard = ({
  calls,
  onDecide,
}: {
  calls: readonly CardCall[];
  onDecide: (decisions: CallDecision[]) => void;
}) => {
  const { t } = useLingui();
  const heldId = useId();
  const [only] = calls;
  if (calls.length === 1 && only !== undefined) {
    return <Call alone call={only} onDecide={onDecide} />;
  }
  const waiting = calls.filter(isWaiting);
  const count = waiting.length;
  // Approve all is for what can be approved, all of it: while one can only
  // be declined, each is approved by itself.
  const someWithheld = waiting.some(({ withheld }) => withheld !== undefined);
  let title = t`Asked for your OK`;
  if (count === 1) {
    title = t`Waiting for your OK`;
  } else if (count > 1) {
    title = t`${count} things wait for your OK`;
  }
  return (
    <Card size="sm" style={styles.card}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {someWithheld ? (
          <CardDescription>
            <span id={heldId}>
              <Trans>One of these can only be declined.</Trans>
            </span>
          </CardDescription>
        ) : null}
        {count > 1 ? (
          <CardAction>
            <Button
              aria-describedby={someWithheld ? heldId : undefined}
              disabled={someWithheld}
              focusableWhenDisabled={someWithheld}
              onClick={() => {
                onDecide(waiting.map(({ id }) => ({ id, approve: true })));
              }}
              size="sm"
              variant="success"
            >
              {t`Approve all`}
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent flush>
        <ItemGroup separated>
          {calls.map((call) => (
            <Call alone={false} call={call} key={call.id} onDecide={onDecide} />
          ))}
        </ItemGroup>
      </CardContent>
    </Card>
  );
};
