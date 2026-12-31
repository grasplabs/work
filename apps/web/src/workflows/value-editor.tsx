import { isRecord } from "@grasp-os/shared/json";
import { InlineEdit } from "@grasp-os/ui/components/inline-edit";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ChevronDownIcon,
  CodeIcon,
  HashIcon,
  Icon,
  ListIcon,
  PlusIcon,
  SquareCheckIcon,
  TagIcon,
  TextIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusField, inputStyles } from "@grasp-os/ui/lib/styles";
import { colors, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createContext, use, useRef, useState } from "react";
import type { ReactNode } from "react";

import { CalculationField } from "./calculation-field.tsx";
import {
  calculationIn,
  calculationText,
  newCalculation,
} from "./calculations.ts";
import { humanized } from "./canvas/step-words.ts";
import { conditionIn } from "./conditions.ts";
import { expressionOf } from "./draft-document.ts";
import {
  AddButton,
  FieldHead,
  HeadRow,
  InfoMark,
  RemoveButton,
  toolInk,
  useInfoNote,
} from "./field-parts.tsx";
import { FormulaEditor } from "./formula-editor.tsx";
import { DataPicker, InsertData } from "./insert-data.tsx";
import type { Literal, ShownData } from "./insert-data.tsx";
import { NumberBox } from "./number-box.tsx";
import { pressOver } from "./press.ts";
import { insertAt, keyFor } from "./readable-data.ts";
import type { Caret } from "./readable-data.ts";
import { RuleEditor } from "./rule-editor.tsx";
import { dataOf } from "./step-data.ts";
import { namedApart, valueOfWords, wordsOf } from "./text-with-data.ts";
import { unfinishedIn, unfinishedNumber } from "./typed-number.ts";

// What a step passes on, as fields to fill in: each by its name, holding
// text (with data among its words), a number, yes or no, a list, details of
// its own, a calculation, or data as it is. Every value keeps its form, so one Grasp wrote
// is shown for what it is and written back the same: one no control shows
// is a formula, with its text. Every value stands as a field does, its
// control the panel's width under the line of its name, and what is done
// with it (Insert data, Leave empty, Remove) at that line's end: only a yes
// or no keeps its switch on that line. A step's literal samples have fields
// of their own (sample-fields.tsx); these hold data too.

const styles = stylex.create({
  // Values one under another, as far apart as a panel's fields are.
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
  },
  // A value: its name's line, and its control under it, its own tools
  // full while it is reached for (field-parts.tsx `toolInk`).
  entry: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
  },
  name: { minWidth: 0 },
  // A value with no name of its own (a list's one item): what is done with
  // it beside its control, not on a line of its own over it.
  lone: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  loneControl: { flexGrow: 1, minWidth: 0 },
  // A switch's value, and what takes data in its place, read apart.
  apart: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    marginInlineStart: space["2"],
  },
  loneTools: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    gap: space["2"],
  },
  // What a list or details hold, under their name and set in from it.
  nested: {
    paddingInlineStart: space["3"],
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  // A choice made in a field, drawn as the fields beside it are (inputStyles):
  // their fill, edge, corner, height and focus, a finger's height on a touch
  // screen as a line of words has, and a select's arrow at its end.
  data: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minHeight: {
      default: size.controlDefault,
      [media.pointerCoarse]: size.tapTarget,
    },
    paddingInlineStart: space["3"],
    paddingInlineEnd: space["2"],
    cursor: { default: "pointer", ":disabled": "not-allowed" },
    WebkitTapHighlightColor: "transparent",
    touchAction: "manipulation",
  },
  // Its mark, its name whole while there is room at all, then where it
  // comes from in what is left.
  dataWords: {
    display: "grid",
    gridTemplateColumns: "auto auto minmax(0, 1fr)",
    flexGrow: 1,
    alignItems: "center",
    justifyItems: "start",
    gap: space["2"],
    minWidth: 0,
  },
  dataName: {
    minWidth: 0,
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  quiet: { color: colors.mutedForeground },
  mark: { display: "inline-flex", color: colors.mutedForeground },
});

/** The names no field may have: they reach an object's prototype (the runtime's `unsafeKeys`). */
const unsafeNames: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "$expr",
]);

/** Whether `value` is details by name, which are filled in one by one. */
export const isDetails = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && expressionOf(value) === undefined;

/** Writes a value: kept while it is typed, or saved at once (`now`). */
export type OnValue = (value: unknown, now: boolean) => void;

