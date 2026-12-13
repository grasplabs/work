import { isAppErrorCode } from "@grasp-os/shared/function-limits";
import { isRecord } from "@grasp-os/shared/json";
import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowDraft } from "@grasp-os/shared/workflow-resources";
import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { InlineEdit } from "@grasp-os/ui/components/inline-edit";
import { Input } from "@grasp-os/ui/components/input";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import {
  SidePanel,
  SidePanelContent,
} from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ArrowRightIcon,
  CheckIcon,
  CircleHelpIcon,
  CircleMinusIcon,
  ClockIcon,
  CopyIcon,
  Icon,
  RepeatIcon,
  ShieldAlertIcon,
  SparklesIcon,
  TrashIcon,
  UsersIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { FocusEvent, KeyboardEvent, ReactNode } from "react";

import { formatList } from "../format.ts";
import { StepMark, stepAppOf } from "./canvas/step-app.tsx";
import type { StepApp, StepCatalog } from "./canvas/step-app.tsx";
import { stepTones } from "./canvas/step-tones.styles.ts";
import {
  stepName,
  toneOf,
  useScopeWords,
  useStartWords,
  useStepLine,
} from "./canvas/workflow-canvas.tsx";
import type { StepTone } from "./canvas/workflow-canvas.tsx";
import { InsertData } from "./insert-data.tsx";
import {
  OutputFields,
  fieldsOfRows,
  outputRowsIn,
  outputRowsOf,
  outputText,
} from "./output-fields.tsx";
import { insertAt, readablesAt, withEntry } from "./readable-data.ts";
import type { Caret, Readable } from "./readable-data.ts";

// The panels of the canvas, for a workflow's builders: a step's, what
// starts it, and its End. Every one is built the same, calm at rest:
//
// 1. Its head: what kind of thing it is (a quiet mark on a tile of its
//    kind's tone, and its name), its actions and Close in one row; its
//    title under them, renamed where it stands.
// 2. What defines it, one or two fields up front with room round them:
//    what the AI is told, who decides and what they're asked, a branch's
//    rule. A field that reads data has a quiet `+ Insert data` that lists
//    what it may read where the step stands (readable-data.ts) and writes
//    it in the field's own form, so nobody has to know how a reference is
//    written.
// 3. The rest in quiet rows that open, each with what it holds at a
//    glance at its end, all closed as the panel opens: the data it reads,
//    the fields it answers in, when it runs and its limits, and Advanced,
//    its ID and what core drew of it. One that holds a field that doesn't
//    read opens by itself, so a problem never hides.
//
// Each change is kept as it is typed and saved as its field is left, on
// Enter or with Save; one that didn't go through stays typed, and what the
// draft holds anew (its next revision) shows afresh. A value keeps its
// form: words stay words, an expression an expression, JSON JSON.

const styles = stylex.create({
  top: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
  },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    minWidth: 0,
  },
  kind: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  kindTile: {
    [iconVars.size]: "14px",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: "22px",
    height: "22px",
    boxSizing: "border-box",
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: `color-mix(in oklab, ${colors.foreground} 7%, transparent)`,
    borderRadius: radius.md,
    cornerShape: radius.shape,
  },
  tools: {
    // The 28px faces share the gap so each still has a 32px target.
    "--tap-rest-inline": `calc(-1 * ${space["1"]} / 2)`,
    "--tap-rest-block": `calc(-1 * ${space["1"]} / 2)`,
    "--tap-room-inline": `calc(${space["1"]} / 2)`,
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    flexShrink: 0,
  },
  title: {
    margin: 0,
    minWidth: 0,
    fontSize: font.textLg,
    lineHeight: font.textLgLine,
    fontWeight: font.weightMedium,
    overflowWrap: "anywhere",
  },
  // What defines it, and what a row holds: fields with room between them.
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
  },
  // A field with `+ Insert data` at the end of its label's line, beside
  // the field rather than in it.
  inserting: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "start",
    minWidth: 0,
  },
  insertField: { gridColumn: "1 / -1", gridRow: 1 },
  insertAt: {
    gridColumn: 2,
    gridRow: 1,
    marginBlockStart: `calc(-1 * ${space["1"]})`,
  },
  duration: {
    display: "grid",
    gridTemplateColumns: "6rem 1fr",
    gap: space["2"],
  },
  foot: { display: "flex", justifyContent: "flex-end", gap: space["2"] },
  stack: { display: "flex", flexDirection: "column", gap: space["3"] },
  section: { display: "flex", flexDirection: "column", gap: space["2"] },
  shape: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    paddingInline: space["3"],
    paddingBlock: space["1"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    listStyle: "none",
  },
  shapeRow: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
    paddingBlock: space["1"],
    minWidth: 0,
  },
  name: {
    minWidth: 0,
    fontFamily: font.mono,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    overflowWrap: "anywhere",
  },
  chips: { display: "flex", flexWrap: "wrap", gap: space["1"] },
  uses: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  // The quiet rows, one under the other, a hairline between them.
  rows: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  row: {
    paddingBlock: space["1"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  // A row's trigger: what it holds at the start, at a glance at the end.
  rowHead: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
    minWidth: 0,
  },
  rowSummary: { minWidth: 0, flexShrink: 1 },
  rowBody: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    paddingBlockStart: space["2"],
    paddingBlockEnd: space["4"],
  },
});

/** An unchecked draft can name a property inherited from Object. */
const ownKind = <T,>(kinds: Record<string, T>, kind: string): T | undefined =>
  Object.hasOwn(kinds, kind) ? kinds[kind] : undefined;

/** A step's mark: its kind's icon, where it acts in no app with a logo. */
const panelMarks: Record<string, IconData> = {
  generate: SparklesIcon,
  decide: UsersIcon,
  if: CircleHelpIcon,
  forEach: RepeatIcon,
  wait: ClockIcon,
  waitForEvent: ClockIcon,
  try: ShieldAlertIcon,
  raise: CircleMinusIcon,
};

export const panelMarkOf = (kind: string): IconData =>
  ownKind(panelMarks, kind) ?? ArrowRightIcon;

/** A step as the draft holds it. */
type StepRecord = Readonly<Record<string, unknown>>;

/** `value` as a record, or none. */
const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  isRecord(value) ? value : undefined;

/** The words of an expression (`{"$expr": "…"}`), or none where `value` isn't one. */
const expressionOf = (value: unknown): string | undefined => {
  const record = recordOf(value);
  return typeof record?.$expr === "string" ? record.$expr : undefined;
};

/** A value as its field shows it: an expression as written, text as it is, the rest as JSON. */
const textOf = (value: unknown): string => {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  return expressionOf(value) ?? JSON.stringify(value, null, 2);
};

/** A value as JSON, an expression too (`{"$expr": "…"}`): none for none. */
const jsonText = (value: unknown): string =>
  value === undefined ? "" : JSON.stringify(value, null, 2);

/** `text` read as JSON, or none when it isn't. Outside the hooks, as the React Compiler can't compile `try`. */
const jsonOf = (text: string): { value: unknown } | undefined => {
  try {
    const value: unknown = JSON.parse(text);
    return { value };
  } catch {
    return undefined;
  }
};

/** `record` with `patch` over it, less what `patch` sets to none. */
const merged = (
  record: unknown,
  patch: Readonly<Record<string, unknown>>
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...recordOf(record), ...patch };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      Reflect.deleteProperty(next, key);
    }
  }
  return next;
};

/** A list's words, one item after another (`"a, b"`), or the one value's. */
const listText = (value: unknown): string =>
  Array.isArray(value)
    ? value.map((each) => textOf(each)).join(", ")
    : textOf(value);

/** The items of a list typed as words, comma between. */
const listOf = (text: string): string[] =>
  text
    .split(",")
    .map((each) => each.trim())
    .filter((each) => each !== "");

/** What a field writes from its text, or why it can't. */
type Written = { fields: Record<string, unknown> } | { invalid: string };

/**
 * How `+ Insert data` writes what it reads into a field: an expression's
 * words where the caret stood (`expression`); `{"$expr": …}` as a value of
 * JSON (`value`), or kept under a name of its own in a JSON object
 * (`entry`); or, for words a person reads (an Ask AI step's
 * instructions), kept under a name in the step's `input`, which is what
 * the AI is given, and that name put in the words (`input`).
 */
type InsertForm = "expression" | "value" | "entry" | "input";

/** One field a panel edits: how it reads, shows and writes. */
interface FieldOf {
  key: string;
  label: string;
  description?: string;
  look: "line" | "text" | "code" | "duration" | "json" | "select" | "fields";
  /** A select's choices. */
  options?: readonly { value: string; label: string }[];
  /** What it holds now, at a glance, over the field (who decides, as chips). */
  preview?: ReactNode;
  /** How `+ Insert data` writes into it: none where it takes no data. */
  insert?: InsertForm;
  read: (step: StepRecord) => string;
  write: (text: string, step: StepRecord) => Written;
}

/** A row of what a value holds: a field's name and its kind. */
interface ShapeRow {
  name: string;
  kind: string;
}

