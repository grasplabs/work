import { useHighlightedTokens } from "@grasp-os/ui/components/code-block";
import {
  focusField,
  inputStyles,
  menuStyles,
  scrollbarHidden,
  visuallyHidden,
} from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { popup } from "@grasp-os/ui/lib/tokens.values";
import { isInvalid } from "@grasp-os/ui/lib/utils";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Popover, PopoverContent } from "@ui-sdk/react/popover";
import { Textarea } from "@ui-sdk/react/textarea";
import type { TextareaState } from "@ui-sdk/react/textarea";
import { textFieldAdapter } from "@ui-sdk/react/trigger-menu";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";

import { corners } from "./corners.stylex.ts";
import { methods, named } from "./formula-reading.ts";
import type { Method } from "./formula-reading.ts";
import {
  formulaSuggestions,
  nameRest,
  wordSnippet,
} from "./formula-suggestions.ts";
import type { FormulaSuggestion, FormulaWord } from "./formula-suggestions.ts";
import { HighlightedLines } from "./highlighted-expression.tsx";
import { useValueKindWords } from "./insert-data.tsx";
import type { ShownData } from "./insert-data.tsx";

// Where a formula is typed: a native text field with its words in the
// system's code colours, and under it the data, the methods and the few
// words of JavaScript that go on from what is typed (formula-suggestions.ts).
// The colours are the same words drawn once more over the field, whose own
// are then clear; until they load, or with the system's own colours forced,
// the field's words show. What it offers comes only as something is typed,
// or for Control+Space, and never among quoted words.

const FORCED = media.forcedColors;

/** What each method, and each word of JavaScript's own, comes to, in the reader's words. */
const useCodeWords = (): Record<Method | FormulaWord, string> => {
  const { t } = useLingui();
  return {
    trim: t`Without spaces around it`,
    trimStart: t`Without spaces at the start`,
    trimEnd: t`Without spaces at the end`,
    toLowerCase: t`In lowercase`,
    toUpperCase: t`In capitals`,
    textIncludes: t`Contains these words`,
    startsWith: t`Starts with these words`,
    endsWith: t`Ends with these words`,
    textIndexOf: t`Where these words start`,
    textLastIndexOf: t`Where these words last appear`,
    replace: t`Replace the first match`,
    replaceAll: t`Replace every match`,
    padStart: t`Pad text at the start`,
    padEnd: t`Pad text at the end`,
    textSlice: t`A part of the text`,
    split: t`Split into a list`,
    textAt: t`One character of it`,
    textConcat: t`With more text after it`,
    textLength: t`Number of characters`,
    listLength: t`Number of items`,
    listIncludes: t`Contains this item`,
    listIndexOf: t`Where this item stands`,
    listLastIndexOf: t`Where this item last appears`,
    listAt: t`One item of the list`,
    listSlice: t`A part of the list`,
    listConcat: t`With more items after it`,
    join: t`All items as one text`,
    map: t`Something from each item`,
    filter: t`Only the items that match`,
    some: t`Any item matches`,
    every: t`Every item matches`,
    find: t`The first item that matches`,
    findIndex: t`Where the first match stands`,
    flat: t`Flatten nested lists`,
    flatMap: t`Transform items and flatten results`,
    toSorted: t`A sorted copy`,
    toReversed: t`A copy in reverse order`,
    reduce: t`Combine items into one value`,
    toFixed: t`Rounded to 2 decimals, as text`,
    "JSON.stringify": t`Any value as JSON text`,
    "JSON.parse": t`The value in JSON text`,
    "Math.round": t`Round to the nearest integer`,
    "Math.floor": t`Round down to an integer`,
    "Math.ceil": t`Round up to an integer`,
    "Math.abs": t`Distance from zero`,
    "Math.trunc": t`Remove the decimal part`,
    "Math.min": t`The smallest number`,
    "Math.max": t`The largest number`,
    "Object.keys": t`List the field names`,
    "Object.values": t`List the field values`,
    "Object.entries": t`Pair field names with values`,
    "Array.isArray": t`Is this a list?`,
    "Date.parse": t`ISO date in milliseconds since 1970`,
    "Date.UTC": t`UTC date in milliseconds since 1970`,
    Number: t`Convert to a number`,
    String: t`Convert to text`,
    Boolean: t`Convert to true or false`,
    true: t`Yes`,
    false: t`No`,
    null: t`Nothing, left empty`,
    undefined: t`Nothing, not there`,
    typeof: t`What kind of value it is`,
  };
};

