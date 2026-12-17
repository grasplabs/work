import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  ArrowRightIcon,
  BellIcon,
  CheckIcon,
  CircleMinusIcon,
  FilePdfIcon,
  Icon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  radius,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { CollapsibleSection } from "../home/collapsible-section.tsx";
import { CompletionCheckmark } from "../home/completion-checkmark.tsx";
import { snoozeChoices } from "../home/snooze-choices.ts";
import { useMinute } from "../use-minute.ts";
import { Why } from "../why-tooltip.tsx";
import type { Action, LookItem, Mail, Teammate } from "./fixtures.ts";
import { outcomeWords, standOf } from "./look-state.ts";
import type { Look, Outcome, Verdict } from "./look-state.ts";

// What the three directions of `/home-look` share: the words a person can
// change in place, the actions and their words, and a teammate's change
// and seat. Each direction lays them out, and draws its own surfaces.

const styles = stylex.create({
  // The words and the field over them share one cell, so the field grows
  // with the words and nothing moves as editing starts.
  words: { display: "grid", minWidth: 0 },
  text: {
    gridArea: "1 / 1",
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    fontFamily: font.sans,
    fontWeight: font.weightNormal,
    letterSpacing: "normal",
    color: colors.foreground,
  },
  sm: {
    fontSize: {
      default: font.textSm,
      [media.maxSmOrCoarse]: sizes.inputTextTouch,
    },
    lineHeight: font.textBaseLine,
  },
  lg: { fontSize: font.textLg, lineHeight: font.textLgLine },
  mirror: { visibility: "hidden", pointerEvents: "none" },
  field: {
    resize: "none",
    overflow: "hidden",
    backgroundColor: "transparent",
    caretColor: colors.pine,
    outlineOffset: space["2"],
    outlineWidth: sizes.ringWidth,
    outlineColor: colors.ring,
    outlineStyle: {
      default: "none",
      ":focus-visible:not([data-focus-pointer])": "solid",
    },
    borderRadius: radius.sm,
  },
  original: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["3"],
  },
  preserved: { whiteSpace: "pre-wrap" },
  change: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  tinyOrb: { width: space["8"], height: space["8"] },
  set: { margin: 0, padding: 0, borderWidth: 0 },
  arrow: { display: "inline-flex", color: colors.mutedForeground },
  file: {
    [iconVars.size]: sizes.iconSm,
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    color: colors.mutedForeground,
  },
  settled: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  settledWords: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
  settledNext: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    flexShrink: 0,
  },
  block: { display: "block" },
  neutral: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  seat: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
});

/** Words to read, and to change in their own place while `editing`. */
export const Words = ({
  text,
  editing,
  label,
  size = "sm",
  takesFocus = true,
  onChange,
  onSend,
}: {
  text: string;
  editing: boolean;
  label: string;
  size?: "sm" | "lg";
  /** Whether the caret goes to the end as editing starts. */
  takesFocus?: boolean;
  onChange: (text: string) => void;
  /** ⌘ or Ctrl and Enter. */
  onSend?: () => void;
}) => {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const box = field.current;
    if (editing && takesFocus && box !== null) {
      box.focus({ preventScroll: true });
      box.setSelectionRange(box.value.length, box.value.length);
    }
  }, [editing, takesFocus]);
  return (
    <div {...stylex.props(styles.words)}>
      <p
        aria-hidden={editing}
        {...stylex.props(styles.text, styles[size], editing && styles.mirror)}
      >
        {text}
        {editing ? "\u200B" : null}
      </p>
      {editing ? (
        <textarea
          aria-label={label}
          onChange={({ currentTarget }) => {
            onChange(currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              onSend?.();
            }
          }}
          ref={field}
          value={text}
          {...stylex.props(styles.text, styles[size], styles.field)}
        />
      ) : null}
    </div>
  );
};

/** The mail itself, as it came, and the way to it in Gmail. */
export const Original = ({ mail }: { mail: Mail }) => (
  <div {...stylex.props(styles.original)}>
    <Text as="div" size="sm">
      <span {...stylex.props(styles.preserved)}>{mail.original}</span>
    </Text>
    <Text size="xs">
      <Link external href="https://mail.google.com/">
        Open in Gmail
      </Link>
    </Text>
  </div>
);

/** The answers to pick from, as pills, each with its own reply. */
export const Angles = ({
  mail,
  choice,
  onPick,
  quiet = false,
}: {
  mail: Mail;
  choice: number;
  onPick: (choice: number) => void;
  /** No edge at rest: only the one picked has a ground. */
  quiet?: boolean;
}) => (
  <fieldset aria-label="Your answer" {...stylex.props(styles.row, styles.set)}>
    {mail.angles.map(({ label }, index) => (
      <Toggle
        key={label}
        onPressedChange={() => {
          onPick(index);
        }}
        pressed={index === choice}
        size="sm"
        variant={quiet ? "default" : "outline"}
      >
        {label}
      </Toggle>
    ))}
  </fieldset>
);

