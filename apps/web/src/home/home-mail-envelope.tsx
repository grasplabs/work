import type { HomeRecipients } from "@grasp-os/shared/home-preferences";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { focusRing, tapTarget } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type {
  PointerEvent as ReactPointerEvent,
  ReactNode,
  RefObject,
} from "react";
import { flushSync } from "react-dom";

import { followPointer } from "../frame/panels/floating.ts";
import { CollapsibleSection } from "./collapsible-section.tsx";
import {
  copies,
  endsAddress,
  lines,
  problemOf,
  readAddresses,
  withAddresses,
} from "./home-recipients.ts";
import type { Copy, Line } from "./home-recipients.ts";
import { useTakesFocus } from "./use-takes-focus.ts";
import { watchLeaving } from "./watch-leaving.ts";

// Who gets a reply and who it goes out from, changed where it is read,
// under the reply itself. One grid of rows: the line's name in a narrow
// column, what stands on it beside that, and the line's own buttons at its
// end. From comes last and is words alone, as a reply goes out from the
// mailbox its mail came to. Cc and Bcc are rows only while they are used.
//
// A name moves to another line: dragged there with a mouse, onto the line
// or its button where it isn't there yet, or through the menu a press on it opens,
// which is the way with the keys and on a phone. A finger scrolls the page,
// so it never drags.

/** One line of an envelope: its name, each chip on it and the field share this height. */
const lineHeight = {
  default: size.controlXs,
  [media.maxSmOrCoarse]: size.controlDefault,
};

