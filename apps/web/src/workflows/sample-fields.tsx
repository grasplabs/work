import type { WorkflowStartPeople } from "@grasp-os/shared/workflow-resources";
import { Button } from "@grasp-os/ui/components/button";
import { DatePicker } from "@grasp-os/ui/components/date-picker";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Icon, PlusIcon, XIcon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createContext, use } from "react";
import type { ReactElement, ReactNode } from "react";

import { fieldLabel } from "../components/json-fields.tsx";
import { ErrorText } from "../errors/error-text.tsx";
import { FieldParts } from "./field-parts.tsx";
import { partsOf, withPart } from "./param-values.ts";
import { PersonPicker } from "./person-field.tsx";
import {
  anyKinds,
  exampleOf,
  isSampleFile,
  nextRowKey,
} from "./sample-values.ts";
import type {
  AnyKind,
  SampleDraft,
  SampleFault,
  SampleProblem,
  SampleRow,
  SampleShape,
  SampleWords,
} from "./sample-values.ts";
import { blankOf } from "./trigger-inputs.ts";
import { numberText } from "./typed-number.ts";

// The fields that fill in a value of any shape (sample-values.ts): one for
// each part, named in words, with a list's items and a group's parts set in
// under their name. A part that may be left out has a round button that
// takes it out, and one under the fields that puts it back. A value whose
// shape nobody says is put together from named fields, each of a kind.
// Never JSON. What is added starts empty, as these fields may start a real
// run; in a test it starts from an example (`examples`).

const styles = stylex.create({
  stack: { display: "grid", rowGap: space["4"], minWidth: 0 },
  plainSet: { margin: 0, padding: 0, borderWidth: 0 },
  close: { display: "grid", rowGap: space["2"], minWidth: 0 },
  // What a list or a group holds, set in under its name.
  inner: {
    display: "grid",
    rowGap: space["3"],
    minWidth: 0,
    paddingInlineStart: space["3"],
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  row: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "start",
    columnGap: space["1"],
  },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    minHeight: size.controlSm,
  },
  named: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) 7.5rem auto",
    alignItems: "center",
    gap: space["2"],
  },
  parts: { display: "flex", gap: space["2"] },
  grow: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  short: { flexGrow: 0, flexShrink: 0, width: "7rem" },
  adds: { display: "flex", flexWrap: "wrap", gap: space["1"] },
});

/** What every field of a value takes. */
interface ValueProps {
  shape: SampleShape;
  draft: SampleDraft;
  /** What it is called, in words. */
  label: string;
  /** Where it is, as a fault names it. */
  path: readonly string[];
  fault: SampleFault | undefined;
  disabled: boolean;
  /** Whether this value itself offers a null choice (list items and root values). */
  nullable?: boolean;
  onChange: (draft: SampleDraft) => void;
}

/** The day the page was opened: any day will do in an example. */
const today = new Date();

/**
 * Example words for a field, and today, for the examples a form starts
 * from: what people write to each other where the field's name says it
 * holds that, about nothing in particular, else only that it is a sample.
 */
export const useSampleWords = (): SampleWords => {
  const { t } = useLingui();
  return {
    now: today,
    text: (name) => {
      const field = fieldLabel(name);
      switch (field.split(" ").at(-1)?.toLowerCase() ?? "") {
        case "message":
        case "question":
        case "request": {
          return t`Hello, could you help me with this today? Thank you.`;
        }
        case "reply":
        case "answer":
        case "response": {
          return t`Thank you for your message. We'll get back to you today.`;
        }
        default: {
          return field === "" ? t`This is sample text.` : t`Sample ${field}`;
        }
      }
    },
  };
};

type AnyDraft = Extract<SampleDraft, { readonly kind: "any" }>;

/** A value of no known shape as `as`: holding `example`, or empty. */
const anyDraft = (as: AnyKind, example?: string): AnyDraft => {
  const held: Record<AnyKind, SampleDraft> = {
    text: example ?? "",
    number: example === undefined ? "" : "1",
    yes: example !== undefined,
    empty: "",
    list: { kind: "list", rows: [] },
    group: { kind: "list", rows: [] },
  };
  return { kind: "any", as, draft: held[as] };
};

