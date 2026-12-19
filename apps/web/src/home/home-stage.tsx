import * as stylex from "@stylexjs/stylex";
import { Activity, useState } from "react";
import type { ComponentProps, RefObject } from "react";

import { HomeCard } from "./home-card.tsx";
import type { DepartStage } from "./home-departed.ts";
import { DraftBundle, draftToggle } from "./home-draft-bundle.tsx";
import { HomeGone } from "./home-gone.tsx";
import type { HomeItem } from "./home-items.ts";
import { isMail } from "./home-mail-stack.ts";
import type { useMailStack } from "./home-mail-stack.ts";
import { homeStyles } from "./home-styles.ts";
import { useAddressChange } from "./use-address-change.ts";
import { useSettledScroll } from "./use-settled-scroll.ts";

// The one thing Home shows beside its list: the card of the lit row, or the
// drafts ready to send as one bundle. A card looked at before keeps what was
// typed or opened in it, out of sight, for as long as it is on Home: once it
// left, where its Undo stands and why core refused that. What was written on
// a mail is kept beside its card (home-mail-kept.ts).

/** Where the person was led: a new object each time, so the same card comes into view again. */
export interface Arrival {
  id: string;
}

/** The card the address, a row or Next led to last, and how to lead to one. */
export const useArrival = (
  chosen: string | undefined
): [Arrival | undefined, (id: string) => void] => {
  const [arrived, setArrived] = useState(
    chosen === undefined ? undefined : { id: chosen }
  );
  useAddressChange(chosen, (id) => {
    if (id !== arrived?.id) {
      setArrived({ id });
    }
  });
  return [
    arrived,
    (id) => {
      setArrived({ id });
    },
  ];
};

/** Where a card is in its leave: it settles at once, as its row is struck. */
const settledStage = (
  stage: DepartStage | undefined
): DepartStage | undefined => (stage === "striking" ? "done" : stage);

type CardProps = ComponentProps<typeof HomeCard>;

export const HomeStage = ({
  boxRef,
  mail: { stage: led, grouped, bundle, toggle },
  gone,
  unread,
  onList,
  arrived,
  cards,
  stages,
  cardOf,
  regroupFocus,
  onHold,
  onNext,
  onRest,
}: {
  boxRef: RefObject<HTMLDivElement | null>;
  mail: ReturnType<typeof useMailStack>;
  /** The address names a card that is gone: that is said in its place. */
  gone: boolean;
  /** Not all of Home could be read. */
  unread: boolean;
  /** On from there, to the list. */
  onList: () => void;
  arrived: Arrival | undefined;
  /** Home's cards, those that left this visit too. */
  cards: readonly HomeItem[];
  stages: ReadonlyMap<string, DepartStage>;
  /** What every card is given. */
  cardOf: (item: HomeItem) => Omit<CardProps, "onHold" | "onNext" | "stage">;
  regroupFocus: RefObject<string | undefined>;
  onHold: NonNullable<CardProps["onHold"]>;
  onNext: (() => void) | undefined;
  onRest: (rests: boolean) => void;
}) => {
  const stage = gone ? undefined : led;
  const [visited, setVisited] = useState<readonly string[]>([]);
  if (stage !== undefined && !isMail(stage) && !visited.includes(stage.id)) {
    setVisited([...visited, stage.id]);
  }
  // Under the list, as on a phone, the card led to comes up from below the
  // fold. Beside it, its top is in sight unless the last one was scrolled.
  // An address may name one draft of the bundle, which the bundle's own row
  // never does: that one comes up, however many stand over it.
  useSettledScroll(
    arrived,
    boxRef,
    () =>
      (grouped && arrived !== undefined && arrived.id !== bundle?.id
        ? draftToggle(boxRef.current, arrived.id)
        : null) ?? boxRef.current,
    "start"
  );
  if (led === undefined) {
    return null;
  }
  const mounted = [
    ...(grouped || stage === undefined ? [] : [stage]),
    ...cards.filter(
      (item) => item.id !== stage?.id && visited.includes(item.id)
    ),
  ];
  return (
    <div ref={boxRef} {...stylex.props(homeStyles.stage)}>
      {gone ? <HomeGone onList={onList} unread={unread} /> : null}
      {grouped && stage !== undefined && bundle !== undefined ? (
        <DraftBundle
          bundle={bundle}
          leaving={bundle.finished && stages.get(stage.id) === "leaving"}
          onNext={onNext}
          onRest={onRest}
        >
          {bundle.drafts.map((draft) => (
            <HomeCard
              {...cardOf(draft)}
              disclosure={{
                open: bundle.isOpen(draft.id),
                onChange: (open) => {
                  toggle(draft.id, open);
                },
              }}
              key={draft.id}
            />
          ))}
        </DraftBundle>
      ) : null}
      {mounted.map((item) => (
        <Activity
          key={item.id}
          mode={item.id === stage?.id ? "visible" : "hidden"}
        >
          <HomeCard
            {...cardOf(item)}
            onHold={onHold}
            onNext={onNext}
            regroupFocus={isMail(item) ? regroupFocus : undefined}
            stage={settledStage(stages.get(item.id))}
          />
        </Activity>
      ))}
    </div>
  );
};
