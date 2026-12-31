import { isRecord } from "@grasp-os/shared/json";
import { Field, FieldError } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { TagsInput } from "@grasp-os/ui/components/tags-input";
import { Text } from "@grasp-os/ui/components/text";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";
import type { ComponentProps, KeyboardEvent, ReactNode } from "react";

import { humanized } from "./canvas/step-words.ts";
import { AddButton, RemoveButton } from "./field-parts.tsx";
import { useFocusLanding } from "./focus-landing.ts";
import { useValueKindWords } from "./insert-data.tsx";
import { keyFor } from "./readable-data.ts";

// What an Ask AI step answers in, for its builders: its `returns`, an
// object of named fields, a row each to rename, to give a kind (Text,
// Number, Yes or no, One of a set with its choices, a List of text) and
// to remove, and a row more to add. Written as the format's compact descriptor (`{ "kind": "object",
// "fields": { … } }`, @grasp-os/runtime's value-compact.ts): a kind picked
// anew is that kind's plainest descriptor, keeping only whether the field
// may be left out or empty; a field of another kind (a date, a
// file) keeps its own until another is picked. While its rows are typed
// they are kept as a list, so two of one name, or one with none, read as
// what they are rather than as one field.
//
// What a run starts with (`args`) is edited the same way, with more kinds
// (`startKinds`): a person, a date and time, a file, and a list whose items
// hold details of their own, each a row under it. A date and time is a
// `timestamp`, which a wait can last until. A person is never left out: who
// decides is picked from those a run always has.
//
// A name shows in words ("nextStep" as "Next step"), as everything that reads
// the field names it, and is only written anew once it is typed over. Two
// that read alike show as they are written, so they can be told apart.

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
    // Alike, so a name keeps its room on a phone and in a list's details.
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) auto",
    alignItems: "center",
    gap: space["2"],
  },
  choices: { gridColumn: "1 / -1" },
  // Add field at its start, what is done with them all at its end.
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    minWidth: 0,
  },
  // What each item of a list holds, set in under the list's name.
  details: {
    gridColumn: "1 / -1",
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    paddingInlineStart: space["3"],
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  // Why a row can't be saved, right under it.
  why: {
    gridColumn: "1 / -1",
    color: colors.destructive,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    overflowWrap: "anywhere",
  },
});

/** A field as its row edits it: a key the row keeps while it is typed, its name and its descriptor. */
export interface OutputRow {
  key: string;
  name: string;
  type: unknown;
  /** The name it had as the rows were read from the draft: none for one added since. */
  was?: string;
  /** The details of each item, where it is a list of such: they stand for those `type` says. */
  rows?: OutputRow[];
}

/** The kinds an Ask AI step may answer in, each by the descriptor's `kind` it writes. */
const answerKinds = ["string", "number", "boolean", "enum", "array"] as const;
/** The kinds of what each item of a list holds. */
const detailKinds = [
  "string",
  "number",
  "boolean",
  "enum",
  "person",
  "timestamp",
] as const;
/** The kinds of what a run starts with. */
export const startKinds = [...detailKinds, "file", "array", "details"] as const;
type OutputKind = (typeof startKinds)[number];

/** The kind a descriptor says, else any value. */
const kindIn = (type: unknown): string =>
  isRecord(type) && typeof type.kind === "string" ? type.kind : "json";

/** The kind of `kinds` that `type` is; none where it is none of them. */
const pickedKind = (
  type: unknown,
  kinds: readonly OutputKind[]
): OutputKind | undefined => {
  const kind =
    isRecord(type) && type.kind === "array" && kindIn(type.item) === "object"
      ? "details"
      : undefined;
  return (
    kinds.find((each) => each === kind) ??
    kinds.find((each) => each === kindIn(type))
  );
};