/** One part of a panel, in its order: facts, a field, what comes back, a quiet note, or a view of its own. */
type Part =
  | { part: "facts"; id: string; items: KeyValueItem[] }
  | { part: "field"; field: FieldOf }
  | { part: "shape"; id: string; label: string; rows: ShapeRow[] }
  | { part: "note"; id: string; text: string }
  | { part: "view"; id: string; node: ReactNode };

/** One quiet row under what defines a step: its name, what it holds at a glance, and its parts. */
interface Row {
  id: string;
  label: string;
  summary: string;
  parts: Part[];
}

/** A kind's panel: what defines it up front, its rows, and what its Advanced row holds first. */
interface KindParts {
  essentials: Part[];
  rows: Row[];
  advanced?: Part[];
}

const units = ["second", "minute", "hour", "day", "week"] as const;

/** A duration's count and unit (`"2 hours"`), or the first unit for none. */
const durationParts = (text: string): { count: string; unit: string } => {
  const [count = "", unit = ""] = text.trim().split(/\s+/u);
  const singular = unit.replace(/s$/u, "");
  return {
    count,
    unit: units.some((each) => each === singular) ? singular : "hour",
  };
};

/** `count` of `unit`, as the format writes it: plural past one. */
const durationOf = (count: string, unit: string): string =>
  `${count} ${unit}${count === "1" ? "" : "s"}`;

/** Reads `key` as the text its field shows. */
const read = (key: string) => (step: StepRecord) => textOf(step[key]);

/** Reads `part` of the record at `key` (`catch.code`) as its field shows it. */
const readIn = (key: string, part: string) => (step: StepRecord) =>
  textOf(recordOf(step[key])?.[part]);

/** Writes `key` as an expression; with "remove", none when it is empty. */
const expression =
  (key: string, empty: "remove" | "keep" = "keep") =>
  (text: string): Written => ({
    fields: {
      [key]:
        text.trim() === "" && empty === "remove" ? undefined : { $expr: text },
    },
  });

/** Writes `key` as it was: an expression stays one, words stay words. */
const literalOrExpression =
  (key: string) =>
  (text: string, step: StepRecord): Written => ({
    fields: {
      [key]: expressionOf(step[key]) === undefined ? text : { $expr: text },
    },
  });

/** Writes `key` as a duration; with "remove", none when it is empty. */
const durationWrite =
  (key: string, empty: "remove" | "keep") =>
  (text: string): Written => ({
    fields: { [key]: text === "" && empty === "remove" ? undefined : text },
  });

/** The kind's look for a value that is words, or an expression. */
const wordsLook = (value: unknown): FieldOf["look"] =>
  expressionOf(value) === undefined ? "text" : "code";

/** Whether `value` is a JSON object of named values (or none yet): what an entry is kept in. */
const holdsEntries = (value: unknown): boolean =>
  value === undefined || (isRecord(value) && expressionOf(value) === undefined);

/**
 * How Insert data writes into words a step's AI or person reads, by
 * where the step keeps what they're given (`input`): the words of an
 * expression at the caret, else a name in the words for what it keeps in
 * `input`; none where `input` is worked out whole by an expression.
 */
const wordsInsert = (
  words: unknown,
  input: unknown
): InsertForm | undefined => {
  if (expressionOf(words) !== undefined) {
    return "expression";
  }
  return holdsEntries(input) ? "input" : undefined;
};

/** The fields of what a descriptor gives back (`returns`, `args`), each with its kind. */
const shapeOf = (
  descriptor: unknown,
  kindOf: (kind: string) => string
): ShapeRow[] => {
  const record = recordOf(descriptor);
  if (record === undefined || typeof record.kind !== "string") {
    return [];
  }
  const fields = recordOf(record.fields);
  if (record.kind !== "object" || fields === undefined) {
    return [{ name: "", kind: kindOf(record.kind) }];
  }
  return Object.entries(fields).map(([name, field]) => {
    const kind = recordOf(field)?.kind;
    return { name, kind: kindOf(typeof kind === "string" ? kind : "json") };
  });
};

/** The steps of `task`'s way of `kind`, or none. */
const scopeTasks = (task: DiagramTask, kind: string): number =>
  task.scopes
    .filter((scope) => scope.kind === kind)
    .reduce((sum, scope) => sum + scope.tasks.length, 0);

/** How many steps, in words. */
const stepCount = (count: number): string =>
  plural(count, { one: "# step", other: "# steps" });

/** How many ways a branch goes, in words. */
const branchCount = (count: number): string =>
  plural(count, { one: "# branch", other: "# branches" });

/** How many fields, in words. */
const fieldCount = (count: number): string =>
  plural(count, { one: "# field", other: "# fields" });

/** How often a failed try is made again, in words. */
const retryWords = (count: number): string =>
  plural(count, { one: "Once more", other: "Up to # more times" });

/** Writes one part of a raise step's error. */
const errorPart =
  (part: "code" | "message") =>
  (text: string, step: StepRecord): Written => ({
    fields: { error: merged(step.error, { [part]: text.trim() }) },
  });

/** What a step reads, at a glance: the top fields of its `input`, or its expression. */
const InputChips = ({ value }: { value: unknown }) => {
  const record = recordOf(value);
  const expressed = expressionOf(value);
  const names =
    expressed === undefined
      ? Object.keys(record ?? {})
      : [expressed.length > 40 ? `${expressed.slice(0, 40)}…` : expressed];
  if (names.length === 0) {
    return null;
  }
  return (
    <span {...stylex.props(styles.chips)}>
      {names.map((name) => (
        <Badge key={name} size="sm" variant="secondary">
          {name}
        </Badge>
      ))}
    </span>
  );
};

/** Who decides, at a glance: each person or group, or the expression that names them. */
const RecipientChips = ({ value }: { value: unknown }) => {
  const list = Array.isArray(value) ? value : [value];
  const names = list.map((each) => textOf(each)).filter((each) => each !== "");
  if (names.length === 0) {
    return null;
  }
  return (
    <span {...stylex.props(styles.chips)}>
      {names.map((name) => (
        <Badge icon={UsersIcon} key={name} size="sm" variant="secondary">
          {name}
        </Badge>
      ))}
    </span>
  );
};

/** What a call step acts in: the kind of thing (a connected app, the Brain) and its name. */
const CallUses = ({
  step,
  app,
}: {
  step: StepRecord;
  app: StepApp | undefined;
}) => {
  const { t } = useLingui();
  let kind = t`Connected app`;
  let name = app?.name ?? textOf(step.connection);
  if (step.brain !== undefined) {
    kind = t`Brain`;
    name = textOf(step.brain);
  } else if (step.app !== undefined) {
    kind = t`Grasp App`;
    name = app?.name ?? textOf(step.app);
  } else if (step.files !== undefined) {
    kind = t`Files`;
    name = textOf(step.files);
  }
  return (
    <span {...stylex.props(styles.uses)}>
      <Badge size="sm" variant="outline">
        {kind}
      </Badge>
      <Text as="span" size="sm" truncate>
        {name}
      </Text>
    </span>
  );
};

/** The words the panels say, in the reader's language. */
const useWords = () => {
  const { t } = useLingui();
  const kinds: Record<string, string> = {
    string: t({ message: "Text", context: "a kind of value" }),
    number: t({ message: "Number", context: "a kind of value" }),
    boolean: t({ message: "Yes or no", context: "a kind of value" }),
    array: t({ message: "List", context: "a kind of value" }),
    object: t({ message: "Fields", context: "a kind of value" }),
    enum: t({ message: "One of a set", context: "a kind of value" }),
    timestamp: t({ message: "Date and time", context: "a kind of value" }),
    duration: t({ message: "Duration", context: "a kind of value" }),
    file: t({ message: "File", context: "a kind of value" }),
    person: t({ message: "Person", context: "a kind of value" }),
    money: t({ message: "Money", context: "a kind of value" }),
    json: t({ message: "Any value", context: "a kind of value" }),
  };
  return {
    kindOf: (kind: string): string => ownKind(kinds, kind) ?? kind,
    badJson: t`This isn't valid JSON.`,
    noSteps: t`No steps`,
    nothingYet: t`Nothing yet`,
  };
};

/** A duration as the format writes it (`"2 hours"`), in the reader's words: as written where it doesn't read. */
const useDurationWords = (): ((text: string) => string) => {
  const { i18n } = useLingui();
  return (text) => {
    const { count, unit } = durationParts(text);
    const number = Number(count);
    if (count === "" || !Number.isFinite(number)) {
      return text;
    }
    return new Intl.NumberFormat(i18n.locale, {
      style: "unit",
      unit,
      unitDisplay: "long",
    }).format(number);
  };
};

