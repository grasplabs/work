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
import { size } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ReactNode } from "react";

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
import { WithheldInput } from "./held-writes.tsx";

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
  value: { overflowWrap: "anywhere", hyphens: "none" },
});

/** Whether the person can still answer `call`. */
const isWaiting = (call: CardCall): boolean => call.state.is === "waiting";

/**
 * The quiet line under a call's sentence: where it acts, the value that
 * says most, when it ends, and what opens its Details (`details`).
 */
const Meta = ({
  call,
  waiting,
  details,
}: {
  call: CardCall;
  waiting: boolean;
  details: ReactNode;
}) => {
  let telling =
    call.summary === undefined
      ? undefined
      : tellingOf(call.summary, formatList);
  if (call.addresses !== undefined) {
    telling = formatList(call.addresses);
  }
  const parts: { key: string; part: ReactNode }[] = [
    { key: "where", part: call.where.name },
  ];
  if (telling !== undefined) {
    parts.push({
      key: "telling",
      part: <span {...stylex.props(styles.value)}>{telling}</span>,
    });
  }
  if (waiting && call.endsAt !== undefined) {
    parts.push({ key: "ends", part: <EndsAt at={call.endsAt} /> });
  }
  return (
    <ItemDescription>
      {parts.map(({ key, part }, index) => (
        <span key={key}>
          {index === 0 ? null : " · "}
          {part}
        </span>
      ))}
      {details === null ? null : <> · {details}</>}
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
      <ItemMedia>
        <ProviderMark
          id={call.where.provider}
          logo={call.where.logo}
          name={call.where.name}
        />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{call.what}</ItemTitle>
        {waiting ? (
          <Meta
            call={call}
            details={
              call.exact === undefined ? null : (
                <DetailsToggle
                  controls={detailsId}
                  inline
                  name={call.what}
                  onToggle={() => {
                    setOpen(!open);
                  }}
                  open={open}
                />
              )
            }
            waiting={waiting}
          />
        ) : null}
        {call.state.is === "approved" ? (
          <ItemDescription>
            <Trans>It runs once the rest is decided.</Trans>
          </ItemDescription>
        ) : null}
        {waiting && call.private ? <PrivateLine /> : null}
        {waiting && call.withheld !== undefined ? (
          <WithheldInput withheld={call.withheld} />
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
