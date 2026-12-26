import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { readNow } from "../frame/frame-read.ts";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { HomePage } from "../home/home-page.tsx";
import { HomePending } from "../home/home-pending.tsx";
import { readWaiting } from "../inbox/read-waiting.ts";
import { waitingFor } from "../inbox/sidebar-inbox.tsx";

// Home at its address, the same for every person: what waits on them,
// each with its card to act on in place (home/home-page.tsx). The
// sidebar's Home row leads here, with how many wait; the card a row
// picked (`?item=`) is the address.

const Home = () => {
  const { t } = useLingui();
  const { waiting } = Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  const { item } = Route.useSearch();
  if (waiting.state !== "ready") {
    return <PageNotLoaded crumbs={[{ label: t`Home` }]} page={waiting} />;
  }
  return <HomePage chosen={item} identity={identity} read={waiting.data} />;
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
  // (navigation.ts): its read marks what it shows read.
  preload: false,
  loader: async ({ context: { core, identity } }) => {
    const reading = readWaiting(core, identity);
    // The sidebar's Home row counts this very read, so the two agree and
    // core is asked once.
    void readNow(core, {
      ...waitingFor(identity.role),
      read: async () => {
        const waiting = await reading;
        if (waiting.state !== "ready") {
          throw new Error("What waits couldn't be read.");
        }
        return waiting.data.feed;
      },
    });
    return { waiting: await reading };
  },
  component: Home,
});
