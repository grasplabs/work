import { isKnownErrorCode } from "@grasp-os/shared/function-limits";
import { isRecord } from "@grasp-os/shared/json";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { formatList } from "../format.ts";
import { isAddress } from "../home/mail/recipients.ts";
import { humanized } from "../humanized.ts";
import { isWithoutRule } from "./conditions.ts";
import { expressionOf } from "./draft-document.ts";
import { awaitedOf } from "./event-field.tsx";
import { useValueKindWords } from "./insert-data.tsx";
import type { ShownData } from "./insert-data.tsx";
import {
  fieldsOfRows,
  outputRowsIn,
  outputRowsOf,
  outputText,
  useRowWords,
} from "./output-fields.tsx";
import { dataOf, replyAliases } from "./step-data.ts";
import {
  ownKind,
  durationParts,
  isDuration,
  jsonOf,
  jsonText,
  recordOf,
  textOf,
  valueIn,
} from "./step-fields.tsx";
import type { FieldOf, StepRecord, Written } from "./step-fields.tsx";
import { namedApart, valueOfWords, wordsOf } from "./text-with-data.ts";
import { isDetails } from "./value-editor.tsx";
import { callOf } from "./workflow-actions.ts";

// What each kind of step's panel holds: the fields it is decided by, the
// rest of what defines it, and what More options has for it.

