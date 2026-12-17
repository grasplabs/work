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
import { Toggle } from "@grasp-os/ui/components/toggle";
import { ArrowRightIcon, ChevronDownIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRingInset, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { CollapsibleSection } from "../home/collapsible-section.tsx";
import { mailboxes } from "./fixtures.ts";
import type { Envelope } from "./fixtures.ts";
import { envelopeOf, isAddress } from "./look-state.ts";
import type { Line, Look } from "./look-state.ts";

// Who a mail goes out from and who gets it, always to be changed where it
// is read: a menu of the person's own mailboxes, and a field of people per
// line. The four directions of `/home-look` lay these out in four ways:
// one strip (1), labelled rows (2), one sentence that opens (3), and a grid
// with every line at hand (4).

/** Two lines side by side, where both have room for an address (a container query takes no var()). */
const paired = "@container (width >= 32rem)";

/** One line of an envelope: what it names, each person on it and the field share its height. */
const lineHeight = {
  default: size.controlXs,
  [media.maxSmOrCoarse]: size.controlDefault,
};

const styles = stylex.create({
  choice: {
    display: "inline-flex",
    alignItems: "center",
    minHeight: lineHeight,
    minWidth: 0,
    maxWidth: "100%",
    [ghostVars.ink]: colors.foreground,
  },
  // The menu's words stand on the line's own edge, its ground reaching past it.
  flush: { marginInline: `calc(-1 * ${space["3"]})` },
  hint: {
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  option: { display: "grid" },
  plain: { margin: 0, padding: 0, borderWidth: 0 },
  people: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    minHeight: lineHeight,
    minWidth: 0,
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
  typing: {
    flexGrow: 1,
    flexBasis: "auto",
    fieldSizing: "content",
    boxSizing: "border-box",
    minWidth: "3ch",
    maxWidth: "100%",
    height: lineHeight,
    margin: 0,
    paddingBlock: 0,
    paddingInline: space["1"],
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
  waiting: { flexBasis: 0, minWidth: space["1"], paddingInline: 0 },
  envelope: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    containerType: "inline-size",
  },
  line: {
    display: "flex",
    alignItems: "flex-start",
    columnGap: space["2"],
    minWidth: 0,
    paddingBlock: space["2"],
    paddingInline: space["4"],
  },
  // Closer together where several of them belong to one part.
  tight: { paddingBlock: space["1"] },
  wraps: { flexWrap: "wrap" },
  ruled: {
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  label: {
    display: "inline-flex",
    alignSelf: "flex-start",
    alignItems: "center",
    flexShrink: 0,
    minHeight: lineHeight,
  },
  // Who it is to, its name and its people as one: they wrap together.
  recipients: {
    display: "flex",
    columnGap: space["2"],
    flexGrow: 1,
    flexBasis: "13rem",
    minWidth: 0,
  },
  // Every row's label is as wide as the widest, so what they name lines up.
  labelColumn: { width: space["10"] },
  end: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    flexShrink: 0,
    minHeight: lineHeight,
    marginInlineStart: "auto",
  },
  // A taller control on the line adds no height to it.
  level: { marginBlock: `calc((${size.controlXs} - ${size.controlSm}) / 2)` },
  quiet: { [ghostVars.ink]: colors.mutedForeground },
  // Its words end on the line's own edge, and stand close together.
  adds: { gap: 0, marginInlineEnd: `calc(-1 * ${space["3"]})` },
  // The sentence of an envelope at rest: one press opens all of it.
  sentence: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    minHeight: size.controlLg,
    margin: 0,
    paddingBlock: space["1"],
    paddingInline: space["4"],
    borderWidth: 0,
    fontFamily: font.sans,
    textAlign: "start",
    color: colors.mutedForeground,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  strong: { color: colors.foreground },
  // On a narrow card the address it goes to is cut, never the one it is from.
  whole: { display: "block", flexShrink: 0 },
  shrinks: { display: "block", minWidth: 0, flexShrink: 1 },
  // Who is on copy gives way first, long before the address it goes to.
  copied: {
    display: "block",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: space["12"],
  },
  opened: { paddingBlockEnd: space["1"] },
  arrow: { display: "inline-flex", flexShrink: 0 },
  turned: { display: "inline-flex", transform: "rotate(180deg)" },
  pair: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [paired]: "minmax(0, 1fr) minmax(0, 1fr)",
    },
  },
  // The line between the two: under the first while they are stacked.
  first: {
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
    borderInlineEndWidth: { default: 0, [paired]: size.hairline },
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
    borderBlockEndWidth: { default: size.hairline, [paired]: 0 },
  },
});