const linesHigh = (rows: number) =>
  `calc(${String(rows)} * ${font.textSmLine} + ${size.controlDefault} - ${font.textSmLine})`;

const styles = stylex.create({
  root: { position: "relative", minWidth: 0 },
  // What the field and the colours over it share to the letter, so each
  // letter of the one stands on the other's: a mono Textarea's.
  words: {
    boxSizing: "border-box",
    width: "100%",
    margin: 0,
    borderWidth: { default: 0, [FORCED]: 1 },
    borderStyle: "solid",
    paddingBlock: `calc((${size.controlDefault} - ${font.textSmLine}) / 2)`,
    paddingInline: space["3"],
    fontFamily: font.mono,
    fontSize: {
      default: font.textXs,
      [media.maxSmOrCoarse]: size.inputTextTouch,
    },
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    fontVariantLigatures: "none",
    letterSpacing: "normal",
    textAlign: "start",
    tabSize: 2,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  // Damsko's Textarea, growing with its words.
  field: {
    display: "block",
    minWidth: 0,
    maxHeight: size.textareaHeight,
    appearance: "none",
    borderColor: "currentColor",
    borderRadius: corners.field,
    cornerShape: radius.shape,
    backgroundColor: colors.inputBg,
    color: colors.foreground,
    caretColor: colors.foreground,
    resize: "none",
    fieldSizing: "content",
    "::selection": {
      backgroundColor: colors.inputSelection,
      color: colors.foreground,
    },
  },
  rows2: { minHeight: linesHigh(2) },
  rows3: { minHeight: linesHigh(3) },
  readOnly: {
    backgroundColor: colors.inputBgRead,
    color: colors.inputForegroundRead,
    boxShadow: {
      default: `inset 0 0 0 1px ${colors.input}`,
      ":focus-visible": size.inputFocusRead,
    },
  },
  // Its own words clear, under the coloured ones; the caret stays.
  clear: {
    WebkitTextFillColor: { default: "transparent", [FORCED]: "currentColor" },
  },
  colours: {
    position: "absolute",
    inset: 0,
    display: { default: "block", [FORCED]: "none" },
    overflow: "hidden",
    pointerEvents: "none",
    color: colors.foreground,
  },
  coloursReadOnly: { color: colors.inputForegroundRead },
  // As wide as the field, a few rows at a glance.
  panel: {
    width: "var(--anchor-width)",
    maxWidth: "none",
    maxHeight: "min(16rem, var(--available-height, 16rem))",
  },
  option: {
    display: "flex",
    alignItems: "baseline",
    width: "100%",
    borderWidth: 0,
    backgroundColor: "transparent",
    fontFamily: "inherit",
    fontSize: "inherit",
    lineHeight: "inherit",
    textAlign: "start",
    gap: space["2"],
  },
  name: { flexShrink: 0, maxWidth: "60%" },
  cut: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  quiet: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: { default: colors.mutedForeground, [FORCED]: "inherit" },
  },
  code: { fontFamily: font.mono, fontSize: font.textXs },
  end: { marginInlineStart: "auto" },
});

/** A suggestion: data by its name and where it comes from, code by how it is written and what it comes to. */
const Suggested = ({ suggestion }: { suggestion: FormulaSuggestion }) => {
  const { t } = useLingui();
  const codeWords = useCodeWords();
  const kindWords = useValueKindWords();
  if (!("item" in suggestion)) {
    let written: string;
    let says = "";
    if ("method" in suggestion) {
      [, written] = methods[suggestion.method];
      says = codeWords[suggestion.method];
    } else if ("word" in suggestion) {
      [written] = wordSnippet(suggestion.word);
      says = codeWords[suggestion.word];
    } else {
      written = suggestion.name;
      if (suggestion.each) {
        says = t`The item`;
      } else if (suggestion.kind !== undefined) {
        says = kindWords(suggestion.kind);
      }
    }
    return (
      <>
        <span {...stylex.props(styles.name, styles.cut, styles.code)}>
          {written}
        </span>
        <span {...stylex.props(styles.cut, styles.quiet, styles.end)}>
          {says}
        </span>
      </>
    );
  }
  const { label, from, expression } = suggestion.item;
  return (
    <>
      <span {...stylex.props(styles.name, styles.cut)}>{label}</span>
      <span {...stylex.props(styles.cut, styles.quiet)}>{from}</span>
      {named.test(expression) ? (
        <span
          {...stylex.props(styles.cut, styles.quiet, styles.code, styles.end)}
        >
          {expression}
        </span>
      ) : null}
    </>
  );
};

