import type { Identity } from "@grasp-os/shared/rpc";
import { useRouter } from "@tanstack/react-router";
import type {
  AnyRoute,
  AnyRouter,
  NavigateOptions,
} from "@tanstack/react-router";
import { useEffect } from "react";

import { hasNotLoaded } from "./core/load-from-core.tsx";
import { onItsWay } from "./core/newer-build.ts";
import { loadPartsFor } from "./page-parts.ts";

// How the app's router goes from page to page (app-routes.tsx), with
// TanStack Router's own options.
//
// - A link a person rests the pointer on, focuses or touches has its page's
//   code and reads started at once (`intent`, after the router's 50 ms
//   delay), so the click usually finds them there. What a link read so is
//   fresh for the router's 30 seconds (`defaultPreloadStaleTime`): a click
//   within them shows it without reading again. A loader therefore only
//   reads: a route whose loader does more (marks something read, records
//   an audited read, starts a sign-in) says `preload: false`, and reads
//   only when it is opened. Off until the shell knows who is signed in,
//   and off for Grasp's staff (`readAheadFor`).
// - A page opened again shows what was read last at once and reads again
//   behind it, as the router does by default (`staleTime` 0): pages count
//   on that to show what changed meanwhile (the Brain, Connectors).
// - A page whose reads aren't in by 250 ms gives way to the next: its title
//   and what else is known at once, its placeholders 150 ms later
//   (frame/delayed-skeleton.ts). A warm read
//   is one round trip and core's check of the session: under that on
//   staging (where a warm save, which does more, answers in 165 to 206 ms),
//   so a usual page swaps straight in, with no skeleton between. A slower
//   one still answers the click within a quarter second, where the
//   router's own 1 s held the last page with no sign the click was seen.
//   Once shown, the skeleton stays at least 150 ms, so it never flashes,
//   and holds a page that came just after it no longer than that.
// - A page arrives softly: each change of page is a view transition
//   (`defaultViewTransition`), the browser's own cross-fade, on the
//   motion styles.css gives it. The sidebar and the frame stand alike on
//   both sides, so only the page is seen to change. The first page
//   replaces the empty frame index.html drew: what that frame had not
//   drawn (the sidebar's rows, the page) fades in on it. A change of search or hash alone is no change of page and starts
//   none; under reduced motion none starts at all. A browser without view
//   transitions, or without their types (Safari before 18.2), just shows
//   the page: the router starts one there whatever `types` says.
// - An App opened from another page starts none either: its canvas stands
//   solid where the page's was and glides down itself, as its builders'
//   bar opens over it (apps/studio-frame.tsx), rather than fade. Moving
//   between the App's own routes is a change of page as any other, and
//   an App as the first page fades in on the frame as any first page.

/** The App at `pathname`, its own page or one of its routes past its `/`; none for a new App's. */
const appAt = (pathname: string): string | undefined => {
  const app = /^\/apps\/(?<app>[^/]+)(?:\/pages(?:\/.*)?)?\/?$/u.exec(pathname)
    ?.groups?.app;
  return app === "new" ? undefined : app;
};

const transitionAs = (
  types: string[]
): Exclude<
  NavigateOptions<AnyRouter>["viewTransition"],
  boolean | undefined
> => ({
  types: ({ pathChanged, fromLocation, toLocation }) => {
    const opened = appAt(toLocation.pathname);
    return pathChanged &&
      !matchMedia("(prefers-reduced-motion: reduce)").matches &&
      (opened === undefined ||
        fromLocation === undefined ||
        appAt(fromLocation.pathname) === opened)
      ? types
      : false;
  },
});

/** Whether this browser tells a view transition's types apart. */
// Guarded as the router guards it: not every browser has `CSS.supports`.
const typesTold = (): boolean =>
  globalThis.CSS?.supports?.("selector(:active-view-transition-type(a))") ??
  false;

/** The router's options for going from page to page, in this browser. */
export const navigation = () =>
  ({
    defaultPreload: false,
    defaultPendingMs: 250,
    defaultPendingMinMs: 150,
    ...(typesTold() ? { defaultViewTransition: transitionAs([]) } : {}),
  }) as const;

/**
 * A change of page that is the page's own fade, with `type` for styles.css
 * to tell it apart (`chat-ask`: a question asked from Chat's start opening
 * its chat); none where the browser can't tell types apart.
 */
export const pageTransitionAs = (type: string) =>
  typesTold() ? { viewTransition: transitionAs([type]) } : {};

/** The page `routeId`; none for a router without it (a test's). */
const pageOf = (
  router: Pick<AnyRouter, "routesById">,
  routeId: string
): AnyRoute | undefined =>
  new Map<string, AnyRoute>(Object.entries(router.routesById)).get(routeId);

/**
 * Whether the code of every page `path` opens is in this browser tab, and
 * the stylesheet and catalog they need, which a lean page such as the setup
 * starts without (page-parts.ts); asked for first where it isn't.
 */
const hasCodeOf = async (
  router: Pick<AnyRouter, "loadRouteChunk" | "matchRoutes" | "routesById">,
  path: string
): Promise<boolean> => {
  try {
    const pages = router
      .matchRoutes(path)
      .flatMap(({ routeId }) => pageOf(router, routeId) ?? []);
    await Promise.all([
      loadPartsFor(path),
      ...pages.map(async (page) => {
        await router.loadRouteChunk(page);
      }),
    ]);
    // A component has nothing left to load once its file came; one that
    // failed says so nowhere else until it is drawn.
    return pages.every((page) => page.options.component?.preload === undefined);
  } catch {
    return false;
  }
};

