import type { ToolReach } from "@grasp-os/shared/connect";
import { canonicalJson, isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";

import { assignable } from "../common/descriptor-assignable.ts";
import {
  asRead,
  asSent,
  stillAnswers,
  stillTakes,
  unionMembers,
} from "../common/descriptor-change.ts";
import { allowsNull } from "../common/schema-fields.ts";
import type { ValueDescriptor } from "../common/value-descriptor.ts";
import { annotationKeywords } from "./contract-schema-check.ts";
import { readContractSchema } from "./contract-schema.ts";

// Whether a connector contract still serves the bindings made to it: the
// rule that decides when a contract's interface major rises. A binding
// names a contract at its major (`<connector>.<family>@<major>`); a change
// that keeps every binding of it served keeps the major, and any other
// raises it. What a change asks for (a tool's class rising, the input that
// selects its record, the mail rules it is held to) is no break: it is
// the admin's to approve again (`asksMore`), never a new major.
//
// Each action is compared as a binding reads it: the tool it runs (core
// holds a permission's actions to it), and its JSON Schemas read as value
// descriptors by the reader bindings use (contract-schema.ts), held to the
// rule every callee is (common/descriptor-change.ts: it takes every
// argument it took and answers only what a caller reads), and the string
// constraints a descriptor can't hold (`minLength`, `maxLength`,
// `pattern`, `format`) compared wherever a value of one schema stands in
// the other.
//
// Threat model, written before the code, and what holds each:
//
// - A break read as compatible, the dangerous side: a binding approved for
//   one shape keeps the same major while calls it makes are refused, or
//   answers it reads change, or it runs another tool. Nothing passes
//   unless proved: the descriptor rule is conservative
//   (descriptor-assignable.ts), and every way the comparison can't go on
//   is a break, never a pass: a schema that can't be read, an action gone,
//   string constraints or answer fields whose places don't line up.
// - A constraint enforced on every call that the comparison can't see:
//   the reader admits a few the descriptor drops (a `minimum` or a
//   `type` beside `anyOf`, `enum` or `const`, an array's bounds that
//   aren't counts), and the run-time check enforces them
//   (contract-schema-check.ts). A schema holding one is read here as
//   unreadable (`comparedInFull`), so it is a break.
// - Changes that each serve while together they break: an answer's
//   optional field left out, then answered again as something else. Each
//   version is compared with the one before it alone, so an answer's
//   declared fields only grow within a major (`undeclared`), and what
//   served the bindings of what served others' serves them too (tested
//   over every three versions the rule's table holds).
// - A compatible change read as a break, the annoying side: the major
//   rises and its bindings stop until rebuilt. Kept rare by comparing
//   what binds, not text: annotations (`description`, `title`, `default`,
//   `examples`, `$schema`) and the order of keys are never compared (a
//   descriptor holds neither, and string rules are read by keyword), a
//   union's members match in any order, and an action compared with
//   itself has no break (tested on every native action a binding can read).
// - Schemas that don't line up: a union reordered or its members changed,
//   a property moved under another, a nullable written as a list of types
//   or as a union. Descriptors are compared structurally, so order doesn't
//   matter there. String constraints and answer fields are compared by
//   shape: each member is paired with the members of the other side that
//   take its values, never by position, and where none does, or several do
//   and none proves it, while either side holds one, it is a break.
// - Keywords outside the allow-list (`$ref`, `oneOf`, `not`, a format it
//   doesn't check, and the rest): the reader refuses the schema, so no
//   binding can be made to the action, and a side that can't be read is a
//   break whichever way it is compared.
// - Hostile schemas, from a client's own connector: no reference is
//   followed (`$ref` is refused), the reader bounds depth (32) and
//   compiles each pattern once, a schema is read from its canonical JSON
//   text, so a cycle or a depth past what that text can be written at
//   makes it unreadable, and every walk here is over the copy parsed from
//   that text, never the caller's object, bounded by the same depth. Size
//   is the caller's to bound, as it bounds a manifest.

/** One action of a contract, as compared: what a binding reads of it. */
export interface RecordedAction {
  /** The connector's tool, e.g. `drive.files.list`. */
  readonly tool: string;
  readonly readOnly: boolean;
  readonly reach: ToolReach;
  /** The input property that selects its record, or null for none. */
  readonly resource: string | null;
  /** The mail rules it is held to (the manifest's `mail`), or null. */
  readonly mail: Json;
  readonly answersFile: boolean;
  readonly takesFiles: boolean;
  /** Its input's JSON Schema. */
  readonly input: Json;
  /** Its output's JSON Schema. */
  readonly output: Json;
}

/** A contract, with each action a binding can read. */
export interface RecordedContract {
  readonly actions: Readonly<Record<string, RecordedAction>>;
}

/** Why a contract no longer serves its bindings at the same major. */
export interface ContractBreak {
  /** The action, by its name in the contract. */
  readonly action: string;
  /**
   * Where: `input` or `output` and the property path in it
   * (`input.end.dateTime`, `[]` for an array's items, `{}` for a map's
   * values), what of the action itself (`tool`, `answersFile`), or empty
   * for the action as a whole.
   */
  readonly path: string;
  readonly why: string;
}

/** What a change asks an admin to approve again, of one action. */
export interface ContractAsk {
  readonly action: string;
  readonly why: string;
}

/** One place where a comparison found something. */
interface Found {
  readonly path: string;
  readonly why: string;
}

/** A schema of an action, read: its descriptor, and the JSON it was read from. */
interface ReadSide {
  readonly descriptor: ValueDescriptor;
  readonly schema: Json;
}

/** A schema as it is walked here. */
type Schema = Readonly<Record<string, Json | undefined>>;

/** The keywords a descriptor can't hold, compared by place. */
const residualKeywords = [
  "pattern",
  "format",
  "minLength",
  "maxLength",
] as const;
type ResidualKeyword = (typeof residualKeywords)[number];

/** Orders keys by their code units, as the same on every machine. */
const byCodeUnits = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};