/**
 * The field that says what is chosen and chooses another, as every choice
 * in a step's panel reads: its name first, then where it comes from. One of
 * the panel's fields, so it is drawn as they are, not as a button. An
 * element, not a component, for a list to open from.
 */
const chosenButton = ({
  label,
  name,
  from,
  icon,
  locked,
}: {
  /** What it says to a screen reader. */
  label: string;
  name: string;
  from?: string;
  /** Its mark; none while nothing is chosen, and its name reads quietly. */
  icon: IconData | undefined;
  locked: boolean;
}) => (
  <button
    aria-label={label}
    disabled={locked}
    type="button"
    {...stylex.props(
      inputStyles.control,
      inputStyles.default,
      locked ? inputStyles.disabled : inputStyles.enabled,
      focusField.default,
      styles.data
    )}
  >
    <span {...stylex.props(styles.dataWords)}>
      {icon === undefined ? null : (
        <span {...stylex.props(styles.mark)}>
          <Icon icon={icon} />
        </span>
      )}
      <span
        {...stylex.props(styles.dataName, icon === undefined && styles.quiet)}
      >
        {name}
      </span>
      {from === undefined ? null : (
        <span {...stylex.props(styles.dataName, styles.quiet)}>{from}</span>
      )}
    </span>
    <span {...stylex.props(styles.mark)}>
      <Icon icon={ChevronDownIcon} />
    </span>
  </button>
);

/** Data chosen, on the button that chooses another; `placeholder` for none yet. */
export const DataButton = ({
  item,
  label,
  placeholder,
  data,
  literals,
  locked,
  onPick,
  onLiteral,
}: {
  item: ShownData | undefined;
  /** What it is chosen for, for a screen reader. */
  label: string;
  placeholder: string;
  data: readonly ShownData[];
  literals?: readonly Literal[];
  locked: boolean;
  onPick: (item: ShownData) => void;
  onLiteral?: (key: string) => void;
}) => {
  const name = item?.label ?? placeholder;
  const shown = chosenButton({
    label: `${label}: ${name}`,
    name,
    from: item?.from,
    icon: item === undefined ? undefined : TagIcon,
    locked,
  });
  return data.length === 0 && (literals ?? []).length === 0 ? (
    shown
  ) : (
    <DataPicker
      align="start"
      data={data}
      literals={literals}
      locked={locked}
      onLiteral={onLiteral}
      onPick={onPick}
      trigger={shown}
    />
  );
};

/** Where the caret of `control` stood as it was left. */
const caretOf = (control: HTMLTextAreaElement): Caret => ({
  start: control.selectionStart,
  end: control.selectionEnd,
});

/**
 * Words a person types, with data among them by name (`text-with-data.ts`):
 * `head` names them, and Insert data at its end puts data where the caret
 * stood. `tools` come after it.
 */
export const WordsField = ({
  head,
  label,
  words,
  data,
  locked,
  invalid = false,
  rows = 2,
  placeholder,
  tools,
  onKeep,
  onWhole,
  onWords,
  onLeave,
}: {
  head: ReactNode;
  label: string;
  words: string;
  data: readonly ShownData[];
  locked: boolean;
  invalid?: boolean;
  /** How many lines it has room for at first; it grows with its words. */
  rows?: number;
  placeholder?: string;
  tools?: ReactNode;
  /** Keeps a pick its own way, and says where the caret then stands. */
  onKeep?: (item: ShownData, caret: Caret | undefined) => number | undefined;
  /** Takes a pick in place of the words. */
  onWhole?: (item: ShownData) => void;
  onWords: (words: string) => void;
  onLeave: () => void;
}) => {
  const control = useRef<HTMLTextAreaElement | null>(null);
  const caret = useRef<Caret | undefined>(undefined);
  // Whether the person put the caret somewhere: focus passing through
  // leaves it at the start, which nobody chose.
  const placed = useRef(false);
  const place = () => {
    placed.current = true;
  };
  const pick = (item: ShownData) => {
    if (onWhole !== undefined) {
      onWhole(item);
      return;
    }
    let at: number | undefined;
    if (onKeep === undefined) {
      const made = insertAt(words, `{${item.token}}`, caret.current);
      onWords(made.text);
      at = made.caret;
    } else {
      at = onKeep(item, caret.current);
    }
    if (at === undefined) {
      return;
    }
    const end = at;
    caret.current = { start: end, end };
    // Once the words are in, the caret after them in the field, which
    // focus went back to.
    requestAnimationFrame(() => {
      control.current?.focus();
      control.current?.setSelectionRange(end, end);
    });
  };
  return (
    <div {...stylex.props(toolInk.reached, styles.entry)}>
      <HeadRow
        head={head}
        tools={
          <>
            <InsertData
              data={data.filter(({ only }) => only !== "rule")}
              field={() => control.current}
              label={label}
              locked={locked}
              onPick={pick}
            />
            {tools}
          </>
        }
      />
      <Textarea
        aria-invalid={invalid}
        aria-label={label}
        onBlur={(event) => {
          if (placed.current) {
            caret.current = caretOf(event.currentTarget);
          }
          onLeave();
        }}
        onKeyUp={(event) => {
          if (event.key !== "Tab") {
            place();
          }
        }}
        onPointerDown={place}
        onValueChange={(typed: string) => {
          place();
          onWords(typed);
        }}
        placeholder={placeholder}
        readOnly={locked}
        ref={control}
        rows={rows}
        submitShortcut="mod+enter"
        value={words}
      />
    </div>
  );
};

