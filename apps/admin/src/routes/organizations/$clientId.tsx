import { createFileRoute, notFound } from "@tanstack/react-router";

import {
  fetchClientGrid,
  fetchOffboardedClients,
} from "../../admin/deployer-reads.ts";
import { readOrganization } from "../../admin/org-loads.ts";
import { freshMs } from "../../admin/org-reads.ts";
import { OffboardedPage, OrganizationPage } from "../../admin/organization.tsx";

const Organization = () => {
  const loaded = Route.useLoaderData();
  if (loaded.state === "offboarded") {
    return (
      <OffboardedPage client={loaded.client} keptUntil={loaded.keptUntil} />
    );
  }
  // Keyed by the organization: another's answer never shows in its place.
  return (
    <OrganizationPage
      client={loaded.client}
      key={loaded.client.id}
      read={loaded.read}
    />
  );
};

/**
 * One organization in the admin: its column of sections beside the
 * section it is on (src/admin/organization.tsx), each section a route
 * under it. Its shell (its name, its column, its Setup) comes from what
 * the admin recorded, at once: the frame's organizations, or, when the
 * frame couldn't read them, its own read of them, which fails this page
 * alone. What its core answers comes in after, into the parts that need
 * it, read once and reused while fresh: moving between its sections asks
 * its core nothing (src/admin/org-loads.ts). One the admin doesn't know
 * is a page that isn't there: a client is recorded as it's added, before
 * anything runs. One offboarded says so, and until when its data is kept,
 * and its core isn't asked. Under
 * organizations/, not beside the admin's sections: a client may be named
 * `platform`.
 *
 * Never preloaded (a link pointed at, or focused): its core's read is
 * audited as staff opening it, so a preload could hold its shell alone,
 * which the router would then show as the page. It loads once opened.
 */
export const Route = createFileRoute("/organizations/$clientId")({
  loader: async ({ params, parentMatchPromise, context }) => {
    const { loaderData } = await parentMatchPromise;
    const clients =
      loaderData?.clients.status === "fulfilled"
        ? loaderData.clients.value
        : await fetchClientGrid();
    const client = clients.find(({ id }) => id === params.clientId);
    if (client === undefined) {
      // Gone, as one deleted while its page was open: nothing of it is kept.
      context.reads.forget(params.clientId);
      throw notFound();
    }
    if (client.status === "offboarded") {
      context.reads.forget(client.id);
      const offboarded = await fetchOffboardedClients();
      const kept = offboarded.find(({ clientId }) => clientId === client.id);
      return {
        state: "offboarded" as const,
        client,
        keptUntil: kept?.deletableFrom ?? null,
      };
    }
    const { read } = await readOrganization({
      reads: context.reads,
      client,
      // Loaded while the tab shows it: its core is asked anew.
      onIt: context.shown() === client.id,
    });
    return { state: "open" as const, client, read };
  },
  staleTime: freshMs,
  preload: false,
  head: ({ loaderData }) => ({
    meta: loaderData === undefined ? [] : [{ title: loaderData.client.name }],
  }),
  component: Organization,
});