/** Whether what is added starts from an example, not empty. */
const Examples = createContext(false);

/** Whom a field that takes a person may name, once read. */
const People = createContext<WorkflowStartPeople | null>(null);

/** What a field, an item or a value someone adds starts from. */
const useStart = () => {
  const examples = use(Examples);
  const words = useSampleWords();
  return {
    of: (shape: SampleShape, name: string): SampleDraft =>
      examples ? exampleOf(shape, name, words) : blankOf(shape),
    as: (as: AnyKind, name: string): AnyDraft =>
      examples ? anyDraft(as, words.text(name)) : anyDraft(as),
  };
};

/** Why a field can't be sent, in words that say what to do. */
const useProblemWords = (): ((
  problem: SampleProblem,
  shape: SampleShape
) => string) => {
  const { t, i18n } = useLingui();
  return (problem, shape) => {
    const { min: least = 0, max: most = 0 } =
      "min" in shape || "max" in shape ? shape : {};
    const min = numberText(least, i18n.locale);
    const max = numberText(most, i18n.locale);
    const words: Record<SampleProblem, string> = {
      missing:
        shape.kind === "person"
          ? t`Choose a person or team.`
          : t`Fill this in.`,
      number: t`Type a number.`,
      integer: t`Type a whole number.`,
      low: t`Type ${min} or more.`,
      high: t`Type ${max} or less.`,
      short:
        shape.kind === "list"
          ? t`Add more items: it needs at least ${min}.`
          : t`Use at least ${min} characters.`,
      long:
        shape.kind === "list"
          ? t`Remove some items: it takes at most ${max}.`
          : t`Use at most ${max} characters.`,
      email: t`Type an email address.`,
      url: t`Type a web address that starts with https://.`,
      money: t`Type an amount, such as 100.00, and a currency, such as EUR.`,
      unnamed: t`Give this field a name.`,
      twice: t`Another field has this name. Choose a different one.`,
    };
    return words[problem];
  };
};

const samePath = (one: readonly string[], other: readonly string[]): boolean =>
  one.length === other.length && one.every((each, at) => each === other[at]);

/** A field on one line of its own, with what is wrong with it. */
const Line = ({
  label,
  wrong,
  disabled,
  children,
  beside = false,
}: {
  label: string;
  wrong: string | undefined;
  disabled: boolean;
  children: ReactNode;
  /** The control stands at the end of the label's row. */
  beside?: boolean;
}) => (
  <Field
    disabled={disabled}
    orientation={beside ? "horizontal" : "vertical"}
    {...(wrong === undefined ? {} : { "data-invalid": true })}
  >
    <FieldLabel>{label}</FieldLabel>
    {children}
    <ErrorText>{wrong}</ErrorText>
  </Field>
);

const clockStep = (clock: string): string | undefined => {
  if (clock.includes(".")) {
    return "0.001";
  }
  return clock.length > 5 ? "1" : undefined;
};

/** A day, and its time where it has one. */
const DateParts = ({
  text,
  label,
  time,
  invalid,
  disabled,
  onChange,
}: {
  text: string;
  label: string;
  time: boolean;
  invalid: boolean;
  disabled: boolean;
  onChange: (text: string) => void;
}) => {
  const { t } = useLingui();
  const [day = "", clock = "09:00"] = text.split("T");
  return (
    <div {...stylex.props(styles.parts)}>
      <DatePicker
        aria-invalid={invalid}
        aria-label={label}
        disabled={disabled}
        onValueChange={(picked) => {
          // One date, never a range: none once it is cleared.
          const next = typeof picked === "string" ? picked : "";
          onChange(time ? `${next}T${clock}` : next);
        }}
        style={styles.grow}
        value={day === "" ? null : day}
      />
      {time ? (
        <Input
          aria-invalid={invalid}
          aria-label={t`Time of ${label}`}
          disabled={disabled}
          onValueChange={(typed) => {
            onChange(`${day}T${typed}`);
          }}
          step={clockStep(clock)}
          style={styles.short}
          type="time"
          value={clock}
        />
      ) : null}
    </div>
  );
};

