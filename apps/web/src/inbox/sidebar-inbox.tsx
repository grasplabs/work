import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

import type { CoreConnection } from "../core-connection.ts";
import { shellStatus } from "../core-connection.ts";
import { useFrameRead } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";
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

/**
 * What waits on whoever is signed in on `core` and needs them, as someone
 * of `role` (what they decide follows from it), read without marking
 * anything read; none when core couldn't say any of it (the dot then shows
 * nothing). Who that is, the connection says (`shellStatus`): the same
 * person for the connection's life, though the role it last heard may be
 * older or newer than the frame's.
 */
const readWaitingItems = async (
  core: CoreConnection,
  role: Role
): Promise<InboxItem[] | undefined> => {
  let said: InboxItem[] | undefined;
  try {
    const { identity: signedIn } = await shellStatus(core);
    if (signedIn === undefined) {
      return undefined;
    }
    const identity = { ...signedIn, role };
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

/**
 * The frame's read of what waits, one per role and read as that role: what
 * an admin is shown (the permission requests they decide) is read afresh,
 * at once, for someone whose role changed.
 */
const waitingReads = new Map<Role, FrameRead<InboxItem[] | undefined>>();

const waitingFor = (role: Role): FrameRead<InboxItem[] | undefined> => {
  let read = waitingReads.get(role);
  if (read === undefined) {
    read = {
      name: `waiting-${role}`,
      read: async (core) => await readWaitingItems(core, role),
    };
    waitingReads.set(role, read);
  }
  return read;
};

/** What waits on the person and needs them; `undefined` until core says. */
export const useWaitingItems = (identity: Identity): InboxItem[] | undefined =>
  useFrameRead(waitingFor(identity.role)).value;
