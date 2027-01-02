import { isRecord } from "@grasp-os/shared/json";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Field, FieldError, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, SlidersHorizontalIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { conditionIn, isWithoutRule } from "./conditions.ts";
import { ActionFields } from "./connected-action.tsx";
import { expressionOf } from "./draft-document.ts";
import { EndingField } from "./ending-field.tsx";
import { EventField, EventMatch } from "./event-field.tsx";
import {
  FieldHead,
  FieldParts,
  RemoveButton,
  Section,
} from "./field-parts.tsx";
import { FormulaEditor } from "./formula-editor.tsx";
import { useValueKindWords } from "./insert-data.tsx";
import type { ShownData } from "./insert-data.tsx";
import { OutputFields } from "./output-fields.tsx";
import { askedIn, PeopleField } from "./people-field.tsx";
import type { Caret } from "./readable-data.ts";
import { RuleEditor } from "./rule-editor.tsx";
import { dataOf } from "./step-data.ts";
import {
  DataButton,
  ValueEditor,
  WordsField,
  WorksOut,
  isDetails,
} from "./value-editor.tsx";
import type { OnValue } from "./value-editor.tsx";
import type { WorkflowActionCall } from "./workflow-actions.ts";

// The fields of a step's panel, each kept as text while it is typed and
// written as its step has it once it is left (step-inspector.tsx). A field
// shows a control a person reads: words with data among them, rules, who is
// asked, an event, a list to go through, a time. What such a control can't
// show, a formula, shows its text, so a draft Grasp wrote is never lost or
// changed by being opened. Where a control and a text say the same, the
// text is one deliberate step away, in the menu of the panel's head.

const styles = stylex.create({
  section: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
  },
  // As wide as a time is: a number and its unit, read together; the number
  // wide enough for the word an empty one shows.
  duration: {
    display: "grid",
    gridTemplateColumns: "6rem minmax(0, 9rem)",
    gap: space["2"],
  },
});

/** A step as the draft holds it. */
export type StepRecord = Readonly<Record<string, unknown>>;

/** An unchecked draft can name a property inherited from Object. */
export const ownKind = <T,>(
  kinds: Record<string, T>,
  kind: string
): T | undefined => (Object.hasOwn(kinds, kind) ? kinds[kind] : undefined);

/** `value` as a record, or none. */
export const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  isRecord(value) ? value : undefined;

/** A value as its field shows it: an expression as written, text as it is, the rest as JSON. */
export const textOf = (value: unknown): string => {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  return expressionOf(value) ?? JSON.stringify(value, null, 2);
};

/** A value as JSON, an expression too (`{"$expr": "…"}`): none for none. */
export const jsonText = (value: unknown): string =>
  value === undefined ? "" : JSON.stringify(value, null, 2);

/** `text` read as JSON, or none when it isn't. Outside the hooks, as the React Compiler can't compile `try`. */
export const jsonOf = (text: string): { value: unknown } | undefined => {
  try {
    const value: unknown = JSON.parse(text);
    return { value };
  } catch {
    return undefined;
  }
};

/** What `text` holds as JSON: nothing for none. */
export const valueIn = (text: string): unknown =>
  text.trim() === "" ? undefined : jsonOf(text)?.value;

/** What a field writes from its text, or why it can't. */
export type Written = { fields: Record<string, unknown> } | { invalid: string };

