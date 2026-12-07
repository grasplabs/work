import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { useState } from "react";

import { ChatBar } from "../chat/chat-bar.tsx";
import { useChatPanels } from "../chat/chat-panel.tsx";
import { ChatSwitcherProvider } from "../chat/chat-switcher.tsx";
import {
  GlobalChatProvider,
  readModels,
  useGlobalChat,
} from "../chat/global-chat.tsx";
import { shellStatus } from "../core-connection.ts";
import { CoreTimeoutError, timeoutMs } from "../core.ts";
import { AppFrame } from "../frame/app-frame.tsx";
import { readFrameEntered } from "../frame/frame-entered.ts";
import type { FrameEntered } from "../frame/frame-entered.ts";
import { heldWhileOnboarding, onboardingIsBehind } from "../landing.ts";
import { returnPathOf, signInErrorSearch } from "../sign-in-errors.ts";

// The signed-in product: the app's sidebar beside the page, each page
// headed by its own site header (frame/site-header.tsx). Everyone else goes
// to the sign-in page, which sends them back here once they're in.

/**
 * The frame, with Grasp's one chat (chat/global-chat.tsx): its idle bar over
 * the page, and the chat itself, docked beside the page or floating over it.
 */
const ShellFrame = ({ entered }: { entered: FrameEntered }) => {
  const { core, identity } = Route.useRouteContext();
  const panels = useChatPanels();
  // A page about the chat's subject fills the card (an App's workspace):
  // on a phone, where its chat is a bar to open, it ends above the bar.
  const { stage, subject } = useGlobalChat();
  return (
    <AppFrame
      core={core}
      dock={<ChatBar />}
      dockRoom={stage.bar && subject.about !== undefined}
      entered={entered}
      identity={identity}
      panels={panels}
    >
      <Outlet />
    </AppFrame>
  );
};

const Shell = () => {
  const { identity } = Route.useRouteContext();
  const { entered } = Route.useLoaderData();
  // As the shell was entered: a later load of its own (an `invalidate`)
  // reads none of it, each part keeping itself current.
  // oxlint-disable-next-line react/hook-use-state -- what it mounted with, never set
  const [first] = useState(entered);
  // Always there as it mounts: the shell shows once it was entered.
  if (first === undefined) {
    return null;
  }
  return (
    // The chats window, ⌘K away on every page (chat/chat-switcher.tsx).
    // Keyed by who is signed in: someone else signing in on the browser
    // finds nothing of theirs open.
    <ChatSwitcherProvider key={identity.userId}>
      <GlobalChatProvider models={first.models}>
        <ShellFrame entered={first.frame} />
      </GlobalChatProvider>
    </ChatSwitcherProvider>
  );
};

export const Route = createFileRoute("/_shell")({
  // Before any page's loader, so each runs for someone signed in, with
  // their identity in its context.
  beforeLoad: async ({ context: { core, readAhead }, location }) => {
    // Both as core said in the round trip that opened the tab's
    // connection, then known (shellStatus, onboardingIsBehind): no round
    // trip before each page's own reads. Nobody signed in sends nothing
    // for the onboarding.
    const [{ connected, identity }, behind] = await Promise.all([
      shellStatus(core),
      onboardingIsBehind(core),
    ]);
    if (!connected) {
      // Nobody can tell who is signed in: sending them to sign in again
      // would say they were signed out. The page's error says core can't
      // be reached, with a way to ask again, and reports no fault.
      throw new CoreTimeoutError(timeoutMs);
    }
    if (identity === undefined) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({
        to: "/sign-in",
        search: {
          // Its search too, a deep link's input among it, but not a
          // refused sign-in's error, which is the sign-in page's own.
          returnTo: returnPathOf(location.pathname, location.searchStr),
          // A refused sign-in comes back here, as `error=<code>`.
          ...signInErrorSearch(location.search),
        },
      });
    }
    // A guest reaches the Apps shared with them alone (routes/guest.tsx).
    if (identity.guest === true) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/guest", replace: true });
    }
    // Before any of the shell's links: whether they read ahead.
    readAhead?.(identity);
    // Until the company's onboarding is behind it, no page of the platform
    // opens: its admins go to the onboarding, everyone else waits.
    const held = heldWhileOnboarding({
      path: location.pathname,
      identity,
      behind,
    });
    if (held !== null) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: held, replace: true });
    }
    return { identity };
  },
  // What the frame shows of core's from its first paint (the sidebar's
  // chats, the organization's name, the AI providers' banner, and the
  // chat's models, whose lack the box says over the page): read with the
  // page, beside its own loader, one round trip each, and waited for, so
  // they come with the page in the one fade from the empty frame and none
  // pops in after it (frame/frame-entered.ts). Only as the shell is
  // entered: moving within it, preloading and `invalidate` (which runs
  // this loader again whatever `shouldReload` says) read nothing, as each
  // part keeps itself current.
  loader: async ({ cause, context: { core, identity } }) => {
    if (cause !== "enter") {
      return { entered: undefined };
    }
    const [frame, models] = await Promise.all([
      readFrameEntered(core, identity),
      readModels(core),
    ]);
    return { entered: { frame, models } };
  },
  component: Shell,
});
