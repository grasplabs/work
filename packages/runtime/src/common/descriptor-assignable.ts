import { allowsNull } from "./schema-fields.ts";
import type { ValueDescriptor } from "./value-descriptor.ts";
import { validateValue } from "./value-interpreter.ts";

// Whether every value one descriptor normalizes to is one another accepts:
// how a field's or a function's changed descriptor is checked against the
// one it replaces (field-change.ts, function-change.ts). It is
// conservative on purpose: a pair it can't prove is refused, never let
// through. What it proves, it proves structurally, from the descriptors
// alone, without running anything.

/** The check itself, handed to each kind's rule for what it holds. */
export type Check = (from: ValueDescriptor, to: ValueDescriptor) => boolean;

/**
 * How a check compares a union on either side (`from` or `to`, past
 * their nulls), with the check itself for what the members hold.
 */
export type UnionCheck = (
  from: ValueDescriptor,
  to: ValueDescriptor,
  check: Check
) => boolean;

/** Whether `inner`'s bounds lie within `outer`'s (a missing bound is none). */
const within = (
  inner: { readonly min?: number; readonly max?: number },
  outer: { readonly min?: number; readonly max?: number }
): boolean =>
  (outer.min === undefined ||
    (inner.min !== undefined && inner.min >= outer.min)) &&
  (outer.max === undefined ||
    (inner.max !== undefined && inner.max <= outer.max));

/** Whether `to` accepts the one value `value`, wherever it stands. */
const accepts = (to: ValueDescriptor, value: unknown): boolean =>
  "value" in validateValue({ ...to, presence: "required" }, value);

/** Whether a field `from` normalizes is always one `to` takes in its place. */
const fieldAssignable = (
  from: ValueDescriptor | undefined,
  to: ValueDescriptor,
  check: Check
): boolean => {
  if (from === undefined) {
    // Left out, the page fills it in or goes without.
    return to.presence !== "required";
  }
  // An optional field may be left out, which a required one refuses; a
  // defaulted field never is, once normalized.
  if (from.presence === "optional" && to.presence === "required") {
    return false;
  }
  return check(from, to);
};

/** Objects: the page's are strict, so no field it doesn't know. */
const objectAssignable = (
  from: Extract<ValueDescriptor, { kind: "object" }>,
  to: ValueDescriptor,
  check: Check
): boolean =>
  to.kind === "object" &&
  Object.keys(from.fields).every((name) => Object.hasOwn(to.fields, name)) &&
  Object.entries(to.fields).every(([name, field]) =>
    fieldAssignable(
      Object.hasOwn(from.fields, name) ? from.fields[name] : undefined,
      field,
      check
    )
  );

/** The containers, with what they hold to compare; undefined for others. */
const containerAssignable = (
  from: ValueDescriptor,
  to: ValueDescriptor,
  check: Check
): boolean | undefined => {
  if (from.kind === "object") {
    return objectAssignable(from, to, check);
  }
  if (from.kind === "array") {
    return to.kind === "array" && within(from, to) && check(from.item, to.item);
  }
  if (from.kind === "record") {
    return to.kind === "record" && check(from.value, to.value);
  }
  return undefined;
};

type Text = Extract<ValueDescriptor, { kind: "string" }>;

/** Strings of one format and trim: their check but lengths, and lengths. */
interface Lengths {
  readonly shape: ValueDescriptor;
  readonly trim: boolean;
  readonly spans: [number, number][];
}

/** Whether a string checks more than its lengths: a format. */
const formatted = (text: Text): boolean =>
  text.email ||
  text.datetime === true ||
  text.date === true ||
  text.url === true ||
  text.segment === true;

/** `spans` of lengths, sorted by their least and merged where they overlap. */
const merged = (
  spans: readonly (readonly [number, number])[]
): [number, number][] => {
  const apart: [number, number][] = [];
  for (const [min, max] of spans.toSorted(([a], [b]) => a - b)) {
    const last = apart.at(-1);
    if (last !== undefined && min <= last[1]) {
      last[1] = Math.max(last[1], max);
    } else {
      apart.push([min, max]);
    }
  }
  return apart;
};

