import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { keepRead } from "../frame/frame-read.ts";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { firstSuites } from "../home/first-account.tsx";
import { HomePage } from "../home/home-page.tsx";
import { HomePending } from "../home/home-pending.tsx";
import { readWaiting } from "../inbox/read-waiting.ts";
import { waitingFor } from "../inbox/sidebar-inbox.tsx";
import { loadFromCore } from "../load-from-core.tsx";

// Home at its address, the same for every person: what waits on them,
// each with its card to act on in place (home/home-page.tsx). The
// sidebar's Home row leads here, with how many wait; the card a row
// picked (`?item=`) is the address.

const Home = () => {
  const { t } = useLingui();
  const { waiting, suites } = Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  const { item } = Route.useSearch();
  if (waiting.state !== "ready") {
    return <PageNotLoaded crumbs={[{ label: t`Home` }]} page={waiting} />;
  }
  return (
    <HomePage
      chosen={item}
      identity={identity}
      suites={suites}
      read={waiting.data}
    />
  );
};

export const Route = createFileRoute("/_shell/inbox")({
  // Its loader reads with what waits (inbox/read-waiting.ts), which only this page's
  // own file holds: they come in that file together (vite.config.ts).
  codeSplitGroupings: [["loader", "component"]],
  // The card picked. A value it doesn't know (an edited address) is left
  // out, as every other page's address does, rather than an error page.
  validateSearch: (search: Record<string, unknown>): { item?: string } =>
    typeof search.item === "string" ? { item: search.item } : {},
  pendingComponent: HomePending,
  // Read only once opened, never as its link is pointed at
  // (navigation.ts): its read marks what it shows read, and lists
  // everyone's unknown outcomes for an admin, which core audits.
  preload: false,
  loader: async ({ abortController, context: { core, identity } }) => {
    const waiting = await readWaiting(core, identity, {
      left: abortController.signal,
    });
    // The sidebar's Home row counts this very read, so the two agree.
    if (waiting.state === "ready") {
      keepRead(core, waitingFor(identity.role), waiting.data.feed);
    }
    // Never displace a reminder, an admin's follow-up or a failed read.
    const setup =
      !identity.staff &&
      waiting.state === "ready" &&
      waiting.data.notRead.length === 0 &&
      waiting.data.feed.items.length === 0 &&
      (waiting.data.everyonesOutcomes?.listed.length ?? 0) === 0
        ? await loadFromCore(core, firstSuites, abortController.signal)
        : undefined;
    return {
      waiting,
      suites: setup?.state === "ready" ? setup.data : [],
    };
  },
  component: Home,
});
