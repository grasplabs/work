// How a caller tells a union's members apart, and so which member of one
// version of a union is which of another: the one pairing the callee rule
// (descriptor-change.ts) and a connector contract's string rules
// (connector/contract-change.ts) both compare a union by.
//
// A caller tells a member apart by what it can test of a value: its JSON
// kind (a string, a number of either kind, a boolean, null, an array, or
// an object, a map being one too), and among objects of one union a field
// all of them require, each member holding pairwise other constants or
// enum values there. A union whose members all differ so is told apart,
// and each member is paired with the one of the other version that is
// told apart the same way: no member is ever tried against several.
// Another union (two objects with no such field, two arrays, any JSON
// beside anything) can't be read member by member by its callers, so it
// is never compared so either: its callers' only promise is the union as
// it was.

/** A union's member, as a caller tells it apart. */
export interface Told<Member> {
  readonly member: Member;
  /**
   * Its JSON kind (`object` for a map too), or undefined for one that may
   * be of any kind.
   */
  readonly kind: string | undefined;
  /**
   * For an object, each field it requires that holds a constant or enum
   * values, with those values as JSON text.
   */
  readonly tags: ReadonlyMap<string, readonly string[]>;
}

/** Orders keys by their code units, as the same on every machine. */
const byCodeUnits = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};

/** Whether `values` (each member's, at one field) are all set and apart. */
const apart = (values: readonly (readonly string[] | undefined)[]): boolean => {
  const seen = new Set<string>();
  for (const each of values) {
    if (each === undefined) {
      return false;
    }
    for (const value of each) {
      if (seen.has(value)) {
        return false;
      }
      seen.add(value);
    }
  }
  return true;
};

/** The objects of `side`. */
const objectsOf = <Member>(side: readonly Told<Member>[]): Told<Member>[] =>
  side.filter(({ kind }) => kind === "object");

/**
 * The field that tells the objects of both sides apart, each side's
 * pairwise, the first in code-unit order; undefined where none does.
 */
const tagFieldOf = <Member>(
  sides: readonly (readonly Told<Member>[])[]
): string | undefined => {
  const [first] = sides.flatMap(objectsOf);
  return [...(first?.tags.keys() ?? [])]
    .toSorted(byCodeUnits)
    .find((field) =>
      sides.every((side) =>
        apart(objectsOf(side).map(({ tags }) => tags.get(field)))
      )
    );
};

/**
 * `side`'s members by what tells each apart, the objects by `field` when
 * one is needed; undefined when two of them can't be told apart.
 */
const keyed = <Member>(
  side: readonly Told<Member>[],
  field: string | undefined
): Map<string, Member> | undefined => {
  const byKey = new Map<string, Member>();
  for (const { member, kind, tags } of side) {
    const values = field === undefined ? undefined : tags.get(field);
    const key =
      kind === "object" && values !== undefined
        ? `object ${JSON.stringify(values.toSorted(byCodeUnits))}`
        : kind;
    if (key === undefined || byKey.has(key)) {
      return undefined;
    }
    byKey.set(key, member);
  }
  return byKey;
};

/**
 * Each member of `from` with the member of `to` told apart the same way,
 * if `to` has one; undefined when either side's members can't all be
 * told apart, or its objects not by the same field as the other's.
 */
export const pairedMembers = <Member>(
  from: readonly Told<Member>[],
  to: readonly Told<Member>[]
): [Member, Member | undefined][] | undefined => {
  const sides = [from, to];
  // Objects need a tag only where a side has several: two with none are
  // one key twice.
  const field = sides.some((side) => objectsOf(side).length > 1)
    ? tagFieldOf(sides)
    : undefined;
  const fromKeys = keyed(from, field);
  const toKeys = keyed(to, field);
  if (fromKeys === undefined || toKeys === undefined) {
    return undefined;
  }
  return [...fromKeys].map(([key, member]) => [member, toKeys.get(key)]);
};
