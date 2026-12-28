import type { HeldEdits } from "@grasp-os/shared/held-edits";
import { editedInput } from "@grasp-os/shared/held-edits";
import {
  Collapsible,
  CollapsibleContent,
} from "@grasp-os/ui/components/collapsible";
import { Text } from "@grasp-os/ui/components/text";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import { flushSync } from "react-dom";

import { CardShell } from "../cards/chat-card.tsx";
import { FailureLine } from "../failure-line.tsx";
import { PaidLine, Status, WarningLine } from "./approval-parts.tsx";
import type { CallDecision, CardCall } from "./approval-parts.tsx";
import { CallBody, copyOf } from "./call-body.tsx";
import { CallFoot } from "./call-foot.tsx";
import { CallHead } from "./call-head.tsx";
import type { Recipients } from "./draft-people.tsx";
import { useRecipients } from "./draft-people.tsx";
import { keyOfPlace } from "./held-text.tsx";
import type { Editing } from "./held-text.tsx";

// Every decision belongs to an open draft. Keep edits and disclosure state
// by call ID as the set changes or a refusal returns a draft to its author.
const styles = stylex.create({
  several: {
    display: "grid",
    gap: space["2"],
    maxWidth: size.confirmationWidth,
  },
  calls: {
    display: "grid",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  // What a card says however it stands, open or closed.
  said: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    paddingInline: space["4"],
    paddingBlock: space["3"],
  },
  // That it costs money, right under the closed line, and over the body once
  // it is open, which has its own space above it.
  costs: { paddingInline: space["4"], paddingBlockEnd: space["3"] },
  costsOpen: { paddingBlockStart: space["3"], paddingBlockEnd: 0 },
  // What it opens on, laid out by its own width.
  body: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["3"],
    minWidth: 0,
    paddingInline: space["4"],
    paddingBlockStart: space["3"],
    paddingBlockEnd: space["4"],
    containerType: "inline-size",
  },
  // CollapsibleContent already gives both ends space["2"]. Keep the
  // same inset around the letter and leave space["5"] below the actions.
  email: {
    paddingBlockStart: 0,
    paddingBlockEnd: space["3"],
  },
});

/** The IDs of a call's status and of why you can only cancel this request. */
interface CallIds {
  status: string;
  held: string;
}

/** Whether the person can still answer `call`. */
const isWaiting = (call: CardCall): boolean => call.state.is === "waiting";

/** A newly withheld value or warning reopens even a previously folded card. */
const attentionOf = (call: CardCall) =>
  call.withheld ??
  call.warning ??
  (call.failure === undefined ? undefined : "failed") ??
  (call.addresses === undefined ? undefined : "visit");

/** How the person has one call's card: kept by the list, by the call's ID. */
interface Look {
  /** Opened or closed by a press, while it waited or since it was decided. */
  pressed?: { waiting: boolean; open: boolean; attention: string | undefined };
  /** Whether its Details are open. */
  details: boolean;
  /** Confirmed edits and the unfinished address, retained across collapse. */
  edits: ReadonlyMap<string, HeldEdits[number]>;
  query?: string;
}

/** Whether `call`'s card is open: as pressed, else as it comes. */
const isOpen = (call: CardCall, { pressed }: Look): boolean => {
  const waiting = isWaiting(call);
  const attention = attentionOf(call);
  return pressed?.waiting === waiting && pressed.attention === attention
    ? pressed.open
    : waiting && attention !== undefined;
};

const editsOf = ({ edits }: Look): HeldEdits | undefined =>
  edits.size === 0 ? undefined : [...edits.values()];

const recipientsOf = (
  call: CardCall,
  look: Look,
  onLook: (change: Partial<Look>) => void
): Recipients | undefined => {
  const { draft } = call;
  if (
    !isWaiting(call) ||
    call.editable !== true ||
    draft?.kind !== "email" ||
    draft.toField === undefined
  ) {
    return undefined;
  }
  const { path, limit } = draft.toField;
  const key = keyOfPlace(path);
  const edit = look.edits.get(key);
  return {
    limit,
    emails: edit !== undefined && "emails" in edit ? edit.emails : draft.to,
    query: look.query ?? "",
    change: (emails: string[], query: string) => {
      const edits = new Map(look.edits);
      if (
        emails.length === draft.to.length &&
        emails.every((email, i) => email === draft.to[i])
      ) {
        edits.delete(key);
      } else {
        edits.set(key, { path, emails });
      }
      onLook({ edits, query });
    },
  };
};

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

/** Why a call can only be declined, in the card's words. */
const HeldLine = ({ call, id }: { call: CardCall; id: string }) =>
  call.withheld === undefined ? null : (
    <Text as="p" color="muted" id={id} size="sm">
      {call.withheld === "revoked" ? (
        <Trans>
          Its details are withheld, so you can only cancel this request.
        </Trans>
      ) : (
        <Trans>
          Its details can&apos;t be shown right now, so you can only cancel this
          request.
        </Trans>
      )}
    </Text>
  );

