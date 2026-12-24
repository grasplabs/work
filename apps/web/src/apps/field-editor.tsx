import { fieldCode, fieldKindCode } from "@grasp-os/shared/data-model";
import type {
  DataModelField,
  DataModelTable,
  FieldKind,
  FieldType,
} from "@grasp-os/shared/data-model";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldSeparator,
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGrid,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  RadioGroup,
  RadioGroupItem,
} from "@grasp-os/ui/components/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  DatabaseIcon,
  Icon,
  PlusIcon,
  TrashIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import { i18n } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { formatCompact } from "../format.ts";
import { numberText, typedNumber } from "../workflows/typed-number.ts";
import type { ModelChange, ModelOperation } from "./data-model-changes.tsx";
import { kindIcon, pickedKinds, useFieldKinds } from "./field-kinds.tsx";
import type { KindOption } from "./field-kinds.tsx";
import { identifierOf } from "./identifier.ts";

// A table's fields in its Data view's Fields page, as a no-code tool
// shows them: the fields in a column of their own, in their order (each
// moved up or down to its place), and the one open beside them with an
// editor of its own kind: a choice's options as a list to add to, reorder
// and remove from, a number's decimals and bounds, a link's table. A new
// field starts from its kind, picked from every kind laid out with what it
// holds. Each editor offers only what the definition's types take
// (`FieldType`), and saves through the definition's own operations, as the
// chat's agent does.

// How tall the field list may grow above the editor on a narrow screen,
// and how wide it stands beside it on a wide one: room for a field's
// name, its type and its reorder buttons on one row. Damsko has no token
// for a side list's measure (app-data-model.tsx's table list takes one too).
const LIST_TALL = "16rem";
const LIST_WIDE = "18rem";

const styles = stylex.create({
  // Flush to the pane's edges, as the table list beside it is: one
  // hairline parts the list from the field open, beside it or, on a
  // narrow screen, under it.
  view: {
    display: "flex",
    flexDirection: { default: "column", [media.md]: "row" },
    flexGrow: 1,
    minHeight: 0,
  },
  rail: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    maxHeight: { default: LIST_TALL, [media.md]: "none" },
    width: { default: "auto", [media.md]: LIST_WIDE },
    borderBlockEndWidth: { default: size.hairline, [media.md]: 0 },
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
    borderInlineEndWidth: { default: 0, [media.md]: size.hairline },
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
  },
  // The list's name, its count and its one action, its words on the
  // toolbar's start edge above it, as a table's first column is.
  railHead: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space[2],
    paddingBlock: space[2],
    paddingInline: space.tableCellInline,
  },
  list: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingBlockEnd: space[2],
  },
  // A row's words take what its reorder buttons leave: never pushed onto
  // a line of their own under it.
  rowWords: { flexBasis: 0 },
  typeLine: {
    display: "inline-flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space[2],
  },
  editor: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    paddingBlock: space[6],
    paddingInline: space[4],
    overflowY: "auto",
  },
  // The field open, a form's width at most, in the middle of its pane.
  sheet: { width: "100%", marginInline: "auto" },
  card: {
    width: "100%",
    maxWidth: size.formWidth,
    marginInline: "auto",
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: space[3],
    minWidth: 0,
  },
  body: {
    display: "flex",
    flexDirection: "column",
    gap: space[5],
  },
  grow: { flexGrow: 1, minWidth: 0 },
  bare: { margin: 0, padding: 0, listStyle: "none" },
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: space[3],
  },
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: space[2],
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
  },
  end: { marginInlineStart: "auto" },
  kindWords: {
    display: "inline-flex",
    alignItems: "center",
    gap: space[2],
  },
});

/** A choice's option as it is edited: its value, and an ID it keeps while moved. */
interface Option {
  id: string;
  value: string;
}

/** The fewest and the most a field takes, as typed: empty for no bound. */
interface TypedBounds {
  min: string;
  max: string;
}

/**
 * A field as it is edited: its name and bounds as typed, its type, a
 * choice's options.
 */