/** Whether these values are worked out here, for later steps to read: a calculation or a formula may be added too. */
export const WorksOut = createContext(false);

/** What a person may fill in themselves, for the list they add it from. */
export const useLiterals = (): Literal[] => {
  const { t } = useLingui();
  const worksOut = use(WorksOut);
  return [
    ...(worksOut
      ? [{ key: "calculation", label: t`Calculation`, icon: PlusIcon }]
      : []),
    {
      key: "text",
      label: t({ message: "Text", context: "a kind of value" }),
      icon: TextIcon,
    },
    {
      key: "number",
      label: t({ message: "Number", context: "a kind of value" }),
      icon: HashIcon,
    },
    {
      key: "answer",
      label: t({ message: "Yes or no", context: "a kind of value" }),
      icon: SquareCheckIcon,
    },
    {
      key: "list",
      label: t({ message: "List", context: "a kind of value" }),
      icon: ListIcon,
    },
    ...(worksOut
      ? [{ key: "formula", label: t`Formula`, icon: CodeIcon }]
      : []),
  ];
};

/** What one of `useLiterals` starts as, where `data` may be read. */
export const literalOf = (key: string, data: readonly ShownData[]): unknown => {
  const starts: Record<string, unknown> = {
    calculation: { $expr: calculationText(newCalculation(data)) },
    // Empty, it is refused until it is written: never taken for nothing.
    formula: { $expr: "" },
    number: 0,
    answer: false,
    list: [],
  };
  return Object.hasOwn(starts, key) ? starts[key] : "";
};

/** What every value's control takes. */
interface ValueProps {
  value: unknown;
  /** Its name, as people read it. */
  label: string;
  data: readonly ShownData[];
  locked: boolean;
  onValue: OnValue;
  onLeave: () => void;
}

/** A value: its name and what is done with it on one line, and its control under it; with no name (`head` null), what is done with it beside its control. */
const Entry = ({
  head,
  tools,
  children,
}: {
  head: ReactNode;
  tools: ReactNode;
  children: ReactNode;
}) =>
  head === null ? (
    <div {...stylex.props(toolInk.reached, styles.lone)}>
      <div {...stylex.props(styles.loneControl)}>{children}</div>
      <span {...stylex.props(styles.loneTools)}>{tools}</span>
    </div>
  ) : (
    <div {...stylex.props(toolInk.reached, styles.entry)}>
      <HeadRow head={head} tools={tools} />
      {children}
    </div>
  );

/** Adds to details or a list, from the list of data and of what is filled in by hand. */
const AddValue = ({
  label,
  data,
  locked,
  onAdd,
}: {
  label: string;
  data: readonly ShownData[];
  locked: boolean;
  onAdd: (value: unknown, base: string) => void;
}) => {
  const literals = useLiterals();
  return (
    <DataPicker
      align="start"
      data={data.filter(({ only }) => only !== "rule")}
      literals={literals}
      locked={locked}
      onLiteral={(key) => {
        onAdd(literalOf(key, data), key);
      }}
      onPick={(item) => {
        onAdd({ $expr: item.expression }, item.name ?? item.known ?? "value");
      }}
      trigger={<AddButton disabled={locked}>{label}</AddButton>}
    />
  );
};

/** Words being typed, and the value they were when that began. */
interface Typing {
  words: string;
  was: unknown;
}

