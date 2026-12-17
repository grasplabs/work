import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Text } from "@grasp-os/ui/components/text";
import { ChevronDownIcon, Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { focusRing, tapTarget, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";
import type { FocusEvent, ReactNode } from "react";

import { CollapsibleSection } from "../home/collapsible-section.tsx";
import { mailboxes } from "./fixtures.ts";
import type { Envelope } from "./fixtures.ts";
import { envelopeOf, isAddress } from "./look-state.ts";
import type { Line, Look } from "./look-state.ts";
import { useTakesFocus } from "./use-takes-focus.ts";

// Who a mail goes out from and who gets it, always to be changed where it
// is read. One grid of rows: the line's name in a narrow column, what
// stands on it beside that, and the line's own buttons at its end. From is
// a chip as the people are, so every row has the same height and edges. Cc
// and Bcc are rows only while they are used.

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
  slot: {
    display: "inline-flex",
    alignItems: "center",
    minWidth: 0,
    minHeight: lineHeight,
    // Always leaves the caret its place beside it.
    maxWidth: `calc(100% - ${space["2"]})`,
  },
  pill: { display: "inline-flex", minWidth: 0, borderRadius: radius.full },
  // An address that isn't one yet: kept to be seen and put right, as Damsko's TagsInput does.
  wrong: {
    outlineWidth: size.hairline,
    outlineStyle: { default: "solid", [media.forcedColors]: "dashed" },
    outlineColor: colors.destructive,
    outlineOffset: `calc(-1 * ${size.hairline})`,
  },
  // The mailbox, drawn as Damsko's label Badge with its remove button is:
  // the same height, room, corner and ground, with the menu's chevron in
  // the button's place. Nothing of it moves or grows as the menu opens.
  mailbox: {
    [iconVars.size]: size.badgeIcon,
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    boxSizing: "border-box",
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
    fontWeight: font.weightMedium,
    color: colors.foreground,
    backgroundColor: {
      default: colors.badgeSecondary,
      ":hover": { default: null, [media.hover]: colors.toggleBgPressedHover },
      ":is([aria-expanded=true])": colors.toggleBgPressedHover,
    },
    outline: {
      default: "none",
      [media.forcedColors]: "1px solid currentColor",
    },
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  mailboxName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  chevron: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: size.iconSm,
    color: colors.mutedForeground,
  },
  hint: {
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  option: { display: "grid" },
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

/** What an envelope takes: whose it is, and how it was made ready. */
interface EnvelopeProps {
  look: Look;
  /** The mail or the action it is on. */
  id: string;
  ready: Envelope;
}

const lineWords: Record<Line, string> = { to: "To", cc: "Cc", bcc: "Bcc" };

/** The mailbox it goes out from, and the way to send it from another. */
const FromRow = ({ look, id, ready }: EnvelopeProps) => {
  const { from } = envelopeOf(look, id, ready);
  return (
    <div {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.label)}>
        <Text as="span" color="muted" size="sm">
          From
        </Text>
      </span>
      <div {...stylex.props(styles.value)}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              aria-label={`From: ${from}`}
              type="button"
              {...stylex.props(styles.mailbox, focusRing)}
            >
              <span aria-hidden="true" {...stylex.props(tapTarget)} />
              <span {...stylex.props(styles.mailboxName)}>{from}</span>
              <span {...stylex.props(styles.chevron)}>
                <Icon icon={ChevronDownIcon} />
              </span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup
              onValueChange={(next: string) => {
                look.change({ do: "address", id, changed: { from: next } });
              }}
              value={from}
            >
              {mailboxes.map(({ address, kind }) => (
                <DropdownMenuRadioItem
                  closeOnSelect
                  key={address}
                  label={address}
                  value={address}
                >
                  <span {...stylex.props(styles.option)}>
                    <span>{address}</span>
                    <span {...stylex.props(styles.hint)}>{kind}</span>
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
};

/** Several addresses in one go, as they are pasted: split by commas, semicolons or lines. */
const split = (written: string): string[] =>
  written
    .split(/[,;\r\n]+/u)
    .map((each) => each.trim())
    .filter((each) => each !== "");

/** How a line that may go goes: for good, with the caret sent back, or because it was left empty. */
interface Closing {
  onClose: () => void;
  onLeave: () => void;
}

/**
 * The people on one line: each with a way to take them off, and room to
 * type the next. Enter, a comma or leaving the field adds what was typed.
 * Backspace in the empty field takes the last one off; one that isn't a
 * full address yet goes back into the field, to be put right. With nobody
 * on it, Backspace, Escape, leaving it or its own button closes a line
 * that may go (`closing`).
 */
const PeopleRow = ({
  look,
  id,
  ready,
  line,
  takesFocus = false,
  closing,
  adds,
}: EnvelopeProps & {
  line: Line;
  /** Whether the caret goes to it as it shows. */
  takesFocus?: boolean;
  closing?: Closing;
  /** The lines that can still be opened, at this one's end. */
  adds?: ReactNode;
}) => {
  const fieldId = useId();
  const [typed, setTyped] = useState("");
  const row = useRef<HTMLDivElement>(null);
  const field = useTakesFocus<HTMLInputElement>(takesFocus);
  const people = envelopeOf(look, id, ready)[line];
  const keep = (next: readonly string[]) => {
    look.change({ do: "address", id, changed: { [line]: next } });
  };
  const add = (written: string) => {
    const known = new Set(people.map((each) => each.toLowerCase()));
    const added = split(written).filter((each) => {
      const isNew = !known.has(each.toLowerCase());
      known.add(each.toLowerCase());
      return isNew;
    });
    if (added.length > 0) {
      keep([...people, ...added]);
    }
    setTyped("");
  };
  /** Focus left the field or the line's button, and not for another window: the line goes only as all of it is left. */
  const leave = (event: FocusEvent<HTMLElement>) => {
    const within =
      event.relatedTarget instanceof Node &&
      row.current?.contains(event.relatedTarget) === true;
    if (document.activeElement === event.currentTarget) {
      return;
    }
    if (split(typed).length > 0) {
      add(typed);
    } else if (people.length === 0 && !within) {
      closing?.onLeave();
    }
  };
  return (
    <div ref={row} {...stylex.props(styles.row)}>
      <label htmlFor={fieldId} {...stylex.props(styles.label)}>
        <Text as="span" color="muted" size="sm">
          {lineWords[line]}
        </Text>
      </label>
      <fieldset aria-label={lineWords[line]} {...stylex.props(styles.value)}>
        {people.map((each) => {
          const wrong = !isAddress(each);
          return (
            <span key={each} {...stylex.props(styles.slot)}>
              <span {...stylex.props(styles.pill, wrong && styles.wrong)}>
                <Badge
                  onRemove={() => {
                    keep(people.filter((other) => other !== each));
                    field.current?.focus({ preventScroll: true });
                  }}
                  variant="secondary"
                >
                  {each}
                </Badge>
              </span>
              {wrong ? (
                <span {...stylex.props(visuallyHidden)}>
                  , not a full address
                </span>
              ) : null}
            </span>
          );
        })}
        <input
          aria-label={`Add to ${lineWords[line]}`}
          autoComplete="off"
          id={fieldId}
          inputMode="email"
          onBlur={leave}
          onChange={({ currentTarget }) => {
            const { value } = currentTarget;
            if (/[,;]/u.test(value)) {
              add(value);
            } else {
              setTyped(value);
            }
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) {
              return;
            }
            const last = people.at(-1);
            if (event.key === "Enter" && typed.trim() !== "") {
              event.preventDefault();
              add(typed);
            } else if (event.key === "Escape" && typed !== "") {
              event.stopPropagation();
              setTyped("");
            } else if (event.key === "Escape" && last === undefined) {
              event.stopPropagation();
              closing?.onClose();
            } else if (
              event.key === "Backspace" &&
              typed === "" &&
              // Held down to clear what was typed, it stops there.
              !event.repeat
            ) {
              event.preventDefault();
              if (last === undefined) {
                closing?.onClose();
              } else {
                keep(people.slice(0, -1));
                setTyped(isAddress(last) ? "" : last);
              }
            }
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text");
            if (split(pasted).length > 1) {
              event.preventDefault();
              add(`${typed}${pasted}`);
            }
          }}
          placeholder={people.length === 0 ? "Add recipient" : undefined}
          ref={field}
          spellCheck={false}
          type="text"
          value={typed}
          {...stylex.props(
            styles.typing,
            people.length > 0 && typed === "" && styles.waiting
          )}
        />
      </fieldset>
      {closing === undefined ? (
        adds
      ) : (
        <span {...stylex.props(styles.end, styles.removes)}>
          <Button
            aria-label={`Remove ${lineWords[line]}`}
            onBlur={leave}
            onClick={() => {
              setTyped("");
              keep([]);
              closing.onClose();
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={XIcon} />
          </Button>
        </span>
      )}
    </div>
  );
};

/** Opens a line; it takes focus as it comes back for a line closed by hand. */
const AddLine = ({
  line,
  takesFocus,
  onOpen,
}: {
  line: Line;
  takesFocus: boolean;
  onOpen: () => void;
}) => {
  const button = useTakesFocus<HTMLButtonElement>(takesFocus);
  return (
    <Button onClick={onOpen} ref={button} size="xs" variant="ghost">
      {`+ ${lineWords[line]}`}
    </Button>
  );
};

/**
 * Runs something now, or once the pointer is let go: a line that closes
 * under a press would move the button pressed from under it, and lose it.
 */
const useAfterPress = () => {
  const pressed = useRef(false);
  useEffect(() => {
    const press = () => {
      pressed.current = true;
    };
    const release = () => {
      pressed.current = false;
    };
    const options = { capture: true };
    document.addEventListener("pointerdown", press, options);
    document.addEventListener("pointerup", release, options);
    document.addEventListener("pointercancel", release, options);
    return () => {
      document.removeEventListener("pointerdown", press, options);
      document.removeEventListener("pointerup", release, options);
      document.removeEventListener("pointercancel", release, options);
    };
  }, []);
  return (run: () => void) => {
    if (pressed.current) {
      document.addEventListener("pointerup", run, { once: true });
    } else {
      run();
    }
  };
};

const copies = ["cc", "bcc"] as const;
type Copy = (typeof copies)[number];

/**
 * An envelope as rows: From, To, and Cc and Bcc once they are wanted. To
 * ends with a quiet button for each line not there; a line with people on
 * it is there from the start, and each can be taken away again.
 */
export const EnvelopeRows = (props: EnvelopeProps) => {
  const envelope = envelopeOf(props.look, props.id, props.ready);
  const [open, setOpen] = useState<readonly Copy[]>(() =>
    copies.filter((line) => envelope[line].length > 0)
  );
  // What was pressed last: the line opened takes the caret, the one closed gives it to its button.
  const [opened, setOpened] = useState<Copy>();
  const [closed, setClosed] = useState<Copy>();
  const afterPress = useAfterPress();
  const without = (line: Copy) => {
    setOpen((was) => was.filter((each) => each !== line));
    setOpened(undefined);
  };
  const addable = copies.filter((line) => !open.includes(line));
  return (
    <div {...stylex.props(styles.envelope)}>
      <FromRow {...props} />
      <PeopleRow
        {...props}
        adds={
          addable.length === 0 ? null : (
            <span {...stylex.props(styles.end, styles.adds)}>
              {addable.map((line) => (
                <AddLine
                  key={line}
                  line={line}
                  onOpen={() => {
                    setOpen([...open, line]);
                    setOpened(line);
                    setClosed(undefined);
                  }}
                  takesFocus={closed === line}
                />
              ))}
            </span>
          )
        }
        line="to"
      />
      {copies.map((line) => (
        <CollapsibleSection key={line} open={open.includes(line)}>
          <PeopleRow
            {...props}
            closing={{
              onClose: () => {
                without(line);
                setClosed(line);
              },
              onLeave: () => {
                afterPress(() => {
                  without(line);
                  setClosed(undefined);
                });
              },
            }}
            line={line}
            takesFocus={opened === line}
          />
        </CollapsibleSection>
      ))}
    </div>
  );
};