interface Draft {
  name: string;
  /** Its kind and what that takes, but its bounds and options (`typeOf`). */
  type: FieldType;
  bounds: TypedBounds;
  options: Option[];
  required: boolean;
}

/** A field's type of `kind`, with nothing more set: a link's to the first table. */
const blankType = (kind: FieldKind, tables: readonly string[]): FieldType => {
  switch (kind) {
    case "text":
    case "email": {
      return { kind, trim: false, min: null, max: null };
    }
    case "number": {
      return { kind, integer: false, min: null, max: null };
    }
    case "boolean": {
      return { kind, default: null };
    }
    case "choice": {
      return { kind, values: [] };
    }
    case "link": {
      return { kind, table: tables[0] ?? "", cascade: false };
    }
    case "date":
    case "person":
    case "file":
    case "money": {
      return { kind };
    }
    case "other": {
      return { kind };
    }
    default: {
      return { kind: "other" };
    }
  }
};

/** Options for `values`, each with an ID of its own. */
const optionsOf = (values: readonly string[]): Option[] =>
  values.map((value) => ({ id: crypto.randomUUID(), value }));

/** A bound as a person types it: empty for none. */
const boundText = (bound: number | null): string =>
  bound === null ? "" : numberText(bound, i18n.locale);

/** `type`'s bounds as a person types them. */
const boundsOf = (type: FieldType): TypedBounds =>
  "min" in type
    ? { min: boundText(type.min), max: boundText(type.max) }
    : { min: "", max: "" };

/** A draft of `field` as it is; a new field's of `kind`. */
const draftOf = (
  field: DataModelField | undefined,
  kind: FieldKind,
  tables: readonly string[]
): Draft => {
  const type = field?.type ?? blankType(kind, tables);
  return {
    name: field?.name ?? "",
    type,
    bounds: boundsOf(type),
    options: optionsOf(type.kind === "choice" ? type.values : []),
    required: field?.required ?? false,
  };
};

/**
 * A bound as typed, for a field of `type` that has `held`: `held` itself
 * while its text stands as it came, which can show fewer decimals than it
 * has; null while the box is empty, undefined while it reads as none. Text
 * counts its characters, in whole numbers from 0.
 */
const boundOf = (
  type: FieldType,
  held: number | null,
  text: string
): number | null | undefined => {
  if (text === boundText(held)) {
    return held;
  }
  if (text.trim() === "") {
    return null;
  }
  const bound = typedNumber(text, i18n.locale);
  const counts =
    bound !== undefined && Number.isSafeInteger(bound) && bound >= 0;
  return type.kind === "number" || counts ? bound : undefined;
};

/** Both of `type`'s bounds as typed (`boundOf`); null each for a type of none. */
const typedBounds = (type: FieldType, { min, max }: TypedBounds) =>
  "min" in type
    ? { min: boundOf(type, type.min, min), max: boundOf(type, type.max, max) }
    : { min: null, max: null };

/** Whether the fewest is more than the most. */
const crossed = (min: number | null, max: number | null): boolean =>
  min !== null && max !== null && min > max;

/** The type a draft declares; undefined while it lacks what its kind needs. */
const typeOf = (draft: Draft): FieldType | undefined => {
  const { type } = draft;
  if (type.kind === "choice") {
    const values = [
      ...new Set(
        draft.options
          .map(({ value }) => value.trim())
          .filter((value) => value !== "")
      ),
    ];
    return values.length === 0 ? undefined : { kind: "choice", values };
  }
  if (type.kind === "link") {
    return type.table === "" ? undefined : type;
  }
  if ("min" in type) {
    const { min, max } = typedBounds(type, draft.bounds);
    return min === undefined || max === undefined || crossed(min, max)
      ? undefined
      : { ...type, min, max };
  }
  return type;
};

/** Whether a field of `type` fills itself in: a yes or no with a default. */
const fillsItself = (type: FieldType): boolean =>
  type.kind === "boolean" && type.default !== null;

