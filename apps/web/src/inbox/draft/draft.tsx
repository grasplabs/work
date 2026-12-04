import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@grasp-os/ui/components/avatar";
import { Button } from "@grasp-os/ui/components/button";
import { CheckIcon, Icon, PaperclipIcon, XIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { useDraftWordsAll } from "./words.ts";
import type { DraftWords } from "./words.ts";

// Ported from grasplabs/ui Draft (src/components/draft/draft.tsx); to move
// into Damsko. The frame every draft shares: a head (the kind's icon, or
// the service's own mark, and its title), the kind's fields, then a foot:
// the quiet way out at its start, the one main action at its end. Its
// status runs drafting, ready, sending, sent (with Undo), failed, or
// dismissed (with Restore). grasplabs/ui's tokens are mapped to Damsko's,
// and its Button, Avatar and icons are Damsko's.

/** A person in a draft: an email's addressee. */
export interface DraftPerson {
  name: string;
  email?: string;
  picture?: string;
  /** The person looking: shown as "You" where it names a lane. */
  you?: boolean;
}

/** The one main action at the foot's end. */
export interface DraftMain {
  label: string;
  onPress: () => unknown;
}

/** Where a draft is. */
export type DraftStatus =
  | "drafting"
  | "ready"
  | "sending"
  | "sent"
  | "failed"
  | "dismissed";

/** Whether the person can still change the draft: ready, or failed and to be sent again. */
export const draftEditable = (status: DraftStatus) =>
  status === "ready" || status === "failed";

/** A kind's change handler once its lock is applied: none while `readOnly`. */
export const changeOf = <T,>(
  readOnly: boolean | undefined,
  onDraftChange: ((draft: T) => void) | undefined
) => (readOnly === true ? undefined : onDraftChange);

/** Each person's React key: their address, else their name, numbered when it repeats. */
export const draftKeys = (people: readonly DraftPerson[]) => {
  const seen = new Map<string, number>();
  return people.map((person) => {
    const base = person.email ?? person.name;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base}#${count}`;
  });
};

/** The people without the one at `index`. */
export const withoutAt = <T,>(people: readonly T[], index: number) =>
  people.filter((_, at) => at !== index);

/** One field's change: undefined while the draft cannot change, else a setter for that field. */
export const fieldOf =
  <T extends object>(
    draft: T,
    onDraftChange: ((draft: T) => void) | undefined,
    status: DraftStatus
  ) =>
  <K extends keyof T>(key: K): ((value: T[K]) => void) | undefined =>
    onDraftChange === undefined || !draftEditable(status)
      ? undefined
      : (value) => {
          onDraftChange({ ...draft, [key]: value });
        };

/** Whether an optional value holds anything: a locked draft drops the rows that do not. */
export const filled = (value: string | undefined) =>
  value !== undefined && value.trim() !== "";

/** The drafts' words for one group, in the page's language. */
export const useDraftWords = <G extends keyof DraftWords>(
  group: G
): DraftWords[G] => useDraftWordsAll()[group];

/** The main action's life in Damsko's Button, from the draft's status. */
const lifeOf = (status: DraftStatus) => {
  if (status === "sending") {
    return "loading";
  }
  return status === "failed" ? "error" : "idle";
};

const NARROW = "@container draft (width < 30rem)";