/** An amount and its currency. */
const MoneyParts = ({
  text,
  invalid,
  disabled,
  onChange,
}: {
  text: string;
  invalid: boolean;
  disabled: boolean;
  onChange: (text: string) => void;
}) => {
  const { t } = useLingui();
  const { amount = "", currency = "" } = partsOf(text);
  return (
    <div {...stylex.props(styles.parts)}>
      <Input
        aria-invalid={invalid}
        aria-label={t`Amount`}
        disabled={disabled}
        inputMode="decimal"
        onValueChange={(typed) => {
          onChange(withPart(text, "amount", typed));
        }}
        style={styles.grow}
        value={amount}
      />
      <Input
        aria-invalid={invalid}
        aria-label={t`Currency`}
        disabled={disabled}
        onValueChange={(typed) => {
          onChange(withPart(text, "currency", typed));
        }}
        style={styles.short}
        value={currency}
      />
    </div>
  );
};

/** Whether a value on one line takes more than one control, each with a name of its own. */
const inParts = (shape: SampleShape): boolean =>
  shape.kind === "money" || (shape.kind === "date" && shape.as !== "day");

/** The control of a value that is one line. */
const LineControl = ({
  shape,
  text,
  label,
  invalid,
  disabled,
  onChange,
}: {
  shape: SampleShape;
  text: string;
  label: string;
  invalid: boolean;
  disabled: boolean;
  onChange: (text: string) => void;
}) => {
  const { t } = useLingui();
  const people = use(People);
  if (shape.kind === "person") {
    return (
      <PersonPicker
        disabled={disabled}
        onChange={onChange}
        people={people}
        value={text}
      />
    );
  }
  if (shape.kind === "choice") {
    return (
      <NativeSelect
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        value={text}
      >
        {shape.values.includes(text) ? null : (
          <NativeSelectOption value={text}>{t`Choose…`}</NativeSelectOption>
        )}
        {shape.values.map((value) => (
          <NativeSelectOption key={value} value={value}>
            {value}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    );
  }
  if (shape.kind === "date") {
    return (
      <DateParts
        disabled={disabled}
        invalid={invalid}
        label={label}
        onChange={onChange}
        text={text}
        time={shape.as !== "day"}
      />
    );
  }
  if (shape.kind === "money") {
    return (
      <MoneyParts
        disabled={disabled}
        invalid={invalid}
        onChange={onChange}
        text={text}
      />
    );
  }
  if (shape.kind === "text" && shape.format === undefined) {
    return (
      <Textarea
        disabled={disabled}
        onValueChange={onChange}
        rows={1}
        value={text}
      />
    );
  }
  return (
    <Input
      disabled={disabled}
      inputMode={shape.kind === "number" ? "decimal" : undefined}
      onValueChange={onChange}
      type={shape.kind === "text" ? shape.format : "text"}
      value={text}
    />
  );
};

/** A round button that takes `label` out: a field with no name yet, without one. */
const Remove = ({
  label,
  disabled,
  onRemove,
}: {
  label: string | undefined;
  disabled: boolean;
  onRemove: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Button
      aria-label={
        label === undefined ? t`Remove this field` : t`Remove ${label}`
      }
      disabled={disabled}
      onClick={onRemove}
      size="icon-sm"
      type="button"
      variant="ghost"
    >
      <Icon icon={XIcon} />
    </Button>
  );
};

/** A quiet button that puts something in. */
const Add = ({
  children,
  disabled,
  onAdd,
}: {
  children: ReactNode;
  disabled: boolean;
  onAdd: () => void;
}) => (
  <Button
    disabled={disabled}
    onClick={onAdd}
    size="sm"
    type="button"
    variant="ghost"
  >
    <Icon icon={PlusIcon} />
    {children}
  </Button>
);

/** `rows` with `row` in place of the one of its key. */
const withRow = (rows: readonly SampleRow[], row: SampleRow): SampleRow[] =>
  rows.map((each) => (each.key === row.key ? row : each));

const withoutRow = (rows: readonly SampleRow[], key: string): SampleRow[] =>
  rows.filter((each) => each.key !== key);

/** A list's items, one under the other, each taken out by its round button. */
const Items = ({
  item,
  rows,
  label,
  path,
  fault,
  disabled,
  onRows,
}: Omit<ValueProps, "shape" | "draft" | "onChange"> & {
  item: SampleShape;
  rows: readonly SampleRow[];
  onRows: (rows: SampleRow[]) => void;
}) => {
  const { t } = useLingui();
  const start = useStart();
  return (
    <div {...stylex.props(styles.inner)}>
      {rows.map((row, at) => {
        const number = at + 1;
        const name = t`${label} ${number}`;
        return (
          <div key={row.key} {...stylex.props(styles.row)}>
            {/* oxlint-disable-next-line no-use-before-define -- the two recurse */}
            <ValueField
              disabled={disabled}
              draft={row.draft}
              fault={fault}
              label={name}
              nullable={item.nullable === true}
              onChange={(draft) => {
                onRows(withRow(rows, { ...row, draft }));
              }}
              path={[...path, row.key]}
              shape={item}
            />
            <Remove
              disabled={disabled}
              label={name}
              onRemove={() => {
                onRows(withoutRow(rows, row.key));
              }}
            />
          </div>
        );
      })}
      <span>
        <Add
          disabled={disabled}
          onAdd={() => {
            onRows([
              ...rows,
              {
                key: nextRowKey(rows),
                name: "",
                draft: start.of(item, label),
              },
            ]);
          }}
        >
          {t`Add item`}
        </Add>
      </span>
    </div>
  );
};

const isAnyKind = (kind: string): kind is AnyKind =>
  anyKinds.some((each) => each === kind);

/** Picks what kind of value one of no known shape is. */
const KindSelect = ({
  as,
  label,
  disabled,
  onPick,
}: {
  as: AnyKind;
  label: string | undefined;
  disabled: boolean;
  onPick: (as: AnyKind) => void;
}) => {
  const { t } = useLingui();
  const words: Record<AnyKind, string> = {
    text: t({ message: "Text", context: "a kind of value" }),
    number: t({ message: "Number", context: "a kind of value" }),
    yes: t({ message: "Yes or no", context: "a kind of value" }),
    list: t({ message: "List", context: "a kind of value" }),
    group: t({ message: "Fields", context: "a kind of value" }),
    empty: t({ message: "Empty", context: "a kind of value" }),
  };
  return (
    <NativeSelect
      aria-label={
        label === undefined ? t`Kind of this field` : t`Kind of ${label}`
      }
      disabled={disabled}
      onChange={(event) => {
        if (isAnyKind(event.target.value)) {
          onPick(event.target.value);
        }
      }}
      value={as}
    >
      {anyKinds.map((kind) => (
        <NativeSelectOption key={kind} value={kind}>
          {words[kind]}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
};

/** Fields someone names: each its name, its kind and what it holds. */
const NamedFields = ({
  rows,
  path,
  fault,
  disabled,
  onRows,
}: Pick<ValueProps, "path" | "fault" | "disabled"> & {
  rows: readonly SampleRow[];
  onRows: (rows: SampleRow[]) => void;
}) => {
  const { t } = useLingui();
  const start = useStart();
  const problemWords = useProblemWords();
  return (
    <div {...stylex.props(styles.stack)}>
      {rows.map((row) => {
        const at = [...path, row.key];
        const label = row.name.trim() === "" ? undefined : row.name;
        const { draft } = row;
        const held: AnyDraft =
          typeof draft === "object" && draft.kind === "any"
            ? draft
            : anyDraft("text");
        const misnamed =
          fault !== undefined &&
          (fault.problem === "unnamed" || fault.problem === "twice") &&
          samePath(fault.path, at)
            ? problemWords(fault.problem, { kind: "any" })
            : undefined;
        return (
          <div key={row.key} {...stylex.props(styles.close)}>
            <div {...stylex.props(styles.named)}>
              <Input
                aria-invalid={misnamed !== undefined}
                aria-label={t`Field name`}
                disabled={disabled}
                onValueChange={(name) => {
                  onRows(withRow(rows, { ...row, name }));
                }}
                placeholder={t`Name, such as status`}
                value={row.name}
              />
              <KindSelect
                as={held.as}
                disabled={disabled}
                label={label}
                onPick={(as) => {
                  onRows(
                    withRow(rows, {
                      ...row,
                      draft: start.as(as, row.name),
                    })
                  );
                }}
              />
              <Remove
                disabled={disabled}
                label={label}
                onRemove={() => {
                  onRows(withoutRow(rows, row.key));
                }}
              />
            </div>
            <ErrorText>{misnamed}</ErrorText>
            {/* oxlint-disable-next-line no-use-before-define -- the two recurse */}
            <AnyValue
              disabled={disabled}
              draft={held}
              fault={misnamed === undefined ? fault : undefined}
              label={
                label ?? t({ message: "Value", context: "what a field holds" })
              }
              onChange={(next) => {
                onRows(withRow(rows, { ...row, draft: next }));
              }}
              path={at}
            />
          </div>
        );
      })}
      <span>
        <Add
          disabled={disabled}
          onAdd={() => {
            onRows([
              ...rows,
              {
                key: nextRowKey(rows),
                name: "",
                draft: start.as("text", ""),
              },
            ]);
          }}
        >
          {t`Add field`}
        </Add>
      </span>
    </div>
  );
};

/** What a value of no known shape holds, by the kind picked for it. */
const AnyValue = ({
  draft,
  label,
  path,
  fault,
  disabled,
  onChange,
}: Omit<ValueProps, "shape" | "draft"> & { draft: AnyDraft }) => {
  const { as, draft: held } = draft;
  const change = (next: SampleDraft): void => {
    onChange({ kind: "any", as, draft: next });
  };
  if (as === "empty") {
    return null;
  }
  if (as === "list" || as === "group") {
    const rows =
      typeof held === "object" && held.kind === "list" ? held.rows : [];
    const onRows = (next: SampleRow[]): void => {
      change({ kind: "list", rows: next });
    };
    return as === "list" ? (
      <Items
        disabled={disabled}
        fault={fault}
        item={{ kind: "any" }}
        label={label}
        onRows={onRows}
        path={path}
        rows={rows}
      />
    ) : (
      <div {...stylex.props(path.length > 0 && styles.inner)}>
        <NamedFields
          disabled={disabled}
          fault={fault}
          onRows={onRows}
          path={path}
          rows={rows}
        />
      </div>
    );
  }
  const shape: SampleShape =
    as === "number" ? { kind: "number", integer: false } : { kind: as };
  return (
    // oxlint-disable-next-line no-use-before-define -- the two recurse
    <ValueField
      disabled={disabled}
      draft={held}
      fault={fault}
      label={label}
      onChange={change}
      path={path}
      shape={shape}
    />
  );
};

/** A group's parts, each a field; those left out wait under them. */
const Parts = ({
  shape,
  fields,
  path,
  fault,
  disabled,
  onChange,
}: Pick<ValueProps, "path" | "fault" | "disabled" | "onChange"> & {
  shape: SampleShape & { kind: "group" };
  fields: Readonly<Record<string, SampleDraft>>;
}) => {
  const start = useStart();
  const left = shape.fields.filter(({ name }) => !Object.hasOwn(fields, name));
  return (
    <div {...stylex.props(styles.stack)}>
      {shape.fields.map((field) => {
        const held = fields[field.name];
        if (
          held === undefined ||
          (field.shape.kind === "fixed" && field.shape.spare === undefined)
        ) {
          return null;
        }
        const label = fieldLabel(field.name);
        const value = (
          // oxlint-disable-next-line no-use-before-define -- the two recurse
          <ValueField
            disabled={disabled}
            draft={held}
            fault={fault}
            label={label}
            nullable={
              field.shape.nullable === true && field.shape.spare !== "null"
            }
            onChange={(draft) => {
              onChange({
                kind: "group",
                fields: { ...fields, [field.name]: draft },
              });
            }}
            path={[...path, field.name]}
            shape={field.shape}
          />
        );
        return field.shape.spare === undefined ? (
          <div key={field.name}>{value}</div>
        ) : (
          <div key={field.name} {...stylex.props(styles.row)}>
            {value}
            <Remove
              disabled={disabled}
              label={label}
              onRemove={() => {
                onChange({
                  kind: "group",
                  fields: Object.fromEntries(
                    Object.entries(fields).filter(
                      ([name]) => name !== field.name
                    )
                  ),
                });
              }}
            />
          </div>
        );
      })}
      {left.length === 0 ? null : (
        <div {...stylex.props(styles.adds)}>
          {left.map((field) => (
            <Add
              disabled={disabled}
              key={field.name}
              onAdd={() => {
                onChange({
                  kind: "group",
                  fields: {
                    ...fields,
                    [field.name]: start.of(field.shape, field.name),
                  },
                });
              }}
            >
              {fieldLabel(field.name)}
            </Add>
          ))}
        </div>
      )}
    </div>
  );
};

/** A fixed literal value in words for an optional fixed field. */
const fixedValueText = (
  value: unknown,
  locale: string,
  words: { empty: string; yes: string; no: string }
): string => {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return numberText(value, locale);
  }
  if (typeof value === "boolean") {
    return value ? words.yes : words.no;
  }
  return value === null || value === undefined
    ? words.empty
    : JSON.stringify(value);
};

/** One value and its name: a line, a switch, a list, a group or one built by hand. */
const ValueField = ({
  shape,
  draft,
  label,
  path,
  fault,
  disabled,
  nullable = false,
  onChange,
}: ValueProps) => {
  const problemWords = useProblemWords();
  const { t, i18n } = useLingui();
  const start = useStart();
  const wrong =
    fault !== undefined && samePath(fault.path, path)
      ? problemWords(fault.problem, shape)
      : undefined;
  const emptyWord = t({ message: "Empty", context: "a kind of value" });
  const valueWord = t({ message: "Value", context: "what a field holds" });
  if (typeof draft === "object" && draft.kind === "null") {
    return (
      <div {...stylex.props(styles.head)}>
        <Text size="sm" weight="medium">
          {label}
        </Text>
        <Text color="muted" size="sm">
          {emptyWord}
        </Text>
        <Add
          disabled={disabled}
          onAdd={() => {
            onChange(
              start.of(
                { ...shape, spare: undefined, nullable: undefined },
                label
              )
            );
          }}
        >
          {valueWord}
        </Add>
      </div>
    );
  }
  const clearToNull = nullable ? (
    <Button
      aria-label={`${label}: ${emptyWord}`}
      disabled={disabled}
      onClick={() => {
        onChange({ kind: "null" });
      }}
      size="xs"
      type="button"
      variant="ghost"
    >
      {emptyWord}
    </Button>
  ) : null;
  const withClear = (node: ReactElement): ReactElement =>
    clearToNull === null ? (
      node
    ) : (
      <div {...stylex.props(styles.row)}>
        {node}
        {clearToNull}
      </div>
    );
  if (shape.kind === "fixed") {
    return withClear(
      <div {...stylex.props(styles.head)}>
        <Text size="sm" weight="medium">
          {label}
        </Text>
        <Text color="muted" size="sm">
          {fixedValueText(shape.value, i18n.locale, {
            empty: emptyWord,
            yes: t`Yes`,
            no: t`No`,
          })}
        </Text>
      </div>
    );
  }
  if (typeof draft === "boolean") {
    return withClear(
      <Line beside disabled={disabled} label={label} wrong={wrong}>
        <Switch
          checked={draft}
          disabled={disabled}
          onCheckedChange={(checked) => {
            onChange(checked);
          }}
        />
      </Line>
    );
  }
  if (typeof draft === "string") {
    const control = (
      <LineControl
        disabled={disabled}
        invalid={wrong !== undefined}
        label={label}
        onChange={onChange}
        shape={shape}
        text={draft}
      />
    );
    return withClear(
      inParts(shape) ? (
        <FieldParts label={label}>
          {control}
          <ErrorText>{wrong}</ErrorText>
        </FieldParts>
      ) : (
        <Line disabled={disabled} label={label} wrong={wrong}>
          {control}
        </Line>
      )
    );
  }
  let body: ReactNode = null;
  if (draft.kind === "any") {
    body = (
      <AnyValue
        disabled={disabled}
        draft={draft}
        fault={fault}
        label={label}
        onChange={onChange}
        path={path}
      />
    );
  } else if (isSampleFile(shape)) {
    body = (
      <Text color="muted" size="sm">
        {t`Sample file. The step that reads it supplies its text.`}
      </Text>
    );
  } else if (draft.kind === "group" && shape.kind === "group") {
    body = (
      <div {...stylex.props(styles.inner)}>
        <Parts
          disabled={disabled}
          fault={fault}
          fields={draft.fields}
          onChange={onChange}
          path={path}
          shape={shape}
        />
      </div>
    );
  } else if (draft.kind === "list" && shape.kind === "list") {
    body = (
      <Items
        disabled={disabled}
        fault={fault}
        item={shape.item}
        label={label}
        onRows={(rows) => {
          onChange({ kind: "list", rows });
        }}
        path={path}
        rows={draft.rows}
      />
    );
  }
  return (
    <fieldset
      aria-label={label}
      {...stylex.props(styles.close, styles.plainSet)}
    >
      <div {...stylex.props(styles.head)}>
        <Text size="sm" weight="medium">
          {label}
        </Text>
        {draft.kind === "any" ? (
          <KindSelect
            as={draft.as}
            disabled={disabled}
            label={label}
            onPick={(as) => {
              onChange(start.as(as, label));
            }}
          />
        ) : (
          clearToNull
        )}
      </div>
      {draft.kind === "list" && draft.rows.length === 0 ? (
        <Text color="muted" size="sm">{t`No items.`}</Text>
      ) : null}
      {body}
      <ErrorText>{wrong}</ErrorText>
    </fieldset>
  );
};

/**
 * The fields of a value of `shape`, holding `draft`. A group's parts stand
 * on their own; any other value is one field called `name`. `fault` marks
 * the field that can't be sent. With `examples`, for a test, what is added
 * starts from an example.
 */
export const SampleFields = ({
  shape,
  draft,
  name,
  fault,
  disabled = false,
  examples = false,
  people = null,
  onChange,
}: {
  shape: SampleShape;
  draft: SampleDraft;
  name: string;
  fault?: SampleFault | undefined;
  disabled?: boolean;
  examples?: boolean;
  /** Whom a field that takes a person may name, once read. */
  people?: WorkflowStartPeople | null;
  onChange: (draft: SampleDraft) => void;
}) => (
  <Examples value={examples}>
    <People value={people}>
      {shape.kind === "group" &&
      shape.spare !== "null" &&
      typeof draft === "object" &&
      draft.kind === "group" ? (
        <Parts
          disabled={disabled}
          fault={fault}
          fields={draft.fields}
          onChange={onChange}
          path={[]}
          shape={shape}
        />
      ) : (
        <ValueField
          disabled={disabled}
          draft={draft}
          fault={fault}
          label={name}
          nullable={shape.nullable === true}
          onChange={onChange}
          path={[]}
          shape={shape}
        />
      )}
    </People>
  </Examples>
);
