import { Button } from "@grasp-os/ui/components/button";
import { MessageScrollerItem } from "@grasp-os/ui/components/message-scroller";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useRef } from "react";
import type { ReactNode } from "react";

import { TalkTime } from "./talk-bubble.tsx";
import { talkRow } from "./talk-row-styles.ts";
import { Working } from "./working-words.tsx";

// What stands over the thread's first message: the chat's earlier messages,
// or a greeting.

const styles = stylex.create({
  // Its press, over the first message, in the middle. Over its row's room
  // (MessageScrollerItem's padding), not in it: the press stands where it
  // did when the row had no box of its own.
  older: {
    display: "flex",
    justifyContent: "center",
    marginBlock: `calc(-1 * ${space["2"]})`,
  },
});

/** What the thread has of the chat's earlier messages (`ChatView.older`). */
export interface ThreadOlder {
  /** Whether a page of them is being read now. */
  reading: boolean;
  /** Whether the last read failed: pressed, it goes again. */
  failed: boolean;
  /** Reads the page before the first message the thread has. */
  onRead: () => void;
}

/**
 * How far before the view the earlier messages' row starts their read: a
 * screen, so a page is there before the person reaches the top.
 */
const olderAhead = "100% 0px 0px 0px";

/**
 * The row over the thread's first message while the chat has earlier ones
 * (`ChatView.older`), as T3 Code's "Load earlier": their page is read once
 * the row comes within a screen of the view (`olderAhead`), so scrolling
 * up goes on with no wait, and on its press, which a keyboard reaches.
 * The rows read come in over the ones there, which stay where they were
 * on the screen, and aren't said as news (MessageScroller).
 */
const EarlierMessages = ({
  older,
  first,
}: {
  older: ThreadOlder;
  /** The first message the thread has: looked for again once it changes. */
  first: string | undefined;
}) => {
  const { t } = useLingui();
  const row = useRef<HTMLDivElement>(null);
  const read = useEffectEvent(older.onRead);
  useEffect(() => {
    const element = row.current;
    const log = element?.closest('[role="log"]');
    // Nothing to read before while the thread has no row.
    if (
      first === undefined ||
      element === null ||
      log === null ||
      log === undefined
    ) {
      return () => {
        // Nothing watched.
      };
    }
    // Watched afresh with each page: one that stays near the top after a
    // short page is read on as well.
    const near = new IntersectionObserver(
      (entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting)) {
          read();
        }
      },
      { root: log, rootMargin: olderAhead }
    );
    near.observe(element);
    return () => {
      near.disconnect();
    };
  }, [first]);
  let label = t`Earlier messages`;
  if (older.reading) {
    label = t`Loading earlier messages…`;
  } else if (older.failed) {
    label = t`Earlier messages didn't load. Try again`;
  }
  return (
    <div ref={row} {...stylex.props(styles.older)}>
      {older.reading ? (
        <Working says words={label} />
      ) : (
        <Button
          onClick={() => {
            older.onRead();
          }}
          size="sm"
          variant="ghost"
        >
          <Text as="span" color="muted" size="xs">
            {label}
          </Text>
        </Button>
      )}
    </div>
  );
};

/**
 * The earlier messages' row as the thread's first, while it has any it
 * hasn't (`older`); nothing else.
 */
export const OlderRow = ({
  older,
  rows,
}: {
  older: ThreadOlder | undefined;
  rows: readonly { id: string }[];
}) =>
  older === undefined ? null : (
    // Beside what is read (`aside`): an earlier page comes in under it, and
    // the log holds the first message in place, never this row, which stays
    // put. Laid out always, so its page is read as it comes within a screen
    // of the view (`olderAhead`).
    <MessageScrollerItem aside>
      <EarlierMessages first={rows[0]?.id} older={older} />
    </MessageScrollerItem>
  );

/** Whether a greeting stands over the thread: only where that starts. */
export const greetsOver = (
  greeting: ReactNode,
  older: ThreadOlder | undefined
) => greeting !== undefined && older === undefined;

/** What the page said before the first question, over it. */
export const GreetingRow = ({
  greeting,
  older,
  at,
}: {
  greeting: ReactNode;
  older: ThreadOlder | undefined;
  /** When what follows it began, over it. */
  at: string | undefined;
}) =>
  greetsOver(greeting, older) ? (
    <MessageScrollerItem aside>
      <TalkTime at={at} />
      {/* Only a Soul greets. */}
      <div {...stylex.props(talkRow.room)}>{greeting}</div>
    </MessageScrollerItem>
  ) : null;
