import {
  useLocation,
  useMatches,
  useMatchRoute,
  useRouterState,
} from "@tanstack/react-router";

// Which page is the current one, in the two places that say so, by two
// rules (navigation.ts has how the router goes from page to page):
//
// - The sidebar's rows mark the page being opened, from the click on: the
//   address the router goes to, as its own links tell a screen reader
//   (`aria-current`). The click is answered at once, also while the page
//   reads before it shows.
// - A layout's bar and breadcrumb name the page shown: the router's
//   presented matches, which change in the same frame as the page beneath
//   them, its skeleton included. The bar is never ahead of the page or
//   behind it, and leaving the layout for a page that reads first leaves
//   the bar as it is until that page's skeleton replaces the layout.
//
// Every row and bar that decides which page is current asks here.

/** Where to look for a page: a route's path, its params, and whether below it counts too. */
interface PageAt {
  to: string;
  params?: Record<string, string>;
  fuzzy?: boolean;
}

/** Whether a page is at `at`: its params when it is, false when not. */
type At = (at: PageAt) => Record<string, string> | false;

/**
 * The page being opened, from the click on (the sidebar's rows): its
 * address, and whether it is a page (`at`). Once nothing is being opened,
 * the page shown.
 */
export const useOpenedPage = (): {
  pathname: string;
  search: Record<string, unknown>;
  at: At;
} => {
  const { pathname, search } = useLocation();
  const matchRoute = useMatchRoute();
  // While a page is being opened, the router matches against it alone when
  // asked for `pending`; otherwise against the page shown, which is it.
  const pending = useRouterState({
    select: (state) => state.status === "pending",
  });
  return {
    pathname,
    search,
    at: ({ to, params, fuzzy = false }) => {
      const found = matchRoute({ to, params, fuzzy, pending });
      return found === false ? false : { ...found };
    },
  };
};

/**
 * The page shown (a layout's bar and breadcrumb): its address, and whether
 * it is a page (`at`), as the router presents it.
 */
export const useShownPage = (): { pathname: string; at: At } => {
  const presented = useMatches();
  const shown = presented.at(-1);
  return {
    pathname: shown?.pathname ?? "/",
    at: ({ to, params, fuzzy = false }) => {
      const match = presented.findLast(
        ({ fullPath }) =>
          fullPath === to || (fuzzy && fullPath.startsWith(`${to}/`))
      );
      if (match === undefined) {
        return false;
      }
      const found: Record<string, string> = { ...match.params };
      const same =
        params === undefined ||
        Object.entries(params).every(([key, value]) => found[key] === value);
      return same ? found : false;
    },
  };
};