/** `type` as the row named `name`, with a row for each detail of a list's items. */
const rowOf = (key: string, name: string, type: unknown): OutputRow => {
  const rows =
    isRecord(type) && type.kind === "array"
      ? // oxlint-disable-next-line no-use-before-define -- the two recurse
        outputRowsOf(type.item)
      : undefined;
  return { key, name, type, ...(rows === undefined ? {} : { rows }) };
};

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
    ...rowOf(`#${String(index)}`, name, type),
    was: name,
  }));
};

/** The fields of `rows` renamed from one `before` has: each new name with its old. */
export const renamesIn = (
  rows: readonly OutputRow[],
  before: Readonly<Record<string, unknown>>
): ReadonlyMap<string, string> =>
  new Map(
    rows.flatMap(({ name, was }): [string, string][] =>
      was === undefined || was === name.trim() || !Object.hasOwn(before, was)
        ? []
        : [[name.trim(), was]]
    )
  );

/** The rows as their field keeps them while they are typed. */
export const outputText = (rows: readonly OutputRow[]): string =>
  JSON.stringify(rows);

const isRow = (value: unknown): value is OutputRow =>
  isRecord(value) &&
  typeof value.key === "string" &&
  typeof value.name === "string" &&
  (value.was === undefined || typeof value.was === "string") &&
  (value.rows === undefined ||
    (Array.isArray(value.rows) && value.rows.every((each) => isRow(each))));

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

/**
 * The rows of `text`, typed on while those of `saved` were on their way,
 * once the draft has those: each row `saved` has too, by its key, was then
 * the name it was saved as, so a rename typed on over one still renames
 * the field the draft has now. Text that holds no rows stays as it is.
 */
export const rowsOnward = (text: string, saved: string): string => {
  const rows = outputRowsIn(text);
  if (rows === undefined) {
    return text;
  }
  const savedRows = new Map(
    (outputRowsIn(saved) ?? []).map((row) => [row.key, row])
  );
  return outputText(
    rows.map((row) => {
      const before = savedRows.get(row.key);
      // Only a row with the same origin (`was`) is the same field: a brand-new
      // row that reused a removed row's key (`was === undefined`) must stay new.
      return before !== undefined && before.was === row.was
        ? { ...row, was: before.name.trim() }
        : row;
    })
  );
};

