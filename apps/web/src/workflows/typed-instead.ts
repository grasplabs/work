import { canonicalJson } from "@grasp-os/shared/json";
import { z } from "zod";

import { conditionIn } from "./conditions.ts";
import type { ShownData } from "./insert-data.tsx";
import {
  durationParts,
  isDuration,
  jsonOf,
  recordOf,
  textOf,
  valueIn,
} from "./step-fields.tsx";
import type { FieldOf } from "./step-fields.tsx";
import { wordsOf } from "./text-with-data.ts";
import { numberText, unfinishedIn } from "./typed-number.ts";
import { isDetails } from "./value-editor.tsx";

// What someone typed in a field that was changed elsewhere meanwhile, in
// words, for the panel to say; and whether two values of a draft are the same.

/** `value` as JSON, its keys in one order, as core keeps a draft. */
const sortedJson = (value: unknown): string =>
  canonicalJson(z.json().parse(jsonOf(JSON.stringify(value))?.value));

/** Whether two values of a draft are the same, whatever the order of their keys. */
export const sameValue = (one: unknown, other: unknown): boolean =>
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
export const typedInstead = (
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
      : (unfinishedIn(one) ?? wordsOf(one, own ?? data));
  return changes.length !== 1 || words?.trim() === "" ? undefined : words;
};