const styles = stylex.create({
  root: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    containerType: "inline-size",
    containerName: "draft",
    display: "grid",
    width: "100%",
    maxWidth: size.confirmationWidth,
    boxSizing: "border-box",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: size.borderStrong,
    outline: { default: "none", [media.forcedColors]: "1px solid CanvasText" },
    overflow: "clip",
    fontFamily: font.sans,
    fontSize: font.textSm,
    // A chat message's reading line, as grasplabs/ui's chatTextLine: a little more room than text-sm's.
    lineHeight: size.messageTextLine,
    color: colors.foreground,
  },
  // In a card, as wide as the card: no width of its own.
  fill: { maxWidth: "none" },
  // In a list, a row of it: no edge of its own, the list's hairline between.
  flat: {
    maxWidth: "none",
    borderRadius: 0,
    boxShadow: "none",
    backgroundColor: "transparent",
  },
  // The one bar, tinted as the inbox's cards are, its hairline the only
  // edge between it and the fields.
  head: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["2"],
    minWidth: 0,
    paddingBlock: space["3"],
    paddingInline: { default: space["4"], [NARROW]: space["3"] },
    backgroundColor: colors.muted,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  mark: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    height: font.textSmLine,
    color: colors.mutedForeground,
  },
  body: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["3"],
    paddingBlock: space["3"],
    // A day first meets the bar's hairline directly.
    paddingBlockStart: {
      default: space["3"],
      ":has(> [data-slot=draft-day]:first-child)": 0,
    },
    paddingInline: { default: space["4"], [NARROW]: space["3"] },
  },
  // No head above it: the body starts at the frame's edge, as a head's first line would.
  bodyHeadless: { paddingBlockStart: 0 },
  // Footless, its own tools (Attach) end the body, as the card's footer
  // carries the send. The ghost icon's glyph lines up with the fields'
  // start, not its round.
  tools: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    marginInlineStart: `calc((${size.iconDefault} - ${size.controlSm}) / 2)`,
  },
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    paddingBlock: space["2"],
    paddingInline: space["2"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  main: { flexShrink: 0 },
  // Its words keep a sentence's width: where the buttons leave less, the
  // note takes a line of its own under them.
  held: {
    flexGrow: 1,
    flexBasis: "12rem",
    minWidth: 0,
    margin: 0,
    marginInlineStart: "auto",
    paddingInlineStart: space["2"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    textAlign: "end",
  },
  wide: { display: { default: "inline-flex", [NARROW]: "none" } },
  narrow: { display: { default: "none", [NARROW]: "inline-flex" } },
  folded: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    paddingBlock: space["2"],
    paddingInlineStart: space["4"],
    paddingInlineEnd: space["2"],
  },
  line: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
    color: colors.mutedForeground,
  },
  doneFoot: {
    minHeight: `calc(${size.controlSm} + 2 * ${space["2"]})`,
    boxSizing: "border-box",
    paddingInlineStart: space["4"],
  },
  done: { color: colors.foreground },
  // A row of fields: its icon, then what it holds, on the line.
  row: {
    display: "grid",
    gridTemplateColumns: `${size.iconSm} minmax(0, 1fr)`,
    alignItems: "start",
    columnGap: space["3"],
    minWidth: 0,
    color: colors.foreground,
  },
  rowIcon: {
    display: "flex",
    alignItems: "center",
    height: font.textSmLine,
    color: colors.mutedForeground,
  },
  rowBody: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
  },
  personWhole: {
    alignItems: "flex-start",
    height: "auto",
    minHeight: size.controlXs,
    paddingBlock: `calc((${size.controlXs} - ${font.textXsLine}) / 2)`,
    borderRadius: `calc(${size.controlXs} / 2)`,
  },
  personStruck: {
    textDecorationLine: "line-through",
    color: colors.mutedForeground,
  },
  personNameWhole: {
    overflow: "visible",
    textOverflow: "clip",
    whiteSpace: "normal",
    overflowWrap: "anywhere",
  },
  address: {
    display: "inline-block",
    maxWidth: "100%",
    color: colors.mutedForeground,
  },
  badge: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    height: font.textXsLine,
  },
  title: { fontWeight: font.weightNormal },
  // A person: a pill with their face, their name and a round remove.
  person: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    maxWidth: "100%",
    height: size.controlXs,
    boxSizing: "border-box",
    paddingInlineStart: space["1"],
    paddingInlineEnd: space["2"],
    borderRadius: radius.full,
    cornerShape: "round",
    backgroundColor: colors.muted,
    boxShadow: size.borderStrong,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.foreground,
  },
  personRemovable: { paddingInlineEnd: 0 },
  personName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  face: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    height: font.textXsLine,
  },
  remove: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: size.controlXs,
    height: size.controlXs,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.circle,
    backgroundColor: { default: "transparent", ":hover": colors.accent },
    color: colors.mutedForeground,
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
  },
  // A quiet field: words that change in place, with no box until it is used.
  field: {
    width: "100%",
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    outline: "none",
    appearance: "none",
    backgroundColor: "transparent",
    fontFamily: "inherit",
    fontSize: {
      default: "inherit",
      [media.pointerCoarse]: size.inputTextTouch,
    },
    lineHeight: "inherit",
    color: colors.foreground,
    caretColor: colors.foreground,
    borderRadius: radius.sm,
    boxShadow: {
      default: "none",
      ":focus-visible": `0 0 0 ${size.ringWidth} ${colors.ring}`,
    },
    "::placeholder": { color: colors.mutedForeground, opacity: 1 },
  },
  grows: { resize: "none", fieldSizing: "content", minHeight: font.textSmLine },
  // Adding someone: a quiet field after the chips, as wide as its words.
  adder: {
    flexGrow: 1,
    flexBasis: "4rem",
    minWidth: "4rem",
    width: 0,
    height: size.controlXs,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  // Its words show only once it has focus.
  adderQuiet: {
    "::placeholder": { color: "transparent" },
    ":focus::placeholder": { color: colors.mutedForeground },
  },
  // Why the main action failed, before Try again.
  problem: {
    flexGrow: 1,
    minWidth: 0,
    margin: 0,
    paddingInlineStart: space["2"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.destructive,
    textAlign: "end",
  },
  value: {
    flexGrow: 1,
    minWidth: 0,
    margin: 0,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    color: colors.foreground,
  },
});

