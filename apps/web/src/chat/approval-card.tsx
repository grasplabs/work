import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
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
import { flushSync } from "react-dom";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { formatList } from "../format.ts";
import {
  Answers,
  DetailsPanel,
  DetailsToggle,
  EndsAt,
  nameOf,
  WarningLine,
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
  // A visit's address: whole, on a line of its own, broken anywhere it
  // must be. What follows the host is where what it sends would sit, so
  // it is never cut.
  address: { display: "block", overflowWrap: "anywhere", hyphens: "none" },
});

/** The IDs of a call's status and of why it can only be declined. */
interface CallIds {
  status: string;
  held: string;
}

/** Whether the person can still answer `call`. */
const isWaiting = (call: CardCall): boolean => call.state.is === "waiting";

/**
 * The quiet line under a call's sentence, on one line, cut with an
 * ellipsis: the value that says most of it, and when it ends unanswered;
 * none when it has neither. A visit says its addresses instead, each whole
 * on a line of its own, the one row of more than two lines.
 */
const Meta = ({ call }: { call: CardCall }) => {
  const telling =
    call.summary === undefined || call.addresses !== undefined
      ? undefined
      : tellingOf(call.summary, formatList);
  return (
    <>
      {call.addresses === undefined ? null : (
        <ItemDescription>
          {call.addresses.map((address, index) => (
            // By place: an address may stand twice.
            <span key={index} {...stylex.props(styles.address)}>
              {address}
            </span>
          ))}
        </ItemDescription>
      )}
      {telling === undefined && call.endsAt === undefined ? null : (
        <ItemDescription>
          <span {...stylex.props(styles.line)}>
            {telling === undefined ? null : (
              <span {...stylex.props(styles.value)}>{telling}</span>
            )}
            {telling !== undefined && call.endsAt !== undefined ? " · " : null}
            {call.endsAt === undefined ? null : <EndsAt at={call.endsAt} />}
          </span>
        </ItemDescription>
      )}
    </>
  );
};

/**
 * One call as a row: its mark, its sentence and quiet line, and its
 * answers or how it stands. `ids`: the IDs of its status and of why it can
 * only be declined, which the card names. Why a decision of it didn't go
 * through can be dismissed once nothing of it can be answered.
 */
