import type { ToolReach } from "@grasp-os/shared/connect";
import { canonicalJson, isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";

import { assignable } from "../common/descriptor-assignable.ts";
import {
  asRead,
  asSent,
  stillAnswers,
  stillTakes,
} from "../common/descriptor-change.ts";
import { allowsNull } from "../common/schema-fields.ts";
import type { ValueDescriptor } from "../common/value-descriptor.ts";
import { annotationKeywords } from "./contract-schema-check.ts";
import { readContractSchema } from "./contract-schema.ts";
import { contractFamilies } from "./manifest.ts";
import type { ConnectorManifest, ContractAction } from "./manifest.ts";

// Whether a connector contract still serves the bindings made to it: the
// rule that decides when a contract's interface major rises. A binding
// names a contract at its major (`<connector>.<family>@<major>`); a change
// that keeps every binding of it served keeps the major, and any other
// raises it. What a change asks for (a tool's class rising, the input that
// selects its record, the mail rules it is held to) is no break: it is
// the admin's to approve again (`asksMore`), never a new major.
//
// Each action is compared as a binding reads it: its JSON Schemas read as
// value descriptors by the reader bindings use (contract-schema.ts), held
// to the rule every callee is (common/descriptor-change.ts: it takes every
// argument it took and answers only what a caller reads), and the string
// constraints a descriptor can't hold (`minLength`, `maxLength`,
// `pattern`, `format`) compared where both schemas line up.
//
// Threat model, written before the code, and what holds each:
//
// - A break read as compatible, the dangerous side: a binding approved for
//   one shape keeps the same major while calls it makes are refused, or
//   answers it reads change. Nothing passes unless proved: the descriptor
//   rule is conservative (descriptor-assignable.ts), and every way the
//   comparison can't go on is a break, never a pass: a schema that can't
//   be read, an action gone, string constraints in a union whose members
//   don't line up.
// - Changes that each serve while together they break: an answer's
//   optional field left out, then answered again as something else. Each
//   version is compared with the one before it alone, so an answer's
//   declared fields only grow within a major (`undeclared`), and what
//   served the bindings of what served others' serves them too (tested
//   over every pair of versions the rule's table holds).
// - A compatible change read as a break, the annoying side: the major
//   rises and its bindings stop until rebuilt. Kept rare by comparing
//   what binds, not text: annotations (`description`, `title`, `default`,
//   `examples`, `$schema`) are left out of the record, keys are compared
//   canonically, a union's members match in any order, and a contract
//   compared with itself has no break (tested on every native contract).
// - Schemas that don't line up: a union reordered or its members changed,
//   a property moved under another. Descriptors are compared
//   structurally, so order doesn't matter there; string constraints are
//   compared by place, and where places can't be matched while either
//   side holds one, it is a break.
// - Keywords outside the allow-list (`$ref`, `oneOf`, `not`, a format it
//   doesn't check, and the rest): the reader refuses the schema, so the
//   action is unbindable and is left out of the record. An action that
//   becomes unreadable is gone, which breaks; one that becomes readable
//   is new, which doesn't.
// - Hostile schemas, from a client's own connector: no reference is
//   followed (`$ref` is refused), the reader bounds depth (32) and
//   compiles each pattern once, a schema is read from its canonical JSON
//   text, so a cycle or a depth past what that text can be written at
//   makes it unreadable, and every walk here is over the parsed copy,
//   bounded by the same depth. Size is the caller's to bound, as it
//   bounds a manifest.
// - A record that changes when made again: `nextContractRecord` is a
//   function of the record and the manifests alone, its keys in code-unit
//   order, and making it again from the record it made, with the same
//   manifests, changes nothing.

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
  /** Its input's JSON Schema, without annotations. */
  readonly input: Json;
  /** Its output's JSON Schema, without annotations. */
  readonly output: Json;
}

/** A contract at its major, with each action a binding can read. */
export interface RecordedContract {
  readonly major: number;
  readonly actions: Readonly<Record<string, RecordedAction>>;
}

/**
 * Every contract a connector or a release has served, by its name without
 * the major (`<connector>.<family>`). One no longer served stays as it
 * was last served, so a family that comes back is compared with that.
 */
export type ContractRecord = Readonly<Record<string, RecordedContract>>;

/** Why a contract no longer serves its bindings at the same major. */
export interface ContractBreak {
  /** The action, by its name in the contract. */
  readonly action: string;
  /**
   * Where: `input` or `output` and the property path in it
   * (`input.end.dateTime`, `[]` for an array's items, `{}` for a map's
   * values), what of the action itself (`answersFile`), or empty for the
   * action as a whole.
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

/** A schema of an action, read: its descriptor, and its JSON without annotations. */
interface ReadSide {
  readonly descriptor: ValueDescriptor;
  readonly schema: Json;
}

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
 * or a value no JSON text holds (a cycle).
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
  return {
    descriptor: read.schema.descriptor,
    schema: withoutAnnotations(parsed),
  };
};