/**
 * The code a draft declares a field of, as the definition's operations
 * take it; undefined while it lacks what its kind needs. A field whose
 * type stays keeps its own code, so a change of `required` keeps every
 * constraint code gave it.
 */
const codeOf = (
  draft: Draft,
  field: DataModelField | undefined
): string | undefined => {
  const type = typeOf(draft);
  if (type === undefined) {
    return undefined;
  }
  const required = draft.required || fillsItself(type);
  // A field keeps what its editor doesn't say while it stays its kind:
  // whether it holds null, and its default while it stays required (a
  // yes or no's own default is its type's).
  const sameKind = field !== undefined && field.type.kind === type.kind;
  const nullable = sameKind && field.nullable ? ".nullable()" : "";
  const defaulted =
    sameKind && required && type.kind !== "boolean"
      ? (field.defaultCode ?? "")
      : "";
  const kept =
    field !== undefined &&
    JSON.stringify(type) === JSON.stringify(field.type) &&
    type.kind !== "boolean";
  if (kept) {
    return fieldCode(`${field.code}${defaulted}`, required);
  }
  const code = fieldKindCode(type) ?? field?.code;
  return code === undefined
    ? undefined
    : fieldCode(`${code}${nullable}${defaulted}`, required);
};

/** The operations that make `field` (none for a new one) what `draft` says. */
const operationsOf = (
  table: string,
  field: DataModelField | undefined,
  draft: Draft
): ModelOperation[] => {
  const name = identifierOf(draft.name);
  const code = codeOf(draft, field);
  if (code === undefined || name === "") {
    return [];
  }
  if (field === undefined) {
    return [{ op: "addField", table, name, type: code }];
  }
  const unchanged =
    draft.required === field.required &&
    JSON.stringify(typeOf(draft)) === JSON.stringify(field.type);
  return [
    ...(name === field.name
      ? []
      : [{ op: "renameField", table, field: field.name, name } as const]),
    ...(unchanged
      ? []
      : [{ op: "changeField", table, field: name, type: code } as const]),
  ];
};

/** `items` with the one at `from` put at `to`. */
const moved = <T,>(items: readonly T[], from: number, to: number): T[] => {
  const item = items[from];
  if (item === undefined) {
    return [...items];
  }
  const rest = items.filter((_, index) => index !== from);
  return [...rest.slice(0, to), item, ...rest.slice(to)];
};

/** Two number boxes side by side: the fewest and the most a field takes. */
const Bounds = ({
  type,
  bounds,
  minLabel,
  maxLabel,
  disabled,
  onChange,
}: {
  type: FieldType;
  bounds: TypedBounds;
  minLabel: string;
  maxLabel: string;
  disabled: boolean;
  onChange: (bounds: TypedBounds) => void;
}) => {
  const { min, max } = typedBounds(type, bounds);
  const isCrossed = crossed(min ?? null, max ?? null);
  const minWrong = min === undefined || isCrossed;
  const maxWrong = max === undefined || isCrossed;
  const inputMode = type.kind === "number" ? "decimal" : "numeric";
  return (
    <div {...stylex.props(styles.pair)}>
      <Field data-invalid={minWrong}>
        <FieldLabel>{minLabel}</FieldLabel>
        <Input
          aria-invalid={minWrong || undefined}
          aria-label={minLabel}
          disabled={disabled}
          inputMode={inputMode}
          onValueChange={(typed) => {
            onChange({ ...bounds, min: typed });
          }}
          value={bounds.min}
        />
      </Field>
      <Field data-invalid={maxWrong}>
        <FieldLabel>{maxLabel}</FieldLabel>
        <Input
          aria-invalid={maxWrong || undefined}
          aria-label={maxLabel}
          disabled={disabled}
          inputMode={inputMode}
          onValueChange={(typed) => {
            onChange({ ...bounds, max: typed });
          }}
          value={bounds.max}
        />
      </Field>
    </div>
  );
};

