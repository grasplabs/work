import type { Card } from "@grasp-os/shared/teammates";

// Why a quote has no total, told apart by what would help: a price list, or
// a clearer request; and which of its files another list takes the place of.
// Pure.

/** A row of a price list, as core names it. */
export interface PriceRow {
  item: string;
  currency: string;
  amount: number;
}

export interface Trouble {
  /** Asked for, and no row of a price list fits it. */
  missing: string[];
  /** Asked for, and more than one product of the list fits it. */
  several: { asked: string; rows: PriceRow[] }[];
  /** A product the list has more than one price for. */
  twice: PriceRow[][];
  /** Prices that can't be in one quote, such as in two currencies. */
  clash: PriceRow[];
  /** Words of the request that don't say how many are meant. */
  unclear: string[];
  /** Nothing in the request could be told as so many of a product. */
  unnamed: boolean;
  /** Price lists whose amounts aren't clear. */
  unreadable: string[];
  /** Files no price could be read from: a price list, or something of the customer's. */
  without: string[];
  /** No file went with it at all. */
  noList: boolean;
}

type Told = Pick<
  Card,
  "failure" | "reasons" | "sources" | "task" | "unmatched" | "unreadableFiles"
>;

/** A request that is nothing but so many of one product. */
const oneProduct = /^\d+\s[^\n.,;:!?]+$/u;
const rowForm = /^(?<item>.+) (?<currency>[A-Z]{3}) (?<amount>\d+(?:\.\d+)?)$/u;
/** A table is only ever a list: any other file may be the customer's own. */
const isTable = (name: string | null): boolean =>
  name !== null && /\.csv$/iu.test(name);

/** The files that went with it, in the order core keeps them. */
const filesOf = ({ sources }: Pick<Card, "sources">) =>
  sources.filter(({ kind }) => kind === "reference");

const rowOf = (words: string): PriceRow | undefined => {
  const { item, currency, amount } = rowForm.exec(words)?.groups ?? {};
  return item === undefined || currency === undefined || amount === undefined
    ? undefined
    : { item, currency, amount: Number(amount) };
};

/** Whether what a draft was written from no longer stands as it did. */
export const isOutdated = ({ reasons }: Pick<Card, "reasons">): boolean =>
  reasons.some((reason) => ["changed", "withdrawn", "erased"].includes(reason));

/**
 * Core gives the words it couldn't price, the whole request where it found
 * none, each with the rows after it that it couldn't choose between, and
 * says whether that was for doubt (`conflict`) or for want of a price.
 */
export const priceTrouble = (card: Told): Trouble | undefined => {
  const { failure, unmatched, unreadableFiles, reasons, task } = card;
  // Of one that isn't current core keeps the words back, and it is to be written again first.
  if (failure !== "prices" || isOutdated({ reasons })) {
    return undefined;
  }
  const groups: { asked: string; rows: PriceRow[] }[] = [];
  for (const words of unmatched) {
    const row = task.includes(words) ? undefined : rowOf(words);
    if (row === undefined) {
      groups.push({ asked: words, rows: [] });
    } else {
      groups.at(-1)?.rows.push(row);
    }
  }
  const files = filesOf(card);
  const noList = files.length === 0;
  const doubt = reasons.includes("conflict");
  const said = groups
    .filter(
      ({ asked, rows }) =>
        rows.length === 0 && (asked !== task || oneProduct.test(task))
    )
    .map(({ asked }) => asked);
  const several = groups.filter(
    ({ rows }) => new Set(rows.map(({ item }) => item)).size > 1
  );
  const same = groups
    .map(({ rows }) => rows)
    .filter(
      (rows) =>
        rows.length > 0 && new Set(rows.map(({ item }) => item)).size === 1
    );
  // Where rows say what the doubt is, words without any are only not in the list.
  const isUnclear = doubt && groups.every(({ rows }) => rows.length === 0);
  // Found in a list that can't be read, it would not be missing.
  const allUnread = !noList && unreadableFiles.length >= files.length;
  return {
    missing: isUnclear || allUnread ? [] : said,
    several,
    twice: same.filter((rows) => rows.length > 1),
    clash: same.filter((rows) => rows.length === 1).flat(),
    unclear: isUnclear ? said : [],
    unnamed:
      unmatched.includes(task) && said.length === 0 && (doubt || !noList),
    unreadable: unreadableFiles.filter(isTable),
    without: unreadableFiles.filter((name) => !isTable(name)),
    noList,
  };
};

/** Whether it has to be asked in other words: no price list makes those clearer. */
export const needsOtherWords = ({
  several,
  clash,
  unclear,
  unnamed,
}: Trouble): boolean =>
  unnamed || several.length + clash.length + unclear.length > 0;

/** Where the files stand, among the ones that went with it, that have one of `names`. */
export const filesNamed = (
  card: Pick<Card, "sources">,
  names: readonly (string | null)[]
): number[] =>
  filesOf(card).flatMap(({ name }, at) => (names.includes(name) ? [at] : []));

/**
 * Where the price lists stand that another one takes the place of: those
 * that aren't clear, and those with two prices for a product asked for.
 * What isn't surely a list stays: no price is read from it either way.
 */
export const listsToReplace = (
  card: Pick<Card, "sources" | "unreadableFiles">,
  { twice }: Trouble
): number[] => {
  const files = filesOf(card);
  const items = twice.flatMap((rows) => rows.map(({ item }) => item));
  return files.flatMap(({ name, excerpt }, at) => {
    const namesakes = files.filter((file) => file.name === name).length;
    // By name alone: of two with one name, of which one can be read, neither is known to be it.
    const unread =
      isTable(name) &&
      card.unreadableFiles.filter((each) => each === name).length === namesakes;
    return unread || items.some((item) => excerpt.includes(item)) ? [at] : [];
  });
};

/** Whether a price could be read from a file that went with it. */
export const hasPrices = (
  card: Pick<Card, "sources" | "unreadableFiles">
): boolean => filesOf(card).length > card.unreadableFiles.length;

/** The files a quote's prices were read from: those with a line that has a product of it and a price. */
export const listsUsed = ({
  block,
  sources,
}: Pick<Card, "block" | "sources">): Card["sources"] => {
  const items = block.split("\n").flatMap((line) => {
    const at = line.indexOf(" × ");
    return at === -1 ? [] : [line.slice(0, at)];
  });
  return filesOf({ sources }).filter(
    ({ cited, excerpt }) =>
      cited &&
      excerpt.split("\n").some((line) => {
        const bare = line.trim().replace(/^"/u, "");
        return items.some(
          (item) =>
            bare.startsWith(item) &&
            /^"?[\s;,].*(?:€|\b[A-Z]{3}\b).*$/u.test(bare.slice(item.length)) &&
            /\d/u.test(bare.slice(item.length))
        );
      })
  );
};
