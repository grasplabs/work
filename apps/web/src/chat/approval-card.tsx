import type { HeldEdits } from "@grasp-os/shared/held-edits";
import { editedInput } from "@grasp-os/shared/held-edits";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
} from "@grasp-os/ui/components/collapsible";
import { Text } from "@grasp-os/ui/components/text";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";

import { Status, WarningLine } from "./approval-parts.tsx";
import type { CallDecision, CardCall } from "./approval-parts.tsx";
import { CallBody, copyOf } from "./call-body.tsx";
import { ApproveButton, CallFoot } from "./call-foot.tsx";
import { CallHead } from "./call-head.tsx";
import { CardShell } from "./chat-card.tsx";
import { FailureLine } from "./failure-line.tsx";
import { keyOfPlace } from "./held-text.tsx";
import type { Editing, Place } from "./held-text.tsx";

// The card a person sees when the chat's agent wants to do things that
// need their OK: every call one step of its code holds, together (core's
// held-steps.ts), or the writes to Apps the chat holds. Each stands in
// the conversation as one round line: the mark of the product it acts in,
// who or what it is about, and the press that carries it out. The line
// opens on the thing itself (call-body.tsx), whose words its person may
// change where they stand, copy, decline, or read exactly as they are
// sent; one alone comes open, several come closed, and one that needs a
// look (a warning, a visit's address) always comes open and is approved
// only from there. Decided, the same line says how it stands and still
// opens on what was sent: nothing moves but the card's own height.

const styles = stylex.create({
  // Several: what waits, and Approve all, in a line over their cards.
  several: {
    display: "grid",
    gap: space["2"],
    maxWidth: size.confirmationWidth,
  },
  grouped: {
    overflow: "hidden",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    backgroundColor: colors.card,
    boxShadow: "none",
  },
  over: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    minHeight: size.controlSm,
    paddingInlineStart: space["3"],
    paddingInlineEnd: space["2"],
  },
  overWords: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
  },
  calls: {
    display: "grid",
    gap: 0,
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  row: {
    minWidth: 0,
    borderBlockStartWidth: 1,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  loneRow: { borderBlockStartWidth: 0 },
  // What a card says however it stands, open or closed.
  said: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    paddingInline: space["4"],
    paddingBlock: space["3"],
  },
  // What it opens on, laid out by its own width.
  body: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["3"],
    minWidth: 0,
    paddingInline: space["4"],
    paddingBlockStart: space["1"],
    paddingBlockEnd: space["4"],
    containerType: "inline-size",
  },
});

/** The IDs of a call's status and of why it can only be declined. */
interface CallIds {
  status: string;
  held: string;
  edit: string;
}

/** Whether the person can still answer `call`. */
const isWaiting = (call: CardCall): boolean => call.state.is === "waiting";

/** Whether `call` is answered only once its card is open on what to look at. */
const needsLook = (call: CardCall): boolean =>
  call.warning !== undefined ||
  call.withheld !== undefined ||
  call.addresses !== undefined;

/** How the person has one call's card: kept by the list, by the call's ID. */
interface Look {
  /** Whether it was the only one as it came: then it comes open. */
  alone: boolean;
  /** Opened or closed by a press, while it waited or since it was decided. */
  pressed?: { waiting: boolean; open: boolean };
  /** Whether its Details are open. */
  details: boolean;
  /** The texts they changed, by where the input holds each (`keyOfPlace`). */
  edits: ReadonlyMap<string, { place: Place; text: string }>;
}

/** Whether `call`'s card is open: as pressed, else as it comes. */
const isOpen = (call: CardCall, { alone, pressed }: Look): boolean => {
  const waiting = isWaiting(call);
  return pressed?.waiting === waiting
    ? pressed.open
    : waiting && (alone || needsLook(call) || call.failure !== undefined);
};

/** The texts the person changed in `look`, as an approval sends them. */
const editsOf = ({ edits }: Look): HeldEdits | undefined =>
  edits.size === 0
    ? undefined
    : [...edits.values()].map(({ place, text }) => ({
        path: [...place],
        text,
      }));

