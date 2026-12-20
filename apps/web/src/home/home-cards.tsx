import * as stylex from "@stylexjs/stylex";
import type { ComponentProps, RefObject } from "react";

import { HomeCard } from "./home-card.tsx";
import type { CardOutcome } from "./home-card.tsx";
import type { DepartStage } from "./home-departed.ts";
import type { HomeItem } from "./home-items.ts";
import { isMail } from "./home-mail-stack.ts";
import type { useMailStack } from "./home-mail-stack.ts";
import { MailTray } from "./home-mail-tray.tsx";
import { useRoom, useSecondPress } from "./home-second-press.ts";
import { homeStyles } from "./home-styles.ts";

// Home's cards beside its list, one under the other in the list's order: a
// card for each row, and all mail in one. All of them are on the page, so
// what was typed or opened in one stays as the person scrolls on, and so
// does, once it left, its line with Undo and why core refused that. A
// second press where the first one took a card away acts on no other
// (home-second-press.ts).

/** Where a card is in its leave: it settles at once, as its row is struck. */
const settledStage = (
  stage: DepartStage | undefined
): DepartStage | undefined => (stage === "striking" ? "done" : stage);

type CardProps = ComponentProps<typeof HomeCard>;

export const HomeCards = ({
  boxRef,
  cards,
  outcomes,
  stages,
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
  mail: ReturnType<typeof useMailStack>;
  /** What every card is given. */
  cardOf: (
    item: HomeItem
  ) => Omit<CardProps, "onHold" | "outcome" | "room" | "stage">;
  onHold: NonNullable<CardProps["onHold"]>;
  onRest: (rests: boolean) => void;
}) => {
  const room = useRoom(boxRef, (id) => !outcomes.has(id));
  useSecondPress(boxRef);
  const roomOf = (id: string) => (room?.id === id ? room.height : undefined);
  const { after, opens } = card?.landing ?? {};
  const held =
    after !== undefined && outcomes.has(after) && roomOf(after) !== undefined;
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
              outcome={outcomes.get(item.id)}
              room={roomOf(item.id)}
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
            held={held}
            key="mail"
            onRest={onRest}
            stage={finished ? stage : undefined}
          >
            {mails.map((each) => (
              <HomeCard
                {...cardOf(each)}
                key={each.id}
                outcome={outcomes.get(each.id)}
                room={roomOf(each.id)}
                {...(grouped
                  ? {
                      disclosure: {
                        // Opened above the mouse, it would push another mail under it.
                        open:
                          card.isOpen(each.id) && !(held && each.id === opens),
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