const CallRow = ({
  call,
  onDecide,
  onDismiss,
  alone,
  ids,
  pausedBy,
}: {
  call: CardCall;
  onDecide: (decisions: CallDecision[]) => void;
  onDismiss: (id: string) => void;
  alone: boolean;
  ids: CallIds;
  pausedBy: string | undefined;
}) => {
  // Open from the start: its values are what its person checks before
  // deciding, without a press first.
  const [open, setOpen] = useState(true);
  const detailsId = useId();
  const waiting = isWaiting(call);
  return (
    <Item
      size="sm"
      variant={alone ? "outline" : "default"}
      {...(alone ? { style: styles.card } : {})}
    >
      <ItemMedia align="center" style={styles.mark}>
        {/* Named: nothing else of the row says where it acts. */}
        <ProviderMark
          decorative={false}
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
                more={call.summary?.more ?? 0}
                name={nameOf(call)}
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
        {waiting && call.warning !== undefined ? (
          <WarningLine warning={call.warning} />
        ) : null}
        {waiting && call.withheld !== undefined ? (
          <ItemDescription>
            <span id={ids.held}>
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
            </span>
          </ItemDescription>
        ) : null}
        <FailureLine
          pausedBy={pausedBy}
          {...(waiting
            ? {}
            : {
                onDismiss: () => {
                  onDismiss(call.id);
                },
              })}
        >
          {call.failure}
        </FailureLine>
      </ItemContent>
      <ItemActions>
        {waiting ? (
          <Answers
            call={call}
            heldId={ids.held}
            onDecide={onDecide}
            pausedBy={pausedBy}
          />
        ) : (
          <Status id={ids.status} name={nameOf(call)} state={call.state} />
        )}
      </ItemActions>
      {open && waiting && call.exact !== undefined ? (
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
  onDismiss,
  alone,
  ids,
  pausedBy,
}: {
  call: CardCall;
  onDecide: (decisions: CallDecision[]) => void;
  onDismiss: (id: string) => void;
  alone: boolean;
  ids: CallIds;
  pausedBy: string | undefined;
}) =>
  call.draft !== undefined && isWaiting(call) ? (
    <DraftView
      alone={alone}
      call={call}
      draft={call.draft}
      onDecide={onDecide}
      pausedBy={pausedBy}
    />
  ) : (
    <CallRow
      alone={alone}
      call={call}
      ids={ids}
      onDecide={onDecide}
      onDismiss={onDismiss}
      pausedBy={pausedBy}
    />
  );

/**
 * Every call one step holds: one alone as its row or draft, two or more
 * on one card, approved all at once from its corner. `onDecide` is told
 * each answer as it is pressed; the card shows what it is then given.
 * `onDismiss` is told a call's failure the person dismissed. Two calls
 * of one sentence are named by their place too, so no two controls share
 * a name. Nothing over the rows comes or goes as a call changes, and
 * while the chat's answers pause (`pausedBy`, the line that says so, as
 * after a change that may have moved one under the pointer), none can be
 * pressed.
 */
export const ApprovalCard = ({
  calls: given,
  onDecide: decide,
  onDismiss,
  pausedBy,
}: {
  calls: readonly CardCall[];
  onDecide: (decisions: CallDecision[]) => void;
  onDismiss: (id: string) => void;
  pausedBy: string | undefined;
}) => {
  const { t } = useLingui();
  const prefix = useId();
  const idsOf = ({ id }: CardCall): CallIds => ({
    status: `${prefix}-${id}-status`,
    held: `${prefix}-${id}-held`,
  });
  // A press flips its call at once, and the button pressed goes with it:
  // focus goes to how that call stands now, then and only then, and only
  // if it was on what went (never from the box being typed in).
  const onDecide = (decisions: CallDecision[]): void => {
    const from = document.activeElement;
    flushSync(() => {
      decide(decisions);
    });
    const [first] = decisions;
    if (
      first !== undefined &&
      (from === null || from === document.body || !from.isConnected)
    ) {
      document
        .querySelector<HTMLElement>(
          `#${CSS.escape(`${prefix}-${first.id}-status`)}`
        )
        ?.focus();
    }
  };
  const total = given.length;
  const calls = given.map((call, index) => {
    const { what } = call;
    const place = index + 1;
    return given.some((other) => other !== call && other.what === what)
      ? { ...call, name: t`${what}, ${place} of ${total}` }
      : call;
  });
  const [only] = calls;
  if (calls.length === 1 && only !== undefined) {
    return (
      <Call
        alone
        call={only}
        ids={idsOf(only)}
        // Its own: what one call opened never stays open on the next.
        key={only.id}
        onDecide={onDecide}
        onDismiss={onDismiss}
        pausedBy={pausedBy}
      />
    );
  }
  const waiting = calls.filter(isWaiting);
  const count = waiting.length;
  // Approve all is for what can be approved, all of it: while one can only
  // be declined, each is approved by itself, and that row says why.
  const withheld = waiting.find((call) => call.withheld !== undefined);
  const off = withheld !== undefined || pausedBy !== undefined;
  const why = [
    withheld === undefined ? undefined : idsOf(withheld).held,
    pausedBy,
  ].filter((id) => id !== undefined);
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
        {count > 1 ? (
          <CardAction>
            <Button
              aria-describedby={why.length === 0 ? undefined : why.join(" ")}
              disabled={off}
              focusableWhenDisabled={off}
              onClick={() => {
                if (!off) {
                  onDecide(waiting.map(({ id }) => ({ id, approve: true })));
                }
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
            <Call
              alone={false}
              call={call}
              ids={idsOf(call)}
              key={call.id}
              onDecide={onDecide}
              onDismiss={onDismiss}
              pausedBy={pausedBy}
            />
          ))}
        </ItemGroup>
      </CardContent>
    </Card>
  );
};
