import { isPlainObject } from "@grasp-os/shared/json";

import { assignableWith } from "./descriptor-assignable.ts";
import type { Check } from "./descriptor-assignable.ts";
import { allowsNull } from "./schema-fields.ts";
import { pairedMembers, sameMembers } from "./union-members.ts";
import type { Told } from "./union-members.ts";
import type { ValueDescriptor } from "./value-descriptor.ts";

// Whether a callee another version declares still serves a caller of the
// one it replaces, read from the descriptors alone: the caller sends what
// `before` took and reads what `before` answered, so `after` must take
// every argument `before` took (new arguments only optional ones) and
// answer what `before` did. A field added to an answer is one the caller
// doesn't read; one removed or retyped breaks it. Proved conservatively
// (descriptor-assignable.ts): what can't be proved is a break. A union is
// compared member by member where its callers tell its members apart
// (union-members.ts), and otherwise only as a whole: the same union, or a
// break. An App's
// server function a workflow calls is held to it (app/function-change.ts),
// and so is a connector contract's action (connector/contract-change.ts).

/** Where a descriptor's child sits in it: what `rebuilt` hands `each`. */
type Place =
  | { readonly field: string }
  | { readonly item: true }
  | { readonly value: true }
  | { readonly member: number };

/**
 * `descriptor` with each child (an object's fields, an array's item, a
 * record's value, a union's members) replaced by what `each` makes of it;
 * an object's field `each` answers undefined for is left out. The one
 * walk over the descriptor tree that `asSent` and `asRead` share.
 */
const rebuilt = (
  descriptor: ValueDescriptor,
  each: (child: ValueDescriptor, place: Place) => ValueDescriptor | undefined
): ValueDescriptor => {
  const kept = (child: ValueDescriptor, place: Place): ValueDescriptor =>
    each(child, place) ?? child;
  if (descriptor.kind === "object") {
    return {
      ...descriptor,
      fields: Object.fromEntries(
        Object.entries(descriptor.fields).flatMap(([field, child]) => {
          const made = each(child, { field });
          return made === undefined ? [] : [[field, made]];
        })
      ),
    };
  }
  if (descriptor.kind === "array") {
    return { ...descriptor, item: kept(descriptor.item, { item: true }) };
  }
  if (descriptor.kind === "record") {
    return { ...descriptor, value: kept(descriptor.value, { value: true }) };
  }
  if (descriptor.kind === "union") {
    return {
      ...descriptor,
      members: descriptor.members.map((member, index) =>
        kept(member, { member: index })
      ),
    };
  }
  // A scalar has no children.
  return descriptor;
};

/**
 * `sent` as a caller sends it: a field with a default may be left out,
 * at any depth, so it is optional to the caller, whatever fills it in
 * once received.
 */
export const asSent = (sent: ValueDescriptor): ValueDescriptor => {
  const relaxed: ValueDescriptor =
    sent.presence === "default" ? { ...sent, presence: "optional" } : sent;
  return rebuilt(relaxed, asSent);
};

/** `read`'s child at `place`, when it has one there. */
const childAt = (
  read: ValueDescriptor,
  place: Place
): ValueDescriptor | undefined => {
  if ("field" in place) {
    return read.kind === "object" && Object.hasOwn(read.fields, place.field)
      ? read.fields[place.field]
      : undefined;
  }
  if ("item" in place) {
    return read.kind === "array" ? read.item : undefined;
  }
  if ("value" in place) {
    return read.kind === "record" ? read.value : undefined;
  }
  return undefined;
};

/**
 * The members a value of `descriptor` is one of: a union's, a nested
 * union's included, each nullable where the union it is in is; a
 * descriptor of another kind alone.
 */
export const membersOf = (descriptor: ValueDescriptor): ValueDescriptor[] =>
  descriptor.kind === "union"
    ? descriptor.members.flatMap((member) =>
        member.kind === "union" && member.nullable
          ? membersOf(member).map((each) => ({ ...each, nullable: true }))
          : membersOf(member)
      )
    : [descriptor];

/**
 * The JSON kind a caller tests a value of each kind by: any JSON, a
 * semantic kind and a constant (by its value) aren't here.
 */
const jsonKinds: Partial<Record<ValueDescriptor["kind"], string>> = {
  string: "string",
  enum: "string",
  id: "string",
  number: "number",
  boolean: "boolean",
  null: "null",
  array: "array",
  object: "object",
  record: "object",
};

