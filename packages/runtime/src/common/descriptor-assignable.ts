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

/**
 * Whether `to` accepts each of an enum's `values`, each a constant as a
 * literal is, so in a union any member may take it: an enum holding it, a
 * string, the constant it is, or any JSON. An enum's values are taken
 * from a set, never searched one by one.
 */
const enumAssignable = (
  values: readonly string[],
  to: ValueDescriptor
): boolean => {
  let left = new Set(values);
  const take = (member: ValueDescriptor): void => {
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
    } else if (member.kind === "string" || member.kind === "literal") {
      left = new Set([...left].filter((value) => !accepts(member, value)));
    }
  };
  take(to);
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