const isList = (value: Json | undefined): value is readonly Json[] =>
  Array.isArray(value);

/** The JSON types a schema's `type` names: each of a list, or the one. */
const typesOf = (type: Json | undefined): readonly Json[] =>
  isList(type) ? type : [type ?? null];

/** Each JSON type a constant may be of, and whether a value is of it. */
const scalarTypes: Readonly<Record<string, (value: Json) => boolean>> = {
  string: (value) => typeof value === "string",
  number: (value) => typeof value === "number",
  integer: (value) => typeof value === "number" && Number.isInteger(value),
  boolean: (value) => typeof value === "boolean",
  null: (value) => value === null,
};

/** Whether `type` admits `value`, as the run-time check reads it. */
const typeAdmits = (type: Json | undefined, value: Json): boolean =>
  typesOf(type).some(
    (each) =>
      typeof each === "string" &&
      Object.hasOwn(scalarTypes, each) &&
      scalarTypes[each]?.(value) === true
  );

/** Whether an array's bound is absent or a count, the one the reader reads. */
const isCount = (value: Json | undefined): boolean =>
  typeof value !== "number" || (Number.isSafeInteger(value) && value >= 0);

/** Whether `type` names no type twice, which says nothing more. */
const namesEachTypeOnce = (type: Json | undefined): boolean =>
  !isList(type) || new Set(type).size === type.length;

/**
 * Whether every constraint of `schema`, at every depth, is one this rule
 * compares: one its descriptor holds, or a string rule on a typed schema.
 * The reader admits a few more, which the run-time check enforces
 * (contract-schema-check.ts) and the descriptor drops: any constraint
 * beside `const` but a `type` that admits the constant, beside `enum` but
 * a `type` that admits a string, and beside `anyOf` at all, and an
 * array's `minItems` or `maxItems` that isn't a count. Only that is
 * refused here, and a `type` that names one type twice, which would be
 * compared once for each; what the reader reads alone is left as it is.
 */
const comparedInFull = (schema: Json | undefined): boolean =>
  isRecord(schema) &&
  namesEachTypeOnce(schema.type) &&
  // oxlint-disable-next-line no-use-before-define -- a schema nests in itself
  keywordsCompared(schema);

