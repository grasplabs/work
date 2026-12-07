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
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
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
import { useState } from "react";
import type { FocusEvent, KeyboardEvent, ReactNode } from "react";

import { formatList } from "../format.ts";
import { StepMark, stepAppOf } from "./canvas/step-app.tsx";
import type { StepApp, StepCatalog } from "./canvas/step-app.tsx";
import {
  stepName,
  useScopeWords,
  useStartWords,
  useStepLine,
} from "./canvas/workflow-canvas.tsx";

// The panels of the canvas, for a workflow's builders: a step's, what
// starts it, and its End. Each has one head: what kind of thing it is
// (a quiet mark and its name), its actions and Close in one row; its
// title under them, renamed where it stands. A step's panel then has two
// tabs: Setup, what it does, in the words of its kind (what the AI reads
// and gives back, who decides, what a branch asks); and Settings, when
// it runs and how long it may take, with its ID and what core drew of it
// under Advanced. Each change is kept as it is typed and saved as its
// field is left, on Enter or with Save; one that didn't go through stays
// typed, and what the draft holds anew (its next revision) shows afresh.
// A value keeps its form: words stay words, an expression an expression,
// JSON JSON.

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
    color: colors.mutedForeground,
    backgroundColor: colors.card,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.md,
    cornerShape: radius.shape,
  },
  tools: {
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
    fontWeight: font.weightSemibold,
    overflowWrap: "anywhere",
  },
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
  },
  duration: {
    display: "grid",
    gridTemplateColumns: "6rem 1fr",
    gap: space["2"],
  },
  foot: { display: "flex", justifyContent: "flex-end", gap: space["2"] },
  view: { display: "contents" },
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
});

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
  panelMarks[kind] ?? ArrowRightIcon;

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

/** One field a panel edits: how it reads, shows and writes. */
interface FieldOf {
  key: string;
  label: string;
  description?: string;
  look: "line" | "text" | "code" | "duration" | "json" | "select";
  /** A select's choices. */
  options?: readonly { value: string; label: string }[];
  /** What it holds now, at a glance, over the field (who decides, as chips). */
  preview?: ReactNode;
  read: (step: StepRecord) => string;
  write: (text: string, step: StepRecord) => Written;
}

/** A row of what a value holds: a field's name and its kind. */
interface ShapeRow {
  name: string;
  kind: string;
}

/** One part of a Setup, in its order: facts, a field, what comes back, or a quiet note. */
type Part =
  | { part: "facts"; id: string; items: KeyValueItem[] }
  | { part: "field"; field: FieldOf }
  | { part: "shape"; id: string; label: string; rows: ShapeRow[] }
  | { part: "note"; id: string; text: string };

/** A kind's Setup and Settings. */
interface KindParts {
  setup: Part[];
  settings: FieldOf[];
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
    kindOf: (kind: string): string => kinds[kind] ?? kind,
    badJson: t`This isn't valid JSON.`,
    noSteps: t`No steps`,
  };
};