/**
 * The words of `value`, and what typing them makes. While they are typed
 * they are as they were typed, whatever they make on the way (data alone, or
 * what words can't show), so their field stays: until the value is another
 * than theirs, changed from elsewhere or by a pick.
 */
const useWords = (
  value: unknown,
  data: readonly ShownData[],
  onValue: OnValue
) => {
  const [typing, setTyping] = useState<Typing>();
  const typed =
    typing !== undefined &&
    JSON.stringify(valueOfWords(typing.words, data, typing.was)) ===
      JSON.stringify(value)
      ? typing
      : undefined;
  const was = typed === undefined ? value : typed.was;
  return {
    typing: typed !== undefined,
    words: typed?.words ?? wordsOf(value, data),
    named: namedApart(data, was),
    handleWords: (words: string) => {
      setTyping({ words, was });
      onValue(valueOfWords(words, data, was), false);
    },
  };
};

/** A formula, as its text; `onOver` once it is left, when a control may take its place. */
const FormulaField = ({
  head,
  tools,
  label,
  formula,
  data,
  locked,
  onFormula,
  onLeave,
  onOver,
}: Pick<ValueProps, "label" | "locked" | "onLeave"> & {
  head: ReactNode;
  tools: ReactNode;
  formula: string;
  data: readonly ShownData[];
  onFormula: (formula: string) => void;
  onOver: () => void;
}) => {
  const { t } = useLingui();
  const said = t`A formula. Grasp can change it for you in the chat.`;
  const about = useInfoNote(said);
  const leave = async (): Promise<void> => {
    onLeave();
    // Its control may take its place, never from under a press.
    await pressOver();
    onOver();
  };
  return (
    <Entry
      head={head}
      tools={
        <>
          <InfoMark about={about.note} label={t`More about ${label}`}>
            {said}
          </InfoMark>
          {tools}
        </>
      }
    >
      {about.shown}
      <FormulaEditor
        data={data}
        label={label}
        locked={locked}
        onBlur={() => {
          void leave();
        }}
        onChange={onFormula}
        rows={2}
        value={formula}
      />
    </Entry>
  );
};

/**
 * The calculation `formula` is, unless it is being typed: it stays under the
 * caret then, though it reads as a control's halfway through, until it is
 * left or changed from elsewhere.
 */
const useFormula = (
  formula: string | undefined,
  data: readonly ShownData[]
) => {
  const [written, setWritten] = useState<string>();
  const isWritten = formula !== undefined && written === formula;
  return {
    isWritten,
    setWritten,
    calculation:
      formula === undefined || isWritten
        ? undefined
        : calculationIn(formula, (each) => dataOf(data, each)),
  };
};

/**
 * The yes or no `formula` works out as rules, where each of them reads as a
 * sentence ("Urgency is urgent"): none else, and its formula shows.
 */
const rulesOf = (formula: string, data: readonly ShownData[]) => {
  const condition = conditionIn(formula, data);
  return condition !== undefined &&
    condition.rules.length > 0 &&
    condition.rules.every((rule) => (rule.pair ?? rule.read) !== undefined)
    ? condition
    : undefined;
};

/**
 * What `formula` works out. A yes or no reads as the rules a path has, and
 * changes as they do, one rule at the least, so it stays worked out; anything
 * else, or one being typed (`isWritten`), as its text.
 */
const WorkedOut = ({
  head,
  tools,
  label,
  formula,
  isWritten,
  data,
  locked,
  onWritten,
  onValue,
  onLeave,
}: Omit<ValueProps, "value"> & {
  head: ReactNode;
  tools: ReactNode;
  formula: string;
  isWritten: boolean;
  /** The formula as it is typed; none once it is left. */
  onWritten: (formula?: string) => void;
}) => {
  const rules = isWritten ? undefined : rulesOf(formula, data);
  if (rules === undefined) {
    return (
      <FormulaField
        data={data}
        formula={formula}
        head={head}
        label={label}
        locked={locked}
        onFormula={(typed) => {
          onWritten(typed);
          onValue({ $expr: typed }, false);
        }}
        onLeave={onLeave}
        onOver={() => {
          onWritten();
        }}
        tools={tools}
      />
    );
  }
  return (
    <Entry head={head} tools={tools}>
      <RuleEditor
        always=""
        condition={rules}
        data={data}
        keepsOne
        locked={locked}
        onCommit={(text) => {
          onValue({ $expr: text }, true);
        }}
        onLeave={onLeave}
        onText={(text) => {
          onValue({ $expr: text }, false);
        }}
      />
    </Entry>
  );
};