/** A person's face: their picture, else their initials. */
export const DraftFace = ({ person }: { person: DraftPerson }) => (
  <Avatar decorative name={person.name} size="2xs">
    {person.picture === undefined ? null : <AvatarImage src={person.picture} />}
    <AvatarFallback />
  </Avatar>
);

/** An address after a name, quiet; a long one breaks after its "@" first. */
const DraftAddress = ({
  email,
  struck,
}: {
  email: string;
  struck: boolean;
}) => {
  const at = email.indexOf("@");
  return (
    <>
      {" · "}
      <span
        data-slot="draft-person-address"
        {...stylex.props(styles.address, struck && styles.personStruck)}
      >
        {at === -1 ? (
          email
        ) : (
          <>
            {email.slice(0, at + 1)}
            <wbr />
            {email.slice(at + 1)}
          </>
        )}
      </span>
    </>
  );
};

/**
 * A person as a chip: their face and name, and a remove while the draft
 * can lose them. `whole` (a locked draft) wraps a long name and shows the
 * address; `struck` (a guest a change takes off) strikes the name;
 * `badge` stands at the chip's end ("New").
 */
export const DraftPersonChip = ({
  person,
  onRemove,
  whole = false,
  struck = false,
  badge,
}: {
  person: DraftPerson;
  onRemove?: (() => void) | undefined;
  whole?: boolean;
  struck?: boolean;
  badge?: ReactNode;
}) => {
  const words = useDraftWordsAll().frame;
  return (
    <span
      data-slot="draft-person"
      title={person.email}
      {...stylex.props(
        styles.person,
        onRemove !== undefined && styles.personRemovable,
        whole && styles.personWhole
      )}
    >
      <span {...stylex.props(styles.face)}>
        <DraftFace person={person} />
      </span>
      <span
        {...stylex.props(
          styles.personName,
          whole && styles.personNameWhole,
          struck && styles.personStruck
        )}
      >
        {person.name}
        {whole && person.email !== undefined ? (
          <DraftAddress email={person.email} struck={struck} />
        ) : null}
      </span>
      {badge === undefined ? null : (
        <span {...stylex.props(styles.badge)}>{badge}</span>
      )}
      {onRemove === undefined ? null : (
        <button
          aria-label={words.remove(person.name)}
          onClick={onRemove}
          type="button"
          {...stylex.props(styles.remove)}
        >
          <Icon icon={XIcon} />
        </button>
      )}
    </span>
  );
};

/** A person from what was typed: an address as itself, else a name. */
export const personFrom = (typed: string): DraftPerson | undefined => {
  const words = typed.trim();
  if (words === "") {
    return undefined;
  }
  if (!words.includes("@")) {
    return { name: words };
  }
  const [local = words] = words.split("@");
  const name = local
    .split(/[._-]/u)
    .filter((part) => part !== "")
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(" ");
  return { name: name === "" ? words : name, email: words };
};