/** Whether the keywords of `schema`, one schema, are all compared. */
const keywordsCompared = (schema: Schema): boolean => {
  const { anyOf, type, items, properties, additionalProperties } = schema;
  const keywords = Object.keys(schema).filter(
    (key) => !annotationKeywords.has(key)
  );
  const only = (...allowed: readonly string[]): boolean =>
    keywords.every((key) => allowed.includes(key));
  if (Object.hasOwn(schema, "const")) {
    return (
      only("const") ||
      (only("const", "type") && typeAdmits(type, schema.const ?? null))
    );
  }
  if (isList(schema.enum)) {
    // Its values are strings, or the reader refuses it.
    return only("enum") || (only("enum", "type") && typeAdmits(type, ""));
  }
  if (isList(anyOf)) {
    return only("anyOf") && anyOf.every(comparedInFull);
  }
  const types = typesOf(type);
  const arrayCompared =
    !types.includes("array") ||
    (isCount(schema.minItems) &&
      isCount(schema.maxItems) &&
      comparedInFull(items));
  if (!types.includes("object")) {
    return arrayCompared;
  }
  if (isRecord(additionalProperties)) {
    return arrayCompared && comparedInFull(additionalProperties);
  }
  return (
    arrayCompared &&
    (!isRecord(properties) || Object.values(properties).every(comparedInFull))
  );
};

/**
 * `schema` read as a binding reads it, or undefined when it can't be: a
 * keyword outside the allow-list, a reference, a depth past the reader's,
 * a value no JSON text holds (a cycle), or a constraint this rule can't
 * compare (`comparedInFull`). What is kept is the copy parsed from the
 * text that was read, never `schema` itself.
 */
const readSide = (schema: Json): ReadSide | undefined => {
  let text: string;
  try {
    text = canonicalJson(schema);
  } catch {
    return undefined;
  }
  const read = readContractSchema(text);
  if (read === undefined) {
    return undefined;
  }
  // SAFETY: canonical JSON text parses to the JSON it was made of.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const parsed = JSON.parse(text) as Json;
  return comparedInFull(parsed)
    ? { descriptor: read.schema.descriptor, schema: parsed }
    : undefined;
};

/** The words a broken side is described in. */
interface Words {
  /** A property the other side doesn't have. */
  readonly gone: string;
  /** A property required now that may be left out. */
  readonly required: string;
  /** A null that isn't allowed. */
  readonly null: string;
  /** Anything else that can't be proved. */
  readonly other: string;
}

/** An input, compared from what callers send to what it takes now. */
const inputWords: Words = {
  gone: "isn't taken any more",
  required: "is required now",
  null: "no longer takes null",
  other: "takes less than it did",
};

/** An output, compared from what it answers now to what callers read. */
const outputWords: Words = {
  gone: "is answered differently",
  required: "may be missing now",
  null: "may be null now",
  other: "may answer what it didn't",
};

/**
 * Where `from` isn't assignable to `to` (descriptor-assignable.ts), as
 * property paths under `path`: the verdict is `assignable`'s alone, and
 * this only names the places, as deep as a property, an array's items or
 * a map's values lead. Where it can't name a deeper one, it names `path`.
 */
const located = (
  from: ValueDescriptor,
  to: ValueDescriptor,
  path: string,
  words: Words
): Found[] => {
  if (assignable(from, to)) {
    return [];
  }
  if (from.nullable && !allowsNull(to)) {
    return [{ path, why: words.null }];
  }
  if (from.kind === "object" && to.kind === "object") {
    const found: Found[] = Object.keys(from.fields)
      .filter((name) => !Object.hasOwn(to.fields, name))
      .map((name) => ({ path: `${path}.${name}`, why: words.gone }));
    for (const [name, field] of Object.entries(to.fields)) {
      const at = `${path}.${name}`;
      const was = Object.hasOwn(from.fields, name)
        ? from.fields[name]
        : undefined;
      if (was === undefined || was.presence === "optional") {
        if (field.presence === "required") {
          found.push({ path: at, why: words.required });
        } else if (was !== undefined) {
          found.push(...located(was, field, at, words));
        }
      } else {
        found.push(...located(was, field, at, words));
      }
    }
    return found.length > 0 ? found : [{ path, why: words.other }];
  }
  if (
    from.kind === "array" &&
    to.kind === "array" &&
    !assignable(from.item, to.item)
  ) {
    return located(from.item, to.item, `${path}[]`, words);
  }
  if (
    from.kind === "record" &&
    to.kind === "record" &&
    !assignable(from.value, to.value)
  ) {
    return located(from.value, to.value, `${path}{}`, words);
  }
  return [{ path, why: words.other }];
};

/** A number a schema holds under `key`, if it holds one. */
const numberAt = (schema: Schema, key: string): number | undefined => {
  const value = schema[key];
  return typeof value === "number" ? value : undefined;
};