const styles = stylex.create({
  envelope: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  // Its name stands on the line of the words over it.
  row: {
    display: "grid",
    gridTemplateColumns: "2.75rem minmax(0, 1fr) auto",
    alignItems: "start",
    minWidth: 0,
    paddingBlock: size.hairline,
    paddingInline: `calc(${space["4"]} + ${size.hairline})`,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    transitionProperty: "background-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  /** Where the name being dragged would go. */
  lit: { backgroundColor: colors.bubbleTinted },
  mailbox: { display: "flex", alignItems: "center", minHeight: lineHeight },
  // A name under the pointer, over all it passes: on the card's own ground,
  // as its own is see-through, and hung a little below the pointer, so the
  // line or the button it is aimed at can be read.
  lifted: {
    backgroundColor: colors.card,
    backgroundImage: `linear-gradient(${colors.badgeSecondary}, ${colors.badgeSecondary})`,
    marginBlockStart: space["3"],
    position: "absolute",
    zIndex: 2,
    left: 0,
    top: 0,
    width: "max-content",
    paddingInlineEnd: space.badgeLabelPadding,
    boxShadow: shadow.md,
    pointerEvents: "none",
  },
  at: (x: number, y: number) => ({ transform: `translate(${x}px, ${y}px)` }),
  /** Its place on the line it came from. */
  leaves: { opacity: 0.4 },
  add: {
    display: "inline-flex",
    borderRadius: radius.full,
    transitionProperty: "background-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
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
  // A phone has them on a line of their own, as the address needs its own.
  adds: {
    gridColumn: { default: null, [media.maxSm]: "2 / -1" },
    marginInlineStart: {
      default: space["2"],
      [media.maxSm]: `calc(-1 * ${space["3"]})`,
    },
    marginInlineEnd: `calc(-1 * ${space["3"]})`,
  },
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
  // No cross at its end, so its room is the same on both sides: a finger
  // takes someone off through the menu, with no small target beside it.
  pressable: {
    paddingInlineEnd: {
      default: space["1"],
      [media.maxSmOrCoarse]: space.badgeLabelPadding,
    },
  },
  crossed: { display: { default: null, [media.maxSmOrCoarse]: "none" } },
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
  person: {
    position: "relative",
    display: "inline-flex",
    cursor: { default: "pointer", [media.hover]: "grab" },
    userSelect: "none",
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
  /** Puts someone on another line than the one they are on. */
  onMove: (address: string, from: Line, line: Line) => void;
  /** Names the draft and the conversation it is of: another ends a drag. */
  version: string;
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
      <div {...stylex.props(styles.mailbox)}>
        {from === undefined ? null : (
          <Text as="span" color="muted" size="sm" truncate>
            <span title={from}>{from}</span>
          </Text>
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

/** A press on a name, which may drag it; `onDrag` hears that it does. */
type Lift = (event: ReactPointerEvent<HTMLElement>, onDrag: () => void) => void;

/** A name on a line, and the lines it can go to: a press opens them as a menu, a drag takes it there. */
const Name = ({
  address,
  line,
  takesFocus,
  onLift,
  onMove,
  onRemove,
}: {
  address: string;
  /** The line it is on. */
  line: Line;
  takesFocus: object | undefined;
  onLift: Lift;
  onMove: (line: Line) => void;
  onRemove: () => void;
}) => {
  const { t } = useLingui();
  const names = useLineNames();
  const button = useTakesFocus<HTMLButtonElement>(takesFocus);
  const [open, setOpen] = useState(false);
  /** Whether letting go of the mouse here opens the menu: not after a drag, nor once the press closed it. */
  const opens = useRef(false);
  return (
    <DropdownMenu
      onOpenChange={(next, details) => {
        // A mouse's press may be the start of a drag: the menu waits for its end.
        if (next && details.event?.type === "pointerdown") {
          details.cancel();
        } else {
          setOpen(next);
        }
      }}
      open={open}
    >
      <DropdownMenuTrigger asChild>
        <button
          onClick={() => {
            if (opens.current) {
              opens.current = false;
              setOpen(true);
            }
          }}
          onPointerDown={(event) => {
            opens.current = !open;
            onLift(event, () => {
              opens.current = false;
            });
          }}
          ref={button}
          type="button"
          {...stylex.props(styles.bare, styles.person, styles.name, focusRing)}
        >
          <span aria-hidden="true" {...stylex.props(tapTarget)} />
          <span title={address} {...stylex.props(styles.name)}>
            {address}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{address}</DropdownMenuLabel>
          {lines
            .filter((each) => each !== line)
            .map((each) => {
              const name = names[each];
              return (
                <DropdownMenuItem
                  key={each}
                  onSelect={() => {
                    onMove(each);
                  }}
                >
                  {t({
                    message: `Move to ${name}`,
                    context: "puts someone on an email's To, Cc or Bcc line",
                  })}
                </DropdownMenuItem>
              );
            })}
          <DropdownMenuItem onSelect={onRemove}>{t`Remove`}</DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** One person on a line: an address, to move and to take off. One that can't get the mail is a press away from being put right. */
const Person = ({
  address,
  line,
  wrong,
  noteId,
  leaves,
  takesFocus,
  onEdit,
  onLift,
  onMove,
  onRemove,
}: {
  address: string;
  line: Line;
  wrong: boolean;
  /** What says what is wrong with it. */
  noteId: string;
  /** It is being dragged off the line. */
  leaves: boolean;
  /** It was just moved here. */
  takesFocus: object | undefined;
  onEdit: () => void;
  onLift: Lift;
  onMove: (line: Line) => void;
  onRemove: () => void;
}) => {
  const { t } = useLingui();
  return (
    <span {...stylex.props(styles.slot)}>
      <span
        {...stylex.props(
          styles.chip,
          wrong ? styles.wrong : styles.pressable,
          leaves && styles.leaves
        )}
      >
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
          <Name
            address={address}
            line={line}
            onLift={onLift}
            onMove={onMove}
            onRemove={onRemove}
            takesFocus={takesFocus}
          />
        )}
        <button
          aria-label={t`Remove ${address}`}
          onClick={onRemove}
          type="button"
          {...stylex.props(styles.takeOff, !wrong && styles.crossed, focusRing)}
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
 * Backspace, Escape or its own button closes a line that may go; with
 * people on it there is no such button, as one press would take them all off.
 */
const PeopleRow = ({
  people: all,
  knows,
  onPeople,
  onTouch,
  line,
  dragged,
  moved,
  takesFocus,
  onClose,
  onLift,
  onMove,
}: Pick<
  EnvelopeProps,
  "people" | "knows" | "onMove" | "onPeople" | "onTouch"
> & {
  line: Line;
  /** The name under the pointer, of whatever line. */
  dragged: Dragged | undefined;
  /** The name moved last, of whatever line. */
  moved: { address: string } | undefined;
  onLift: (address: string, line: Line, ...press: Parameters<Lift>) => void;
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
      leaves={dragged?.address === each && dragged.from === line}
      line={line}
      noteId={noteId}
      onEdit={() => {
        edit(people.indexOf(each));
      }}
      onLift={(...press) => {
        onLift(each, line, ...press);
      }}
      onMove={(to) => {
        onMove(each, line, to);
      }}
      onRemove={() => {
        keep(people.filter((other) => other !== each));
        field.current?.focus({ preventScroll: true });
      }}
      takesFocus={moved?.address === each ? moved : undefined}
      wrong={isWrong(each)}
    />
  );
  const at = edited?.at ?? people.length;
  return (
    <div
      data-envelope-line={line}
      {...stylex.props(styles.row, dragged?.to === line && styles.lit)}
    >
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
      {onClose === undefined || people.length > 0 ? null : (
        <span {...stylex.props(styles.end, styles.removes)}>
          <Button
            aria-label={t`Remove ${name}`}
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

/** Opens a line; it takes focus as it comes back for a line closed by hand. A name let go on it opens it too. */
const AddLine = ({
  line,
  lit,
  takesFocus,
  onOpen,
}: {
  line: Copy;
  lit: boolean;
  takesFocus: object | undefined;
  onOpen: () => void;
}) => {
  const button = useTakesFocus<HTMLButtonElement>(takesFocus);
  const name = useLineNames()[line];
  return (
    <span
      data-envelope-line={line}
      {...stylex.props(styles.add, lit && styles.lit)}
    >
      <Button onClick={onOpen} ref={button} size="xs" variant="ghost">
        {`+ ${name}`}
      </Button>
    </span>
  );
};

/** A press on a name, which a move makes a drag. */
interface Held {
  address: string;
  /** The line it is dragged from. */
  from: Line;
  /** The envelope it was picked up in: another that comes meanwhile ends it. */
  version: string;
  start: { pointerId: number; clientX: number; clientY: number };
  /** How far along the name the pointer is. */
  grip: number;
  /** Hears that it is dragged. */
  onDrag: () => void;
}

/** A name under the pointer. */
interface Dragged extends Pick<Held, "address" | "from"> {
  /** The other line it is over, where it would go. */
  to: Line | undefined;
  /** Where it is drawn, from the envelope's corner. */
  x: number;
  y: number;
}

/** Where a pointer is, on the screen. */
interface Point {
  clientX: number;
  clientY: number;
}

/** The line of `box` under a pointer: its row, or the button that opens it. */
const lineAt = (
  box: HTMLElement,
  { clientX, clientY }: Point
): Line | undefined => {
  const under = document
    .elementFromPoint(clientX, clientY)
    ?.closest<HTMLElement>("[data-envelope-line]");
  return under !== null && under !== undefined && box.contains(under)
    ? lines.find((line) => line === under.dataset.envelopeLine)
    : undefined;
};

/**
 * Drags a name from its line to the one it is let go on, the one lit then.
 * Nothing of the envelope changes meanwhile, and what is lit is worked out
 * again as the page scrolls under a pointer that rests; a line not there
 * yet opens as the name lands on it. Let go where something else came under
 * the pointer than was lit, it moves nobody. Escape, a pointer
 * the browser takes away, another draft or the card going ends the drag
 * with everyone where they were.
 */
const useDrag = ({
  envelope,
  version,
  onMove,
}: Pick<EnvelopeProps, "version" | "onMove"> & {
  envelope: RefObject<HTMLElement | null>;
}) => {
  const [held, setHeld] = useState<Held>();
  const [at, setAt] = useState<Pick<Dragged, "to" | "x" | "y">>();
  if (held !== undefined && held.version !== version) {
    setHeld(undefined);
    setAt(undefined);
  }
  /** The line under the pointer it would go to: none on its own. */
  const aimed = (box: HTMLElement, { from }: Held, pointer: Point) => {
    const over = lineAt(box, pointer);
    return over === from ? undefined : over;
  };
  const follow = useEffectEvent((by: Held, pointer: Point) => {
    const box = envelope.current;
    if (box !== null) {
      by.onDrag();
      const corner = box.getBoundingClientRect();
      const next = {
        to: aimed(box, by, pointer),
        x: pointer.clientX - corner.left - by.grip,
        y: pointer.clientY - corner.top,
      };
      // Lit at once: letting go right after goes by it.
      flushSync(() => {
        setAt(next);
      });
    }
  });
  const letGo = useEffectEvent((by?: Held, pointer?: Point) => {
    const box = envelope.current;
    setHeld(undefined);
    setAt(undefined);
    if (by !== undefined && pointer !== undefined && box !== null) {
      const to = aimed(box, by, pointer);
      if (to !== undefined && to === at?.to) {
        onMove(by.address, by.from, to);
      }
    }
  });
  useEffect(() => {
    if (held === undefined) {
      return nothing;
    }
    const listening = new AbortController();
    const { signal } = listening;
    /** Where the pointer was last, once it drags. */
    let last: Point | undefined;
    const stop = followPointer(
      held.start,
      (_dx, _dy, pointer) => {
        last = pointer;
        follow(held, pointer);
      },
      (_moved, pointer) => {
        letGo(held, pointer);
      }
    );
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape") {
          // The drag's own: what else listens for it stays as it is.
          event.preventDefault();
          event.stopPropagation();
          letGo();
        }
      },
      { capture: true, signal }
    );
    // Of whatever scrolls: a scroll doesn't bubble, so it is heard on its way down.
    window.addEventListener(
      "scroll",
      () => {
        if (last !== undefined) {
          follow(held, last);
        }
      },
      { capture: true, passive: true, signal }
    );
    return () => {
      stop();
      listening.abort();
    };
  }, [held]);
  const lift = (
    address: string,
    from: Line,
    ...[event, onDrag]: Parameters<Lift>
  ) => {
    if (event.button !== 0 || event.pointerType === "touch") {
      return;
    }
    const { pointerId, clientX, clientY } = event;
    const name = event.currentTarget.getBoundingClientRect();
    setHeld({
      address,
      from,
      version,
      start: { pointerId, clientX, clientY },
      grip: clientX - name.left,
      onDrag,
    });
  };
  const dragged: Dragged | undefined =
    held === undefined || at === undefined
      ? undefined
      : { address: held.address, from: held.from, ...at };
  return { dragged, lift };
};

/**
 * An envelope as rows: To, Cc and Bcc once they are wanted, one or both,
 * and From. From ends with a quiet button for each line not there; a line with
 * people on it is there from the start, and one with nobody on it can be
 * taken away again.
 */
export const EnvelopeRows = ({
  from,
  people,
  open,
  knows,
  onMove,
  onPeople,
  onLine,
  onTidy,
  onTouch,
  version,
}: EnvelopeProps) => {
  // What was pressed last: the line opened takes the caret, the one closed gives it to its button.
  const [landing, setLanding] = useState<{ line: Copy; open: boolean }>();
  /** Who was moved last: their name takes the focus it had on the line it left. */
  const [moved, setMoved] = useState<{ address: string }>();
  const envelope = useRef<HTMLDivElement>(null);
  const move = (address: string, left: Line, line: Line) => {
    onMove(address, left, line);
    setMoved({ address });
  };
  const { dragged, lift } = useDrag({ envelope, version, onMove: move });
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
  const row = {
    people,
    knows,
    dragged,
    moved,
    onLift: lift,
    onMove: move,
    onPeople,
    onTouch,
  };
  return (
    <div ref={envelope} {...stylex.props(styles.envelope)}>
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
      <FromRow
        adds={
          addable.length === 0 ? null : (
            <span {...stylex.props(styles.end, styles.adds)}>
              {addable.map((line) => (
                <AddLine
                  key={line}
                  line={line}
                  lit={dragged?.to === line}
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
      {dragged === undefined ? null : (
        <span
          aria-hidden="true"
          {...stylex.props(
            styles.chip,
            styles.lifted,
            styles.at(dragged.x, dragged.y)
          )}
        >
          {dragged.address}
        </span>
      )}
    </div>
  );
};