/** The rows and fields each kind of step has, up front and in its quiet rows. */
const useKindParts = (): ((
  step: StepRecord,
  task: DiagramTask,
  context: { app: StepApp | undefined; model: string | undefined }
) => KindParts) => {
  const { t } = useLingui();
  const words = useWords();
  const scopeOf = useScopeWords();
  const timeOf = useDurationWords();
  const json = (
    key: string,
    label: string,
    empty: "remove" | "object",
    description?: string
  ): FieldOf => ({
    key,
    label,
    description,
    look: "json",
    read: (step) => jsonText(step[key]),
    write: (text) => {
      if (text.trim() === "") {
        return { fields: { [key]: empty === "remove" ? undefined : {} } };
      }
      const parsed = jsonOf(text);
      return parsed === undefined
        ? { invalid: words.badJson }
        : { fields: { [key]: parsed.value } };
    },
  });
  const duration = (
    key: string,
    label: string,
    empty: "remove" | "keep",
    description?: string
  ): FieldOf => ({
    key,
    label,
    description,
    look: "duration",
    read: read(key),
    write: durationWrite(key, empty),
  });
  /** A JSON object of named values a step passes on, as its row: how many, at a glance. */
  const entriesWords = (value: unknown): string => {
    if (expressionOf(value) !== undefined) {
      return t`Worked out from the run`;
    }
    const record = recordOf(value);
    if (record === undefined) {
      return words.nothingYet;
    }
    const count = Object.keys(record).length;
    return count === 0 ? words.nothingYet : fieldCount(count);
  };
  /** The row of what a step passes on: its JSON field, under a name of its own. */
  const dataRow = (field: FieldOf, value: unknown): Row => ({
    id: "data",
    label: t`Data and inputs`,
    summary: entriesWords(value),
    parts: [
      {
        part: "field",
        field: {
          ...field,
          preview: <InputChips value={value} />,
          insert: "entry",
        },
      },
    ],
  });
  const guard: FieldOf = {
    key: "if",
    label: t`Only run when…`,
    description: t`An expression: the step runs only when it holds. Leave it empty to always run.`,
    look: "code",
    insert: "expression",
    read: read("if"),
    write: expression("if", "remove"),
  };
  const timeout = duration(
    "timeout",
    t`Gives up after`,
    "remove",
    t`Leave it empty for the usual limit.`
  );
  /**
   * When it runs, and its limits: its guard, then `fields`; at a glance,
   * whether it always runs, and `limit` where it has one.
   */
  const whenRow = (
    step: StepRecord,
    fields: readonly FieldOf[],
    limit?: string
  ): Row => {
    const when =
      step.if === undefined
        ? t({ message: "Always", context: "when a workflow step runs" })
        : t`Only if its condition holds`;
    return {
      id: "when",
      label: t`When it runs`,
      summary:
        limit === undefined
          ? when
          : t({
              message: `${when} · ${limit}`,
              context:
                "when a workflow step runs, then its limit, on a row of its panel",
            }),
      parts: fields.map((field): Part => ({ part: "field", field })),
    };
  };
  /** A step's time limit at a glance, by its words for it: none where it has none. */
  const limitOf = (
    value: unknown,
    say: (time: string) => string
  ): string | undefined =>
    typeof value === "string" && value.trim() !== ""
      ? say(timeOf(value))
      : undefined;
  const givesUp = (time: string): string => t`Gives up after ${time}`;
  /** What an Ask AI step answers in: its fields to edit, or the shape it gives where it isn't fields. */
  const outputs = (step: StepRecord): Part => {
    if (outputRowsOf(step.returns) === undefined) {
      return {
        part: "shape",
        id: "returns",
        label: t`Returns`,
        rows: shapeOf(step.returns, words.kindOf),
      };
    }
    return {
      part: "field",
      field: {
        key: "returns",
        label: t`Output fields`,
        look: "fields",
        read: (each) => outputText(outputRowsOf(each.returns) ?? []),
        write: (text, each) => {
          const made = fieldsOfRows(outputRowsIn(text) ?? []);
          if ("unnamed" in made) {
            return { invalid: t`Give each field a name.` };
          }
          if ("twice" in made) {
            const name = made.twice;
            return {
              invalid: t`Two fields are named ${name}: give each a name of its own.`,
            };
          }
          if ("unfit" in made) {
            const name = made.unfit;
            return {
              invalid: t`${name} can't name a field: choose another, of 64 characters at most.`,
            };
          }
          return {
            fields: {
              returns: merged(each.returns, {
                kind: "object",
                fields: made.fields,
              }),
            },
          };
        },
      },
    };
  };
  /** What an Ask AI step answers in, at a glance. */
  const outputWords = (returns: unknown): string => {
    const rows = outputRowsOf(returns);
    if (rows !== undefined) {
      return rows.length === 0 ? words.nothingYet : fieldCount(rows.length);
    }
    const kind = recordOf(returns)?.kind;
    return typeof kind === "string" ? words.kindOf(kind) : words.nothingYet;
  };
  const generate = (
    step: StepRecord,
    model: string | undefined
  ): KindParts => ({
    essentials: [
      {
        part: "field",
        field: {
          key: "instructions",
          label: t`Instructions`,
          description: t`What the AI does with what it reads, in plain words.`,
          look: wordsLook(step.instructions),
          insert: wordsInsert(step.instructions, step.input),
          read: read("instructions"),
          write: literalOrExpression("instructions"),
        },
      },
    ],
    rows: [
      dataRow(
        json(
          "input",
          t`Reads info from`,
          "object",
          t`As JSON: a value worked out from the run is {"$expr": "…"}.`
        ),
        step.input
      ),
      {
        id: "output",
        label: t`Output fields`,
        summary: outputWords(step.returns),
        parts: [outputs(step)],
      },
      whenRow(step, [guard, timeout], limitOf(step.timeout, givesUp)),
    ],
    advanced: [
      {
        part: "facts",
        id: "model",
        items: [
          {
            id: "model",
            label: t`Model`,
            value: model ?? t`Organization default`,
          },
        ],
      },
      {
        part: "note",
        id: "model-note",
        text: t`The model is set for the whole workflow, or by your organization.`,
      },
    ],
  });
  const call = (step: StepRecord, app: StepApp | undefined): KindParts => {
    const facts: KeyValueItem[] = [
      {
        id: "uses",
        label: t`Uses`,
        value: <CallUses app={app} step={step} />,
      },
      {
        id: "action",
        label: t`Action`,
        value: textOf(step.action ?? step.function),
        mono: true,
      },
    ];
    if (typeof step.into === "string") {
      facts.push({
        id: "into",
        label: t`Keeps the file in`,
        value: step.into,
        mono: true,
      });
    }
    if (typeof step.from === "string") {
      facts.push({
        id: "from",
        label: t`Attaches files from`,
        value: step.from,
        mono: true,
      });
    }
    return {
      essentials: [{ part: "facts", id: "call", items: facts }],
      rows: [
        dataRow(
          json(
            "args",
            t`Inputs`,
            "remove",
            t`What it passes, as JSON: a value worked out from the run is {"$expr": "…"}.`
          ),
          step.args
        ),
        whenRow(step, [guard, timeout], limitOf(step.timeout, givesUp)),
      ],
    };
  };
  const recipients = (step: StepRecord): FieldOf => {
    const value = step.recipients;
    const label = t`Who decides`;
    const preview = <RecipientChips value={value} />;
    if (expressionOf(value) !== undefined) {
      return {
        key: "recipients",
        label,
        description: t`An expression for the people who decide.`,
        look: "code",
        insert: "expression",
        preview,
        read: read("recipients"),
        write: expression("recipients"),
      };
    }
    if (
      Array.isArray(value) &&
      value.every((each) => typeof each === "string")
    ) {
      return {
        key: "recipients",
        label,
        description: t`Email addresses or groups, comma between.`,
        look: "line",
        preview,
        read: (each) => listText(each.recipients),
        write: (text) => {
          const list = listOf(text);
          return list.length === 0
            ? { invalid: t`Name at least one person.` }
            : { fields: { recipients: list } };
        },
      };
    }
    return { ...json("recipients", label, "remove"), preview };
  };
  const decide = (step: StepRecord): KindParts => ({
    essentials: [
      { part: "field", field: recipients(step) },
      {
        part: "field",
        field: {
          key: "prompt",
          label: t`Question`,
          look: wordsLook(step.prompt),
          insert: wordsInsert(step.prompt, step.input),
          read: read("prompt"),
          write: literalOrExpression("prompt"),
        },
      },
    ],
    rows: [
      dataRow(
        json(
          "input",
          t`Details shown`,
          "object",
          t`What they see with the question, as JSON.`
        ),
        step.input
      ),
      whenRow(
        step,
        [
          guard,
          duration(
            "timeout",
            t`Expires after`,
            "remove",
            t`Leave it empty to wait until someone answers.`
          ),
        ],
        limitOf(step.timeout, (time) => t`Expires after ${time}`)
      ),
    ],
  });
  const branch = (step: StepRecord, task: DiagramTask): KindParts => ({
    essentials: [
      {
        part: "field",
        field: {
          key: "condition",
          label: t`Rule`,
          description: t`An expression: the Yes way runs when it holds, the No way when it doesn't.`,
          look: "code",
          insert: "expression",
          read: read("condition"),
          write: expression("condition"),
        },
      },
    ],
    rows: [
      {
        id: "ways",
        label: t({
          message: "Branches",
          context: "the ways a workflow step goes on, on its canvas",
        }),
        summary: branchCount(task.scopes.length),
        parts: [
          {
            part: "facts",
            id: "ways",
            items: task.scopes.map((scope, index) => ({
              id: `${scope.kind} ${index}`,
              label: scopeOf(scope),
              value:
                scope.tasks.length === 0
                  ? words.noSteps
                  : stepCount(scope.tasks.length),
            })),
          },
        ],
      },
      whenRow(step, [guard]),
    ],
  });
  const loop = (step: StepRecord, task: DiagramTask): KindParts => ({
    essentials: [
      {
        part: "field",
        field: {
          key: "items",
          label: t`List to loop over`,
          description: t`An expression for the list: the steps inside run once for each item.`,
          look: "code",
          insert: "expression",
          read: read("items"),
          write: expression("items"),
        },
      },
      {
        part: "facts",
        id: "inside",
        items: [
          {
            id: "inside",
            label: t`Steps inside`,
            value: stepCount(scopeTasks(task, "each")),
          },
        ],
      },
    ],
    rows: [
      whenRow(step, [
        guard,
        {
          key: "while",
          label: t`While`,
          description: t`Goes on to each next item only while this holds. Leave it empty for every item.`,
          look: "code",
          insert: "expression",
          read: read("while"),
          write: expression("while", "remove"),
        },
      ]),
    ],
  });
  const wait = (step: StepRecord): KindParts => ({
    essentials: [
      {
        part: "field",
        field:
          step.until === undefined
            ? duration("for", t`Waits for`, "keep")
            : {
                key: "until",
                label: t`Waits until`,
                description: t`An expression for the moment it goes on.`,
                look: "code",
                insert: "expression",
                read: read("until"),
                write: expression("until"),
              },
      },
    ],
    rows: [whenRow(step, [guard])],
  });
  const event = (step: StepRecord): KindParts => {
    const matched = recordOf(step.match)?.field;
    return {
      essentials: [
        {
          part: "field",
          field: {
            key: "eventType",
            label: t`Event type`,
            description: t`Dotted words, like invoice.paid; more than one with a comma between.`,
            look: "line",
            read: (each) => listText(each.eventType),
            write: (text) => {
              const list = listOf(text);
              if (list.length === 0) {
                return { invalid: t`Name the event it waits for.` };
              }
              return {
                fields: { eventType: list.length === 1 ? list[0] : list },
              };
            },
          },
        },
        {
          part: "field",
          field: duration("timeout", t`Give up after`, "keep"),
        },
      ],
      rows: [
        {
          id: "match",
          label: t`Which event`,
          summary:
            typeof matched === "string" && matched !== ""
              ? matched
              : t`Any event of its type`,
          parts: [
            {
              part: "field",
              field: {
                key: "match.field",
                label: t`Match field`,
                description: t`Where in the event's data to look, like /orderId. Leave it empty to take any.`,
                look: "line",
                read: readIn("match", "field"),
                write: (text, each) => ({
                  fields: {
                    match:
                      text.trim() === ""
                        ? undefined
                        : merged(each.match, { field: text.trim() }),
                  },
                }),
              },
            },
            {
              part: "field",
              field: {
                key: "match.equals",
                label: t`Match value`,
                description: t`What it must equal, as JSON: {"$expr": "…"} for a value from the run.`,
                look: "json",
                insert: "value",
                read: (each) => jsonText(recordOf(each.match)?.equals),
                write: (text, each) => {
                  if (text.trim() === "") {
                    return { fields: {} };
                  }
                  const parsed = jsonOf(text);
                  return parsed === undefined
                    ? { invalid: words.badJson }
                    : {
                        fields: {
                          match: merged(each.match, { equals: parsed.value }),
                        },
                      };
                },
              },
            },
          ],
        },
        whenRow(step, [guard]),
      ],
    };
  };
  /** How often a failed try is made again: none, else how many times, how long between and how that grows. */
  const retries = (step: StepRecord): FieldOf[] => {
    const retry = recordOf(recordOf(step.catch)?.retry);
    const attempts: FieldOf = {
      key: "catch.retry.attempts",
      label: t`Automatic retries`,
      look: "select",
      options: [
        { value: "", label: t`Don't retry` },
        ...[1, 2, 3, 4, 5].map((count) => ({
          value: String(count),
          label: retryWords(count),
        })),
      ],
      read: (each) => {
        const value = recordOf(recordOf(each.catch)?.retry)?.attempts;
        return typeof value === "number" ? String(value) : "";
      },
      write: (text, each) => {
        const was = recordOf(recordOf(each.catch)?.retry);
        return {
          fields: {
            catch: merged(each.catch, {
              retry:
                text === ""
                  ? undefined
                  : merged(was, {
                      attempts: Number(text),
                      delay: was?.delay ?? "30 seconds",
                      backoff: was?.backoff ?? "exponential",
                    }),
            }),
          },
        };
      },
    };
    if (retry === undefined) {
      return [attempts];
    }
    const retryPart =
      (part: string) =>
      (text: string, each: StepRecord): Written => ({
        fields: {
          catch: merged(each.catch, {
            retry: merged(recordOf(each.catch)?.retry, { [part]: text }),
          }),
        },
      });
    return [
      attempts,
      {
        key: "catch.retry.delay",
        label: t`Waits between tries`,
        look: "duration",
        read: (each) => textOf(recordOf(recordOf(each.catch)?.retry)?.delay),
        write: retryPart("delay"),
      },
      {
        key: "catch.retry.backoff",
        label: t`Between tries`,
        look: "select",
        options: [
          { value: "constant", label: t`The same wait each time` },
          { value: "linear", label: t`A little longer each time` },
          { value: "exponential", label: t`Twice as long each time` },
        ],
        read: (each) => textOf(recordOf(recordOf(each.catch)?.retry)?.backoff),
        write: retryPart("backoff"),
      },
    ];
  };
  const attempt = (step: StepRecord, task: DiagramTask): KindParts => {
    const fallback = scopeTasks(task, "catch");
    const [attempts, ...pacing] = retries(step);
    const code = recordOf(step.catch)?.code;
    return {
      essentials:
        attempts === undefined ? [] : [{ part: "field", field: attempts }],
      rows: [
        {
          id: "failure",
          label: t`When it fails`,
          summary:
            typeof code === "string" && code !== "" ? code : t`Any failure`,
          parts: [
            ...pacing.map((field): Part => ({ part: "field", field })),
            {
              part: "field",
              field: {
                key: "catch.code",
                label: t`Catches`,
                description: t`A short error label, like invoice.rejected. Leave it empty to catch any failure.`,
                look: "line",
                read: readIn("catch", "code"),
                write: (text, each) => {
                  const typed = text.trim();
                  if (typed !== "" && !isAppErrorCode(typed)) {
                    return {
                      invalid: t`Two or more dotted lower-case words, like invoice.rejected.`,
                    };
                  }
                  return {
                    fields: {
                      catch: merged(each.catch, {
                        code: typed === "" ? undefined : typed,
                      }),
                    },
                  };
                },
              },
            },
            {
              part: "facts",
              id: "fallback",
              items: [
                {
                  id: "tried",
                  label: t`Steps it tries`,
                  value: stepCount(scopeTasks(task, "try")),
                },
                {
                  id: "fallback",
                  label: t`Fallback`,
                  value: fallback === 0 ? words.noSteps : stepCount(fallback),
                },
              ],
            },
          ],
        },
        whenRow(step, [guard]),
      ],
    };
  };
  const stop = (step: StepRecord): KindParts => {
    const code = recordOf(step.error)?.code;
    return {
      essentials: [
        {
          part: "field",
          field: {
            key: "error.message",
            label: t`Reason`,
            description: t`Why the run stops, as people see it.`,
            look: "text",
            read: readIn("error", "message"),
            write: (text, each) =>
              text.trim() === ""
                ? { invalid: t`Say why the run stops.` }
                : errorPart("message")(text, each),
          },
        },
      ],
      rows: [
        {
          id: "label",
          label: t`Short error label`,
          summary: typeof code === "string" ? code : words.nothingYet,
          parts: [
            {
              part: "field",
              field: {
                key: "error.code",
                label: t`Short error label`,
                description: t`Two or more dotted lower-case words, like invoice.rejected.`,
                look: "line",
                read: readIn("error", "code"),
                write: (text, each) =>
                  isAppErrorCode(text.trim())
                    ? errorPart("code")(text, each)
                    : {
                        invalid: t`Two or more dotted lower-case words, like invoice.rejected.`,
                      },
              },
            },
          ],
        },
        whenRow(step, [guard]),
      ],
    };
  };
  return (step, task, { app, model }) => {
    const builders: Record<string, () => KindParts> = {
      generate: () => generate(step, model),
      call: () => call(step, app),
      decide: () => decide(step),
      if: () => branch(step, task),
      forEach: () => loop(step, task),
      wait: () => wait(step),
      waitForEvent: () => event(step),
      try: () => attempt(step, task),
      raise: () => stop(step),
    };
    return (
      ownKind(builders, task.kind)?.() ?? {
        essentials: [],
        rows: [whenRow(step, [guard])],
      }
    );
  };
};

