import { isRecord } from "@grasp-os/shared/json";
import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, PlusIcon, XIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { KeyboardEvent } from "react";

import { keyFor } from "./readable-data.ts";

// What an Ask AI step answers in, for its builders: its `returns`, an
// object of named fields, a row each to rename, to give a kind (Text,
// Number, Yes or no, a List of text) and to remove, and a row more to
// add. Written as the format's compact descriptor (`{ "kind": "object",
// "fields": { … } }`, @grasp-os/runtime's value-compact.ts): a kind picked
// anew is that kind's plainest descriptor, keeping only whether the field
// may be left out or empty; a field of another kind (a date, one of a
// set) keeps its own until another is picked. While its rows are typed
// they are kept as a list, so two of one name, or one with none, read as
// what they are rather than as one field.

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: space["2"] },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  row: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) 8rem auto",
    alignItems: "center",
    gap: space["2"],
  },
});

/** A field as its row edits it: a key the row keeps while it is typed, its name and its descriptor. */
export interface OutputRow {
  key: string;
  name: string;
  type: unknown;
}

/** The kinds a row picks from, each by the descriptor's `kind` it writes. */
const outputKinds = ["string", "number", "boolean", "array"] as const;
type OutputKind = (typeof outputKinds)[number];

const isOutputKind = (kind: string): kind is OutputKind =>
  outputKinds.some((each) => each === kind);

/** The rows of `returns`, where it is an object of named fields; none where it is any other value. */
export const outputRowsOf = (returns: unknown): OutputRow[] | undefined => {
  if (
    !isRecord(returns) ||
    returns.kind !== "object" ||
    !isRecord(returns.fields)
  ) {
    return undefined;
  }
  return Object.entries(returns.fields).map(([name, type], index) => ({
    key: `#${String(index)}`,
    name,
    type,
  }));
};

/** The rows as their field keeps them while they are typed. */
export const outputText = (rows: readonly OutputRow[]): string =>
  JSON.stringify(rows);

const isRow = (value: unknown): value is OutputRow =>
  isRecord(value) &&
  typeof value.key === "string" &&
  typeof value.name === "string";

/** The rows `text` holds, or none where it doesn't hold rows. Outside the component, as `try` is. */
export const outputRowsIn = (text: string): OutputRow[] | undefined => {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) && value.every((each) => isRow(each))
      ? value
      : undefined;
  } catch {
    return undefined;
  }
};

