import { useRouter } from "@tanstack/react-router";
import type { RegisteredRouter, RouteIds } from "@tanstack/react-router";

import { frameChanged } from "../frame/frame-read.ts";

/**
 * The pages whose own read shows the person's chats: a chat's own page, and
 * Home, which names the chat that asked for each change that waits and
 * leaves out the news of an archived one.
 */
const pagesNamingChats: ReadonlySet<string> = new Set<
  RouteIds<RegisteredRouter["routeTree"]>
>(["/_shell/chats/$chatId", "/_shell/inbox"]);

/**
 * Shows that the person renamed or archived a chat, or took one back from
 * the archive: reads the page again where it names their chats, and on any
 * other only what the frame reads for itself (frame/frame-read.ts). Core
 * pushes the list of chats as it changes (list/chat-list.ts), so an App or
 * a workflow open beside it stays as it is. On the way to another page that
 * page is read again: it may have read the chats before.
 */
export const useChatChanged = (): (() => Promise<void>) => {
  const router = useRouter();
  return async () => {
    const { matches, status } = router.state;
    const named = matches.some(({ routeId }) => pagesNamingChats.has(routeId));
    const onTheWay = status === "pending";
    if (!named || onTheWay) {
      frameChanged();
    }
    if (named || onTheWay) {
      await router.invalidate();
    }
  };
};
