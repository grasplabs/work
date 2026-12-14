import { toolReachSchema } from "@grasp-os/shared/connect";
import type { ToolReach } from "@grasp-os/shared/connect";
import { canonicalJson, isPlainObject, isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { z } from "zod";

import {
  asRead,
  asSent,
  membersOf as descriptorMembers,
  partners,
  servedBy,
  stillAnswers,
  stillTakes,
  told,
} from "../common/descriptor-change.ts";
import { allowsNull } from "../common/schema-fields.ts";
import { pairedMembers, sameMembers } from "../common/union-members.ts";
import type { Told } from "../common/union-members.ts";
import type { ValueDescriptor } from "../common/value-descriptor.ts";
import { annotationKeywords } from "./contract-schema-check.ts";
import { readContractSchema } from "./contract-schema.ts";
import { contractFamilies, firstContractMajor } from "./manifest.ts";
import type {
  ConnectorManifest,
  ContractAction,
  ContractMajors,
} from "./manifest.ts";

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
//   unreadable (`uncompared`), so it is a break.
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
//   descriptor holds neither, and string rules are read by keyword), nor
//   kept in the record, so editing a description changes no line of it,
//   the members of a union told apart match in any order, a nullable
//   written as a list of types or as a union is the same, and an action
//   compared with itself has no break (tested on every native action a
//   binding can read). A union whose members can't be told apart breaks
//   on any change, reordering included.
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
// - A record that changes when made again: `nextContractRecord` is a
//   function of the record and the manifests alone, its keys in code-unit
//   order, and making it again from the record it made, with the same
//   manifests, changes nothing (`contractRecordText` writes it so).
// - A major lowered or reused, by editing the record: the record a build
//   compares with is the one it was made from (core's typegen reads it at
//   the branch's merge base with main), never one edited beside the
//   change, and a contract no longer served stays in it, so a family that
//   comes back is compared with its last shape and never takes a major
//   that meant another one.

/** One action of a contract, as a record keeps it: what a binding reads. */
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
  /** Its input's JSON Schema, canonical and without annotations. */
  readonly input: Json;
  /** Its output's JSON Schema, canonical and without annotations. */
  readonly output: Json;
}

/** A contract, with each action a binding can read. */
export interface RecordedContract {
  readonly actions: Readonly<Record<string, RecordedAction>>;
}

/** A contract as a record keeps it: at its major, and why it last rose. */
export interface ContractAtMajor extends RecordedContract {
  readonly major: number;
  /**
   * Why its major last rose, as `<action> <path>: <why>` for each break
   * (`contractBreaks`): what a reviewer reads in the record's diff. None
   * while it is at its first major.
   */
  readonly raisedBy?: readonly string[];
}

/**
 * Every contract a connector or a release has served, by its name without
 * the major (`<connector>.<family>`). One no longer served stays as it
 * was last served, so a family that comes back is compared with that.
 */
export type ContractRecord = Readonly<Record<string, ContractAtMajor>>;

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
 * The first constraint of `schema`, at any depth, that this rule doesn't
 * compare, with where it is under `at`; undefined when it compares every
 * one: one its descriptor holds, or a string rule on a typed schema. The
 * reader admits a few more, which the run-time check enforces
 * (contract-schema-check.ts) and the descriptor drops: any constraint
 * beside `const` but a `type` that admits the constant, beside `enum`
 * but a `type` that admits a string, and beside `anyOf` at all, and an
 * array's `minItems` or `maxItems` that isn't a count. Only that is
 * named here; what the reader reads alone is left as it is.
 */
