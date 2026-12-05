import { createElement } from "react";

import {
  fetchClientSetup,
  fetchClientHosting,
  fetchClientMail,
  fetchHostingUse,
  fetchProvisioningProgress,
} from "../src/admin/deployer-reads.ts";
import { OrgReadScope } from "../src/admin/organization.tsx";
import { OrgSetup } from "../src/admin/setup.tsx";
import type { SetupTab } from "../src/admin/setup.tsx";
import {
  fetchClientAdmin,
  fetchClientAiStatus,
} from "../src/clients/org-functions.ts";
import { callServerFn, readPart, rendered } from "./pages.ts";

/**
 * Client `clientId`'s Setup on `tab`, as `email` (a staff member) sees it:
 * what its route reads, through the Worker's entry as the page calls it,
 * rendered (src/routes/organizations/$clientId/setup.tsx) under its
 * page's read of its core. Null for a client the admin doesn't have, or
 * one offboarded, whose page shows no Setup.
 */
export const setupPage = async (
  clientId: string,
  tab: SetupTab = "status",
  email = "staff@grasp.test"
): Promise<string | null> => {
  const caller = { email };
  const client = { clientId };
  const setup = await callServerFn(fetchClientSetup, client, caller);
  const admin = await callServerFn(fetchClientAdmin, client, caller);
  if (setup === null || admin === null) {
    return null;
  }
  const hosting = await callServerFn(fetchClientHosting, client, caller);
  const mail = await callServerFn(fetchClientMail, client, caller);
  const progress = await callServerFn(
    fetchProvisioningProgress,
    client,
    caller
  );
  // As the route reads it: a read that fails shows as unknown.
  const aiStatus = await callServerFn(
    fetchClientAiStatus,
    client,
    caller
  ).catch(() => null);
  const hostingUse = await callServerFn(fetchHostingUse, client, caller).catch(
    () => null
  );
  return await rendered(
    createElement(
      OrgReadScope,
      { read: { admin, stale: null } },
      createElement(OrgSetup, {
        clientId,
        setup: readPart(setup),
        tab,
        aiStatus: Promise.resolve(aiStatus),
        hostingUse: Promise.resolve(hostingUse),
        hosting: readPart(hosting),
        mail: readPart(mail),
        progress: readPart(progress),
      })
    )
  );
};
