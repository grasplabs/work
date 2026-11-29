import { shownVisibly } from "@grasp-os/shared/chat";
import type {
  ActionDescription,
  PendingAction,
} from "@grasp-os/shared/connect";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import {
  scrollEdgesOf,
  useScrollEdges,
} from "@grasp-os/ui/hooks/use-scroll-edges";
import { codeStyles, focusRing } from "@grasp-os/ui/lib/styles";
import { font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import type { Session } from "../core.ts";
import { formatDateTime } from "../format.ts";

// A change the agent asked for in an outside system (sending, booking,
// deleting), which connect holds until the person decides it
// (pending-actions.ts in core), as the Inbox shows it to decide: a write
// whose tool describes it reads as a title and the parts of its input
// that matter, each value the input's own, never a summary; any other
// shows its action and its input. Either way the exact input it runs
// with, which approving names, is one click away, and open from the start
// whenever the item doesn't show all of it; Approve waits until
// everything that will be sent has been shown in full. The chat shows its
// held calls on its own card (approval-card.tsx), which shares the exact
// input's block (`ExactText`).

const styles = stylex.create({
  // A value as the input holds it, its lines and runs of spaces too.
  value: {
    display: "grid",
    justifyItems: "start",
    gap: space["1"],
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  list: { margin: 0, paddingInlineStart: 0, listStyleType: "none" },
  stack: {
    display: "grid",
    justifyItems: "start",
    gap: space["2"],
    // A line of its own in the confirmation, under its title.
    flexBasis: "100%",
    minWidth: 0,
  },
  // The exact input on a code block's ground, every line drawn: long
  // ones wrap, and what still overflows scrolls inside it, not the page.
  // Set as Damsko's CodeBlockContent sets its code (its size, line, and
  // room: 12px, and its line bar's 2px at the start), so it reads as the
  // reference's block without one element per line.
  exact: {
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    margin: 0,
    paddingBlock: space["3"],
    paddingInlineStart: `calc(${space["3"]} + ${size.codeBlockBarWidth})`,
    paddingInlineEnd: space["3"],
    fontFamily: font.mono,
    fontSize: font.textSm,
    lineHeight: font.codeBlockLine,
    tabSize: 2,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    overflowX: "auto",
  },
  // Bounded: as tall as a few lines of a card, the rest scrolling inside it.
  bounded: { maxHeight: `calc(${space["12"]} * 5)`, overflowY: "auto" },
});

/** Muted words of a held write's details, a sentence of their own. */
const Quiet = ({ children, id }: { children: ReactNode; id?: string }) => (
  <Text as="p" color="muted" id={id} size="sm">
    {children}
  </Text>
);

/**
 * The input an action runs with, laid out to read, every character nobody
 * sees shown as an escape (`shownVisibly`).
 */
const inputOf = (input: string): string => {
  try {
    return shownVisibly(JSON.stringify(JSON.parse(input), null, 2));
  } catch {
    return shownVisibly(input);
  }
};

/** Lines of a value shown before the rest waits behind "Show all". */
const shownLines = 12;

/** Characters of a value shown before the rest waits behind "Show all". */
const shownCharacters = 1200;

/**
 * A value as the card shows it, the one place both what is shown and
 * whether it was all shown are decided: every character nobody sees as an
 * escape (`shownVisibly`), and, measured on that, its start before "Show
 * all" and whether that start cuts it short. So an escape that lengthens a
 * value counts toward what is cut, and Confirm waits for what the start
 * hides (`useShown`).
 */
const shownOf = (held: string) => {
  const value = shownVisibly(held);
  const start = value
    .split("\n")
    .slice(0, shownLines)
    .join("\n")
    .slice(0, shownCharacters);
  return { value, start, cutShort: start.length < value.length };
};

/**
 * A text value, exactly as the input holds it, all of it: no scroll box
 * hides a part, and every character nobody sees is shown as an escape,
 * counted as shown (`shownOf`). A very long one starts cut short,
 * with a control that says how much there is and shows it all
 * (`onShowAll`), so what follows a run of blank lines can't go unseen
 * unnoticed.
 */
const TextValue = ({
  value: held,
  onShowAll,
}: {
  value: string;
  onShowAll: () => void;
}) => {
  const { value, start, cutShort: long } = shownOf(held);
  const [all, setAll] = useState(false);
  const lines = value.split("\n");
  const { t } = useLingui();
  const count = lines.length;
  const characters = value.length;
  return (
    <span {...stylex.props(styles.value)}>
      <span>{all || !long ? value : `${start}…`}</span>
      {long ? (
        <Button asChild size="sm" variant="outline">
          <button
            aria-expanded={all}
            onClick={() => {
              if (!all) {
                onShowAll();
              }
              setAll(!all);
            }}
            type="button"
          >
            {all
              ? t`Show less`
              : t`Show all ${count} lines (${characters} characters)`}
          </button>
        </Button>
      ) : null}
    </span>
  );
};

/** One value of a description, exactly as the input holds it. */
const FieldValue = ({
  value,
  onShowAll,
}: {
  value: string | string[];
  onShowAll: () => void;
}) =>
  typeof value === "string" ? (
    <TextValue onShowAll={onShowAll} value={value} />
  ) : (
    <ul {...stylex.props(styles.list, styles.value)}>
      {value.map((item, index) => (
        // By position: the input's own order, and values may repeat.
        <li key={index}>{shownVisibly(item)}</li>
      ))}
    </ul>
  );

/**
 * The parts of the input its tool shows, each under its label; `onShowAll`
 * names a value cut short once it is shown in full.
 */
export const Described = ({
  description,
  onShowAll,
}: {
  description: ActionDescription;
  onShowAll: (input: string) => void;
}) => (
  <KeyValueList
    items={description.fields.map(({ input, label, value }) => ({
      id: input,
      label,
      value: (
        <FieldValue
          onShowAll={() => {
            onShowAll(input);
          }}
          value={value}
        />
      ),
    }))}
  />
);

/**
 * The exact input a held call runs with, all of it, in a plain block,
 * laid out to read (`inputOf`): its text is exactly what approving sends.
 * Damsko's CodeBlock could draw it whole (`maxLines={false}`), but as an
 * element per line, highlighted: about 1.3 s more to open a request at
 * connect's 64 KiB. Long lines wrap; what still overflows scrolls inside
 * it, and, `bounded`, so does what is taller than a few lines: a stop for
 * the keyboard then, named `name`, whichever way it overflows.
 */
export const ExactText = ({
  input,
  name,
  id,
  bounded = false,
}: {
  input: string;
  name: string;
  id?: string;
  bounded?: boolean;
}) => {
  const [scrolls, setScrolls] = useState(false);
  const scroller = useScrollEdges({
    onChange: ({ overflows }, element) => {
      setScrolls(
        overflows || (bounded && scrollEdgesOf(element, "block").overflows)
      );
    },
  });
  return (
    <pre
      aria-label={scrolls ? name : undefined}
      id={id}
      ref={scroller}
      role={scrolls ? "region" : undefined}
      tabIndex={scrolls ? 0 : undefined}
      {...stylex.props(
        codeStyles.surface,
        styles.exact,
        bounded && styles.bounded,
        focusRing
      )}
    >
      {inputOf(input)}
    </pre>
  );
};

/**
 * The exact input the write runs with, behind a disclosure: open from the
 * start unless the item already shows all of it (`shown`). `onOpen` says
 * it was opened. `sent`: it went out already (a call of unknown outcome),
 * so it is what was sent, not what will be.
 */
export const ExactInput = ({
  input,
  shown,
  onOpen,
  sent = false,
}: {
  input: string;
  shown: boolean;
  onOpen: () => void;
  sent?: boolean;
}) => {
  const [open, setOpen] = useState(!shown);
  const id = useId();
  const { t } = useLingui();
  const name = sent ? t`Exactly what was sent` : t`Exactly what will be sent`;
  let label = open
    ? t`Hide exactly what will be sent`
    : t`Show exactly what will be sent`;
  if (sent) {
    label = open
      ? t`Hide exactly what was sent`
      : t`Show exactly what was sent`;
  }
  return (
    <div {...stylex.props(styles.stack)}>
      <Button asChild size="sm" variant="ghost">
        <button
          aria-controls={id}
          aria-expanded={open}
          onClick={() => {
            if (!open) {
              onOpen();
            }
            setOpen(!open);
          }}
          type="button"
        >
          {label}
        </button>
      </Button>
      {/* What is approved is never folded away once open. */}
      {open ? <ExactText id={id} input={input} name={name} /> : null}
    </div>
  );
};

/** What of a held write the person has been shown, and whether confirming still waits for more. */
export interface Shown {
  /** Part of what will be sent is cut short and the exact input wasn't opened: confirming waits. */
  unseen: boolean;
  /** The id of the line that says so. */
  unseenId: string;
  onInputOpen: () => void;
  onShowAll: (input: string) => void;
}

/**
 * Confirming is for what the person was shown, all of it: while a value
 * the card cut short hasn't been shown in full, and the exact input hasn't
 * been opened, Confirm waits. The exact input starts open unless the
 * description shows every property of the input.
 */
export const useShown = ({
  description,
}: Pick<PendingAction, "description">): Shown => {
  const complete = description?.complete === true;
  const [inputSeen, setInputSeen] = useState(!complete);
  const [seen, setSeen] = useState<string[]>([]);
  const unseen =
    !inputSeen &&
    (description?.fields ?? []).some(
      ({ input, value }) =>
        typeof value === "string" &&
        shownOf(value).cutShort &&
        !seen.includes(input)
    );
  const unseenId = useId();
  return {
    unseen,
    unseenId,
    onInputOpen: () => {
      setInputSeen(true);
    },
    onShowAll: (input) => {
      setSeen((shown) => [...shown, input]);
    },
  };
};

/** The person's yes to a held write, as core takes it: for exactly the input they were shown. */
export const confirmHeld =
  (action: PendingAction) =>
  async (session: Session): Promise<unknown> =>
    await session.pendingActions.confirm(action.id, action.inputHash);

/** The person's no to a held write. */
export const declineHeld =
  (action: PendingAction) =>
  async (session: Session): Promise<void> => {
    await session.pendingActions.decline(action.id);
  };

/**
 * Why a held write shows nothing of what it would send (core's
 * `withheld`): its run may no longer read what it read, or that can't be
 * checked now. Either way it can only be declined.
 */
const WithheldInput = ({
  withheld,
  id,
}: {
  withheld: NonNullable<PendingAction["withheld"]>;
  id?: string;
}) => (
  <p id={id} role="note">
    <Text as="span" size="sm">
      {withheld === "revoked" ? (
        <Trans>
          What this would send is withheld: the run that asked for it may no
          longer read what it read, so you can only decline it.
        </Trans>
      ) : (
        <Trans>
          What this would send can&apos;t be shown right now, so you can only
          decline it for now. Try again in a moment.
        </Trans>
      )}
    </Text>
  </p>
);

/**
 * Where a held write would act and when it was asked for, and everything
 * it would send: what a person reads before they confirm it. Nothing of
 * it while withheld (`WithheldInput`).
 */
export const HeldWriteDetails = ({
  action,
  shown,
  withheldId,
}: {
  action: PendingAction;
  shown: Shown;
  /** The id of the line that says why it is withheld, if it is. */
  withheldId?: string;
}) => {
  const { t } = useLingui();
  const { description, resource } = action;
  const connection = action.connectionName ?? action.connectionId;
  const tool = action.action;
  const asked = formatDateTime(action.requestedAt);
  let where = connection;
  if (resource !== null && description !== undefined) {
    where = t`${connection}, ${resource} (${tool})`;
  } else if (resource !== null) {
    where = t`${connection}, ${resource}`;
  } else if (description !== undefined) {
    where = t`${connection} (${tool})`;
  }
  return (
    <div {...stylex.props(styles.stack)}>
      <Quiet>
        <Trans>On {where}</Trans>
      </Quiet>
      <Quiet>
        <Trans>
          Asked for <time dateTime={action.requestedAt}>{asked}</time>
        </Trans>
      </Quiet>
      {action.warning === "privateRead" ? (
        <Badge variant="warning">
          <Trans>This chat read private data: this may send it out</Trans>
        </Badge>
      ) : null}
      {action.warning === "unknown" ? (
        <Badge variant="warning">
          <Trans>
            Where this came from couldn&apos;t be checked: look at it closely
            before you confirm it
          </Trans>
        </Badge>
      ) : null}
      {action.withheld === undefined ? (
        <>
          {description === undefined ? null : (
            <Described
              description={description}
              onShowAll={(input) => {
                shown.onShowAll(input);
              }}
            />
          )}
          {description?.complete === false ? (
            <p role="note">
              <Text as="span" size="sm">
                <Trans>
                  More will be sent than is shown above. Read exactly what will
                  be sent before you confirm.
                </Trans>
              </Text>
            </p>
          ) : null}
          <ExactInput
            input={action.input}
            onOpen={() => {
              shown.onInputOpen();
            }}
            shown={description?.complete === true}
          />
        </>
      ) : (
        <WithheldInput id={withheldId} withheld={action.withheld} />
      )}
      {shown.unseen ? (
        <Quiet id={shown.unseenId}>
          <Trans>
            Part of what will be sent is cut short above. Show it all, or
            exactly what will be sent, to confirm.
          </Trans>
        </Quiet>
      ) : null}
    </div>
  );
};
