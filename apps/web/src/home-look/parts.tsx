import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Heading } from "@grasp-os/ui/components/heading";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  ArrowRightIcon,
  BellIcon,
  CheckIcon,
  ChevronDownIcon,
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
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { useState } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { arrival, CollapsibleSection } from "../home/collapsible-section.tsx";
import { CompletionCheckmark } from "../home/completion-checkmark.tsx";
import { snoozeChoices } from "../home/snooze-choices.ts";
import { useMinute } from "../use-minute.ts";
import { Why } from "../why-tooltip.tsx";
import { ChoiceMenu } from "./envelope.tsx";
import type { Action, LookItem, Mail, Teammate } from "./fixtures.ts";
import { approveBlock, outcomeWords, replyOf, standOf } from "./look-state.ts";
import type { Look, Outcome, Verdict } from "./look-state.ts";

// What the four directions of `/home-look` share: the words a person can
// change in place, the actions and their words, and a teammate's change
// and seat. Each direction lays them out, and draws its own surfaces.

const styles = stylex.create({
  // The field and a hidden copy of its words share one cell, so the field
  // is always as tall as what is written in it, and fills the room it has.
  words: { display: "grid", flexGrow: 1, minWidth: 0 },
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
    fontSize: {
      default: font.textSm,
      [media.maxSmOrCoarse]: sizes.inputTextTouch,
    },
    lineHeight: font.textBaseLine,
    color: colors.foreground,
  },
  mirror: { visibility: "hidden", pointerEvents: "none" },
  field: {
    resize: "none",
    overflow: "hidden",
    backgroundColor: "transparent",
    caretColor: colors.pine,
    "::placeholder": { color: colors.mutedForeground, opacity: 1 },
    outlineOffset: `calc(-1 * ${sizes.ringWidth})`,
    outlineWidth: sizes.ringWidth,
    outlineColor: colors.ring,
    outlineStyle: {
      default: "none",
      ":focus-visible:not([data-focus-pointer])": "solid",
    },
    borderRadius: radius.sm,
    cornerShape: radius.shape,
  },
  draft: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
  original: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["3"],
  },
  sender: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  grow: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  strong: { color: colors.foreground },
  quiet: {
    [ghostVars.ink]: colors.mutedForeground,
    display: "flex",
    flexShrink: 0,
    marginInlineEnd: `calc(-1 * ${space["2"]})`,
  },
  // The disclosure's words stand on the block's own line.
  disclosure: {
    alignSelf: "flex-start",
    marginInlineStart: `calc(-1 * ${space["3"]})`,
    marginBlockEnd: `calc(-1 * ${space["2"]})`,
  },
  chevron: {
    display: "inline-flex",
    transitionProperty: "transform",
    transitionDuration: motionVars.hover,
  },
  turned: { transform: "rotate(180deg)" },
  preserved: { whiteSpace: "pre-wrap" },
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
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    paddingBlockStart: 0,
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

/**
 * Words that are always a field: a press anywhere in them starts writing,
 * with no mode to enter or leave. `style` is the room round the words,
 * which belongs to the field, so a press in it counts too.
 */
export const Words = ({
  text,
  label,
  onChange,
  onSend,
  style,
}: {
  text: string;
  label: string;
  onChange: (text: string) => void;
  /** ⌘ or Ctrl and Enter. */
  onSend?: () => void;
  style?: StyleXStyles;
}) => (
  <div {...stylex.props(styles.words)}>
    <p aria-hidden="true" {...stylex.props(styles.text, styles.mirror, style)}>
      {text}
      {"\u200B"}
    </p>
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
      placeholder="Write your message"
      rows={1}
      value={text}
      {...stylex.props(styles.text, styles.field, style)}
    />
  </div>
);

