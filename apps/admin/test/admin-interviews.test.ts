import { describe, expect, it } from "vite-plus/test";

import { mockAccess } from "../../deployer/test/access.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import {
  fact,
  interviewingSnapshot,
  linkCode,
  said,
} from "../../deployer/test/snapshots.ts";
import {
  fetchClientAdmin,
  fetchClientAdmins,
} from "../src/clients/org-functions.ts";
import { mockCloudflare } from "./cloudflare.ts";
import { liveClient } from "./live-client.ts";
import { callServerFn } from "./pages.ts";

// What the admin's pages of interviews read: never what anyone said. What
// they show of the rest is in src/admin/interviews.test.tsx.

const token = "test-deployer-token-admin-interviews-5c1a97";
const cloudflare = mockCloudflare(token);
// After the fake API: Access's keys are served, the rest goes to the fake.
mockAccess();

describe("an organization's interviews", () => {
  useStoreSecrets({ deployer: token });

  it("never gives the browser what anyone said, the facts' words or a link's code, though a core sends them", async () => {
    const { clientId, core } = await liveClient(cloudflare);
    core.admin = interviewingSnapshot();
    const caller = { email: "staff@grasp.test" };

    const sent = JSON.stringify([
      await callServerFn(fetchClientAdmin, { clientId }, caller),
      await callServerFn(fetchClientAdmins, undefined, caller),
    ]);

    expect({
      read: sent.includes("Ana"),
      leaked: [said, fact, linkCode].filter((text) => sent.includes(text)),
    }).toStrictEqual({ read: true, leaked: [] });
  });
});
