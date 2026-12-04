import { provisionInputSchema } from "@grasp-os/shared/deployer/organizations";
import type { ProvisionInput } from "@grasp-os/shared/deployer/organizations";
import { notStartedWords } from "@grasp-os/shared/deployer/stop-words";
import { env } from "cloudflare:workers";
import { asc, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import {
  auditEvents,
  clientProvisions,
  clients,
} from "../../deployer/src/db/schema.ts";
import { createClient } from "../../deployer/src/provision/control.ts";
import { getProvisioning } from "../../deployer/src/provision/queries.ts";
import { adminWorkflows } from "../../deployer/src/workflow-runs.ts";
import { accessJwt, mockAccess } from "../../deployer/test/access.ts";
import { db, onChannel, release, staff } from "../../deployer/test/hosting.ts";
import { recordImported } from "../../deployer/test/releases.ts";
import { startsOf } from "../../deployer/test/runs.ts";
import {
  discardClientFn,
  placeAndProvisionFn,
  startClient,
} from "../src/admin/deployer-acts.ts";
import { setStripeCustomerFn } from "../src/billing/functions.ts";
import { adminDatabase as adminOwnDatabase } from "../src/db/act.ts";
import { auditEvents as adminAuditEvents, orgLinks } from "../src/db/schema.ts";
import { deployer } from "../src/deployer.ts";
import { mockCloudflare } from "./cloudflare.ts";
import { callServerFn } from "./pages.ts";

// Adding a client (apps/deployer/src/provision/control.ts): staff record it with no
// account of its own, then place it in a hosting destination and
// provision it there from its Setup. How it can fail, each tried below:
// - A client added with an account, or one the account-per-client path
//   then deploys: it would get Workers and resources outside any
//   destination's inventory.
// - Two adds of one id at once both recording it, or recording it twice.
// - A refusal that records anything: an admin without a domain, a sign-in
//   no app can serve, an id that can't be a hostname, an Attio id that
//   isn't one.
// - Anyone but staff adding one: the server function is behind Access.

const token = "test-deployer-token-add-client-5e2b91";
mockCloudflare(token);
// After the fake API: Access's keys are served, the rest goes to the fake.
mockAccess();

/** How a new client's people sign in: both IdPs, as a client may have. */
const signIn = {
  domains: ["acme.test"],
  admins: ["ada@acme.test"],
  entraTenantId: "8f3c9a52-1d4e-4b6f-9a2c-3e5d7f9b1c2a",
  googleHostedDomain: "acme.test",
};

/** A new client's input. */
const inputOf = (input: Partial<ProvisionInput> = {}): ProvisionInput => ({
  clientId: `client-${crypto.randomUUID().slice(0, 8)}`,
  name: "Acme",
  signIn,
  onboarding: "full",
  hosting: "grasp_cloud",
  jurisdiction: "eu",
  ...input,
});

/** The admin's own database: its links to Stripe and Attio. */
const adminDb = adminOwnDatabase(env.ADMIN_DB);

const clientRow = async (clientId: string) =>
  await db.select().from(clients).where(eq(clients.id, clientId)).get();

/**
 * The actions audited of client `clientId`, oldest first: the deployer's,
 * then the admin's own (its links), which follow them.
 */
const actions = async (clientId: string): Promise<string[]> => {
  const rows = await db
    .select({ action: auditEvents.action })
    .from(auditEvents)
    .where(eq(auditEvents.clientId, clientId))
    .orderBy(asc(auditEvents.at), sql`rowid`);
  const own = await adminDb
    .select({ action: adminAuditEvents.action })
    .from(adminAuditEvents)
    .where(eq(adminAuditEvents.clientId, clientId))
    .orderBy(asc(adminAuditEvents.at), sql`rowid`);
  return [...rows, ...own].map(({ action }) => action);
};

/** What `promise` was refused with, as its code, or `resolved`. */
const codeOf = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error instanceof Error && "code" in error ? error.code : "thrown";
  }
  return "resolved";
};