/**
 * What a step is, as core drew it: what it does, when it runs, what its
 * ways hold. The same for anyone who reads the workflow.
 */
export const StepFacts = ({ task }: { task: DiagramTask }) => {
  const { t } = useLingui();
  const lineOf = useStepLine();
  const scopeOf = useScopeWords();
  const items: KeyValueItem[] = [
    {
      id: "does",
      label: t({ message: "What it does", context: "a workflow step" }),
      value: task.detail ?? lineOf(task),
    },
  ];
  if (task.guarded) {
    items.push({
      id: "when",
      label: t({ message: "When", context: "a workflow step" }),
      value: t`Only if its condition holds`,
    });
  }
  for (const scope of task.scopes) {
    items.push({
      id: `${scope.kind} ${scope.name ?? ""}`,
      label: scopeOf(scope),
      value:
        scope.tasks.length === 0
          ? t`No steps`
          : formatList(scope.tasks.map((inner) => stepName(inner))),
    });
  }
  return <KeyValueList items={items} />;
};

/** A problem of the draft, as core says it. */
type Problem = WorkflowDraft["problems"][number];

/** The problems at `pointer` or inside it: what keeps the draft from passing there. */
export const problemsAt = (
  problems: readonly Problem[],
  pointers: readonly string[]
): Problem[] =>
  problems.filter(({ pointer }) =>
    pointers.some((at) => pointer === at || pointer.startsWith(`${at}/`))
  );

