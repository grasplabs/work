import { listedNotifications } from "@grasp-os/shared/notifications";
import type { Notification } from "@grasp-os/shared/notifications";

import type { Session } from "../core.ts";
import { frameChanged } from "../frame/frame-read.ts";

/**
 * Marks read the unread ones of the notifications a page shows, only as
 * they were when listed. The nav's count is read again once they are.
 */
export const markShownRead = async (
  session: Session,
  shown: readonly Notification[]
): Promise<void> => {
  const unread = shown.filter(({ read }) => !read);
  const [newest] = unread;
  if (unread.length > 0 && newest !== undefined) {
    await session.notifications.markRead(
      unread.slice(0, listedNotifications).map(({ id }) => id),
      newest.at
    );
    if (unread.length > listedNotifications) {
      await markShownRead(session, unread.slice(listedNotifications));
    } else {
      frameChanged();
    }
  }
};
