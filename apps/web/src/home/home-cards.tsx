import * as stylex from "@stylexjs/stylex";
import type { ComponentProps, RefObject } from "react";

import { HomeCard } from "./home-card.tsx";
import type { CardOutcome } from "./home-card.tsx";
import type { DepartStage } from "./home-departed.ts";
import type { HomeItem } from "./home-items.ts";
import { isMail } from "./home-mail-stack.ts";
import type { useMailStack } from "./home-mail-stack.ts";
import { MailTray } from "./home-mail-tray.tsx";
import { useHeldAfterMoves } from "./home-moves.ts";
import { homeStyles } from "./home-styles.ts";
import { useSettledScroll } from "./use-settled-scroll.ts";

// Home's cards beside its list, one under the other in the list's order: a
// card for each row, and all mail in one. All of them are on the page, so
// what was typed or opened in one stays as the person scrolls on, and so
// does, once it left, its line with Undo and why core refused that. A card
// acted on closes to that line at once, which is brought into view.

/** Where a card is in its leave: it settles at once, as its row is struck. */
const settledStage = (
  stage: DepartStage | undefined
): DepartStage | undefined => (stage === "striking" ? "done" : stage);

/** The card of `id` in `box`, or its mail in the card of them all. */
export const cardIn = (box: HTMLElement | null, id: string) =>
  box?.querySelector<HTMLElement>(
    `[data-home-mail="${CSS.escape(id)}"], [data-home-slot="${CSS.escape(id)}"]`
  );

type CardProps = ComponentProps<typeof HomeCard>;

export const HomeCards = ({
  boxRef,
  cards,
  outcomes,
  stages,
  went,
  mail: { card, toggle },
  cardOf,
  onHold,
  onRest,
}: {
  boxRef: RefObject<HTMLDivElement | null>;
  /** Home's cards in their order, those that left this visit too. */
  cards: readonly HomeItem[];
  outcomes: ReadonlyMap<string, CardOutcome>;
  stages: ReadonlyMap<string, DepartStage>;
  /** The card the person just had leave, or come back: a new object each time. */
  went: { id: string } | undefined;
  mail: ReturnType<typeof useMailStack>;
  /** What every card is given. */
  cardOf: (item: HomeItem) => Omit<CardProps, "onHold" | "stage">;
  onHold: NonNullable<CardProps["onHold"]>;
  onRest: (rests: boolean) => void;
}) => {
  useHeldAfterMoves(
    boxRef,
    cards
      .flatMap((item) => {
        if (isMail(item)) {
          return item.id === card?.id ? card.mails : [];
        }
        return [item];
      })
      .map(({ id }) => ({
        id,
        left: outcomes.has(id),
        open: card?.isOpen(id) === true,
      }))
  );
  useSettledScroll(went, boxRef, () =>
    cardIn(boxRef.current, went?.id ?? "")?.querySelector<HTMLElement>(
      "[data-home-receipt], h3 button[aria-expanded]"
    )
  );
  return (
    <div ref={boxRef} {...stylex.props(homeStyles.stream)}>
      {cards.map((item) => {
        const stage = settledStage(stages.get(item.id));
        if (!isMail(item)) {
          return (
            <HomeCard
              {...cardOf(item)}
              key={item.id}
              onHold={onHold}
              stage={stage}
            />
          );
        }
        if (card === undefined || item.id !== card.id) {
          return null;
        }
        const { finished, grouped, mails } = card;
        return (
          <MailTray
            card={card}
            key="mail"
            onRest={onRest}
            stage={finished ? stage : undefined}
          >
            {mails.map((each) => (
              <HomeCard
                {...cardOf(each)}
                key={each.id}
                {...(grouped
                  ? {
                      disclosure: {
                        open: card.isOpen(each.id),
                        onChange: (open: boolean) => {
                          toggle(each.id, open);
                        },
                      },
                    }
                  : { onHold, stage })}
              />
            ))}
          </MailTray>
        );
      })}
    </div>
  );
};
