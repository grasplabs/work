import { Button } from "@grasp-os/ui/components/button";
import type { CommandItemData } from "@grasp-os/ui/components/command";
import {
  Item,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useEffectEvent, useRef } from "react";

// The last row of a list of chats while older ones come a page at a time:
// a spinner and its words. While no page is being read, it reads the next
// once it nears the view (`readMore`): watched from when it is drawn,
// once, so it asks again only once a page came and it is drawn anew. A
// page that couldn't be read is never asked for again by itself: the row
// then offers to try again, which the person chooses.

/** What the last row of a list of chats read a page at a time stands for. */
export interface MoreChatsState {
  /** Whether older chats come after those shown, or a read that failed waits to be tried again. */
  more: boolean;
  /** Whether the next page is being read. */
  loading: boolean;
  /** Whether the last page asked for couldn't be read. */
  failed: boolean;
  /** Reads the next page. */
  readMore: () => void;
}

/** How far ahead of the view the row starts reading the next page. */
const readAhead = "0px 0px 400px 0px";

/** What scrolls `element`: its nearest ancestor that scrolls, or the window. */
const scrollerOf = (element: HTMLElement): HTMLElement | null => {
  for (
    let parent = element.parentElement;
    parent !== null;
    parent = parent.parentElement
  ) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === "auto" || overflowY === "scroll") {
      return parent;
    }
  }
  return null;
};

/** The spinner that reads the next page once it nears the view, once while it is drawn. */
const Mark = ({ onReach }: { onReach: () => void }) => {
  const mark = useRef<HTMLSpanElement>(null);
  const reach = useEffectEvent(() => {
    onReach();
  });
  useEffect(() => {
    const element = mark.current;
    const watcher = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting === true) {
          watcher.disconnect();
          reach();
        }
      },
      {
        root: element === null ? null : scrollerOf(element),
        rootMargin: readAhead,
      }
    );
    if (element !== null) {
      watcher.observe(element);
    }
    return () => {
      watcher.disconnect();
    };
  }, []);
  return (
    <span ref={mark}>
      <Spinner />
    </span>
  );
};

/** The values of the row in a Command: never a chat's. */
export const moreChatsValue = "more-chats";
export const moreChatsRetryValue = "more-chats-retry";

/**
 * The last row of the chats window's list while more come: out of use, so
 * the keys and the pointer pass it by; once a page couldn't be read, the
 * row that tries it again (`moreChatsRetryValue`, which the window runs
 * with `readMore`). None once every chat came.
 */
export const useMoreChatsRow = (
  state: MoreChatsState
): CommandItemData | null => {
  const { t } = useLingui();
  if (!state.more) {
    return null;
  }
  if (state.failed && !state.loading) {
    return {
      value: moreChatsRetryValue,
      label: t`Couldn't load more. Try again`,
      icon: RefreshCwIcon,
    };
  }
  return {
    value: moreChatsValue,
    label: t`Loading more chats`,
    disabled: true,
    media: state.loading ? (
      <Spinner />
    ) : (
      <Mark
        onReach={() => {
          state.readMore();
        }}
      />
    ),
  };
};

/**
 * The last row of a list of chats as Items while more come, as
 * `useMoreChatsRow`: drawn only then (`state.more`), as each child of an
 * ItemGroup takes a row.
 */
export const MoreChats = ({ state }: { state: MoreChatsState }) => {
  const { t } = useLingui();
  if (!state.more) {
    return null;
  }
  if (state.failed && !state.loading) {
    return (
      <Item size="sm">
        <ItemContent>
          <Button
            onClick={() => {
              state.readMore();
            }}
            size="sm"
            variant="ghost"
          >
            {t`Couldn't load more. Try again`}
          </Button>
        </ItemContent>
      </Item>
    );
  }
  return (
    <Item size="sm">
      <ItemMedia variant="default">
        {state.loading ? (
          <Spinner />
        ) : (
          <Mark
            onReach={() => {
              state.readMore();
            }}
          />
        )}
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{t`Loading more chats`}</ItemTitle>
      </ItemContent>
    </Item>
  );
};