/** The colours over `field` scroll as its words do. */
const follow = (
  colours: HTMLElement | null,
  field: HTMLTextAreaElement | null
): void => {
  if (colours !== null && field !== null) {
    colours.scrollTop = field.scrollTop;
  }
};

/** A formula, typed: `data` is what it may read. In `json`, a value's own text, it offers nothing. */
export const FormulaEditor = ({
  label,
  value,
  language = "js",
  data,
  locked,
  focus = false,
  rows = 3,
  onChange,
  onBlur,
}: {
  /** What it is called, where no field round it says so. */
  label?: string;
  value: string;
  language?: "js" | "json";
  data: readonly ShownData[];
  locked: boolean;
  /** Takes focus as it comes, its caret at the end. */
  focus?: boolean;
  /** How many lines it has room for at first. */
  rows?: 2 | 3;
  onChange: (next: string) => void;
  onBlur: () => void;
}) => {
  const { t } = useLingui();
  const listId = useId();
  const [field, setField] = useState<HTMLTextAreaElement | null>(null);
  const colours = useRef<HTMLPreElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const lines = useHighlightedTokens(value, language);
  // Where something was typed, or suggestions asked for: they show until the
  // caret goes elsewhere.
  const [at, setAt] = useState<{ caret: number; asked: boolean }>();
  const [chosen, setChosen] = useState(0);
  const offers = language === "js";
  const suggestions =
    at === undefined || locked || !offers
      ? []
      : formulaSuggestions(value, at.caret, data, at.asked);
  const open = suggestions.length > 0;
  const count = suggestions.length;
  const active = chosen < count ? chosen : 0;
  const current = suggestions[active];
  const found = t`${plural(count, { one: "# result", other: "# results" })}`;

  useEffect(() => {
    if (focus && field !== null) {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
      follow(colours.current, field);
    }
  }, [focus, field]);

  const suggestAt = (caret: number, asked: boolean) => {
    setAt({ caret, asked });
    setChosen(0);
    panel.current?.scrollTo({ top: 0 });
  };
  const close = () => {
    setAt(undefined);
  };
  /** Goes to suggestion `index`, in view. */
  const goTo = (index: number) => {
    setChosen(index);
    document
      .querySelector(`#${CSS.escape(`${listId}-${String(index)}`)}`)
      ?.scrollIntoView({ block: "nearest" });
  };
  const write = ({ start, insert, caret }: FormulaSuggestion) => {
    if (field === null || at === undefined) {
      return;
    }
    // Pressed by a finger, it may have taken focus.
    field.focus();
    // The rest of a word the caret stands in goes with it.
    const [rest = ""] = nameRest.exec(value.slice(at.caret)) ?? [];
    // Written as typing is, so the browser can undo it.
    textFieldAdapter(field).replace(
      { start, end: at.caret + rest.length },
      insert
    );
    field.setSelectionRange(start + caret, start + caret);
    close();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { key, currentTarget, nativeEvent } = event;
    if (locked || nativeEvent.isComposing) {
      return;
    }
    if (offers && event.ctrlKey && event.code === "Space") {
      event.preventDefault();
      // Of words marked, typing takes the place: nothing goes on from them.
      if (currentTarget.selectionStart === currentTarget.selectionEnd) {
        suggestAt(currentTarget.selectionStart, true);
      }
      return;
    }
    if (
      current === undefined ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    const keys: Record<string, () => void> = {
      ArrowDown: () => {
        goTo((active + 1) % count);
      },
      ArrowUp: () => {
        goTo((active - 1 + count) % count);
      },
      Enter: () => {
        write(current);
      },
      Tab: () => {
        write(current);
      },
      Escape: close,
    };
    const act = Object.hasOwn(keys, key) ? keys[key] : undefined;
    if (act !== undefined) {
      // Escape closes this alone, never the panel it stands in.
      event.preventDefault();
      event.stopPropagation();
      act();
    }
  };

  return (
    <div {...stylex.props(styles.root)}>
      <Textarea
        aria-activedescendant={open ? `${listId}-${String(active)}` : undefined}
        aria-autocomplete={offers ? "list" : undefined}
        aria-controls={open ? listId : undefined}
        aria-expanded={offers ? open : undefined}
        aria-haspopup={offers ? "listbox" : undefined}
        aria-label={label}
        autoResize
        onBlur={({ relatedTarget }) => {
          // A finger on what it offers may take focus: the words aren't left.
          if (
            relatedTarget instanceof Node &&
            panel.current?.contains(relatedTarget) === true
          ) {
            return;
          }
          close();
          onBlur();
        }}
        onKeyDown={onKeyDown}
        onScroll={() => {
          follow(colours.current, field);
        }}
        onSubmit={() => {
          close();
          if (field?.form?.reportValidity() === true) {
            field.form.requestSubmit();
          }
        }}
        onValueChange={(typed) => {
          onChange(typed);
          suggestAt(field?.selectionEnd ?? typed.length, false);
        }}
        readOnly={locked}
        ref={setField}
        render={(props: Record<string, unknown>, state: TextareaState) => (
          <textarea
            {...props}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            data-slot="formula-editor"
            onSelect={({ currentTarget }) => {
              // Moved elsewhere, or words marked from it, either way.
              const { selectionStart, selectionEnd } = currentTarget;
              if (
                at !== undefined &&
                (selectionStart !== at.caret || selectionEnd !== at.caret)
              ) {
                close();
              }
            }}
            spellCheck={false}
            {...stylex.props(
              styles.words,
              styles.field,
              rows === 2 ? styles.rows2 : styles.rows3,
              state.readOnly ? styles.readOnly : inputStyles.enabled,
              isInvalid(props["aria-invalid"]) && inputStyles.invalid,
              lines !== null && styles.clear,
              scrollbarHidden,
              focusField.default
            )}
          />
        )}
        // A plain text field may not say that it opens a list, nor whether it is open.
        role={offers ? "combobox" : undefined}
        rows={rows}
        submitShortcut="mod+enter"
        value={value}
      />
      {lines === null ? null : (
        <pre
          aria-hidden="true"
          ref={(element) => {
            colours.current = element;
            follow(element, field);
          }}
          {...stylex.props(
            styles.words,
            styles.colours,
            locked && styles.coloursReadOnly
          )}
        >
          <HighlightedLines lines={lines} />
          {/* The lines leave a last empty one out, where the caret may stand. */}
          {value.endsWith("\n") ? "\n " : null}
        </pre>
      )}
      <span aria-live="polite" {...stylex.props(visuallyHidden)}>
        {open ? found : ""}
      </span>
      <Popover
        onOpenChange={(next) => {
          if (!next) {
            close();
          }
        }}
        open={open}
      >
        <PopoverContent
          align="start"
          anchor={field}
          aria-label={t`Suggestions`}
          collisionPadding={popup.gutter}
          finalFocus="none"
          id={listId}
          initialFocus="none"
          onMouseDown={(event) => {
            // The words keep focus: leaving them would save them half written.
            event.preventDefault();
          }}
          ref={panel}
          // A list to choose from, never the dialog a Popover is.
          render={(props: Record<string, unknown>) => (
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- its options show more than words, and focus stays in the field
            <div {...props} aria-labelledby={undefined} role="listbox" />
          )}
          side="bottom"
          sideOffset={popup.popoverGap}
          {...stylex.props(
            menuStyles.panel,
            menuStyles.motion,
            styles.panel,
            scrollbarHidden
          )}
        >
          {suggestions.map((suggestion, index) => (
            <button
              aria-selected={index === active}
              id={`${listId}-${String(index)}`}
              key={`${String(suggestion.start)}:${suggestion.insert}`}
              onClick={() => {
                write(suggestion);
              }}
              onMouseMove={() => {
                setChosen(index);
              }}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an <option> stands only in a <select>
              role="option"
              tabIndex={-1}
              type="button"
              {...stylex.props(
                menuStyles.item,
                styles.option,
                index === active && menuStyles.highlighted
              )}
            >
              <Suggested suggestion={suggestion} />
            </button>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  );
};