/** Whether `length` lies in one of `spans` (`merged`), by binary search. */
const spanned = (
  spans: readonly (readonly [number, number])[],
  length: number
): boolean => {
  let low = 0;
  let high = spans.length - 1;
  let found: readonly [number, number] | undefined;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const span = spans[middle];
    if (span !== undefined && span[0] <= length) {
      found = span;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found !== undefined && length <= found[1];
};

/**
 * Whether `to` accepts each of an enum's `values`, each a constant as a
 * literal is, so in a union any member may take it: an enum holding it,
 * the constant it is, a string, or any JSON. Each member of `to` is
 * visited once and stops the walk once every value is taken: an enum or a
 * constant takes its values from a set, and a string with no constraint
 * or any JSON takes them all. Strings with constraints are grouped by
 * what they check besides their lengths (trimmed or not, and one format:
 * at most twelve groups), their lengths merged, so each value left is
 * checked once per group, its length found by binary search: values
 * times twelve, plus the members, never values times members.
 */
const enumAssignable = (
  values: readonly string[],
  to: ValueDescriptor
): boolean => {
  const left = new Set(values);
  const groups = new Map<string, Lengths>();
  const take = (member: ValueDescriptor): void => {
    if (left.size === 0) {
      return;
    }
    if (member.kind === "union") {
      for (const each of member.members) {
        take(each);
      }
    } else if (member.kind === "json") {
      left.clear();
    } else if (member.kind === "enum") {
      for (const value of member.values) {
        left.delete(value);
      }
    } else if (member.kind === "literal") {
      if (typeof member.value === "string") {
        left.delete(member.value);
      }
    } else if (member.kind === "string") {
      const { min, max, ...unbounded } = member;
      if (min === undefined && max === undefined && !formatted(member)) {
        left.clear();
        return;
      }
      const key = [
        member.trim,
        member.email,
        member.datetime,
        member.date,
        member.url,
        member.segment,
      ].join(" ");
      const fresh: Lengths = { shape: unbounded, trim: member.trim, spans: [] };
      const group = groups.get(key) ?? fresh;
      group.spans.push([min ?? 0, max ?? Number.POSITIVE_INFINITY]);
      groups.set(key, group);
    }
    // An App's own string kinds (`id`, `person`, `model`, `template`)
    // take no value here, though a constant of one then that kind serves
    // step by step: cautious, and no connector contract holds them.
  };
  take(to);
  for (const { shape, trim, spans } of groups.values()) {
    const lengths = merged(spans);
    for (const value of left) {
      const text = trim ? value.trim() : value;
      if (spanned(lengths, text.length) && accepts(shape, value)) {
        left.delete(value);
      }
    }
  }
  return left.size === 0;
};

/** The formats a string holds only when set: one held to it keeps it. */
const setFormats = ["datetime", "date", "url", "segment"] as const;

/** The scalars with constraints to compare; undefined for others. */
const scalarAssignable = (
  from: ValueDescriptor,
  to: ValueDescriptor
): boolean | undefined => {
  if (from.kind === "string") {
    return (
      to.kind === "string" &&
      within(from, to) &&
      (from.email || !to.email) &&
      setFormats.every(
        (format) => from[format] === true || to[format] !== true
      ) &&
      (from.trim || !to.trim)
    );
  }
  if (from.kind === "number") {
    return (
      to.kind === "number" && within(from, to) && (from.integer || !to.integer)
    );
  }
  if (from.kind === "id") {
    return to.kind === "id" && to.tableName === from.tableName;
  }
  return undefined;
};

/**
 * The check, comparing unions by `unions`: whether every value `from`
 * normalizes to is one `to` accepts (and so normalizes again without
 * loss of meaning). Nullability and each kind's constraints are compared;
 * anything not proved is false.
 */
export const assignableWith = (unions: UnionCheck): Check => {
  const check: Check = (from, to) => {
    // Any JSON takes every value a descriptor normalizes to, null
    // included: their keys and depth are held to the same rules.
    if (to.kind === "json") {
      return true;
    }
    if (from.nullable && !allowsNull(to)) {
      return false;
    }
    // A null is its one value, so anything that allows null takes it: a
    // union holds its null as `nullable`, never as a member.
    if (from.kind === "null") {
      return allowsNull(to);
    }
    // A constant is one value, which `to` takes or not, union or not;
    // an enum is several.
    if (from.kind === "literal") {
      return accepts(to, from.value);
    }
    if (from.kind === "enum") {
      return enumAssignable(from.values, to);
    }
    if (from.kind === "union" || to.kind === "union") {
      return unions(from, to, check);
    }
    // Booleans, null and the semantic kinds have no constraints to narrow.
    return (
      containerAssignable(from, to, check) ??
      scalarAssignable(from, to) ??
      to.kind === from.kind
    );
  };
  return check;
};

/**
 * Whether every value `from` normalizes to is one `to` accepts, a union's
 * values each to some member of the other.
 */
export const assignable: Check = assignableWith((from, to, check) => {
  if (from.kind === "union") {
    return from.members.every((member) => check(member, to));
  }
  // Its null is taken: what is left goes to one member.
  const value: ValueDescriptor = { ...from, nullable: false };
  return (
    to.kind === "union" && to.members.some((member) => check(value, member))
  );
});
