import { recipientEmailSchema } from "@grasp-os/shared/held-edits";
import type { HomeRecipients } from "@grasp-os/shared/home-preferences";

// The addresses typed or pasted on a line of a reply's envelope, read as
// mail programs write them: apart by commas, semicolons or lines, each bare
// or as `Name <name@example.com>`, whose name may stand in quotes with a
// comma of its own. Pure.

/** The lines of an envelope that hold people. */
export type Line = keyof HomeRecipients;

/** The lines that come and go: each on its own, so both can be there at once. */
export const copies = ["cc", "bcc"] as const satisfies readonly Line[];
export type Copy = (typeof copies)[number];

/** Every line, in the order they are read. */
export const lines = ["to", ...copies] as const satisfies readonly Line[];

/** Everyone on an envelope, whatever line they are on. */
export const everyoneOf = ({ to, cc, bcc }: HomeRecipients): string[] => [
  ...to,
  ...cc,
  ...bcc,
];

/** Whether a mail can be sent to this as it is written. */
export const isAddress = (written: string): boolean =>
  recipientEmailSchema.safeParse(written).success;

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

/** The envelope with `address` on `line` alone, whatever lines it was on. */
export const movedTo = (
  people: HomeRecipients,
  address: string,
  line: Line
): HomeRecipients => {
  const others = (each: Line) =>
    people[each].filter(
      (other) => other.toLowerCase() !== address.toLowerCase()
    );
  const left = { to: others("to"), cc: others("cc"), bcc: others("bcc") };
  return { ...left, [line]: withAddresses(left[line], [address]) };
};

/** What keeps an address from getting the mail: it isn't whole yet, or another line has it already. */
export type AddressProblem =
  | { kind: "unfinished" }
  | { kind: "twice"; line: Line };

/** What is wrong with `address` on `line`; nothing when it can get the mail. Only the later of two lines says it twice. */
export const problemOf = (
  address: string,
  line: Line,
  people: HomeRecipients
): AddressProblem | undefined => {
  if (!isAddress(address)) {
    return { kind: "unfinished" };
  }
  const first = lines
    .slice(0, lines.indexOf(line))
    .find((other) =>
      people[other].some((each) => each.toLowerCase() === address.toLowerCase())
    );
  return first === undefined ? undefined : { kind: "twice", line: first };
};

/** The first address of an envelope that can't get the mail, and why. */
export const firstProblem = (
  people: HomeRecipients
): { address: string; problem: AddressProblem } | undefined => {
  for (const line of lines) {
    for (const address of people[line]) {
      const problem = problemOf(address, line, people);
      if (problem !== undefined) {
        return { address, problem };
      }
    }
  }
  return undefined;
};

/** Whether two envelopes go to the same people on the same lines. */
export const sameRecipients = (
  one: HomeRecipients,
  other: HomeRecipients
): boolean =>
  lines.every(
    (line) =>
      one[line].length === other[line].length &&
      one[line].every((each, at) => each === other[line][at])
  );
