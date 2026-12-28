import { listedNotifications } from "@grasp-os/shared/notifications";
import type { Notification } from "@grasp-os/shared/notifications";

import type { Session } from "../core/core.ts";

/**
 * Marks read the unread ones of the notifications a page shows, only as
 * they were when listed.
 */
export const markShownRead = async (
  session: Session,
  unread: readonly Notification[]
): Promise<void> => {
  const batch = unread.slice(0, listedNotifications);
  if (batch.length > 0) {
    // Home puts urgent notices first. Only the timestamps in this batch
    // say how recently the person saw its notices.
    const latest = Math.max(...batch.map(({ at }) => Date.parse(at)));
    await session.notifications.markRead(
      batch.map(({ id }) => id),
      new Date(latest).toISOString()
    );
    if (unread.length > listedNotifications) {
      await markShownRead(session, unread.slice(listedNotifications));
    }
  }
};