/** One value with its name: by what it holds. */
const ValueRow = ({
  head,
  tools,
  value,
  label,
  data,
  locked,
  onValue,
  onLeave,
}: ValueProps & { head: ReactNode; tools: ReactNode }) => {
  const { t } = useLingui();
  const literals = useLiterals();
  const formula = expressionOf(value);
  const item = formula === undefined ? undefined : dataOf(data, formula);
  const { typing, words, named, handleWords } = useWords(value, data, onValue);
  const { isWritten, setWritten, calculation } = useFormula(formula, data);
  // A number or a yes or no takes data in its place, as words take it
  // among them: the same Insert data at the end of its name's line.
  const insert = (
    <>
      <InsertData
        data={data.filter(({ only }) => only !== "rule")}
        field={() => null}
        label={label}
        locked={locked}
        onPick={(picked) => {
          onValue({ $expr: picked.expression }, true);
        }}
      />
      {tools}
    </>
  );
  if (
    !typing &&
    !isWritten &&
    (item !== undefined || value === null || value === undefined)
  ) {
    return (
      <Entry head={head} tools={tools}>
        <DataButton
          data={data.filter(({ only }) => only !== "rule")}
          item={item}
          label={label}
          literals={literals}
          locked={locked}
          onLiteral={(key) => {
            onValue(literalOf(key, data), true);
          }}
          onPick={(picked) => {
            onValue({ $expr: picked.expression }, true);
          }}
          placeholder={t`Empty`}
        />
      </Entry>
    );
  }
  const unfinished = unfinishedIn(value);
  if (typeof value === "number" || unfinished !== undefined) {
    return (
      <Entry head={head} tools={insert}>
        <NumberBox
          label={label}
          locked={locked}
          onValue={onValue}
          value={
            typeof value === "number"
              ? value
              : unfinishedNumber(unfinished ?? "")
          }
        />
      </Entry>
    );
  }
  if (words !== undefined && !isWritten) {
    return (
      <WordsField
        data={named}
        head={head}
        label={label}
        locked={locked}
        onLeave={onLeave}
        onWords={handleWords}
        // Alone in its field, data is passed on as it is, not as text.
        onWhole={
          words === ""
            ? (picked) => {
                onValue({ $expr: picked.expression }, true);
              }
            : undefined
        }
        // One line, as most values are: it grows as more is typed.
        rows={1}
        tools={tools}
        words={words}
      />
    );
  }
  if (calculation !== undefined) {
    return (
      <Entry head={head} tools={tools}>
        <CalculationField
          calculation={calculation}
          data={data}
          label={label}
          locked={locked}
          onCalculation={(next, now) => {
            onValue({ $expr: calculationText(next) }, now);
          }}
        />
      </Entry>
    );
  }
  if (formula !== undefined) {
    return (
      <WorkedOut
        data={data}
        formula={formula}
        head={head}
        isWritten={isWritten}
        label={label}
        locked={locked}
        onLeave={onLeave}
        onValue={onValue}
        onWritten={setWritten}
        tools={tools}
      />
    );
  }
  if (typeof value === "boolean") {
    return (
      <div {...stylex.props(toolInk.reached, styles.entry)}>
        <HeadRow
          head={head}
          tools={
            <>
              <Switch
                aria-label={label}
                checked={value}
                disabled={locked}
                onCheckedChange={(next) => {
                  onValue(next, true);
                }}
              />
              <span {...stylex.props(styles.apart)}>{insert}</span>
            </>
          }
        />
      </div>
    );
  }
  return (
    <Entry head={head} tools={tools}>
      <div {...stylex.props(styles.nested)}>
        {/* oxlint-disable-next-line no-use-before-define -- the two recurse */}
        <ValueEditor
          data={data}
          label={label}
          locked={locked}
          onLeave={onLeave}
          onValue={onValue}
          value={value}
        />
      </div>
    </Entry>
  );
};

