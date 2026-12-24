import { isAppErrorCode } from "@grasp-os/shared/function-limits";
import { canonicalJson, isRecord } from "@grasp-os/shared/json";
import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowDraft } from "@grasp-os/shared/workflow-resources";
import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuMore,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import { InlineEdit } from "@grasp-os/ui/components/inline-edit";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import { SidePanel } from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { toast } from "@grasp-os/ui/components/toast";
import { useScrollEdges } from "@grasp-os/ui/hooks/use-scroll-edges";
import {
  CheckIcon,
  CodeIcon,
  CopyIcon,
  Icon,
  PlusIcon,
  SettingsIcon,
  SplitIcon,
  TrashIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { scrollbarHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { z } from "zod";

import { copyText } from "../copy.ts";
import { formatList } from "../format.ts";
import { isAddress } from "../home/home-recipients.ts";
import { Unsaved, stepPlace, useAutosave } from "./autosave.tsx";
import type { Outcome } from "./autosave.tsx";
import { useSoulLine, useStepLine, useWayWords } from "./canvas/kind-words.ts";
import { stepAppOf } from "./canvas/step-app.tsx";
import type { StepApp, StepCatalog } from "./canvas/step-app.tsx";
import { kindIconOf, Mark, toneOf } from "./canvas/step-mark.tsx";
import type { StepTone } from "./canvas/step-mark.tsx";
import {
  humanized,
  recordName,
  stepName,
  stepTitle,
} from "./canvas/step-words.ts";
import { useStartWords } from "./canvas/workflow-canvas.tsx";
import { conditionIn } from "./conditions.ts";
import { Missing } from "./connected-action.tsx";
import { awaitedOf } from "./event-field.tsx";
import { AddButton } from "./field-parts.tsx";
import { DataPicker, useKindWords, useStepData } from "./insert-data.tsx";
import type { ShownData } from "./insert-data.tsx";
import {
  OutputFields,
  fieldsOfRows,
  outputRowsIn,
  outputRowsOf,
  outputText,
  startKinds,
  useRowWords,
} from "./output-fields.tsx";
import { popup } from "./popup.styles.ts";
import { insertAt, preparedNames, withEntry } from "./readable-data.ts";
import type { Caret } from "./readable-data.ts";
import { SoulPicker } from "./soul-picker.tsx";
import type { Soul } from "./souls.ts";
import { dataOf, givenType, replyAliases } from "./step-data.ts";
import {
  FieldEditor,
  durationParts,
  expressionOf,
  hasText,
  isDuration,
  jsonOf,
  jsonText,
  recordOf,
  textOf,
  valueIn,
} from "./step-fields.tsx";
import type { FieldOf, StepRecord, Written } from "./step-fields.tsx";
import type { Called } from "./test-calls.ts";
import {
  namedApart,
  textsIn,
  valueOfWords,
  wordsOf,
} from "./text-with-data.ts";
import { numberText, unfinishedIn } from "./typed-number.ts";
import { isDetails } from "./value-editor.tsx";
import { callOf } from "./workflow-actions.ts";
import {
  answerWays,
  expressionParserLoaded,
  endsBefore,
  followingSteps,
  hasNextPath,
  isLaterRule,
  mayPartNoReply,
  neverRuns,
  pointerOf,
  soulAsked,
  stepRecordsOf,
  updateStep,
  workflowResult,
} from "./workflow-edit.ts";
import type { Seen } from "./workflow-edit.ts";

// The panels of the canvas, for a workflow's builders: a step's, what
// starts it, and its End. Every one is built the same, no larger than what
// it holds:
//
// 1. Its head, one block as its card has it: its mark on a tile of its
//    kind's tone, its title, renamed where it stands, and its kind under
//    it (what it does in an app, by both names); its actions and Close at
//    the end.
// 2. The one or two fields a person decides it by (step-fields.tsx): what
//    the AI is told, who is asked and what, a branch's rules.
// 3. Rows that open, a line each, for the rest of what defines it (what the
//    AI reads and answers) and then More options: when it runs, its limits.
//    Closed, each says at its end what is set there; one that waits for its
//    builder starts open, and one that holds a field that doesn't read opens
//    by itself, so a problem never hides.
//
// Each change saves by itself, as its field is left, on Enter, as a choice
// is made or as the panel closes; one that didn't go through stays typed
// and says so (autosave.tsx). A value keeps its form: words stay words, an expression an expression, JSON JSON.

/** How far the end of a panel's body fades while there is more under it. */
const BODY_FADE = space["8"];

/** A trigger's form in it, whose buttons stay at its foot (trigger-add.tsx). */
const HAS_FOOT = ":has([data-slot='trigger-foot'])";

const styles = stylex.create({
  // No taller than what it holds, and scrolling past the room it has. Its
  // corner is a block's on the canvas; what stands in it takes that less the
  // room between them, so the two run round one middle.
  frame: {
    "--damsko-radius-xl": radius["2xl"],
    "--damsko-side-panel-pad": space["3"],
    "--damsko-side-panel-gap": space["4"],
    height: "auto",
    maxHeight: "100%",
  },
  // What scrolls, with room inside its edges for a ring round what has focus.
  // More under its end fades out there (`useScrollEdges`), as no scrollbar shows:
  // not where a form's buttons stay there, which part themselves from it.
  body: {
    "--damsko-radius-xl": `calc(${radius["2xl"]} - ${space["3"]})`,
    minWidth: 0,
    flexShrink: 1,
    minHeight: 0,
    overflowX: "hidden",
    overflowY: "auto",
    scrollPaddingBlockStart: space["2"],
    scrollPaddingBlockEnd: {
      default: BODY_FADE,
      // Clear of the buttons and the room round them.
      [HAS_FOOT]: `calc(${size.controlDefault} + ${space["10"]})`,
    },
    maskImage: {
      default: null,
      ":is([data-under-end])": {
        default: `linear-gradient(to bottom, black calc(100% - ${BODY_FADE}), transparent)`,
        [media.forcedColors]: "none",
      },
      [HAS_FOOT]: "none",
    },
  },
  content: {
    display: "grid",
    gap: space.sidePanelGap,
    minWidth: 0,
    alignContent: "start",
    paddingBlockStart: space["2"],
    paddingBlockEnd: space.sidePanelPad,
    paddingInline: space.sidePanelPad,
  },
  // Its head over what scrolls, never in it: a field that takes focus is
  // brought into the room under it, and nothing passes behind it. A line
  // parts the two once something has scrolled up to it, as at a form's foot.
  parts: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 1,
    minWidth: 0,
    minHeight: 0,
  },
  top: {
    flexShrink: 0,
    paddingBlockStart: space.sidePanelPad,
    paddingBlockEnd: space["2"],
    paddingInline: space.sidePanelPad,
    boxShadow: {
      default: null,
      ":has(+ [data-under-start])": `inset 0 calc(-1 * ${size.hairline}) ${colors.border}`,
    },
  },
  head: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    minWidth: 0,
  },
  // What it is called over what kind of thing it is, beside its mark.
  called: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    flexGrow: 1,
    minWidth: 0,
    minHeight: size.avatarSm,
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
    fontSize: font.textBase,
    lineHeight: font.textBaseTightLine,
    fontWeight: font.weightMedium,
    overflowWrap: "anywhere",
  },
  // The hover of a row that opens, round as its buttons are.
  rowTrigger: { "--damsko-radius-lg": radius.full, minWidth: 0 },
  // Fields with room between them.
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
  },
  foot: { display: "flex", justifyContent: "flex-end", gap: space["2"] },
  stack: { display: "flex", flexDirection: "column", gap: space["3"] },
  section: { display: "flex", flexDirection: "column", gap: space["2"] },
  // A field's name with what adds to it at the end, as words with data have
  // it; under it where one line hasn't the room.
  sectionHead: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: space["4"],
    rowGap: space["1"],
  },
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
  name: { minWidth: 0, overflowWrap: "anywhere" },
  // The rows that open: one quiet list, set off from what decides the step
  // by a single hairline.
  rows: { display: "flex", flexDirection: "column", minWidth: 0 },
  later: {
    paddingBlockStart: space["2"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  row: { paddingBlock: `calc(${space["1"]} / 2)` },
  // Its trigger: its name at the start, what is set at its end.
  rowHead: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
    minWidth: 0,
  },
  // Its name whole; what is set gives way.
  rowName: { flexShrink: 0, maxWidth: "70%" },
  rowSummary: { minWidth: 0, flexShrink: 1, marginInlineEnd: space["1"] },
  rowBody: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    paddingBlockStart: space["2"],
    paddingBlockEnd: space["3"],
  },
});

/** The workflow's document, as a record: empty while its text doesn't read. */
const documentOf = (source: string): Record<string, unknown> =>
  recordOf(jsonOf(source)?.value) ?? {};

/** An unchecked draft can name a property inherited from Object. */
const ownKind = <T,>(kinds: Record<string, T>, kind: string): T | undefined =>
  Object.hasOwn(kinds, kind) ? kinds[kind] : undefined;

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

/** A row of what a value holds: a field's name and its kind. */
interface ShapeRow {
  name: string;
  kind: string;
}

/** One part of a panel, in its order: facts, a field, what comes back, or a quiet note. */
type Part =
  | { part: "facts"; id: string; items: KeyValueItem[] }
  | { part: "field"; field: FieldOf }
  | { part: "shape"; id: string; label: string; rows: ShapeRow[]; fold: string }
  /** What an answer changes, while no branch settles it. */
  | { part: "answer"; id: string }
  /** Where each answer goes, once a branch does: a row that opens. */
  | { part: "ways"; id: string }
  /** What runs after a branch whichever way it goes. */
  | { part: "after"; id: string }
  /** Which Soul it asks. */
  | { part: "soul"; id: string }
  /** What it can't do without and isn't given yet, by name. */
  | { part: "missing"; id: string; labels: string[] };

/** A kind's panel: what it is decided by, the rest of what defines it, each in a row that opens, and what More options holds before what every step has. */
interface KindParts {
  essentials: Part[];
  folds?: Part[];
  more: Part[];
}

const fieldPart = (field: FieldOf): Part => ({ part: "field", field });

/** A few names in one line: the first and how many more past two, nothing for none. */
const shortList = (labels: readonly string[]): string => {
  const [first = "", ...others] = labels;
  const count = others.length;
  return count < 2
    ? formatList([...labels])
    : plural(count, {
        one: `${first} and # more`,
        other: `${first} and # more`,
      });
};