/** Names no field may have: they reach an object's prototype (the runtime's `unsafeKeys`). */
const unsafeNames: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** The longest name a field may have (the runtime's `valueLimits.fieldNameLength`). */
const longestName = 64;

/** The choices of a row that is one of a set. */
const choicesOf = ({ type }: OutputRow): string[] =>
  isRecord(type) && Array.isArray(type.values)
    ? type.values.filter((each): each is string => typeof each === "string")
    : [];

/** Why a row can't be saved: no name, one no field may have, another row's, or a set with no choices. */
export interface RowProblem {
  readonly is: "unnamed" | "unfit" | "twice" | "unset";
  readonly name: string;
}

/** What keeps each of `rows` from being saved, by its key: of two of one name, the later. */
const rowProblems = (
  rows: readonly OutputRow[]
): ReadonlyMap<string, RowProblem> => {
  const names = new Set<string>();
  const problems = new Map<string, RowProblem>();
  for (const row of rows) {
    const name = row.name.trim();
    let is: RowProblem["is"] | undefined;
    if (name === "") {
      is = "unnamed";
    } else if (unsafeNames.has(name) || name.length > longestName) {
      is = "unfit";
    } else if (names.has(name)) {
      is = "twice";
    } else if (kindIn(row.type) === "enum" && choicesOf(row).length === 0) {
      is = "unset";
    }
    names.add(name);
    if (is !== undefined) {
      problems.set(row.key, { is, name });
    }
  }
  return problems;
};

/** The fields `rows` make, by name, or the first problem that keeps them from it. */
export const fieldsOfRows = (
  rows: readonly OutputRow[]
): { fields: Record<string, unknown> } | { problem: RowProblem } => {
  const [problem] = rowProblems(rows).values();
  if (problem !== undefined) {
    return { problem };
  }
  const fields: [string, unknown][] = [];
  for (const { name, type, rows: details } of rows) {
    if (details === undefined || !isRecord(type) || !isRecord(type.item)) {
      fields.push([name.trim(), type]);
      continue;
    }
    // What else the list and its items say of themselves stays.
    const made = fieldsOfRows(details);
    if ("problem" in made) {
      return made;
    }
    fields.push([
      name.trim(),
      { ...type, item: { ...type.item, fields: made.fields } },
    ]);
  }
  return { fields: Object.fromEntries(fields) };
};

/** What is wrong with a row, and what to do, in one sentence: the same wherever rows are edited. */
export const useRowWords = (): ((problem: RowProblem) => string) => {
  const { t } = useLingui();
  return ({ is, name }) => {
    switch (is) {
      case "unnamed": {
        return t`Give each field a name.`;
      }
      case "unfit": {
        return t`${name} can't name a field: choose another, of 64 characters at most.`;
      }
      case "twice": {
        return t`Two fields are named ${name}: give each a name of its own.`;
      }
      case "unset": {
        const field = humanized(name);
        return t`Give ${field} at least one choice.`;
      }
      default: {
        return is satisfies never;
      }
    }
  };
};

/** What a field added anew is called, and takes. */
const newName = "field";
const newType = { kind: "string" };

/** `kind`'s plainest descriptor, as optional or nullable as `was`: a list is of text, or of one detail to start from. */
const descriptorFor = (
  kind: OutputKind,
  was: unknown
): Record<string, unknown> => {
  const kept = {
    ...(isRecord(was) && was.optional === true ? { optional: true } : {}),
    ...(isRecord(was) && was.nullable === true ? { nullable: true } : {}),
  };
  switch (kind) {
    case "array": {
      return { kind, item: newType, ...kept };
    }
    case "details": {
      const item = { kind: "object", fields: { [newName]: newType } };
      return { kind: "array", item, ...kept };
    }
    case "enum": {
      return { kind, values: [], ...kept };
    }
    case "person": {
      return { kind };
    }
    case "string":
    case "number":
    case "boolean":
    case "file":
    case "timestamp": {
      return { kind, ...kept };
    }
    default: {
      return kind satisfies never;
    }
  }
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

/** `rows` with one more, added anew, and its key. */
export const withNewRow = (
  rows: readonly OutputRow[]
): { rows: OutputRow[]; key: string } => {
  const name = keyFor(newName, new Set(rows.map((row) => row.name)));
  const key = nextKey(rows);
  return { rows: [...rows, { key, name, type: newType }], key };
};

/** `name` as its field shows it: in words, unless another of `names` reads the same. */
const nameWords = (name: string, names: readonly string[]): string =>
  names.filter((each) => humanized(each) === humanized(name)).length > 1
    ? name
    : humanized(name);

/** Enter in a name saves it, as a form of one field would. */
const sendOnEnter = (onSave: () => void) => (event: KeyboardEvent) => {
  if (event.key === "Enter") {
    event.preventDefault();
    onSave();
  }
};

/**
 * A field's name, in words (`shown`) until it is typed over: as typed for as
 * long as it is. Typed back to what it showed, it is the name it was. One
 * just added (`fresh`) is there to be typed over.
 */
const FieldName = ({
  name,
  shown,
  fresh,
  onName,
  onLeave,
  ...rest
}: Pick<
  ComponentProps<typeof Input>,
  "aria-describedby" | "aria-invalid" | "aria-label" | "readOnly"
> & {
  name: string;
  shown: string;
  fresh: boolean;
  onName: (name: string) => void;
  onLeave: () => void;
}) => {
  const [typing, setTyping] = useState<{
    text: string;
    name: string;
    was: { name: string; shown: string };
  }>();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (fresh) {
      input.current?.focus();
      input.current?.select();
    }
  }, [fresh]);
  // Another's name in its place shows, over what was typed.
  const typed = typing?.name === name ? typing : undefined;
  return (
    <Input
      {...rest}
      onBlur={() => {
        setTyping(undefined);
        onLeave();
      }}
      onKeyDown={sendOnEnter(onLeave)}
      onValueChange={(text: string) => {
        const was = typed?.was ?? { name, shown };
        const next = text === was.shown ? was.name : text;
        setTyping({ text, name: next, was });
        onName(next);
      }}
      ref={input}
      value={typed?.text ?? shown}
    />
  );
};

