import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

import { useChatPanels } from "../chat/chat-panel.tsx";
import { GlobalChatProvider, offeredModels } from "../chat/global-chat.tsx";
import { ChatSwitcherProvider } from "../chat/list/chat-switcher.tsx";
import { shellStatus } from "../core/core-connection.ts";
import { CoreTimeoutError, timeoutMs } from "../core/core.ts";
import { AppFrame } from "../frame/app-frame.tsx";
import { frameReadsIn } from "../frame/frame-entered.ts";
import { readUnlessFresh } from "../frame/frame-read.ts";
import {
  heldWhileOnboarding,
  onboardingIsBehind,
} from "../onboarding-redirect.ts";
import { fullPageOf } from "../pages/app-address.ts";
import {
  returnPathFrom,
  signInErrorSearch,
} from "../sign-in/sign-in-errors.ts";

// The signed-in product: the app's sidebar beside the page, each page
// headed by its own site header (frame/site-header.tsx). Everyone else goes
// to the sign-in page, which sends them back here once they're in.

/**
 * The frame, with Grasp's one chat (chat/global-chat.tsx), docked beside
 * the page or floating over it, opened from the page bar's button.
 */
const ShellFrame = () => {
  const { core, identity } = Route.useRouteContext();
  const panels = useChatPanels();
  return (
    <AppFrame core={core} identity={identity} panels={panels}>
      <Outlet />
    </AppFrame>
  );
};

const Shell = () => {
  const { identity } = Route.useRouteContext();
  return (
    // The chats window, ⌘K away on every page (chat/list/chat-switcher.tsx).
    // Keyed by who is signed in: someone else signing in on the browser
    // finds nothing of theirs open.
    <ChatSwitcherProvider key={identity.userId}>
      <GlobalChatProvider>
        <ShellFrame />
      </GlobalChatProvider>
    </ChatSwitcherProvider>
  );
};

/**
 * The builders' workspace, a file of its own, which an App's route loads
 * for one who builds it (routes/_shell.apps.$app.tsx): handed down with
 * who is signed in, so the route loads it one way, wherever it is drawn.
 */
const appWorkspace = async () => await import("../apps/app-workspace.tsx");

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
          returnTo: returnPathFrom(location.pathname, location.searchStr),
          // A refused sign-in comes back here, as `error=<code>`.
          ...signInErrorSearch(location.search),
        },
      });
    }
    // A guest reaches the Apps shared with them alone (routes/guest.tsx):
    // a link to one opens it full page, and any other page their list.
    if (identity.guest === true) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({
        href: fullPageOf(location.href) ?? "/guest",
        replace: true,
      });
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
    return { identity, appWorkspace };
  },
  // What the frame shows of core's from its first paint, and the chat's
  // models, which say over the page whether anything can be asked: read
  // with the page, beside its own loader, and waited for, so they come in
  // the one fade from the empty frame. Each is kept for every part that
  // shows it (frame/frame-read.ts): only what isn't kept, is old or
  // didn't load is read, so a later load (`invalidate`, a link read ahead)
  // waits for nothing.
  loader: async ({ context: { core, identity } }) => {
    await Promise.all([
      frameReadsIn(core, identity),
      readUnlessFresh(core, offeredModels),
    ]);
  },
  component: Shell,
});