/** The fields and facts each kind of step has, for its Setup and its Settings. */
const useKindParts = (): ((
  kind: string,
  step: StepRecord,
  task: DiagramTask,
  context: { app: StepApp | undefined; model: string | undefined }
) => KindParts) => {
  const { t } = useLingui();
  const words = useWords();
  const scopeOf = useScopeWords();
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
  const guard: FieldOf = {
    key: "if",
    label: t`Only run when…`,
    description: t`An expression: the step runs only when it holds. Leave it empty to always run.`,
    look: "code",
    read: read("if"),
    write: expression("if", "remove"),
  };
  const timeout = duration(
    "timeout",
    t`Gives up after`,
    "remove",
    t`Leave it empty for the usual limit.`
  );
  const generate = (
    step: StepRecord,
    model: string | undefined
  ): KindParts => ({
    setup: [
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
      {
        part: "field",
        field: {
          key: "instructions",
          label: t`Instructions`,
          description: t`What the AI does with what it reads, in plain words.`,
          look: wordsLook(step.instructions),
          read: read("instructions"),
          write: literalOrExpression("instructions"),
        },
      },
      {
        part: "field",
        field: {
          ...json(
            "input",
            t`Reads info from`,
            "object",
            t`As JSON: a value worked out from the run is {"$expr": "…"}.`
          ),
          preview: <InputChips value={step.input} />,
        },
      },
      {
        part: "shape",
        id: "returns",
        label: t`Returns`,
        rows: shapeOf(step.returns, words.kindOf),
      },
    ],
    settings: [guard, timeout],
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
      setup: [
        { part: "facts", id: "call", items: facts },
        {
          part: "field",
          field: json(
            "args",
            t`Inputs`,
            "remove",
            t`What it passes, as JSON: a value worked out from the run is {"$expr": "…"}.`
          ),
        },
      ],
      settings: [guard, timeout],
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
    setup: [
      { part: "field", field: recipients(step) },
      {
        part: "field",
        field: {
          key: "prompt",
          label: t`Question`,
          look: wordsLook(step.prompt),
          read: read("prompt"),
          write: literalOrExpression("prompt"),
        },
      },
      {
        part: "field",
        field: json(
          "input",
          t`Details shown`,
          "object",
          t`What they see with the question, as JSON.`
        ),
      },
      {
        part: "field",
        field: duration(
          "timeout",
          t`Expires after`,
          "remove",
          t`Leave it empty to wait until someone answers.`
        ),
      },
    ],
    settings: [guard],
  });
  const branch = (task: DiagramTask): KindParts => ({
    setup: [
      {
        part: "field",
        field: {
          key: "condition",
          label: t`Rule`,
          description: t`An expression: the Yes way runs when it holds, the No way when it doesn't.`,
          look: "code",
          read: read("condition"),
          write: expression("condition"),
        },
      },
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
    settings: [guard],
  });
  const loop = (task: DiagramTask): KindParts => ({
    setup: [
      {
        part: "field",
        field: {
          key: "items",
          label: t`List to loop over`,
          description: t`An expression for the list: the steps inside run once for each item.`,
          look: "code",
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
    settings: [
      guard,
      {
        key: "while",
        label: t`While`,
        description: t`Goes on to each next item only while this holds. Leave it empty for every item.`,
        look: "code",
        read: read("while"),
        write: expression("while", "remove"),
      },
    ],
  });
  const wait = (step: StepRecord): KindParts => ({
    setup: [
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
                read: read("until"),
                write: expression("until"),
              },
      },
    ],
    settings: [guard],
  });
  const event = (): KindParts => ({
    setup: [
      {
        part: "field",
        field: {
          key: "eventType",
          label: t`Event type`,
          description: t`Dotted words, like invoice.paid; more than one with a comma between.`,
          look: "line",
          read: (step) => listText(step.eventType),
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
        field: {
          key: "match.field",
          label: t`Match field`,
          description: t`Where in the event's data to look, like /orderId. Leave it empty to take any.`,
          look: "line",
          read: readIn("match", "field"),
          write: (text, step) => ({
            fields: {
              match:
                text.trim() === ""
                  ? undefined
                  : merged(step.match, { field: text.trim() }),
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
          read: (step) => jsonText(recordOf(step.match)?.equals),
          write: (text, step) => {
            if (text.trim() === "") {
              return { fields: {} };
            }
            const parsed = jsonOf(text);
            return parsed === undefined
              ? { invalid: words.badJson }
              : {
                  fields: {
                    match: merged(step.match, { equals: parsed.value }),
                  },
                };
          },
        },
      },
      {
        part: "field",
        field: duration("timeout", t`Give up after`, "keep"),
      },
    ],
    settings: [guard],
  });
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
    return {
      setup: [
        ...retries(step).map((field): Part => ({ part: "field", field })),
        {
          part: "field",
          field: {
            key: "catch.code",
            label: t`Catches`,
            description: t`A short error label, like invoice.rejected. Leave it empty to catch any failure.`,
            look: "line",
            read: readIn("catch", "code"),
            write: (text, each) => {
              const code = text.trim();
              if (code !== "" && !isAppErrorCode(code)) {
                return {
                  invalid: t`Two or more dotted lower-case words, like invoice.rejected.`,
                };
              }
              return {
                fields: {
                  catch: merged(each.catch, {
                    code: code === "" ? undefined : code,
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
      settings: [guard],
    };
  };
  const stop = (): KindParts => ({
    setup: [
      {
        part: "field",
        field: {
          key: "error.message",
          label: t`Reason`,
          description: t`Why the run stops, as people see it.`,
          look: "text",
          read: readIn("error", "message"),
          write: (text, step) =>
            text.trim() === ""
              ? { invalid: t`Say why the run stops.` }
              : errorPart("message")(text, step),
        },
      },
      {
        part: "field",
        field: {
          key: "error.code",
          label: t`Short error label`,
          description: t`Two or more dotted lower-case words, like invoice.rejected.`,
          look: "line",
          read: readIn("error", "code"),
          write: (text, step) =>
            isAppErrorCode(text.trim())
              ? errorPart("code")(text, step)
              : {
                  invalid: t`Two or more dotted lower-case words, like invoice.rejected.`,
                },
        },
      },
    ],
    settings: [guard],
  });
  return (kind, step, task, { app, model }) => {
    const builders: Record<string, () => KindParts> = {
      generate: () => generate(step, model),
      call: () => call(step, app),
      decide: () => decide(step),
      if: () => branch(task),
      forEach: () => loop(task),
      wait: () => wait(step),
      waitForEvent: event,
      try: () => attempt(step, task),
      raise: stop,
    };
    return builders[kind]?.() ?? { setup: [], settings: [guard] };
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

/** What kind of thing a panel shows: a step's kind (or its app's name) with its mark. */
export interface PanelKind {
  icon: IconData;
  label: string;
  app?: StepApp;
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
    label: app === undefined ? (words[task.kind] ?? task.kind) : app.name,
    app,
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
          <span aria-hidden="true" {...stylex.props(styles.kindTile)}>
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
          <DropdownMenuMore aria-label={t`More actions`} items={actions} />
        )}
        <Button
          aria-label={t`Close`}
          onClick={onClose}
          size="icon-sm"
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

/** A field's control, by its look. */
const Control = ({
  field,
  text,
  locked,
  onText,
  onLeave,
  onCommit,
}: {
  field: FieldOf;
  text: string;
  locked: boolean;
  onText: (text: string) => void;
  onLeave: () => void;
  /** Saves at once with this text: a choice made. */
  onCommit: (text: string) => void;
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
        onBlur={onLeave}
        onKeyDown={sendOnEnter(onLeave)}
        onValueChange={(value: string) => {
          onText(value);
        }}
        readOnly={locked}
        value={text}
      />
    );
  }
  return (
    <Textarea
      mono={field.look !== "text"}
      onBlur={onLeave}
      onValueChange={(value: string) => {
        onText(value);
      }}
      readOnly={locked}
      rows={field.look === "json" ? 4 : 2}
      submitShortcut="mod+enter"
      value={text}
    />
  );
};

/** A field with its label, what it holds at a glance, its control and why it doesn't read. */
const FieldEditor = ({
  field,
  text,
  invalid,
  locked,
  onText,
  onLeave,
  onCommit,
}: {
  field: FieldOf;
  text: string;
  invalid: string | undefined;
  locked: boolean;
  onText: (text: string) => void;
  onLeave: () => void;
  onCommit: (text: string) => void;
}) => (
  <Field data-invalid={invalid !== undefined}>
    <FieldLabel>{field.label}</FieldLabel>
    {field.preview}
    <Control
      field={field}
      locked={locked}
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

/** What a form's fields share: the step, what is typed and what doesn't read. */
interface FormState {
  step: StepRecord;
  edits: Readonly<Record<string, string>>;
  invalid: Readonly<Record<string, string>>;
  locked: boolean;
  onEdit: (key: string, text: string) => void;
  onSave: (also?: Readonly<Record<string, string>>) => void;
}

/** The parts of one tab, in a form that saves as a field is left or sent. */
const PartsForm = ({
  parts,
  state,
}: {
  parts: readonly Part[];
  state: FormState;
}) => {
  const { step, edits, invalid, locked, onEdit, onSave } = state;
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
                onLeave={save}
                onText={(text) => {
                  onEdit(field.key, text);
                }}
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
}

/** The model the workflow's AI steps use, as its permission names it. */
const modelOf = (source: string): string | undefined => {
  const document = recordOf(jsonOf(source)?.value);
  const ai = recordOf(recordOf(document?.permissions)?.ai);
  return typeof ai?.title === "string" ? ai.title : undefined;
};

/** What the panel keeps typed, made afresh as the draft holds a new revision. */
const useTyped = (revision: number) => {
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [invalid, setInvalid] = useState<Record<string, string>>({});
  const [seen, setSeen] = useState(revision);
  if (seen !== revision) {
    setSeen(revision);
    setEdits({});
    setInvalid({});
  }
  return { edits, setEdits, invalid, setInvalid };
};

/** Asks for a yes before a step that others read is deleted. */
const ConfirmDelete = ({ edits }: { edits: StepEdits }) => {
  const { t } = useLingui();
  if (!edits.confirming) {
    return null;
  }
  const readers = formatList([...edits.readers]);
  return (
    <Alert variant="warning">
      <AlertTitle>{t`Other steps read this one`}</AlertTitle>
      <AlertDescription>
        {plural(edits.readers.length, {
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

/**
 * The panel of a step open on the canvas, for its builders: its kind,
 * menu and Close; its title to rename; its problems; Setup and Settings.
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
  /** The draft's text, for what the whole workflow sets (its model). */
  source: string;
  problems: readonly Problem[];
  catalog: StepCatalog;
  /** The draft's revision: what is typed shows afresh at the next. */
  revision: number;
  edits: StepEdits;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const kindOf = useStepKind();
  const partsOf = useKindParts();
  const { edits, setEdits, invalid, setInvalid } = useTyped(revision);
  const app = stepAppOf(task.app, catalog);
  const kind = typeof step.type === "string" ? step.type : task.kind;
  const { setup, settings } = partsOf(kind, step, task, {
    app,
    model: modelOf(source),
  });
  const all = [...fieldsIn(setup), ...settings];
  const dirty = Object.keys(edits).length > 0;

  /** Saves every field changed (and `also`): none while one doesn't read. */
  const save = async (
    also: Readonly<Record<string, string>> = {}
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
    if (await doing.save(patch)) {
      setEdits({});
    }
  };
  const state: FormState = {
    step,
    edits,
    invalid,
    locked: doing.locked,
    onEdit: (key, text) => {
      setEdits((before) => ({ ...before, [key]: text }));
    },
    onSave: (also) => {
      void save(also);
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
    <SidePanel aria-label={t`Step`} framed>
      <Tabs defaultValue="setup">
        <SidePanelContent>
          <div {...stylex.props(styles.top)}>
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
          </div>
          <ConfirmDelete edits={doing} />
          <Problems problems={problems} />
          <TabsList
            aria-label={t({
              message: "What the step shows",
              context: "a workflow step's tabs",
            })}
            fullWidth
          >
            <TabsTrigger value="setup">{t`Setup`}</TabsTrigger>
            <TabsTrigger value="settings">
              {t({ message: "Settings", context: "a workflow step's tab" })}
            </TabsTrigger>
          </TabsList>
          <TabsContent style={styles.view} value="setup">
            <PartsForm parts={setup} state={state} />
          </TabsContent>
          <TabsContent style={styles.view} value="settings">
            <PartsForm
              parts={settings.map((field): Part => ({ part: "field", field }))}
              state={state}
            />
            <Collapsible variant="plain" fitContent>
              <CollapsibleTrigger>{t`Advanced`}</CollapsibleTrigger>
              <CollapsibleContent>
                <div {...stylex.props(styles.stack)}>
                  <KeyValueList
                    items={[
                      {
                        id: "id",
                        label: t`Step ID`,
                        value: String(step.id),
                        mono: true,
                        copyable: true,
                      },
                    ]}
                  />
                  <StepFacts task={task} />
                </div>
              </CollapsibleContent>
            </Collapsible>
          </TabsContent>
          {dirty ? (
            <div {...stylex.props(styles.foot)}>
              <Button
                onClick={() => {
                  setEdits({});
                  setInvalid({});
                }}
                size="sm"
                variant="ghost"
              >
                {t`Discard`}
              </Button>
              <Button
                disabled={doing.locked}
                onClick={() => {
                  void save();
                }}
                size="sm"
              >
                {t`Save`}
              </Button>
            </div>
          ) : null}
        </SidePanelContent>
      </Tabs>
    </SidePanel>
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
  return (
    <SidePanel aria-label={t`What starts it`} framed>
      <SidePanelContent>
        <div {...stylex.props(styles.top)}>
          <PanelHead
            kind={{
              icon: starts.icon,
              label: t({
                message: "Trigger",
                context:
                  "what starts a workflow, the first stage on its canvas",
              }),
            }}
            onClose={onClose}
          />
          <PanelTitle title={starts.title} />
        </div>
        <div {...stylex.props(styles.stack)}>
          {starts.hint === undefined ? null : (
            <Text color="muted" size="sm">
              {starts.hint}
            </Text>
          )}
          {args.length === 0 ? null : (
            <Shape label={t`Input fields`} rows={args} />
          )}
          {onTriggers === undefined ? null : (
            <span>
              <Button onClick={onTriggers} size="sm" variant="outline">
                {t`Set its triggers`}
              </Button>
            </span>
          )}
        </div>
      </SidePanelContent>
    </SidePanel>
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
    return kinds[returns.kind] ?? t`Gives back a result`;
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
  /** The draft's revision: what is typed shows afresh at the next. */
  revision: number;
  /** Saves these top fields of the workflow: whether it went through. */
  onSave: (fields: EndFields) => Promise<boolean>;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const words = useWords();
  const endingOf = useEndingWords();
  const { edits, setEdits, invalid, setInvalid } = useTyped(revision);
  const document = documentOf(source);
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
  return (
    <SidePanel
      aria-label={t({ message: "End", context: "where a workflow's run ends" })}
      framed
    >
      <SidePanelContent>
        <div {...stylex.props(styles.top)}>
          <PanelHead
            kind={{
              icon: CheckIcon,
              label: t({
                message: "End",
                context: "where a workflow's run ends",
              }),
            }}
            onClose={onClose}
          />
          <PanelTitle title={endingOf(source)} />
        </div>
        <Problems problems={problems} />
        {document?.returns === undefined ? (
          <div {...stylex.props(styles.stack)}>
            <Text size="sm">{t`Finishes cleanly: the run ends here and gives nothing back.`}</Text>
            <Text color="muted" size="sm">
              {t`Ask Grasp in the chat to give back a result.`}
            </Text>
          </div>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
            {...stylex.props(styles.form)}
          >
            <Shape label={t`Returns`} rows={returns} />
            <Field data-invalid={invalid.result !== undefined}>
              <FieldLabel>{t`Result`}</FieldLabel>
              <Textarea
                mono={form !== "words"}
                onBlur={() => {
                  void save();
                }}
                onValueChange={(value: string) => {
                  setEdits({ result: value });
                }}
                readOnly={locked}
                rows={3}
                submitShortcut="mod+enter"
                value={text ?? textOf(document?.result)}
              />
              <FieldDescription>
                {t`What the run gives back, as Returns says. Empty it to give nothing back.`}
              </FieldDescription>
              {invalid.result === undefined ? null : (
                <FieldError match>{invalid.result}</FieldError>
              )}
            </Field>
            {text === undefined ? null : (
              <div {...stylex.props(styles.foot)}>
                <Button
                  onClick={() => {
                    setEdits({});
                    setInvalid({});
                  }}
                  size="sm"
                  variant="ghost"
                >
                  {t`Discard`}
                </Button>
                <Button disabled={locked} size="sm" type="submit">
                  {t`Save`}
                </Button>
              </div>
            )}
          </form>
        )}
      </SidePanelContent>
    </SidePanel>
  );
};