/**
 * The fields an Ask AI step answers in, from `text` (its rows, as
 * `outputText` keeps them): a name typed is kept and saved as it is left
 * (`onLeave`) or on Enter; a kind picked, a field removed or added saves
 * at once (`onCommit`). `kindWords` names a kind no row picks from. Those of
 * what a run starts with pick from `startKinds`, and a list's details stand
 * under it, edited alike (`within`).
 */
export const OutputFields = ({
  text,
  kinds = answerKinds,
  within = false,
  locked,
  kindWords,
  empty,
  flagged,
  fresh,
  foot,
  onText,
  onLeave,
  onCommit,
}: {
  text: string;
  kinds?: readonly OutputKind[];
  /** They are the details of a list's items. */
  within?: boolean;
  locked: boolean;
  kindWords: (kind: string) => string;
  empty?: string;
  /** They couldn't be saved as they are: each row that keeps them from it is marked, and says why. */
  flagged: boolean;
  /** The key of a row added as they opened, its name there to be typed over. */
  fresh?: string;
  /** What is done with them all, at the end of Add field's line (Return nothing). */
  foot?: ReactNode;
  onText: (text: string) => void;
  onLeave: () => void;
  onCommit: (text: string) => void;
}) => {
  const { t } = useLingui();
  const id = useId();
  const wordsOf = useRowWords();
  // The one just added, by its key.
  const [added, setAdded] = useState(fresh);
  // With one taken out, focus stays among them: on what adds one.
  const [removed, setRemoved] = useState<number>();
  const adds = useRef<HTMLButtonElement>(null);
  useFocusLanding(removed, () => adds.current);
  const rows = outputRowsIn(text) ?? [];
  const names = rows.map((row) => row.name.trim());
  const problems = flagged ? rowProblems(rows) : undefined;
  const kindOf = useValueKindWords();
  /** What `kind` is called: a list of details is a kind of its own here. */
  const wordOf = (kind: OutputKind): string =>
    kind === "details"
      ? t({ message: "List of details", context: "a kind of value" })
      : kindOf(kind);
  /** The rows with `key`'s changed by `change`. */
  const rowsWith = (
    key: string,
    change: (row: OutputRow) => OutputRow
  ): OutputRow[] => rows.map((row) => (row.key === key ? change(row) : row));
  /** The rows with those of the details `key`'s items hold as `next` has them. */
  const withDetails = (key: string, next: string): OutputRow[] =>
    rowsWith(key, (row) => ({ ...row, rows: outputRowsIn(next) ?? [] }));
  const add = () => {
    const made = withNewRow(rows);
    setAdded(made.key);
    onCommit(outputText(made.rows));
  };
  return (
    <div {...stylex.props(styles.stack)}>
      {rows.length === 0 ? (
        <Text color="muted" size="sm">
          {empty ?? t`It answers in no fields yet. Add the first.`}
        </Text>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {rows.map((row, index) => {
            const kind = pickedKind(row.type, kinds);
            const problem = problems?.get(row.key);
            // A set's is about its choices, any other about its name.
            const misnamed = problem !== undefined && problem.is !== "unset";
            const why = `${id}-${String(index)}`;
            const name =
              row.name.trim() === ""
                ? t`the field with no name`
                : nameWords(row.name, names);
            return (
              <li key={row.key} {...stylex.props(styles.row)}>
                <FieldName
                  aria-describedby={misnamed ? why : undefined}
                  aria-invalid={misnamed}
                  aria-label={t`Field name`}
                  fresh={row.key === added}
                  name={row.name}
                  onLeave={onLeave}
                  onName={(typed) => {
                    onText(
                      outputText(
                        rowsWith(row.key, (each) => ({ ...each, name: typed }))
                      )
                    );
                  }}
                  readOnly={locked}
                  shown={nameWords(row.name, names)}
                />
                <NativeSelect
                  aria-label={t`Kind of ${name}`}
                  disabled={locked}
                  onChange={(event) => {
                    const picked = kinds.find(
                      (each) => each === event.target.value
                    );
                    if (picked !== undefined) {
                      onCommit(
                        outputText(
                          rowsWith(row.key, (each) => ({
                            ...rowOf(
                              each.key,
                              each.name,
                              descriptorFor(picked, each.type)
                            ),
                            ...(each.was === undefined
                              ? {}
                              : { was: each.was }),
                          }))
                        )
                      );
                    }
                  }}
                  value={kind ?? "other"}
                >
                  {kinds.map((each) => (
                    <NativeSelectOption key={each} value={each}>
                      {wordOf(each)}
                    </NativeSelectOption>
                  ))}
                  {kind === undefined ? (
                    <NativeSelectOption value="other">
                      {kindWords(kindIn(row.type))}
                    </NativeSelectOption>
                  ) : null}
                </NativeSelect>
                {/* A list's last detail is only changed: items of nothing say nothing. */}
                {within && rows.length === 1 ? null : (
                  <RemoveButton
                    label={t`Remove ${name}`}
                    locked={locked}
                    onRemove={() => {
                      setAdded(undefined);
                      setRemoved((removed ?? 0) + 1);
                      onCommit(
                        outputText(rows.filter((each) => each.key !== row.key))
                      );
                    }}
                  />
                )}
                {misnamed ? (
                  <span id={why} role="alert" {...stylex.props(styles.why)}>
                    {wordsOf(problem)}
                  </span>
                ) : null}
                {kind === "enum" ? (
                  <Field
                    data-invalid={problem?.is === "unset"}
                    style={styles.choices}
                  >
                    <TagsInput
                      aria-label={t`Choices of ${name}`}
                      disabled={locked}
                      onValueChange={(values) => {
                        onCommit(
                          outputText(
                            rowsWith(row.key, (each) => ({
                              ...each,
                              type: {
                                ...(isRecord(each.type) ? each.type : {}),
                                kind: "enum",
                                values,
                              },
                            }))
                          )
                        );
                      }}
                      placeholder={t`Type a choice, then Enter`}
                      value={choicesOf(row)}
                    />
                    {problem?.is === "unset" ? (
                      <FieldError match>{wordsOf(problem)}</FieldError>
                    ) : null}
                  </Field>
                ) : null}
                {kind === "details" ? (
                  <fieldset
                    aria-label={t`Details of ${name}`}
                    {...stylex.props(styles.details)}
                  >
                    <OutputFields
                      flagged={flagged}
                      kindWords={kindWords}
                      kinds={detailKinds}
                      locked={locked}
                      onCommit={(next) => {
                        onCommit(outputText(withDetails(row.key, next)));
                      }}
                      onLeave={onLeave}
                      onText={(next) => {
                        onText(outputText(withDetails(row.key, next)));
                      }}
                      text={outputText(row.rows ?? [])}
                      within
                    />
                  </fieldset>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <div {...stylex.props(styles.foot)}>
        <AddButton disabled={locked} onClick={add} ref={adds}>
          {within ? t`Add detail` : t`Add field`}
        </AddButton>
        {foot}
      </div>
    </div>
  );
};
