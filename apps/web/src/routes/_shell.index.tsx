import { createFileRoute, redirect } from "@tanstack/react-router";

import { chatPresence } from "../chat/chat-presence.ts";
import { ChatStart } from "../chat/chat-start.tsx";

// One place to start a chat. Each conversation opens on its own page.
export const Route = createFileRoute("/_shell/")({
  staticData: { chat: chatPresence.hidden },
  // Old bookmarks like /?make=app or /?make=workflow open the ordinary
  // start with the query dropped from the address.
  beforeLoad: ({ location }) => {
    if (location.searchStr !== "") {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/", search: {}, replace: true });
    }
  },
  component: ChatStart,
});
