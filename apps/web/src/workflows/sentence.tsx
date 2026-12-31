import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { ControlTooltip } from "@grasp-os/ui/components/tooltip";
import { Icon, TagIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing, tapTargetAfter } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createContext, use } from "react";
import type { ComponentProps, ReactNode } from "react";

import { popup } from "./popup.styles.ts";

// A setting that reads as a sentence, each word of it that can change on a
// quiet ground of its own where it stands: pressed for a few choices, or
// typed over, as the fields beside it are and with their corners. In a
// finger's reach on a touch screen, and at a size its browser doesn't zoom
// in on. Set in a field's well (a rule's frame, who is asked), every word of
// it stands a space-1 in from the well's edge, so the well is a field's
// height and each word's target a finger's all the same.

const COARSE = media.pointerCoarse;
const HOVER = media.hover;

/** A word's height in a well: a line's, or on a touch screen what a 44px well leaves it. */
const wellHeight = {
  default: size.controlXs,
  [COARSE]: `calc(${size.tapTarget} - 2 * ${space["1"]})`,
};

/** Whether the sentence stands in a field's well. */
const InWell = createContext(false);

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
    // A tint over whatever it stands on, so it lifts off a dark card too.
    backgroundColor: {
      default: colors.accent,
      ":hover": {
        default: null,
        [HOVER]: { default: colors.accentActive, ":disabled": colors.accent },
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
  // In a field's well: as tall as the well leaves it.
  inWell: { position: "relative", minHeight: wellHeight },
  stillInWell: { minHeight: wellHeight },
  // First in a well, it starts as far in from its edge as a pressed word does.
  startsWell: { paddingInlineStart: space["2"] },
  fieldInWell: { height: wellHeight },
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
    // On the same quiet ground as the words beside it, so a sentence reads
    // as one: a field's own ground and ring only while it is typed in. An
    // edge in forced colours.
    borderWidth: { default: 0, [media.forcedColors]: 1 },
    borderStyle: "solid",
    borderColor: "currentColor",
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    outline: "none",
    boxShadow: {
      default: "none",
      ":focus": size.inputFocus,
      ":is([aria-invalid=true])": `inset 0 0 0 1px ${colors.destructive}`,
      ":read-only": "none",
    },
    backgroundColor: {
      default: colors.accent,
      ":hover": { default: null, [HOVER]: colors.accentActive },
      ":focus": colors.inputBg,
      ":read-only": colors.muted,
    },
    cursor: { default: "text", ":read-only": "default" },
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

/**
 * A sentence of words to change; a part that needs a line of its own takes
 * the whole of one. `inWell` where it stands in a field's well, a space-1 in
 * from its edge (a rule's frame).
 */
export const Sentence = ({
  children,
  inWell = false,
}: {
  children: ReactNode;
  inWell?: boolean;
}) => (
  <InWell value={inWell}>
    <div {...stylex.props(styles.sentence)}>{children}</div>
  </InWell>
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

/** A word of a sentence nobody changes; `quiet` for one that only joins others, `starts` for a sentence's first. */
export const PlainWord = ({
  children,
  quiet = false,
  starts = false,
}: {
  children: string;
  quiet?: boolean;
  starts?: boolean;
}) => (
  <span
    {...stylex.props(
      styles.still,
      use(InWell) && [styles.stillInWell, starts && styles.startsWell],
      quiet ? styles.plain : styles.strong
    )}
  >
    {children}
  </span>
);

/**
 * A word of a sentence that a press changes: what a list or a menu opens
 * from. `strong` for what the sentence is about. Only an `icon`, it is named
 * by its `aria-label` and says what it does in a `tooltip`.
 */
export const Word = ({
  children,
  strong = false,
  inWell = false,
  icon,
  tooltip,
  ...rest
}: Omit<ComponentProps<"button">, "type" | "className" | "style"> & {
  strong?: boolean;
  /** It stands in a field's well, a space-1 in from its edge (who is asked), as every word of a Sentence `inWell` does. */
  inWell?: boolean;
  /** What kind of thing it names, before it. */
  icon?: IconData;
  tooltip?: string;
}) => {
  const well = use(InWell) || inWell;
  return (
    <ControlTooltip iconOnly={children === undefined} tooltip={tooltip}>
      <button
        type="button"
        {...rest}
        {...stylex.props(
          styles.word,
          strong && styles.strong,
          well && [styles.inWell, tapTargetAfter],
          focusRing
        )}
      >
        {icon === undefined ? null : <Icon icon={icon} />}
        {children}
      </button>
    </ControlTooltip>
  );
};

/**
 * In a value's place, the way to data instead (what a list opens from): a
 * word of the sentence on its ground and at its height, only the mark data
 * has everywhere. `label` names what it fills.
 */
export const ChooseDataWord = ({
  label,
  ...rest
}: Omit<
  ComponentProps<typeof Word>,
  "children" | "icon" | "tooltip" | "aria-label"
> & { label: string }) => {
  const { t } = useLingui();
  const choose = t`Choose data`;
  return (
    <Word
      aria-label={`${label}: ${choose}`}
      icon={TagIcon}
      tooltip={choose}
      {...rest}
    />
  );
};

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
      use(InWell) && styles.fieldInWell,
      styles.wide(
        Math.min(Math.max((value === "" ? placeholder : value).length, 2), 28)
      )
    )}
  />
);