/** One field a panel edits: how it reads, shows and writes. */
export interface FieldOf {
  key: string;
  label: string;
  /** What more there is to know of it: behind the info mark beside its name. */
  description?: string;
  /**
   * What shows it. `words`, `rules` and `list` hold text of their own (words
   * with data by name, or an expression's); `value`, `action`, `ending`, `people`,
   * `event`, `match` and `wait` hold their value as JSON; `formula` is an expression
   * as it is written.
   */
  look:
    | "words"
    | "rules"
    | "list"
    | "value"
    | "action"
    | "ending"
    | "people"
    | "event"
    | "match"
    | "wait"
    | "duration"
    | "select"
    | "fields"
    | "formula";
  /** A select's choices. */
  options?: readonly { value: string; label: string }[];
  /** What rules come to when there are none. */
  always?: string;
  /** What more comes of what it holds, under its control or its text: nothing while it is empty. */
  note?: string;
  /** How details are added, and what is said of none. */
  add?: string;
  empty?: string;
  /** Its details are worked out here, for later steps to read: calculations too. */
  worksOut?: boolean;
  /** How to clear an optional value. */
  remove?: string;
  /** An example of what goes in its words, while there are none; for a time, what an empty one is. */
  example?: string;
  /** How many lines its words have room for at first. */
  rows?: number;
  /** What comes of leaving its words blank, where the draft takes that but its step then does nothing useful. */
  blank?: string;
  /** Why what it holds as saved is no use, before it is typed in. */
  wrong?: string;
  /** What it may read, where that isn't what the step may (a loop's own rule). */
  data?: readonly ShownData[];
  /** What an `action` is given for: its fields come from it. */
  call?: WorkflowActionCall;
  /** The step it stands in, by ID, for what ran before it. */
  step?: string;
  /**
   * It stands in a row that opens, which names it: what the row says of it
   * while closed. Without one it stands in the panel as it is.
   */
  fold?: string;
  /** Its row starts open: it waits for its builder. */
  opens?: boolean;
  /** Keeps a pick among what the step is given (`input`) and names it, rather than write it in. */
  keeps?: boolean;
  read: (step: StepRecord) => string;
  write: (text: string, step: StepRecord) => Written;
}

const units = ["second", "minute", "hour", "day", "week"] as const;

/** A duration's count and unit (`"2 hours"`), one with its count still to type (`" hours"`) too, or an hour for none. */
export const durationParts = (
  text: string
): { count: string; unit: string } => {
  const [count = "", unit = ""] = text.split(/\s+/u);
  const singular = unit.replace(/s$/u, "");
  return {
    count,
    unit: units.some((each) => each === singular) ? singular : "hour",
  };
};

/** Whether `text` is a time a step may take: a whole count and a unit. */
export const isDuration = (text: string): boolean =>
  /^[1-9]\d* (?:second|minute|hour|day|week)s?$/u.test(text);

/** `count` of `unit`, as the format writes it: plural past one. */
const durationOf = (count: string, unit: string): string =>
  `${count} ${unit}${count === "1" ? "" : "s"}`;

/** Enter in a one-line field saves, as a form of one field would: however many fields its form has. */
const sendOnEnter = (onSave: () => void) => (event: KeyboardEvent) => {
  if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
    event.preventDefault();
    onSave();
  }
};