/** Names no field may have: they reach an object's prototype (the runtime's `unsafeKeys`). */
const unsafeNames: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** The longest name a field may have (the runtime's `valueLimits.fieldNameLength`). */
const longestName = 64;

/** The fields `rows` make, by name, or why they don't: a row with no name, a name twice, or one no field may have. */
export const fieldsOfRows = (
  rows: readonly OutputRow[]
):
  | { fields: Record<string, unknown> }
  | { unnamed: true }
  | { twice: string }
  | { unfit: string } => {
  const fields: Record<string, unknown> = {};
  for (const row of rows) {
    const name = row.name.trim();
    if (name === "") {
      return { unnamed: true };
    }
    if (unsafeNames.has(name) || name.length > longestName) {
      return { unfit: name };
    }
    if (Object.hasOwn(fields, name)) {
      return { twice: name };
    }
    fields[name] = row.type;
  }
  return { fields };
};

/** The kind a descriptor says, else any value. */
const kindIn = (type: unknown): string =>
  isRecord(type) && typeof type.kind === "string" ? type.kind : "json";

/** `kind`'s plainest descriptor, as optional or nullable as `was`: a list is of text. */
const descriptorFor = (
  kind: OutputKind,
  was: unknown
): Record<string, unknown> => {
  const kept = {
    ...(isRecord(was) && was.optional === true ? { optional: true } : {}),
    ...(isRecord(was) && was.nullable === true ? { nullable: true } : {}),
  };
  return kind === "array"
    ? { kind, item: { kind: "string" }, ...kept }
    : { kind, ...kept };
};

/** A key no row of `rows` keeps. */
const nextKey = (rows: readonly OutputRow[]): string => {
  const taken = new Set(rows.map(({ key }) => key));
  let count = rows.length;
  while (taken.has(`#${String(count)}`)) {
    count += 1;
  }
  return `#${String(count)}`;
};

/** Enter in a name saves it, as a form of one field would. */
const sendOnEnter = (onSave: () => void) => (event: KeyboardEvent) => {
  if (event.key === "Enter") {
    event.preventDefault();
    onSave();
  }
};

/**
 * The fields an Ask AI step answers in, from `text` (its rows, as
 * `outputText` keeps them): a name typed is kept and saved as it is left
 * (`onLeave`) or on Enter; a kind picked, a field removed or added saves
 * at once (`onCommit`). `kindWords` names a kind no row picks from.
 */
export const OutputFields = ({
  text,
  locked,
  kindWords,
  onText,
  onLeave,
  onCommit,
}: {
  text: string;
  locked: boolean;
  kindWords: (kind: string) => string;
  onText: (text: string) => void;
  onLeave: () => void;
  onCommit: (text: string) => void;
}) => {
  const { t } = useLingui();
  const rows = outputRowsIn(text) ?? [];
  const words: Record<OutputKind, string> = {
    string: t({ message: "Text", context: "a kind of value" }),
    number: t({ message: "Number", context: "a kind of value" }),
    boolean: t({ message: "Yes or no", context: "a kind of value" }),
    array: t({ message: "List", context: "a kind of value" }),
  };
  /** The rows with `key`'s changed by `change`. */
  const rowsWith = (
    key: string,
    change: (row: OutputRow) => OutputRow
  ): OutputRow[] => rows.map((row) => (row.key === key ? change(row) : row));
  const add = () => {
    const name = keyFor("field", new Set(rows.map((row) => row.name)));
    onCommit(
      outputText([
        ...rows,
        { key: nextKey(rows), name, type: { kind: "string" } },
      ])
    );
  };
  return (
    <div {...stylex.props(styles.stack)}>
      {rows.length === 0 ? (
        <Text color="muted" size="sm">
          {t`It answers in no fields yet. Add the first.`}
        </Text>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {rows.map((row) => {
            const kind = kindIn(row.type);
            const name =
              row.name.trim() === "" ? t`the field with no name` : row.name;
            return (
              <li key={row.key} {...stylex.props(styles.row)}>
                <Input
                  aria-label={t`Field name`}
                  mono
                  onBlur={onLeave}
                  onKeyDown={sendOnEnter(onLeave)}
                  onValueChange={(typed: string) => {
                    onText(
                      outputText(
                        rowsWith(row.key, (each) => ({ ...each, name: typed }))
                      )
                    );
                  }}
                  readOnly={locked}
                  value={row.name}
                />
                <NativeSelect
                  aria-label={t`Kind of ${name}`}
                  disabled={locked}
                  onChange={(event) => {
                    const picked = event.target.value;
                    if (isOutputKind(picked)) {
                      onCommit(
                        outputText(
                          rowsWith(row.key, (each) => ({
                            ...each,
                            type: descriptorFor(picked, each.type),
                          }))
                        )
                      );
                    }
                  }}
                  value={isOutputKind(kind) ? kind : "other"}
                >
                  {outputKinds.map((each) => (
                    <NativeSelectOption key={each} value={each}>
                      {words[each]}
                    </NativeSelectOption>
                  ))}
                  {isOutputKind(kind) ? null : (
                    <NativeSelectOption value="other">
                      {kindWords(kind)}
                    </NativeSelectOption>
                  )}
                </NativeSelect>
                <Button
                  aria-label={t`Remove ${name}`}
                  disabled={locked}
                  onClick={() => {
                    onCommit(
                      outputText(rows.filter((each) => each.key !== row.key))
                    );
                  }}
                  size="icon-sm"
                  variant="ghost"
                >
                  <Icon icon={XIcon} />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <span>
        <Button disabled={locked} onClick={add} size="sm" variant="ghost">
          <Icon icon={PlusIcon} />
          {t`Add field`}
        </Button>
      </span>
    </div>
  );
};