/** A switch with its label beside it. */
const Toggle = ({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) => (
  <Field orientation="horizontal" disabled={disabled}>
    <FieldLabel>{label}</FieldLabel>
    <Switch
      checked={checked}
      onCheckedChange={(next) => {
        onChange(next);
      }}
    />
  </Field>
);

/**
 * A choice's options: each typed in place, moved up or down, removed; new
 * ones added under them. A list of boxes, not a RowList: a row there holds
 * words, and an option is edited where it stands.
 */
const ChoiceOptions = ({
  options,
  disabled,
  onChange,
}: {
  options: Option[];
  disabled: boolean;
  onChange: (options: Option[]) => void;
}) => {
  const { t } = useLingui();
  const id = useId();
  const [typed, setTyped] = useState("");
  const add = (): void => {
    const value = typed.trim();
    if (value === "") {
      return;
    }
    onChange([...options, { id: crypto.randomUUID(), value }]);
    setTyped("");
  };
  const move = (from: number, to: number): void => {
    const name = options[from]?.value ?? "";
    const place = to + 1;
    onChange(moved(options, from, to));
    announce(t`${name} is now at place ${place}.`);
  };
  return (
    <div {...stylex.props(styles.stack)}>
      <Text id={`${id}-options`} size="sm" weight="medium">
        <Trans>Options</Trans>
      </Text>
      <ol
        aria-labelledby={`${id}-options`}
        {...stylex.props(styles.stack, styles.bare)}
      >
        {options.map((option, index) => {
          const place = index + 1;
          const { value } = option;
          return (
            <li key={option.id} {...stylex.props(styles.row)}>
              <Input
                aria-label={t`Option ${place}`}
                disabled={disabled}
                style={styles.grow}
                onValueChange={(next) => {
                  onChange(
                    options.map((each) =>
                      each.id === option.id ? { ...each, value: next } : each
                    )
                  );
                }}
                value={option.value}
              />
              <Button
                aria-label={t`Move ${value} up`}
                disabled={disabled || index === 0}
                onClick={() => {
                  move(index, index - 1);
                }}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <Icon icon={ArrowUpIcon} />
              </Button>
              <Button
                aria-label={t`Move ${value} down`}
                disabled={disabled || index === options.length - 1}
                onClick={() => {
                  move(index, index + 1);
                }}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <Icon icon={ArrowDownIcon} />
              </Button>
              <Button
                aria-label={t`Remove ${value}`}
                disabled={disabled}
                onClick={() => {
                  onChange(options.filter((each) => each.id !== option.id));
                }}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <Icon icon={XIcon} />
              </Button>
            </li>
          );
        })}
      </ol>
      <div {...stylex.props(styles.row)}>
        <Input
          aria-label={t`New option`}
          disabled={disabled}
          style={styles.grow}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              // Adds the option; the field isn't saved until Save.
              event.preventDefault();
              add();
            }
          }}
          onValueChange={setTyped}
          placeholder={t`New option`}
          value={typed}
        />
        <Button
          disabled={disabled || typed.trim() === ""}
          onClick={add}
          type="button"
          variant="outline"
        >
          <Icon icon={PlusIcon} />
          {t`Add option`}
        </Button>
      </div>
    </div>
  );
};

/** One choice of a radio group: the radio and its words. */
const RadioChoice = ({ value, label }: { value: string; label: string }) => (
  <Field orientation="horizontal">
    <RadioGroupItem value={value} />
    <FieldLabel>{label}</FieldLabel>
  </Field>
);

