import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import { toast } from "@grasp-os/ui/components/toast";
import { CopyIcon, TerminalIcon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { loopRoot } from "@grasp-os/workflow-schema/format";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { copyText } from "../copy.ts";
import { formatList } from "../format.ts";
import { humanized } from "../humanized.ts";
import { followingSteps } from "./after-approval.ts";
import type { Seen } from "./after-approval.ts";
import { useAfter } from "./after-step.tsx";
import { Unsaved, stepPlace, useAutosave } from "./autosave.tsx";
import type { Autosave, Outcome } from "./autosave.tsx";
import {
  actionOf,
  useSoulLine,
  useStepLine,
  useWayWords,
} from "./canvas/kind-words.ts";
import { stepAppOf } from "./canvas/step-app.tsx";
import type { StepApp, StepCatalog } from "./canvas/step-app.tsx";
import { recordName, stepName } from "./canvas/step-words.ts";
import { firstRuleOf, hasNextPath, isLaterRule } from "./choice-paths.ts";
import { documentOrEmpty, pointerOf } from "./draft-document.ts";
import {
  EndingEditsContext,
  RETURNS,
  endChangeIn,
  endingEdits,
  returnsOnward,
  returnsText,
  useReturnNothing,
} from "./ending-field.tsx";
import type { EndingEdits, SaveEnd } from "./ending-field.tsx";
import type { FormState } from "./form-state.ts";
import { useStepData } from "./insert-data.tsx";
import { expression, fieldPart, read, useKindParts } from "./kind-parts.tsx";
import type { PanelOf, Part } from "./kind-parts.tsx";
import { neverRuns } from "./never-runs.ts";
import { outputRowsOf, useRowWords } from "./output-fields.tsx";
import {
  InspectorFrame,
  PanelHead,
  PanelRow,
  PanelTitle,
  Problems,
  useStepKind,
} from "./panel-frame.tsx";
import type { Problem } from "./panel-frame.tsx";
import { PartsForm, fieldsIn, useWritten } from "./parts-form.tsx";
import { ChoicePaths, Covered } from "./path-list.tsx";
import { insertAt, preparedNames, withEntry } from "./readable-data.ts";
import type { Soul } from "./souls.ts";
import { durationParts, jsonText, textOf, valueIn } from "./step-fields.tsx";
import type { FieldOf, StepRecord } from "./step-fields.tsx";
import type { Called } from "./test-calls.ts";
import { textsIn } from "./text-with-data.ts";
import { sameValue, typedInstead } from "./typed-instead.ts";
import { updateStep } from "./workflow-edit.ts";

// The panel of a step open on the canvas, for its builders, built as every
// panel is (panel-frame.tsx) of the parts its kind has (kind-parts.tsx).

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
    // A search of the Brain is known by the question it asks; an app's
    // action by what it does there ("mail.send" of Mail: Send).
    const searches = step.brain !== undefined && step.action === "recall";
    const does = searches
      ? ""
      : actionOf(name, humanized(textOf(step.action ?? step.function)));
    return [name, does].filter((each) => each !== "").join(" · ");
  };
};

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

/**
 * What stands under a step's name in its panel: its kind, none where that
 * is its name; under a path, whose name is its own, the branch it is of.
 */
const useKindUnder = (): ((
  of: PanelOf,
  called: string,
  kind: string | undefined,
  step: StepRecord,
  document: Record<string, unknown>
) => string | undefined) => {
  const { t } = useLingui();
  return (of, called, kind, step, document) => {
    if (!isOfPath(of)) {
      return kind === called ? undefined : kind;
    }
    const title = textOf((firstRuleOf(document, step.id) ?? step).title);
    return title === "" ? t`Path` : t`Path of “${title}”`;
  };
};

/** What a panel calls a step's title, its own rule and its actions: those of a whole branch say so, beside its paths'. */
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
    // A choice between paths is a Branch, as its panel's head says.
    const whole = {
      title: t`Title of this branch`,
      guard: t`Runs this branch only when`,
      duplicate: t`Duplicate the whole branch`,
      remove: t`Delete the whole branch`,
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

/** The names later steps read a step's result by: those its AI answers in, or it prepares. */
const givenNames = ({ returns, value }: StepRecord): string[] =>
  outputRowsOf(returns)?.map(({ name }) => name) ?? preparedNames(value) ?? [];

/** List readers may use the item in a callback, where a field read doesn't name the loop. */
const changesCollectedFields = (before: unknown, after: unknown): boolean => {
  const was = preparedNames(before);
  const now = preparedNames(after);
  if (was === undefined || now === undefined) {
    return was !== now;
  }
  const kept = new Set(now);
  return was.some((name) => !kept.has(name));
};

/** What More options says is set, at its end: nothing where all is as usual, but how long a person has to answer. Never a name only formulas read. */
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
      set.push(t`Stops trying after ${time}`);
    }
    if (loopRoot(type) !== undefined && step.collect !== undefined) {
      set.push(t`Keeps a list`);
    }
    if (step.if !== undefined) {
      set.push(t`Runs only sometimes`);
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

/** The name of the Soul `task` asks, as it was drawn. */
const soulOf = ({ app }: DiagramTask): string | undefined =>
  app?.kind === "teammate" ? app.name : undefined;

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
  /** Saves what the workflow returns with End's result, for a Finish step's Edit fields: whether it went through. None where it can't. */
  saveEnd?: SaveEnd;
}

