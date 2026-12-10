import type { HomeBriefView } from "@grasp-os/shared/home-brief";
import { useLingui } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import type { WaitingRead } from "../inbox/read-waiting.ts";
import type { CardOutcome } from "./home-card.tsx";
import { homeItemsOf, homeOrder } from "./home-items.ts";
import type { HomeItem } from "./home-items.ts";
import type { HomeRow } from "./home-list.tsx";

// What Home shows of what it read: what waits now and what its brief
// wrote, and each card that left this visit (settled, put off, marked
// done), kept where it was for the rest of the visit, saying what became
// of it, while Home reads again. Its row stays ticked and struck while it
// was settled; put off or marked done, its row goes. A card read open
// again since it left (put back elsewhere, or a binding still waits) is
// open again here.

/** A card that left what waits this visit, kept in place. */
interface Departed {
  item: HomeItem;
  outcome: CardOutcome;
  /** The read it left in: a later read that lists it open again wins. */
  readAt: string;
}

/** Home's cards and rows from what it read, and what left this visit. */
export const useDeparted = (
  read: WaitingRead,
  brief: HomeBriefView | undefined
) => {
  const { t } = useLingui();
  const router = useRouter();
  const [departed, setDeparted] = useState<Departed[]>([]);
  const [said, setSaid] = useState("");
  const { openItems, snoozedItems, dismissedItems } = homeItemsOf(read, brief);
  const openIds = new Set(openItems.map(({ id }) => id));
  const setAside = new Map(
    [...snoozedItems, ...dismissedItems].map((item) => [item.id, item.state])
  );
  const kept = departed.filter(
    ({ item, readAt }) => !(openIds.has(item.id) && readAt !== read.feed.readAt)
  );
  const keptIds = new Set(kept.map(({ item }) => item.id));
  const outcomeOf = ({ outcome, item }: Departed): CardOutcome => {
    const state = setAside.get(item.id);
    return outcome.kind === "setAside" && state !== undefined
      ? { kind: "setAside", state }
      : outcome;
  };
  const cards = [
    ...openItems.filter(({ id }) => !keptIds.has(id)),
    ...kept.map(({ item }) => item),
  ].toSorted(homeOrder);
  const outcomes = new Map(kept.map((left) => [left.item.id, outcomeOf(left)]));
  const rows: HomeRow[] = cards
    .filter(({ id }) => outcomes.get(id)?.kind !== "setAside")
    .map((item) => ({ item, settled: outcomes.has(item.id) }));
  const readAgain = async () => {
    // `sync` waits for the read: the sidebar's frame read follows it.
    await router.invalidate({ sync: true });
  };
  /** A card left what waits (or stays, `undefined`), saying `words`. */
  const onOutcome = async (
    item: HomeItem,
    outcome: CardOutcome | undefined,
    words: string
  ): Promise<void> => {
    const { readAt } = read.feed;
    setDeparted((was) => [
      ...was.filter((left) => left.item.id !== item.id),
      ...(outcome === undefined ? [] : [{ item, outcome, readAt }]),
    ]);
    await readAgain();
    setSaid(words);
  };
  /** One put off was brought back from under the list. */
  const onBack = async (item: HomeItem) => {
    setDeparted((was) => was.filter((left) => left.item.id !== item.id));
    await readAgain();
    const { title } = item;
    setSaid(t`Back on Home: ${title}`);
  };
  return {
    cards,
    rows,
    outcomes,
    later: snoozedItems,
    onOutcome,
    onBack,
    said,
  };
};
