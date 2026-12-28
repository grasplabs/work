import { useRouter, useRouterState } from "@tanstack/react-router";

// Where in an App its frame is, carried in the page's own address: the
// App's routes are its own single page app's, routed in the frame
// (@grasp-os/runtime's page-runtime.ts), and the page keeps their path in
// its address, under the App's page, so Back, Forward, reload and a
// shared link all land where the person was. The App's `/` is the App's
// page itself; every other route sits under `sub` (`/apps/<id>/pages`
// in the shell, so an App's `/settings` never meets the page's own
// `/apps/<id>/settings`), and so does its `/` with a search or a hash
// (`/apps/<id>/pages?tab=2`, the router's form of `/apps/<id>/pages/`):
// the page's own search at `root` is the workspace's (`view`, `chat`, …,
// _shell.apps.$app.tsx), never the App's.
//
// What that means for a link someone wrote: any route of an App, with any
// search parameters and hash, opens from a crafted `/apps/<id>/pages/…`
// link, for whoever the App is shared with, just as a link into any
// single page app does. Nothing about the address is trusted: what the
// App reads and writes is still checked on every call, as the person who
// opened it, and an App's routes change nothing as they load (the agent's
// rules, core's chat/assistant/agent.ts); a change waits for the person's
// act on the page.

/** Where an App's routes sit in the page's address. */
export interface AppAddress {
  /** The App's `/`: its page. */
  readonly root: string;
  /** What every other route of the App sits under. */
  readonly sub: string;
}

/** The first `?` or `#` of `href`: where its path ends. */
export const pathEnd = (href: string): number => {
  const at = href.search(/[?#]/u);
  return at === -1 ? href.length : at;
};

/**
 * The page's address for the App's route `href` (`/tasks/12?tab=notes`):
 * `root` for a bare `/`, every other under `sub`.
 */
export const pageHref = ({ root, sub }: AppAddress, href: string): string => {
  const end = pathEnd(href);
  const path = href.slice(0, end);
  const rest = href.slice(end);
  if (path !== "/") {
    return `${sub}${path}${rest}`;
  }
  return rest === "" ? root : `${sub}${rest}`;
};

/** Whether the page's `pathname` is under `sub`: an App's route, its `/` with a search or a hash included. */
export const isSubPath = ({ sub }: AppAddress, pathname: string): boolean =>
  pathname === sub || pathname.startsWith(`${sub}/`);

/**
 * The App's route the page's address `href` is at: under `sub`, with the
 * address's search and hash; `/` with neither anywhere else (`root`).
 */
export const appHref = (address: AppAddress, href: string): string => {
  const end = pathEnd(href);
  const path = href.slice(0, end);
  return isSubPath(address, path)
    ? `${path.slice(address.sub.length) || "/"}${href.slice(end)}`
    : "/";
};

/** Whether the page's `pathname` is one of the App's own routes. */
export const isAppPath = (address: AppAddress, pathname: string): boolean =>
  pathname === address.root || isSubPath(address, pathname);

/**
 * The full page of the App whose page in the shell `href` is, at the same
 * route of it; undefined for any other page. For a guest, who opens Apps
 * outside the shell alone (routes/guest.tsx) and is given the same links.
 */
export const fullPageOf = (href: string): string | undefined => {
  const app = href.split(/[/?#]/u).at(2);
  // `/apps/new` makes an App; it is none.
  if (app === undefined || app === "" || app === "new") {
    return undefined;
  }
  const root = `/apps/${app}`;
  const shell = { root, sub: `${root}/pages` };
  const full = `${root}/full`;
  const path = href.slice(0, pathEnd(href));
  // The router opens the App at `/apps/<id>/` too.
  return path === `${root}/` || isAppPath(shell, path)
    ? pageHref({ root: full, sub: full }, appHref(shell, href))
    : undefined;
};

/**
 * Where in the App the page's address is now (`at`), and how the frame's
 * moves go into it (`moved`): a new history entry for a push, the current
 * one otherwise, straight into the page's history, so the App's own path,
 * search and hash are kept as the App wrote them. Once the page is on its
 * way elsewhere (the App's settings, another page), `at` is nowhere and
 * the frame's moves go nowhere: the frame never calls the page back.
 */
export const useAppAddress = (
  address: AppAddress
): {
  at: string | undefined;
  handleMoved: (href: string, push: boolean) => void;
  own: (pathname: string) => boolean;
} => {
  const router = useRouter();
  const href = useRouterState({ select: ({ location }) => location.href });
  const onPage = useRouterState({
    select: ({ location }) => isAppPath(address, location.pathname),
  });
  return {
    at: onPage ? appHref(address, href) : undefined,
    handleMoved: (next, push) => {
      if (!isAppPath(address, router.state.location.pathname)) {
        return;
      }
      // The App moved already: the address follows, which no check of
      // leaving the page stops (core/newer-build.ts, page-frame.tsx).
      const target = pageHref(address, next);
      if (push) {
        router.history.push(target, undefined, { ignoreBlocker: true });
      } else {
        router.history.replace(target, undefined, { ignoreBlocker: true });
      }
    },
    own: (pathname) => isAppPath(address, pathname),
  };
};