/** The names of what a value holds, as its closed row and the End say them. */
const namesIn = (names: readonly string[]): string =>
  shortList(names.map(humanized));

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

/** Writes `key` as a duration, or why it isn't one (`invalid`); with "remove", none when it is empty. */
const durationWrite =
  (key: string, empty: "remove" | "keep", invalid: string) =>
  (text: string, step: StepRecord): Written => {
    if (durationParts(text).count === "" && empty === "remove") {
      return { fields: step[key] === undefined ? {} : { [key]: undefined } };
    }
    return isDuration(text) ? { fields: { [key]: text } } : { invalid };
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

/** How often a failed try is made again, in words: `attempts` counts the first. */
const retryWords = (count: number): string =>
  plural(count, { one: "Once more", other: "Up to # more times" });

/** Writes one part of a raise step's error. */
const errorPart =
  (part: "code" | "message") =>
  (text: string, step: StepRecord): Written => ({
    fields: { error: merged(step.error, { [part]: text.trim() }) },
  });

/** What a call step acts in and what it does there, in one line under its title; nothing for any other step. */
const useCallWords = (): ((
  step: StepRecord,
  app: StepApp | undefined
) => string) => {
  const { t } = useLingui();
  const soulLine = useSoulLine();
  return (step, app) => {
    if (step.type !== "call") {
      return "";
    }
    if (step.teammate !== undefined) {
      return soulLine(app?.name);
    }
    let name = app?.name ?? humanized(textOf(step.connection ?? step.app));
    if (step.brain !== undefined) {
      name = t`Brain`;
    } else if (step.files !== undefined) {
      name = t`This run's files`;
    }
    // A search of the Brain is known by the question it asks.
    const searches = step.brain !== undefined && step.action === "recall";
    const does = searches
      ? ""
      : humanized(textOf(step.action ?? step.function));
    return [name, does].filter((each) => each !== "").join(" · ");
  };
};

/** What a panel is of: a step, a choice between named paths as a whole, or one of its paths, the first of which is the choice's own step. */
type PanelOf = "step" | "choice" | "firstPath" | "laterPath";

const panelOfStep = (
  step: StepRecord,
  document: Record<string, unknown>,
  open: string
): PanelOf => {
  if (step.type !== "if" || typeof step.case !== "string") {
    return "step";
  }
  if (isLaterRule(document, step.id)) {
    return "laterPath";
  }
  return open === step.id ? "choice" : "firstPath";
};

/** Whether a panel is one path's alone. */
const isOfPath = (of: PanelOf): boolean =>
  of === "firstPath" || of === "laterPath";

/** The kind under a step's name in its panel: none where that is its name, nor under a path of a choice. */
const kindUnder = (
  of: PanelOf,
  called: string,
  kind: string | undefined
): string | undefined => (isOfPath(of) || kind === called ? undefined : kind);

/** What a panel calls a step's title, its own rule and its actions: those of a whole choice say so, beside its paths'. */
const usePanelWords = (): ((
  of: PanelOf
) => Record<"title" | "guard" | "duplicate" | "remove", string>) => {
  const { t } = useLingui();
  return (of) => {
    if (of === "step") {
      return {
        title: t`Title`,
        guard: t`Runs only when`,
        duplicate: t`Duplicate`,
        remove: t`Delete`,
      };
    }
    const whole = {
      title: t`Title of this choice`,
      guard: t`Runs this choice only when`,
      duplicate: t`Duplicate the whole choice`,
      remove: t`Delete the whole choice`,
    };
    return of === "choice"
      ? whole
      : {
          ...whole,
          title: t`Name of this path`,
          remove: t`Delete this path`,
        };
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

/** A JSON field as its look shows it: `empty` is written for none. */
const jsonField = (
  key: string,
  empty: unknown,
  invalid: string
): Pick<FieldOf, "read" | "write"> => ({
  read: (step) => jsonText(step[key]),
  write: (text) => {
    if (text.trim() === "") {
      return { fields: { [key]: empty } };
    }
    const parsed = jsonOf(text);
    return parsed === undefined
      ? { invalid }
      : { fields: { [key]: parsed.value } };
  },
});

/** Words with data among them, kept as the format has them. */
const wordsField = (
  key: string,
  data: readonly ShownData[]
): Pick<FieldOf, "look" | "read" | "write"> => {
  const shown = (step: StepRecord): boolean =>
    wordsOf(step[key], data) !== undefined;
  return {
    look: "words",
    read: (step) => wordsOf(step[key], data) ?? textOf(step[key]),
    write: (text, step) => ({
      fields: {
        [key]: shown(step)
          ? valueOfWords(text, data, step[key])
          : { $expr: text },
      },
    }),
  };
};

/** A time a step takes, as how many and of what. */
const duration = (
  key: string,
  label: string,
  empty: "remove" | "keep",
  invalid: string,
  description?: string
): FieldOf => ({
  key,
  label,
  description,
  look: "duration",
  read: read(key),
  write: durationWrite(key, empty, invalid),
});

/** Words, or their formula where they hold more than words and data. */
const formulaOrWords = (
  step: StepRecord,
  key: string,
  data: readonly ShownData[],
  rest: Pick<FieldOf, "label"> & Partial<FieldOf>
): FieldOf => ({
  key,
  // Put among words that have its name as text already, data goes by another.
  data: namedApart(data, step[key]),
  ...rest,
  ...wordsField(key, data),
  ...(wordsOf(step[key], data) === undefined
    ? { look: "formula" as const }
    : {}),
});

/** The words of `name` among what a call is given (`args`), as `formulaOrWords` has a step's own. */
const argOf = (
  step: StepRecord,
  name: string,
  data: readonly ShownData[],
  {
    empty = "keep",
    ...rest
  }: Pick<FieldOf, "label"> &
    Omit<Partial<FieldOf>, "empty"> & {
      /** Left blank, whether it is still given. */
      empty?: "remove" | "keep";
    }
): FieldOf => {
  const heldBy = ({ args }: StepRecord) => ({ [name]: recordOf(args)?.[name] });
  const field = formulaOrWords(heldBy(step), name, data, rest);
  return {
    ...field,
    key: `args.${name}`,
    read: (each) => field.read(heldBy(each)),
    write: (text, each) => {
      const written =
        text.trim() === "" && empty === "remove"
          ? { fields: { [name]: undefined } }
          : field.write(text, heldBy(each));
      return "invalid" in written
        ? written
        : { fields: { args: merged(each.args, written.fields) } };
    },
  };
};

/** Writes one part of how a failed try is made again. */
const retryPart =
  (part: string) =>
  (text: string, each: StepRecord): Written => ({
    fields: {
      catch: merged(each.catch, {
        retry: merged(recordOf(each.catch)?.retry, { [part]: text }),
      }),
    },
  });

/** The fields that show as text, by key, and what the head's menu offers to show so. */
const useWritten = () => {
  const { t } = useLingui();
  const [keys, setKeys] = useState<ReadonlySet<string>>(new Set());
  const show = (key: string, written: boolean) => {
    setKeys((before) => {
      const next = new Set(before);
      if (written) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  };
  const items = (fields: readonly FieldOf[]): DropdownMenuMoreItem[] =>
    fields
      .filter((field) => hasText(field) && !keys.has(field.key))
      .map(({ key, label }) => ({
        label: t`Edit “${label}” as a formula`,
        icon: CodeIcon,
        onSelect: () => {
          show(key, true);
        },
      }));
  return { keys, show, items };
};

/** `value` as JSON, its keys in one order, as core keeps a draft. */
const sortedJson = (value: unknown): string =>
  canonicalJson(z.json().parse(jsonOf(JSON.stringify(value))?.value));

/** Whether two values of a draft are the same, whatever the order of their keys. */
const sameValue = (one: unknown, other: unknown): boolean =>
  one === undefined || other === undefined
    ? one === other
    : sortedJson(one) === sortedJson(other);

/** The values `typed` holds where `now` holds others, its details one by one: itself where they aren't the same details. */
const changesIn = (now: unknown, typed: unknown): unknown[] => {
  if (sameValue(now, typed)) {
    return [];
  }
  if (!isDetails(now) || !isDetails(typed)) {
    return [typed];
  }
  const keys = Object.keys(typed);
  return keys.length === Object.keys(now).length &&
    keys.every((key) => Object.hasOwn(now, key))
    ? keys.flatMap((key) => changesIn(now[key], typed[key]))
    : [typed];
};

/** The same of two rules' texts: what each compares with, none (null) where more of it differs. */
const ruleChangesIn = (
  now: string,
  typed: string,
  data: readonly ShownData[]
): unknown[] => {
  const was = conditionIn(now, data);
  const is = conditionIn(typed, data);
  if (
    was === undefined ||
    is === undefined ||
    was.join !== is.join ||
    was.rules.length !== is.rules.length
  ) {
    return [];
  }
  return is.rules.flatMap(({ source, read: mine }, index) => {
    const before = was.rules[index];
    if (before?.source === source) {
      return [];
    }
    const same =
      mine?.op === before?.read?.op &&
      mine?.item.expression === before?.read?.item.expression;
    return [same ? (mine?.value ?? null) : null];
  });
};

/**
 * What `typed` says in `field` in place of `now`, what it holds, as its
 * control would show it: none unless that is all words, or one text, number
 * or time, as anything less than all that differs would mislead.
 */
const typedInstead = (
  { look, data: own }: FieldOf,
  now: string,
  typed: string,
  data: readonly ShownData[],
  locale: string
): string | undefined => {
  if (look === "duration" || look === "wait") {
    const time =
      look === "wait" ? textOf(recordOf(valueIn(typed))?.for) : typed;
    const { count, unit } = durationParts(time);
    return isDuration(time)
      ? new Intl.NumberFormat(locale, {
          style: "unit",
          unit,
          unitDisplay: "long",
        }).format(Number(count))
      : undefined;
  }
  let changes: unknown[] = [];
  if (look === "words") {
    changes = [typed];
  } else if (look === "value" || look === "action" || look === "ending") {
    changes = changesIn(valueIn(now), valueIn(typed));
  } else if (look === "rules") {
    changes = ruleChangesIn(now, typed, own ?? data);
  }
  const [one] = changes;
  const words =
    typeof one === "number"
      ? numberText(one, locale)
      : (unfinishedIn(one) ?? wordsOf(one, data));
  return changes.length !== 1 || words?.trim() === "" ? undefined : words;
};

/** The error labels the steps of `document` stop with, each with what it says. */
const raisedIn = (value: unknown): { code: string; message: string }[] => {
  if (Array.isArray(value)) {
    return value.flatMap(raisedIn);
  }
  if (!isRecord(value)) {
    return [];
  }
  const error = value.type === "raise" ? recordOf(value.error) : undefined;
  return typeof error?.code === "string"
    ? [{ code: error.code, message: textOf(error.message) }]
    : Object.values(value).flatMap(raisedIn);
};

/** The names later steps read a step's result by: those its AI answers in, or it prepares. */
const givenNames = ({ returns, value }: StepRecord): string[] =>
  outputRowsOf(returns)?.map(({ name }) => name) ?? preparedNames(value) ?? [];

/** What a panel's fields are made from, besides the step. */
interface KindContext {
  of: PanelOf;
  data: readonly ShownData[];
  /** What a loop's own rule reads for each item. */
  inside: readonly ShownData[];
  document: Record<string, unknown>;
}

/** The fields each kind of step has: what defines it, and what More options holds. */
const useKindParts = (): ((
  step: StepRecord,
  context: KindContext
) => KindParts) => {
  const { t } = useLingui();
  const kindOf = useKindWords();
  const rowWords = useRowWords();
  const badJson = t`This isn't valid JSON.`;
  const badTime = t`Write a whole number above 0, such as 3.`;
  const timeout = duration(
    "timeout",
    t`Gives up after`,
    "remove",
    badTime,
    t`Leave it empty for the usual limit.`
  );
  /** What an Ask AI step answers in: its fields to edit, or the shape it gives where it isn't fields. */
  const outputs = (step: StepRecord): Part => {
    const answers = outputRowsOf(step.returns);
    if (answers === undefined) {
      const shape = shapeOf(step.returns, kindOf);
      return {
        part: "shape",
        id: "returns",
        label: t`What it answers`,
        rows: shape,
        fold: formatList(
          shape.map(({ name, kind }) => (name === "" ? kind : humanized(name)))
        ),
      };
    }
    return fieldPart({
      key: "returns",
      label: t`What it answers`,
      fold: namesIn(answers.map(({ name }) => name)),
      opens: answers.length === 0,
      look: "fields",
      read: (each) => outputText(outputRowsOf(each.returns) ?? []),
      write: (text, each) => {
        const made = fieldsOfRows(outputRowsIn(text) ?? []);
        if ("problem" in made) {
          return { invalid: rowWords(made.problem) };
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
    });
  };
  /** What a step is given, as its closed row says it: each by its name, or where it comes from as a whole. */
  const givenIn = (input: unknown, data: readonly ShownData[]): string => {
    const formula = expressionOf(input);
    return formula === undefined
      ? namesIn(Object.keys(isDetails(input) ? input : {}))
      : (dataOf(data, formula)?.label ?? t`Worked out by a formula`);
  };
  const generate = (step: StepRecord, { data }: KindContext): KindParts => {
    const reads =
      step.input !== undefined &&
      !(isDetails(step.input) && Object.keys(step.input).length === 0);
    return {
      essentials: [
        fieldPart(
          formulaOrWords(step, "instructions", data, {
            label: t`Instructions`,
            example: t`Such as: read the message and write a short, friendly reply.`,
            rows: 2,
            // What the AI reads stays apart from what it is told: a pick is
            // kept with what it is given, and named here.
            keeps:
              typeof step.instructions === "string" &&
              (step.input === undefined || isDetails(step.input)),
          })
        ),
      ],
      folds: [
        fieldPart({
          key: "input",
          label: t`What it reads`,
          fold: reads ? givenIn(step.input, data) : t`Nothing yet`,
          // With nothing to read it knows only what it is told: there is
          // something to choose, unless what it is told holds data already.
          opens:
            !reads &&
            data.length > 0 &&
            expressionOf(step.instructions) === undefined,
          look: "value",
          add: t`Add information`,
          empty:
            data.length === 0
              ? t`It has nothing to read yet. Add information to the trigger, or a step before this one.`
              : t`Add what it should work on, such as the message that came in.`,
          ...jsonField("input", {}, badJson),
        }),
        outputs(step),
      ],
      more: [fieldPart(timeout)],
    };
  };
  /** A search of the Brain: the question, and the rest it is given in More options. */
  const recall = (step: StepRecord, { data }: KindContext): KindParts => ({
    essentials: [
      fieldPart(
        argOf(step, "question", data, {
          label: t`What to look for`,
          description: t`Asks what everyone in the company may read, in plain words.`,
          blank: t`Add what to look for. Without a question, this step searches for nothing.`,
        })
      ),
    ],
    more: [
      fieldPart({
        key: "args",
        label: t`Everything it's given`,
        look: "value",
        ...jsonField("args", undefined, badJson),
      }),
      fieldPart(timeout),
    ],
  });
  /** A draft of a Soul's: who writes, to whom, about what and what to say. */
  const draft = (step: StepRecord, { data }: KindContext): KindParts => {
    const given = [
      {
        name: "to",
        label: t({ message: "To", context: "an email's field" }),
        rows: 1,
      },
      {
        name: "subject",
        label: t({ message: "Subject", context: "an email's field" }),
        rows: 1,
      },
      { name: "task", label: t`What to write`, rows: 2 },
    ];
    const args = recordOf(step.args);
    /** What is wrong with `to`: an address written out that is none. */
    const wrongIn = (to: unknown): string | undefined =>
      typeof to === "string" && !isAddress(to)
        ? t`This email address isn’t complete yet.`
        : undefined;
    /** `field`, which refuses such an address, and says so of a saved one. */
    const addressed = (field: FieldOf): FieldOf => ({
      ...field,
      wrong: wrongIn(args?.to),
      write: (text, each) => {
        const written = field.write(text.trim(), each);
        const invalid =
          "invalid" in written
            ? undefined
            : wrongIn(recordOf(written.fields.args)?.to);
        return invalid === undefined ? written : { invalid };
      },
    });
    return {
      essentials: [
        { part: "soul", id: "soul" },
        ...given.map(({ name, label, rows }) => {
          const field = argOf(step, name, data, {
            label,
            rows,
            empty: "remove",
          });
          return fieldPart(name === "to" ? addressed(field) : field);
        }),
        {
          part: "missing",
          id: "missing",
          labels: given
            .filter(({ name }) => {
              const value = args?.[name];
              return (
                value === undefined ||
                (name === "to" && wrongIn(value) !== undefined)
              );
            })
            .map(({ label }) => label),
        },
      ],
      more: [fieldPart(timeout)],
    };
  };
  const call = (step: StepRecord, context: KindContext): KindParts => {
    // Worked out as a whole by a formula, what it's given has no words of
    // its own to write: it shows as the value it is.
    if (step.args === undefined || isDetails(step.args)) {
      if (step.brain !== undefined && step.action === "recall") {
        return recall(step, context);
      }
      if (step.teammate !== undefined) {
        return draft(step, context);
      }
    }
    const facts: KeyValueItem[] = [];
    if (typeof step.into === "string") {
      facts.push({
        id: "into",
        label: t`Keeps the file in`,
        value: humanized(step.into),
      });
    }
    if (typeof step.from === "string") {
      facts.push({
        id: "from",
        label: t`Attaches files from`,
        value: humanized(step.from),
      });
    }
    return {
      essentials: [
        ...(facts.length === 0
          ? []
          : [{ part: "facts" as const, id: "call", items: facts }]),
        ...(step.teammate === undefined
          ? []
          : [{ part: "soul" as const, id: "soul" }]),
        fieldPart({
          key: "args",
          label: t`What it's given`,
          // What the Brain or a Soul takes is Grasp's own; any other says what it asks for.
          ...(step.brain === undefined && step.teammate === undefined
            ? { look: "action", call: callOf(step, context.document) }
            : { look: "value", empty: t`Nothing yet.` }),
          ...jsonField("args", undefined, badJson),
        }),
      ],
      more: [fieldPart(timeout)],
    };
  };
  const decide = (step: StepRecord, { data }: KindContext): KindParts => ({
    essentials: [
      fieldPart({
        key: "recipients",
        label: t`Who decides`,
        look: "people",
        ...jsonField("recipients", [], badJson),
      }),
      fieldPart(
        formulaOrWords(step, "prompt", data, { label: t`Question`, rows: 1 })
      ),
      // Right under what they're asked: what their answer changes.
      { part: "answer", id: "answer" },
    ],
    folds: [
      { part: "ways", id: "ways" },
      fieldPart({
        key: "input",
        label: t`Details they see`,
        fold: givenIn(step.input, data) || t`Only the question`,
        look: "value",
        empty: t`Only the question so far.`,
        ...jsonField("input", {}, badJson),
      }),
    ],
    more: [
      fieldPart(
        duration(
          "timeout",
          t`Waits for an answer for`,
          "remove",
          badTime,
          t`Leave it empty to wait until someone answers.`
        )
      ),
    ],
  });
  // A later path's rule is asked only of a run no path before it took.
  const pathRule = (of: PanelOf): string =>
    of === "laterPath"
      ? t`If no earlier path matches`
      : t`Takes this path when`;
  /** What comes of no rule: a new path is taken by no run till it has one. */
  const withoutRule = (step: StepRecord): string => {
    if (step.case === undefined) {
      return t`No rule yet, so every run goes to Yes.`;
    }
    return textOf(step.condition) === "false"
      ? t`No rule yet, so no run takes this path.`
      : t`No rule yet, so every run that gets here takes this path.`;
  };
  const branch = (step: StepRecord, { of }: KindContext): KindParts => ({
    essentials: [
      fieldPart({
        key: "condition",
        label: step.case === undefined ? t`Goes to Yes when` : pathRule(of),
        look: "rules",
        always: withoutRule(step),
        read: (each) => {
          const text = textOf(each.condition);
          return text === "true" ||
            (each.case !== undefined && text === "false")
            ? ""
            : text;
        },
        // A path left with no rule takes no run from those after it.
        write: (text, each) => {
          const none = each.case === undefined ? "true" : "false";
          return {
            fields: { condition: { $expr: text.trim() === "" ? none : text } },
          };
        },
      }),
      // Only while its Yes is empty: past that, what follows is for both.
      ...(step.case === undefined &&
      Array.isArray(step.then) &&
      step.then.length === 0
        ? [{ part: "after" as const, id: "after" }]
        : []),
    ],
    more: [],
  });
  const loop = (_step: StepRecord, { inside }: KindContext): KindParts => ({
    essentials: [
      fieldPart({
        key: "items",
        label: t`Goes through`,
        description: t`The steps inside run once for each item, one after another.`,
        look: "list",
        read: read("items"),
        write: expression("items"),
      }),
    ],
    more: [
      fieldPart({
        key: "while",
        label: t`Goes on only while`,
        look: "rules",
        always: t`Goes through every item.`,
        data: inside,
        read: read("while"),
        write: expression("while", "remove"),
      }),
    ],
  });
  const wait = (): KindParts => ({
    essentials: [
      fieldPart({
        key: "wait",
        label: t`Waits for`,
        look: "wait",
        read: (step) =>
          jsonText(
            step.until === undefined ? { for: step.for } : { until: step.until }
          ),
        write: (text) => {
          const value = recordOf(valueIn(text));
          if (value?.until === undefined) {
            return isDuration(textOf(value?.for))
              ? { fields: { for: value?.for, until: undefined } }
              : { invalid: badTime };
          }
          return textOf(value.until).trim() === ""
            ? { invalid: t`Choose a date` }
            : { fields: { for: undefined, until: value.until } };
        },
      }),
    ],
    more: [],
  });
  const event = (step: StepRecord, { document }: KindContext): KindParts => {
    const { events } = awaitedOf(step);
    const reply = replyAliases(document).includes(events);
    return {
      essentials: [
        fieldPart({
          key: "eventType",
          label: t`Goes on when`,
          look: "event",
          step: String(step.id),
          read: (each) => jsonText(awaitedOf(each)),
          write: (text, each) => {
            const next = recordOf(valueIn(text));
            const types = Array.isArray(next?.types) ? next.types : [];
            const alias = textOf(next?.events);
            return {
              fields: {
                events: alias,
                eventType: types.length === 1 ? types[0] : types,
                // Another source's event has none of the details named for this one's.
                ...(alias === awaitedOf(each).events
                  ? {}
                  : { match: undefined }),
              },
            };
          },
        }),
        // A reply is this run's already: only an outside event says whose it is.
        ...(reply && step.match === undefined
          ? []
          : [
              fieldPart({
                key: "match",
                label: t`Only the event whose`,
                look: "match",
                ...jsonField("match", undefined, badJson),
              }),
            ]),
        fieldPart(duration("timeout", t`Stops waiting after`, "keep", badTime)),
      ],
      more: [],
    };
  };
  /** How often a failed try is made again: none, else how many times, how long between and how that grows. */
  const retries = (step: StepRecord): FieldOf[] => {
    const retry = recordOf(recordOf(step.catch)?.retry);
    const attempts: FieldOf = {
      key: "catch.retry.attempts",
      label: t`If a step fails`,
      look: "select",
      // The format counts the first try among them.
      options: [
        { value: "", label: t`Don't try again` },
        ...(retry?.attempts === 1
          ? [{ value: "1", label: t`Try only once` }]
          : []),
        ...[2, 3, 4, 5].map((count) => ({
          value: String(count),
          label: retryWords(count - 1),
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
    return [
      attempts,
      {
        key: "catch.retry.delay",
        label: t`Waits between tries`,
        look: "duration",
        read: (each) => textOf(recordOf(recordOf(each.catch)?.retry)?.delay),
        write: (text, each) =>
          isDuration(text)
            ? retryPart("delay")(text, each)
            : { invalid: badTime },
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
  const attempt = (step: StepRecord, { document }: KindContext): KindParts => {
    const [attempts, ...pacing] = retries(step);
    const held = textOf(recordOf(step.catch)?.code);
    // The failures the draft knows by name: those its own steps stop with,
    // and an app asking to be asked less.
    const named = new Map([
      ["connect.rate_limited", t`Only when an app is too busy`],
      ...raisedIn(document.steps).map(({ code, message }) => {
        const said = message === "" ? humanized(code) : message;
        return [code, t`Only “${said}”`] as const;
      }),
    ]);
    if (held !== "" && !named.has(held)) {
      const said = humanized(held);
      named.set(held, t`Only “${said}”`);
    }
    return {
      essentials: [
        ...(attempts === undefined ? [] : [fieldPart(attempts)]),
        fieldPart({
          key: "catch.code",
          label: t`Then takes the other path`,
          look: "select",
          options: [
            { value: "", label: t`Whatever went wrong` },
            ...[...named].map(([value, label]) => ({ value, label })),
          ],
          read: readIn("catch", "code"),
          write: (text, each) => ({
            fields: {
              catch: merged(each.catch, {
                code: text === "" ? undefined : text,
              }),
            },
          }),
        }),
      ],
      more: pacing.map(fieldPart),
    };
  };
  const stop = (): KindParts => ({
    essentials: [
      fieldPart({
        key: "error.message",
        label: t`Why it stops`,
        description: t`The run fails here and says this. Inside a Try step, its other path takes over.`,
        look: "words",
        data: [],
        read: readIn("error", "message"),
        write: (text, each) =>
          text.trim() === ""
            ? { invalid: t`Say why the run stops.` }
            : errorPart("message")(text, each),
      }),
    ],
    more: [
      fieldPart({
        key: "error.code",
        label: t`Error label`,
        description: t`For Apps and steps that react to this stop. Two or more dotted lower-case words, like invoice.rejected.`,
        look: "words",
        data: [],
        read: readIn("error", "code"),
        write: (text, each) =>
          isAppErrorCode(text.trim())
            ? errorPart("code")(text, each)
            : {
                invalid: t`Two or more dotted lower-case words, like invoice.rejected.`,
              },
      }),
    ],
  });
  /** What a step prepares: details later steps read by name, each picked, typed or worked out. */
  const prepare = (): KindParts => ({
    essentials: [
      fieldPart({
        key: "value",
        label: t`What later steps can use`,
        look: "value",
        worksOut: true,
        add: t`Add a value`,
        empty: t`Add a calculation, text or anything else a later step needs.`,
        ...jsonField("value", {}, badJson),
      }),
    ],
    more: [],
  });
  const finish = (): KindParts => ({
    essentials: [
      fieldPart({
        key: "result",
        label: t`What it gives back`,
        look: "ending",
        ...jsonField("result", undefined, badJson),
      }),
    ],
    more: [],
  });
  return (step, context) => {
    const builders: Record<
      string,
      (step: StepRecord, context: KindContext) => KindParts
    > = {
      generate,
      call,
      decide,
      if: branch,
      forEach: loop,
      wait,
      waitForEvent: event,
      try: attempt,
      raise: stop,
      end: finish,
      value: prepare,
    };
    return (
      ownKind(builders, textOf(step.type))?.(step, context) ?? {
        essentials: [],
        more: [],
      }
    );
  };
};

/** What More options says is set, at its end: nothing where all is as usual, but how long a person has to answer. */
const useMoreSummary = (): ((step: StepRecord) => string) => {
  const { t } = useLingui();
  const timeOf = useDurationWords();
  return (step) => {
    const set: string[] = [];
    const type = textOf(step.type);
    const time = timeOf(textOf(step.timeout));
    if (type === "decide") {
      // Said for none too: without one, a run may wait for ever.
      set.push(time === "" ? t`No time limit` : t`Waits up to ${time}`);
    } else if (time !== "" && ["generate", "call"].includes(type)) {
      // A wait's own time is up front.
      set.push(t`Gives up after ${time}`);
    }
    if (step.if !== undefined) {
      set.push(t`Not always run`);
    }
    return set.join(" · ");
  };
};

/**
 * What a step is, as core drew it: what it does, when it runs, what its
 * ways hold. The same for anyone who reads the workflow.
 */
export const StepFacts = ({ task }: { task: DiagramTask }) => {
  const { t } = useLingui();
  const lineOf = useStepLine();
  const wayOf = useWayWords();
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
      label: wayOf(task, scope),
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

/** That a step never runs, and why, where what comes before it always stops the run. */
const NeverRuns = ({
  step,
  document,
}: {
  step: StepRecord;
  document: Record<string, unknown>;
}) => {
  const { t } = useLingui();
  const by = neverRuns(document).get(String(step.id));
  if (by === undefined) {
    return null;
  }
  const stop = recordName(by);
  return (
    <Alert variant="warning">
      <AlertTitle>{t`This step never runs`}</AlertTitle>
      <AlertDescription>
        {t`“${stop}” comes before it and always ends the run. Move this step above it, or delete the one you don't need.`}
      </AlertDescription>
    </Alert>
  );
};

/** How a choice goes by its paths. */
const pathOrder = msg`Paths are checked from top to bottom. A run takes the first one that matches, or Otherwise if none does.`;

/** That no run takes a path, as its row says too (`covered`), and what decides that. */
const Covered = ({ covered }: { covered: string | undefined }) => {
  const { i18n } = useLingui();
  return covered === undefined ? null : (
    <Alert variant="warning">
      <AlertTitle>{covered}</AlertTitle>
      <AlertDescription>{i18n._(pathOrder)}</AlertDescription>
    </Alert>
  );
};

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
  /** None where its title says as much. */
  label: string | undefined;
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
    end: t({
      message: "Finish",
      context: "a workflow step that ends it successfully",
    }),
    value: t({ message: "Prepare data", context: "a workflow step" }),
  };
  return (task, app) => ({
    icon: kindIconOf(task),
    label:
      app === undefined ? (ownKind(words, task.kind) ?? task.kind) : app.name,
    app,
    tone: toneOf(task, app),
  });
};

/**
 * A panel's head: its mark, its title over what kind of thing it is,
 * quietly, and its actions (a menu) and Close at the end.
 */
export const PanelHead = ({
  kind,
  title,
  actions,
  extra,
  onClose,
}: {
  kind: PanelKind;
  /** Its title (`PanelTitle`), over its kind; none where it stands under the head. */
  title?: ReactNode;
  /** What its menu offers: none for a panel that is only read. */
  actions?: readonly DropdownMenuMoreItem[];
  /** Before the actions: a state, as a badge. */
  extra?: ReactNode;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.head)}>
      <Mark app={kind.app} icon={kind.icon} tone={kind.tone} />
      <div {...stylex.props(styles.called)}>
        {title}
        {kind.label === undefined ? null : (
          <Text as="span" color="muted" size="sm" truncate>
            {kind.label}
          </Text>
        )}
      </div>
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

/** A panel's title: renamed where it stands, unless it is only read. */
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

/** How long a row is followed as it opens: past its opening, which is over within it. */
const OPENING_MS = 300;

/**
 * Keeps all of `row` in view in its panel as it opens, its name first where
 * it has more than the panel shows. Only the panel's own body scrolls, never
 * the canvas or the page, only as far as it takes and only as either changes
 * its size.
 */
const followOpening = (row: HTMLElement): void => {
  const scroller = row.closest('[data-slot="panel-body"]');
  if (scroller === null) {
    return;
  }
  const sizes = new ResizeObserver(() => {
    const { top, bottom } = row.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    const by = Math.min(bottom - box.bottom, top - box.top);
    if (by > 0) {
      scroller.scrollTop += by;
    }
  });
  sizes.observe(row);
  sizes.observe(scroller);
  setTimeout(() => {
    sizes.disconnect();
  }, OPENING_MS);
};

/**
 * A row of a panel that opens: its name, and what is set in it at its end.
 * Closed as the panel opens, unless it waits for its builder (`opens`) or
 * holds what doesn't read (`flagged`), which it then shows. It opens too as
 * one more of its fields is to be seen (`shows`): asked for as its text, or
 * changed by someone else while it was typed in. Opened by a press, what it
 * holds comes into view; opened any other way, nothing moves.
 */
const PanelRow = ({
  label,
  summary,
  opens = false,
  flagged = false,
  shows = 0,
  children,
}: {
  label: string;
  summary: string;
  opens?: boolean;
  flagged?: boolean;
  shows?: number;
  children: ReactNode;
}) => {
  const row = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(opens || shows > 0);
  const [shown, setShown] = useState(shows);
  if (shows !== shown) {
    setShown(shows);
    if (shows > shown) {
      setOpen(true);
    }
  }
  return (
    <div data-slot="panel-row" ref={row} {...stylex.props(styles.row)}>
      <Collapsible
        onOpenChange={(next) => {
          setOpen(next);
          if (next && row.current !== null) {
            followOpening(row.current);
          }
        }}
        open={open || flagged}
      >
        <CollapsibleTrigger
          style={styles.rowTrigger}
          weight={open || flagged ? "medium" : "normal"}
        >
          <span {...stylex.props(styles.rowHead)}>
            <span {...stylex.props(styles.rowName)}>{label}</span>
            {/* Open, what it holds says it. */}
            {open || flagged ? null : (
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
            )}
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
 * A panel of the canvas, every one built alike: its head, what keeps it
 * from passing, what it is decided by, then its rows that open.
 */
const InspectorFrame = ({
  label,
  head,
  alerts,
  children,
  rows,
}: {
  label: string;
  head: ReactNode;
  alerts?: ReactNode;
  children?: ReactNode;
  rows?: ReactNode;
}) => {
  const edges = useScrollEdges({ axis: "block" });
  return (
    <SidePanel aria-label={label} framed style={styles.frame}>
      <div {...stylex.props(styles.parts)}>
        <div {...stylex.props(styles.top)}>{head}</div>
        <div
          data-slot="panel-body"
          ref={edges}
          {...stylex.props(styles.body, scrollbarHidden)}
        >
          <div {...stylex.props(styles.content)}>
            {alerts}
            {children}
            {rows === undefined ? null : (
              <div {...stylex.props(styles.rows, styles.later)}>{rows}</div>
            )}
          </div>
        </div>
      </div>
    </SidePanel>
  );
};

/** Names, each with what is said of it at its end, a row each. */
const NamedRows = ({
  rows,
}: {
  rows: readonly { name: string; says: string }[];
}) => (
  <ul {...stylex.props(styles.shape)}>
    {rows.map(({ name, says }) => (
      <li key={name} {...stylex.props(styles.shapeRow)}>
        <span {...stylex.props(styles.name)}>{name}</span>
        <Text as="span" color="muted" size="sm">
          {says}
        </Text>
      </li>
    ))}
  </ul>
);

/** What a value holds: a field's name and its kind, a row each. */
const Shape = ({ rows }: { rows: ShapeRow[] }) => {
  const { t } = useLingui();
  return rows.length === 0 ? (
    <Text color="muted" size="sm">
      {t`Nothing yet`}
    </Text>
  ) : (
    <NamedRows
      rows={rows.map(({ name, kind }) => ({
        name: humanized(name),
        says: kind,
      }))}
    />
  );
};

/** What a form's fields share: the step, what is typed, what doesn't read, and what may be read. */
interface FormState {
  step: StepRecord;
  edits: Readonly<Record<string, string>>;
  invalid: Readonly<Record<string, string>>;
  locked: boolean;
  /** What its fields may read where the step stands. */
  data: readonly ShownData[];
  document: Record<string, unknown>;
  workflow: string | undefined;
  onEdit: (key: string, text: string) => void;
  /** Saves at once: a choice, or Enter. */
  onSave: (also?: Readonly<Record<string, string>>) => void;
  /** Saves as a field is left. */
  onLeave: () => void;
  /** Whether steps read its result. */
  isRead: boolean;
  /** Adds a branch on its answer after it, no answer in time told from a refusal where asked (`apart`); none where nothing can. */
  onBranch: ((apart: boolean) => void) | undefined;
  /** Gives no answer in time a way of its own in the branch that is there; none where it has one, or none can come. */
  onPartNoReply: (() => void) | undefined;
  /** The name of the Soul it asks, as it was drawn. */
  soul: string | undefined;
  /** That Soul takes no work now. */
  soulRefused: boolean;
  /** Asks another Soul. */
  onSoul: (soul: Soul) => void;
  /** What follows it whichever way it goes. */
  after: After;
  /** The fields that show as text, by key. */
  written: ReadonlySet<string>;
  onWritten: (key: string, written: boolean) => void;
  /** Whether a field's row opens to show it. */
  isShown: (key: string) => boolean;
  /** Keeps `item` with what the step is given, and names it in `field`. */
  onKeep: (
    field: FieldOf,
    item: ShownData,
    caret: Caret | undefined
  ) => number | undefined;
}

/** What follows a step whichever way it goes, in its panel's words. */
interface After {
  /** The steps right after it that run whatever a result says, by name. */
  names: readonly string[];
  /** Whether steps past the branches and loops it stands in run whatever its result says. */
  goesOn: boolean;
  /** Whether a branch on the result follows already: no second one is offered. */
  branched: boolean;
  /** What reads their results outside them, by name: they stay where they are. */
  readers: readonly string[];
  /** What each answer adds, once a branch on a yes stands right after it: none till then. */
  ways: readonly { name: string; says: string }[];
  /** Whether no answer in time may be told from a refusal in the branch on a yes that follows. */
  partable: boolean;
  /** Puts them under Yes; none where nothing can. */
  onUnderYes: (() => void) | undefined;
}

/** The steps a way of a branch holds: none where it has no list yet. */
const listOf = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

/**
 * What each answer adds: the steps of a branch's way for it, less those
 * past one that ends the run there. What follows the branch for every
 * answer is none of theirs, so a way with nothing of its own says no more
 * than that.
 */
const useWays = (): ((
  step: StepRecord,
  branch: StepRecord | undefined
) => After["ways"]) => {
  const { t } = useLingui();
  const way = (name: string, steps: readonly unknown[]) => {
    const never = neverRuns({ steps });
    const run = steps
      .filter((each) => isRecord(each))
      .filter(({ id }) => !never.has(String(id)));
    return {
      name,
      says: shortList(run.map(recordName)) || t`No extra steps`,
    };
  };
  return (step, branch) => {
    if (branch === undefined) {
      return [];
    }
    const yes = way(
      t({ message: "Approved", context: "a person's answer" }),
      listOf(branch.then)
    );
    const declined = t({ message: "Declined", context: "a person's answer" });
    const no = listOf(branch.else);
    const [first, ...rest] = no;
    const inner = recordOf(first);
    const asks = expressionOf(inner?.condition) ?? "";
    // A branch on no reply first in its No: what follows that is for both.
    const isApart =
      inner?.type === "if" &&
      inner.if === undefined &&
      [".", "?."].some((link) =>
        answerWays.unanswered(String(step.id), link).includes(asks)
      );
    if (isApart) {
      return [
        yes,
        way(declined, [...listOf(inner.else), ...rest]),
        way(t({ message: "No reply", context: "a person's answer" }), [
          ...listOf(inner.then),
          ...rest,
        ]),
      ];
    }
    return [
      yes,
      way(
        step.timeout === undefined
          ? declined
          : t({
              message: "Declined or no reply",
              context: "a person's answer",
            }),
        no
      ),
    ];
  };
};

/** What follows a step that asks for approval, or a branch that always runs, as its panel says it: nothing after any other. */
const useAfter = (): ((
  source: string,
  step: StepRecord,
  onUnderYes: () => void,
  offered: boolean
) => After) => {
  const { t } = useLingui();
  const waysOf = useWays();
  return (source, step, onUnderYes, offered) => {
    const follows =
      step.type === "decide" || (step.type === "if" && step.if === undefined);
    // Known once the format's parser is there, as who reads them is.
    if (!follows || !expressionParserLoaded()) {
      return {
        names: [],
        goesOn: follows,
        branched: false,
        readers: [],
        ways: [],
        partable: false,
        onUnderYes: undefined,
      };
    }
    const { steps, branched, goesOn, into, movable, readers } = followingSteps(
      source,
      String(step.id)
    );
    const records = stepRecordsOf(documentOf(source));
    const titles = new Map(records.map((each) => [each.id, each.title]));
    const loose = steps.filter(({ ruled }) => !ruled);
    return {
      names: loose.map((each) => stepTitle(each.id, each.title)),
      goesOn,
      branched,
      readers: readers.map((reader) => {
        const title = titles.get(reader);
        return reader === workflowResult
          ? t`the workflow's result`
          : stepTitle(reader, typeof title === "string" ? title : undefined);
      }),
      ways: waysOf(
        step,
        into === undefined ? undefined : records.find(({ id }) => id === into)
      ),
      partable:
        step.type === "decide" && mayPartNoReply(source, String(step.id)),
      onUnderYes: offered && movable ? onUnderYes : undefined,
    };
  };
};

/**
 * Adds a branch on an answer. Where there is a time after which none came,
 * its builder says whether that goes with a refusal or a way of its own;
 * else there is nothing to choose, and one press adds it.
 */
const BranchButton = ({
  prominent = false,
  timed,
  locked,
  onBranch,
}: {
  /** It mends what an alert says, in it. */
  prominent?: boolean;
  timed: boolean;
  locked: boolean;
  onBranch: (apart: boolean) => void;
}) => {
  const { t } = useLingui();
  const words = t`Branch on the answer`;
  const press = timed
    ? {}
    : {
        onClick: () => {
          onBranch(false);
        },
      };
  const button = prominent ? (
    <Button
      {...press}
      disabled={locked}
      size="xs"
      type="button"
      variant="outline"
    >
      <Icon icon={SplitIcon} />
      {words}
    </Button>
  ) : (
    <AddButton {...press} disabled={locked} icon={SplitIcon} inline>
      {words}
    </AddButton>
  );
  return timed ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={locked}>
        {button}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" style={popup.compact}>
        <DropdownMenuItem
          onSelect={() => {
            onBranch(false);
          }}
        >
          {t`Approved · Declined or no reply`}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            onBranch(true);
          }}
        >
          {t`Approved · Declined · No reply`}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    button
  );
};

/**
 * What a "no" changes, only where it matters: said in one line where steps
 * run whatever people answer, with the one change that mends it. Those
 * right after it go under Yes, as its builder asks and Undo takes back;
 * where they can't, or only steps past the branch or loop it stands in
 * follow, a branch says what comes of each answer. One there already is no
 * safeguard for what follows it, unless one of its ways ends the run. With
 * nothing after it and nothing reading it, it says that every answer goes on
 * the same way and offers a branch; once one is there, `AnswerWays` says
 * where each answer goes.
 */
const AfterAnswer = ({
  isRead,
  timed,
  after: { names, goesOn, branched, readers: outside, onUnderYes },
  locked,
  onBranch,
}: Pick<FormState, "isRead" | "after" | "locked" | "onBranch"> & {
  /** Whether it waits for an answer no longer than a time. */
  timed: boolean;
}) => {
  const { t } = useLingui();
  if (names.length === 0 && !goesOn) {
    // Something reads the answer: it matters already.
    return isRead || branched || onBranch === undefined ? null : (
      <div {...stylex.props(styles.section)}>
        <div {...stylex.props(styles.sectionHead)}>
          <Text as="div" size="sm" weight="medium">
            {t({ message: "What happens next", context: "a person's answer" })}
          </Text>
          <BranchButton locked={locked} onBranch={onBranch} timed={timed} />
        </div>
        <Text color="muted" size="sm">
          {timed
            ? t`The workflow continues the same way whether it's approved, declined or not answered in time.`
            : t`The workflow continues the same way whether it's approved or declined.`}
        </Text>
      </div>
    );
  }
  const [name = ""] = names;
  const count = names.length;
  const others = formatList([...outside]);
  const branch =
    onBranch !== undefined && !branched ? (
      <BranchButton
        locked={locked}
        onBranch={onBranch}
        prominent
        timed={timed}
      />
    ) : null;
  const action =
    onUnderYes === undefined ? (
      branch
    ) : (
      <Button
        disabled={locked}
        onClick={onUnderYes}
        size="xs"
        type="button"
        variant="outline"
      >
        {t`Run only after a yes`}
      </Button>
    );
  return (
    <Alert appearance="subtle" variant="warning">
      <AlertDescription>
        {count === 0
          ? t`The workflow may continue without a yes.`
          : plural(count, {
              one: `“${name}” may run without a yes.`,
              other: "# later steps may run without a yes.",
            })}
        {outside.length === 0 ? null : (
          <div>{t`Running later steps only after a yes could leave ${others} without data.`}</div>
        )}
      </AlertDescription>
      {action === null ? null : <AlertAction>{action}</AlertAction>}
    </Alert>
  );
};

/** Where each answer goes, a row that opens: settled, so out of the way; and a way of its own for no reply, which goes with a refusal till then. */
const AnswerWays = ({
  ways,
  locked,
  onPartNoReply,
}: Pick<After, "ways"> & Pick<FormState, "locked" | "onPartNoReply">) => {
  const { t } = useLingui();
  const count = ways.length;
  return count === 0 ? null : (
    <PanelRow
      label={t({ message: "What happens next", context: "a person's answer" })}
      summary={plural(count, { one: "# path", other: "# paths" })}
    >
      <div {...stylex.props(styles.section)}>
        <NamedRows rows={ways} />
        {onPartNoReply === undefined ? null : (
          <AddButton disabled={locked} icon={SplitIcon} onClick={onPartNoReply}>
            {t`Separate no reply from declined`}
          </AddButton>
        )}
      </div>
    </PanelRow>
  );
};

/** What runs after a branch whose Yes is still empty, whichever way it went; and the one change that makes it Yes's. */
const AfterBranch = ({
  after: { names, onUnderYes },
  locked,
}: {
  after: After;
  locked: boolean;
}) => {
  const { t } = useLingui();
  const [name = ""] = names;
  const count = names.length;
  return onUnderYes === undefined ? null : (
    <Alert appearance="subtle">
      <AlertDescription>
        {plural(count, {
          one: `“${name}” runs after both Yes and No.`,
          other: "# later steps run after both Yes and No.",
        })}
      </AlertDescription>
      <AlertAction>
        <Button
          disabled={locked}
          onClick={onUnderYes}
          size="xs"
          type="button"
          variant="outline"
        >
          {t`Run only on Yes`}
        </Button>
      </AlertAction>
    </Alert>
  );
};

/** Whether `parts` are rows that open. */
const foldsIn = (parts: readonly Part[]): boolean =>
  parts.some(
    (part) =>
      part.part === "shape" ||
      part.part === "ways" ||
      (part.part === "field" && part.field.fold !== undefined)
  );

/** Parts, in a form that saves as a field is left or sent; those that fold, each in its row. */
const PartsForm = ({
  parts,
  state,
}: {
  parts: readonly Part[];
  state: FormState;
}) => {
  const {
    step,
    edits,
    invalid,
    written,
    isShown,
    onEdit,
    onSave,
    onLeave,
    onKeep,
    onWritten,
    isRead,
    onBranch,
    onPartNoReply,
    soul,
    soulRefused,
    onSoul,
    after,
    ...shared
  } = state;
  const folded = foldsIn(parts);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
      {...stylex.props(folded ? styles.rows : styles.form)}
    >
      {parts.map((part) => {
        switch (part.part) {
          case "facts": {
            return <KeyValueList items={part.items} key={part.id} />;
          }
          case "answer": {
            return (
              <AfterAnswer
                after={after}
                key={part.id}
                isRead={isRead}
                locked={shared.locked}
                onBranch={onBranch}
                timed={typeof step.timeout === "string"}
              />
            );
          }
          case "ways": {
            return (
              <AnswerWays
                key={part.id}
                locked={shared.locked}
                onPartNoReply={onPartNoReply}
                ways={after.ways}
              />
            );
          }
          case "after": {
            return (
              <AfterBranch after={after} key={part.id} locked={shared.locked} />
            );
          }
          case "soul": {
            return (
              <SoulPicker
                asked={soulAsked(step, shared.document)}
                key={part.id}
                known={soul}
                locked={shared.locked}
                onSoul={onSoul}
                refused={soulRefused}
              />
            );
          }
          case "missing": {
            return <Missing key={part.id} labels={part.labels} />;
          }
          case "shape": {
            return (
              <PanelRow key={part.id} label={part.label} summary={part.fold}>
                <Shape rows={part.rows} />
              </PanelRow>
            );
          }
          case "field": {
            const { field } = part;
            const editor = (
              <FieldEditor
                {...shared}
                field={field}
                invalid={
                  invalid[field.key] ??
                  (edits[field.key] === undefined ? field.wrong : undefined)
                }
                key={field.key}
                onCommit={(text) => {
                  onEdit(field.key, text);
                  onSave({ [field.key]: text });
                }}
                onKeep={(item, caret) => onKeep(field, item, caret)}
                onLeave={onLeave}
                onText={(text) => {
                  onEdit(field.key, text);
                }}
                onWritten={(asked) => {
                  onWritten(field.key, asked);
                }}
                text={edits[field.key] ?? field.read(step)}
                written={written.has(field.key)}
              />
            );
            return field.fold === undefined ? (
              editor
            ) : (
              <PanelRow
                flagged={invalid[field.key] !== undefined}
                key={field.key}
                label={field.label}
                opens={field.opens}
                shows={isShown(field.key) ? 1 : 0}
                summary={field.fold}
              >
                {editor}
              </PanelRow>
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

/** The name of the Soul `task` asks, as it was drawn. */
const soulOf = ({ app }: DiagramTask): string | undefined =>
  app?.kind === "teammate" ? app.name : undefined;

/** The fields of a list of parts. */
const fieldsIn = (parts: readonly Part[]): FieldOf[] =>
  parts.flatMap((part) => (part.part === "field" ? [part.field] : []));

/** What a step's panel does to the draft. */
export interface StepEdits {
  /** Saves these fields of the step: whether it went through. */
  save: (fields: Record<string, unknown>) => Promise<boolean>;
  duplicate: () => void;
  remove: () => void;
  /** Adds a branch called `title` after a step that asks for approval, on its answer, and in its No one called `noReply` where given (`branchOnAnswer`). */
  branch?: (title: string, noReply?: string) => void;
  /** Tells no answer from a refusal in the branch that is there, by one called `title` (`partNoReply`). */
  partNoReply?: (title: string) => void;
  /** Puts the steps that follow it, as `seen`, under Yes: its own, or that of a branch called `title` on its answer (`underYes`). */
  underYes?: (seen: Seen, title: string) => void;
  /** Has it ask another Soul (`askSoul`). */
  askSoul?: (soul: Soul) => void;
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

/** A save that renames or removes output fields other steps read: the fields, and who reads them, by name. */
interface Breaking {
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
  const fields = formatList(breaking.fields.map(humanized));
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
          {t`Keep the old names`}
        </Button>
      </AlertAction>
    </Alert>
  );
};

/**
 * The panel of a step open on the canvas, for its builders: its kind,
 * menu and Close; its title to rename; its problems; what defines it; and
 * More options.
 */
export const StepInspector = ({
  task,
  open,
  step,
  source,
  problems,
  soulRefused,
  catalog,
  calls,
  covered,
  revision,
  workflow,
  edits: doing,
  onClose,
}: {
  task: DiagramTask;
  /** What it is opened by: the step's ID, or a choice's first path (`firstPathOf`). */
  open: string;
  /** The step as the draft holds it, its ID included. */
  step: StepRecord;
  /** The draft's text, for what the step may read and what it declares. */
  source: string;
  problems: readonly Problem[];
  /** The Soul it asks takes no work now, as core found when it checked the draft. */
  soulRefused: boolean;
  catalog: StepCatalog;
  /** What the draft's calls answer, once read: later steps read it detail by detail. */
  calls?: Called;
  /** That no run takes this path, in its row's words (step-summaries.ts): none where one may. */
  covered?: string | undefined;
  /** The draft's revision: at the next, a field whose value it changed shows the draft's again. */
  revision: number;
  /** The workflow, for whom its builders may ask: none, and only roles are offered. */
  workflow?: string;
  edits: StepEdits;
  onClose: () => void;
}) => {
  const { t, i18n } = useLingui();
  const kindOf = useStepKind();
  const kind = kindOf(task, stepAppOf(task.app, catalog));
  const callWords = useCallWords();
  const wordsFor = usePanelWords();
  const kindLabel = callWords(step, kind.app) || kind.label;
  const document = documentOf(source);
  const of = panelOfStep(step, document, open);
  const isPath = isOfPath(of);
  // A named path is called as its row is: the title is the whole choice's.
  const called = isPath ? textOf(step.case) : stepName(task);
  const words = wordsFor(of);
  const partsOf = useKindParts();
  const summaryOf = useMoreSummary();
  const dataAt = useStepData();
  const afterOf = useAfter();
  const id = String(step.id);
  const data = dataAt(source, id, false, calls);
  const parts = partsOf(step, {
    of,
    data,
    inside: step.type === "forEach" ? dataAt(source, id, true, calls) : data,
    document,
  });
  const guard: FieldOf = {
    key: "if",
    label: words.guard,
    look: "rules",
    always: t`Always runs.`,
    read: read("if"),
    write: expression("if", "remove"),
  };
  // A choice is decided by its paths' rules, each in a panel of its own.
  const essentials = of === "choice" ? [] : parts.essentials;
  // Its kind's own first: that is what the closed row speaks of. Whether a
  // choice runs is the whole choice's, not a path's.
  const more: Part[] = isPath ? [] : [...parts.more, fieldPart(guard)];
  const folds = parts.folds ?? [];
  const defines = [...fieldsIn(essentials), ...fieldsIn(folds)];
  // Every field of the step, shown here or not: none kept from before is
  // taken for saved without being written.
  const all = [
    ...fieldsIn(parts.essentials),
    ...fieldsIn(folds),
    ...fieldsIn(parts.more),
    guard,
  ];
  const asText = useWritten();

  // A save that would rename or remove output fields other steps read,
  // waiting for a yes as a delete does.
  const [breaking, setBreaking] = useState<Breaking | null>(null);

  /** The fields `texts` write over the step, those the draft doesn't hold so yet; or why they can't. */
  const patchOf = (
    texts: Readonly<Record<string, string>>
  ):
    | { patch: Record<string, unknown> }
    | { invalid: Record<string, string> } => {
    const next: Record<string, unknown> = { ...step };
    const patch: Record<string, unknown> = {};
    const wrong: Record<string, string> = {};
    for (const field of all) {
      const text = texts[field.key];
      // Back as the draft has it, there is nothing to write.
      if (text === undefined || text === field.read(step)) {
        continue;
      }
      const made = field.write(text, next);
      if ("invalid" in made) {
        wrong[field.key] = made.invalid;
        continue;
      }
      Object.assign(next, made.fields);
      Object.assign(patch, made.fields);
    }
    return Object.keys(wrong).length > 0 ? { invalid: wrong } : { patch };
  };
  const autosave = useAutosave({
    at: revision,
    held: Object.fromEntries(all.map((field) => [field.key, field.read(step)])),
    locked: doing.locked,
    place: stepPlace(step, open),
    has: (key, text) => {
      const made = patchOf({ [key]: text });
      return (
        "patch" in made &&
        Object.entries(made.patch).every(([name, value]) =>
          sameValue(value, step[name])
        )
      );
    },
    wordsIn: (key, text) => {
      const look = all.find((field) => field.key === key)?.look;
      if (look === "words") {
        return [text];
      }
      return look === "value" || look === "action" || look === "ending"
        ? textsIn(valueIn(text), data)
        : [];
    },
    // None while a field doesn't read, nor, unless `anyway`, while it
    // renames or removes an output field other steps read.
    write: async (texts, anyway): Promise<Outcome> => {
      const made = patchOf(texts);
      if ("invalid" in made) {
        return made;
      }
      const { patch } = made;
      if (Object.keys(patch).length === 0) {
        return "saved";
      }
      const after = { ...step, ...patch };
      const kept = new Set(givenNames(after));
      const gone = givenNames(step).filter((name) => !kept.has(name));
      const readers = [...new Set(gone.flatMap(doing.fieldReaders))];
      if (!anyway && readers.length > 0) {
        setBreaking({ fields: gone, readers });
        return "asking";
      }
      setBreaking(null);
      return (await doing.save(patch)) ? "saved" : "failed";
    },
  });
  const { edits, invalid } = autosave;
  const after = afterOf(
    source,
    step,
    () => {
      // What is typed is saved first, so the draft to expect is this one
      // with just that: anything else in it by then is someone else's.
      const own = patchOf(autosave.edits);
      const { seen } = followingSteps(
        "patch" in own
          ? updateStep(source, pointerOf(source, id), own.patch)
          : source,
        id
      );
      autosave.handleAfter(() => {
        doing.underYes?.(seen, t`Is it approved?`);
      });
    },
    doing.underYes !== undefined
  );
  const state: FormState = {
    step,
    edits,
    invalid,
    locked: autosave.held,
    data,
    document,
    workflow,
    isRead: doing.readers.length > 0,
    after,
    onBranch:
      doing.branch === undefined
        ? undefined
        : (apart) => {
            autosave.handleAfter(() => {
              doing.branch?.(
                t`Is it approved?`,
                apart ? t`No reply in time?` : undefined
              );
            });
          },
    onPartNoReply:
      doing.partNoReply === undefined || !after.partable
        ? undefined
        : () => {
            autosave.handleAfter(() => {
              doing.partNoReply?.(t`No reply in time?`);
            });
          },
    soul: soulOf(task),
    soulRefused,
    onSoul: (soul) => {
      autosave.handleAfter(() => {
        doing.askSoul?.(soul);
      });
    },
    written: asText.keys,
    onWritten: asText.show,
    isShown: (key) =>
      asText.keys.has(key) || Object.hasOwn(autosave.overtaken, key),
    onEdit: (key, text) => {
      autosave.type({ [key]: text });
    },
    onSave: (also) => {
      void autosave.save(also);
    },
    onLeave: autosave.handleLeave,
    onKeep: (field, item, caret) => {
      const kept = withEntry(
        edits.input ?? jsonText(step.input),
        item.expression
      );
      const made =
        kept === undefined
          ? undefined
          : insertAt(edits[field.key] ?? field.read(step), kept.key, caret);
      if (kept !== undefined && made !== undefined) {
        // A choice, so it saves at once: what is read, and its name.
        const texts = { input: kept.text, [field.key]: made.text };
        autosave.type(texts);
        void autosave.save(texts);
      }
      return made?.caret;
    },
  };
  const copyName = async (): Promise<void> => {
    if (await copyText(id)) {
      toast.success(t`Copied`);
    } else {
      toast.error(t`Copying didn't work`);
    }
  };
  const rename = async (next: string): Promise<void> => {
    if (!(await doing.save(isPath ? { case: next } : { title: next }))) {
      throw new Error(t`The new name wasn't saved.`);
    }
  };
  // What is set in More options too, where there is something to show.
  const asWritten = asText.items([
    ...defines,
    ...fieldsIn(more).filter((field) => field.read(step) !== ""),
  ]);
  const duplicates: DropdownMenuMoreItem = {
    label: words.duplicate,
    icon: CopyIcon,
    disabled: doing.locked,
    onSelect: () => {
      autosave.handleAfter(doing.duplicate);
    },
  };
  const copiesName: DropdownMenuMoreItem = {
    label: t`Copy its name for formulas`,
    icon: CopyIcon,
    onSelect: () => {
      void copyName();
    },
  };
  const removes: DropdownMenuMoreItem = {
    label: words.remove,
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
  };
  const actions = {
    step: [duplicates, ...asWritten, copiesName, removes],
    choice: [duplicates, ...asWritten, removes],
    // A copy beside a path would run after it, not be another. A choice's
    // only path goes with the choice.
    firstPath: hasNextPath(step) ? [...asWritten, removes] : asWritten,
    laterPath: [...asWritten, removes],
  }[of];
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
                void autosave.save({}, true);
              }}
              onKeep={() => {
                setBreaking(null);
                autosave.discard(["returns", "value"]);
              }}
            />
          )}
          <Unsaved
            autosave={autosave}
            locked={doing.locked}
            nameOf={(key) =>
              all.find((field) => field.key === key)?.label ?? key
            }
            typedIn={(key, text) => {
              const field = all.find((each) => each.key === key);
              return (
                field &&
                typedInstead(field, field.read(step), text, data, i18n.locale)
              );
            }}
          />
          {isPath ? null : <NeverRuns document={document} step={step} />}
          <Covered covered={covered} />
          <Problems problems={problems} />
        </>
      }
      head={
        <PanelHead
          actions={actions}
          kind={{
            ...kind,
            label: kindUnder(of, called, kindLabel),
          }}
          onClose={onClose}
          title={
            <PanelTitle
              label={words.title}
              onRename={doing.locked ? undefined : rename}
              title={called}
            />
          }
        />
      }
      label={t`Step`}
      rows={
        folds.length === 0 && more.length === 0 ? undefined : (
          <>
            {folds.length === 0 ? null : (
              <PartsForm parts={folds} state={state} />
            )}
            {more.length === 0 ? null : (
              <PanelRow
                flagged={fieldsIn(more).some(
                  (field) => invalid[field.key] !== undefined
                )}
                label={t`More options`}
                shows={
                  fieldsIn(more).filter(({ key }) => state.isShown(key)).length
                }
                summary={summaryOf(step)}
              >
                <PartsForm parts={more} state={state} />
              </PanelRow>
            )}
          </>
        )
      }
    >
      {of === "choice" ? (
        <Text color="muted" size="sm">
          {i18n._(pathOrder)}
        </Text>
      ) : null}
      {essentials.length === 0 ? null : (
        <PartsForm parts={essentials} state={state} />
      )}
    </InspectorFrame>
  );
};

/** The panel of the Start: how the workflow starts, and what it takes in. */
export const TriggerInspector = ({
  trigger,
  source,
  locked = false,
  renderStarts,
  onSave,
  onClose,
}: {
  trigger: TriggerKind | null | undefined;
  /** The draft's text, for what the workflow takes in (`args`). */
  source: string;
  locked?: boolean;
  /** Draws what starts it, to set here (workflow-triggers.tsx), saying when one is being set up; none where the reader can't. */
  renderStarts?: (
    onSettingUp: (settingUp: boolean) => void
  ) => ReactElement | null;
  onSave?: (args: unknown) => Promise<boolean>;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const kindOf = useKindWords();
  const rowWords = useRowWords();
  const startOf = useStartWords();
  const words = startOf(trigger);
  // One of its starts being set up has the panel: its fields wait, with what
  // is typed in them kept.
  const [settingUp, setSettingUp] = useState(false);
  const descriptor = documentOf(source).args;
  const args = shapeOf(descriptor, kindOf);
  const rows = descriptor === undefined ? [] : outputRowsOf(descriptor);
  const held = rows === undefined ? "" : outputText(rows);
  /** What `text` says a run starts with, or why it doesn't. */
  const argsOf = (text: string): { args: unknown } | { invalid: string } => {
    const made = fieldsOfRows(outputRowsIn(text) ?? []);
    if ("fields" in made) {
      return {
        args: merged(descriptor, { kind: "object", fields: made.fields }),
      };
    }
    return { invalid: rowWords(made.problem) };
  };
  const autosave = useAutosave({
    at: held,
    held: { args: held },
    locked,
    place: "/args",
    has: (_key, text) => {
      const made = argsOf(text);
      return "args" in made && sameValue(made.args, descriptor);
    },
    write: async (texts): Promise<Outcome> => {
      const made = argsOf(texts.args ?? "");
      if ("invalid" in made) {
        return { invalid: { args: made.invalid } };
      }
      if (onSave === undefined || sameValue(made.args, descriptor)) {
        return "saved";
      }
      return (await onSave(made.args)) ? "saved" : "failed";
    },
  });
  const label = t`Information it starts with`;
  const problem = autosave.invalid.args;
  const editable = onSave !== undefined && rows !== undefined;
  return (
    <InspectorFrame
      alerts={
        <Unsaved autosave={autosave} locked={locked} nameOf={() => label} />
      }
      head={
        <PanelHead
          kind={{
            icon: words.icon,
            label:
              renderStarts === undefined
                ? undefined
                : t`How should this start?`,
            tone: "start",
          }}
          onClose={onClose}
          title={
            <PanelTitle
              title={
                renderStarts === undefined
                  ? words.title
                  : t({
                      message: "Start",
                      context: "where a workflow's run starts",
                    })
              }
            />
          }
        />
      }
      label={t`What starts it`}
    >
      {renderStarts === undefined && words.hint !== undefined ? (
        <Text color="muted" size="sm">
          {words.hint}
        </Text>
      ) : null}
      {/* A row over the ways to start it, which fill a phone's panel. */}
      {settingUp || (!editable && args.length === 0) ? null : (
        <PanelRow
          flagged={problem !== undefined}
          label={label}
          opens={renderStarts === undefined}
          shows={autosave.overtaken.args === undefined ? 0 : 1}
          summary={
            namesIn((rows ?? args).map(({ name }) => name)) || t`Nothing yet`
          }
        >
          {editable ? (
            <OutputFields
              empty={t`Add what a run needs to start, such as an amount or a message.`}
              flagged={problem !== undefined}
              kindWords={kindOf}
              kinds={startKinds}
              locked={locked}
              onCommit={(text) => {
                autosave.type({ args: text });
                void autosave.save({ args: text });
              }}
              onLeave={autosave.handleLeave}
              onText={(text) => {
                autosave.type({ args: text });
              }}
              text={autosave.edits.args ?? held}
            />
          ) : (
            <Shape rows={args} />
          )}
        </PanelRow>
      )}
      {renderStarts?.(setSettingUp)}
    </InspectorFrame>
  );
};

/** What the End says it gives back: its fields by name, else its result's kind. */
export const useEndingWords = (): ((source: string) => string) => {
  const { t } = useLingui();
  return (source) => {
    const document = documentOf(source);
    const returns = recordOf(document.returns);
    if (typeof returns?.kind !== "string") {
      return endsBefore(document) ? t`Nothing yet.` : t`Workflow finishes`;
    }
    if (returns.kind === "object") {
      const names = namesIn(Object.keys(recordOf(returns.fields) ?? {}));
      if (names !== "") {
        return t`Gives back ${names}`;
      }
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

/** What the End's panel saves: the result and what it says it gives back, together (none removes both). */
export interface EndFields {
  result?: unknown;
  returns?: unknown;
}

/** What `value` is, as the workflow says it gives it back. */
const typeOfValue = (
  value: unknown,
  data: readonly ShownData[]
): Record<string, unknown> => {
  const source = expressionOf(value);
  if (source !== undefined) {
    return givenType(data.find((item) => item.expression === source));
  }
  const kind = typeof value;
  return kind === "string" || kind === "number" || kind === "boolean"
    ? { kind }
    : { kind: "json" };
};

/** Whether two values are of one form, so what is said of one holds for the other. */
const sameForm = (one: unknown, other: unknown): boolean =>
  expressionOf(one) === undefined &&
  expressionOf(other) === undefined &&
  typeof one === typeof other &&
  typeof one !== "object";

/**
 * What the workflow says it gives back once its result is `next`: what it
 * said of each field stays while its value does, or changes to one of the
 * same form.
 */
const returnsFor = (
  next: unknown,
  was: { result: unknown; returns: unknown },
  data: readonly ShownData[]
): Record<string, unknown> => {
  if (!isDetails(next)) {
    return typeOfValue(next, data);
  }
  const before = recordOf(was.returns);
  const said = before?.kind === "object" ? (recordOf(before.fields) ?? {}) : {};
  const held = isDetails(was.result) ? was.result : {};
  return {
    ...(before?.kind === "object" ? before : {}),
    kind: "object",
    fields: Object.fromEntries(
      Object.entries(next).map(([name, value]) => {
        const kept =
          Object.hasOwn(said, name) &&
          Object.hasOwn(held, name) &&
          (JSON.stringify(held[name]) === JSON.stringify(value) ||
            sameForm(held[name], value));
        return [name, kept ? said[name] : typeOfValue(value, data)];
      })
    ),
  };
};

/**
 * The panel of the End: what the workflow gives back, picked from what its
 * steps gave or filled in, each by its name; or that it gives nothing.
 */
export const EndInspector = ({
  source,
  calls,
  problems,
  locked,
  revision,
  onSave,
  onClose,
}: {
  source: string;
  /** What the draft's calls answer, once read. */
  calls?: Called;
  problems: readonly Problem[];
  locked: boolean;
  /** The draft's revision: at the next, a field whose value it changed shows the draft's again. */
  revision: number;
  /** Saves these top fields of the workflow: whether it went through. */
  onSave: (fields: EndFields) => Promise<boolean>;
  onClose: () => void;
}) => {
  const { t, i18n } = useLingui();
  const endingOf = useEndingWords();
  const dataAt = useStepData();
  const document = documentOf(source);
  const data = dataAt(source, null, false, calls).filter(
    ({ only }) => only !== "rule"
  );
  const held = { result: document.result, returns: document.returns };
  const gives = held.returns !== undefined;
  const autosave = useAutosave({
    at: revision,
    held: { result: jsonText(held.result) },
    locked,
    place: "/result",
    has: (_key, text) => {
      const parsed = jsonOf(text);
      return parsed !== undefined && sameValue(parsed.value, held.result);
    },
    write: async (texts): Promise<Outcome> => {
      const parsed = jsonOf(texts.result ?? "");
      if (parsed === undefined) {
        return { invalid: { result: t`This isn't valid JSON.` } };
      }
      if (sameValue(parsed.value, held.result)) {
        return "saved";
      }
      const next = { result: parsed.value };
      const returns = returnsFor(parsed.value, held, data);
      const saved = await onSave(
        sameValue(returns, held.returns) ? next : { ...next, returns }
      );
      return saved ? "saved" : "failed";
    },
  });
  const typed = autosave.edits.result;
  const asText = useWritten();
  // An answer nobody chose yet reads as one still to choose.
  const empty = expressionOf(held.result)?.trim() === "";
  const result: FieldOf = {
    key: "result",
    label: t`What it gives back`,
    add: t`Add information`,
    empty: t`Nothing yet.`,
    look: "value",
    read: () => jsonText(empty ? null : held.result),
    write: () => ({ fields: {} }),
  };
  // No run comes to it: only what the steps that finish one give back.
  const isApart = endsBefore(document);
  const title = isApart
    ? t`What it gives back`
    : t({ message: "End", context: "where a workflow's run ends" });
  return (
    <InspectorFrame
      alerts={
        <>
          <Unsaved
            autosave={autosave}
            locked={locked}
            nameOf={() => result.label}
            typedIn={(_key, text) =>
              typedInstead(result, result.read({}), text, data, i18n.locale)
            }
          />
          <Problems problems={problems} />
        </>
      }
      head={
        <PanelHead
          actions={
            gives
              ? [
                  ...asText.items([result]),
                  {
                    label: t`Give nothing back`,
                    icon: TrashIcon,
                    disabled: locked,
                    onSelect: () => {
                      autosave.discard();
                      void onSave({ result: undefined, returns: undefined });
                    },
                  },
                ]
              : undefined
          }
          kind={{
            icon: isApart ? SettingsIcon : CheckIcon,
            label: endingOf(source),
            tone: isApart ? "skipped" : "start",
          }}
          onClose={onClose}
          title={<PanelTitle title={title} />}
        />
      }
      label={title}
    >
      {gives ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void autosave.save();
          }}
          {...stylex.props(styles.form)}
        >
          <FieldEditor
            data={data}
            document={document}
            field={result}
            invalid={autosave.invalid.result}
            locked={locked}
            onCommit={(text) => {
              autosave.type({ result: text });
              void autosave.save({ result: text });
            }}
            onLeave={autosave.handleLeave}
            onText={(text) => {
              autosave.type({ result: text });
            }}
            onWritten={(asked) => {
              asText.show(result.key, asked);
            }}
            text={typed ?? result.read({})}
            workflow={undefined}
            written={asText.keys.has(result.key)}
          />
        </form>
      ) : (
        <div {...stylex.props(styles.stack)}>
          <Text size="sm">
            {t`The workflow finishes here and gives nothing back.`}
          </Text>
          <span>
            <DataPicker
              align="start"
              data={data}
              locked={locked}
              onPick={(item) => {
                const name = item.name ?? item.known ?? "result";
                const next = { [name]: { $expr: item.expression } };
                void onSave({
                  result: next,
                  returns: returnsFor(next, held, data),
                });
              }}
              trigger={
                <Button disabled={locked} size="sm" variant="outline">
                  <Icon icon={PlusIcon} />
                  {t`Give something back`}
                </Button>
              }
            />
          </span>
        </div>
      )}
    </InspectorFrame>
  );
};
