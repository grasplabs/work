import {
  acceptsCallback,
  builtins,
  builtinOf,
  callbackMethods,
  isBuiltin,
} from "@grasp-os/runtime/expression-calls";
import type { BuiltinName } from "@grasp-os/runtime/expression-calls";

import {
  blockedNames,
  detailsIn,
  givenIn,
  methodName,
  methods,
  methodsOf,
  readFormula,
  whole,
} from "./formula-reading.ts";
import type { Given, Method } from "./formula-reading.ts";
import type { ShownData } from "./insert-data.tsx";
import { kindIn, memberOf } from "./step-data.ts";

// What a formula may go on with where the caret stands: the workflow's data
// first, and of what is just read its details and its methods, then the few
// words of JavaScript's own a formula may use. Never one the workflow's check
// refuses. Pure.

const literals = ["true", "false", "null", "undefined", "typeof"] as const;

export type FormulaWord = BuiltinName | (typeof literals)[number];

export const words: readonly FormulaWord[] = [
  ...Object.keys(builtins).filter(isBuiltin),
  ...literals,
];

/** A word as written and how far from its end typing goes on. */
export const wordSnippet = (word: FormulaWord): readonly [string, number] => {
  if (word === "Date.UTC") {
    return ["Date.UTC(, 0)", 4];
  }
  return isBuiltin(word)
    ? [`${word}()`, 1]
    : [word === "typeof" ? "typeof " : word, 0];
};

/** Something to go on with: data, a detail or a method of what is before it, a callback's parameter, or a word. */
export type FormulaSuggestion = {
  /** What it writes from `start`, and where typing goes on in that. */
  readonly insert: string;
  readonly start: number;
  readonly caret: number;
} & (
  | { readonly item: ShownData }
  | { readonly method: Method }
  | { readonly word: FormulaWord }
  | {
      /** A detail's name, or a parameter's. */
      readonly name: string;
      readonly kind: string | undefined;
      /** It is the item a callback is given. */
      readonly each: boolean;
    }
);

/** The rest of a name the caret stands in, as JavaScript's names go. */
export const nameRest = /^[\p{ID_Continue}$]*/u;

/** The reads typed last, one after another, up to the caret. */
const readsTyped =
  /(?<![\p{ID_Continue}$.\])])[\p{ID_Start}_$][\p{ID_Continue}$]*(?:\??\.[\p{ID_Continue}$]*)*$/u;

