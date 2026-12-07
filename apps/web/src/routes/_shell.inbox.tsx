import { createFileRoute } from "@tanstack/react-router";

import { showsDay } from "../inbox/day/day-lives.ts";
import { DayPage } from "../inbox/day/day-page.tsx";
import { InboxPage } from "../inbox/inbox-page.tsx";
import { InboxPending } from "../inbox/inbox-pending.tsx";
import { inboxItems, unread } from "../inbox/items.ts";
import { readWaiting } from "../inbox/read-waiting.ts";
import { ReportItem } from "../inbox/report-row.tsx";
import { loadFromCore } from "../load-from-core.tsx";

// The Inbox at its address: what waits on the person, each item with its
// actions (inbox-page.tsx), and, while the company has a programme with
// Grasp, the weekly report: a row at the head once it is ready, a quiet
// row at the foot on every other day. The sidebar's Home leads here, with
// how many wait; the open item (`?item=`) is the address. Grasp's staff
// see the day as Grasp would draw it instead, on sample cards
// (inbox/day/day-page.tsx), until it is drawn from what Grasp knows.

const Inbox = () => {
  const loaded = Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  const { item } = Route.useSearch();
  if (loaded.staff) {
    return <DayPage name={identity.name} />;
  }
  const { waiting, readAt, programme, report } = loaded;
  const reportItem =
    programme === null || report === undefined ? undefined : (
      <ReportItem programme={programme} report={report} />
    );
  // Ready: the row at the head of the list; on other days, quiet at its foot.
  const ready = programme?.nextReport.inDays === 0;
  return (
    // The page draws its own bar, so the panel beside the list stands
    // beside the bar too.
    <InboxPage
      chosen={item}
      foot={ready ? reportItem : undefined}
      items={inboxItems(waiting, identity, readAt)}
      name={identity.name}
      notLoaded={unread(waiting)}
      tail={ready ? undefined : reportItem}
    />
  );
};

export const Route = createFileRoute("/_shell/inbox")({
  // Its loader reads with what waits (inbox/read-waiting.ts), which only this page's
  // own file holds: they come in that file together (vite.config.ts).
  codeSplitGroupings: [["loader", "component"]],
  // The open item. A value it doesn't know (an edited address) is left
  // out, as every other page's address does, rather than an error page.
  validateSearch: (search: Record<string, unknown>): { item?: string } =>
    typeof search.item === "string" ? { item: search.item } : {},
  pendingComponent: InboxPending,
  // Read only once opened, never as its link is pointed at
  // (navigation.ts): its read marks what it shows read, and lists
  // everyone's unknown outcomes for an admin, which core audits.
  preload: false,
  loader: async ({ abortController, context: { core, identity } }) => {
    // Staff see the sample day, so nothing is read for them: reading what
    // waits marks it read, and they would miss it in the real list later.
    if (showsDay(identity)) {
      return { staff: true as const };
    }
    const [waiting, read] = await Promise.all([
      // Everyone's unknown outcomes too, for an admin to follow up: here
      // alone, never in the sidebar's count.
      readWaiting(core, identity, {
        everyonesOutcomes: true,
        left: abortController.signal,
      }),
      // The programme with Grasp, for the weekly report; none without a plan.
      loadFromCore(
        core,
        async (session) => await session.onboarding.programme()
      ),
    ]);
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
    return {
      staff: false as const,
      waiting,
      readAt: new Date().toISOString(),
      programme,
      report,
    };
  },
  component: Inbox,
});
