import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { SiteHeader } from "../frame/site-header.tsx";
import type { WaitingRead } from "../inbox/read-waiting.ts";
import { notLoadedText } from "../load-from-core.tsx";
import { HomeCard } from "./home-card.tsx";
import type { CardOutcome } from "./home-card.tsx";
import { HomeEmpty, HomeGreeting } from "./home-greeting.tsx";
import { countOpenHomeItems, homeItemsOf, homeOrder } from "./home-items.ts";
import type { HomeItem } from "./home-items.ts";
import { HomeListFoot } from "./home-list-foot.tsx";
import { HomeList, SHOWN_ROWS } from "./home-list.tsx";
import { homeStyles } from "./home-styles.ts";

// Home: what waits on the person, for every person, in two columns. On
// the left the greeting, which says how many things wait, the list of
// them, and what waits for later; on the right a card each, to act on in
// place. A card the person settles, puts off or dismisses stays where it
// was for the rest of the visit, saying what became of it, while Home
// reads again: the count here and the sidebar's are the same read
// (`countOpenHomeItems`). The weekly report's row stands at the head of
// the list on the day it is ready, at its foot on every other day.

/** A card that left what waits this visit, kept in place. */
interface Departed {
  item: HomeItem;
  outcome: CardOutcome;
  /** The read it left in: a later read that lists it open again wins. */
  readAt: string;
}

export const HomePage = ({
  read,
  chosen,
  name,
  report,
  reportReady,
}: {
  read: WaitingRead;
  /** The card a row picked (`?item=`). */
  chosen: string | undefined;
  /** The person's first name, for the greeting. */
  name: string | undefined;
  /** The weekly report's row, while the company has a programme. */
  report: ReactNode;
  /** The report is ready today: its row leads the list. */
  reportReady: boolean;
}) => {
  const { t, i18n } = useLingui();
  const router = useRouter();
  const stream = useRef<HTMLUListElement>(null);
  const [departed, setDeparted] = useState<Departed[]>([]);
  const [said, setSaid] = useState("");
  const [all, setAll] = useState(false);
  const { openItems, snoozedItems, dismissedItems } = homeItemsOf(read);
  const openIds = new Set(openItems.map(({ id }) => id));
  const setAside = new Map(
    [...snoozedItems, ...dismissedItems].map((item) => [item.id, item.state])
  );
  // A card read open again since it left (put back elsewhere, or a binding
  // still waits) is open again here.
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
  const rows = cards
    .filter(({ id }) => outcomes.get(id)?.kind !== "setAside")
    .map((item) => ({ item, settled: outcomes.has(item.id) }));
  // Nothing left yet this visit: Home is as it arrived.
  const arriving = departed.length === 0;
  const readAgain = async () => {
    // `sync` waits for the read: the sidebar's frame read follows it.
    await router.invalidate({ sync: true });
  };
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
  const onBack = async (item: HomeItem) => {
    setDeparted((was) => was.filter((left) => left.item.id !== item.id));
    await readAgain();
    const { title } = item;
    setSaid(t`Back on Home: ${title}`);
  };
  // A row picked: its card comes into view, with a ring for a moment.
  useEffect(() => {
    if (chosen === undefined) {
      return;
    }
    const card = [
      ...(stream.current?.querySelectorAll<HTMLElement>("[data-home-item]") ??
        []),
    ].find((each) => each.dataset.homeItem === chosen);
    card?.scrollIntoView({ block: "nearest" });
  }, [chosen]);
  const notLoaded = read.notRead
    .map((part) => notLoadedText(part, i18n))
    .filter((text) => text !== undefined);
  return (
    <div {...stylex.props(homeStyles.screen)}>
      <SiteHeader crumbs={[{ label: t`Home` }]} />
      <div {...stylex.props(homeStyles.pane)}>
        <div {...stylex.props(homeStyles.frame)}>
          <div {...stylex.props(homeStyles.page)}>
            <div {...stylex.props(homeStyles.left)}>
              <HomeGreeting
                arriving={arriving}
                name={name}
                open={countOpenHomeItems(read.feed)}
                complete={notLoaded.length === 0}
              />
              {reportReady ? report : null}
              {rows.length === 0 ? null : (
                <HomeList all={all} chosen={chosen} rows={rows} />
              )}
              <HomeListFoot
                all={all}
                later={snoozedItems}
                more={Math.max(0, rows.length - SHOWN_ROWS)}
                onAll={() => {
                  setAll(!all);
                }}
                onBack={onBack}
              />
              {reportReady ? null : report}
            </div>
            <div {...stylex.props(homeStyles.cards)}>
              {notLoaded.length === 0 ? null : (
                <Alert variant="warning">
                  <AlertDescription>{notLoaded.join(" ")}</AlertDescription>
                </Alert>
              )}
              {cards.length === 0 && notLoaded.length === 0 ? (
                <HomeEmpty />
              ) : null}
              {cards.length > 0 && (
                <ul
                  aria-label={t`Cards`}
                  ref={stream}
                  {...stylex.props(homeStyles.stream)}
                >
                  {cards.map((item, index) => (
                    <HomeCard
                      directory={read.directory}
                      flash={item.id === chosen}
                      item={item}
                      key={item.id}
                      onOutcome={onOutcome}
                      outcome={outcomes.get(item.id)}
                      step={2 + index * 0.6}
                    />
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      </div>
      {/* What was done with a card, for a screen reader: the card says it too. */}
      <output aria-live="polite" {...stylex.props(visuallyHidden)}>
        {said}
      </output>
    </div>
  );
};
