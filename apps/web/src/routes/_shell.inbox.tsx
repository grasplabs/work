import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { offeredSuites, personalSuite } from "../connections/personal-suite.ts";
import { keepRead } from "../frame/frame-read.ts";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { readBrief } from "../home/home-brief.tsx";
import { HomePage } from "../home/home-page.tsx";
import { HomePending } from "../home/home-pending.tsx";
import { readWaiting } from "../inbox/read-waiting.ts";
import { waitingFor } from "../inbox/sidebar-inbox.tsx";
import { loadFromCore } from "../load-from-core.tsx";

// Home at its address, the same for every person: what waits on them,
// each with its card to act on in place (home/home-page.tsx). The
// sidebar's Home row leads here, with how many wait.

const Home = () => {
  const { t } = useLingui();
  const { waiting, brief, suites } = Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  if (waiting.state !== "ready") {
    return <PageNotLoaded crumbs={[{ label: t`Home` }]} page={waiting} />;
  }
  return (
    <HomePage
      brief={brief}
      identity={identity}
      read={waiting.data}
      suites={suites}
    />
  );
};

export const Route = createFileRoute("/_shell/inbox")({
  // Its loader reads with what waits (inbox/read-waiting.ts) and the
  // person's day (home/home-brief.tsx), which only this page's own file
  // holds: they come in that file together (vite.config.ts).
  codeSplitGroupings: [["loader", "component"]],
  pendingComponent: HomePending,
  // Read only once opened, never as its link is pointed at
  // (navigation.ts): its read marks what it shows read, and lists
  // everyone's unknown outcomes for an admin, which core audits.
  preload: false,
  loader: async ({ abortController, context: { core, identity } }) => {
    // Overlap the account read with Home. A populated feed never waits
    // for it and only a person without a suite needs the catalog.
    const account = identity.staff
      ? undefined
      : loadFromCore(core, personalSuite, abortController.signal);
    // The day with what waits, so Home's first paint has it and nothing
    // under the brief moves when it comes. One that fails is the brief's
    // own line, never the page's.
    const [waiting, brief] = await Promise.all([
      readWaiting(core, identity, { left: abortController.signal }),
      readBrief(core, abortController.signal),
    ]);
    // The sidebar's Home row counts this very read, so the two agree.
    if (waiting.state === "ready") {
      keepRead(core, waitingFor(identity.role), waiting.data.feed);
    }
    // Never displace a reminder, an admin's follow-up or a failed read.
    const suite =
      waiting.state === "ready" &&
      waiting.data.notRead.length === 0 &&
      waiting.data.feed.items.length === 0 &&
      (waiting.data.everyonesOutcomes?.listed.length ?? 0) === 0
        ? await account
        : undefined;
    const setup =
      suite?.state === "ready" && suite.data === "none"
        ? await loadFromCore(core, offeredSuites, abortController.signal)
        : undefined;
    return {
      waiting,
      brief,
      suites: setup?.state === "ready" ? setup.data : [],
    };
  },
  component: Home,
});
