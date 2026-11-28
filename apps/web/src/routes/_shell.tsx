import { useLingui } from "@lingui/react/macro";
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import type { ErrorComponentProps } from "@tanstack/react-router";

import { ChatBar } from "../chat/chat-bar.tsx";
import { useChatPanels } from "../chat/chat-panel.tsx";
import { ChatSwitcherProvider } from "../chat/chat-switcher.tsx";
import { GlobalChatProvider, useGlobalChat } from "../chat/global-chat.tsx";
import { shellStatus } from "../core-connection.ts";
import { failingUpFront, providersOf } from "../frame/ai-key-banner.tsx";
import { AppFrame } from "../frame/app-frame.tsx";
import { PageError } from "../frame/page-states.tsx";
import { heldWhileOnboarding, onboardingIsBehind } from "../landing.ts";
import { RouteError } from "../route-error.tsx";
import { signInErrorSearch } from "../sign-in-errors.ts";

// The signed-in product: the app's sidebar beside the page, each page
// headed by its own site header (frame/site-header.tsx). Everyone else goes
// to the sign-in page, which sends them back here once they're in.

/**
 * The frame, with Grasp's one chat (chat/global-chat.tsx): its idle bar over
 * the page, and the chat itself, docked beside the page or floating over it.
 */
const ShellFrame = () => {
  const { core, identity } = Route.useRouteContext();
  const panels = useChatPanels();
  // A page about the chat's subject fills the card (an App's workspace):
  // on a phone, where its chat is a bar to open, it ends above the bar.
  const { stage, subject } = useGlobalChat();
  const { failing } = Route.useLoaderData();
  return (
    <AppFrame
      core={core}
      dock={<ChatBar />}
      dockRoom={stage.bar && subject.about !== undefined}
      failing={failing}
      identity={identity}
      panels={panels}
    >
      <Outlet />
    </AppFrame>
  );
};

const Shell = () => {
  const { identity } = Route.useRouteContext();
  return (
    // The chats window, ⌘K away on every page (chat/chat-switcher.tsx).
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
 * The page to come back to after signing in: its path and search, less
 * `error`, which a refused sign-in adds and the sign-in page shows itself.
 */
const returnPathOf = (pathname: string, searchStr: string): string => {
  const search = new URLSearchParams(searchStr);
  search.delete("error");
  const rest = search.toString();
  return rest === "" ? pathname : `${pathname}?${rest}`;
};

/** Core failed or stayed out of reach while the shell asked who is in. */
class CoreUnreachableError extends Error {
  constructor() {
    // Not shown: ShellError says it in the page's language.
    super("Grasp can't be reached right now.");
    this.name = "CoreUnreachableError";
  }
}

/**
 * Says core can't be reached, with a way to ask again (not a fault, so
 * not reported), as every page shows a failure; any other error as every
 * page shows it.
 */
const ShellError = ({ error, reset, info }: ErrorComponentProps) => {
  const { t } = useLingui();
  if (!(error instanceof CoreUnreachableError)) {
    return <RouteError error={error} reset={reset} info={info} />;
  }
  return (
    <PageError
      reason={t`Grasp can't be reached right now. Try again in a moment.`}
    />
  );
};

export const Route = createFileRoute("/_shell")({
  // Before any page's loader, so each runs for someone signed in, with
  // their identity in its context.
  beforeLoad: async ({ context: { core }, location }) => {
    // Asked of core once, then known (shellStatus): no round trip before
    // each page's own reads. Whether the onboarding is behind the company
    // is asked beside it, not after it: one round trip fewer before every
    // page's reads. Nobody signed in sends nothing for it.
    const [{ connected, identity }, behind] = await Promise.all([
      shellStatus(core),
      onboardingIsBehind(core),
    ]);
    if (!connected) {
      // Nobody can tell who is signed in: sending them to sign in again
      // would say they were signed out.
      throw new CoreUnreachableError();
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
    // Grasp's staff work from the admin dashboard: nothing here is theirs.
    if (identity.staff) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/staff", replace: true });
    }
    // A guest reaches the Apps shared with them alone (routes/guest.tsx).
    if (identity.guest === true) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/guest", replace: true });
    }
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
  // Which AI providers fail, for the banner over every page (an admin's):
  // read with the page, beside its own loader, so the banner comes with
  // the page instead of pushing it down, under the person's pointer, once
  // it is up. Only as the shell is entered: moving within it, preloading
  // and `invalidate` (which runs this loader again whatever
  // `shouldReload` says) read nothing, as the banner keeps itself current,
  // reading again every minute.
  loader: async ({ cause, context: { core, identity } }) => ({
    failing:
      cause === "enter"
        ? await failingUpFront(identity, providersOf(core))
        : undefined,
  }),
  component: Shell,
  errorComponent: ShellError,
});