/** The JSON kind a caller tests a value of `descriptor` by, if one. */
const kindOf = (descriptor: ValueDescriptor): string | undefined => {
  if (descriptor.kind === "literal") {
    return descriptor.value === null ? "null" : typeof descriptor.value;
  }
  return jsonKinds[descriptor.kind];
};

/**
 * `descriptor`, a member of a union, as a caller tells it apart, as
 * `member`: the one reading of a union's members and tags, which the
 * string rules of a contract are paired by too.
 */
export const told = <Member>(
  descriptor: ValueDescriptor,
  member: Member
): Told<Member> => {
  const tags = new Map<string, readonly string[]>();
  if (descriptor.kind === "object") {
    for (const [name, field] of Object.entries(descriptor.fields)) {
      if (field.presence === "required" && !field.nullable) {
        if (field.kind === "literal") {
          tags.set(name, [JSON.stringify(field.value)]);
        } else if (field.kind === "enum") {
          tags.set(
            name,
            field.values.map((value) => JSON.stringify(value))
          );
        }
      }
    }
  }
  return { member, kind: kindOf(descriptor), tags };
};

/**
 * Each member of `from` with the member of `to` its callers tell apart
 * the same way, if one (union-members.ts); undefined when the members of
 * either can't all be told apart. A descriptor that is no union is a
 * member alone.
 */
export const partners = (
  from: ValueDescriptor,
  to: ValueDescriptor
): [ValueDescriptor, ValueDescriptor | undefined][] | undefined =>
  pairedMembers(
    membersOf(from).map((member) => told(member, member)),
    membersOf(to).map((member) => told(member, member))
  );

/**
 * `answer` as a caller reading what `read` declared reads it, at any
 * depth: an object's fields `read` doesn't name left out, so a field added
 * to an answer is one no caller reads, and breaks none. One `read` names,
 * removed or retyped, still does. A union's member is read as the member
 * of `read` told apart the same way (union-members.ts); a union whose
 * members can't be told apart is read as it is, so only the same one
 * serves.
 */
export const asRead = (
  answer: ValueDescriptor,
  read: ValueDescriptor
): ValueDescriptor => {
  if (answer.kind === "union" || read.kind === "union") {
    const pairs = partners(answer, read);
    if (pairs === undefined) {
      return answer;
    }
    const members = pairs.map(([member, partner]) =>
      partner === undefined ? member : asRead(member, partner)
    );
    if (answer.kind !== "union") {
      return members[0] ?? answer;
    }
    return { ...answer, members };
  }
  if (answer.kind === "object" && read.kind !== "object") {
    return answer;
  }
  return rebuilt(answer, (child, place) => {
    const known = childAt(read, place);
    if (known === undefined) {
      // An object's field no caller reads; any other child is kept as it
      // is, for the check to refuse.
      return "field" in place ? undefined : child;
    }
    return asRead(child, known);
  });
};

/** `value` with every object's keys in code-unit order, for JSON text. */
const sortedKeys = (_key: string, value: unknown): unknown =>
  isPlainObject(value)
    ? Object.fromEntries(
        Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1))
      )
    : value;

/** The members of `union`, each as text: what a caller sends of it. */
const membersText = (union: ValueDescriptor): string[] =>
  membersOf(asSent(union)).map((member) => JSON.stringify(member, sortedKeys));

/**
 * Whether every value `from` normalizes to is one `to` accepts, as
 * `assignable` but for a union on either side: each member of `from` goes
 * to the member of `to` told apart the same way, or, where either's
 * members can't be told apart, only the same members serve.
 */
export const servedBy: Check = assignableWith((from, to, check) => {
  if (allowsNull(from) && !allowsNull(to)) {
    return false;
  }
  const pairs = partners(from, to);
  if (pairs === undefined) {
    return sameMembers(membersText(from), membersText(to));
  }
  return pairs.every(
    ([member, partner]) =>
      partner !== undefined && check({ ...member, nullable: false }, partner)
  );
});

/** Whether `after` takes every argument a caller of `before` sends. */
export const stillTakes = (
  before: ValueDescriptor,
  after: ValueDescriptor
): boolean => servedBy(asSent(before), after);

/** Whether `after` answers only what a caller of `before` reads. */
export const stillAnswers = (
  before: ValueDescriptor,
  after: ValueDescriptor
): boolean => servedBy(asRead(after, before), before);