/** The actions of one family a binding can read, as a record keeps them. */
const recordedActions = (
  actions: ReadonlyMap<string, ContractAction>
): Record<string, RecordedAction> => {
  const recorded: Record<string, RecordedAction> = {};
  for (const [name, { tool, declared }] of [...actions].toSorted(([a], [b]) =>
    byCodeUnits(a, b)
  )) {
    const input = readSide(declared.contract.input);
    const output = readSide(declared.contract.output);
    // One a binding can't read binds nothing: it isn't in the contract
    // anyone could be bound to.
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
const numberAt = (
  schema: Readonly<Record<string, Json | undefined>>,
  key: string
): number | undefined => {
  const value = schema[key];
  return typeof value === "number" ? value : undefined;
};

/**
 * The string constraints `narrow` holds that `wide` doesn't hold as
 * loosely: a value `wide` takes that `narrow` may refuse. A pattern or a
 * format is the same one or a break: no pattern is proved to contain
 * another.
 */
const tightened = (
  narrow: Readonly<Record<string, Json | undefined>>,
  wide: Readonly<Record<string, Json | undefined>>
): ResidualKeyword[] =>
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
 * The string constraints `narrow` holds tighter than `wide` at each place
 * both schemas have: a property both name, an array's items, a map's
 * values, and a union's members by position when both have as many.
 * Where a union doesn't line up and either side holds a constraint in it,
 * that is a break: nothing can be proved of it.
 */
const residualBreaks = (
  narrow: Json | undefined,
  wide: Json | undefined,
  path: string,
  side: "input" | "output"
): Found[] => {
  if (!isRecord(narrow) || !isRecord(wide)) {
    return [];
  }
  const found: Found[] = tightened(narrow, wide).map((keyword) => ({
    path,
    why: residualWords[side][keyword],
  }));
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
    ...residualBreaks(narrow.items, wide.items, `${path}[]`, side),
    ...residualBreaks(
      narrow.additionalProperties,
      wide.additionalProperties,
      `${path}{}`,
      side
    )
  );
  const narrowMembers = narrow.anyOf;
  const wideMembers = wide.anyOf;
  if (isList(narrowMembers) || isList(wideMembers)) {
    if (
      isList(narrowMembers) &&
      isList(wideMembers) &&
      narrowMembers.length === wideMembers.length
    ) {
      for (const [index, member] of narrowMembers.entries()) {
        found.push(...residualBreaks(member, wideMembers[index], path, side));
      }
    } else if (holdsResidual(narrow) || holdsResidual(wide)) {
      found.push({
        path,
        why: "has string rules in a union that doesn't line up, so nothing of it can be proved",
      });
    }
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

/**
 * The fields of an answer `before` declares and `after` doesn't, at each
 * place both have: a field both name, an array's items, a map's values,
 * and a union's member matched by its kind, or else by position. Leaving
 * out an optional field serves the callers of `before`, but forgets what
 * it promised of it: a later version could answer it again as something
 * else, and serve `after`'s callers while breaking `before`'s. So it is a
 * break, and every version of a major promises at least what the first
 * did. Where a union's members can't be matched while one declares a
 * field, that is a break too: nothing can be proved of it.
 */
const undeclared = (
  before: ValueDescriptor,
  after: ValueDescriptor,
  path: string
): Found[] => {
  if (before.kind === "union" || after.kind === "union") {
    const was = before.kind === "union" ? before.members : [before];
    const now = after.kind === "union" ? after.members : [after];
    return was.flatMap((member, index) => {
      if (!declaresField(member)) {
        return [];
      }
      const sameKind = (other: ValueDescriptor): boolean =>
        other.kind === member.kind;
      const matches = now.filter(sameKind);
      if (was.filter(sameKind).length === 1 && matches.length === 1) {
        const [match] = matches;
        return match === undefined ? [] : undeclared(member, match, path);
      }
      const atIndex = was.length === now.length ? now[index] : undefined;
      if (atIndex !== undefined && sameKind(atIndex)) {
        return undeclared(member, atIndex, path);
      }
      return [
        {
          path,
          why: "has fields in a union that doesn't line up, so nothing of it can be proved",
        },
      ];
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
  // rules): named once each.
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
 * An action added breaks nothing; one gone, or one whose input takes less
 * or whose output may answer what it didn't, breaks the contract.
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
 * How far a tool reaches, for comparing two reaches: reaching others and
 * reading what others said in the person's conversations are different
 * reaches, so a move between them counts as reaching more.
 */
const reachRank: Readonly<Record<ToolReach, number>> = {
  own: 0,
  company: 1,
  others: 2,
  conversations: 2,
};

/**
 * What of `after` asks an admin to approve again a binding they approved
 * for `before`, by action (an action both have): a read that changes
 * something now, a tool that reaches more (its class rising), another
 * input selecting its record, or other mail rules. None of it is a break:
 * the major stays.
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
    if (
      now.reach !== was.reach &&
      reachRank[now.reach] >= reachRank[was.reach]
    ) {
      asks.push("reaches more than it did");
    }
    if (now.resource !== was.resource) {
      asks.push("selects its record by another input");
    }
    if (canonicalJson(now.mail) !== canonicalJson(was.mail)) {
      asks.push("is held to other mail rules");
    }
    return asks.map((why) => ({ action, why }));
  });

/**
 * The record after `manifests` are served, from `previous`: each contract
 * they serve with the actions a binding can read, at its major: 1 for one
 * never served, the major it had while it serves every binding made to
 * it (`contractBreaks`), else one above. A contract no longer served, or
 * with no action a binding can read, stays as it was.
 */
export const nextContractRecord = (
  previous: ContractRecord,
  manifests: readonly ConnectorManifest[]
): ContractRecord => {
  const next = new Map<string, RecordedContract>(Object.entries(previous));
  for (const manifest of manifests) {
    for (const [family, actions] of contractFamilies(manifest)) {
      const recorded = recordedActions(actions);
      if (Object.keys(recorded).length > 0) {
        const was = next.get(family);
        const served: RecordedContract = { major: 1, actions: recorded };
        next.set(family, {
          major:
            was === undefined
              ? 1
              : was.major + (contractBreaks(was, served).length > 0 ? 1 : 0),
          actions: recorded,
        });
      }
    }
  }
  return Object.fromEntries(
    [...next].toSorted(([a], [b]) => byCodeUnits(a, b))
  );
};
