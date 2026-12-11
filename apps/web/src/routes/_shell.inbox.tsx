import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { keepRead } from "../frame/frame-read.ts";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { homeBriefFrame } from "../home/home-brief-read.ts";
import { HomePage } from "../home/home-page.tsx";
import { HomePending } from "../home/home-pending.tsx";
import { homeRecommendedOf, homeSourcesOf } from "../home/home-sources.ts";
import { readWaiting } from "../inbox/read-waiting.ts";
import { conflictsFor, waitingFor } from "../inbox/sidebar-inbox.tsx";
import { loadFromCore } from "../load-from-core.tsx";

// Home at its address, the same for every person: what waits on them and
// what their Home brief found, each with its card to act on in place
// (home/home-page.tsx), with the connections their brief may read. The
// sidebar's Home row leads here, with how many wait; the card a row
// picked (`?item=`) is the address.

const Home = () => {
  const { t } = useLingui();
  const { waiting, brief, sources, recommended } = Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  const { item } = Route.useSearch();
  if (waiting.state !== "ready") {
    return <PageNotLoaded crumbs={[{ label: t`Home` }]} page={waiting} />;
  }
  return (
    <HomePage
      brief={brief}
      chosen={item}
      name={identity.name}
      read={waiting.data}
      recommended={recommended}
      sources={sources}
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
    const [waiting, briefRead, connections] = await Promise.all([
      readWaiting(core, identity, { left: abortController.signal }),
      // The brief and the connections it may read: Home without them, when
      // core can't say, shows what waits all the same.
      loadFromCore(core, async (session) => await session.home.read()),
      loadFromCore(
        core,
        async (session) =>
          await Promise.all([
            session.connections.list(),
            session.connections.catalog(),
          ])
      ),
    ]);
    const brief = briefRead.state === "ready" ? briefRead.data : undefined;
    const sources =
      connections.state === "ready"
        ? homeSourcesOf(...connections.data, identity.userId)
        : [];
    // What Tune Home suggests to a person who uses none of them yet.
    const recommended =
      connections.state === "ready"
        ? homeRecommendedOf(...connections.data, identity)
        : [];
    // The sidebar's Home row counts this very read, so the two agree.
    if (waiting.state === "ready") {
      keepRead(core, waitingFor(identity.role), waiting.data.feed);
      keepRead(core, conflictsFor(identity.role), waiting.data.conflicts ?? []);
    }
    keepRead(core, homeBriefFrame, brief);
    return { waiting, brief, sources, recommended };
  },
  component: Home,
});
