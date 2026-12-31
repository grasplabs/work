import { isRecord } from "@grasp-os/shared/json";
import { Button } from "@grasp-os/ui/components/button";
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
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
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
import { AddButton, RemoveButton } from "./field-parts.tsx";
import { FormulaEditor } from "./formula-editor.tsx";
import { DataPicker, InsertData } from "./insert-data.tsx";
import type { Literal, ShownData } from "./insert-data.tsx";
import { NumberBox } from "./number-box.tsx";
import { pressOver } from "./press.ts";
import { reach } from "./reach.styles.ts";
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
// is a formula, with its text. What fits beside its name stands there, one
// line each, so a few of them read as a list. A step's literal samples have fields of
// their own (sample-fields.tsx); these hold data too.

const styles = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  entry: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    minWidth: 0,
  },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    minWidth: 0,
  },
  // On its own, its name is a field's label, as far from it as any other.
  alone: { gap: space["2"] },
  // A value short enough to stand beside its name: each value starts where
  // the one above it does.
  line: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 2fr) minmax(0, 3fr) auto",
    alignItems: "center",
    columnGap: space["2"],
    minWidth: 0,
  },
  name: { minWidth: 0 },
  tools: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    gap: space["2"],
  },
  nested: {
    paddingInlineStart: space["3"],
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  // A choice made in a field, as round as the fields and selects beside it:
  // an action alone is a pill.
  data: { "--damsko-radius-full": radius.xl, width: "100%", minWidth: 0 },
  // Its words and its arrow start and end where a select's do, not a button's.
  dataInside: {
    display: "flex",
    alignItems: "center",
    flexGrow: 1,
    gap: space["2"],
    minWidth: 0,
    marginInlineStart: `calc(${space["3"]} - ${space["4"]})`,
    marginInlineEnd: `calc(${space["2"]} - ${space["4"]})`,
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
  dataName: { minWidth: 0, maxWidth: "100%" },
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
 * The button that says what is chosen and chooses another, as every choice
 * in a step's panel reads: its name first, then where it comes from. An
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
  <Button
    aria-label={label}
    disabled={locked}
    style={styles.data}
    type="button"
    variant="outline"
  >
    <span {...stylex.props(styles.dataInside)}>
      <span {...stylex.props(styles.dataWords)}>
        {icon === undefined ? null : <Icon icon={icon} />}
        <Text
          as="span"
          color={icon === undefined ? "muted" : undefined}
          size="sm"
          style={styles.dataName}
          truncate
        >
          {name}
        </Text>
        {from === undefined ? null : (
          <Text
            as="span"
            color="muted"
            size="sm"
            style={styles.dataName}
            truncate
            weight="normal"
          >
            {from}
          </Text>
        )}
      </span>
      <Icon icon={ChevronDownIcon} />
    </span>
  </Button>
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
 * stood. `tools` come after it. Among other values (`among`), Insert data
 * is there for whoever reaches for these, so a list of them stays calm.
 */
export const WordsField = ({
  head,
  label,
  words,
  data,
  locked,
  invalid = false,
  among = false,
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
  among?: boolean;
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
    <div
      {...stylex.props(
        styles.entry,
        !among && styles.alone,
        stylex.defaultMarker()
      )}
    >
      <div {...stylex.props(styles.head)}>
        {head}
        <span {...stylex.props(styles.tools)}>
          <span {...stylex.props(among && reach.tool)}>
            <InsertData
              data={data.filter(({ only }) => only !== "rule")}
              field={() => control.current}
              label={label}
              locked={locked}
              onPick={pick}
            />
          </span>
          {tools}
        </span>
      </div>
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

/** A row of a value: its name, its control beside it (`line`) or under it, and what is done with it. */
const Entry = ({
  head,
  tools,
  line = false,
  children,
}: {
  head: ReactNode;
  tools: ReactNode;
  line?: boolean;
  children: ReactNode;
}) =>
  line ? (
    <div {...stylex.props(styles.line)}>
      {head}
      {children}
      {tools}
    </div>
  ) : (
    <div {...stylex.props(styles.entry)}>
      <div {...stylex.props(styles.head)}>
        {head}
        <span {...stylex.props(styles.tools)}>{tools}</span>
      </div>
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
  const leave = async (): Promise<void> => {
    onLeave();
    // Its control may take its place, never from under a press.
    await pressOver();
    onOver();
  };
  return (
    <Entry head={head} tools={tools}>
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
      <Text color="muted" size="sm">
        {t`A formula. Grasp can change it for you in the chat.`}
      </Text>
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

/** One value with its name: by what it holds. `among` others it stands beside its name where it can. */
const ValueRow = ({
  head,
  tools,
  among = false,
  value,
  label,
  data,
  locked,
  onValue,
  onLeave,
}: ValueProps & { head: ReactNode; tools: ReactNode; among?: boolean }) => {
  const { t } = useLingui();
  const literals = useLiterals();
  const formula = expressionOf(value);
  const item = formula === undefined ? undefined : dataOf(data, formula);
  const { typing, words, named, handleWords } = useWords(value, data, onValue);
  const { isWritten, setWritten, calculation } = useFormula(formula, data);
  if (
    !typing &&
    !isWritten &&
    (item !== undefined || value === null || value === undefined)
  ) {
    return (
      <Entry head={head} line={among} tools={tools}>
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
      <Entry head={head} line={among} tools={tools}>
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
        among={among}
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
        rows={among ? 1 : 2}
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
      <div {...stylex.props(styles.head)}>
        {head}
        <span {...stylex.props(styles.tools)}>
          <Switch
            aria-label={label}
            checked={value}
            disabled={locked}
            onCheckedChange={(next) => {
              onValue(next, true);
            }}
          />
          {tools}
        </span>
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
    <div {...stylex.props(styles.stack)}>
      {items.map((each, index) => {
        const number = index + 1;
        const name = t`${label} ${number}`;
        return (
          <ValueRow
            among
            data={data}
            head={
              <Text as="span" color="muted" size="sm" style={styles.name}>
                {t`Item ${number}`}
              </Text>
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
    <div {...stylex.props(styles.stack)}>
      {entries.length === 0 && empty !== undefined ? (
        <Text color="muted" size="sm">
          {empty}
        </Text>
      ) : null}
      {entries.map(([name, value]) => {
        const label = humanized(name);
        return (
          <ValueRow
            among
            data={data}
            head={
              locked ? (
                <Text as="span" size="sm" style={styles.name}>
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
                  <Text as="span" size="sm">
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

/** A value to fill in, by what it holds. `add` and `empty` word its own details. */
export const ValueEditor = ({
  value,
  label,
  add,
  empty,
  data,
  locked,
  onValue,
  onLeave,
}: ValueProps & { add?: string; empty?: string }) => {
  if (Array.isArray(value)) {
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
  if (isDetails(value)) {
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
      head={
        <Text as="span" size="sm" weight="medium">
          {label}
        </Text>
      }
      label={label}
      locked={locked}
      onLeave={onLeave}
      onValue={onValue}
      tools={null}
      value={value}
    />
  );
};