/** A list's items, one after another. */
const ListItems = ({
  items,
  label,
  data,
  locked,
  onValue,
  onLeave,
}: Omit<ValueProps, "value"> & { items: readonly unknown[] }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.stack, toolInk.quiet)}>
      {items.map((each, index) => {
        const number = index + 1;
        // One item is the list's own: only among others is it numbered.
        const isLone = items.length === 1;
        const name = isLone ? label : t`${label} ${number}`;
        return (
          <ValueRow
            data={data}
            head={
              isLone ? null : (
                <Text as="span" color="muted" size="sm" style={styles.name}>
                  {t`Item ${number}`}
                </Text>
              )
            }
            key={index}
            label={name}
            locked={locked}
            onLeave={onLeave}
            onValue={(next, now) => {
              onValue(items.with(index, next), now);
            }}
            tools={
              <RemoveButton
                label={t`Remove ${name}`}
                locked={locked}
                onRemove={() => {
                  onValue(items.toSpliced(index, 1), true);
                }}
              />
            }
            value={each}
          />
        );
      })}
      <AddValue
        data={data}
        label={t`Add item`}
        locked={locked}
        onAdd={(value) => {
          onValue([...items, value], true);
        }}
      />
    </div>
  );
};

/** Details by name: each named, filled in, and taken out. */
const Details = ({
  details,
  add,
  empty,
  data,
  locked,
  onValue,
  onLeave,
}: Omit<ValueProps, "value" | "label"> & {
  details: Readonly<Record<string, unknown>>;
  add?: string;
  empty?: string;
}) => {
  const { t } = useLingui();
  const entries = Object.entries(details);
  return (
    <div {...stylex.props(styles.stack, toolInk.quiet)}>
      {entries.length === 0 && empty !== undefined ? (
        <Text color="muted" size="sm">
          {empty}
        </Text>
      ) : null}
      {entries.map(([name, value]) => {
        const label = humanized(name);
        return (
          <ValueRow
            data={data}
            head={
              locked ? (
                <Text
                  as="span"
                  color="default"
                  size="sm"
                  style={styles.name}
                  weight="medium"
                >
                  {label}
                </Text>
              ) : (
                <InlineEdit
                  aria-label={t`Name of ${label}`}
                  maxLength={64}
                  onSubmit={(next) => {
                    onValue(
                      Object.fromEntries(
                        entries.map(([key, each]) => [
                          key === name ? next : key,
                          each,
                        ])
                      ),
                      true
                    );
                  }}
                  style={styles.name}
                  validate={(next) =>
                    unsafeNames.has(next) || Object.hasOwn(details, next)
                      ? t`Choose a name nothing here has yet.`
                      : undefined
                  }
                  value={name}
                >
                  <Text as="span" color="default" size="sm" weight="medium">
                    {label}
                  </Text>
                </InlineEdit>
              )
            }
            key={name}
            label={label}
            locked={locked}
            onLeave={onLeave}
            onValue={(next, now) => {
              onValue({ ...details, [name]: next }, now);
            }}
            tools={
              <RemoveButton
                label={t`Remove ${label}`}
                locked={locked}
                onRemove={() => {
                  onValue(
                    Object.fromEntries(entries.filter(([key]) => key !== name)),
                    true
                  );
                }}
              />
            }
            value={value}
          />
        );
      })}
      <AddValue
        data={data}
        label={add ?? t`Add detail`}
        locked={locked}
        onAdd={(value, base) => {
          onValue(
            {
              ...details,
              [keyFor(base, new Set(Object.keys(details)))]: value,
            },
            true
          );
        }}
      />
    </div>
  );
};

/**
 * A value to fill in, by what it holds. `add` and `empty` word its own
 * details. One value has its name over it, with what more there is to know
 * of it behind an info mark (`info`) and what is done with it at the head's
 * end (`tools`); so has a list or details that is one field among others
 * (`named`), what it holds set in under it. Without, a list or details
 * stand bare, where the field they fill names them.
 */
export const ValueEditor = ({
  value,
  label,
  add,
  empty,
  info,
  tools = null,
  named = false,
  data,
  locked,
  onValue,
  onLeave,
}: ValueProps & {
  add?: string;
  empty?: string;
  info?: string;
  tools?: ReactNode;
  named?: boolean;
}) => {
  if (!named && Array.isArray(value)) {
    return (
      <ListItems
        data={data}
        items={value}
        label={label}
        locked={locked}
        onLeave={onLeave}
        onValue={onValue}
      />
    );
  }
  if (!named && isDetails(value)) {
    return (
      <Details
        add={add}
        data={data}
        details={value}
        empty={empty}
        locked={locked}
        onLeave={onLeave}
        onValue={onValue}
      />
    );
  }
  return (
    <ValueRow
      data={data}
      head={<FieldHead info={info} label={label} />}
      label={label}
      locked={locked}
      onLeave={onLeave}
      onValue={onValue}
      tools={tools}
      value={value}
    />
  );
};