/**
 * The string constraints `narrow` holds that `wide` doesn't hold as
 * loosely: a value `wide` takes that `narrow` may refuse. A pattern or a
 * format is the same one or a break: no pattern is proved to contain
 * another.
 */
const tightened = (narrow: Schema, wide: Schema): ResidualKeyword[] =>
  residualKeywords.filter((keyword) => {
    if (keyword === "pattern" || keyword === "format") {
      return narrow[keyword] !== undefined && narrow[keyword] !== wide[keyword];
    }
    const tight = numberAt(narrow, keyword);
    const loose = numberAt(wide, keyword);
    if (tight === undefined) {
      return false;
    }
    if (loose === undefined) {
      return true;
    }
    return keyword === "minLength" ? tight > loose : tight < loose;
  });

/** Whether `schema` holds a string constraint anywhere in it. */
const holdsResidual = (schema: Json | undefined): boolean => {
  if (!isRecord(schema)) {
    return false;
  }
  const { properties, items, additionalProperties, anyOf } = schema;
  return (
    residualKeywords.some((keyword) => schema[keyword] !== undefined) ||
    (isRecord(properties) &&
      Object.values(properties).some((property) => holdsResidual(property))) ||
    holdsResidual(items) ||
    holdsResidual(additionalProperties) ||
    (isList(anyOf) && anyOf.some((member) => holdsResidual(member)))
  );
};

/** What a tightened constraint breaks, by side. */
const residualWords: Readonly<
  Record<"input" | "output", Readonly<Record<ResidualKeyword, string>>>
> = {
  input: {
    pattern: "must match a pattern it didn't have to",
    format: "must be in a format it didn't have to",
    minLength: "must be longer than it had to be",
    maxLength: "must be shorter than it could be",
  },
  output: {
    pattern: "may no longer match the pattern it promised",
    format: "may no longer be in the format it promised",
    minLength: "may be shorter than it promised",
    maxLength: "may be longer than it promised",
  },
};

/** `items` once each, by `key`: a union member written twice is one. */
const distinct = <Item>(
  items: readonly Item[],
  key: (item: Item) => string
): Item[] => {
  const seen = new Set<string>();
  return items.filter((item) => {
    const of = key(item);
    if (seen.has(of)) {
      return false;
    }
    seen.add(of);
    return true;
  });
};

/** The members of a schema, at any depth, before each is told apart. */
const allMembersOf = (schema: Json | undefined): Schema[] => {
  if (!isRecord(schema)) {
    return [];
  }
  const { anyOf, type } = schema;
  if (isList(anyOf)) {
    return anyOf.flatMap(allMembersOf);
  }
  if (isList(type) && !Object.hasOwn(schema, "const") && !isList(schema.enum)) {
    return type.map((each) => ({ ...schema, type: each }));
  }
  return [schema];
};

/**
 * The schemas a value of `schema` is one of: a union's members, at any
 * depth, and a schema of several types as one schema of each, so members
 * are paired by what they are, never by where they stand. A member
 * written twice is one, so a repeated one is compared once.
 */
const membersOf = (schema: Json | undefined): Schema[] =>
  distinct(allMembersOf(schema), canonicalJson);

/** `descriptor`'s members, a union's at any depth, each once. */
const descriptorMembers = (descriptor: ValueDescriptor): ValueDescriptor[] =>
  distinct(unionMembers(descriptor), (member) => JSON.stringify(member));

/** A member's descriptor, read as the whole schema is. */
const descriptorOf = (schema: Schema): ValueDescriptor | undefined =>
  readContractSchema(canonicalJson(schema))?.schema.descriptor;

/**
 * Whether a value of `wide` stands in `narrow`, two members (never
 * nullable: a null is a member of its own), by side: what a caller sends
 * of `wide` (the input before) is taken by `narrow` (the input now); what
 * `wide` answers (the output now) is read as `narrow` (the output before)
 * is, beside the members of its union (`siblings`): a field one of them
 * holds, at any depth, is never read past.
 */
const standsIn = (
  wide: ValueDescriptor,
  narrow: ValueDescriptor,
  side: "input" | "output",
  siblings: readonly ValueDescriptor[]
): boolean =>
  side === "input"
    ? assignable(asSent(wide), narrow)
    : assignable(asRead(wide, narrow, siblings), narrow);

const unmatched =
  "has string rules where its shapes don't line up, so nothing of it can be proved";