const uncompared = (
  schema: Json | undefined,
  at: string
): string | undefined => {
  if (!isRecord(schema)) {
    return `${at}: no schema`;
  }
  const { anyOf, type, items, properties, additionalProperties } = schema;
  const keywords = Object.keys(schema).filter(
    (key) => !annotationKeywords.has(key)
  );
  /** The first keyword beside `anchor` but those `allowed`, as words. */
  const beside = (
    anchor: string,
    ...allowed: readonly string[]
  ): string | undefined => {
    const other = keywords.find(
      (key) => key !== anchor && !allowed.includes(key)
    );
    return other === undefined ? undefined : `${at}: ${other} beside ${anchor}`;
  };
  if (Object.hasOwn(schema, "const")) {
    return (
      beside("const", "type") ??
      (type === undefined || typeAdmits(type, schema.const ?? null)
        ? undefined
        : `${at}: a type beside const that doesn't admit it`)
    );
  }
  if (isList(schema.enum)) {
    // Its values are strings, or the reader refuses it.
    return (
      beside("enum", "type") ??
      (type === undefined || typeAdmits(type, "")
        ? undefined
        : `${at}: a type beside enum that admits no string`)
    );
  }
  if (isList(anyOf)) {
    return (
      beside("anyOf") ??
      anyOf
        .map((member, index) => uncompared(member, `${at}|${index}`))
        .find((found) => found !== undefined)
    );
  }
  const types = typesOf(type);
  if (types.includes("array")) {
    for (const bound of ["minItems", "maxItems"] as const) {
      if (!isCount(schema[bound])) {
        return `${at}: ${bound} that isn't a count`;
      }
    }
    const inItems = uncompared(items, `${at}[]`);
    if (inItems !== undefined) {
      return inItems;
    }
  }
  if (!types.includes("object")) {
    return undefined;
  }
  if (isRecord(additionalProperties)) {
    return uncompared(additionalProperties, `${at}{}`);
  }
  return isRecord(properties)
    ? Object.entries(properties)
        .map(([name, property]) => uncompared(property, `${at}.${name}`))
        .find((found) => found !== undefined)
    : undefined;
};

/**
 * `schema` without annotations, at every schema position: a property's
 * schema, an array's items, a map's values and a union's members. Data
 * (`const`, `enum`) is kept as it is, so a property named like an
 * annotation is never dropped. `required` is a set of names (the schema
 * check refuses one named twice): it is sorted, and left out when empty,
 * as it then requires what no `required` does, nothing.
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
    } else if (key === "required" && isList(value)) {
      const names = value.filter((name) => typeof name === "string");
      if (names.length > 0) {
        plain[key] = names.toSorted(byCodeUnits);
      }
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
 * compare (`uncompared`). What is kept is the copy parsed from the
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
  return uncompared(parsed, "") === undefined
    ? { descriptor: read.schema.descriptor, schema: withoutAnnotations(parsed) }
    : undefined;
};

/** Whether a binding can read `schema`, as core reads it to bind it. */
const bindable = (schema: Json): boolean => {
  try {
    return readContractSchema(canonicalJson(schema)) !== undefined;
  } catch {
    return false;
  }
};

/**
 * The actions of family `family` a binding can read, as a record keeps
 * them. One a binding can't read binds nothing: it isn't in the contract
 * anyone could be bound to. One a binding reads that holds a constraint
 * this rule doesn't compare is refused, so the build fails: left out, a
 * change to it would keep its contract's major, and kept, it would be a
 * break even against itself, raising its major on every build.
 */
