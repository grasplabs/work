import type { Identity } from "@grasp-os/shared/rpc";

import type { CoreConnection } from "../core-connection.ts";
import { useFrameRead } from "../frame/frame-read.ts";
import { inboxItems, unread } from "./items.ts";
import type { InboxItem } from "./items.ts";
import { readWaiting } from "./read-waiting.ts";
import type { Waiting } from "./waiting.ts";

// What waits on the person, as the sidebar's Home row counts it
// (frame/app-sidebar.tsx). It is read where the frame reads its counts
// (frame/frame-read.ts), without marking a notification read (only the
// inbox, which shows them whole, does that), and of the notifications only
// those still unread count.

/** What waits, with the notifications already read left out: they need nothing. */
const unreadOnly = (waiting: Waiting): Waiting =>
  waiting.notifications.state === "ready"
    ? {
        ...waiting,
        notifications: {
          ...waiting.notifications,
          data: {
            ...waiting.notifications.data,
            page: {
              ...waiting.notifications.data.page,
              notifications:
                waiting.notifications.data.page.notifications.filter(
                  ({ read }) => !read
                ),
            },
          },
        },
      }
    : waiting;

/** The frame's read of what waits, one for each person who signs in. */
const reads = new WeakMap<
  Identity,
  (core: CoreConnection) => Promise<InboxItem[] | undefined>
>();

/**
 * What waits on `identity` and needs them, read without marking anything
 * read; none when core couldn't say any of it (the Home row then counts nothing).
 */
const readFor = (
  identity: Identity
): ((core: CoreConnection) => Promise<InboxItem[] | undefined>) => {
  const known = reads.get(identity);
  if (known !== undefined) {
    return known;
  }
  const read = async (
    core: CoreConnection
  ): Promise<InboxItem[] | undefined> => {
    let said: InboxItem[] | undefined;
    try {
      const waiting = await readWaiting(core, identity, {
        markShownRead: false,
      });
      const items = inboxItems(
        unreadOnly(waiting),
        identity,
        new Date().toISOString()
      );
      // Nothing read and something unread: core couldn't say, so say nothing.
      if (items.length > 0 || unread(waiting).length === 0) {
        said = items;
      }
    } catch {
      // Core couldn't be read: say nothing.
    }
    return said;
  };
  reads.set(identity, read);
  return read;
};

/** What waits on the person and needs them; `undefined` until core says. */
export const useWaitingItems = (identity: Identity): InboxItem[] | undefined =>
  useFrameRead(readFor(identity)).value;