const snoozeWords = {
  inAnHour: "In an hour",
  laterToday: "This afternoon",
  tomorrowMorning: "Tomorrow morning",
  nextWeek: "Next week",
};

/** Puts a mail off, marks it done or dismisses it: three quiet icons. */
export const QuietActions = ({
  onLeave,
}: {
  onLeave: (outcome: Outcome) => void;
}) => {
  const now = useMinute();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button aria-label="Snooze" size="icon" variant="ghost">
            <Icon icon={BellIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {snoozeChoices(now).map(({ choice, until }) => (
            <DropdownMenuItem
              key={choice}
              onSelect={() => {
                onLeave({ kind: "snoozed", until });
              }}
            >
              {snoozeWords[choice]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        aria-label="Dismiss"
        onClick={() => {
          onLeave({ kind: "dismissed" });
        }}
        size="icon"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
      <Button
        aria-label="Mark done"
        onClick={() => {
          onLeave({ kind: "done" });
        }}
        size="icon"
        variant="ghost"
      >
        <Icon icon={CheckIcon} />
      </Button>
    </>
  );
};

/** Sends the reply; while it is empty, it waits and says why. */
export const SendButton = ({
  text,
  onSend,
}: {
  text: string;
  onSend: () => void;
}) => {
  const empty = text.trim() === "";
  return (
    <Why why={empty ? "Write your reply first, then send it." : undefined}>
      <Button disabled={empty} focusableWhenDisabled onClick={onSend}>
        Send
      </Button>
    </Why>
  );
};

/** The mark of something that left: a tick, a bell or a neutral one. */
export const LeftMark = ({ look, item }: { look: Look; item: LookItem }) => {
  const kind =
    item.kind === "mail" ? look.state.outcomes[item.id]?.kind : undefined;
  if (kind === "snoozed" || kind === "dismissed") {
    return (
      <span {...stylex.props(styles.neutral)}>
        <Icon icon={kind === "snoozed" ? BellIcon : CircleMinusIcon} />
      </span>
    );
  }
  return <CompletionCheckmark />;
};

/** An item that left: what became of it, Undo where it can be, and the next one. */
export const Settled = ({
  look,
  item,
  onItem,
}: {
  look: Look;
  item: LookItem;
  onItem: (id: string) => void;
}) => {
  const next = look.after(item);
  const undoes =
    item.kind === "mail" && look.state.outcomes[item.id]?.kind !== "sent";
  return (
    <div {...stylex.props(styles.settled)}>
      <LeftMark item={item} look={look} />
      <span {...stylex.props(styles.settledWords)}>
        <Text as="span" color="muted" size="sm" style={styles.block} truncate>
          {item.kind === "mail" ? item.subject : `${item.name} · ${item.about}`}
        </Text>
        <Text as="span" size="sm" style={styles.block} truncate>
          {outcomeWords(look, item)}
        </Text>
      </span>
      <span {...stylex.props(styles.settledNext)}>
        {undoes ? (
          <Button
            onClick={() => {
              look.change({ do: "back", id: item.id });
            }}
            size="sm"
            variant="ghost"
          >
            Undo
          </Button>
        ) : null}
        {next === undefined ? null : (
          <Button
            onClick={() => {
              onItem(next.id);
            }}
            size="sm"
            variant="outline"
          >
            Next
          </Button>
        )}
      </span>
    </div>
  );
};

/** What one press of Approve sends out or changes, to read or to edit. */
export const ChangeBody = ({
  action,
  look,
  editing,
}: {
  action: Action;
  look: Look;
  editing: boolean;
}) => {
  const { change } = action;
  if (change.kind === "stage") {
    const stage = look.state.stages[action.id] ?? change.stage;
    return editing ? (
      <fieldset aria-label="Stage" {...stylex.props(styles.row, styles.set)}>
        {change.stages.map((each) => (
          <Toggle
            key={each}
            onPressedChange={() => {
              look.change({ do: "stage", id: action.id, stage: each });
            }}
            pressed={each === stage}
            size="sm"
            variant="outline"
          >
            {each}
          </Toggle>
        ))}
      </fieldset>
    ) : (
      <div {...stylex.props(styles.row)}>
        <Text as="span" color="muted" size="sm">
          {change.from}
        </Text>
        <span {...stylex.props(styles.arrow)}>
          <Icon icon={ArrowRightIcon} label="to" />
        </span>
        <Text as="span" color="default" size="sm" weight="medium">
          {stage}
        </Text>
      </div>
    );
  }
  return (
    <div {...stylex.props(styles.change)}>
      <Words
        editing={editing}
        label={action.title}
        onChange={(text) => {
          look.change({ do: "write", key: action.id, text });
        }}
        text={look.state.texts[action.id] ?? change.text}
      />
      {change.kind === "file" ? (
        <span {...stylex.props(styles.file)}>
          <Icon icon={FilePdfIcon} />
          <Text as="span" color="default" size="sm" weight="medium">
            {change.file}
          </Text>
          <Text as="span" color="muted" size="xs">
            {change.size}
          </Text>
        </span>
      ) : null}
    </div>
  );
};

/** Why nothing can be approved now: the person took the seat. */
export const heldWhy = (look: Look, teammate: Teammate): string | undefined =>
  look.state.seat === "you"
    ? `You have ${teammate.about} now. Hand back to let ${teammate.name} go on.`
    : undefined;

/** Approves all that is left at once; while the person has the seat, it says why not. */
export const ApproveAll = ({
  look,
  teammate,
}: {
  look: Look;
  teammate: Teammate;
}) => {
  const why = heldWhy(look, teammate);
  const { waiting } = standOf(look, teammate);
  return (
    <Why why={why}>
      <Button
        disabled={why !== undefined}
        focusableWhenDisabled
        onClick={() => {
          look.change({
            do: "judge",
            ids: waiting.map(({ id }) => id),
            verdict: "approved",
          });
        }}
      >
        {waiting.length === 1 ? "Approve" : `Approve all ${waiting.length}`}
      </Button>
    </Why>
  );
};

/** How much of a teammate's work waits, as its row says it. */
export const readyWords = (look: Look, teammate: Teammate): string => {
  const { length } = standOf(look, teammate).waiting;
  return length === 1
    ? "1 thing ready for your sign-off"
    : `${length} things ready for your sign-off`;
};

/** What became of one action, in a word. */
export const verdictWords: Record<Verdict, string> = {
  approved: "Approved",
  skipped: "Skipped",
};

/** The mark of one action the person settled. */
export const VerdictMark = ({ verdict }: { verdict: Verdict }) =>
  verdict === "approved" ? (
    <CompletionCheckmark />
  ) : (
    <span {...stylex.props(styles.neutral)}>
      <Icon icon={CircleMinusIcon} />
    </span>
  );

/** A teammate's Orb: it listens while the person has the seat, and smiles once all is settled. */
export const TeammateOrb = ({
  look,
  teammate,
  size = "sm",
  live = false,
}: {
  look: Look;
  teammate: Teammate;
  /** `tiny`, its ball no taller than a dense row's words. */
  size?: "tiny" | "sm" | "card";
  live?: boolean;
}) => {
  const resting = look.state.seat === "you" ? "listen" : "idle";
  return (
    <AgentOrb
      live={live}
      nodOn={look.state.seat}
      palette={teammate.palette}
      size={size === "tiny" ? "sm" : size}
      style={size === "tiny" && styles.tinyOrb}
      state={look.left(teammate) ? "complete" : resting}
    />
  );
};

/**
 * Taking a teammate's place in a conversation, right where its work is
 * shown: what happens to both, a note to leave, and one press. Once taken,
 * who has it and the way back.
 */
export const SeatPrompt = ({
  look,
  teammate: { name, about, contact },
  open,
  onClose,
}: {
  look: Look;
  teammate: Teammate;
  open: boolean;
  onClose: () => void;
}) => {
  const yours = look.state.seat === "you";
  return (
    <CollapsibleSection open={open || yours}>
      <div data-home-look-seat="" {...stylex.props(styles.seat)}>
        <div>
          <Text color="default" size="sm" weight="medium">
            {yours ? `You have ${about} now` : `Step in on ${about}`}
          </Text>
          <Text color="muted" size="sm">
            {yours
              ? `${name} watches and sends nothing until you hand back.`
              : `You write to ${contact} yourself. ${name} pauses, keeps watching, and goes on when you hand back.`}
          </Text>
        </div>
        <Textarea
          aria-label={`Note for ${name}`}
          onValueChange={(note) => {
            look.change({ do: "note", note });
          }}
          placeholder={
            yours
              ? `What should ${name} know when you hand back?`
              : `Leave ${name} a note, if you like`
          }
          rows={2}
          value={look.state.note}
        />
        <div {...stylex.props(styles.row)}>
          <Button
            onClick={() => {
              look.change({ do: "seat", seat: yours ? "teammate" : "you" });
              if (yours) {
                onClose();
              }
            }}
            size="sm"
            variant="outline"
          >
            {yours ? `Hand back to ${name}` : "Take over"}
          </Button>
          {yours ? null : (
            <Button onClick={onClose} size="sm" variant="ghost">
              Not now
            </Button>
          )}
        </div>
      </div>
    </CollapsibleSection>
  );
};
