import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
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
import { CardHead, ChatCard } from "./chat-card.tsx";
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
  // Several: what waits, and Approve all, in a line over their cards.
  several: {
    display: "grid",
    gap: space["2"],
    maxWidth: size.confirmationWidth,
  },
  over: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    minHeight: size.controlSm,
    paddingInline: space["1"],
  },
  overWords: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
  },
  calls: {
    display: "grid",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  // A value as the input holds it, never hyphenated, broken anywhere it
  // must be so a long one never runs past the card.
  value: { overflowWrap: "anywhere", hyphens: "none" },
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

/** The mark of where a call acts, named: nothing else of its card says so. */
const WhereMark = ({ call: { where } }: { call: CardCall }) => (
  <ProviderMark
    decorative={false}
    id={where.provider}
    logo={where.logo}
    name={where.name}
  />
);

/**
 * A waiting call: the mark of where it acts and its sentence at its head; under them, across
 * its whole width, its quiet words, the warning, why it can only be
 * declined, and, once Details is opened, its values and exactly what it
 * sends; Decline, Details and Approve on a row of their own at its foot.
 */
const WaitingCall = ({
  call,
  onDecide,
  ids,
  pausedBy,
  open,
  onToggle,
}: {
  call: CardCall;
  onDecide: (decisions: CallDecision[]) => void;
  ids: CallIds;
  pausedBy: string | undefined;
  open: boolean;
  onToggle: () => void;
}) => {
  const detailsId = useId();
  return (
    <>
      <CardHead mark={<WhereMark call={call} />}>{call.what}</CardHead>
      <Meta call={call} />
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
    </>
  );
};

/**
 * A call no longer waiting, as one quiet line that keeps its place: the
 * mark of where it acts, its sentence, and how it stands; and why a
 * decision of it didn't go through, which can be dismissed. `ids`: the ID
 * of its status, which the card names.
 */
const CallRow = ({
  call,
  onDismiss,
  ids,
  pausedBy,
}: {
  call: CardCall;
  onDismiss: (id: string) => void;
  ids: CallIds;
  pausedBy: string | undefined;
}) => (
  <>
    <CardHead
      end={<Status id={ids.status} name={nameOf(call)} state={call.state} />}
      mark={<WhereMark call={call} />}
    >
      {call.what}
    </CardHead>
    {call.state.is === "approved" ? (
      <Text as="p" color="muted" size="sm">
        <Trans>It runs once the rest is decided.</Trans>
      </Text>
    ) : null}
    <FailureLine
      onDismiss={() => {
        onDismiss(call.id);
      }}
      pausedBy={pausedBy}
    >
      {call.failure}
    </FailureLine>
  </>
);

/**
 * One call, on a card it keeps while it stands another way: while it
 * waits, as the thing it makes or what it does, its Details open or not
 * as the list keeps them (`open`, `onToggle`); once decided, its one line.
 */
const Call = ({
  call,
  onDecide,
  onDismiss,
  ids,
  pausedBy,
  open,
  onToggle,
}: {
  call: CardCall;
  onDecide: (decisions: CallDecision[]) => void;
  onDismiss: (id: string) => void;
  ids: CallIds;
  pausedBy: string | undefined;
  open: boolean;
  onToggle: () => void;
}) => {
  const waiting = isWaiting(call);
  let shown = (
    <CallRow call={call} ids={ids} onDismiss={onDismiss} pausedBy={pausedBy} />
  );
  if (waiting) {
    shown =
      call.draft === undefined ? (
        <WaitingCall
          call={call}
          ids={ids}
          onDecide={onDecide}
          onToggle={onToggle}
          open={open}
          pausedBy={pausedBy}
        />
      ) : (
        <DraftView
          call={call}
          draft={call.draft}
          onDecide={onDecide}
          onToggle={onToggle}
          open={open}
          pausedBy={pausedBy}
        />
      );
  }
  const failed = call.failure === undefined ? "" : "failed";
  return (
    <ChatCard
      narrow
      row={!waiting}
      shows={`${call.state.is} ${open ? "open" : ""} ${failed}`}
    >
      {shown}
    </ChatCard>
  );
};

/**
 * Every call one step holds, each on its own card; two or more under a
 * line that says how many wait, and approves them all at once. `onDecide` is told
 * each answer as it is pressed; the card shows what it is then given.
 * `onDismiss` is told a call's failure the person dismissed. Two calls
 * of one sentence are named by their place too, so no two controls share
 * a name. Nothing over the cards comes or goes as a call changes, and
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
    <div {...stylex.props(styles.several)}>
      <div {...stylex.props(styles.over)}>
        <p {...stylex.props(styles.overWords)}>{title}</p>
        {count > 1 ? (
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
          >
            {t`Approve all`}
          </Button>
        ) : null}
      </div>
      <ul {...stylex.props(styles.calls)}>
        {calls.map((call) => (
          <li key={call.id}>
            <Call
              call={call}
              ids={idsOf(call)}
              {...detailsOf(call)}
              onDecide={onDecide}
              onDismiss={onDismiss}
              pausedBy={pausedBy}
            />
          </li>
        ))}
      </ul>
    </div>
  );
};
