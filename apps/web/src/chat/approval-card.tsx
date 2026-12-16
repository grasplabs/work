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
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { size } from "@grasp-os/ui/lib/tokens.stylex";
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
  HeldFrame,
  HeldHead,
  nameOf,
  PaidLine,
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
// agents ask, each waiting call stands in the conversation in one shell
// with a call that makes an email, an event or a task (draft-card.tsx,
// which shows that thing instead): the mark of where it acts and one
// sentence of what it does at its head; under them, each across the whole
// width, the value that says most of it, the warning, and, one press on
// Details away, its values and exactly what it sends; Decline, Details
// and Approve on a row of their own at its foot. The one coloured line is the
// warning that the chat read what it should be checked against. Two or
// more waiting are approved at once from the card's corner. A decided
// call keeps its place, as one quiet row with how it stands, so no press
// lands on another.

const styles = stylex.create({
  card: { maxWidth: size.confirmationWidth, width: "100%" },
  // A value as the input holds it, never hyphenated, broken anywhere it
  // must be so a long one never runs past the card.
  value: { overflowWrap: "anywhere", hyphens: "none" },
  // On a phone, where the status goes under the words, the mark stands by
  // the sentence's first line, not in the middle of the words.
  mark: {
    alignSelf: { default: null, "@media (width < 40rem)": "flex-start" },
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
 * The quiet words under a call's sentence: the value that says most of
 * it, and when it ends unanswered, wrapping as far as they need, never
 * cut; none when it has neither. A visit says its addresses instead,
 * each whole on a line of its own.
 */
const Meta = ({ call }: { call: CardCall }) => {
  const telling =
    call.summary === undefined || call.addresses !== undefined
      ? undefined
      : tellingOf(call.summary, formatList);
  return (
    <>
      {call.addresses === undefined ? null : (
        <Text as="div" color="muted" size="sm">
          {call.addresses.map((address, index) => (
            // By place: an address may stand twice.
            <span key={index} {...stylex.props(styles.address)}>
              {address}
            </span>
          ))}
        </Text>
      )}
      {telling === undefined && call.endsAt === undefined ? null : (
        <Text as="p" color="muted" size="sm">
          {telling === undefined ? null : (
            <span {...stylex.props(styles.value)}>{telling}</span>
          )}
          {telling !== undefined && call.endsAt !== undefined ? " · " : null}
          {call.endsAt === undefined ? null : <EndsAt at={call.endsAt} />}
        </Text>
      )}
    </>
  );
};

/**
 * A waiting call, in the shell a draft stands in too (`HeldFrame`): the
 * mark of where it acts and its sentence at its head; under them, across
 * its whole width, its quiet words, the warning, why it can only be
 * declined, and, once Details is opened, its values and exactly what it
 * sends; Decline, Details and Approve on a row of their own at its foot.
 */
const WaitingCall = ({
  call,
  onDecide,
  alone,
  ids,
  pausedBy,
  open,
  onToggle,
}: {
  call: CardCall;
  onDecide: (decisions: CallDecision[]) => void;
  alone: boolean;
  ids: CallIds;
  pausedBy: string | undefined;
  open: boolean;
  onToggle: () => void;
}) => {
  const detailsId = useId();
  return (
    <HeldFrame
      alone={alone}
      foot={
        <Answers
          call={call}
          details={
            call.exact === undefined ? null : (
              <DetailsToggle
                controls={detailsId}
                more={call.summary?.more ?? 0}
                name={nameOf(call)}
                onToggle={onToggle}
                open={open}
              />
            )
          }
          heldId={ids.held}
          onDecide={onDecide}
          pausedBy={pausedBy}
        />
      }
      head={
        <HeldHead
          mark={
            // Named: nothing else of it says where it acts.
            <ProviderMark
              decorative={false}
              id={call.where.provider}
              logo={call.where.logo}
              name={call.where.name}
            />
          }
        >
          {call.what}
        </HeldHead>
      }
    >
      <Meta call={call} />
      {call.paid === true ? <PaidLine /> : null}
      {call.warning === undefined ? null : (
        <WarningLine warning={call.warning} />
      )}
      {call.withheld === undefined ? null : (
        <Text as="p" color="muted" id={ids.held} size="sm">
          {call.withheld === "revoked" ? (
            <Trans>Its details are withheld, so it can only be declined.</Trans>
          ) : (
            <Trans>
              Its details can&apos;t be shown right now, so it can only be
              declined.
            </Trans>
          )}
        </Text>
      )}
      <FailureLine>{call.failure}</FailureLine>
      {open && call.exact !== undefined ? (
        <DetailsPanel call={call} id={detailsId} values />
      ) : null}
    </HeldFrame>
  );
};

/**
 * A call no longer waiting, as one quiet row that keeps its place: the
 * mark of where it acts, its sentence, and how it stands; and why a
 * decision of it didn't go through, which can be dismissed. `ids`: the ID
 * of its status, which the card names.
 */
const CallRow = ({
  call,
  onDismiss,
  alone,
  ids,
  pausedBy,
}: {
  call: CardCall;
  onDismiss: (id: string) => void;
  alone: boolean;
  ids: CallIds;
  pausedBy: string | undefined;
}) => (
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
      <ItemTitle>{call.what}</ItemTitle>
      {call.state.is === "approved" ? (
        <ItemDescription>
          <Trans>It runs once the rest is decided.</Trans>
        </ItemDescription>
      ) : null}
      <FailureLine
        onDismiss={() => {
          onDismiss(call.id);
        }}
        pausedBy={pausedBy}
      >
        {call.failure}
      </FailureLine>
    </ItemContent>
    <ItemActions>
      <Status id={ids.status} name={nameOf(call)} state={call.state} />
    </ItemActions>
  </Item>
);

/**
 * One call: while it waits, as the thing it makes or in the shell a draft
 * stands in, its Details open or not as the card keeps them (`open`,
 * `onToggle`); once decided, as its row.
 */
const Call = ({
  call,
  onDecide,
  onDismiss,
  alone,
  ids,
  pausedBy,
  open,
  onToggle,
}: {
  call: CardCall;
  onDecide: (decisions: CallDecision[]) => void;
  onDismiss: (id: string) => void;
  alone: boolean;
  ids: CallIds;
  pausedBy: string | undefined;
  open: boolean;
  onToggle: () => void;
}) => {
  if (!isWaiting(call)) {
    return (
      <CallRow
        alone={alone}
        call={call}
        ids={ids}
        onDismiss={onDismiss}
        pausedBy={pausedBy}
      />
    );
  }
  return call.draft === undefined ? (
    <WaitingCall
      alone={alone}
      call={call}
      ids={ids}
      onDecide={onDecide}
      onToggle={onToggle}
      open={open}
      pausedBy={pausedBy}
    />
  ) : (
    <DraftView
      alone={alone}
      call={call}
      draft={call.draft}
      onDecide={onDecide}
      onToggle={onToggle}
      open={open}
      pausedBy={pausedBy}
    />
  );
};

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
  // Which calls have their Details open, by ID: kept by the card, so they
  // stay as they are while it gains or loses a call (one alone, or one of
  // several, is drawn in another place). Each starts closed, and a call
  // that left the card is forgotten as it is drawn without it, so one
  // that comes later under its ID starts closed too.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const here = new Set(given.map(({ id }) => id));
  let open = opened;
  if ([...opened].some((id) => !here.has(id))) {
    open = new Set([...opened].filter((id) => here.has(id)));
    setOpened(open);
  }
  const detailsOf = ({ id }: CardCall) => ({
    open: open.has(id),
    onToggle: () => {
      setOpened((was) => {
        const next = new Set(was);
        if (!next.delete(id)) {
          next.add(id);
        }
        return next;
      });
    },
  });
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
        // Its own: what one call's parts keep for themselves (a value
        // shown whole, its controls' IDs) never carries to the next.
        key={only.id}
        {...detailsOf(only)}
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
              {...detailsOf(call)}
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
