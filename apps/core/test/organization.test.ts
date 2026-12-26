import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { readOrganization } from "../src/organization/organization.ts";
import { mockIdp } from "./idp.ts";
import { signInConfig, testInbox } from "./sign-in-config.ts";
import { auditedDuring, outcome, signedInApi } from "./sign-in.ts";

// The organization's name and time zone: everyone in it reads them, only
// its admins change them. These tests start from the ways it can fail:
// someone other than an admin changing them, a name
// or time zone that breaks what shows them, a change that leaves no
// record, and a record that carries the name.

const idp = mockIdp();

describe("the organization", () => {
  // A new organization is named after its first sign-in domain: acme.test
  // gives Acme, never the placeholder "Organization".
  afterEach(async () => {
    await env.DB.prepare(
      "UPDATE organizations SET name = 'Acme', time_zone = NULL"
    ).run();
  });

  it("reads the same for everyone: its name, UTC until set, its region, sign-in domains and inbox", async () => {
    const person = await signedInApi(idp, "user");
    await expect(person.api.organization.get()).resolves.toStrictEqual({
      name: "Acme",
      timeZone: "UTC",
      dataRegion: null,
      signInDomains: signInConfig.domains,
      inbox: testInbox,
      logo: null,
    });
  });

  it("says its data is kept in the EU only where the deployment keeps it there", async () => {
    const regions = await Promise.all(
      [{}, { DURABLE_OBJECT_JURISDICTION: "none" }].map(
        async (jurisdiction) => {
          const { DURABLE_OBJECT_JURISDICTION: _, ...unset } = env;
          return await readOrganization({ ...unset, ...jurisdiction });
        }
      )
    );
    expect(regions.map(({ dataRegion }) => dataRegion)).toStrictEqual([
      "eu",
      null,
    ]);
  });

  it("takes an admin's new name and time zone, and everyone reads them", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "builder");

    await expect(
      admin.api.organization.update({
        name: "  Acme Holding  ",
        timeZone: "Europe/Amsterdam",
      })
    ).resolves.toMatchObject({
      name: "Acme Holding",
      timeZone: "Europe/Amsterdam",
    });
    await admin.api.organization.update({ timeZone: "Europe/Berlin" });

    await expect(person.api.organization.get()).resolves.toMatchObject({
      name: "Acme Holding",
      timeZone: "Europe/Berlin",
    });
  });

  it("can't be changed by anyone but its admins", async () => {
    const builder = await signedInApi(idp, "builder");
    await expect(
      outcome(builder.api.organization.update({ name: "Mine now" }))
    ).resolves.toBe("role.forbidden");

    await expect(builder.api.organization.get()).resolves.toMatchObject({
      name: "Acme",
      timeZone: "UTC",
    });
  });

  it("refuses a name or time zone that isn't one", async () => {
    const admin = await signedInApi(idp, "admin");
    const outcomes = await Promise.all([
      outcome(admin.api.organization.update({ name: "   " })),
      outcome(admin.api.organization.update({ name: "x".repeat(81) })),
      outcome(admin.api.organization.update({ name: "Two\nlines" })),
      outcome(admin.api.organization.update({ name: "Two\u2028lines" })),
      outcome(admin.api.organization.update({ name: "Two\u2029lines" })),
      outcome(admin.api.organization.update({ timeZone: "Europe/Atlantis" })),
      outcome(admin.api.organization.update({ timeZone: "" })),
    ]);
    expect(outcomes).toStrictEqual([
      "organization.name_invalid",
      "organization.name_invalid",
      "organization.name_invalid",
      "organization.name_invalid",
      "organization.name_invalid",
      "organization.time_zone_invalid",
      "organization.time_zone_invalid",
    ]);
    await expect(admin.api.organization.get()).resolves.toMatchObject({
      name: "Acme",
      timeZone: "UTC",
    });
  });

  it("records each change with who made it, without the name", async () => {
    const admin = await signedInApi(idp, "admin");
    const events = await auditedDuring(async () => {
      await admin.api.organization.update({ name: "Acme Secret Project" });
      await admin.api.organization.update({ timeZone: "Europe/Paris" });
      // Nothing changes, so nothing is recorded.
      await admin.api.organization.update({ timeZone: "Europe/Paris" });
    });

    expect(events).toStrictEqual([
      expect.objectContaining({
        action: "organization.renamed",
        actor: { type: "person", userId: admin.userId },
        target: { type: "organization", id: "organization" },
      }),
      expect.objectContaining({
        action: "organization.time_zone.updated",
        detail: { timeZone: "Europe/Paris" },
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain("Secret");
  });

  it("refuses a change that names nothing to change, and takes one that names nothing", async () => {
    const admin = await signedInApi(idp, "admin");
    const api = admin.api.organization;
    const sent: unknown[] = [null, "Acme", ["Acme"]];
    const outcomes = await Promise.all(
      // SAFETY: not changes at all: what a client could send anyway.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      sent.map(async (changes) => await outcome(api.update(changes as never)))
    );
    expect(new Set(outcomes)).toStrictEqual(
      new Set(["organization.changes_invalid"])
    );
    await expect(api.update({})).resolves.toMatchObject({
      name: "Acme",
    });
  });

  it("records one change when two admins save the same name at once", async () => {
    const admin = await signedInApi(idp, "admin");
    const other = await signedInApi(idp, "admin");
    const events = await auditedDuring(async () => {
      await Promise.all([
        admin.api.organization.update({ name: "Acme Group" }),
        other.api.organization.update({ name: "Acme Group" }),
      ]);
    });
    expect(
      events.filter(({ action }) => action === "organization.renamed")
    ).toHaveLength(1);
  });
});
