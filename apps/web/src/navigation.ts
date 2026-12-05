import type { Identity } from "@grasp-os/shared/rpc";
import type { AnyRouter } from "@tanstack/react-router";

import { hasNotLoaded } from "./load-from-core.tsx";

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
// - A page whose reads aren't in by 250 ms shows its skeleton. A warm read
//   is one round trip and core's check of the session: under that on
//   staging (where a warm save, which does more, answers in 165 to 206 ms),
//   so a usual page swaps straight in, with no skeleton between. A slower
//   one still answers the click within a quarter second, where the
//   router's own 1 s held the last page with no sign the click was seen.
//   Once shown, the skeleton stays at least 150 ms, so it never flashes,
//   and holds a page that came just after it no longer than that.
export const navigation = {
  defaultPreload: false,
  defaultPendingMs: 250,
  defaultPendingMinMs: 150,
} as const;

/**
 * Links read ahead for `identity`, once the shell knows who is signed in
 * (routes/_shell.tsx), before any of its links: never for Grasp's staff,
 * every call of whose core writes to the client's audit log as a view
 * (core's staff-audit.ts), and a link only pointed at is no page they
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
