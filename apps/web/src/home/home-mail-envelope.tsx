import type { HomeRecipients } from "@grasp-os/shared/home-preferences";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { focusRing, tapTarget } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { CollapsibleSection } from "./collapsible-section.tsx";
import {
  copies,
  endsAddress,
  problemOf,
  readAddresses,
  withAddresses,
} from "./home-recipients.ts";
import type { Copy, Line } from "./home-recipients.ts";
import { useTakesFocus } from "./use-takes-focus.ts";
import { watchLeaving } from "./watch-leaving.ts";

// Who a reply goes out from and who gets it, changed where it is read. One
// grid of rows: the line's name in a narrow column, what stands on it
// beside that, and the line's own buttons at its end. From is a chip as the
// people are, so every row has the same height and edges; it is no menu, as
// a reply goes out from the mailbox its mail came to. Cc and Bcc are rows
// only while they are used.

/** One line of an envelope: its name, each chip on it and the field share this height. */
const lineHeight = {
  default: size.controlXs,
  [media.maxSmOrCoarse]: size.controlDefault,
};

const styles = stylex.create({
  envelope: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    paddingBlock: space["1"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  row: {
    display: "grid",
    gridTemplateColumns: "2.75rem minmax(0, 1fr) auto",
    alignItems: "start",
    minWidth: 0,
    paddingBlock: space["1"],
    paddingInline: space["4"],
  },
  label: { display: "inline-flex", alignItems: "center", height: lineHeight },
  value: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["1"],
    minWidth: 0,
    minHeight: lineHeight,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  // Its buttons' words and icons end on the row's own edge.
  end: {
    [ghostVars.ink]: colors.mutedForeground,
    display: "flex",
    alignItems: "center",
    height: lineHeight,
    marginInlineStart: space["2"],
  },
  adds: { marginInlineEnd: `calc(-1 * ${space["3"]})` },
  removes: {
    marginInlineEnd: `calc((${size.iconSm} - ${size.controlXs}) / 2)`,
  },
  // Always leaves the caret its place beside it.
  slot: {
    display: "inline-flex",
    alignItems: "center",
    minWidth: 0,
    minHeight: lineHeight,
    maxWidth: `calc(100% - ${space["2"]})`,
  },
  // A mailbox or a person: Damsko's label Badge in its height, room, corner
  // and ground, at the weight of the words under it, so an envelope is as
  // quiet as the letter in it.
  chip: {
    [iconVars.size]: size.badgeIcon,
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    boxSizing: "border-box",
    minWidth: 0,
    maxWidth: "100%",
    height: size.badgeLabelHeight,
    margin: 0,
    paddingBlock: 0,
    paddingInlineStart: space.badgeLabelPadding,
    paddingInlineEnd: space["1"],
    borderWidth: 0,
    borderRadius: radius.full,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingUi,
    color: colors.foreground,
    backgroundColor: colors.badgeSecondary,
    outline: {
      default: "none",
      [media.forcedColors]: "1px solid currentColor",
    },
  },
  /** No cross at its end, so its room is the same on both sides. */
  mailbox: { paddingInlineEnd: space.badgeLabelPadding },
  // An address that isn't one yet: kept to be seen, and a press puts it
  // back in the field where it stands.
  wrong: {
    outlineWidth: size.hairline,
    outlineStyle: { default: "solid", [media.forcedColors]: "dashed" },
    outlineColor: colors.destructive,
    outlineOffset: `calc(-1 * ${size.hairline})`,
  },
  bare: {
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    font: "inherit",
    letterSpacing: "inherit",
    color: "inherit",
    backgroundColor: "transparent",
    cursor: "pointer",
  },
  takeOff: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: size.iconSm,
    height: size.iconSm,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.full,
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
    },
    backgroundColor: "transparent",
    cursor: "pointer",
  },
  error: {
    gridColumn: "2 / -1",
    margin: 0,
    paddingBlockEnd: space["1"],
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.destructive,
  },
  // Not wrong, only said beforehand: in the muted ink.
  hint: { color: colors.mutedForeground },
  name: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  typing: {
    flexGrow: 1,
    flexBasis: "auto",
    fieldSizing: "content",
    boxSizing: "border-box",
    minWidth: "3ch",
    maxWidth: "100%",
    height: lineHeight,
    margin: 0,
    padding: 0,
    appearance: "none",
    borderWidth: 0,
    backgroundColor: "transparent",
    fontFamily: font.sans,
    fontSize: {
      default: font.textSm,
      [media.maxSmOrCoarse]: size.inputTextTouch,
    },
    lineHeight: font.textSmLine,
    color: colors.foreground,
    caretColor: colors.pine,
    outlineWidth: size.ringWidth,
    outlineColor: colors.ring,
    outlineStyle: {
      default: "none",
      ":focus-visible:not([data-focus-pointer])": "solid",
    },
    outlineOffset: `calc(-1 * ${size.ringWidth})`,
    borderRadius: radius.sm,
    "::placeholder": { color: colors.mutedForeground, opacity: 1 },
  },
  // Beside people and with nothing typed it takes what is left of their
  // line, however little, never a line of its own: the line's name leads to
  // it as well.
  waiting: { flexBasis: 0, minWidth: space["1"] },
});