/**
 * Adds someone after the chips: a quiet field that takes a name or an
 * address on Enter or a comma, and Backspace in an empty field takes the
 * last chip off.
 */
export const DraftAddPerson = ({
  label,
  onAdd,
  onRemoveLast,
  quiet = false,
}: {
  label: string;
  onAdd: (person: DraftPerson) => void;
  onRemoveLast?: (() => void) | undefined;
  /** Beside people already there: no words until it is used, the row stays as clean as a locked one. */
  quiet?: boolean;
}) => {
  const [typed, setTyped] = useState("");
  const add = () => {
    const person = personFrom(typed);
    if (person !== undefined) {
      onAdd(person);
      setTyped("");
    }
  };
  return (
    <input
      aria-label={label}
      data-slot="draft-add-person"
      onBlur={add}
      onChange={(event) => {
        setTyped(event.currentTarget.value);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === ",") {
          event.preventDefault();
          add();
        } else if (event.key === "Backspace" && typed === "") {
          onRemoveLast?.();
        }
      }}
      placeholder={label}
      type="text"
      value={typed}
      {...stylex.props(styles.field, styles.adder, quiet && styles.adderQuiet)}
    />
  );
};

/** A file on a draft: its name as a chip, and a remove while the draft can lose it. */
export const DraftFileChip = ({
  name,
  onRemove,
}: {
  name: string;
  onRemove?: (() => void) | undefined;
}) => {
  const words = useDraftWordsAll().frame;
  return (
    <span
      data-slot="draft-file"
      title={name}
      {...stylex.props(
        styles.person,
        onRemove !== undefined && styles.personRemovable
      )}
    >
      <span {...stylex.props(styles.face)}>
        <Icon icon={PaperclipIcon} />
      </span>
      <span {...stylex.props(styles.personName)}>{name}</span>
      {onRemove === undefined ? null : (
        <button
          aria-label={words.remove(name)}
          onClick={onRemove}
          type="button"
          {...stylex.props(styles.remove)}
        >
          <Icon icon={XIcon} />
        </button>
      )}
    </span>
  );
};

/** A row of a draft's fields: its icon, then what it holds; its name said first. */
export const DraftRow = ({
  icon,
  label,
  children,
}: {
  icon: IconData;
  label: string;
  children: ReactNode;
}) => (
  <div data-slot="draft-row" {...stylex.props(styles.row)}>
    <span {...stylex.props(styles.rowIcon)}>
      <Icon icon={icon} />
      <span {...stylex.props(visuallyHidden)}>{label}</span>
    </span>
    <div {...stylex.props(styles.rowBody)}>{children}</div>
  </div>
);

/** A locked value, whole: its words as text, every line break kept. */
const DraftValue = ({
  value,
  title = false,
}: {
  value: string;
  title?: boolean;
}) => (
  <p
    data-slot="draft-value"
    {...stylex.props(styles.value, title && styles.title)}
  >
    {value}
  </p>
);

/**
 * A quiet one-line field: a draft's title, an email's subject. `title`
 * wraps when long and stays one line of words. Locked, its value as text.
 */
export const DraftInput = ({
  value,
  onValueChange,
  label,
  placeholder,
  title = false,
  readOnly = false,
}: {
  value: string;
  onValueChange?: ((value: string) => void) | undefined;
  label: string;
  placeholder?: string | undefined;
  title?: boolean;
  readOnly?: boolean;
}) => {
  if (readOnly) {
    return <DraftValue title={title} value={value} />;
  }
  return title ? (
    <textarea
      aria-label={label}
      onChange={(event) =>
        onValueChange?.(event.currentTarget.value.replaceAll("\n", " "))
      }
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
        }
      }}
      placeholder={placeholder}
      readOnly={onValueChange === undefined}
      rows={1}
      value={value}
      {...stylex.props(styles.field, styles.grows, styles.title)}
    />
  ) : (
    <input
      aria-label={label}
      onChange={(event) => onValueChange?.(event.currentTarget.value)}
      placeholder={placeholder}
      readOnly={onValueChange === undefined}
      type="text"
      value={value}
      {...stylex.props(styles.field)}
    />
  );
};

