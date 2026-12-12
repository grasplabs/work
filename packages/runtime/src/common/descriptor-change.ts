import { assignable } from "./descriptor-assignable.ts";
import type { ValueDescriptor } from "./value-descriptor.ts";

// Whether a callee another version declares still serves a caller of the
// one it replaces, read from the descriptors alone: the caller sends what
// `before` took and reads what `before` answered, so `after` must take
// every argument `before` took (new arguments only optional ones) and
// answer what `before` did. A field added to an answer is one the caller
// doesn't read; one removed or retyped breaks it. Proved conservatively
// (descriptor-assignable.ts): what can't be proved is a break. An App's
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

/** The members a value of `descriptor` is one of: a union's, at any depth. */
export const unionMembers = (descriptor: ValueDescriptor): ValueDescriptor[] =>
  descriptor.kind === "union"
    ? descriptor.members.flatMap(unionMembers)
    : [descriptor];

/**
 * What each of `siblings` holds at `place`, as members: what a caller
 * reading one of them may take the answer's child there for. A map's
 * values stand at every field, and an object's fields at every value.
 */
const siblingsAt = (
  siblings: readonly ValueDescriptor[],
  place: Place
): ValueDescriptor[] =>
  siblings
    .flatMap((sibling): ValueDescriptor[] => {
      if ("field" in place) {
        if (sibling.kind === "object") {
          const field = Object.hasOwn(sibling.fields, place.field)
            ? sibling.fields[place.field]
            : undefined;
          return field === undefined ? [] : [field];
        }
        return sibling.kind === "record" ? [sibling.value] : [];
      }
      if ("item" in place) {
        return sibling.kind === "array" ? [sibling.item] : [];
      }
      if ("value" in place) {
        if (sibling.kind === "record") {
          return [sibling.value];
        }
        return sibling.kind === "object" ? Object.values(sibling.fields) : [];
      }
      return [];
    })
    .flatMap(unionMembers);

/**
 * `answer` as a caller reading what `read` declared reads it, at any
 * depth: an object's fields `read` doesn't name left out, so a field added
 * to an answer is one no caller reads, and breaks none. One `read` names,
 * removed or retyped, still does. A union's member is read as the first of
 * `read`'s members it then fits, if any, its null aside: the union takes
 * that. Read as one member of a union, a field it doesn't name is kept
 * wherever another member (`siblings`, followed down each place) holds
 * one there, for `assignable` to refuse: a caller seeing it can't tell
 * which member it reads, nor so what the field holds or the rest promise.
 */
export const asRead = (
  answer: ValueDescriptor,
  read: ValueDescriptor,
  siblings: readonly ValueDescriptor[] = []
): ValueDescriptor => {
  if (answer.kind === "union") {
    return rebuilt(answer, (member) => asRead(member, read, siblings));
  }
  if (read.kind === "union") {
    const beside = [...siblings, ...unionMembers(read)];
    for (const member of read.members) {
      const seen = asRead(answer, member, beside);
      if (assignable({ ...seen, nullable: false }, member)) {
        return seen;
      }
    }
    return answer;
  }
  if (answer.kind === "object" && read.kind !== "object") {
    return answer;
  }
  return rebuilt(answer, (child, place) => {
    const others = siblingsAt(siblings, place);
    const known = childAt(read, place);
    if (known === undefined) {
      // An object's field no caller reads; any other child is kept as it
      // is, for `assignable` to refuse.
      return "field" in place && others.length === 0 ? undefined : child;
    }
    return asRead(child, known, others);
  });
};

/** Whether `after` takes every argument a caller of `before` sends. */
export const stillTakes = (
  before: ValueDescriptor,
  after: ValueDescriptor
): boolean => assignable(asSent(before), after);

/** Whether `after` answers only what a caller of `before` reads. */
export const stillAnswers = (
  before: ValueDescriptor,
  after: ValueDescriptor
): boolean => assignable(asRead(after, before), before);