/** Whether `step` is a Finish step whose panel may change what the workflow returns. */
const finishesWith = (step: StepRecord, edits: StepEdits): boolean =>
  step.type === "end" && edits.saveEnd !== undefined;

/** The rows of what the workflow returns as a Finish step's panel holds them (`held`): none for another step. */
const heldReturns = (
  finishing: boolean,
  held: string
): Record<string, string> => (finishing ? { [RETURNS]: held } : {});

/** What a Finish step's panel says it returns; nothing for another step. */
const endingOf = (
  finishing: boolean,
  { result }: StepRecord,
  { returns }: Record<string, unknown>
): { returns?: unknown; result?: unknown } =>
  finishing ? { returns, result } : {};

/** How a Finish step's panel changes what the workflow returns, by its `autosave`; none for another step. */
const finishEdits = (
  finishing: boolean,
  autosave: Autosave,
  held: string
): EndingEdits | undefined =>
  finishing ? endingEdits(autosave, held, false) : undefined;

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

/** The result a change may break and the steps that read it. */
interface Breaking {
  readonly changesItems: boolean;
  readonly fields: readonly string[];
  readonly readers: readonly string[];
}

const breakingChange = (
  step: StepRecord,
  patch: StepRecord,
  edits: StepEdits
): Breaking | undefined => {
  const after = { ...step, ...patch };
  if (loopRoot(step.type) !== undefined) {
    if (step.collect === undefined || edits.readers.length === 0) {
      return undefined;
    }
    const changesItems = after.collect !== undefined;
    return !changesItems || changesCollectedFields(step.collect, after.collect)
      ? { fields: [], readers: edits.readers, changesItems }
      : undefined;
  }
  const kept = new Set(givenNames(after));
  const fields = givenNames(step).filter((name) => !kept.has(name));
  const readers = [...new Set(fields.flatMap(edits.fieldReaders))];
  return readers.length > 0
    ? { fields, readers, changesItems: false }
    : undefined;
};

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
      <AlertTitle>
        {breaking.fields.length === 0
          ? t`Other steps read this list`
          : t`Other steps read ${fields}`}
      </AlertTitle>
      <AlertDescription>
        {breaking.changesItems
          ? t`Changing the fields in this list may affect ${readers}.`
          : plural(count, {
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
          {breaking.fields.length === 0
            ? t`Keep the list`
            : t`Keep the old names`}
        </Button>
      </AlertAction>
    </Alert>
  );
};

/**
 * What More options holds: its kind's own first, as that is what the closed
 * row speaks of, then the step's own rule (`guard`). A branch is a rule
 * already, so it has one of its own only where the draft holds it, or while
 * one typed there is still to be saved or thrown away (`typing`), though
 * someone else took the draft's out; whether a choice runs is the whole
 * choice's, not a path's.
 */
const moreOf = (
  step: StepRecord,
  isPath: boolean,
  own: readonly Part[],
  guard: FieldOf,
  typing: boolean
): Part[] => {
  if (isPath) {
    return [];
  }
  return step.type === "if" && step.if === undefined && !typing
    ? [...own]
    : [...own, fieldPart(guard)];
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
  summaries,
  edits: doing,
  onOpen,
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
  /** What each step says of itself, by its ID (step-summaries.ts): a branch's paths say what takes them. */
  summaries?: ReadonlyMap<string, string>;
  edits: StepEdits;
  /** Opens another panel, by what it opens (a path of this branch): none where none can. */
  onOpen?: (open: string) => void;
  onClose: () => void;
}) => {
  const { t, i18n } = useLingui();
  const rowWords = useRowWords();
  const kindOf = useStepKind();
  const kind = kindOf(task, stepAppOf(task.app, catalog));
  const callWords = useCallWords();
  const wordsFor = usePanelWords();
  const underOf = useKindUnder();
  const kindLabel = callWords(step, kind.app) || kind.label;
  const document = documentOrEmpty(source);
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
    ...(loopRoot(step.type) === undefined
      ? { inside: data, afterDo: data }
      : {
          inside: dataAt(source, id, true, calls),
          afterDo: dataAt(source, id, "collect", calls),
        }),
    document,
  });
  // Whether the step runs at all: every time, unless a rule says otherwise.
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
  // A Finish step's panel keeps the fields the workflow returns too.
  const finishing = finishesWith(step, doing);
  const returnsHeld = returnsText(document);
  const returnNothing = useReturnNothing();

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
    held: {
      ...Object.fromEntries(all.map((field) => [field.key, field.read(step)])),
      ...heldReturns(finishing, returnsHeld),
    },
    locked: doing.locked,
    place: stepPlace(step, open),
    onward: returnsOnward,
    has: (key, text) => {
      if (key === RETURNS) {
        return endChangeIn(text, document) === undefined;
      }
      const made = patchOf({ [key]: text });
      return (
        "patch" in made &&
        Object.entries(made.patch).every(([name, value]) =>
          sameValue(value, step[name])
        )
      );
    },
    wordsIn: (key, text) => {
      const field = all.find((each) => each.key === key);
      const look = field?.look;
      if (look === "words") {
        return [text];
      }
      return look === "value" || look === "action" || look === "ending"
        ? textsIn(valueIn(text), field?.data ?? data)
        : [];
    },
    // None while a field doesn't read, nor, unless `anyway`, while it
    // renames or removes an output field other steps read.
    write: async (texts, anyway): Promise<Outcome> => {
      const rows = texts[RETURNS];
      const made = patchOf(
        Object.fromEntries(
          Object.entries(texts).filter(([key]) => key !== RETURNS)
        )
      );
      const ending =
        rows === undefined || !finishing
          ? undefined
          : endChangeIn(rows, document);
      const invalid = {
        ...("invalid" in made ? made.invalid : {}),
        ...(ending !== undefined && "problem" in ending
          ? { [RETURNS]: rowWords(ending.problem) }
          : {}),
      };
      if (Object.keys(invalid).length > 0) {
        return { invalid };
      }
      const patch = "patch" in made ? made.patch : {};
      const end =
        ending !== undefined && "fields" in ending ? ending : undefined;
      if (Object.keys(patch).length === 0 && end === undefined) {
        return "saved";
      }
      const change = anyway ? undefined : breakingChange(step, patch, doing);
      if (change !== undefined) {
        setBreaking(change);
        return "asking";
      }
      setBreaking(null);
      // The step's own values with the workflow's fields, in one change:
      // the step's first, and the fields then take them on. Two saves of
      // one revision would have the second meet the first as someone
      // else's.
      const saved =
        end === undefined
          ? await doing.save(patch)
          : (await doing.saveEnd?.(end.fields, end.renames, patch)) === true;
      return saved ? "saved" : "failed";
    },
  });
  const { edits, invalid } = autosave;
  const more = moreOf(
    step,
    isPath,
    parts.more,
    guard,
    Object.hasOwn(edits, guard.key) ||
      Object.hasOwn(autosave.overtaken, guard.key)
  );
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
    icon: TerminalIcon,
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
  // What is done with the step, then its formulas, then what a Finish step
  // no longer returns, then what deletes it.
  const actions = {
    step: [
      [duplicates],
      [...asWritten, copiesName],
      // As at End, which isn't there for it where every run finishes before.
      returnNothing(autosave, endingOf(finishing, step, document), asText.show),
      [removes],
    ],
    choice: [[duplicates], asWritten, [removes]],
    // A copy beside a path would run after it, not be another. A choice's
    // only path goes with the choice.
    firstPath: [asWritten, hasNextPath(step) ? [removes] : []],
    laterPath: [asWritten, [removes]],
  }[of];
  return (
    <EndingEditsContext value={finishEdits(finishing, autosave, returnsHeld)}>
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
                  autosave.discard(["returns", "value", "collect"]);
                }}
              />
            )}
            <Unsaved
              autosave={autosave}
              locked={doing.locked}
              nameOf={(key) =>
                key === RETURNS
                  ? t`Fields it returns`
                  : (all.find((field) => field.key === key)?.label ?? key)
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
              label: underOf(of, called, kindLabel, step, document),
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
                <PartsForm
                  last={more.length === 0}
                  parts={folds}
                  state={state}
                />
              )}
              {more.length === 0 ? null : (
                <PanelRow
                  flagged={fieldsIn(more).some(
                    (field) => invalid[field.key] !== undefined
                  )}
                  label={t`More options`}
                  last
                  shows={
                    fieldsIn(more).filter(({ key }) => state.isShown(key))
                      .length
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
          <ChoicePaths onOpen={onOpen} summaries={summaries} task={task} />
        ) : null}
        {essentials.length === 0 ? null : (
          <PartsForm parts={essentials} state={state} />
        )}
      </InspectorFrame>
    </EndingEditsContext>
  );
};