const recordedActions = (
  family: string,
  actions: ReadonlyMap<string, ContractAction>
): Record<string, RecordedAction> => {
  const recorded: Record<string, RecordedAction> = {};
  for (const [name, { tool, declared }] of [...actions].toSorted(([a], [b]) =>
    byCodeUnits(a, b)
  )) {
    const { input: taken, output: answered } = declared.contract;
    const input = readSide(taken);
    const output = readSide(answered);
    if (
      (input === undefined || output === undefined) &&
      bindable(taken) &&
      bindable(answered)
    ) {
      const where =
        uncompared(taken, "input") ?? uncompared(answered, "output") ?? "";
      throw new Error(
        `${family} ${name} (${tool}) can be bound, but a change to it can't be compared, so no major could be kept for it (${where}): write its schema without that constraint`
      );
    }
    if (input !== undefined && output !== undefined) {
      recorded[name] = {
        tool,
        readOnly: declared.readOnly,
        reach: declared.reach,
        resource: declared.resource,
        mail: declared.mail ?? null,
        answersFile: declared.answersFile === true,
        takesFiles: declared.takesFiles === true,
        input: input.schema,
        output: output.schema,
      };
    }
  }
  return recorded;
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
 * The schemas a value of `schema` is one of, in the order the reader
 * reads them (contract-schema.ts): a union's members at any depth, and a
 * schema of several types as one schema of each, null aside (the reader
 * holds it as nullable, and it holds no string). Nothing is decided here
 * of what tells them apart: they are only matched, one by one, to the
 * members of the descriptor read from the same schema (`membersAt`).
 */
const schemaMembers = (schema: Json | undefined): Schema[] => {
  if (!isRecord(schema)) {
    return [];
  }
  const { anyOf, type } = schema;
  if (isList(anyOf)) {
    return anyOf.flatMap(schemaMembers);
  }
  if (isList(type) && !Object.hasOwn(schema, "const") && !isList(schema.enum)) {
    return type.flatMap((each) => schemaMembers({ ...schema, type: each }));
  }
  const isNull =
    type === "null" ||
    (Object.hasOwn(schema, "const") && (schema.const ?? null) === null);
  return isNull ? [] : [schema];
};

/** A member of a place read: its schema, and its descriptor. */
interface Member {
  readonly schema: Schema;
  readonly descriptor: ValueDescriptor;
}

/**
 * The members of a place, each its descriptor's member (descriptor-change.ts,
 * `membersOf`, null aside) with the schema it was read from; undefined
 * when the two don't line up one by one, which nothing can then prove.
 */
const membersAt = (place: ReadSide): Member[] | undefined => {
  const descriptors = descriptorMembers(place.descriptor).filter(
    ({ kind }) => kind !== "null"
  );
  const schemas = schemaMembers(place.schema);
  if (schemas.length !== descriptors.length) {
    return undefined;
  }
  return descriptors.flatMap((descriptor, index) => {
    const schema = schemas[index];
    return schema === undefined ? [] : [{ schema, descriptor }];
  });
};

/** `members` as their callers tell them apart: by their descriptors alone. */
const toldOf = (members: readonly Member[]): Told<Member>[] =>
  members.map((member) => told(member.descriptor, member));

const unmatched =
  "has string rules where its shapes don't line up, so nothing of it can be proved";

/**
 * The string constraints `narrow` holds tighter than `wide` for a value of
 * `wide`, which `narrow` must take. Each member of `wide` is compared with
 * the member of `narrow` its descriptor pairs it with (descriptor-change.ts,
 * the one reading of what tells members apart). Where nothing pairs them,
 * it is a break, unless what is compared provably holds nothing tighter:
 * each such place says why.
 */
const residualBreaks = (
  narrow: ReadSide,
  wide: ReadSide,
  path: string,
  side: "input" | "output"
): Found[] => {
  // No string rule on either side: nothing here can be tighter.
  if (!holdsResidual(narrow.schema) && !holdsResidual(wide.schema)) {
    return [];
  }
  // `narrow` takes or reads any JSON: it holds no string rule.
  if (narrow.descriptor.kind === "json") {
    return [];
  }
  const narrowMembers = membersAt(narrow);
  const wideMembers = membersAt(wide);
  if (narrowMembers === undefined || wideMembers === undefined) {
    return [{ path, why: unmatched }];
  }
  // `wide` is null alone: nothing but null is sent or answered here, and
  // null holds no string.
  if (wideMembers.length === 0) {
    return [];
  }
  const wideTold = toldOf(wideMembers);
  const narrowTold = toldOf(narrowMembers);
  const pairs = pairedMembers(wideTold, narrowTold);
  if (pairs !== undefined) {
    return pairs.flatMap(([member, partner]) =>
      partner === undefined
        ? [{ path, why: unmatched }]
        : // oxlint-disable-next-line no-use-before-define -- a schema nests in itself
          placeBreaks(partner, member, path, side)
    );
  }
  // The same members hold the same rules.
  const same = sameMembers(
    wideMembers.map(({ schema }) => canonicalJson(schema)),
    narrowMembers.map(({ schema }) => canonicalJson(schema))
  );
  if (same) {
    return [];
  }
  const untoldUnionAt = [wideTold, narrowTold].some(
    (members) =>
      members.length > 1 && pairedMembers(members, members) === undefined
  );
  return [{ path, why: untoldUnionAt ? untold : unmatched }];
};

/** A member's child place: its schema there, with its descriptor. */
const childOf = (
  schema: Json | undefined,
  descriptor: ValueDescriptor
): ReadSide => ({ schema: schema ?? null, descriptor });

/**
 * The string constraints `narrow` holds tighter than `wide`, two paired
 * members: at the place itself when `narrow` is a string (a string rule
 * constrains nothing else), then at each property both name, an array's
 * items and a map's values. A property only one names is the
 * descriptors' to judge: a caller sends none `wide` doesn't name, and an
 * answer's field gone is a break of its own (`undeclared`).
 */
const placeBreaks = (
  narrow: Member,
  wide: Member,
  path: string,
  side: "input" | "output"
): Found[] => {
  const found: Found[] =
    narrow.schema.type === "string"
      ? tightened(narrow.schema, wide.schema).map((keyword) => ({
          path,
          why: residualWords[side][keyword],
        }))
      : [];
  const tight = narrow.descriptor;
  const loose = wide.descriptor;
  if (tight.kind === "object" && loose.kind === "object") {
    const tightProperties = isRecord(narrow.schema.properties)
      ? narrow.schema.properties
      : {};
    const looseProperties = isRecord(wide.schema.properties)
      ? wide.schema.properties
      : {};
    for (const name of Object.keys(tight.fields).toSorted(byCodeUnits)) {
      const tightField = tight.fields[name];
      const looseField = Object.hasOwn(loose.fields, name)
        ? loose.fields[name]
        : undefined;
      if (tightField !== undefined && looseField !== undefined) {
        found.push(
          ...residualBreaks(
            childOf(tightProperties[name], tightField),
            childOf(looseProperties[name], looseField),
            `${path}.${name}`,
            side
          )
        );
      }
    }
  }
  if (tight.kind === "record" && loose.kind === "record") {
    found.push(
      ...residualBreaks(
        childOf(narrow.schema.additionalProperties, tight.value),
        childOf(wide.schema.additionalProperties, loose.value),
        `${path}{}`,
        side
      )
    );
  }
  if (tight.kind === "array" && loose.kind === "array") {
    found.push(
      ...residualBreaks(
        childOf(narrow.schema.items, tight.item),
        childOf(wide.schema.items, loose.item),
        `${path}[]`,
        side
      )
    );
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
  ...residualBreaks(after, before, "input", "input"),
];

/**
 * The fields of an answer `before` declares and `after` doesn't, at each
 * place both have: a field both name, an array's items, a map's values,
 * and each member of a union of `after` paired with the member of
 * `before` it answers as (union-members.ts). Leaving out an optional
 * field serves the callers of `before`, but forgets what it promised of
 * it: a later version could answer it again as something else, and serve
 * `after`'s callers while breaking `before`'s. So it is a break, and every version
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
    // From each member of `after` to the one of `before` it answers as, so
    // a tag narrowed to some of its values still finds what it promised.
    return (partners(after, before) ?? []).flatMap(([now, was]) =>
      was === undefined ? [] : undeclared(was, now, path)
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
    ...residualBreaks(before, after, "output", "output"),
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

/**
 * The record after `manifests` are served, from `previous`: each contract
 * they serve with the actions a binding can read (one a binding reads that
 * this rule can't compare is refused: `recordedActions`), at its major: the first
 * for one never served, the major it had while it serves every binding
 * made to it (`contractBreaks`), else the next one, with why. A contract
 * no longer served, or with no action a binding can read, stays as it
 * was.
 */
export const nextContractRecord = (
  previous: ContractRecord,
  manifests: readonly ConnectorManifest[]
): ContractRecord => {
  const next = new Map<string, ContractAtMajor>(Object.entries(previous));
  for (const manifest of manifests) {
    for (const [family, actions] of contractFamilies(manifest)) {
      const recorded = recordedActions(family, actions);
      if (Object.keys(recorded).length > 0) {
        const was = next.get(family);
        const breaks =
          was === undefined ? [] : contractBreaks(was, { actions: recorded });
        if (was === undefined) {
          next.set(family, { major: firstContractMajor, actions: recorded });
        } else if (breaks.length > 0) {
          next.set(family, {
            major: was.major + 1,
            raisedBy: breaks.map(
              ({ action, path, why }) => `${action} ${path}: ${why}`
            ),
            actions: recorded,
          });
        } else {
          next.set(family, {
            major: was.major,
            ...(was.raisedBy === undefined ? {} : { raisedBy: was.raisedBy }),
            actions: recorded,
          });
        }
      }
    }
  }
  return Object.fromEntries(
    [...next].toSorted(([a], [b]) => byCodeUnits(a, b))
  );
};

/** The majors `record` gives the contracts of `manifest`'s families. */
export const majorsOf = (
  record: ContractRecord,
  manifest: ConnectorManifest
): ContractMajors =>
  Object.fromEntries(
    [...contractFamilies(manifest).keys()].flatMap((family) => {
      const recorded = Object.hasOwn(record, family)
        ? record[family]
        : undefined;
      return recorded === undefined ? [] : [[family, recorded.major]];
    })
  );

const recordedActionSchema = z.strictObject({
  tool: z.string(),
  readOnly: z.boolean(),
  reach: toolReachSchema,
  resource: z.string().nullable(),
  mail: z.json(),
  answersFile: z.boolean(),
  takesFiles: z.boolean(),
  input: z.json(),
  output: z.json(),
});

/** A record of contracts as its file holds it (`contractRecordText`). */
export const contractRecordSchema: z.ZodType<ContractRecord> = z.record(
  z.string(),
  z.strictObject({
    major: z.int().min(firstContractMajor),
    raisedBy: z.array(z.string()).min(1).optional(),
    actions: z.record(z.string(), recordedActionSchema),
  })
);

/** `value` with every object's keys in code-unit order, at every depth. */
const withSortedKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(withSortedKeys);
  }
  if (!isPlainObject(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.keys(value)
      .toSorted(byCodeUnits)
      .map((key) => [key, withSortedKeys(value[key])])
  );
};

/**
 * `record` as its file holds it: canonical, every object's keys in
 * code-unit order, and indented, so it is the same text however it was
 * made and a change of one action is a change of its lines.
 */
export const contractRecordText = (record: ContractRecord): string =>
  `${JSON.stringify(withSortedKeys(record), null, 2)}\n`;

/** A contract whose major rose from one record to the next, and why. */
export interface RaisedContract {
  /** Its name at the major it rose to, e.g. `example.items@2`. */
  readonly contract: string;
  readonly raisedBy: readonly string[];
}

/** The contracts whose major rose from `previous` to `next`. */
export const raisedContracts = (
  previous: ContractRecord,
  next: ContractRecord
): RaisedContract[] =>
  Object.entries(next).flatMap(([family, { major, raisedBy = [] }]) => {
    const was = Object.hasOwn(previous, family) ? previous[family] : undefined;
    return was !== undefined && major > was.major
      ? [{ contract: `${family}@${major}`, raisedBy }]
      : [];
  });