/** What an envelope takes: who it is from and to, and what the person does to it. */
export interface EnvelopeProps {
  /** The address it goes out from. */
  from: string | undefined;
  people: HomeRecipients;
  /** The Cc and Bcc lines it shows. */
  open: readonly Copy[];
  /** Whether `address` is known to be in the conversation; a reply reaches nobody else. */
  knows: (address: string) => boolean;
  onPeople: (line: Line, people: string[]) => void;
  onLine: (line: Copy, open: boolean) => void;
  /** The envelope was left: its lines with nobody on them go. */
  onTidy: () => void;
  /** A field took focus: the mail stays where it is while it is written in. */
  onTouch: () => void;
}

/** What each line is called. */
const useLineNames = (): Record<Line, string> => {
  const { t } = useLingui();
  return {
    to: t({ message: "To", context: "an email's field" }),
    cc: t({ message: "Cc", context: "an email's field" }),
    bcc: t({ message: "Bcc", context: "an email's field" }),
  };
};

/** The mailbox it goes out from: the one its mail came to. */
const FromRow = ({
  from,
  adds,
}: {
  from: string | undefined;
  /** The lines that can still be opened, at its end: the addresses under it need their whole line. */
  adds: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.label)}>
        <Text as="span" color="muted" size="sm">
          {t({ message: "From", context: "an email's field" })}
        </Text>
      </span>
      <div {...stylex.props(styles.value)}>
        {from === undefined ? null : (
          <span {...stylex.props(styles.chip, styles.mailbox)}>
            <span title={from} {...stylex.props(styles.name)}>
              {from}
            </span>
          </span>
        )}
      </div>
      {adds}
    </div>
  );
};

/** Puts the caret after the words just put in a field. */
const caretTo = (field: HTMLInputElement, at: number) => {
  requestAnimationFrame(() => {
    field.setSelectionRange(at, at);
  });
};

/** One person on a line: an address, and the way to take it off. One that can't get the mail is a press away from being put right. */
const Person = ({
  address,
  wrong,
  noteId,
  onEdit,
  onRemove,
}: {
  address: string;
  wrong: boolean;
  /** What says what is wrong with it. */
  noteId: string;
  onEdit: () => void;
  onRemove: () => void;
}) => {
  const { t } = useLingui();
  return (
    <span {...stylex.props(styles.slot)}>
      <span {...stylex.props(styles.chip, wrong && styles.wrong)}>
        {wrong ? (
          <button
            aria-describedby={noteId}
            aria-label={t`Edit ${address}`}
            onClick={onEdit}
            type="button"
            {...stylex.props(styles.bare, styles.name, focusRing)}
          >
            {address}
          </button>
        ) : (
          <span title={address} {...stylex.props(styles.name)}>
            {address}
          </span>
        )}
        <button
          aria-label={t`Remove ${address}`}
          onClick={onRemove}
          type="button"
          {...stylex.props(styles.takeOff, focusRing)}
        >
          <span aria-hidden="true" {...stylex.props(tapTarget)} />
          <Icon icon={XIcon} />
        </button>
      </span>
    </span>
  );
};

