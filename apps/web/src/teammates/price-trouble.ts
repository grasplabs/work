import type { Card } from "@grasp-os/shared/teammates";

// Why a quote has no total, told apart by what would help: a price list, a
// clearer request, or one price for each product. Pure.

export interface Trouble {
  /** Asked for, and in no price list. */
  missing: string[];
  /** Words of the request that don't say how many are meant. */
  unclear: string[];
  /** Nothing in the request could be told as so many of a product. */
  unnamed: boolean;
  /** Prices that can't be in one quote: two for a product, or in two currencies. */
  clash: string[];
  /** Files whose prices can't be read. */
  unreadable: string[];
  /** No file went with it at all. */
  noList: boolean;
}

/** A request that is nothing but so many of one product. */
const oneProduct = /^\d+\s[^\n.,;:!?]+$/u;

/**
 * Core gives the words it couldn't price, the whole request where it found
 * none, and beside them the prices it couldn't choose between, and says
 * whether that was for doubt (`conflict`) or for want of a price.
 */
export const priceTrouble = ({
  failure,
  unmatched,
  unreadableFiles,
  reasons,
  sources,
  task,
}: Pick<
  Card,
  "failure" | "reasons" | "sources" | "task" | "unmatched" | "unreadableFiles"
>): Trouble | undefined => {
  if (failure !== "prices") {
    return undefined;
  }
  const noList = sources.every(({ kind }) => kind !== "reference");
  const doubt = reasons.includes("conflict");
  const said = unmatched.filter(
    (each) => (each !== task || oneProduct.test(task)) && task.includes(each)
  );
  const clash = unmatched.filter((each) => !task.includes(each));
  return {
    // Found in a list that can't be read, it would not be missing.
    missing: doubt || unreadableFiles.length > 0 ? [] : said,
    unclear: doubt && clash.length === 0 ? said : [],
    unnamed:
      unmatched.includes(task) && said.length === 0 && (doubt || !noList),
    clash,
    unreadable: unreadableFiles,
    noList,
  };
};

/** Whether one more price list is all it takes: files add up, so none makes an unclear one or an unclear request any clearer. */
export const needsOnlyPrices = ({
  unclear,
  unnamed,
  clash,
  unreadable,
}: Trouble): boolean =>
  !unnamed && unclear.length + clash.length + unreadable.length === 0;
