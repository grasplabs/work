import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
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
import type { ComponentProps, ReactNode } from "react";

import { popup } from "./popup.styles.ts";

// A setting that reads as a sentence, each word of it that can change on a
// quiet ground of its own where it stands: pressed for a few choices, or
// typed over, as the fields beside it are and with their corners. In a
// finger's reach on a touch screen, and at a size its browser doesn't zoom
// in on.

const COARSE = media.pointerCoarse;
const HOVER = media.hover;

const styles = stylex.create({
  sentence: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: space["1"],
    minWidth: 0,
    fontFamily: font.sans,
    fontSize: { default: font.textSm, [COARSE]: size.inputTextTouch },
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  // As tall as its line, or a finger.
  word: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
    minHeight: { default: size.controlXs, [COARSE]: size.tapTarget },
    margin: 0,
    paddingBlock: 0,
    paddingInline: space["2"],
    borderWidth: 0,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: {
      default: colors.muted,
      ":hover": {
        default: null,
        [HOVER]: { default: colors.accentActive, ":disabled": colors.muted },
      },
      ":is([aria-expanded=true])": colors.accentActive,
    },
    color: "inherit",
    font: "inherit",
    textAlign: "start",
    overflowWrap: "anywhere",
    cursor: { default: "pointer", ":disabled": "default" },
  },
  strong: { fontWeight: font.weightMedium },
  // What nobody changes stands as high as the words that can be.
  still: {
    display: "inline-flex",
    alignItems: "center",
    minHeight: { default: size.controlXs, [COARSE]: size.tapTarget },
  },
  plain: { color: colors.mutedForeground },
  // Two that belong together, on one line whatever its room: what is typed gives way.
  pair: {
    display: "inline-flex",
    alignItems: "center",
    columnGap: space["1"],
    minWidth: 0,
    maxWidth: "100%",
  },
  field: {
    boxSizing: "content-box",
    flexShrink: 1,
    maxWidth: "100%",
    minWidth: "2ch",
    height: { default: size.controlXs, [COARSE]: size.tapTarget },
    margin: 0,
    paddingBlock: 0,
    paddingInline: space["2"],
    // A field's own edge, drawn inside as the others' is; one in forced colours.
    borderWidth: { default: 0, [media.forcedColors]: 1 },
    borderStyle: "solid",
    borderColor: "currentColor",
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    outline: "none",
    boxShadow: {
      default: `inset 0 0 0 1px ${colors.input}`,
      ":focus": size.inputFocus,
      ":is([aria-invalid=true])": `inset 0 0 0 1px ${colors.destructive}`,
      ":read-only": "none",
    },
    backgroundColor: { default: colors.inputBg, ":read-only": colors.muted },
    color: "inherit",
    font: "inherit",
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    textOverflow: "ellipsis",
    "::placeholder": { color: colors.mutedForeground, opacity: 1 },
  },
  // As wide as what it holds: a place in a sentence, not a column.
  wide: (count: number) => ({ width: `calc(${String(count)}ch + 3px)` }),
});

/** A sentence of words to change; a part that needs a line of its own takes the whole of one. */
export const Sentence = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.sentence)}>{children}</div>
);

/** A word and the way to another in its place, `after` it: never parted by the end of a line. */
export const WordPair = ({
  children,
  after,
}: {
  children: ReactNode;
  after: ReactNode;
}) => (
  <span {...stylex.props(styles.pair)}>
    {children}
    {after}
  </span>
);

/** A word of a sentence nobody changes; `quiet` for one that only joins others. */
export const PlainWord = ({
  children,
  quiet = false,
}: {
  children: string;
  quiet?: boolean;
}) => (
  <span {...stylex.props(styles.still, quiet ? styles.plain : styles.strong)}>
    {children}
  </span>
);

/** A word of a sentence that a press changes: what a list or a menu opens from. `strong` for what the sentence is about. */
export const Word = ({
  children,
  strong = false,
  icon,
  ...rest
}: Omit<ComponentProps<"button">, "type" | "className" | "style"> & {
  strong?: boolean;
  /** What kind of thing it names, before it. */
  icon?: IconData;
}) => (
  <button
    type="button"
    {...rest}
    {...stylex.props(styles.word, focusRing, strong && styles.strong)}
  >
    {icon === undefined ? null : <Icon icon={icon} />}
    {children}
  </button>
);

/** A word of a sentence that is one of a few: `label` says what it settles, to a screen reader. */
export const ChoiceWord = <Value extends string>({
  label,
  value,
  shown,
  choices,
  locked,
  strong,
  onChoice,
}: {
  label: string;
  value: Value;
  /** What it says in the sentence, where that isn't the choice's own words. */
  shown?: string;
  choices: readonly { readonly value: Value; readonly label: string }[];
  locked: boolean;
  strong?: boolean;
  onChoice: (value: Value) => void;
}) => {
  const words =
    shown ?? choices.find((each) => each.value === value)?.label ?? value;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={locked}>
        <Word
          aria-label={`${label}: ${words}`}
          disabled={locked}
          strong={strong}
        >
          {words}
        </Word>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" style={popup.compact}>
        <DropdownMenuRadioGroup
          onValueChange={(picked) => {
            const next = choices.find((each) => each.value === picked);
            if (next !== undefined && next.value !== value) {
              onChoice(next.value);
            }
          }}
          value={value}
        >
          {choices.map((each) => (
            <DropdownMenuRadioItem
              closeOnSelect
              key={each.value}
              value={each.value}
            >
              {each.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** A word of a sentence to type over: all of it is marked as it takes focus, and it grows with what it holds. */
export const TypedWord = ({
  value,
  placeholder = "",
  focused = false,
  ...rest
}: Omit<ComponentProps<"input">, "className" | "style" | "size"> & {
  value: string;
  placeholder?: string;
  /** Takes focus as it comes: someone just asked for it. */
  focused?: boolean;
}) => (
  <input
    autoComplete="off"
    onFocus={(event) => {
      event.target.select();
    }}
    placeholder={placeholder}
    ref={(element) => {
      if (focused) {
        element?.focus();
      }
    }}
    value={value}
    {...rest}
    {...stylex.props(
      styles.field,
      styles.wide(
        Math.min(Math.max((value === "" ? placeholder : value).length, 2), 28)
      )
    )}
  />
);