/** A waiting call that costs the company money says so whether its card is open or not. */
const Costs = ({ call, open }: { call: CardCall; open: boolean }) =>
  isWaiting(call) && call.paid === true ? (
    <div {...stylex.props(styles.costs, open && styles.costsOpen)}>
      <PaidLine />
    </div>
  ) : null;

/** A failure remains visible even if the request has gone. */
const Said = ({
  call,
  onDismiss,
  pausedBy,
}: {
  call: CardCall;
  onDismiss: (id: string) => void;
  pausedBy: string | undefined;
}) =>
  call.failure === undefined ? null : (
    <div {...stylex.props(styles.said)}>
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

const useActionName = (
  call: CardCall,
  editing: Editing,
  place: number,
  total: number
) => {
  const { t } = useLingui();
  const { draft } = call;
  let { what } = call;
  if (draft?.kind === "message") {
    what = draft.target;
  } else if (draft?.kind === "issue") {
    what = editing.now(draft.places.title, draft.title) || call.what;
  }
  return call.name === undefined ? what : t`${what}, ${place} of ${total}`;
};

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
  place: position,
  total,
  pausedBy,
}: {
  call: CardCall;
  look: Look;
  onLook: (change: Partial<Look>) => void;
  onDecide: (decisions: CallDecision[]) => void;
  onDismiss: (id: string) => void;
  ids: CallIds;
  place: number;
  total: number;
  pausedBy: string | undefined;
}) => {
  const waiting = isWaiting(call);
  const editing: Editing = {
    to: useRecipients(recipientsOf(call, look, onLook)),
    now: (place, held) => {
      const edit =
        place === undefined || !waiting
          ? undefined
          : look.edits.get(keyOfPlace(place));
      return edit !== undefined && "text" in edit ? edit.text : held;
    },
    ...(!waiting || call.editable !== true
      ? {}
      : {
          change: (place, text, held) => {
            const edits = new Map(look.edits);
            const key = keyOfPlace(place);
            if (text === held) {
              edits.delete(key);
            } else {
              edits.set(key, { path: place, text });
            }
            onLook({ edits });
          },
        }),
  };
  // There is something to open on while it waits (its answers, always) and
  // while its content shows.
  const opens = waiting || call.exact !== undefined;
  const open = opens && isOpen(call, look);
  const what = useActionName(call, editing, position, total);
  const approve = () => {
    onDecide([approvalOf(call, look)]);
  };
  return (
    <Collapsible
      asChild
      onOpenChange={(next) => {
        onLook({
          pressed: {
            waiting,
            open: next,
            attention: attentionOf(call),
          },
        });
      }}
      open={open}
    >
      <div>
        <CardShell draft>
          <CallHead
            call={call}
            editing={editing}
            end={waiting ? undefined : <Status call={call} id={ids.status} />}
            open={open}
            opens={opens}
          />
          <Costs call={call} open={open} />
          <Said call={call} onDismiss={onDismiss} pausedBy={pausedBy} />
          {opens ? (
            <CollapsibleContent>
              <div
                {...stylex.props(
                  styles.body,
                  call.draft?.kind === "email" && styles.email
                )}
              >
                {call.state.is === "approved" ? (
                  <Text as="p" color="muted" size="sm">
                    <Trans>It runs once the rest is decided.</Trans>
                  </Text>
                ) : null}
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
                  onUndo={
                    (look.edits.size === 0 && (look.query ?? "") === "") ||
                    !waiting ||
                    call.editable !== true
                      ? undefined
                      : () => {
                          onLook({ edits: new Map(), query: "" });
                        }
                  }
                  exact={
                    call.draft === undefined ? exactOf(call, look) : undefined
                  }
                  {...(waiting
                    ? {
                        answers: {
                          onApprove: approve,
                          what,
                          onDecline: () => {
                            onDecide([{ id: call.id, approve: false }]);
                          },
                          heldId: ids.held,
                          invalidId: editing.to?.invalidId,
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
          details: false,
          edits: new Map(),
        },
      ])
    );
    setKept(looks);
  }
  const lookOf = ({ id }: CardCall): Look =>
    looks.get(id) ?? { details: false, edits: new Map() };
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
  return (
    <div {...stylex.props(styles.several)}>
      <ul {...stylex.props(styles.calls)}>
        {calls.map((call, index) => (
          <li key={call.id}>
            <Call
              call={call}
              ids={idsOf(call)}
              place={index + 1}
              total={total}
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
            />
          </li>
        ))}
      </ul>
    </div>
  );
};