/** A link's table, and what deleting the record it links to does. */
const LinkOptions = ({
  type,
  tables,
  disabled,
  onChange,
}: {
  type: Extract<FieldType, { kind: "link" }>;
  tables: readonly string[];
  disabled: boolean;
  onChange: (type: FieldType) => void;
}) => {
  const { t } = useLingui();
  const id = useId();
  return (
    <>
      <Field>
        <FieldLabel>
          <Trans>Links to</Trans>
        </FieldLabel>
        <Select
          disabled={disabled}
          items={[...tables]}
          onValueChange={(next) => {
            if (next !== null) {
              onChange({ ...type, table: next });
            }
          }}
          value={type.table === "" ? null : type.table}
        >
          <SelectTrigger aria-label={t`Links to`}>
            <SelectValue placeholder={t`Pick a table`} />
          </SelectTrigger>
          <SelectContent>
            {tables.map((table) => (
              <SelectItem key={table} label={table} value={table}>
                <span {...stylex.props(styles.kindWords)}>
                  <Icon icon={DatabaseIcon} />
                  {table}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <div {...stylex.props(styles.stack)}>
        <Text id={`${id}-deleted`} size="sm" weight="medium">
          <Trans>When the linked record is deleted</Trans>
        </Text>
        <RadioGroup
          aria-labelledby={`${id}-deleted`}
          disabled={disabled}
          onValueChange={(next) => {
            onChange({ ...type, cascade: next === "cascade" });
          }}
          value={type.cascade ? "cascade" : "refuse"}
        >
          <RadioChoice
            label={t`Don’t allow it while this record links to it`}
            value="refuse"
          />
          <RadioChoice label={t`Delete this record too`} value="cascade" />
        </RadioGroup>
      </div>
    </>
  );
};

/** What a yes or no starts as on a record that doesn't say. */
const BooleanOptions = ({
  type,
  disabled,
  onChange,
}: {
  type: Extract<FieldType, { kind: "boolean" }>;
  disabled: boolean;
  onChange: (type: FieldType) => void;
}) => {
  const { t } = useLingui();
  const id = useId();
  let picked = "none";
  if (type.default !== null) {
    picked = type.default ? "yes" : "no";
  }
  return (
    <div {...stylex.props(styles.stack)}>
      <Text id={`${id}-starts`} size="sm" weight="medium">
        <Trans>A new record starts as</Trans>
      </Text>
      <RadioGroup
        aria-labelledby={`${id}-starts`}
        disabled={disabled}
        onValueChange={(next) => {
          onChange({
            ...type,
            default: next === "none" ? null : next === "yes",
          });
        }}
        value={picked}
      >
        <RadioChoice label={t`Empty`} value="none" />
        <RadioChoice label={t`Yes`} value="yes" />
        <RadioChoice label={t`No`} value="no" />
      </RadioGroup>
    </div>
  );
};

/** The editor of what a field's kind takes, in plain words; nothing for a kind that takes nothing. */
const KindOptions = ({
  draft,
  tables,
  disabled,
  onChange,
}: {
  draft: Draft;
  tables: readonly string[];
  disabled: boolean;
  onChange: (draft: Draft) => void;
}) => {
  const { t } = useLingui();
  const { type } = draft;
  const retyped = (next: FieldType): void => {
    onChange({ ...draft, type: next });
  };
  switch (type.kind) {
    case "text":
    case "email": {
      return (
        <>
          <Toggle
            checked={type.trim}
            disabled={disabled}
            label={t`Remove spaces at the start and end`}
            onChange={(trim) => {
              retyped({ ...type, trim });
            }}
          />
          <Bounds
            bounds={draft.bounds}
            disabled={disabled}
            maxLabel={t`Most characters`}
            minLabel={t`Fewest characters`}
            onChange={(bounds) => {
              onChange({ ...draft, bounds });
            }}
            type={type}
          />
        </>
      );
    }
    case "number": {
      return (
        <>
          <Toggle
            checked={!type.integer}
            disabled={disabled}
            label={t`Allow decimals`}
            onChange={(decimals) => {
              retyped({ ...type, integer: !decimals });
            }}
          />
          <Bounds
            bounds={draft.bounds}
            disabled={disabled}
            maxLabel={t`Highest`}
            minLabel={t`Lowest`}
            onChange={(bounds) => {
              onChange({ ...draft, bounds });
            }}
            type={type}
          />
        </>
      );
    }
    case "boolean": {
      return (
        <BooleanOptions disabled={disabled} onChange={retyped} type={type} />
      );
    }
    case "choice": {
      return (
        <ChoiceOptions
          disabled={disabled}
          onChange={(options) => {
            onChange({ ...draft, options });
          }}
          options={draft.options}
        />
      );
    }
    case "link": {
      return (
        <LinkOptions
          disabled={disabled}
          onChange={retyped}
          tables={tables}
          type={type}
        />
      );
    }
    case "date":
    case "person":
    case "file":
    case "money":
    case "other": {
      return null;
    }
    default: {
      return null;
    }
  }
};

/** The kind picker: every kind with its icon, and what it holds under its words. */
const KindSelect = ({
  value,
  options,
  disabled,
  onPick,
}: {
  value: FieldKind;
  options: KindOption[];
  disabled: boolean;
  onPick: (kind: FieldKind) => void;
}) => {
  const { t } = useLingui();
  return (
    <Field>
      <FieldLabel>
        <Trans>Type</Trans>
      </FieldLabel>
      <Select
        disabled={disabled}
        items={options.map(({ value: each, label }) => ({
          value: each,
          label,
        }))}
        onValueChange={(next) => {
          const picked = pickedKinds.find((each) => each === next);
          if (picked !== undefined) {
            onPick(picked);
          }
        }}
        value={value}
      >
        <SelectTrigger aria-label={t`Type`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem
              description={option.description}
              key={option.value}
              label={option.label}
              value={option.value}
            >
              <span {...stylex.props(styles.kindWords)}>
                <Icon icon={option.icon} />
                {option.label}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
};

/**
 * A field's editor: its name, its kind and what that kind takes, whether
 * every record needs it; Save makes its operations one after another,
 * and Remove removes one that exists (its review asks first). A new
 * field's (`field` undefined) starts as `kind`.
 */
const FieldEditor = ({
  table,
  field,
  kind,
  tables,
  disabled,
  onChange,
  onDone,
  onCancel,
}: {
  table: DataModelTable;
  field: DataModelField | undefined;
  kind: FieldKind;
  tables: readonly string[];
  disabled: boolean;
  onChange: (change: ModelChange) => Promise<boolean>;
  /** Hears the field's name once it's saved. */
  onDone?: (name: string) => void;
  onCancel: () => void;
}) => {
  const { t } = useLingui();
  const { options, option, describe } = useFieldKinds();
  const id = useId();
  const [draft, setDraft] = useState(() => draftOf(field, kind, tables));
  const named = identifierOf(draft.name);
  const made = operationsOf(table.name, field, draft);
  const typeOptions =
    draft.type.kind === "other" ? [...options, option("other")] : options;
  return (
    <Form
      aria-label={field === undefined ? t`New field` : field.name}
      style={styles.sheet}
      onSubmit={(event) => {
        event.preventDefault();
        const [only] = made;
        if (only === undefined) {
          return;
        }
        void (async () => {
          // A rename and a retype are one change, made or reviewed whole;
          // the form stays as typed until it's made.
          if (await onChange(made.length === 1 ? only : made)) {
            onDone?.(named);
          }
        })();
      }}
    >
      <Card size="sm">
        <CardHeader>
          <div {...stylex.props(styles.head)}>
            <IconTile icon={kindIcon(draft.type.kind)} size="sm" />
            <div {...stylex.props(styles.grow)}>
              <CardTitle level={2}>
                {field === undefined ? t`New field` : field.name}
              </CardTitle>
              <CardDescription>{describe(draft.type)}</CardDescription>
            </div>
          </div>
          {field === undefined ? null : (
            <CardAction>
              <Button
                disabled={disabled}
                onClick={() => {
                  void (async () => {
                    if (
                      await onChange({
                        op: "removeField",
                        table: table.name,
                        field: field.name,
                      })
                    ) {
                      onCancel();
                    }
                  })();
                }}
                size="sm"
                type="button"
                variant="ghost"
              >
                <Icon icon={TrashIcon} />
                {t`Remove`}
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <CardContent>
          <div {...stylex.props(styles.body)}>
            <Field>
              <FieldLabel htmlFor={`${id}-name`}>
                <Trans>Name</Trans>
              </FieldLabel>
              <Input
                aria-label={t`Field name`}
                autoFocus={field === undefined}
                disabled={disabled}
                id={`${id}-name`}
                onValueChange={(name) => {
                  setDraft({ ...draft, name });
                }}
                value={draft.name}
              />
              {named !== "" && named !== draft.name.trim() ? (
                <FieldDescription>
                  <Trans>Saved as {named}</Trans>
                </FieldDescription>
              ) : null}
            </Field>
            <KindSelect
              disabled={disabled}
              onPick={(picked) => {
                const type =
                  field?.type.kind === picked
                    ? field.type
                    : blankType(picked, tables);
                setDraft({ ...draft, type, bounds: boundsOf(type) });
              }}
              options={typeOptions}
              value={draft.type.kind}
            />
            <KindOptions
              disabled={disabled}
              draft={draft}
              onChange={setDraft}
              tables={tables}
            />
            {fillsItself(draft.type) ? null : (
              <>
                <FieldSeparator />
                <Field orientation="horizontal" disabled={disabled}>
                  <FieldContent>
                    <FieldLabel>{t`Required`}</FieldLabel>
                    <FieldDescription>
                      {t`Every record needs a value for it.`}
                    </FieldDescription>
                  </FieldContent>
                  <Switch
                    checked={draft.required}
                    onCheckedChange={(required) => {
                      setDraft({ ...draft, required });
                    }}
                  />
                </Field>
              </>
            )}
          </div>
        </CardContent>
        <CardFooter justify="end">
          {field === undefined ? (
            <Button onClick={onCancel} size="sm" type="button" variant="ghost">
              {t`Cancel`}
            </Button>
          ) : null}
          <Button
            disabled={disabled || made.length === 0}
            size="sm"
            type="submit"
            variant="default"
          >
            {field === undefined ? t`Add field` : t`Save`}
          </Button>
        </CardFooter>
      </Card>
    </Form>
  );
};

/** A new field's first step: its kind, picked from every kind laid out with what it holds. */
const KindStep = ({
  onPick,
  onCancel,
  cancellable,
}: {
  onPick: (kind: FieldKind) => void;
  onCancel: () => void;
  cancellable: boolean;
}) => {
  const { t } = useLingui();
  const { options } = useFieldKinds();
  return (
    <Card aria-label={t`New field`} asChild size="sm" style={styles.card}>
      <section>
        <CardHeader>
          <CardTitle level={2}>{t`What kind of field?`}</CardTitle>
          <CardDescription>
            {t`Pick what it holds. You can change it later.`}
          </CardDescription>
          {cancellable ? (
            <CardAction>
              <Button
                onClick={onCancel}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t`Cancel`}
              </Button>
            </CardAction>
          ) : null}
        </CardHeader>
        <CardContent>
          <ItemGrid aria-label={t`Kinds of field`} columns={2} tileSize="sm">
            {options.map((option) => (
              <Item
                key={option.value}
                onClick={() => {
                  onPick(option.value);
                }}
                size="sm"
                variant="outline"
              >
                <ItemMedia variant="icon">
                  <Icon icon={option.icon} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{option.label}</ItemTitle>
                  <ItemDescription>{option.description}</ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGrid>
        </CardContent>
      </section>
    </Card>
  );
};

/**
 * What the Fields page has open: a field (its ID, or its name for one just
 * added), or a new one, its kind picked or not.
 */
type Opened =
  | { kind: "field"; id: string }
  | { kind: "new"; picked: FieldKind | undefined };

/**
 * A table's fields: the list, in order, on one side, and the field open
 * on the other; a new one starts from its kind.
 */
export const FieldsView = ({
  table,
  tables,
  disabled,
  onChange,
}: {
  table: DataModelTable;
  tables: readonly string[];
  disabled: boolean;
  onChange: (change: ModelChange) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const { describe } = useFieldKinds();
  const first = table.fields.at(0);
  const [opened, setOpened] = useState<Opened>(
    first === undefined
      ? { kind: "new", picked: undefined }
      : { kind: "field", id: first.id }
  );
  // The open field, as the model now has it: none once it's removed.
  const field =
    opened.kind === "field"
      ? (table.fields.find(
          ({ id, name }) => id === opened.id || name === opened.id
        ) ?? first)
      : undefined;
  const openFirst = (): void => {
    setOpened(
      first === undefined
        ? { kind: "new", picked: undefined }
        : { kind: "field", id: first.id }
    );
  };
  const last = table.fields.length - 1;
  const count = table.fields.length;
  const move = (name: string, to: number): void => {
    void (async () => {
      const place = to + 1;
      if (
        await onChange({ op: "moveField", table: table.name, field: name, to })
      ) {
        announce(t`${name} is now at place ${place}.`);
      }
    })();
  };
  return (
    <div {...stylex.props(styles.view)}>
      <div {...stylex.props(styles.rail)}>
        <div {...stylex.props(styles.railHead)}>
          <Text size="sm" weight="medium">
            {t`Fields`}
          </Text>
          <Text color="muted" size="sm">
            {formatCompact(count)}
          </Text>
          <Button
            aria-label={t`Add field`}
            disabled={disabled}
            onClick={() => {
              setOpened({ kind: "new", picked: undefined });
            }}
            size="xs"
            style={styles.end}
            variant="ghost"
          >
            <Icon icon={PlusIcon} />
            {t({ message: "Add", context: "add a field" })}
          </Button>
        </div>
        <div {...stylex.props(styles.list)}>
          <ItemGroup aria-label={t`Fields`} separated>
            {table.fields.map((each, index) => {
              const { name } = each;
              return (
                <Item
                  active={opened.kind === "field" && field?.id === each.id}
                  key={each.id}
                  onClick={() => {
                    setOpened({ kind: "field", id: each.id });
                  }}
                  size="sm"
                >
                  <ItemMedia>
                    <Icon icon={kindIcon(each.type.kind)} />
                  </ItemMedia>
                  <ItemContent style={styles.rowWords}>
                    <ItemTitle>{name}</ItemTitle>
                    <ItemDescription>
                      <span {...stylex.props(styles.typeLine)}>
                        {describe(each.type)}
                        {each.required ? (
                          <Badge size="sm" variant="outline">
                            {t`Required`}
                          </Badge>
                        ) : null}
                      </span>
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions showOnHover>
                    <Button
                      aria-label={t`Move ${name} up`}
                      disabled={disabled || index === 0}
                      onClick={() => {
                        move(name, index - 1);
                      }}
                      size="icon-xs"
                      variant="ghost"
                    >
                      <Icon icon={ArrowUpIcon} />
                    </Button>
                    <Button
                      aria-label={t`Move ${name} down`}
                      disabled={disabled || index === last}
                      onClick={() => {
                        move(name, index + 1);
                      }}
                      size="icon-xs"
                      variant="ghost"
                    >
                      <Icon icon={ArrowDownIcon} />
                    </Button>
                  </ItemActions>
                </Item>
              );
            })}
          </ItemGroup>
        </div>
      </div>
      <div {...stylex.props(styles.editor)}>
        {opened.kind === "new" && opened.picked === undefined ? (
          <KindStep
            cancellable={first !== undefined}
            onCancel={openFirst}
            onPick={(picked) => {
              setOpened({ kind: "new", picked });
            }}
          />
        ) : null}
        {opened.kind === "new" && opened.picked !== undefined ? (
          <FieldEditor
            disabled={disabled}
            field={undefined}
            key={`new/${opened.picked}`}
            kind={opened.picked}
            onCancel={openFirst}
            onChange={onChange}
            onDone={(name) => {
              setOpened({ kind: "field", id: name });
            }}
            table={table}
            tables={tables}
          />
        ) : null}
        {opened.kind === "field" && field !== undefined ? (
          <FieldEditor
            disabled={disabled}
            field={field}
            // Starts again from the field as the model now has it.
            key={JSON.stringify(field)}
            kind={field.type.kind}
            onCancel={openFirst}
            onChange={onChange}
            table={table}
            tables={tables}
          />
        ) : null}
      </div>
    </div>
  );
};
