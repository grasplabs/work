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
//   only when it is opened.
// - A page opened again shows what was read last at once and reads again
//   behind it, as the router does by default (`staleTime` 0): pages count
//   on that to show what changed meanwhile (the Brain, Connectors).
// - A page whose reads aren't in by 100 ms shows its skeleton, so a click
//   always answers; once shown, the skeleton stays at least 200 ms, so it
//   never flashes. The router's own 1 s and 500 ms held the last page for
//   up to a second with no sign the click was seen.
export const navigation = {
  defaultPreload: "intent",
  defaultPendingMs: 100,
  defaultPendingMinMs: 200,
} as const;