/** What keeps it from passing, as core says it (its own words: not translated). */
const Problems = ({ problems }: { problems: readonly Problem[] }) => {
  const { t } = useLingui();
  if (problems.length === 0) {
    return null;
  }
  return (
    <Alert variant="destructive">
      <AlertTitle>{t`This doesn't pass yet`}</AlertTitle>
      <AlertDescription>
        {problems.map(({ code, pointer, message, remedy }) => (
          <span key={`${code} ${pointer}`}>
            {message} {remedy}
          </span>
        ))}
      </AlertDescription>
    </Alert>
  );
};

/** What kind of thing a panel shows: a step's kind (or its app's name) with its mark, on a tile of its tone. */
export interface PanelKind {
  icon: IconData;
  label: string;
  app?: StepApp;
  tone: StepTone;
}

/** A step's kind, as its panel's head names it: the app it acts in, else its kind's word. */
export const useStepKind = (): ((
  task: DiagramTask,
  app: StepApp | undefined
) => PanelKind) => {
  const { t } = useLingui();
  const words: Record<string, string> = {
    call: t({ message: "Do", context: "a workflow step that acts in an app" }),
    generate: t({ message: "Ask AI", context: "a workflow step" }),
    decide: t({ message: "Ask a person", context: "a workflow step" }),
    if: t({
      message: "Branch",
      context: "a workflow step that goes one way or another",
    }),
    forEach: t({ message: "Loop", context: "a workflow step that repeats" }),
    wait: t({ message: "Wait", context: "a workflow step" }),
    waitForEvent: t({ message: "Wait", context: "a workflow step" }),
    try: t({
      message: "Try",
      context: "a workflow step with a way when it fails",
    }),
    raise: t({ message: "Stop", context: "a workflow step that ends it" }),
  };
  return (task, app) => ({
    icon: panelMarkOf(task.kind),
    label:
      app === undefined ? (ownKind(words, task.kind) ?? task.kind) : app.name,
    app,
    tone: toneOf(task.kind, app),
  });
};

/**
 * A panel's head, one row: what kind of thing it is, quietly, at the
 * start; its actions (a menu) and Close at the end.
 */
export const PanelHead = ({
  kind,
  actions,
  extra,
  onClose,
}: {
  kind: PanelKind;
  /** What its menu offers: none for a panel that is only read. */
  actions?: readonly DropdownMenuMoreItem[];
  /** Before the actions: a state, as a badge. */
  extra?: ReactNode;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const logo = kind.app?.logo !== undefined;
  return (
    <div {...stylex.props(styles.head)}>
      <span {...stylex.props(styles.kind)}>
        {logo ? (
          <StepMark app={kind.app} icon={kind.icon} tile="sm" />
        ) : (
          <span
            aria-hidden="true"
            {...stylex.props(styles.kindTile, stepTones[kind.tone])}
          >
            <Icon icon={kind.icon} />
          </span>
        )}
        <Text as="span" color="muted" size="sm" truncate weight="medium">
          {kind.label}
        </Text>
      </span>
      <span {...stylex.props(styles.tools)}>
        {extra}
        {actions === undefined ? null : (
          <DropdownMenuMore
            aria-label={t`More actions`}
            items={actions}
            size="icon-xs"
          />
        )}
        <Button
          aria-label={t`Close`}
          onClick={onClose}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      </span>
    </div>
  );
};

/** A panel's title, under its head: renamed where it stands, unless it is only read. */
export const PanelTitle = ({
  title,
  label,
  onRename,
}: {
  title: string;
  /** What the title names, for a screen reader ("Title"). */
  label?: string;
  /** Renames it: rejects when the new name didn't go through. None while it can't be renamed. */
  onRename?: (next: string) => Promise<void>;
}) => (
  <h2 {...stylex.props(styles.title)}>
    {onRename === undefined ? (
      title
    ) : (
      <InlineEdit aria-label={label ?? title} onSubmit={onRename} value={title}>
        {title}
      </InlineEdit>
    )}
  </h2>
);

/**
 * A quiet row of a panel: its name, and what it holds at a glance at its
 * end; it opens to what it holds. Closed as the panel opens, unless it
 * holds what doesn't read (`flagged`), which it then shows.
 */
const PanelRow = ({
  label,
  summary,
  flagged = false,
  children,
}: {
  label: string;
  summary: string;
  flagged?: boolean;
  children: ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  return (
    <div data-slot="panel-row" {...stylex.props(styles.row)}>
      <Collapsible onOpenChange={setOpen} open={open || flagged}>
        <CollapsibleTrigger>
          <span {...stylex.props(styles.rowHead)}>
            <span>{label}</span>
            <Text
              as="span"
              color="muted"
              size="sm"
              style={styles.rowSummary}
              truncate
              weight="normal"
            >
              {summary}
            </Text>
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent asChild>
          <div>
            <div {...stylex.props(styles.rowBody)}>{children}</div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
};

/**
 * A panel of the canvas, every one built alike: its head and title, what
 * keeps it from passing, what defines it, its quiet rows, then Save and
 * Discard while something is typed.
 */
const InspectorFrame = ({
  label,
  head,
  alerts,
  essentials,
  rows,
  foot,
}: {
  label: string;
  head: ReactNode;
  alerts?: ReactNode;
  essentials?: ReactNode;
  rows: readonly {
    id: string;
    label: string;
    summary: string;
    flagged?: boolean;
    body: ReactNode;
  }[];
  foot?: ReactNode;
}) => (
  <SidePanel aria-label={label} framed>
    <SidePanelContent>
      <div {...stylex.props(styles.top)}>{head}</div>
      {alerts}
      {essentials}
      {rows.length === 0 ? null : (
        <div {...stylex.props(styles.rows)}>
          {rows.map((row) => (
            <PanelRow
              flagged={row.flagged}
              key={row.id}
              label={row.label}
              summary={row.summary}
            >
              {row.body}
            </PanelRow>
          ))}
        </div>
      )}
      {foot}
    </SidePanelContent>
  </SidePanel>
);

/** Save and Discard, while something is typed. */
const SaveBar = ({
  locked,
  onDiscard,
  onSave,
}: {
  locked: boolean;
  onDiscard: () => void;
  onSave: () => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.foot)}>
      <Button onClick={onDiscard} size="sm" variant="ghost">
        {t`Discard`}
      </Button>
      <Button disabled={locked} onClick={onSave} size="sm">
        {t`Save`}
      </Button>
    </div>
  );
};

/** Enter in a one-line field saves, as a form of one field would: however many fields its form has. */
const sendOnEnter = (onSave: () => void) => (event: KeyboardEvent) => {
  if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
    event.preventDefault();
    onSave();
  }
};