/** What a line says under its people: what is wrong with them, else whom a reply can't reach. */
const useLineNote = (
  line: Line,
  { people, knows }: Pick<EnvelopeProps, "people" | "knows">
): { text: string; wrong: boolean } | undefined => {
  const { t } = useLingui();
  const names = useLineNames();
  const found = people[line].flatMap((address) => {
    const problem = problemOf(address, line, people);
    return problem === undefined ? [] : [{ address, problem }];
  });
  const [first] = found;
  if (first === undefined) {
    return people[line].every(knows)
      ? undefined
      : {
          text: t`A reply only reaches people already in this conversation.`,
          wrong: false,
        };
  }
  const { address, problem } = first;
  if (problem.kind === "twice") {
    const other = names[problem.line];
    return { text: t`${address} is already in ${other}.`, wrong: true };
  }
  const count = found.filter(
    (each) => each.problem.kind === "unfinished"
  ).length;
  return {
    text:
      count === 1
        ? t`“${address}” isn't a full address yet.`
        : plural(count, {
            one: "# of these isn't a full address yet.",
            other: "# of these aren't full addresses yet.",
          }),
    wrong: true,
  };
};

/**
 * The people on one line: each with a way to take them off, and room to
 * type the next. Enter, a comma or leaving the field adds what was typed.
 * Backspace in the empty field takes the last one off; one that can't get
 * the mail goes back into the field, where it stood. With nobody on it,
 * Backspace, Escape or its own button closes a line that may go.
 */
const PeopleRow = ({
  people: all,
  knows,
  onPeople,
  onTouch,
  line,
  takesFocus,
  onClose,
}: Pick<EnvelopeProps, "people" | "knows" | "onPeople" | "onTouch"> & {
  line: Line;
  /** The caret goes to it as it shows. */
  takesFocus?: object | undefined;
  onClose?: () => void;
}) => {
  const { t } = useLingui();
  const fieldId = useId();
  const noteId = useId();
  const [typed, setTyped] = useState("");
  /** An address put back in the field: where it stood, and how it read. */
  const [edited, setEdited] = useState<{ at: number; was: string }>();
  const field = useTakesFocus<HTMLInputElement>(edited ?? takesFocus);
  const people = all[line];
  const note = useLineNote(line, { people: all, knows });
  const name = useLineNames()[line];
  const keep = (next: string[]) => {
    onPeople(line, next);
  };
  const isWrong = (address: string) =>
    problemOf(address, line, all) !== undefined;
  const add = (written: string) => {
    const added = readAddresses(written);
    if (added.length > 0) {
      keep(withAddresses(people, added, edited?.at));
    }
    setTyped("");
    setEdited(undefined);
  };
  const edit = (at: number) => {
    const was = people[at];
    if (was !== undefined) {
      // What was being typed is kept first, at the end of the line.
      const others = people.filter((each) => each !== was);
      keep(withAddresses(others, readAddresses(typed)));
      setTyped(was);
      setEdited({ at, was });
    }
  };
  const chip = (each: string) => (
    <Person
      address={each}
      key={each}
      noteId={noteId}
      onEdit={() => {
        edit(people.indexOf(each));
      }}
      onRemove={() => {
        keep(people.filter((other) => other !== each));
        field.current?.focus({ preventScroll: true });
      }}
      wrong={isWrong(each)}
    />
  );
  const at = edited?.at ?? people.length;
  return (
    <div {...stylex.props(styles.row)}>
      <label htmlFor={fieldId} {...stylex.props(styles.label)}>
        <Text as="span" color="muted" size="sm">
          {name}
        </Text>
      </label>
      <fieldset aria-label={name} {...stylex.props(styles.value)}>
        {people.slice(0, at).map(chip)}
        <input
          aria-describedby={note === undefined ? undefined : noteId}
          aria-invalid={note?.wrong === true ? true : undefined}
          aria-label={t`Add to ${name}`}
          autoComplete="off"
          id={fieldId}
          inputMode="email"
          key="field"
          onBlur={({ currentTarget }) => {
            // Another window has the focus now: the field has it again on the way back.
            if (document.activeElement !== currentTarget) {
              add(typed);
            }
          }}
          onChange={({ currentTarget }) => {
            const { value } = currentTarget;
            if (endsAddress(value)) {
              add(value);
            } else {
              setTyped(value);
            }
          }}
          onFocus={onTouch}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) {
              return;
            }
            const last = people.at(-1);
            if (event.key === "Enter" && typed.trim() !== "") {
              event.preventDefault();
              add(typed);
            } else if (event.key === "Escape" && edited !== undefined) {
              event.stopPropagation();
              add(edited.was);
            } else if (event.key === "Escape" && typed !== "") {
              event.stopPropagation();
              setTyped("");
            } else if (event.key === "Escape" && last === undefined) {
              event.stopPropagation();
              onClose?.();
            } else if (
              event.key === "Backspace" &&
              typed === "" &&
              // Held down to clear what was typed, it stops there.
              !event.repeat
            ) {
              event.preventDefault();
              if (last === undefined) {
                onClose?.();
              } else if (isWrong(last)) {
                edit(people.length - 1);
              } else {
                keep(people.slice(0, -1));
              }
            }
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text");
            const from = event.currentTarget;
            const start = from.selectionStart ?? typed.length;
            const end = from.selectionEnd ?? start;
            const [before, after] = [typed.slice(0, start), typed.slice(end)];
            event.preventDefault();
            if (endsAddress(pasted.trim())) {
              add(`${before}${pasted}${after}`);
              return;
            }
            // One address: bare where it is all there is, as "Name <address>" is pasted.
            const [one = ""] =
              before === "" && after === "" ? readAddresses(pasted) : [pasted];
            setTyped(`${before}${one}${after}`);
            caretTo(from, before.length + one.length);
          }}
          placeholder={
            people.length === 0 && edited === undefined
              ? t`Add recipient`
              : undefined
          }
          ref={field}
          spellCheck={false}
          type="text"
          value={typed}
          {...stylex.props(
            styles.typing,
            people.length > 0 && typed === "" && styles.waiting
          )}
        />
        {people.slice(at).map(chip)}
      </fieldset>
      {onClose === undefined ? null : (
        <span {...stylex.props(styles.end, styles.removes)}>
          <Button
            aria-label={
              people.length === 0
                ? t`Remove ${name}`
                : t`Remove ${name} and all recipients`
            }
            onClick={() => {
              setTyped("");
              onClose();
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={XIcon} />
          </Button>
        </span>
      )}
      {note === undefined ? null : (
        <p
          id={noteId}
          {...stylex.props(styles.error, !note.wrong && styles.hint)}
        >
          {note.text}
        </p>
      )}
    </div>
  );
};

