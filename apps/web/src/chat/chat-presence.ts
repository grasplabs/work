import { useMatches } from "@tanstack/react-router";

import { useShownPage } from "./active-chat.ts";
import type { ShownPage } from "./active-chat.ts";
import { chatPlacement, openChat } from "./chat-layout.ts";
import type { ChatPlacement } from "./chat-layout.ts";

// Where Grasp's one chat may show on a page (global-chat.tsx): a page
// says so on its route, in TanStack Router's own static data, and the
// deepest route that says it is the one that holds, so a page's own pages
// follow it; every other page has the chat everywhere. A page that says
// which App or workflow it is about (chat-subject.ts) has it docked where
// its route has no place for it (`presenceOn`): the route alone can't tell
// an App from one that is archived or not found. A route the router
// doesn't nest (an escaped one, `$app_`) says it for itself.
//
//   export const Route = createFileRoute("/_shell/")({
//     staticData: { chat: chatPresence.hidden },
//   });
//
// Where the chat was last put and isn't allowed, it doesn't show, and
// isn't closed: on another page it shows there again. Opened on a page,
// it opens where it was put if the page allows that, or where the page
// allows first (`placementOn`).

/** Where the chat may show on a page. */
export interface ChatPresence {
  placements: readonly ChatPlacement[];
}

/** The chat's presences pages choose from. */
export const chatPresence = {
  /** Every page's but those that say otherwise: the chat anywhere. */
  everywhere: { placements: ["docked", "floating"] },
  /**
   * A page the chat builds, about its subject (an App's workspace, a
   * workflow's page: chat-subject.ts): the chat docked beside it, part of
   * the page rather than a window over it.
   */
  docked: { placements: ["docked"] },
  /**
   * A page where Grasp's chat has no place: Chat's start and a chat's own
   * page, which are where to ask already. An App's and a workflow's page
   * too, until they say what they are about.
   */
  hidden: { placements: [] },
} as const satisfies Record<string, ChatPresence>;

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    /** Where Grasp's chat may show on this route's pages (chat/chat-presence.ts). */
    chat?: ChatPresence;
  }
}

/**
 * Where the chat may show on this page: its deepest route's say, or
 * everywhere. Selected, so that the frame, the chat and the page that read
 * it are drawn again only when it changes, not at every step of a page's
 * load, which the router's matches tell one by one.
 */
export const useChatPresence = (): ChatPresence =>
  useMatches({
    select: (matches) =>
      matches.findLast(({ staticData }) => staticData.chat !== undefined)
        ?.staticData.chat ?? chatPresence.everywhere,
  });

/**
 * Where the chat may show on a page whose route says `routed`, about
 * `page`: docked beside where its subject is built, as part of the page,
 * and where the route gives it no place.
 */
export const presenceOn = (
  routed: ChatPresence,
  page: ShownPage | undefined
): ChatPresence =>
  page !== undefined &&
  (page.at === "building" || routed.placements.length === 0)
    ? chatPresence.docked
    : routed;

/** Whether the chat may show `placement` on a page with `presence`. */
export const allows = (
  presence: ChatPresence,
  placement: ChatPlacement
): boolean => presence.placements.includes(placement);

/**
 * Where the chat opens on a page with `presence`: `wanted` where the page
 * allows it, or where it allows first; none where it allows nowhere.
 */
export const placementOn = (
  presence: ChatPresence,
  wanted: ChatPlacement
): ChatPlacement | undefined =>
  allows(presence, wanted) ? wanted : presence.placements[0];

/**
 * Opens the chat on this page: `wanted`, or where it was last put, where
 * the page allows that, or where the page allows first; not at all on a
 * page that allows it nowhere.
 */
export const useOpenChat = (): ((wanted?: ChatPlacement) => void) => {
  const presence = presenceOn(useChatPresence(), useShownPage());
  return (wanted) => {
    const placement = placementOn(presence, wanted ?? chatPlacement());
    if (placement !== undefined) {
      openChat(placement);
    }
  };
};
