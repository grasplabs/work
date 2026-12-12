import type { ToolReach } from "@grasp-os/shared/connect";
import { canonicalJson, isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";

import {
  asRead,
  asSent,
  partners,
  servedBy,
  stillAnswers,
  stillTakes,
} from "../common/descriptor-change.ts";
import { allowsNull } from "../common/schema-fields.ts";
import { pairedMembers } from "../common/union-members.ts";
import type { Told } from "../common/union-members.ts";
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
// `pattern`, `format`) compared place by place. A union is compared
// member by member where its callers tell its members apart, by JSON kind
// or by a tag field (common/union-members.ts), and otherwise only as a
// whole: the same members, or a break.
//
// Threat model, written before the code, and what holds each:
//
// - A break read as compatible, the dangerous side: a binding approved for
//   one shape keeps the same major while calls it makes are refused, or
//   answers it reads change, or it runs another tool. Nothing passes
//   unless proved: the descriptor rule is conservative
//   (descriptor-assignable.ts), and every way the comparison can't go on
//   is a break, never a pass: a schema that can't be read, an action gone,
//   a union whose members can't be told apart that changed at all.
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
//   descriptor holds neither, and string rules are read by keyword), the
//   members of a union told apart match in any order, a nullable written
//   as a list of types or as a union is the same, and an action compared
//   with itself has no break (tested on every native action a binding can
//   read). A union whose members can't be told apart breaks on any change,
//   reordering included.
// - Members of a union that overlap: a caller can't tell which one a
//   value is, so it can't be proved what it reads of a value of another.
//   Such a union is never compared member by member, and so never read
//   past a field one member names and another doesn't.
// - Keywords outside the allow-list (`$ref`, `oneOf`, `not`, a format it
//   doesn't check, and the rest): the reader refuses the schema, so no
//   binding can be made to the action, and a side that can't be read is a
//   break whichever way it is compared.
// - Hostile schemas, from a client's own connector: no reference is
//   followed (`$ref` is refused), the reader bounds depth (32) and
//   compiles each pattern once, a schema is read from its canonical JSON
//   text, so a cycle or a depth past what that text can be written at
//   makes it unreadable, and every walk here is over the copy parsed from
//   that text, never the caller's object, bounded by the same depth. No
//   member is tried against several, so the comparison is linear in the
//   schema's size, times its depth at most (tested on a union of 2,000
//   members and on eight arrays four deep). Size is the caller's to bound,
//   as it bounds a manifest.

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

/**
 * A schema of an action, read: its descriptor, and the JSON it was read
 * from, without annotations.
 */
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

/**
 * Whether every constraint of `schema`, at every depth, is one this rule
 * compares: one its descriptor holds, or a string rule on a typed schema.
 * The reader admits a few more, which the run-time check enforces
 * (contract-schema-check.ts) and the descriptor drops: any constraint
 * beside `const` but a `type` that admits the constant, beside `enum` but
 * a `type` that admits a string, and beside `anyOf` at all, and an
 * array's `minItems` or `maxItems` that isn't a count. Only that is
 * refused here; what the reader reads alone is left as it is.
 */
const comparedInFull = (schema: Json | undefined): boolean => {
  if (!isRecord(schema)) {
    return false;
  }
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
 * `schema` without annotations, at every schema position: a property's
 * schema, an array's items, a map's values and a union's members. Data
 * (`const`, `enum`, `required`) is kept as it is, so a property named
 * like an annotation is never dropped.
 */
const withoutAnnotations = (schema: Json): Json => {
  if (!isRecord(schema)) {
    return schema;
  }
  const plain: Record<string, Json> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (value === undefined || annotationKeywords.has(key)) {
      continue;
    }
    if (key === "properties" && isRecord(value)) {
      const properties: Record<string, Json> = {};
      for (const [name, property] of Object.entries(value)) {
        if (property !== undefined) {
          properties[name] = withoutAnnotations(property);
        }
      }
      plain[key] = properties;
    } else if (
      (key === "items" || key === "additionalProperties") &&
      isRecord(value)
    ) {
      plain[key] = withoutAnnotations(value);
    } else if (key === "anyOf" && isList(value)) {
      plain[key] = value.map(withoutAnnotations);
    } else {
      plain[key] = value;
    }
  }
  return plain;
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
    ? { descriptor: read.schema.descriptor, schema: withoutAnnotations(parsed) }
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

/** Why a union whose members can't be told apart breaks. */
const untold =
  "its members can't be told apart, so any change needs a new major";

/** Whether `from` or `to` is a union whose members can't be told apart. */
const untoldUnion = (from: ValueDescriptor, to: ValueDescriptor): boolean =>
  (from.kind === "union" || to.kind === "union") &&
  partners(from, to) === undefined;

/**
 * Where `from` isn't served by `to` (descriptor-change.ts, `servedBy`),
 * as property paths under `path`: the verdict is `servedBy`'s alone, and
 * this only names the places, as deep as a property, an array's items or
 * a map's values lead. Where it can't name a deeper one, it names `path`,
 * and a union there whose members can't be told apart says so.
 */
const located = (
  from: ValueDescriptor,
  to: ValueDescriptor,
  path: string,
  words: Words
): Found[] => {
  if (servedBy(from, to)) {
    return [];
  }
  if (from.nullable && !allowsNull(to)) {
    return [{ path, why: words.null }];
  }
  if (untoldUnion(from, to)) {
    return [{ path, why: untold }];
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
    !servedBy(from.item, to.item)
  ) {
    return located(from.item, to.item, `${path}[]`, words);
  }
  if (
    from.kind === "record" &&
    to.kind === "record" &&
    !servedBy(from.value, to.value)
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

/**
 * The schemas a value of `schema` is one of: a union's members, at any
 * depth, and a schema of several types as one schema of each, null aside
 * (it holds no string), as the reader reads them.
 */
const membersOf = (schema: Json | undefined): Schema[] => {
  if (!isRecord(schema)) {
    return [];
  }
  const { anyOf, type } = schema;
  if (isList(anyOf)) {
    return anyOf.flatMap(membersOf);
  }
  if (isList(type) && !Object.hasOwn(schema, "const") && !isList(schema.enum)) {
    return type.flatMap((each) => membersOf({ ...schema, type: each }));
  }
  return type === "null" ? [] : [schema];
};

/** The JSON kind a caller tests a value of `schema`, one type, by, if one. */
const kindOf = (schema: Schema): string | undefined => {
  if (Object.hasOwn(schema, "const")) {
    const value = schema.const ?? null;
    return value === null ? "null" : typeof value;
  }
  if (isList(schema.enum)) {
    return "string";
  }
  const { type } = schema;
  if (type === "integer") {
    return "number";
  }
  // No type: any JSON.
  return typeof type === "string" ? type : undefined;
};

/** `schema`, a member of a union, as a caller tells it apart. */
const told = (schema: Schema): Told<Schema> => {
  const tags = new Map<string, readonly string[]>();
  const { properties, required } = schema;
  if (schema.type === "object" && isRecord(properties) && isList(required)) {
    for (const name of required.filter((each) => typeof each === "string")) {
      const field = Object.hasOwn(properties, name)
        ? properties[name]
        : undefined;
      if (isRecord(field) && Object.hasOwn(field, "const")) {
        const value = field.const ?? null;
        if (value !== null) {
          tags.set(name, [JSON.stringify(value)]);
        }
      } else if (isRecord(field) && isList(field.enum)) {
        tags.set(
          name,
          field.enum.map((value) => JSON.stringify(value))
        );
      }
    }
  }
  return { member: schema, kind: kindOf(schema), tags };
};

/**
 * The string constraints `narrow` holds tighter than `wide` for a value of
 * `wide`, which `narrow` must take. Where either is a union, each member
 * of `wide` is compared with the member of `narrow` told apart the same
 * way (union-members.ts); one with none, or two members of other kinds,
 * are the descriptors' to judge. A union whose members can't be told
 * apart is the same members or a break.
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
  const narrowMembers = membersOf(narrow);
  const wideMembers = membersOf(wide);
  const [narrowOnly] = narrowMembers;
  const [wideOnly] = wideMembers;
  if (
    narrowMembers.length === 1 &&
    wideMembers.length === 1 &&
    narrowOnly !== undefined &&
    wideOnly !== undefined
  ) {
    // Of another kind, it is the descriptors' to judge.
    return kindOf(narrowOnly) === kindOf(wideOnly)
      ? // oxlint-disable-next-line no-use-before-define -- a schema nests in itself
        placeBreaks(narrowOnly, wideOnly, path, side)
      : [];
  }
  const wideTold = wideMembers.map(told);
  const narrowTold = narrowMembers.map(told);
  const pairs = pairedMembers(wideTold, narrowTold);
  if (pairs === undefined) {
    // A union of either side whose members can't be told apart is the
    // same members or a break; a member alone is no union, and one the
    // other's can't be paired with is the descriptors' to judge.
    const untoldSide = [wideTold, narrowTold].some(
      (members) =>
        members.length > 1 && pairedMembers(members, members) === undefined
    );
    const same =
      wideMembers.map((member) => canonicalJson(member)).join(",") ===
      narrowMembers.map((member) => canonicalJson(member)).join(",");
    return untoldSide && !same ? [{ path, why: untold }] : [];
  }
  return pairs.flatMap(([member, partner]) =>
    partner === undefined
      ? []
      : // oxlint-disable-next-line no-use-before-define -- a schema nests in itself
        placeBreaks(partner, member, path, side)
  );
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

/**
 * The fields of an answer `before` declares and `after` doesn't, at each
 * place both have: a field both name, an array's items, a map's values,
 * and a union's member paired with the member of `after` told apart the
 * same way (union-members.ts). Leaving out an optional field serves the
 * callers of `before`, but forgets what it promised of it: a later
 * version could answer it again as something else, and serve `after`'s
 * callers while breaking `before`'s. So it is a break, and every version
 * of a major promises at least what the first did. A member gone is no
 * forgetting: a later version answering it again answers what `after`
 * didn't, a break of its own. A union whose members can't be told apart
 * serves only as the same union, which forgets nothing.
 */
const undeclared = (
  before: ValueDescriptor,
  after: ValueDescriptor,
  path: string
): Found[] => {
  if (before.kind === "union" || after.kind === "union") {
    return (partners(before, after) ?? []).flatMap(([member, partner]) =>
      partner === undefined ? [] : undeclared(member, partner, path)
    );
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
  // Another kind: whether it still serves is `servedBy`'s alone.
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