/** A field's control for a duration: how many, and of what. The number saves as it is left, the unit as it is chosen. */
const DurationControl = ({
  text,
  invalid,
  locked,
  placeholder,
  onText,
  onCommit,
  onLeave,
}: {
  text: string;
  invalid: boolean;
  locked: boolean;
  /** What an empty number means. */
  placeholder?: string;
  onText: (text: string) => void;
  onCommit: (text: string) => void;
  onLeave: () => void;
}) => {
  const { t } = useLingui();
  const parts = durationParts(text);
  const { count } = parts;
  // Left empty, a time that may be is none, with no unit: the one it had
  // stays for as long as it shows.
  const [kept, setKept] = useState(parts.unit);
  const unit = text === "" ? kept : parts.unit;
  // One day, two days: the unit agrees with its number.
  const many = count === "1" ? 1 : 2;
  const unitWords: Record<(typeof units)[number], string> = {
    second: plural(many, { one: "Second", other: "Seconds" }),
    minute: plural(many, { one: "Minute", other: "Minutes" }),
    hour: plural(many, { one: "Hour", other: "Hours" }),
    day: plural(many, { one: "Day", other: "Days" }),
    week: plural(many, { one: "Week", other: "Weeks" }),
  };
  return (
    <span {...stylex.props(styles.duration)}>
      <Input
        aria-invalid={invalid}
        aria-label={t`How many`}
        inputMode="numeric"
        onBlur={onLeave}
        onKeyDown={sendOnEnter(onLeave)}
        onValueChange={(value: string) => {
          setKept(unit);
          onText(durationOf(value.trim(), unit));
        }}
        placeholder={placeholder}
        readOnly={locked}
        value={count}
      />
      <NativeSelect
        aria-label={t`Unit`}
        disabled={locked}
        onChange={(event) => {
          onCommit(durationOf(count === "" ? "1" : count, event.target.value));
        }}
        value={unit}
      >
        {units.map((each) => (
          <NativeSelectOption key={each} value={each}>
            {unitWords[each]}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </span>
  );
};

/** A plain field: its label with what more there is to know of it, its control, and why it doesn't read. */
const Labelled = ({
  field,
  invalid,
  children,
}: {
  field: FieldOf;
  invalid: string | undefined;
  children: ReactNode;
}) => (
  <Field data-invalid={invalid !== undefined}>
    <FieldHead info={field.description} label={field.label}>
      <FieldLabel>{field.label}</FieldLabel>
    </FieldHead>
    {children}
    {invalid === undefined ? null : <FieldError match>{invalid}</FieldError>}
  </Field>
);

/** What every field's control takes. */
export interface FieldEditorProps {
  field: FieldOf;
  text: string;
  invalid: string | undefined;
  locked: boolean;
  data: readonly ShownData[];
  /** The draft's document, for the events it knows. */
  document: Record<string, unknown>;
  /** The workflow, for the people its builders may name. */
  workflow: string | undefined;
  onText: (text: string) => void;
  onLeave: () => void;
  /** Saves at once with this text: a choice made. */
  onCommit: (text: string) => void;
  /** Whether its text shows in place of its control, as its builder asked. */
  written: boolean;
  onWritten: (written: boolean) => void;
  /** Keeps `item` for a field that `keeps`: where its caret then stands. */
  onKeep?: (item: ShownData, caret: Caret | undefined) => number | undefined;
}

/** A field's name, for a control of several parts, with what more there is to know of it. */
const Head = ({ field }: { field: FieldOf }) => (
  <FieldHead info={field.description} label={field.label} />
);

/** Why a field of several parts doesn't read, under it; nothing where the part says so itself (""). */
const Invalid = ({ children }: { children: string | undefined }) =>
  children === undefined || children === "" ? null : (
    <Alert appearance="subtle" variant="destructive">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );

/** A wait: for a time, or until a moment the run holds. */
const WaitControl = ({
  field,
  text,
  invalid,
  data,
  locked,
  onText,
  onCommit,
  onLeave,
}: FieldEditorProps) => {
  const { t } = useLingui();
  const value = recordOf(valueIn(text)) ?? {};
  const until = expressionOf(value.until);
  const moments = data.filter(({ kind }) => kind === "timestamp");
  const [first] = moments;
  const item = until === undefined ? undefined : dataOf(moments, until);
  // A formula being typed stays under the caret, though it is empty for a
  // moment or reads as one of the dates on its way to another.
  const [typing, setTyping] = useState(false);
  return (
    <FieldParts description={field.description} label={field.label}>
      {until === undefined && first === undefined ? null : (
        <NativeSelect
          aria-label={t`How it waits`}
          disabled={locked}
          onChange={(event) => {
            onCommit(
              jsonText(
                event.target.value === "until" && first !== undefined
                  ? { until: { $expr: first.expression } }
                  : { for: "1 day" }
              )
            );
          }}
          value={until === undefined ? "for" : "until"}
        >
          <NativeSelectOption value="for">{t`For a set time`}</NativeSelectOption>
          <NativeSelectOption value="until">{t`Until a date and time`}</NativeSelectOption>
        </NativeSelect>
      )}
      {until === undefined ? (
        <DurationControl
          invalid={invalid !== undefined}
          locked={locked}
          onLeave={onLeave}
          onCommit={(typed) => {
            onCommit(jsonText({ for: typed }));
          }}
          onText={(typed) => {
            onText(jsonText({ for: typed }));
          }}
          text={textOf(value.for)}
        />
      ) : null}
      {until === undefined ? null : (
        <DataButton
          data={moments}
          item={item}
          label={t`Date and time`}
          locked={locked}
          onPick={(picked) => {
            setTyping(false);
            onCommit(jsonText({ until: { $expr: picked.expression } }));
          }}
          placeholder={
            until === "" ? t`Choose a date` : t`Worked out by a formula`
          }
        />
      )}
      {until !== undefined &&
      (typing || (item === undefined && until !== "")) ? (
        <FormulaEditor
          data={data}
          label={t`Date and time`}
          locked={locked}
          onBlur={onLeave}
          onChange={(typed) => {
            setTyping(true);
            onText(jsonText({ until: { $expr: typed } }));
          }}
          value={until}
        />
      ) : null}
      <Invalid>{invalid}</Invalid>
    </FieldParts>
  );
};

const jsonLooks: ReadonlySet<FieldOf["look"]> = new Set([
  "value",
  "action",
  "ending",
  "people",
  "event",
  "match",
  "wait",
]);

/** Whether a field of this look holds its value as JSON, not an expression or words. */
const isJsonLook = (look: FieldOf["look"]): boolean => jsonLooks.has(look);

/** Whether a control shows what the field holds: else only its text does. */
const isShown = ({ field, text, data }: FieldEditorProps): boolean => {
  if (field.look === "rules") {
    return conditionIn(text, field.data ?? data) !== undefined;
  }
  if (field.look === "list") {
    return ["", "[]"].includes(text.trim()) || dataOf(data, text) !== undefined;
  }
  return (
    field.look !== "formula" &&
    (!isJsonLook(field.look) ||
      text.trim() === "" ||
      jsonOf(text) !== undefined)
  );
};

/** Whether a list may be gone through: a list, or an answer whose shape nobody says. */
const mayList = ({ kind, only }: ShownData): boolean =>
  only !== "rule" && (kind === "array" || kind === undefined);

/** What a person needs to know to go on with a field, under its control. */
const Described = ({ children }: { children: string | undefined }) =>
  children === undefined ? null : (
    <Text color="muted" size="sm">
      {children}
    </Text>
  );

/** Writes a value a control holds as its field's JSON: kept, or saved at once. */
const valueWriter =
  ({
    onCommit,
    onText,
  }: Pick<FieldEditorProps, "onCommit" | "onText">): OnValue =>
  (next, now) => {
    (now ? onCommit : onText)(jsonText(next));
  };

const WordsControl = ({
  field,
  text,
  invalid,
  locked,
  data,
  onText,
  onLeave,
  onKeep,
}: FieldEditorProps) => (
  <>
    <WordsField
      data={field.data ?? data}
      head={<Head field={field} />}
      invalid={invalid !== undefined}
      label={field.label}
      locked={locked}
      onKeep={field.keeps === true ? onKeep : undefined}
      onLeave={onLeave}
      onWords={onText}
      placeholder={field.example}
      rows={field.rows}
      words={text}
    />
    {field.blank !== undefined &&
    invalid === undefined &&
    text.trim() === "" ? (
      <Alert appearance="subtle" variant="warning">
        <AlertDescription>{field.blank}</AlertDescription>
      </Alert>
    ) : null}
    <Invalid>{invalid}</Invalid>
  </>
);

const RulesControl = ({
  field,
  text,
  invalid,
  locked,
  data: given,
  onEditFormula,
  onText,
  onCommit,
  onLeave,
}: FieldEditorProps & { onEditFormula?: () => void }) => {
  const data = field.data ?? given;
  const condition = conditionIn(text, data);
  return condition === undefined ? null : (
    <>
      <Head field={field} />
      <RuleEditor
        always={field.always ?? ""}
        condition={condition}
        data={data}
        locked={locked}
        onCommit={onCommit}
        onEditFormula={onEditFormula}
        onLeave={onLeave}
        onText={onText}
      />
      <Invalid>{invalid}</Invalid>
    </>
  );
};

const ListControl = ({
  field,
  text,
  locked,
  data,
  onCommit,
}: FieldEditorProps) => {
  const { t } = useLingui();
  const lists = data.filter(mayList);
  return (
    <>
      <Head field={field} />
      <DataButton
        data={lists}
        item={dataOf(data, text)}
        label={field.label}
        locked={locked}
        onPick={(item) => {
          onCommit(item.expression);
        }}
        placeholder={t`Choose a list`}
      />
      <Described>
        {lists.length === 0
          ? t`There is no list yet. Add one to the trigger, or a step before this one that gives a list.`
          : undefined}
      </Described>
    </>
  );
};

const ValueControl = (props: FieldEditorProps) => {
  const { field, text, invalid, locked, data, onLeave } = props;
  const value = text.trim() === "" ? {} : valueIn(text);
  // Details and lists have a name over their own names; one value alone
  // has its own, and in a row that opens they have one already.
  const headed =
    field.fold === undefined && (isDetails(value) || Array.isArray(value));
  const remove =
    field.remove !== undefined && text.trim() !== "" ? (
      <RemoveButton
        label={field.remove}
        locked={locked}
        onRemove={() => {
          props.onCommit("");
        }}
      />
    ) : null;
  const write = valueWriter(props);
  const editor = (
    <>
      <WorksOut value={field.worksOut === true}>
        <ValueEditor
          add={field.add}
          data={field.data ?? data}
          empty={field.empty}
          info={field.description}
          label={field.label}
          locked={locked}
          onLeave={onLeave}
          onValue={(next, now) => {
            const empty =
              field.remove !== undefined &&
              isDetails(next) &&
              Object.keys(next).length === 0;
            write(empty ? undefined : next, now);
          }}
          tools={remove}
          value={value}
        />
      </WorksOut>
      <Invalid>{invalid}</Invalid>
    </>
  );
  // Under its name as Finish's and End's fields are under theirs.
  return headed ? (
    <Section label={field.label} tools={remove}>
      {editor}
    </Section>
  ) : (
    editor
  );
};

/** What a run returns where it finishes, at a Finish step or End: each field the workflow returns. */
const EndingControl = (props: FieldEditorProps) => {
  const { field, text, invalid, locked, data, document, onLeave } = props;
  return (
    <>
      <EndingField
        data={data.filter(({ only }) => only !== "rule")}
        document={document}
        label={field.label}
        locked={locked}
        onLeave={onLeave}
        onValue={valueWriter(props)}
        result={valueIn(text)}
      />
      <Invalid>{invalid}</Invalid>
    </>
  );
};

/** What an action is given: a field for each thing it asks for, by its own name. */
const ActionControl = (props: FieldEditorProps) => {
  const { field, text, invalid, locked, data, document, workflow, onLeave } =
    props;
  return (
    <>
      <ActionFields
        workflow={workflow}
        call={field.call}
        data={data}
        document={document}
        label={field.label}
        locked={locked}
        onLeave={onLeave}
        onValue={valueWriter(props)}
        value={valueIn(text)}
      />
      <Invalid>{invalid}</Invalid>
    </>
  );
};

const PeopleControl = (props: FieldEditorProps) => {
  const { field, text, invalid, locked, data, workflow, onLeave } = props;
  const given = valueIn(text);
  const asked = askedIn(given, data);
  // Worked out by a formula that doesn't just list them.
  if (asked === undefined) {
    return (
      <ValueEditor
        data={data.filter(mayList)}
        label={field.label}
        locked={locked}
        onLeave={onLeave}
        onValue={valueWriter(props)}
        value={given}
      />
    );
  }
  return (
    <>
      <PeopleField
        asked={asked}
        data={data}
        label={field.label}
        locked={locked}
        onAsked={(next) => {
          valueWriter(props)(next, true);
        }}
        workflow={workflow}
      />
      <Invalid>{invalid}</Invalid>
    </>
  );
};

const EventControl = (props: FieldEditorProps) => {
  const { field, text, locked, document, data } = props;
  const held = recordOf(valueIn(text));
  const types: unknown[] = Array.isArray(held?.types) ? held.types : [];
  return (
    <EventField
      awaited={{
        events: textOf(held?.events),
        types: types.filter((each): each is string => typeof each === "string"),
      }}
      data={data}
      document={document}
      step={field.step ?? ""}
      locked={locked}
      onAwaited={(next) => {
        valueWriter(props)(next, true);
      }}
    />
  );
};

const SelectControl = ({
  field,
  text,
  invalid,
  locked,
  onCommit,
}: FieldEditorProps) => (
  <Labelled field={field} invalid={invalid}>
    <NativeSelect
      disabled={locked}
      onChange={(event) => {
        onCommit(event.target.value);
      }}
      value={text}
    >
      {(field.options ?? []).map((option) => (
        <NativeSelectOption key={option.value} value={option.value}>
          {option.label}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  </Labelled>
);

const OutputControl = ({
  field,
  text,
  invalid,
  locked,
  onText,
  onLeave,
  onCommit,
}: FieldEditorProps) => {
  const kindOf = useValueKindWords();
  return (
    <>
      {field.fold === undefined ? <Head field={field} /> : null}
      <OutputFields
        empty={field.empty}
        flagged={invalid !== undefined}
        kindWords={kindOf}
        locked={locked}
        onCommit={onCommit}
        onLeave={onLeave}
        onText={onText}
        text={text}
      />
    </>
  );
};

/** The control of a field, by its look, where one shows it. */
const Control = (props: FieldEditorProps & { onEditFormula?: () => void }) => {
  const { field, text, invalid, locked, data, onText, onCommit, onLeave } =
    props;
  switch (field.look) {
    case "words": {
      return <WordsControl {...props} />;
    }
    case "rules": {
      return <RulesControl {...props} />;
    }
    case "list": {
      return <ListControl {...props} />;
    }
    case "value": {
      return <ValueControl {...props} />;
    }
    case "action": {
      return <ActionControl {...props} />;
    }
    case "ending": {
      return <EndingControl {...props} />;
    }
    case "people": {
      return <PeopleControl {...props} />;
    }
    case "event": {
      return <EventControl {...props} />;
    }
    case "match": {
      return (
        <EventMatch
          data={data}
          locked={locked}
          match={valueIn(text)}
          onLeave={onLeave}
          onMatch={valueWriter(props)}
        />
      );
    }
    case "wait": {
      return <WaitControl {...props} />;
    }
    case "duration": {
      return (
        <FieldParts description={field.description} label={field.label}>
          <DurationControl
            invalid={invalid !== undefined}
            locked={locked}
            onCommit={onCommit}
            onLeave={onLeave}
            onText={onText}
            placeholder={field.example}
            text={text}
          />
          <Invalid>{invalid}</Invalid>
        </FieldParts>
      );
    }
    case "select": {
      return <SelectControl {...props} />;
    }
    case "fields": {
      return <OutputControl {...props} />;
    }
    case "formula": {
      return null;
    }
    default: {
      return field.look satisfies never;
    }
  }
};

/** Whether a field's control and its text say the same, so its builder may ask for either. */
export const hasText = ({ look }: FieldOf): boolean =>
  look === "rules" ||
  look === "value" ||
  look === "action" ||
  look === "ending";

/** A field of a panel: its control, or its text where nothing else shows it or its builder asks for it (`written`). */
export const FieldEditor = (props: FieldEditorProps) => {
  const { field, text, invalid, locked, written, onWritten, onText, onLeave } =
    props;
  const { t } = useLingui();
  // Its formula was asked for from a rule in it: focus goes along.
  const [editing, setEditing] = useState(false);
  const shown = isShown(props);
  const isJson = isJsonLook(field.look);
  // What comes of no rule is said in its place.
  const isEmpty =
    field.look === "rules" ? isWithoutRule(text) : text.trim() === "";
  const note = isEmpty ? undefined : field.note;
  if (shown && !written) {
    return (
      <div {...stylex.props(styles.section)}>
        <Control
          {...props}
          onEditFormula={() => {
            setEditing(true);
            onWritten(true);
          }}
        />
        <Described>{note}</Described>
      </div>
    );
  }
  return (
    <div {...stylex.props(styles.section)}>
      <Labelled
        field={{
          ...field,
          description: t`Written as a formula. Grasp can change it for you in the chat.`,
        }}
        invalid={invalid}
      >
        <FormulaEditor
          data={isJson ? [] : (field.data ?? props.data)}
          focus={editing}
          language={isJson ? "json" : "js"}
          locked={locked}
          onBlur={onLeave}
          onChange={(typed) => {
            // It may read as a control's halfway through a word: the text
            // stays under the caret until its builder asks for the fields.
            onWritten(true);
            onText(typed);
          }}
          value={text}
        />
      </Labelled>
      <Described>{note}</Described>
      {written && field.look !== "formula" ? (
        <span>
          <Button
            disabled={!shown}
            onClick={() => {
              setEditing(false);
              onWritten(false);
            }}
            size="xs"
            type="button"
            variant="ghost"
          >
            <Icon icon={SlidersHorizontalIcon} />
            {t`Show fields`}
          </Button>
        </span>
      ) : null}
    </div>
  );
};