/** The person's yes to `call`, with what they changed in it. */
const approvalOf = (call: CardCall, look: Look): CallDecision => {
  const edits = editsOf(look);
  return {
    id: call.id,
    approve: true,
    ...(edits === undefined ? {} : { edits }),
  };
};

/** Exactly what `call` sends with what its person changed in it. */
const exactOf = (call: CardCall, look: Look): string | undefined => {
  const edits = editsOf(look);
  return call.exact === undefined || edits === undefined
    ? call.exact
    : (editedInput(call.exact, edits) ?? call.exact);
};

/** The places of a call's texts its person may change, the one Edit goes to first. */
const placesOf = ({ draft, editable, summary }: CardCall): Place[] => {
  if (editable !== true) {
    return [];
  }
  const rows = (summary?.rows ?? []).flatMap(({ place, value }) =>
    place !== undefined && value.kind === "text"
      ? [{ place, length: value.text.length }]
      : []
  );
  const { body, notes, title, subject, location } = draft?.places ?? {};
  return [
    ...[body, notes, title, subject, location].filter(
      (place) => place !== undefined
    ),
    // The longest is what there is most to change in.
    ...rows
      .toSorted((one, other) => other.length - one.length)
      .map(({ place }) => place),
  ];
};

/** Why a call can only be declined, in the card's words. */
const HeldLine = ({ call, id }: { call: CardCall; id: string }) =>
  call.withheld === undefined ? null : (
    <Text as="p" color="muted" id={id} size="sm">
      {call.withheld === "revoked" ? (
        <Trans>Its details are withheld, so you can only decline it.</Trans>
      ) : (
        <Trans>
          Its details can&apos;t be shown right now, so you can only decline it.
        </Trans>
      )}
    </Text>
  );

/**
 * What the card says of `call` whether it is open or not: that it runs
 * once the rest is decided, and why a decision of it didn't go through,
 * which can be dismissed once it waits no more.
 */
const Said = ({
  call,
  onDismiss,
  pausedBy,
}: {
  call: CardCall;
  onDismiss: (id: string) => void;
  pausedBy: string | undefined;
}) =>
  call.failure === undefined && call.state.is !== "approved" ? null : (
    <div {...stylex.props(styles.said)}>
      {call.state.is === "approved" ? (
        <Text as="p" color="muted" size="sm">
          <Trans>It runs once the rest is decided.</Trans>
        </Text>
      ) : null}
      <FailureLine
        onDismiss={
          isWaiting(call)
            ? undefined
            : () => {
                onDismiss(call.id);
              }
        }
        pausedBy={pausedBy}
      >
        {call.failure}
      </FailureLine>
    </div>
  );

/**
 * One call, on a card it keeps however it stands: its head, what the card
 * always says, and what it opens on. How the person has it (`look`) is
 * the list's, changed by `onLook`.
 */
