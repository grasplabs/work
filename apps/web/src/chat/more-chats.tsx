import type { CommandItemData } from "@grasp-os/ui/components/command";
import {
  Item,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { useLingui } from "@lingui/react/macro";

// The last row of a list of chats while older ones come a page at a time:
// a spinner and its words, which reads the next page once it comes into
// view (`onReach`). Its mark is watched where it stands, whatever scrolls
// it (the window, a dialog's list): drawn again as each page comes, so a
// page that leaves it in view reads the next.

/** The spinner that reads the next page once it is in view. */
const Mark = ({ onReach }: { onReach: () => void }) => {
  const watch = (mark: HTMLSpanElement | null): (() => void) | undefined => {
    if (mark === null) {
      return undefined;
    }
    const watcher = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting === true) {
        onReach();
      }
    });
    watcher.observe(mark);
    return () => {
      watcher.disconnect();
    };
  };
  return (
    <span ref={watch}>
      <Spinner />
    </span>
  );
};

/** The value of the row in a Command: never a chat's. */
export const moreChatsValue = "more-chats";

/**
 * The last row of the chats window's list while more come: out of use, so
 * the keys and the pointer pass it by, and `count`, the chats it shows,
 * draws it anew as each page comes.
 */
export const useMoreChatsRow = (
  onReach: () => void,
  count: number
): CommandItemData => {
  const { t } = useLingui();
  return {
    value: moreChatsValue,
    label: t`Loading more chats`,
    disabled: true,
    media: <Mark key={count} onReach={onReach} />,
  };
};

/** The last row of a list of chats as Items while more come, drawn anew as each page comes (`count`). */
export const MoreChats = ({
  onReach,
  count,
}: {
  onReach: () => void;
  count: number;
}) => {
  const { t } = useLingui();
  return (
    <Item size="sm">
      <ItemMedia variant="default">
        <Mark key={count} onReach={onReach} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{t`Loading more chats`}</ItemTitle>
      </ItemContent>
    </Item>
  );
};