/** Where data may be read next, with nothing typed yet. */
const readsNext = /(?:^|[\s(,!=<>&|?:+*/%[-]|\$\{)$/u;

/** The first name of an expression: what it starts from. */
const rootOf = (expression: string): string =>
  /[\p{ID_Start}_$][\p{ID_Continue}$]*/u.exec(expression)?.[0] ?? "";

/** Whether `expression` reads a name none may, after a `.` or in brackets. */
const isBlocked = (expression: string): boolean =>
  [
    ...expression.matchAll(
      /\.(?<name>[\p{ID_Continue}$]+)|\["(?<key>[^"\\]*)"\]/gu
    ),
  ].some(({ groups }) => blockedNames.has(groups?.name ?? groups?.key ?? ""));

/** `read` without its `?.`: two that read the same are then one. */
const plain = (read: string): string =>
  read.replaceAll(/\?\.(?=\[)|\?(?=\.)/gu, "");

/** `written`, a call, as only its name where one is `given` something there already; and how far from its end typing goes on. */
const callOf = (
  [written, back]: readonly [string, number],
  given: Given | undefined
): readonly [string, number] =>
  given !== undefined && written.includes("(")
    ? [written.split("(")[0] ?? "", 0]
    : [written, back];

/** The details and methods that go on from what `before` reads last, past its `.`. */
const membersAfter = (
  { member, typed }: NonNullable<ReturnType<typeof readFormula>>,
  given: Given | undefined
): FormulaSuggestion[] => {
  if (member?.owner === undefined) {
    return [];
  }
  const { start, link, owner } = member;
  const begins = (name: string): boolean =>
    name.toLowerCase().startsWith(typed.toLowerCase());
  /** Whether `method` may stand before what is given there already. */
  const fits = (method: Method): boolean => {
    if (given === undefined) {
      return true;
    }
    const rule = callbackMethods.get(methodName(method));
    if (rule === undefined) {
      return (
        methods[method][1].includes("(") &&
        given.parameters === undefined &&
        given.count <= methods[method][4]
      );
    }
    return acceptsCallback(rule, given.count, given.parameters);
  };
  // Past what may be missing, only `?.` is safe.
  const safe = owner.maybe ? "?." : link;
  return [
    // No detail is a function: none is called.
    ...Object.entries(given === undefined ? detailsIn(owner.type) : {})
      .filter(([name]) => begins(name))
      .map(([name, field]) => {
        const own = memberOf("", name);
        const insert = own.startsWith(".")
          ? `${safe}${name}`
          : `${safe === "?." ? safe : ""}${own}`;
        const kind = kindIn(field);
        return { name, kind, each: false, insert, start, caret: insert.length };
      }),
    ...methodsOf(owner)
      .filter((method) => begins(methodName(method)) && fits(method))
      .map((method) => {
        const [, call, end] = methods[method];
        const [written, back] = callOf([call, end], given);
        const insert = `${safe}${written}`;
        return { method, insert, start, caret: insert.length - back };
      }),
  ];
};

/**
 * What may come at `caret` in `text`, best first: the details and methods of
 * what is just read, then the parameters, data and words that go on from
 * what is typed there by how they are read, or data by a word of its name.
 * None once that is whole, unless `asked` for.
 */
export const formulaSuggestions = (
  text: string,
  caret: number,
  all: readonly ShownData[],
  asked = false
): readonly FormulaSuggestion[] => {
  const before = text.slice(0, caret);
  const data = all.filter(({ expression }) => !isBlocked(expression));
  const reading = readFormula(text, caret, data);
  if (reading === undefined || reading.names) {
    return [];
  }
  const { params, member } = reading;
  const given = givenIn(text.slice(caret).replace(nameRest, ""));
  if (given === "invalid") {
    return [];
  }
  const [typed = ""] = readsTyped.exec(before) ?? [];
  const query = typed.toLowerCase();
  const start = caret - typed.length;
  const starts =
    (query !== "" || (asked && readsNext.test(before))) &&
    // A name after a `.` and a space is still of what is before that.
    (member === undefined || member.start >= start);
  // Neither data nor a parameter is a function: none is called.
  const values = starts && given === undefined;
  // A callback's parameter of the same name hides data, and a word.
  const reads = values
    ? data.filter(
        ({ only, expression }) =>
          only !== "rule" && !params.has(rootOf(expression))
      )
    : [];
  const isOffered = (word: FormulaWord): boolean => {
    if (params.has(rootOf(word))) {
      return false;
    }
    if (given === undefined) {
      return true;
    }
    const rule = builtinOf(word);
    return (
      given.parameters === undefined &&
      (rule === undefined
        ? word === "typeof" && given.count === 1
        : given.count >= rule.min && given.count <= rule.max)
    );
  };
  /** How well `item` goes on from what is typed: its read, then a word of its name. */
  const rankOf = ({ expression, label }: ShownData): number => {
    if (expression.toLowerCase().startsWith(query)) {
      return 0;
    }
    const names = ` ${label} ${expression.replaceAll(".", " ")}`.toLowerCase();
    return names.includes(` ${query}`) ? 1 : 2;
  };
  const found: FormulaSuggestion[] = [0, 1].flatMap((rank) =>
    reads
      .filter((item) => rankOf(item) === rank)
      .map((item) => {
        const insert = whole(item.expression);
        return { item, insert, start, caret: insert.length };
      })
  );
  const written = ({ start: from, insert }: FormulaSuggestion): string =>
    plain(`${before.slice(0, from)}${insert}`);
  const taken = new Set(found.map(written));
  const items: FormulaSuggestion[] = [
    // A detail that is data of its own is offered as that.
    ...membersAfter(reading, given).filter((each) => !taken.has(written(each))),
    ...(values
      ? [...params].flatMap(([name, { type, each }]) =>
          name.toLowerCase().startsWith(query)
            ? [
                {
                  name,
                  kind: kindIn(type),
                  each,
                  insert: name,
                  start,
                  caret: name.length,
                },
              ]
            : []
        )
      : []),
    ...found,
    ...(starts
      ? words.filter(isOffered).flatMap((word) => {
          const [insert, back] = callOf(wordSnippet(word), given);
          return insert.toLowerCase().startsWith(query)
            ? [{ word, insert, start, caret: insert.length - back }]
            : [];
        })
      : []),
  ];
  const isWhole = items.some(
    (each) => each.insert === before.slice(each.start)
  );
  return isWhole && !asked ? [] : items;
};