/** A field's control for a duration: how many, and of what. Left as a whole, it saves. */
const DurationControl = ({
  text,
  locked,
  onText,
  onLeave,
}: {
  text: string;
  locked: boolean;
  onText: (text: string) => void;
  onLeave: () => void;
}) => {
  const { t } = useLingui();
  const unitWords: Record<(typeof units)[number], string> = {
    second: t`Seconds`,
    minute: t`Minutes`,
    hour: t`Hours`,
    day: t`Days`,
    week: t`Weeks`,
  };
  const { count, unit } = durationParts(text);
  // Moving between its two controls is not leaving it.
  const leave = (event: FocusEvent<HTMLSpanElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) {
      return;
    }
    onLeave();
  };
  return (
    <span onBlur={leave} {...stylex.props(styles.duration)}>
      <Input
        aria-label={t`How many`}
        inputMode="numeric"
        onKeyDown={sendOnEnter(onLeave)}
        onValueChange={(value: string) => {
          onText(value.trim() === "" ? "" : durationOf(value.trim(), unit));
        }}
        readOnly={locked}
        value={count}
      />
      <NativeSelect
        aria-label={t`Unit`}
        disabled={locked}
        onChange={(event) => {
          onText(durationOf(count === "" ? "1" : count, event.target.value));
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

/** A control that takes words, as Insert data reaches into it. */
type TextControl = HTMLInputElement | HTMLTextAreaElement;

/** Where the caret of `control` stood as it was left. */
const caretOf = (control: TextControl): Caret | undefined =>
  control.selectionStart === null
    ? undefined
    : {
        start: control.selectionStart,
        end: control.selectionEnd ?? control.selectionStart,
      };

/** A field's control, by its look. */
const Control = ({
  field,
  text,
  locked,
  onText,
  onLeave,
  onCommit,
  attach,
  onCaret,
}: {
  field: FieldOf;
  text: string;
  locked: boolean;
  onText: (text: string) => void;
  onLeave: () => void;
  /** Saves at once with this text: a choice made. */
  onCommit: (text: string) => void;
  /** Holds the control that takes words, for Insert data. */
  attach: (control: TextControl | null) => void;
  /** Where its caret stood as it was left. */
  onCaret: (caret: Caret | undefined) => void;
}) => {
  if (field.look === "duration") {
    return (
      <DurationControl
        locked={locked}
        onLeave={onLeave}
        onText={onText}
        text={text}
      />
    );
  }
  if (field.look === "select") {
    return (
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
    );
  }
  if (field.look === "line") {
    return (
      <Input
        mono
        onBlur={(event) => {
          onCaret(caretOf(event.currentTarget));
          onLeave();
        }}
        onKeyDown={sendOnEnter(onLeave)}
        onValueChange={(value: string) => {
          onText(value);
        }}
        readOnly={locked}
        ref={attach}
        value={text}
      />
    );
  }
  return (
    <Textarea
      mono={field.look !== "text"}
      onBlur={(event) => {
        onCaret(caretOf(event.currentTarget));
        onLeave();
      }}
      onValueChange={(value: string) => {
        onText(value);
      }}
      readOnly={locked}
      ref={attach}
      rows={field.look === "json" ? 4 : 2}
      submitShortcut="mod+enter"
      value={text}
    />
  );
};

/**
 * A field with its label, what it holds at a glance, its control and why
 * it doesn't read; where it takes data, `+ Insert data` at the end of its
 * label's line, which writes what is picked where its caret stood and
 * puts the caret back after it.
 */
const FieldEditor = ({
  field,
  text,
  invalid,
  locked,
  readables,
  onText,
  onLeave,
  onCommit,
  onInsert,
}: {
  field: FieldOf;
  text: string;
  invalid: string | undefined;
  locked: boolean;
  readables: readonly Readable[];
  onText: (text: string) => void;
  onLeave: () => void;
  onCommit: (text: string) => void;
  /** Writes what is picked into it: where its caret then stands, or none where it couldn't. */
  onInsert: (
    readable: Readable,
    caret: Caret | undefined
  ) => number | undefined;
}) => {
  const { t } = useLingui();
  const words = useWords();
  const control = useRef<TextControl | null>(null);
  const caret = useRef<Caret | undefined>(undefined);
  if (field.look === "fields") {
    return (
      <div {...stylex.props(styles.section)}>
        <OutputFields
          kindWords={words.kindOf}
          locked={locked}
          onCommit={onCommit}
          onLeave={onLeave}
          onText={onText}
          text={text}
        />
        {invalid === undefined ? null : (
          <Alert appearance="subtle" variant="destructive">
            <AlertDescription>{invalid}</AlertDescription>
          </Alert>
        )}
        <Text color="muted" size="sm">
          {t`Later steps read each field by its name.`}
        </Text>
      </div>
    );
  }
  const pick = (readable: Readable) => {
    const at = onInsert(readable, caret.current);
    if (at === undefined) {
      return;
    }
    caret.current = { start: at, end: at };
    // Once the words are in, the caret after them in the field, which
    // focus went back to.
    requestAnimationFrame(() => {
      control.current?.focus();
      control.current?.setSelectionRange(at, at);
    });
  };
  const editor = (
    <Field
      data-invalid={invalid !== undefined}
      style={field.insert === undefined ? undefined : styles.insertField}
    >
      <FieldLabel>{field.label}</FieldLabel>
      {field.preview}
      <Control
        attach={(element) => {
          control.current = element;
        }}
        field={field}
        locked={locked}
        onCaret={(at) => {
          caret.current = at;
        }}
        onCommit={onCommit}
        onLeave={onLeave}
        onText={onText}
        text={text}
      />
      {field.description === undefined ? null : (
        <FieldDescription>{field.description}</FieldDescription>
      )}
      {invalid === undefined ? null : <FieldError match>{invalid}</FieldError>}
    </Field>
  );
  if (field.insert === undefined || readables.length === 0) {
    return editor;
  }
  return (
    <div {...stylex.props(styles.inserting)}>
      {editor}
      <span {...stylex.props(styles.insertAt)}>
        <InsertData
          field={() => control.current}
          label={field.label}
          locked={locked}
          onPick={pick}
          readables={readables}
        />
      </span>
    </div>
  );
};

/** What a value holds: a field's name and its kind, a row each. */
const Shape = ({ label, rows }: { label: string; rows: ShapeRow[] }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.section)}>
      <Text as="div" size="sm" weight="medium">
        {label}
      </Text>
      {rows.length === 0 ? (
        <Text color="muted" size="sm">
          {t`Nothing yet`}
        </Text>
      ) : (
        <ul {...stylex.props(styles.shape)}>
          {rows.map((row) => (
            <li key={row.name} {...stylex.props(styles.shapeRow)}>
              <span {...stylex.props(styles.name)}>{row.name}</span>
              <Text as="span" color="muted" size="sm">
                {row.kind}
              </Text>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

/** What a form's fields share: the step, what is typed, what doesn't read, and what may be read. */
interface FormState {
  step: StepRecord;
  edits: Readonly<Record<string, string>>;
  invalid: Readonly<Record<string, string>>;
  locked: boolean;
  /** What its fields may read where the step stands. */
  readables: readonly Readable[];
  onEdit: (key: string, text: string) => void;
  onSave: (also?: Readonly<Record<string, string>>) => void;
  /** Writes what is picked into `field`: where its caret then stands, or none where it couldn't. */
  onInsert: (
    field: FieldOf,
    readable: Readable,
    caret: Caret | undefined
  ) => number | undefined;
}

/** Parts, in a form that saves as a field is left or sent. */
const PartsForm = ({
  parts,
  state,
}: {
  parts: readonly Part[];
  state: FormState;
}) => {
  const { step, edits, invalid, locked, readables, onEdit, onSave, onInsert } =
    state;
  const send = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    onSave();
  };
  const save = () => {
    onSave();
  };
  return (
    <form onSubmit={send} {...stylex.props(styles.form)}>
      {parts.map((part) => {
        switch (part.part) {
          case "facts": {
            return <KeyValueList items={part.items} key={part.id} />;
          }
          case "note": {
            return (
              <Text color="muted" key={part.id} size="sm">
                {part.text}
              </Text>
            );
          }
          case "view": {
            return <div key={part.id}>{part.node}</div>;
          }
          case "shape": {
            return <Shape key={part.id} label={part.label} rows={part.rows} />;
          }
          case "field": {
            const { field } = part;
            return (
              <FieldEditor
                field={field}
                invalid={invalid[field.key]}
                key={field.key}
                locked={locked}
                onCommit={(text) => {
                  onEdit(field.key, text);
                  onSave({ [field.key]: text });
                }}
                onInsert={(readable, caret) => onInsert(field, readable, caret)}
                onLeave={save}
                onText={(text) => {
                  onEdit(field.key, text);
                }}
                readables={readables}
                text={edits[field.key] ?? field.read(step)}
              />
            );
          }
          default: {
            return part satisfies never;
          }
        }
      })}
    </form>
  );
};

/** The fields of a list of parts. */
const fieldsIn = (parts: readonly Part[]): FieldOf[] =>
  parts.flatMap((part) => (part.part === "field" ? [part.field] : []));

/** What a step's panel does to the draft. */
export interface StepEdits {
  /** Saves these fields of the step: whether it went through. */
  save: (fields: Record<string, unknown>) => Promise<boolean>;
  duplicate: () => void;
  remove: () => void;
  /** The steps that read it, by name, which deleting it would break. */
  readers: readonly string[];
  locked: boolean;
  /** Whether its delete waits for a yes, as other steps read it. */
  confirming: boolean;
  /** Asks for that yes, or stops asking. */
  onConfirming: (asking: boolean) => void;
  /** The steps that read its result's field `field` by name, which renaming or removing it would break. */
  fieldReaders: (field: string) => readonly string[];
}

/** The model the workflow's AI steps use, as its binding names it. */
const modelOf = (source: string): string | undefined => {
  const document = recordOf(jsonOf(source)?.value);
  const model = recordOf(recordOf(document?.bindings)?.model);
  return typeof model?.title === "string" ? model.title : undefined;
};

/**
 * What the panel keeps typed, by field. `held` is what each field holds
 * in the draft at `revision`, as text. At a new revision a field keeps
 * what was typed in it while what it holds is unchanged (someone wrote
 * another field), so a value not yet written (JSON still being typed)
 * stays; where it changed, the field shows the draft's again.
 */
const useTyped = (revision: number, held: Readonly<Record<string, string>>) => {
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [invalid, setInvalid] = useState<Record<string, string>>({});
  const [seen, setSeen] = useState({ revision, held });
  if (seen.revision !== revision) {
    const unchanged = (typed: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(typed).filter(([key]) => held[key] === seen.held[key])
      );
    setSeen({ revision, held });
    setEdits(unchanged(edits));
    setInvalid(unchanged(invalid));
  }
  return { edits, setEdits, invalid, setInvalid };
};

/**
 * What a field holds once `readable` is written into it (`text`, its
 * caret where it stood), by how it takes data: the texts typed anew, by
 * field, and where its caret then stands; none where it can't take it
 * (words whose step works out what it is given as a whole). `input` is
 * the step's `input` as typed, for words that name what it is given.
 */
const insertion = (
  field: FieldOf,
  text: string,
  readable: Readable,
  caret: Caret | undefined,
  input: string
): { typed: Record<string, string>; caret: number } | undefined => {
  const reads = readable.expression;
  const asValue = JSON.stringify({ $expr: reads });
  switch (field.insert) {
    case "expression": {
      const made = insertAt(text, reads, caret);
      return { typed: { [field.key]: made.text }, caret: made.caret };
    }
    case "value": {
      if (text.trim() === "") {
        const whole = jsonText({ $expr: reads });
        return { typed: { [field.key]: whole }, caret: whole.length };
      }
      const made = insertAt(text, asValue, caret);
      return { typed: { [field.key]: made.text }, caret: made.caret };
    }
    case "entry": {
      const kept = withEntry(text, reads);
      if (kept !== undefined) {
        return { typed: { [field.key]: kept.text }, caret: kept.text.length };
      }
      const made = insertAt(text, asValue, caret);
      return { typed: { [field.key]: made.text }, caret: made.caret };
    }
    case "input": {
      const kept = withEntry(input, reads);
      if (kept === undefined) {
        return undefined;
      }
      const made = insertAt(text, kept.key, caret);
      return {
        typed: { input: kept.text, [field.key]: made.text },
        caret: made.caret,
      };
    }
    case undefined: {
      return undefined;
    }
    default: {
      return field.insert satisfies never;
    }
  }
};

/** Asks for a yes before a step that others read is deleted. */
const ConfirmDelete = ({ edits }: { edits: StepEdits }) => {
  const { t } = useLingui();
  if (!edits.confirming) {
    return null;
  }
  const readers = formatList([...edits.readers]);
  const count = edits.readers.length;
  return (
    <Alert variant="warning">
      <AlertTitle>{t`Other steps read this one`}</AlertTitle>
      <AlertDescription>
        {plural(count, {
          one: `${readers} reads what it gives: deleting it leaves that step broken until it's changed.`,
          other: `${readers} read what it gives: deleting it leaves them broken until they're changed.`,
        })}
      </AlertDescription>
      <AlertAction>
        <Button
          disabled={edits.locked}
          onClick={() => {
            edits.remove();
          }}
          size="xs"
          variant="destructive"
        >
          {t`Delete anyway`}
        </Button>
        <Button
          onClick={() => {
            edits.onConfirming(false);
          }}
          size="xs"
          variant="outline"
        >
          {t`Keep it`}
        </Button>
      </AlertAction>
    </Alert>
  );
};

/** A save that renames or removes output fields other steps read: what it saves, the fields, and who reads them, by name. */
interface Breaking {
  readonly also: Readonly<Record<string, string>>;
  readonly fields: readonly string[];
  readonly readers: readonly string[];
}

/** Asks for a yes before output fields that others read are renamed or removed. */
const ConfirmFields = ({
  breaking,
  locked,
  onAnyway,
  onKeep,
}: {
  breaking: Breaking;
  locked: boolean;
  onAnyway: () => void;
  onKeep: () => void;
}) => {
  const { t } = useLingui();
  const fields = formatList([...breaking.fields]);
  const readers = formatList([...breaking.readers]);
  const count = breaking.readers.length;
  return (
    <Alert variant="warning">
      <AlertTitle>{t`Other steps read ${fields}`}</AlertTitle>
      <AlertDescription>
        {plural(count, {
          one: `Saving leaves ${readers} broken until it's changed.`,
          other: `Saving leaves ${readers} broken until they're changed.`,
        })}
      </AlertDescription>
      <AlertAction>
        <Button
          disabled={locked}
          onClick={onAnyway}
          size="xs"
          variant="destructive"
        >
          {t`Save anyway`}
        </Button>
        <Button onClick={onKeep} size="xs" variant="outline">
          {t`Keep editing`}
        </Button>
      </AlertAction>
    </Alert>
  );
};

/**
 * The panel of a step open on the canvas, for its builders: its kind,
 * menu and Close; its title to rename; its problems; what defines it; and
 * its quiet rows, Advanced last.
 */
export const StepInspector = ({
  task,
  step,
  source,
  problems,
  catalog,
  revision,
  edits: doing,
  onClose,
}: {
  task: DiagramTask;
  /** The step as the draft holds it, its ID included. */
  step: StepRecord;
  /** The draft's text, for what the whole workflow sets (its model) and what the step may read. */
  source: string;
  problems: readonly Problem[];
  catalog: StepCatalog;
  /** The draft's revision: at the next, a field whose value it changed shows the draft's again. */
  revision: number;
  edits: StepEdits;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const kindOf = useStepKind();
  const partsOf = useKindParts();
  const app = stepAppOf(task.app, catalog);
  const id = String(step.id);
  const parts = partsOf(step, task, { app, model: modelOf(source) });
  const rows: Row[] = [
    ...parts.rows,
    {
      id: "advanced",
      label: t`Advanced`,
      summary: id,
      parts: [
        ...(parts.advanced ?? []),
        {
          part: "facts",
          id: "id",
          items: [
            {
              id: "id",
              label: t`Step ID`,
              value: id,
              mono: true,
              copyable: true,
            },
          ],
        },
        { part: "view", id: "drawn", node: <StepFacts task={task} /> },
      ],
    },
  ];
  const all = [
    ...fieldsIn(parts.essentials),
    ...rows.flatMap((row) => fieldsIn(row.parts)),
  ];
  const { edits, setEdits, invalid, setInvalid } = useTyped(
    revision,
    Object.fromEntries(all.map((field) => [field.key, field.read(step)]))
  );
  const dirty = Object.keys(edits).length > 0;

  // A save that would rename or remove output fields other steps read,
  // waiting for a yes as a delete does.
  const [breaking, setBreaking] = useState<Breaking | null>(null);

  /**
   * Saves every field changed (and `also`): none while one doesn't read,
   * nor, unless `anyway`, while it renames or removes an output field
   * other steps read.
   */
  const save = async (
    also: Readonly<Record<string, string>> = {},
    anyway = false
  ): Promise<void> => {
    const typed = { ...edits, ...also };
    if (Object.keys(typed).length === 0 || doing.locked) {
      return;
    }
    const next: Record<string, unknown> = { ...step };
    const patch: Record<string, unknown> = {};
    const wrong: Record<string, string> = {};
    for (const field of all) {
      const text = typed[field.key];
      if (text === undefined) {
        continue;
      }
      const written = field.write(text, next);
      if ("invalid" in written) {
        wrong[field.key] = written.invalid;
        continue;
      }
      Object.assign(next, written.fields);
      Object.assign(patch, written.fields);
    }
    setInvalid(wrong);
    if (Object.keys(wrong).length > 0) {
      return;
    }
    const kept = new Set(
      "returns" in patch
        ? (outputRowsOf(patch.returns) ?? []).map((row) => row.name)
        : undefined
    );
    const gone =
      "returns" in patch
        ? (outputRowsOf(step.returns) ?? [])
            .map((row) => row.name)
            .filter((name) => !kept.has(name))
        : [];
    const readers = [...new Set(gone.flatMap(doing.fieldReaders))];
    if (!anyway && readers.length > 0) {
      setBreaking({ also, fields: gone, readers });
      return;
    }
    setBreaking(null);
    if (await doing.save(patch)) {
      setEdits({});
    }
  };
  const state: FormState = {
    step,
    edits,
    invalid,
    locked: doing.locked,
    readables: readablesAt(source, id),
    onEdit: (key, text) => {
      setEdits((before) => ({ ...before, [key]: text }));
    },
    onSave: (also) => {
      void save(also);
    },
    onInsert: (field, readable, caret) => {
      const made = insertion(
        field,
        edits[field.key] ?? field.read(step),
        readable,
        caret,
        edits.input ?? jsonText(step.input)
      );
      if (made !== undefined) {
        setEdits((before) => ({ ...before, ...made.typed }));
      }
      return made?.caret;
    },
  };
  const rename = async (next: string): Promise<void> => {
    if (!(await doing.save({ title: next }))) {
      throw new Error(t`The new name wasn't saved.`);
    }
  };
  const actions: DropdownMenuMoreItem[] = [
    {
      label: t`Duplicate`,
      icon: CopyIcon,
      disabled: doing.locked,
      onSelect: () => {
        doing.duplicate();
      },
    },
    {
      label: t`Delete`,
      icon: TrashIcon,
      variant: "destructive",
      disabled: doing.locked,
      onSelect: () => {
        if (doing.readers.length === 0) {
          doing.remove();
        } else {
          doing.onConfirming(true);
        }
      },
    },
  ];
  return (
    <InspectorFrame
      alerts={
        <>
          <ConfirmDelete edits={doing} />
          {breaking === null ? null : (
            <ConfirmFields
              breaking={breaking}
              locked={doing.locked}
              onAnyway={() => {
                void save(breaking.also, true);
              }}
              onKeep={() => {
                setBreaking(null);
              }}
            />
          )}
          <Problems problems={problems} />
        </>
      }
      essentials={
        parts.essentials.length === 0 ? undefined : (
          <PartsForm parts={parts.essentials} state={state} />
        )
      }
      foot={
        dirty ? (
          <SaveBar
            locked={doing.locked}
            onDiscard={() => {
              setEdits({});
              setInvalid({});
              setBreaking(null);
            }}
            onSave={() => {
              void save();
            }}
          />
        ) : undefined
      }
      head={
        <>
          <PanelHead
            actions={actions}
            kind={kindOf(task, app)}
            onClose={onClose}
          />
          <PanelTitle
            label={t`Title`}
            onRename={doing.locked ? undefined : rename}
            title={stepName(task)}
          />
        </>
      }
      label={t`Step`}
      rows={rows.map((row) => ({
        id: row.id,
        label: row.label,
        summary: row.summary,
        flagged: fieldsIn(row.parts).some(
          (field) => invalid[field.key] !== undefined
        ),
        body: <PartsForm parts={row.parts} state={state} />,
      }))}
    />
  );
};

/** The workflow's document, as a record: none while its text doesn't read. */
const documentOf = (source: string): Record<string, unknown> | undefined =>
  recordOf(jsonOf(source)?.value);

/** The panel of what starts the workflow: its kind, what it takes in, and where its triggers are set. */
export const TriggerInspector = ({
  trigger,
  source,
  onTriggers,
  onClose,
}: {
  trigger: TriggerKind | null | undefined;
  /** The draft's text, for what the workflow takes in (`args`). */
  source: string;
  /** Opens its triggers, in its settings: none where the reader can't. */
  onTriggers?: () => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const words = useWords();
  const startOf = useStartWords();
  const starts = startOf(trigger);
  const args = shapeOf(documentOf(source)?.args, words.kindOf);
  const essentials =
    starts.hint === undefined && onTriggers === undefined ? undefined : (
      <div {...stylex.props(styles.stack)}>
        {starts.hint === undefined ? null : (
          <Text color="muted" size="sm">
            {starts.hint}
          </Text>
        )}
        {onTriggers === undefined ? null : (
          <span>
            <Button onClick={onTriggers} size="sm" variant="outline">
              {t`Set its triggers`}
            </Button>
          </span>
        )}
      </div>
    );
  return (
    <InspectorFrame
      essentials={essentials}
      head={
        <>
          <PanelHead
            kind={{
              icon: starts.icon,
              label: t({
                message: "Trigger",
                context:
                  "what starts a workflow, the first stage on its canvas",
              }),
              tone: "start",
            }}
            onClose={onClose}
          />
          <PanelTitle title={starts.title} />
        </>
      }
      label={t`What starts it`}
      rows={
        args.length === 0
          ? []
          : [
              {
                id: "args",
                label: t`Data passed in`,
                summary: fieldCount(args.length),
                body: <Shape label={t`Input fields`} rows={args} />,
              },
            ]
      }
    />
  );
};

/** What the workflow says it gives back (`returns`), if it does. */
const returnsOf = (source: string): { kind: string } | undefined => {
  const returns = recordOf(documentOf(source)?.returns);
  return typeof returns?.kind === "string" ? { kind: returns.kind } : undefined;
};

/** What the End says it gives back, by its result's kind. */
export const useEndingWords = (): ((source: string) => string) => {
  const { t } = useLingui();
  return (source) => {
    const returns = returnsOf(source);
    if (returns === undefined) {
      return t`Workflow finishes`;
    }
    const kinds: Record<string, string> = {
      string: t`Gives back text`,
      number: t`Gives back a number`,
      integer: t`Gives back a number`,
      boolean: t`Gives back yes or no`,
      object: t`Gives back fields`,
      array: t`Gives back a list`,
      null: t`Workflow finishes`,
    };
    return ownKind(kinds, returns.kind) ?? t`Gives back a result`;
  };
};

/** How the result is written, so its field writes it back the same: an expression, words or JSON. */
type ResultForm = "expression" | "words" | "json";

const resultFormOf = (value: unknown): ResultForm => {
  if (expressionOf(value) !== undefined) {
    return "expression";
  }
  return typeof value === "string" ? "words" : "json";
};

/** The result as `form` writes `text`, or none where it doesn't read as JSON. */
const resultValue = (
  text: string,
  form: ResultForm
): { value: unknown } | undefined => {
  if (form === "expression") {
    return { value: { $expr: text } };
  }
  return form === "words" ? { value: text } : jsonOf(text);
};

/** What the End's panel saves: the result and what it says it gives back, together (none removes both). */
export interface EndFields {
  result?: unknown;
  returns?: unknown;
}

/** How Insert data writes into the result, by its form: none into words. */
const resultInserts: Record<ResultForm, InsertForm | undefined> = {
  expression: "expression",
  json: "value",
  words: undefined,
};

/**
 * The panel of the End: what the workflow gives back, and the value that
 * makes it, to change where it gives something back, or to give nothing.
 */
export const EndInspector = ({
  source,
  problems,
  locked,
  revision,
  onSave,
  onClose,
}: {
  source: string;
  problems: readonly Problem[];
  locked: boolean;
  /** The draft's revision: at the next, a field whose value it changed shows the draft's again. */
  revision: number;
  /** Saves these top fields of the workflow: whether it went through. */
  onSave: (fields: EndFields) => Promise<boolean>;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const words = useWords();
  const endingOf = useEndingWords();
  const document = documentOf(source);
  const { edits, setEdits, invalid, setInvalid } = useTyped(revision, {
    result: textOf(document?.result),
  });
  const returns = shapeOf(document?.returns, words.kindOf);
  const form = resultFormOf(document?.result);
  const text = edits.result;
  const save = async () => {
    if (text === undefined || locked) {
      return;
    }
    if (text.trim() === "") {
      if (await onSave({ result: undefined, returns: undefined })) {
        setEdits({});
      }
      return;
    }
    const value = resultValue(text, form);
    if (value === undefined) {
      setInvalid({ result: words.badJson });
      return;
    }
    setInvalid({});
    if (await onSave({ result: value.value })) {
      setEdits({});
    }
  };
  const result: FieldOf = {
    key: "result",
    label: t`Result`,
    description: t`What the run gives back, as Returns says. Empty it to give nothing back.`,
    look: form === "words" ? "text" : "code",
    insert: resultInserts[form],
    read: () => textOf(document?.result),
    write: () => ({ fields: {} }),
  };
  const gives = document?.returns !== undefined;
  return (
    <InspectorFrame
      alerts={<Problems problems={problems} />}
      essentials={
        gives ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
            {...stylex.props(styles.form)}
          >
            <FieldEditor
              field={result}
              invalid={invalid.result}
              locked={locked}
              onCommit={(value) => {
                setEdits({ result: value });
              }}
              onInsert={(readable, caret) => {
                const made = insertion(
                  result,
                  text ?? result.read({}),
                  readable,
                  caret,
                  ""
                );
                if (made !== undefined) {
                  setEdits({ result: made.typed.result ?? "" });
                }
                return made?.caret;
              }}
              onLeave={() => {
                void save();
              }}
              onText={(value) => {
                setEdits({ result: value });
              }}
              readables={readablesAt(source, null)}
              text={text ?? result.read({})}
            />
          </form>
        ) : (
          <div {...stylex.props(styles.stack)}>
            <Text size="sm">{t`Finishes cleanly: the run ends here and gives nothing back.`}</Text>
            <Text color="muted" size="sm">
              {t`Ask Grasp in the chat to give back a result.`}
            </Text>
          </div>
        )
      }
      foot={
        text === undefined ? undefined : (
          <SaveBar
            locked={locked}
            onDiscard={() => {
              setEdits({});
              setInvalid({});
            }}
            onSave={() => {
              void save();
            }}
          />
        )
      }
      head={
        <>
          <PanelHead
            kind={{
              icon: CheckIcon,
              label: t({
                message: "End",
                context: "where a workflow's run ends",
              }),
              tone: "start",
            }}
            onClose={onClose}
          />
          <PanelTitle title={endingOf(source)} />
        </>
      }
      label={t({ message: "End", context: "where a workflow's run ends" })}
      rows={
        gives
          ? [
              {
                id: "returns",
                label: t`Returned fields`,
                summary:
                  returns.length === 1 && returns[0]?.name === ""
                    ? (returns[0]?.kind ?? "")
                    : fieldCount(returns.length),
                body: <Shape label={t`Returns`} rows={returns} />,
              },
            ]
          : []
      }
    />
  );
};
