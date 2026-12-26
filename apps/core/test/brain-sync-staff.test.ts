import {
  brainReportPath,
  brainReportPurpose,
  brainReportSchema,
} from "@grasp-os/shared/brain-report";
import type {
  BrainReport,
  BrainSyncConnection,
} from "@grasp-os/shared/brain-report";
import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { sha256Hex, toHex } from "@grasp-os/shared/encoding";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { syncForStaff } from "../src/brain/sync.ts";
import {
  pickedLibrary,
  settle,
  runOnce,
  worldOf,
} from "./brain-sync-libraries-world.ts";
import {
  idp,
  setUpTime,
  sharePointHolds,
  ownSourcesOnly,
} from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { planOf, recordedQueries } from "./query-plans.ts";
import { auditedDuring, routed, signedInApi } from "./sign-in.ts";
import { adminCallSecret } from "./test-env.ts";

mockIdpWith(idp);

// Each synced connection as Grasp's staff see it in a client's Brain
// report (src/brain/report-routes.ts, src/brain/sync.ts `syncForStaff`,
// GRA-1817): when it last synced, whether it is behind, and its latest
// error by code and time, read through the admin's signed request and in
// the company's audit log; each connection by a hash of its ID, never
// whose it is, its account or anything it holds. The shared world, fakes
// and clock are in test/brain-sync-world.ts.

const staffEmail = "grace.hopper@grasp.test";

/** Reads the report as the admin does, signed for a read, for `staffEmail`. */
const readReport = async (): Promise<{
  status: number;
  text: string;
  report: BrainReport | null;
}> => {
  const body = JSON.stringify({
    sentAt: new Date().toISOString(),
    staff: { email: staffEmail },
  });
  const key = await hkdfHmacKey(adminCallSecret(), brainReportPurpose, [
    "sign",
  ]);
  const signature = toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
    )
  );
  const response = await routed(brainReportPath, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [platformUpdateSignatureHeader]: signature,
    },
    body,
  });
  const text = await response.text();
  const parsed = brainReportSchema.safeParse(
    response.ok ? JSON.parse(text) : null
  );
  return {
    status: response.status,
    text,
    report: parsed.success ? parsed.data : null,
  };
};

/** Every sync of `connectionId` as `report` shows it. */
const rowsOf = async (
  report: BrainReport | null,
  connectionId: string
): Promise<BrainSyncConnection[]> => {
  const hash = await sha256Hex(connectionId);
  return (report?.sync?.connections ?? []).filter(
    (each) => each.connection === hash.slice(0, 12)
  );
};

/** The `feed` sync of `connectionId` as `report` shows it. */
const syncOf = async (
  report: BrainReport | null,
  connectionId: string,
  feed = "libraries"
): Promise<BrainSyncConnection> => {
  const rows = await rowsOf(report, connectionId);
  const row = rows.find((each) => each.feed === feed);
  if (row === undefined) {
    throw new Error(`Expected the ${feed} sync of ${connectionId}`);
  }
  return row;
};

describe("sync as Grasp's staff see it", () => {
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "reports only live items under the hash of the connection and audits the signed read",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      const { connectionId, subject, docs, files, contents, notesId } = library;
      await settle(connectionId);
      const initial = await readReport();
      const before = await syncOf(initial.report, connectionId);
      const next = worldOf({ [docs]: files }, contents);
      const pages = next.feeds[docs] ?? {};
      pages.t1 = { entries: [{ id: notesId, deleted: {} }], end: "t2" };
      pages.t2 = { entries: [], end: "t2" };
      await sharePointHolds(subject, next);
      await runOnce(connectionId);
      let read: Awaited<ReturnType<typeof readReport>> | undefined;
      const events = await auditedDuring(async () => {
        read = await readReport();
      });
      const { status, report, text } = read ?? {
        status: 0,
        report: null,
        text: "",
      };
      const after = await syncOf(report, connectionId);
      expect({
        status,
        items: [before.items, after.items],
        synced: after.syncedAt !== null,
        named: [
          connectionId,
          subject,
          docs,
          library.admin.userId,
          library.plan,
          notesId,
          "acme.test",
        ].filter((name) => text.includes(name)),
        audited: events
          .filter(({ action }) => action === "admin.brain.read")
          .map(({ actor }) => actor),
      }).toStrictEqual({
        status: 200,
        items: [2, 1],
        synced: true,
        named: [],
        audited: [{ type: "staff", userId: staffEmail, via: "console" }],
      });
    }
  );

  it("counts each sync's items from an index alone, never reading the items", async () => {
    const asked = await recordedQueries(async () => await syncForStaff(env));
    const counted = asked.find(({ query }) =>
      query.includes('from "brain_sync_items"')
    );

    expect(counted && (await planOf(counted))).toStrictEqual([
      "SCAN brain_sync_items USING COVERING INDEX brain_sync_items_store_idx",
    ]);
  });

  it("shows nothing to a signed-in admin of the company without the admin's signature, and records nothing", async () => {
    const person = await signedInApi(idp, "admin");
    let status = 0;
    let text = "";
    const events = await auditedDuring(async () => {
      const answer = await routed(brainReportPath, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: person.session },
        body: JSON.stringify({
          sentAt: new Date().toISOString(),
          staff: { email: staffEmail },
        }),
      });
      ({ status } = answer);
      text = await answer.text();
    });

    expect({
      status,
      sync: text.includes("connections"),
      audited: events.filter(({ action }) => action.startsWith("admin.brain")),
    }).toStrictEqual({ status: 401, sync: false, audited: [] });
  });
});