/** A quiet field that grows with its words: an email's body. Locked, its value as text. */
export const DraftText = ({
  value,
  onValueChange,
  label,
  placeholder,
  readOnly = false,
}: {
  value: string;
  onValueChange?: ((value: string) => void) | undefined;
  label: string;
  placeholder?: string | undefined;
  readOnly?: boolean;
}) =>
  readOnly ? (
    <DraftValue value={value} />
  ) : (
    <textarea
      aria-label={label}
      onChange={(event) => onValueChange?.(event.currentTarget.value)}
      placeholder={placeholder}
      readOnly={onValueChange === undefined}
      rows={1}
      value={value}
      {...stylex.props(styles.field, styles.grows)}
    />
  );

/** Every prop the frame takes. */
export interface DraftProps {
  icon?: IconData;
  mark?: ReactNode;
  title: ReactNode;
  children: ReactNode;
  main: DraftMain;
  secondary?: ReactNode;
  onDismiss?: (() => void) | undefined;
  status?: DraftStatus;
  done?: string;
  onUndo?: (() => void) | undefined;
  onRestore?: (() => void) | undefined;
  "aria-label": string;
  readOnly?: boolean;
  /** A row of a list (the Inbox's inset panel): no edge or ground of its own. */
  flat?: boolean;
  /** Holds the main action back, with the reason beside it. */
  mainHeld?: string | undefined;
  /** Failed: what went wrong and what to do, before Try again. */
  problem?: string | undefined;
  /** In a card: as wide as the card, not the chat's draft width. */
  fill?: boolean;
  /** In a card whose own footer carries the draft's actions: no foot of its own until it is sent. */
  footless?: boolean;
  /** Footless, the tools that belong to the draft itself (Attach): they end the body instead. */
  tools?: ReactNode;
  /** In a card whose top bar already names it: no head of its own. */
  headless?: boolean;
}

/** What the foot says before its main action: why it is held back, or why it failed. */
const FootNote = ({
  held,
  heldId,
  problem,
}: {
  held: string | undefined;
  heldId: string;
  problem: string | undefined;
}) => {
  if (held !== undefined) {
    return (
      <p id={heldId} {...stylex.props(styles.held)}>
        {held}
      </p>
    );
  }
  return problem === undefined ? null : (
    <p role="alert" {...stylex.props(styles.problem)}>
      {problem}
    </p>
  );
};

/** A discarded draft, folded to its line and Restore. */
const DraftFolded = ({
  label,
  fill,
  flat,
  onRestore,
}: {
  label: string;
  fill: boolean;
  flat: boolean;
  onRestore: (() => void) | undefined;
}) => {
  const words = useDraftWordsAll().frame;
  return (
    <section
      aria-label={label}
      data-slot="draft"
      data-status="dismissed"
      {...stylex.props(
        styles.root,
        fill && styles.fill,
        flat && styles.flat,
        styles.folded
      )}
    >
      <p {...stylex.props(styles.line)}>{words.dismissed}</p>
      {onRestore === undefined ? null : (
        <Button onClick={onRestore} size="sm" variant="ghost">
          {words.restore}
        </Button>
      )}
    </section>
  );
};

/** The foot once it was sent: the line that says so, and Undo while the host can. */
const SentFoot = ({
  done,
  onUndo,
}: {
  done: string | undefined;
  onUndo: (() => void) | undefined;
}) => {
  const words = useDraftWordsAll().frame;
  return (
    <div data-slot="draft-foot" {...stylex.props(styles.foot, styles.doneFoot)}>
      <output {...stylex.props(styles.line, styles.done)}>
        <Icon icon={CheckIcon} />
        <span>{done}</span>
      </output>
      {onUndo === undefined ? null : (
        <span {...stylex.props(styles.main)}>
          <Button onClick={onUndo} size="sm" variant="ghost">
            {words.undo}
          </Button>
        </span>
      )}
    </div>
  );
};

/** A footless draft's own tools at its body's end, until it is sent. */
const BodyTools = ({ sent, tools }: { sent: boolean; tools: ReactNode }) =>
  sent || tools === undefined ? null : (
    <div data-slot="draft-tools" {...stylex.props(styles.tools)}>
      {tools}
    </div>
  );