/** A release imported to provision with, as the real one binds. */
const importedRelease = async (): Promise<string> => {
  const manifest = await release();
  const now = new Date();
  await recordImported(manifest, now);
  return manifest.releaseId;
};

/** Runs `run` on a deployer whose STAGE names no stage: it has no destination. */
const withoutStage = async <T>(run: () => Promise<T>): Promise<T> => {
  const stage = env.STAGE;
  env.STAGE = "";
  try {
    return await run();
  } finally {
    env.STAGE = stage;
  }
};

describe("adding a client", () => {
  it("starts provisioning by itself as it's added once a destination and a release are there, and says which is missing until then", async () => {
    // First, before any test imports a release.
    using runs = startsOf(adminWorkflows.provisionPlacedClient);
    const add = async () => {
      const input = inputOf();
      await callServerFn(startClient, input, { email: staff.email });
      return input.clientId;
    };
    const setupOf = async (clientId: string) => {
      const view = await getProvisioning(env, clientId);
      const operation = await db
        .select({ releaseId: clientProvisions.releaseId })
        .from(clientProvisions)
        .where(eq(clientProvisions.clientId, clientId))
        .get();
      return {
        phase: view?.phase,
        notStarted: view?.notStarted,
        operation: operation?.releaseId ?? null,
        audited: await actions(clientId),
      };
    };

    // Each read as it's added: what keeps it is what's missing now.
    const noDestination = await withoutStage(
      async () => await setupOf(await add())
    );
    const noRelease = await setupOf(await add());
    const older = await importedRelease();
    // Imported alone, a release isn't its channel's.
    await importedRelease();
    const imported = await setupOf(await add());
    await onChannel(older);
    const started = await setupOf(await add());

    expect({
      noDestination,
      noRelease,
      imported: imported.notStarted,
      started: {
        operation: started.operation,
        audited: started.audited.slice(0, 4),
      },
      attempts: runs.started.length,
      words: [notStartedWords("no_destination"), notStartedWords("no_release")],
    }).toStrictEqual({
      noDestination: {
        phase: "placing",
        notStarted: "no_destination",
        operation: null,
        audited: ["client.create"],
      },
      noRelease: {
        phase: "placing",
        notStarted: "no_release",
        operation: null,
        audited: ["client.create"],
      },
      imported: "no_release",
      // Its channel's release, Stable's, in the stage's destination: not a
      // newer one only imported.
      started: {
        operation: older,
        audited: [
          "client.create",
          "client.place",
          "client.provision_placed",
          "provision.start",
        ],
      },
      attempts: 1,
      words: [
        "Not started: the deployer's STAGE names no stage, so it has nowhere to place it.",
        "Not started: its channel has no release yet. Promote a release to it first, from Platform.",
      ],
    });
  });

  it("records it being provisioned with no account of its own, audited, as staff add it", async () => {
    const companyId = crypto.randomUUID();
    const input = {
      ...inputOf(),
      attioCompanyId: companyId.toUpperCase(),
    };

    // Nowhere to place it: only what adding it records.
    const result = await withoutStage(
      async () =>
        await callServerFn(startClient, input, {
          email: staff.email,
        })
    );

    const row = await clientRow(input.clientId);
    const link = await adminDb
      .select({ attio: orgLinks.attioCompanyId })
      .from(orgLinks)
      .where(eq(orgLinks.clientId, input.clientId))
      .get();
    const recordedSignIn: unknown = JSON.parse(row?.signIn ?? "null");
    expect({
      result,
      row: {
        name: row?.name,
        status: row?.status,
        channel: row?.channel,
        attio: link?.attio,
        createdBy: row?.createdBy,
        signIn: recordedSignIn,
      },
      audited: await actions(input.clientId),
    }).toStrictEqual({
      result: { clientId: input.clientId, refused: null },
      row: {
        name: "Acme",
        status: "provisioning",
        channel: "stable",
        attio: companyId,
        createdBy: staff.email,
        signIn,
      },
      audited: ["client.create", "client.attio_company"],
    });
  });

  it("starts with no links to Stripe or Attio, whatever a client before it with its id left behind", async () => {
    const input = inputOf();
    // A link written for a discarded client with this id, as one saved
    // while it was being discarded would be.
    await adminDb.insert(orgLinks).values({
      clientId: input.clientId,
      stripeCustomerId: "cus_leftover",
      attioCompanyId: crypto.randomUUID(),
    });

    const result = await withoutStage(
      async () => await callServerFn(startClient, input, { email: staff.email })
    );

    expect({
      result,
      links: await adminDb
        .select()
        .from(orgLinks)
        .where(eq(orgLinks.clientId, input.clientId)),
    }).toStrictEqual({
      result: { clientId: input.clientId, refused: null },
      links: [],
    });
  });

  it("says it's added and being set up, and what to check, when the links left for its id can't be cleared", async () => {
    const input = inputOf();
    await adminDb
      .insert(orgLinks)
      .values({ clientId: input.clientId, stripeCustomerId: "cus_leftover" });
    // The admin's database refusing to clear them, for this id alone.
    const trigger = `hold_links_${input.clientId.replaceAll("-", "_")}`;
    await env.ADMIN_DB.prepare(
      `CREATE TRIGGER ${trigger} BEFORE DELETE ON org_links WHEN old.client_id = '${input.clientId}' BEGIN SELECT RAISE(ABORT, 'held by the test'); END`
    ).run();

    let result: unknown;
    try {
      result = await withoutStage(
        async () =>
          await callServerFn(startClient, input, { email: staff.email })
      );
    } finally {
      await env.ADMIN_DB.prepare(`DROP TRIGGER ${trigger}`).run();
    }

    const row = await clientRow(input.clientId);
    expect({ result, status: row?.status }).toStrictEqual({
      result: { clientId: input.clientId, refused: "links_not_cleared" },
      status: "provisioning",
    });
  });

  it("shows a discarded organization's links nowhere, starts one given its id again unlinked, and keeps the links saved for that one", async () => {
    const input = inputOf();
    const add = async () =>
      await withoutStage(
        async () =>
          await callServerFn(startClient, input, { email: staff.email })
      );
    const link = async (customerId: string) =>
      await callServerFn(
        setStripeCustomerFn,
        { clientId: input.clientId, customerId },
        { email: staff.email }
      );
    const linksOf = async () =>
      await adminDb
        .select({ customerId: orgLinks.stripeCustomerId })
        .from(orgLinks)
        .where(eq(orgLinks.clientId, input.clientId));
    // What the admin shows organizations from, links included.
    const shown = async () =>
      await deployer(env).read(await accessJwt(staff.email), {
        kind: "grid",
        clientId: input.clientId,
      });

    await add();
    await link("cus_FirstCompany1");
    const discarded = await callServerFn(
      discardClientFn,
      { clientId: input.clientId },
      { email: staff.email }
    );
    const afterDiscard = await shown();
    const again = await add();
    const linksAgain = await linksOf();
    const relinked = await link("cus_NextCompany22");

    expect({
      discarded,
      afterDiscard,
      again,
      linksAgain,
      relinked,
      kept: await linksOf(),
    }).toStrictEqual({
      discarded: { refused: null },
      afterDiscard: { answer: [] },
      again: { clientId: input.clientId, refused: null },
      linksAgain: [],
      relinked: { changed: true, refused: null },
      kept: [{ customerId: "cus_NextCompany22" }],
    });
  });

  it("keeps the onboarding staff chose for it, and none for the whole onboarding", async () => {
    const chosen = inputOf();
    const whole = inputOf();
    await createClient(env, staff, { ...chosen, onboarding: "none" });
    await createClient(env, staff, whole);

    const chosenRow = await clientRow(chosen.clientId);
    const wholeRow = await clientRow(whole.clientId);
    expect({
      chosen: chosenRow?.startingFlow,
      whole: wholeRow?.startingFlow,
      // With an onboarding, its deployment starts closed; without, open.
      startsClosed: [
        chosenRow?.closedFrom ?? null,
        wholeRow?.closedFrom instanceof Date,
      ],
      unknown: provisionInputSchema.safeParse({
        ...chosen,
        onboarding: "everything",
      }).success,
    }).toStrictEqual({
      chosen: "none",
      whole: null,
      startsClosed: [null, true],
      unknown: false,
    });
  });

  it("is placed and provisioned from there, in its stage's destination", async () => {
    const releaseId = await importedRelease();
    await onChannel(releaseId);
    const input = inputOf();
    await createClient(env, staff, input);
    using runs = startsOf(adminWorkflows.provisionPlacedClient);

    const placed = await callServerFn(
      placeAndProvisionFn,
      { clientId: input.clientId },
      { email: staff.email }
    );

    const attempts = runs.started;
    const operation = await db
      .select({ releaseId: clientProvisions.releaseId })
      .from(clientProvisions)
      .where(eq(clientProvisions.clientId, input.clientId))
      .get();
    expect({
      refused: placed.refused,
      operation,
      attempts: attempts.length,
    }).toStrictEqual({
      refused: null,
      operation: { releaseId },
      attempts: 1,
    });
  });

  it("records one client however many adds of its id race, and refuses the rest", async () => {
    const input = inputOf();

    const adds = await Promise.all([
      codeOf(createClient(env, staff, input)),
      codeOf(createClient(env, staff, input)),
    ]);

    expect({
      adds: adds.map(String).toSorted((a, b) => a.localeCompare(b)),
      audited: await actions(input.clientId),
      again: await codeOf(createClient(env, staff, input)),
    }).toStrictEqual({
      adds: ["client_exists", "resolved"],
      audited: ["client.create"],
      again: "client_exists",
    });
  });

  it("refuses, recording nothing, an admin without a domain or the sign-in's OAuth app, an id that can't be a hostname, a sign-in no admin can use and an Attio id that isn't one", async () => {
    const input = inputOf();
    const staffToken = await accessJwt(staff.email);
    // As the deployer reads a command, whoever sends it.
    const reserved = await deployer(env).act(staffToken, {
      kind: "createOrganization",
      ...input,
      clientId: "www",
    });
    const admins = await deployer(env).act(staffToken, {
      kind: "createOrganization",
      ...input,
      signIn: { ...signIn, admins: ["ada@elsewhere.test"] },
    });

    expect({
      domain: await codeOf(
        createClient({ ...env, CLIENT_DOMAIN: "" }, staff, input)
      ),
      // Its sign-in is through Google too, and the admin has no Google app.
      app: await codeOf(
        createClient({ ...env, GOOGLE_CLIENT_ID: "" }, staff, input)
      ),
      reserved,
      admins,
      attio: await codeOf(
        callServerFn(
          startClient,
          { ...input, attioCompanyId: "Noordkade Finance" },
          { email: staff.email }
        )
      ),
      row: await clientRow(input.clientId),
      audited: await actions(input.clientId),
    }).toStrictEqual({
      domain: "domain_not_set",
      app: "sign_in_app_missing",
      reserved: { refused: "invalid_command" },
      admins: { refused: "invalid_command" },
      attio: "thrown",
      row: undefined,
      audited: [],
    });
  });

  it("is refused to anyone Access doesn't vouch for", async () => {
    const input = inputOf();

    await expect(
      callServerFn(startClient, input, { email: null })
    ).rejects.toThrow("The server function answered 403");
    await expect(clientRow(input.clientId)).resolves.toBeUndefined();
  });
});