/**
 * The string constraints `narrow` holds tighter than `wide` for a value of
 * `wide`, which `narrow` must take: each member of `wide` (`membersOf`) is
 * compared with each member of `narrow` its values stand in, and is
 * served by the first of those that holds nothing tighter. Where none
 * is, the one it stands in names what is tighter; where it stands in none, or in
 * several and none serves, while either holds a string rule, nothing can
 * be proved: a break. A member of `narrow` no value of `wide` stands in
 * takes nothing a caller sent, or answers nothing a caller read.
 */
const residualBreaks = (
  narrow: Json | undefined,
  wide: Json | undefined,
  path: string,
  side: "input" | "output"
): Found[] => {
  if (!holdsResidual(narrow) && !holdsResidual(wide)) {
    return [];
  }
  const narrowMembers = membersOf(narrow).map((schema) => ({
    schema,
    descriptor: descriptorOf(schema),
  }));
  const narrowHolds = narrowMembers.some(({ schema }) => holdsResidual(schema));
  const siblings = narrowMembers.flatMap(({ descriptor }) =>
    descriptor === undefined ? [] : [descriptor]
  );
  return membersOf(wide).flatMap((member): Found[] => {
    const descriptor = descriptorOf(member);
    // A null holds no string.
    if (descriptor?.kind === "null") {
      return [];
    }
    const each: Found[][] = [];
    for (const candidate of narrowMembers) {
      if (
        descriptor !== undefined &&
        candidate.descriptor !== undefined &&
        standsIn(descriptor, candidate.descriptor, side, siblings)
      ) {
        // oxlint-disable-next-line no-use-before-define -- a schema nests in itself
        const found = placeBreaks(candidate.schema, member, path, side);
        if (found.length === 0) {
          return [];
        }
        each.push(found);
      }
    }
    const [only] = each;
    if (each.length === 1 && only !== undefined) {
      return only;
    }
    if (!holdsResidual(member) && !narrowHolds) {
      return [];
    }
    // Its values stand in no member, so the descriptors break here
    // already: the one member of its kind, if one, names where deeper.
    const sameKind = narrowMembers.filter(
      (candidate) =>
        candidate.descriptor !== undefined &&
        candidate.descriptor.kind === descriptor?.kind
    );
    const [kin] = sameKind;
    const deeper =
      each.length === 0 && sameKind.length === 1 && kin !== undefined
        ? // oxlint-disable-next-line no-use-before-define -- a schema nests in itself
          placeBreaks(kin.schema, member, path, side)
        : [];
    return deeper.length > 0 ? deeper : [{ path, why: unmatched }];
  });
};

/**
 * The string constraints `narrow` holds tighter than `wide`, two members
 * of one shape: at the place itself when `narrow` is a string (a string
 * rule constrains nothing else), then at each property both name, an
 * array's items and a map's values. A property only one names is the
 * descriptors' to judge: a caller sends none `wide` doesn't name, and an
 * answer's field gone is a break of its own (`undeclared`).
 */
const placeBreaks = (
  narrow: Schema,
  wide: Schema,
  path: string,
  side: "input" | "output"
): Found[] => {
  const found: Found[] =
    narrow.type === "string"
      ? tightened(narrow, wide).map((keyword) => ({
          path,
          why: residualWords[side][keyword],
        }))
      : [];
  if (narrow.type === "object" && wide.type === "object") {
    const narrowProperties = narrow.properties;
    const wideProperties = wide.properties;
    if (isRecord(narrowProperties) && isRecord(wideProperties)) {
      for (const name of Object.keys(narrowProperties).toSorted(byCodeUnits)) {
        if (Object.hasOwn(wideProperties, name)) {
          found.push(
            ...residualBreaks(
              narrowProperties[name],
              wideProperties[name],
              `${path}.${name}`,
              side
            )
          );
        }
      }
    }
    found.push(
      ...residualBreaks(
        narrow.additionalProperties,
        wide.additionalProperties,
        `${path}{}`,
        side
      )
    );
  }
  if (narrow.type === "array" && wide.type === "array") {
    found.push(...residualBreaks(narrow.items, wide.items, `${path}[]`, side));
  }
  return found;
};

/** What breaks between two reads of one action's input. */
const inputBreaks = (before: ReadSide, after: ReadSide): Found[] => [
  ...(stillTakes(before.descriptor, after.descriptor)
    ? []
    : located(
        asSent(before.descriptor),
        after.descriptor,
        "input",
        inputWords
      )),
  // A caller sends what `before` took: `after` may not take less.
  ...residualBreaks(after.schema, before.schema, "input", "input"),
];