/** The reply to a mail, with the words of the answer picked: those fade in as another is picked. */
export const Draft = ({
  look,
  mail,
  onSend,
  style,
}: {
  look: Look;
  mail: Mail;
  onSend: () => void;
  style?: StyleXStyles;
}) => {
  const reply = replyOf(look, mail);
  return (
    <div key={reply.choice} {...stylex.props(styles.draft, arrival.fade)}>
      <Words
        label="Your reply"
        onChange={(text) => {
          reply.write(text);
        }}
        onSend={onSend}
        style={style}
        text={reply.text}
      />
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

/**
 * What came in: who wrote, about what, and why it is here, in one line
 * each, with the mail itself a press away. `compact` has that press in
 * the first line, so it takes no line of its own.
 */
export const Incoming = ({
  mail,
  compact = false,
}: {
  mail: Mail;
  compact?: boolean;
}) => {
  const [reading, setReading] = useState(false);
  const toggle = (
    <Button
      aria-expanded={reading}
      onClick={() => {
        setReading(!reading);
      }}
      size={compact ? "xs" : "sm"}
      variant="ghost"
    >
      {compact ? "Original" : "Original email"}
      <span {...stylex.props(styles.chevron, reading && styles.turned)}>
        <Icon icon={ChevronDownIcon} />
      </span>
    </Button>
  );
  return (
    <>
      <div {...stylex.props(styles.sender)}>
        <Avatar decorative name={mail.from} size="sm">
          <AvatarFallback />
        </Avatar>
        <Text
          as="span"
          color="muted"
          size="sm"
          style={[styles.grow, styles.block]}
          truncate
        >
          <span {...stylex.props(styles.strong)}>{mail.from}</span>
          {` · ${mail.company}`}
        </Text>
        <Text as="span" color="muted" size="xs">
          {mail.time}
        </Text>
        {compact ? <span {...stylex.props(styles.quiet)}>{toggle}</span> : null}
      </div>
      <div>
        <Heading level={2} size="xs">
          {mail.subject}
        </Heading>
        <Text color="muted" size="sm">
          {mail.why}
        </Text>
      </div>
      {compact ? null : (
        <span {...stylex.props(styles.quiet, styles.disclosure)}>{toggle}</span>
      )}
      <CollapsibleSection open={reading}>
        <Original mail={mail} />
      </CollapsibleSection>
    </>
  );
};

/** The answers to pick from, as pills, each with its own reply. */
export const Angles = ({ look, mail }: { look: Look; mail: Mail }) => {
  const reply = replyOf(look, mail);
  return (
    <fieldset
      aria-label="Your answer"
      {...stylex.props(styles.row, styles.set)}
    >
      {mail.angles.map(({ label }, index) => (
        <Toggle
          key={label}
          onPressedChange={() => {
            reply.pick(index);
          }}
          pressed={index === reply.choice}
          size="sm"
          variant="outline"
        >
          {label}
        </Toggle>
      ))}
    </fieldset>
  );
};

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

/** Sends the reply; while it can't go out, it waits and says why. */
export const SendButton = ({
  blocked,
  onSend,
}: {
  blocked: string | undefined;
  onSend: () => void;
}) => (
  <Why why={blocked}>
    <Button
      disabled={blocked !== undefined}
      focusableWhenDisabled
      onClick={onSend}
    >
      Send
    </Button>
  </Why>
);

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

/** What one press of Approve sends out or changes: each part of it changes in its own place. */
export const ChangeBody = ({
  action,
  look,
  style,
}: {
  action: Action;
  look: Look;
  /** The room round its words. */
  style?: StyleXStyles;
}) => {
  const { change } = action;
  if (change.kind === "stage") {
    const stage = look.state.stages[action.id] ?? change.stage;
    return (
      <div {...stylex.props(styles.row, style)}>
        <Text as="span" color="muted" size="sm">
          {change.from}
        </Text>
        <span {...stylex.props(styles.arrow)}>
          <Icon icon={ArrowRightIcon} label="to" />
        </span>
        <ChoiceMenu
          label="Stage"
          onPick={(next) => {
            look.change({ do: "stage", id: action.id, stage: next });
          }}
          options={change.stages.map((each) => ({ value: each }))}
          value={stage}
          variant="outline"
        />
      </div>
    );
  }
  return (
    <>
      <Words
        label={action.title}
        onChange={(text) => {
          look.change({ do: "write", key: action.id, text });
        }}
        style={style}
        text={look.state.texts[action.id] ?? change.text}
      />
      {change.kind === "file" ? (
        <div {...stylex.props(style, styles.file)}>
          <Icon icon={FilePdfIcon} />
          <Text as="span" color="default" size="sm" weight="medium">
            {change.file}
          </Text>
          <Text as="span" color="muted" size="xs">
            {change.size}
          </Text>
        </div>
      ) : null}
    </>
  );
};

/** Approves all that is left at once; while the person has the seat, it says why not. */
export const ApproveAll = ({
  look,
  teammate,
}: {
  look: Look;
  teammate: Teammate;
}) => {
  const { waiting } = standOf(look, teammate);
  const [why] = waiting.flatMap(
    (action) => approveBlock(look, teammate, action) ?? []
  );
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
