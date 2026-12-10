import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { keepRead } from "../frame/frame-read.ts";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { homeBriefFrame } from "../home/home-brief-read.ts";
import { HomePage } from "../home/home-page.tsx";
import { HomePending } from "../home/home-pending.tsx";
import { homeSourcesOf } from "../home/home-sources.ts";
import { readWaiting } from "../inbox/read-waiting.ts";
import { ReportItem } from "../inbox/report-row.tsx";
import { waitingFor } from "../inbox/sidebar-inbox.tsx";
import { loadFromCore } from "../load-from-core.tsx";

// Home at its address, the same for every person: what waits on them and
// what their Home brief found, each with its card to act on in place
// (home/home-page.tsx), with the connections their brief may read, and, while
// the company has a programme with Grasp, the weekly report: a row at the
// head of the list once it is ready, under it on every other day. The
// sidebar's Home row leads here, with how many wait; the card a row
// picked (`?item=`) is the address.

const Home = () => {
  const { t } = useLingui();
  const { waiting, brief, sources, programme, report } = Route.useLoaderData();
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
      report={
        programme === null || report === undefined ? undefined : (
          <ReportItem programme={programme} report={report} />
        )
      }
      reportReady={programme?.nextReport.inDays === 0}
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
    const [waiting, read, briefRead, connections] = await Promise.all([
      readWaiting(core, identity, { left: abortController.signal }),
      // The programme with Grasp, for the weekly report; none without a plan.
      loadFromCore(
        core,
        async (session) => await session.onboarding.programme()
      ),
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
    // The sidebar's Home row counts this very read, so the two agree.
    if (waiting.state === "ready") {
      keepRead(core, waitingFor(identity.role), waiting.data.feed);
    }
    keepRead(core, homeBriefFrame, brief);
    const programme = read.state === "ready" ? read.data : null;
    // The report on the week, ready or so far, not awaited: its sheet
    // waits for it.
    const report =
      programme === null
        ? undefined
        : loadFromCore(
            core,
            async (session) => await session.boardReport.read()
          );
    return { waiting, brief, sources, programme, report };
  },
  component: Home,
});