/** Whether `descriptor` declares an object's field anywhere in it. */
const declaresField = (descriptor: ValueDescriptor): boolean => {
  if (descriptor.kind === "object") {
    return Object.keys(descriptor.fields).length > 0;
  }
  if (descriptor.kind === "array") {
    return declaresField(descriptor.item);
  }
  if (descriptor.kind === "record") {
    return declaresField(descriptor.value);
  }
  if (descriptor.kind === "union") {
    return descriptor.members.some(declaresField);
  }
  return false;
};

/** `descriptor` as one value of it, null and presence aside. */
const bare = (descriptor: ValueDescriptor): ValueDescriptor => ({
  ...descriptor,
  nullable: false,
  presence: "required",
});

const unmatchedFields =
  "has fields in a union that doesn't line up, so nothing of it can be proved";

/**
 * The fields of an answer `before` declares and `after` doesn't, at each
 * place both have: a field both name, an array's items, a map's values,
 * and a union's member paired with each member of `after` that answers
 * only what a caller reading it, beside its siblings, reads, never by
 * position: the first that still declares all it did serves it.
 * Leaving out an optional field serves the callers of `before`, but
 * forgets what it promised of it: a later version could answer it again
 * as something else, and serve `after`'s callers while breaking
 * `before`'s. So it is a break, and every version of a major promises at
 * least what the first did. Where a member declaring a field has one
 * such member, what it no longer declares is named; where it has none
 * while `after` still answers its kind, or several and none serves it,
 * that is a break too: nothing can be proved of it.
 */
const undeclared = (
  before: ValueDescriptor,
  after: ValueDescriptor,
  path: string
): Found[] => {
  if (before.kind === "union" || after.kind === "union") {
    const was = descriptorMembers(before);
    const now = descriptorMembers(after);
    return was.flatMap((member) => {
      if (!declaresField(member)) {
        return [];
      }
      const read = bare(member);
      const each: Found[][] = [];
      for (const candidate of now) {
        if (assignable(asRead(bare(candidate), read, was), read)) {
          const found = undeclared(member, candidate, path);
          if (found.length === 0) {
            return [];
          }
          each.push(found);
        }
      }
      // Nothing of its kind answered any more: a later version answering
      // it again answers what `after` didn't, a break of its own.
      if (each.length === 0 && !now.some(({ kind }) => kind === member.kind)) {
        return [];
      }
      const [only] = each;
      return each.length === 1 && only !== undefined
        ? only
        : [{ path, why: unmatchedFields }];
    });
  }
  if (before.kind === "object" && after.kind === "object") {
    return Object.keys(before.fields)
      .toSorted(byCodeUnits)
      .flatMap((name) => {
        const was = before.fields[name];
        const now = Object.hasOwn(after.fields, name)
          ? after.fields[name]
          : undefined;
        if (was === undefined) {
          return [];
        }
        return now === undefined
          ? [{ path: `${path}.${name}`, why: "isn't promised any more" }]
          : undeclared(was, now, `${path}.${name}`);
      });
  }
  if (before.kind === "array" && after.kind === "array") {
    return undeclared(before.item, after.item, `${path}[]`);
  }
  if (before.kind === "record" && after.kind === "record") {
    return undeclared(before.value, after.value, `${path}{}`);
  }
  // Another kind: whether it still serves is `assignable`'s alone.
  return [];
};

/** What breaks between two reads of one action's output. */
const outputBreaks = (before: ReadSide, after: ReadSide): Found[] => {
  const found = stillAnswers(before.descriptor, after.descriptor)
    ? []
    : located(
        asRead(after.descriptor, before.descriptor),
        before.descriptor,
        "output",
        outputWords
      );
  // A field the answer no longer has at all is named once, as missing.
  const named = new Set(found.map(({ path }) => path));
  return [
    ...found,
    ...undeclared(before.descriptor, after.descriptor, "output").filter(
      ({ path }) => !named.has(path)
    ),
    // A caller relies on what `before` promised: `after` may not promise
    // less.
    ...residualBreaks(before.schema, after.schema, "output", "output"),
  ];
};

