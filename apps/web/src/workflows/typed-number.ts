// A number as a person types and reads it, in the page's language ("1,234.5",
// "1.234,5"), the one way for every field of a workflow that takes one. It is
// read only as that language writes it, thousands set apart or not: "1,5" is
// no number in English, where it could be 1.5 or most of 1,500, so its field
// says so rather than guess. What is read is exactly what was typed, no digit
// rounded away. Pure.

/** What sets thousands and decimals apart in `locale`. */
const marksOf = (locale: string): { group: string; decimal: string } => {
  const parts = new Intl.NumberFormat(locale, {
    useGrouping: "always",
  }).formatToParts(12_345.6);
  const find = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return { group: find("group"), decimal: find("decimal") };
};

/** Every digit of a number, however small it is. */
const whole = { maximumFractionDigits: 100 } as const;

/** `value` as `locale` writes it, with every digit it has. */
export const numberText = (value: number, locale: string): string =>
  new Intl.NumberFormat(locale, whole).format(value);

/** The number `typed` is in `locale`; none where it isn't one, may be read two ways, or has more digits than a number holds. */
export const typedNumber = (
  typed: string,
  locale: string
): number | undefined => {
  const { group, decimal } = marksOf(locale);
  const text = typed.trim().replace("−", "-");
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  // A space between thousands is any space: a keyboard has only one.
  const [before = "", after = "", ...more] = (
    /^\s$/u.test(group) ? unsigned.replaceAll(/\s/gu, group) : unsigned
  ).split(decimal);
  const [first = "", ...thousands] = before.split(group);
  const grouped =
    thousands.length === 0 ||
    (/^[1-9]\d{0,2}$/u.test(first) &&
      thousands.every((each) => /^\d{3}$/u.test(each)));
  const digits = [first, ...thousands].join("");
  if (
    more.length > 0 ||
    !grouped ||
    !/^\d*$/u.test(digits) ||
    !/^\d*$/u.test(after) ||
    digits + after === ""
  ) {
    return undefined;
  }
  const fraction = after.replace(/0+$/u, "");
  const plain = `${negative ? "-" : ""}${digits.replace(/^0+(?=\d)/u, "") || "0"}${fraction === "" ? "" : `.${fraction}`}`;
  const value = Number(plain);
  const held = new Intl.NumberFormat("en", {
    ...whole,
    useGrouping: false,
  }).format(value);
  // Never `-0`, which is written as no other number is.
  return held === plain ? value + 0 : undefined;
};

// What is typed in a number's place and is none has nowhere else to stand
// than where the number does. It goes there as words with this mark before
// them, which no keyboard types: its field shows them again, though its panel
// closed meanwhile, and nothing that holds one is ever saved (autosave.tsx).
const unfinishedMark = "\uE000";

/** `typed`, no number yet, as what stands in a number's place until it is one. */
export const unfinishedNumber = (typed: string): string =>
  `${unfinishedMark}${typed}`;

/** What was typed, where `value` stands for a number that isn't one yet. */
export const unfinishedIn = (value: unknown): string | undefined =>
  typeof value === "string" && value.startsWith(unfinishedMark)
    ? value.slice(unfinishedMark.length)
    : undefined;

/** Whether `text`, a field's, holds a number that isn't one yet. */
export const holdsUnfinished = (text: string): boolean =>
  text.includes(unfinishedMark);
