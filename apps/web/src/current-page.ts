import { useMatches, useMatchRoute, useRouter } from "@tanstack/react-router";

// Which page is the current one, in the two places that say so, by two
// rules (navigation.ts has how the router goes from page to page):
//
// - The sidebar's rows mark the page being opened, from the click on: the
//   address the router goes to (`useLocation`), as its own links tell a
//   screen reader (`aria-current`). The click is answered at once, also
//   while the page reads before it shows. `useOpenedAt` matches a route
//   pattern against it.
// - A layout's bar and breadcrumb name the page shown (`useShownPage`):
//   the router's presented matches, which change in the same frame as the
//   page beneath them, its skeleton included. The bar is never ahead of
//   the page or behind it, and leaving the layout for a page that reads
//   first leaves the bar as it is until that page's skeleton replaces the
//   layout.

/** A route's params, by name. */
type Params = Readonly<Record<string, string>>;

/** `params` as a route's: every value as its text. */
const paramsOf = (params: object): Params =>
  Object.fromEntries(
    Object.entries(params).map(([key, value]) => [key, String(value)])
  );

/** A route pattern, its params, and whether below it counts too, as `useMatchRoute` takes them. */
interface RouteAt {
  to: string;
  params?: Record<string, string>;
  fuzzy?: boolean;
}

/**
 * Whether the page being opened, from the click on, is at a route: its
 * params when it is, false when not. The router's own match
 * (`useMatchRoute`), against the page being opened while one is
 * (`pending`), which is otherwise the page shown.
 */
export const useOpenedAt = (): ((at: RouteAt) => Params | false) => {
  const router = useRouter();
  // Renders again as the router's status and either location change.
  const matchRoute = useMatchRoute();
  return (at) => {
    const found = matchRoute({
      ...at,
      pending: router.state.status === "pending",
    });
    return found === false ? false : paramsOf(found);
  };
};

/** The page shown: its route's path, its address, and its params. */
export interface ShownPage {
  route: string;
  pathname: string;
  params: Params;
}

/**
 * The page shown (a layout's bar and breadcrumb): the leaf of the router's
 * presented matches. Renders again only when it changes.
 */
export const useShownPage = (): ShownPage =>
  useMatches({
    select: (matches): ShownPage => {
      const leaf = matches.at(-1);
      return {
        route: leaf?.fullPath ?? "/",
        pathname: leaf?.pathname ?? "/",
        params: paramsOf(leaf?.params ?? {}),
      };
    },
    structuralSharing: true,
  });