/** What breaks between two records of one action. */
const actionBreaks = (was: RecordedAction, now: RecordedAction): Found[] => {
  const found: Found[] = [];
  // Core holds a permission's actions to the tool each runs: another one
  // is refused for every App bound to it.
  if (now.tool !== was.tool) {
    found.push({ path: "tool", why: "runs another tool" });
  }
  if (was.answersFile && !now.answersFile) {
    found.push({ path: "answersFile", why: "no longer answers a file" });
  }
  if (was.takesFiles && !now.takesFiles) {
    found.push({ path: "takesFiles", why: "no longer takes files" });
  }
  const sides = [
    ["input", was.input, now.input, inputBreaks],
    ["output", was.output, now.output, outputBreaks],
  ] as const;
  for (const [side, before, after, breaks] of sides) {
    const read = readSide(before);
    const readNow = readSide(after);
    if (read === undefined || readNow === undefined) {
      found.push({
        path: side,
        why: "can't be read, so nothing of it can be proved",
      });
    } else {
      found.push(...breaks(read, readNow));
    }
  }
  // The same place may break both ways (its descriptor and its string
  // rules), or for several members of one union: named once each.
  const seen = new Set<string>();
  return found.filter(({ path, why }) => {
    const key = JSON.stringify([path, why]);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

/** The actions of `contract`, in code-unit order. */
const sortedActions = (
  contract: RecordedContract
): [string, RecordedAction][] =>
  Object.entries(contract.actions).toSorted(([a], [b]) => byCodeUnits(a, b));

/**
 * Why `after` no longer serves every binding made to `before` at the same
 * major, each naming its action and the property path: none when it does.
 * An action added breaks nothing; one gone, or one that runs another
 * tool, whose input takes less or whose output may answer what it didn't,
 * breaks the contract.
 */
export const contractBreaks = (
  before: RecordedContract,
  after: RecordedContract
): ContractBreak[] =>
  sortedActions(before).flatMap(([action, was]) => {
    const now = Object.hasOwn(after.actions, action)
      ? after.actions[action]
      : undefined;
    if (now === undefined) {
      return [{ action, path: "", why: "is gone" }];
    }
    return actionBreaks(was, now).map(({ path, why }) => ({
      action,
      path,
      why,
    }));
  });

/**
 * The reaches each reach holds (shared/connect.ts, `ToolReach`): a move
 * to one of them reaches nothing it didn't, so it asks nothing. Reach is
 * no line from less to more, so every other move asks:
 *
 *   from \ to      own    company  others  conversations
 *   own            -      asks     asks    asks
 *   company        none   -        asks    asks
 *   others         asks   asks     -       asks
 *   conversations  asks   asks     asks    -
 *
 * A tool that can reach the person's own or what the company keeps says
 * `company`, so `company` holds `own`. Reaching others holds nothing of
 * the person's own or the company's (sending a mail reaches its
 * recipients), reading what others said in the person's conversations
 * neither reaches them nor holds the rest, and nothing holds either of
 * those. Whether a tool's class is on is checked on every call apart
 * from this.
 */
const reachHolds: Readonly<Record<ToolReach, readonly ToolReach[]>> = {
  own: [],
  company: ["own"],
  others: [],
  conversations: [],
};

/** Whether `a` and `b` are the same JSON; one no JSON text holds is never. */
const sameJson = (a: Json, b: Json): boolean => {
  try {
    return canonicalJson(a) === canonicalJson(b);
  } catch {
    return false;
  }
};

/**
 * What of `after` asks an admin to approve again a binding they approved
 * for `before`, by action (an action both have): a read that changes
 * something now, a tool that reaches what it didn't (`reachHolds`),
 * another input selecting its record, or other mail rules. None of it is
 * a break: the major stays.
 */
export const asksMore = (
  before: RecordedContract,
  after: RecordedContract
): ContractAsk[] =>
  sortedActions(before).flatMap(([action, was]) => {
    const now = Object.hasOwn(after.actions, action)
      ? after.actions[action]
      : undefined;
    if (now === undefined) {
      return [];
    }
    const asks: string[] = [];
    if (was.readOnly && !now.readOnly) {
      asks.push("changes something now, where it only read");
    }
    if (now.reach !== was.reach && !reachHolds[was.reach].includes(now.reach)) {
      asks.push("reaches what it didn't");
    }
    if (now.resource !== was.resource) {
      asks.push("selects its record by another input");
    }
    if (!sameJson(now.mail, was.mail)) {
      asks.push("is held to other mail rules");
    }
    return asks.map((why) => ({ action, why }));
  });