/** One of a few, chosen from a menu that hangs off the choice itself. */
export const ChoiceMenu = ({
  label,
  value,
  options,
  onPick,
  variant = "ghost",
}: {
  label: string;
  value: string;
  options: readonly { value: string; hint?: string }[];
  onPick: (value: string) => void;
  variant?: "ghost" | "outline";
}) => (
  <span {...stylex.props(styles.choice, variant === "ghost" && styles.flush)}>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={`${label}: ${value}`} size="xs" variant={variant}>
          {value}
          <Icon icon={ChevronDownIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuRadioGroup onValueChange={onPick} value={value}>
          {options.map(({ value: each, hint }) => (
            <DropdownMenuRadioItem
              closeOnSelect
              key={each}
              label={each}
              value={each}
            >
              <span {...stylex.props(styles.option)}>
                <span>{each}</span>
                {hint === undefined ? null : (
                  <span {...stylex.props(styles.hint)}>{hint}</span>
                )}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  </span>
);

/** What every envelope takes: whose it is, and how it was made ready. */
interface EnvelopeProps {
  look: Look;
  /** The mail or the action it is on. */
  id: string;
  ready: Envelope;
}

/** The mailbox it goes out from, and the way to send it from another. */
const Sender = ({
  look,
  id,
  ready,
  variant,
}: EnvelopeProps & { variant?: "ghost" | "outline" }) => (
  <ChoiceMenu
    label="From"
    onPick={(from) => {
      look.change({ do: "address", id, changed: { from } });
    }}
    options={mailboxes.map(({ address, kind }) => ({
      value: address,
      hint: kind,
    }))}
    value={envelopeOf(look, id, ready).from}
    variant={variant}
  />
);

const FromLabel = ({ column = false }: { column?: boolean }) => (
  <span {...stylex.props(styles.label, column && styles.labelColumn)}>
    <Text as="span" color="muted" size="sm">
      From
    </Text>
  </span>
);

const lineWords: Record<Line, string> = { to: "To", cc: "Cc", bcc: "Bcc" };

/** Several addresses in one go, as they are pasted: split by commas, semicolons or lines. */
const split = (written: string): string[] =>
  written
    .split(/[,;\r\n]+/u)
    .map((each) => each.trim())
    .filter((each) => each !== "");

/**
 * The people on one line of an envelope: each with a way to take them off,
 * and room to type the next. Enter, a comma or leaving the field adds what
 * was typed; Backspace in the empty field takes the last one back into it,
 * to correct it. What isn't an address is kept and marked.
 */
const People = ({
  look,
  id,
  ready,
  line,
  hint,
  invites = false,
  takesFocus = false,
  column = false,
}: EnvelopeProps & {
  line: Line;
  /** What the empty line says. */
  hint?: string;
  /** Whether it says so beside people too. */
  invites?: boolean;
  /** Whether the caret goes to it as it shows. */
  takesFocus?: boolean;
  /** Whether its name stands in a column with the other lines'. */
  column?: boolean;
}) => {
  const fieldId = useId();
  const [typed, setTyped] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const people = envelopeOf(look, id, ready)[line];
  useLayoutEffect(() => {
    if (takesFocus) {
      field.current?.focus({ preventScroll: true });
    }
  }, [takesFocus]);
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
  return (
    <span {...stylex.props(styles.recipients)}>
      <label
        htmlFor={fieldId}
        {...stylex.props(styles.label, column && styles.labelColumn)}
      >
        <Text as="span" color="muted" size="sm">
          {lineWords[line]}
        </Text>
      </label>
      <fieldset
        aria-label={lineWords[line]}
        {...stylex.props(styles.plain, styles.people)}
      >
        {people.map((each) => {
          const wrong = !isAddress(each);
          return (
            <span key={each} {...stylex.props(styles.chip)}>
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
          onBlur={() => {
            add(typed);
          }}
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
            } else if (
              event.key === "Backspace" &&
              typed === "" &&
              last !== undefined
            ) {
              event.preventDefault();
              keep(people.slice(0, -1));
              setTyped(last);
            }
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text");
            if (split(pasted).length > 1) {
              event.preventDefault();
              add(`${typed}${pasted}`);
            }
          }}
          placeholder={people.length === 0 || invites ? hint : undefined}
          ref={field}
          spellCheck={false}
          type="text"
          value={typed}
          {...stylex.props(
            styles.typing,
            people.length > 0 && !invites && typed === "" && styles.waiting
          )}
        />
      </fieldset>
    </span>
  );
};

const copies = ["cc", "bcc"] as const;
type Copy = (typeof copies)[number];

/**
 * Direction 1, one calm strip: who it is from and who it is to. Cc and Bcc
 * wait as two quiet words at its end, and each opens its own line; a line
 * with people on it is open from the start.
 */
export const EnvelopeStrip = (props: EnvelopeProps) => {
  const envelope = envelopeOf(props.look, props.id, props.ready);
  const [open, setOpen] = useState<readonly Copy[]>(() =>
    copies.filter((line) => envelope[line].length > 0)
  );
  // The line opened by hand takes the caret; one that was there does not.
  const [asked, setAsked] = useState<Copy>();
  const closed = copies.filter((line) => !open.includes(line));
  return (
    <div
      {...stylex.props(
        styles.envelope,
        styles.ruled,
        open.length > 0 && styles.opened
      )}
    >
      <div {...stylex.props(styles.line, styles.wraps)}>
        <FromLabel />
        <Sender {...props} />
        <People {...props} hint="Add recipient" line="to" />
        {closed.length === 0 ? null : (
          <span {...stylex.props(styles.end, styles.quiet, styles.adds)}>
            {closed.map((line) => (
              <Button
                key={line}
                onClick={() => {
                  setOpen([...open, line]);
                  setAsked(line);
                }}
                size="xs"
                variant="ghost"
              >
                {`+ ${lineWords[line]}`}
              </Button>
            ))}
          </span>
        )}
      </div>
      {copies.map((line) => (
        <CollapsibleSection key={line} open={open.includes(line)}>
          <div {...stylex.props(styles.line, styles.tight)}>
            <People
              {...props}
              hint="Add recipient"
              line={line}
              takesFocus={asked === line}
            />
          </div>
        </CollapsibleSection>
      ))}
    </div>
  );
};

/**
 * Direction 2, the envelope as labelled rows with a hairline under each.
 * One toggle at the end of To shows and hides Cc and Bcc together; hidden,
 * it still counts who is on them.
 */
export const EnvelopeRows = (props: EnvelopeProps) => {
  const { cc, bcc } = envelopeOf(props.look, props.id, props.ready);
  const copied = cc.length + bcc.length;
  const [open, setOpen] = useState(copied > 0);
  const [asked, setAsked] = useState(false);
  return (
    <div {...stylex.props(styles.envelope)}>
      <div {...stylex.props(styles.line, styles.ruled)}>
        <FromLabel column />
        <Sender {...props} variant="outline" />
      </div>
      <div {...stylex.props(styles.line, styles.ruled)}>
        <People column {...props} hint="+ Add" invites line="to" />
        <span {...stylex.props(styles.end, styles.level)}>
          <Toggle
            onPressedChange={(pressed) => {
              setOpen(pressed);
              setAsked(pressed);
            }}
            pressed={open}
            size="sm"
          >
            {open || copied === 0 ? "Cc / Bcc" : `Cc / Bcc · ${copied}`}
          </Toggle>
        </span>
      </div>
      <CollapsibleSection open={open}>
        {copies.map((line) => (
          <div key={line} {...stylex.props(styles.line, styles.ruled)}>
            <People
              column
              {...props}
              hint="+ Add"
              invites
              line={line}
              takesFocus={asked && line === "cc"}
            />
          </div>
        ))}
      </CollapsibleSection>
    </div>
  );
};

/** Who is on copy, as the sentence says it; else where they would go. */
const copyWords = ({ cc, bcc }: Envelope): string => {
  const lines = [
    ...(cc.length > 0 ? [`Cc ${cc.join(", ")}`] : []),
    ...(bcc.length > 0 ? [`Bcc ${bcc.join(", ")}`] : []),
  ];
  return lines.length === 0 ? "Cc, Bcc" : lines.join(" · ");
};

/**
 * Direction 3, the envelope as one sentence: from whom, to whom, who is on
 * copy. A press anywhere on it opens every line in the same place, with
 * the caret where the next person goes; the chevron folds it again.
 */
export const EnvelopeSentence = (props: EnvelopeProps) => {
  const envelope = envelopeOf(props.look, props.id, props.ready);
  const [open, setOpen] = useState(false);
  const sentence = useRef<HTMLButtonElement>(null);
  const [folded, setFolded] = useState(false);
  // Folding it takes the chevron away, so focus goes back to the sentence.
  useLayoutEffect(() => {
    if (folded) {
      sentence.current?.focus({ preventScroll: true });
    }
  }, [folded]);
  const { from, to } = envelope;
  return (
    <div {...stylex.props(styles.envelope, styles.ruled)}>
      {open ? (
        <div {...stylex.props(styles.line)}>
          <FromLabel column />
          <Sender {...props} />
          <span {...stylex.props(styles.end, styles.quiet)}>
            <Button
              aria-expanded
              aria-label="Sender and recipients"
              onClick={() => {
                setOpen(false);
                setFolded(true);
              }}
              size="icon-xs"
              variant="ghost"
            >
              <span {...stylex.props(styles.turned)}>
                <Icon icon={ChevronDownIcon} />
              </span>
            </Button>
          </span>
        </div>
      ) : (
        <button
          aria-expanded={false}
          onClick={() => {
            setOpen(true);
            setFolded(false);
          }}
          ref={sentence}
          type="button"
          {...stylex.props(styles.sentence, focusRingInset)}
        >
          <Text as="span" color="muted" size="sm" style={styles.whole} truncate>
            From <span {...stylex.props(styles.strong)}>{from}</span>
          </Text>
          <span {...stylex.props(styles.arrow)}>
            <Icon icon={ArrowRightIcon} label="to" />
          </span>
          <Text as="span" size="sm" style={styles.shrinks} truncate>
            {to.length === 0 ? "nobody yet" : to.join(", ")}
          </Text>
          <Text
            as="span"
            color="muted"
            size="sm"
            style={styles.copied}
            truncate
          >
            {copyWords(envelope)}
          </Text>
          <span {...stylex.props(styles.end)}>
            <Icon icon={ChevronDownIcon} />
          </span>
        </button>
      )}
      <CollapsibleSection open={open}>
        <div {...stylex.props(styles.opened)}>
          {(["to", ...copies] as const).map((line) => (
            <div key={line} {...stylex.props(styles.line, styles.tight)}>
              <People
                column
                {...props}
                hint="Add recipient"
                line={line}
                takesFocus={line === "to"}
              />
            </div>
          ))}
        </div>
      </CollapsibleSection>
    </div>
  );
};

/**
 * Direction 4, every line at hand: To with the sender at its end, then Cc
 * and Bcc side by side as two open fields. Nothing to open first.
 */
export const EnvelopeGrid = (props: EnvelopeProps) => (
  <div {...stylex.props(styles.envelope, styles.ruled)}>
    <div {...stylex.props(styles.line, styles.wraps, styles.ruled)}>
      <People {...props} hint="Add recipient" line="to" />
      <span {...stylex.props(styles.end)}>
        <FromLabel />
        <Sender {...props} />
      </span>
    </div>
    <div {...stylex.props(styles.pair)}>
      {copies.map((line) => (
        <div
          key={line}
          {...stylex.props(styles.line, line === "cc" && styles.first)}
        >
          <People {...props} hint="Add recipient" line={line} />
        </div>
      ))}
    </div>
  </div>
);