/**
 * From the setup into the platform, its home, as one movement (styles.css
 * `setup-opens`). Read first, so the setup's card glides into the page
 * itself, not into its placeholders; and not as a new document, whose
 * empty frame would stand between them: a build that went live while they
 * set up is loaded at the next page they go to (core/newer-build.ts). Only
 * with home's code here already (`usePlatformAhead`), though: a release
 * takes the files of the build before it away, and then home is loaded
 * anew as any page is.
 */
export const opensPlatform = async (
  router: Pick<
    AnyRouter,
    | "loadRouteChunk"
    | "matchRoutes"
    | "navigate"
    | "preloadRoute"
    | "routesById"
  >
): Promise<void> => {
  const arrived = (await hasCodeOf(router, "/")) ? onItsWay() : undefined;
  try {
    if (arrived !== undefined) {
      try {
        await router.preloadRoute({ to: "/" });
      } catch {
        // Read again as home opens, which says how it went.
      }
    }
    await router.navigate({ to: "/", ...pageTransitionAs("setup-opens") });
  } finally {
    arrived?.();
  }
};

/**
 * Links read ahead for `identity`, once the shell knows who is signed in
 * (routes/_shell.tsx), before any of its links: never for Grasp's staff,
 * every call of whose core writes to the client's audit log as a view
 * (core's audit/staff-audit.ts), and a link only pointed at is no page they
 * viewed.
 */
export const readAheadFor = (
  router: Pick<AnyRouter, "options" | "update">,
  identity: Pick<Identity, "staff">
): void => {
  const preload = identity.staff ? false : "intent";
  if (router.options.defaultPreload !== preload) {
    router.update({ defaultPreload: preload });
  }
};

/**
 * Loads the code of the page `routeId` ahead, while what opens it is on
 * screen: the press then finds it there, with no pointer having rested on
 * the link first (an instant click, a touch), and the page's view
 * transition starts at once. Its code only: no loader runs, so core is
 * asked nothing, for staff too. A file that fails here is the router's to
 * ask for again as the page opens, and to say so. A router without the
 * page (a test's) has nothing to load.
 */
export const useCodeAhead = (routeId: string): void => {
  const router = useRouter();
  useEffect(() => {
    const page = pageOf(router, routeId);
    if (page === undefined) {
      return;
    }
    void (async () => {
      try {
        await router.loadRouteChunk(page);
      } catch {
        // Asked for again as the page opens.
      }
    })();
  }, [router, routeId]);
};

/** Loads home's code, stylesheet and catalog ahead, while the screen that leads into the platform shows (`opensPlatform`). */
export const usePlatformAhead = (): void => {
  useCodeAhead("/_shell");
  useCodeAhead("/_shell/");
  useEffect(() => {
    void (async () => {
      try {
        await loadPartsFor("/");
      } catch {
        // Asked for again as the platform opens.
      }
    })();
  }, []);
};

/**
 * Keeps no read ahead that didn't load for the click: before each load
 * reads the router's cache, a preloaded page holding a read that came back
 * without its data (`hasNotLoaded`) is dropped, so the click reads it
 * again. One still under way is left to the click, whose page then shows
 * how it went as any page does.
 */
export const keepNoFailedPreload = (
  router: Pick<AnyRouter, "subscribe" | "clearCache">
): void => {
  router.subscribe("onBeforeLoad", () => {
    router.clearCache({
      filter: (match) => match.preload && hasNotLoaded(match.loaderData),
    });
  });
};

/**
 * Starts each page at the top of what scrolls it, the element `selector`
 * finds, or where the person left it when they go back to it, and leaves
 * it where they are reading while the page they are on is read again: the
 * router says of that too that a page was shown, and a page with something
 * being written on it is read again every few seconds (teammates/sync.ts).
 * The router's own memory would also move what stays beside the page, such
 * as the sidebar. A page that scrolls in a box of its own (Home) marks that
 * box with `data-scrolls-page`: it is new, and so at its top, each time the
 * page opens.
 */
export const startPagesAtTheirTop = (
  router: Pick<AnyRouter, "latestLocation" | "subscribe" | "update">,
  selector: string
): void => {
  /** The visit whose page is on screen. */
  let shown: string | undefined;
  /** How far down each visit's page was left. */
  const left = new Map<string | undefined, number>();
  /** The visit being opened. */
  let opening: string | undefined;
  const scrolling = () =>
    document.querySelector("[data-scrolls-page]") ??
    document.querySelector(selector);
  router.update({
    scrollToTopSelectors: [
      () =>
        router.latestLocation.state.__TSR_key === shown
          ? null
          : document.querySelector(selector),
    ],
  });
  // After the router's own, which asks for what goes to its top.
  router.subscribe("onRendered", ({ toLocation }) => {
    const visit = toLocation.state.__TSR_key;
    const place = left.get(visit);
    if (visit !== shown && place !== undefined) {
      scrolling()?.scrollTo({ top: place });
    }
    shown = visit;
  });
  router.subscribe("onBeforeLoad", ({ toLocation }) => {
    const visit = toLocation.state.__TSR_key;
    const page = scrolling();
    // Said again for a visit once its page may stand there already.
    if (visit !== opening && page !== null) {
      left.set(shown, page.scrollTop);
    }
    opening = visit;
  });
};