/** The foot while it can still be sent: the quiet way out, what else it offers, and its main action. */
const ReadyFoot = ({
  busy,
  held,
  heldId,
  main,
  onDismiss,
  problem,
  secondary,
  status,
}: {
  busy: boolean;
  held: string | undefined;
  heldId: string;
  main: DraftMain;
  onDismiss: (() => void) | undefined;
  problem: string | undefined;
  secondary: ReactNode;
  status: DraftStatus;
}) => {
  const words = useDraftWordsAll().frame;
  return (
    <div data-slot="draft-foot" {...stylex.props(styles.foot)}>
      {/* The main action first, as on every inbox card, then the quieter ways. */}
      <span {...stylex.props(styles.main)}>
        <Button
          aria-describedby={held === undefined ? undefined : heldId}
          disabled={status === "drafting" || held !== undefined}
          focusableWhenDisabled={held !== undefined}
          errorText={words.failed}
          loadingText={words.working}
          onClick={() => {
            void main.onPress();
          }}
          size="sm"
          status={lifeOf(status)}
        >
          {main.label}
        </Button>
      </span>
      {secondary}
      {onDismiss === undefined ? null : (
        <>
          <Button
            disabled={busy}
            onClick={onDismiss}
            size="sm"
            style={styles.wide}
            variant="ghost"
          >
            {words.dismiss}
          </Button>
          <Button
            aria-label={words.dismiss}
            disabled={busy}
            onClick={onDismiss}
            size="icon-sm"
            style={styles.narrow}
            variant="ghost"
          >
            <Icon icon={XIcon} />
          </Button>
        </>
      )}
      <FootNote held={held} heldId={heldId} problem={problem} />
    </div>
  );
};

/** The frame's head: the kind's mark and the title. */
const DraftHead = ({
  icon,
  mark,
  title,
}: Pick<DraftProps, "icon" | "mark" | "title">) => (
  <div data-slot="draft-head" {...stylex.props(styles.head)}>
    <span aria-hidden="true" {...stylex.props(styles.mark)}>
      {mark ?? (icon === undefined ? null : <Icon icon={icon} />)}
    </span>
    {title}
  </div>
);

/** The frame: the head, the kind's fields, and the foot with its ways out. */
export const Draft = ({
  icon,
  mark,
  title,
  children,
  main,
  secondary,
  onDismiss,
  status = "ready",
  done,
  onUndo,
  onRestore,
  "aria-label": label,
  readOnly = false,
  flat = false,
  mainHeld,
  problem,
  fill = false,
  footless = false,
  tools,
  headless = false,
}: DraftProps) => {
  const id = useId();
  if (status === "dismissed") {
    return (
      <DraftFolded
        fill={fill}
        flat={flat}
        label={label}
        onRestore={onRestore}
      />
    );
  }
  const busy = status === "drafting" || status === "sending";
  const held = draftEditable(status) ? mainHeld : undefined;
  const heldId = `${id}-held`;
  // The foot while it can still be sent: its ways out and its main action.
  // Footless, the draft's own tools (Attach) end its body instead.
  const [readyFoot, bodyTools] = footless
    ? [null, <BodyTools key="tools" sent={status === "sent"} tools={tools} />]
    : [
        <ReadyFoot
          busy={busy}
          held={held}
          heldId={heldId}
          key="foot"
          main={main}
          onDismiss={onDismiss}
          problem={status === "failed" ? problem : undefined}
          secondary={secondary}
          status={status}
        />,
        null,
      ];
  return (
    <section
      aria-busy={busy || undefined}
      aria-labelledby={id}
      data-read-only={readOnly ? "" : undefined}
      data-slot="draft"
      data-status={status}
      {...stylex.props(styles.root, fill && styles.fill, flat && styles.flat)}
    >
      <span id={id} {...stylex.props(visuallyHidden)}>
        {label}
      </span>
      {headless ? null : <DraftHead icon={icon} mark={mark} title={title} />}
      <div
        data-slot="draft-body"
        {...stylex.props(styles.body, headless && styles.bodyHeadless)}
      >
        {children}
        {bodyTools}
      </div>
      {status === "sent" ? <SentFoot done={done} onUndo={onUndo} /> : readyFoot}
    </section>
  );
};