const Call = ({
  call,
  look,
  onLook,
  onDecide,
  onDismiss,
  ids,
  pausedBy,
  grouped,
}: {
  call: CardCall;
  look: Look;
  onLook: (change: Partial<Look>) => void;
  onDecide: (decisions: CallDecision[]) => void;
  onDismiss: (id: string) => void;
  ids: CallIds;
  pausedBy: string | undefined;
  grouped: boolean;
}) => {
  const waiting = isWaiting(call);
  const places = waiting ? placesOf(call) : [];
  const [first] = places;
  const editing: Editing = {
    now: (place, held) =>
      place === undefined || !waiting
        ? held
        : (look.edits.get(keyOfPlace(place))?.text ?? held),
    ...(first === undefined
      ? {}
      : {
          change: (place, text) => {
            onLook({
              edits: new Map(look.edits).set(keyOfPlace(place), {
                place,
                text,
              }),
            });
          },
          first: { id: ids.edit, key: keyOfPlace(first) },
        }),
  };
  // There is something to open on while it waits (its answers, always) and
  // while its content shows.
  const opens = waiting || call.exact !== undefined;
  const open = opens && isOpen(call, look);
  const approve = () => {
    onDecide([approvalOf(call, look)]);
  };
  let end: ReactNode = <Status call={call} id={ids.status} />;
  if (waiting) {
    end =
      open || needsLook(call) ? null : (
        <ApproveButton call={call} onApprove={approve} pausedBy={pausedBy} />
      );
  }
  return (
    <Collapsible
      asChild
      onOpenChange={(next) => {
        onLook({ pressed: { waiting, open: next } });
      }}
      open={open}
    >
      <div>
        <CardShell grouped={grouped}>
          <CallHead
            call={call}
            editing={editing}
            end={end}
            open={open}
            opens={opens}
          />
          <Said call={call} onDismiss={onDismiss} pausedBy={pausedBy} />
          {opens ? (
            <CollapsibleContent>
              <div {...stylex.props(styles.body)}>
                <CallBody call={call} editing={editing} />
                {waiting && call.warning !== undefined ? (
                  <WarningLine warning={call.warning} />
                ) : null}
                <HeldLine call={call} id={ids.held} />
                <CallFoot
                  call={call}
                  copy={copyOf(call, editing)}
                  details={{
                    open: look.details,
                    onChange: (details) => {
                      onLook({ details });
                    },
                  }}
                  editing={{
                    ...(first === undefined
                      ? {}
                      : {
                          onEdit: () => {
                            document
                              .querySelector<HTMLTextAreaElement>(
                                `#${CSS.escape(ids.edit)}`
                              )
                              ?.focus();
                          },
                        }),
                    ...(look.edits.size === 0 || !waiting
                      ? {}
                      : {
                          onUndo: () => {
                            onLook({ edits: new Map() });
                          },
                        }),
                  }}
                  exact={exactOf(call, look)}
                  {...(waiting
                    ? {
                        answers: {
                          onApprove: approve,
                          onDecline: () => {
                            onDecide([{ id: call.id, approve: false }]);
                          },
                          heldId: ids.held,
                          pausedBy,
                        },
                      }
                    : {})}
                />
              </div>
            </CollapsibleContent>
          ) : null}
        </CardShell>
      </div>
    </Collapsible>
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
  // How the person has each call's card, by ID: kept here so it stays as
  // it is while the list gains or loses a call, and forgotten with a call
  // that left it, so one that comes later under its ID starts afresh.
  const [kept, setKept] = useState<ReadonlyMap<string, Look>>(new Map());
  let looks = kept;
  if (kept.size !== given.length || given.some(({ id }) => !kept.has(id))) {
    looks = new Map(
      given.map(({ id }) => [
        id,
        kept.get(id) ?? {
          alone: given.length === 1,
          details: false,
          edits: new Map(),
        },
      ])
    );
    setKept(looks);
  }
  const lookOf = ({ id }: CardCall): Look =>
    looks.get(id) ?? { alone: false, details: false, edits: new Map() };
  const idsOf = ({ id }: CardCall): CallIds => ({
    status: `${prefix}-${id}-status`,
    held: `${prefix}-${id}-held`,
    edit: `${prefix}-${id}-edit`,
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
    <div {...stylex.props(styles.several, total > 1 && styles.grouped)}>
      {total === 1 ? null : (
        <div {...stylex.props(styles.over)}>
          <p {...stylex.props(styles.overWords)}>{title}</p>
          {count > 1 ? (
            <Button
              aria-describedby={why.length === 0 ? undefined : why.join(" ")}
              disabled={off}
              focusableWhenDisabled={off}
              onClick={() => {
                if (!off) {
                  onDecide(
                    waiting.map((call) => approvalOf(call, lookOf(call)))
                  );
                }
              }}
              size="sm"
            >
              {t`Approve all`}
            </Button>
          ) : null}
        </div>
      )}
      <ul {...stylex.props(styles.calls)}>
        {calls.map((call) => (
          <li
            key={call.id}
            {...stylex.props(styles.row, index === 0 && styles.loneRow)}
          >
            <Call
              call={call}
              ids={idsOf(call)}
              look={lookOf(call)}
              onDecide={onDecide}
              onDismiss={onDismiss}
              onLook={(change) => {
                setKept((was) => {
                  const look = was.get(call.id);
                  return look === undefined
                    ? was
                    : new Map(was).set(call.id, { ...look, ...change });
                });
              }}
              pausedBy={pausedBy}
              grouped={total > 1}
            />
          </li>
        ))}
      </ul>
    </div>
  );
};
