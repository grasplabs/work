// The numbers someone put in a draft that were in nothing its teammate had:
// said beside the draft, as a wrong price or date is the costliest slip.
// Never in the way: what is copied is what the person wrote. Pure.

const number = /\d+(?:[.,:]\d+)*/gu;

const numbersIn = (text: string): string[] => text.match(number) ?? [];

/** Each number of `text` that none of `known` has, once, as it was written. */
export const addedNumbers = (
  text: string,
  known: readonly string[]
): string[] => {
  const had = new Set(known.flatMap(numbersIn));
  return [...new Set(numbersIn(text))].filter((each) => !had.has(each));
};