/** Opens a line; it takes focus as it comes back for a line closed by hand. */
const AddLine = ({
  name,
  takesFocus,
  onOpen,
}: {
  name: string;
  takesFocus: object | undefined;
  onOpen: () => void;
}) => {
  const button = useTakesFocus<HTMLButtonElement>(takesFocus);
  return (
    <Button onClick={onOpen} ref={button} size="xs" variant="ghost">
      {`+ ${name}`}
    </Button>
  );
};

/**
 * An envelope as rows: From, To, and Cc and Bcc once they are wanted, one or
 * both. From ends with a quiet button for each line not there; a line with
 * people on it is there from the start, and each can be taken away again.
 */
export const EnvelopeRows = ({
  from,
  people,
  open,
  knows,
  onPeople,
  onLine,
  onTidy,
  onTouch,
}: EnvelopeProps) => {
  const names = useLineNames();
  // What was pressed last: the line opened takes the caret, the one closed gives it to its button.
  const [landing, setLanding] = useState<{ line: Copy; open: boolean }>();
  const envelope = useRef<HTMLDivElement>(null);
  const tidy = useEffectEvent(onTidy);
  useEffect(
    () =>
      envelope.current === null
        ? undefined
        : watchLeaving(envelope.current, () => {
            tidy();
          }),
    []
  );
  const show = (line: Copy, shown: boolean) => {
    onLine(line, shown);
    setLanding({ line, open: shown });
  };
  const addable = copies.filter((line) => !open.includes(line));
  const row = { people, knows, onPeople, onTouch };
  return (
    <div ref={envelope} {...stylex.props(styles.envelope)}>
      <FromRow
        adds={
          addable.length === 0 ? null : (
            <span {...stylex.props(styles.end, styles.adds)}>
              {addable.map((line) => (
                <AddLine
                  key={line}
                  name={names[line]}
                  onOpen={() => {
                    show(line, true);
                  }}
                  takesFocus={
                    landing?.line === line && !landing.open
                      ? landing
                      : undefined
                  }
                />
              ))}
            </span>
          )
        }
        from={from}
      />
      <PeopleRow {...row} line="to" />
      {copies.map((line) => (
        <CollapsibleSection key={line} open={open.includes(line)}>
          <PeopleRow
            {...row}
            line={line}
            onClose={() => {
              show(line, false);
            }}
            takesFocus={
              landing?.line === line && landing.open ? landing : undefined
            }
          />
        </CollapsibleSection>
      ))}
    </div>
  );
};
