import { z } from "zod";

// The addresses typed or pasted on a line of an envelope on `/home-look`,
// read as mail programs write them: apart by commas, semicolons or lines,
// each bare or as `Name <name@example.com>`, whose name may stand in quotes
// with a comma of its own.

const addressSchema = z.email();

/** Whether a mail can be sent to this as it is written. */
export const isAddress = (written: string): boolean =>
  addressSchema.safeParse(written).success;

/** Up to the next comma, semicolon or line that isn't in quotes or between angle brackets. */
const part = /(?:"(?:[^"\\]|\\.)*"|<[^<>]*>|[^,;\r\n])+/gu;

/** The address in one part: what stands between its angle brackets, or all of it. */
const bare = (written: string): string =>
  (/<(?<address>[^<>]*)>\s*$/u.exec(written)?.groups?.address ?? written)
    .trim()
    .replace(/^mailto:/iu, "");

/** Each address in what was written; one that isn't whole yet stays as it is, to be put right. */
export const readAddresses = (written: string): string[] =>
  (written.match(part) ?? []).map(bare).filter((each) => each !== "");

/** Whether what was typed has come to the end of an address: a comma or semicolon outside quotes. */
export const endsAddress = (written: string): boolean =>
  /[,;\r\n]/u.test(written.replaceAll(/"(?:[^"\\]|\\.)*"?|<[^<>]*>/gu, ""));

/** The line's people with new ones put in at a place, nobody twice whatever the capitals. */
export const withAddresses = (
  people: readonly string[],
  added: readonly string[],
  at: number = people.length
): string[] => {
  const known = new Set(people.map((each) => each.toLowerCase()));
  const fresh = added.filter((each) => {
    const isNew = !known.has(each.toLowerCase());
    known.add(each.toLowerCase());
    return isNew;
  });
  return [...people.slice(0, at), ...fresh, ...people.slice(at)];
};

/** What is wrong with a line's people, in one short line; nothing when each is an address. */
export const addressError = (people: readonly string[]): string | undefined => {
  const wrong = people.filter((each) => !isAddress(each));
  const [first] = wrong;
  if (first === undefined) {
    return undefined;
  }
  return wrong.length === 1
    ? `“${first}” isn't a full address yet.`
    : `${wrong.length} of these aren't full addresses yet.`;
};