/** `record` with `patch` over it, less what `patch` sets to none. */
export const merged = (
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
export interface ShapeRow {
  name: string;
  kind: string;
}

/** One part of a panel, in its order: facts, a field, what comes back, or a quiet note. */
export type Part =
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

export const fieldPart = (field: FieldOf): Part => ({ part: "field", field });

/** A few names in one line: the first and how many more past two, nothing for none. */
export const shortList = (labels: readonly string[]): string => {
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
export const namesIn = (names: readonly string[]): string =>
  shortList(names.map(humanized));

/** Reads `key` as the text its field shows. */
export const read = (key: string) => (step: StepRecord) => textOf(step[key]);

/** Reads `part` of the record at `key` (`catch.code`) as its field shows it. */
const readIn = (key: string, part: string) => (step: StepRecord) =>
  textOf(recordOf(step[key])?.[part]);

/** Writes `key` as an expression; with "remove", none when it is empty. */
export const expression =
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
export const shapeOf = (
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
  plural(count, {
    one: "Try once more",
    other: "Try again up to # more times",
  });

// A choice of a Try step's that sets nothing (no retry, any failure) has a
// value of its own, not "": a select shows "" as its placeholder, muted,
// and these are choices as whole as the others.
/** No retry: the format counts the first try, so it never has 0 attempts. */
const NO_RETRY = "0";
/** Any failure: no code is "*". */
const ANY_FAILURE = "*";

/** Writes one part of a raise step's error. */
const errorPart =
  (part: "code" | "message") =>
  (text: string, step: StepRecord): Written => ({
    fields: { error: merged(step.error, { [part]: text.trim() }) },
  });

/** What a panel is of: a step, a choice between named paths as a whole, or one of its paths, the first of which is the choice's own step. */
export type PanelOf = "step" | "choice" | "firstPath" | "laterPath";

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

/** What a panel's fields are made from, besides the step. */
interface KindContext {
  of: PanelOf;
  data: readonly ShownData[];
  /** What a loop's own rule reads for each item. */
  inside: readonly ShownData[];
  afterDo: readonly ShownData[];
  document: Record<string, unknown>;
}

/** The fields each kind of step has: what defines it, and what More options holds. */
export const useKindParts = (): ((
  step: StepRecord,
  context: KindContext
) => KindParts) => {
  const { t } = useLingui();
  const kindOf = useValueKindWords();
  const rowWords = useRowWords();
  const badJson = t`This isn't valid JSON.`;
  const badTime = t`Write a whole number above 0, such as 3.`;
  const timeout: FieldOf = {
    ...duration(
      "timeout",
      t`Stop trying after`,
      "remove",
      badTime,
      t`Leave empty to use the default time limit.`
    ),
    // What an empty time means, in its box.
    example: t({ message: "Default", context: "a time limit left empty" }),
  };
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
      return t`No rule yet, so every run takes the Yes path.`;
    }
    return textOf(step.condition).trim() === "false"
      ? t`No rule yet, so no run takes this path.`
      : t`No rule yet, so every run that gets here takes this path.`;
  };
  const branch = (step: StepRecord, { of }: KindContext): KindParts => ({
    essentials: [
      fieldPart({
        key: "condition",
        label:
          step.case === undefined ? t`Takes the Yes path when` : pathRule(of),
        look: "rules",
        always: withoutRule(step),
        note:
          step.case === undefined ? t`Otherwise continues on No.` : undefined,
        read: (each) => {
          const text = textOf(each.condition);
          return isWithoutRule(text) ||
            (each.case !== undefined && text.trim() === "false")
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
  const loopValue = (
    key: "initial" | "next" | "collect",
    label: string,
    data: readonly ShownData[]
  ): Part =>
    fieldPart({
      key,
      label,
      data,
      look: "value",
      worksOut: true,
      add: t`Add a value`,
      empty: {
        initial: t`Starts with no value.`,
        next: t`Keeps the current value.`,
        collect: t`Nothing kept yet.`,
      }[key],
      remove: {
        initial: t`Remove starting value`,
        next: t`Remove next value`,
        collect: t`Stop keeping values`,
      }[key],
      ...jsonField(key, undefined, badJson),
    });
  const repeat = (
    _step: StepRecord,
    { data, afterDo }: KindContext
  ): KindParts => ({
    essentials: [
      fieldPart({
        key: "until",
        label: t`Stop repeating when`,
        look: "rules",
        always: t`Without a rule, the steps run once.`,
        data: afterDo,
        read: (step) =>
          isWithoutRule(textOf(step.until)) ? "" : textOf(step.until),
        write: (text) => ({
          fields: { until: { $expr: text.trim() === "" ? "true" : text } },
        }),
      }),
    ],
    more: [
      loopValue("initial", t`Start with`, data),
      loopValue("next", t`Next value`, afterDo),
      loopValue("collect", t`Keep from each turn`, afterDo),
    ],
  });
  const loop = (
    _step: StepRecord,
    { inside, afterDo }: KindContext
  ): KindParts => ({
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
      loopValue("collect", t`Keep from each item`, afterDo),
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
                label: t`Match a specific event`,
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
        { value: NO_RETRY, label: t`Don't try again` },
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
        return typeof value === "number" ? String(value) : NO_RETRY;
      },
      write: (text, each) => {
        const was = recordOf(recordOf(each.catch)?.retry);
        return {
          fields: {
            catch: merged(each.catch, {
              retry:
                text === NO_RETRY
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
          label: t`Take the other path when`,
          look: "select",
          options: [
            { value: ANY_FAILURE, label: t`Anything goes wrong` },
            ...[...named].map(([value, label]) => ({ value, label })),
          ],
          read: (each) => readIn("catch", "code")(each) || ANY_FAILURE,
          write: (text, each) => ({
            fields: {
              catch: merged(each.catch, {
                code: text === ANY_FAILURE ? undefined : text,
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
        description: t`The workflow stops here and shows this message. Inside a Try step, its other path takes over.`,
        look: "words",
        // One line, as a reason mostly is: it grows as more is typed.
        rows: 1,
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
        label: t`Name for other steps`,
        description: t`Lets an App or another step recognise this stop. For example: invoice.rejected.`,
        look: "words",
        rows: 1,
        data: [],
        read: readIn("error", "code"),
        write: (text, each) =>
          isKnownErrorCode(text.trim())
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
        label: t`What it returns`,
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
      repeat,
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
