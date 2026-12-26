/**
 * A client's mail, as staff set it from its Setup: the most it sends in a
 * day and stopping it, kept by the gateway (a stand-in for it here,
 * test/mail-control-stand-in.ts). Written from how it could go wrong:
 * someone who isn't staff stopping or starting a company's mail, a limit
 * it can't have, one client's change reaching another's, a change the
 * audit log doesn't record, or mail a raised limit would let go still
 * waiting for the next day (its core is the fake's, which keeps the
 * commands it is given).
 */
import { env } from "cloudflare:workers";
import { asc, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";

import { adminDatabase } from "../../deployer/src/db/act.ts";
import { auditEvents, clients } from "../../deployer/src/db/schema.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { livePlacedClient, placedRelease } from "../../deployer/test/placed.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import { emptyAdminSnapshot } from "../../deployer/test/snapshots.ts";
import { setMailCapFn, setMailStoppedFn } from "../src/admin/deployer-acts.ts";
import { fetchClientMail } from "../src/admin/deployer-reads.ts";
import { mockCloudflare } from "./cloudflare.ts";
import { callServerFn } from "./pages.ts";

const token = "test-deployer-token-client-mail-4e81b2";
const cloudflare = mockCloudflare(token);
// After the fake API: Access's keys are served, the rest goes to the fake.
mockAccess();

const db = adminDatabase(env.DB);
const staff = { email: "ops@grasp.test" };

/** A client of the admin's, with an id of its own. */
const newClient = async (): Promise<string> => {
  const id = `client-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();
  await db
    .insert(clients)
    .values({ id, name: id, createdAt: now, updatedAt: now });
  return id;
};

/** What the audit log says staff did to `clientId`, oldest first. */
const auditedOf = async (clientId: string) =>
  await db
    .select({
      actor: auditEvents.actor,
      action: auditEvents.action,
      detail: auditEvents.detail,
    })
    .from(auditEvents)
    .where(eq(auditEvents.clientId, clientId))
    .orderBy(asc(auditEvents.at));

describe("a client's mail", () => {
  useStoreSecrets({ deployer: token });

  it("is stopped, started again and given a daily limit by staff alone, at once, each change audited once", async () => {
    const acme = await newClient();
    const globex = await newClient();
    const read = async (clientId: string) =>
      await callServerFn(fetchClientMail, { clientId }, staff);

    await expect(
      callServerFn(
        setMailStoppedFn,
        { clientId: acme, stopped: true },
        { email: null }
      )
    ).rejects.toThrow("The server function answered 403");
    const before = await read(acme);
    const stops = [
      await callServerFn(
        setMailStoppedFn,
        { clientId: acme, stopped: true },
        staff
      ),
      await callServerFn(
        setMailStoppedFn,
        { clientId: acme, stopped: true },
        staff
      ),
    ];
    const stopped = await read(acme);
    const capped = await callServerFn(
      setMailCapFn,
      { clientId: acme, cap: 2500 },
      staff
    );
    const started = await callServerFn(
      setMailStoppedFn,
      { clientId: acme, stopped: false },
      staff
    );

    expect({
      before,
      stops,
      stopped: stopped?.stopped,
      capped,
      started,
      after: await read(acme),
      other: await read(globex),
      audited: await auditedOf(acme),
    }).toStrictEqual({
      before: { cap: 1000, stopped: false, sentToday: 0 },
      stops: [
        { changed: true, refused: null },
        { changed: false, refused: null },
      ],
      stopped: true,
      capped: { changed: true, refused: null },
      started: { changed: true, refused: null },
      after: { cap: 2500, stopped: false, sentToday: 0 },
      other: { cap: 1000, stopped: false, sentToday: 0 },
      audited: [
        { actor: staff.email, action: "client.mail_stop", detail: null },
        {
          actor: staff.email,
          action: "client.mail_cap",
          detail: JSON.stringify({ cap: 2500 }),
        },
        { actor: staff.email, action: "client.mail_start", detail: null },
      ],
    });
  });

  it("takes no limit a client can't have, and nothing for a client the admin hasn't", async () => {
    const acme = await newClient();
    const refused = async (cap: number) => {
      try {
        await callServerFn(setMailCapFn, { clientId: acme, cap }, staff);
        return "taken";
      } catch {
        return "refused";
      }
    };

    expect({
      zero: await refused(0),
      fraction: await refused(1.5),
      tooMany: await refused(100_001),
      unknown: await callServerFn(
        setMailStoppedFn,
        { clientId: "client-unknown", stopped: true },
        staff
      ),
      unknownRead: await callServerFn(
        fetchClientMail,
        { clientId: "client-unknown" },
        staff
      ),
      limits: await callServerFn(fetchClientMail, { clientId: acme }, staff),
      audited: await auditedOf(acme),
    }).toStrictEqual({
      zero: "refused",
      fraction: "refused",
      tooMany: "refused",
      unknown: { changed: null, refused: "unknown_client" },
      unknownRead: null,
      limits: { cap: 1000, stopped: false, sentToday: 0 },
      audited: [],
    });
  });

  describe("on a client that is live", () => {
    it("tells its core to send what the day's limit holds once the limit changes or its mail starts again, not when it stops", async () => {
      const release = await placedRelease("feat(core): its mail");
      const clientId = `client-${crypto.randomUUID().slice(0, 8)}`;
      const { core } = await livePlacedClient(cloudflare, release, {
        id: clientId,
        name: `Noordkade ${clientId}`,
        signIn: null,
      });
      core.admin = emptyAdminSnapshot("Noordkade");
      // Sent once the change is answered, so each act is by a staff
      // member of its own, whom its command names.
      const cap = async (email: string) =>
        await callServerFn(setMailCapFn, { clientId, cap: 2500 }, { email });
      const stop = async (stopped: boolean, email: string) =>
        await callServerFn(setMailStoppedFn, { clientId, stopped }, { email });
      // Its core answers no command until every act is answered.
      const answered = Promise.withResolvers<null>();
      core.held = async () => {
        await answered.promise;
      };
      await cap("raises@grasp.test");
      await cap("repeats@grasp.test");
      await stop(true, "stops@grasp.test");
      await stop(false, "starts@grasp.test");
      answered.resolve(null);

      await vi.waitFor(() => {
        expect(
          new Set(
            core.commands.map(({ type, staff: by }) => `${type} by ${by.email}`)
          )
        ).toStrictEqual(
          new Set([
            "onboarding.deliver_mail by raises@grasp.test",
            "onboarding.deliver_mail by starts@grasp.test",
          ])
        );
      });
    });
  });
});
