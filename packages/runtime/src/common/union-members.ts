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
// and each member is paired with the one member of the other version
// every one of its kind or tag values leads to: no member is ever tried
// against several. Constants of different JSON types are different tags
// (`1` and `"1"`).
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

/** Whether every one of `objects` has a tag at `field`, each apart. */
const apart = <Member>(
  objects: readonly Told<Member>[],
  field: string
): boolean => {
  const seen = new Set<string>();
  for (const { tags } of objects) {
    const each = tags.get(field);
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
  const objects = sides.map(objectsOf);
  const [first] = objects.flat();
  return [...(first?.tags.keys() ?? [])]
    .toSorted(byCodeUnits)
    .find((field) => objects.every((each) => apart(each, field)));
};

/**
 * Each member of `side` with the keys a caller tells it apart by: its
 * kind, or an object's each tag value at `field` when one is needed;
 * undefined when two members share a key, or one may be of any kind.
 */
const keysOf = <Member>(
  side: readonly Told<Member>[],
  field: string | undefined
): [Member, string[]][] | undefined => {
  const seen = new Set<string>();
  const keyed: [Member, string[]][] = [];
  for (const { member, kind, tags } of side) {
    const values =
      kind === "object" && field !== undefined ? tags.get(field) : undefined;
    const keys =
      values === undefined ? [kind] : values.map((value) => `object ${value}`);
    if (keys.some((key) => key === undefined || seen.has(key))) {
      return undefined;
    }
    const defined = keys.filter((key) => key !== undefined);
    for (const key of defined) {
      seen.add(key);
    }
    keyed.push([member, defined]);
  }
  return keyed;
};

/**
 * Each member of `from` with the member of `to` every one of its keys
 * leads to, if they all lead to the same one: an object tagged by several
 * values pairs with the one member that holds them all, so a tag
 * narrowed to some of its values still finds its member. Undefined when
 * either side's members can't all be told apart, or its objects not by
 * the same field as the other's.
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
  const fromKeys = keysOf(from, field);
  const toKeys = keysOf(to, field);
  if (fromKeys === undefined || toKeys === undefined) {
    return undefined;
  }
  const byKey = new Map<string, Member>();
  for (const [member, keys] of toKeys) {
    for (const key of keys) {
      byKey.set(key, member);
    }
  }
  return fromKeys.map(([member, keys]) => {
    const found = new Set(keys.map((key) => byKey.get(key)));
    const [only] = found;
    return [member, found.size === 1 ? only : undefined];
  });
};

/**
 * Whether two unions whose members can't be told apart hold the same
 * members, each given as its text: in any order, as a union's members are
 * one choice whatever their order.
 */
export const sameMembers = (
  a: readonly string[],
  b: readonly string[]
): boolean =>
  JSON.stringify(a.toSorted(byCodeUnits)) ===
  JSON.stringify(b.toSorted(byCodeUnits));
