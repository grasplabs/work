import type { RequestedConnector } from "@grasp-os/shared/connections";
import { describe, expect, it } from "vite-plus/test";

import { mockIdp } from "./idp.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  signedInApi,
  unique,
} from "./sign-in.ts";

// Apps people ask Grasp to add, as the catalog doesn't have them. What
// could go wrong: what someone typed reaching the audit log, a link that
// runs script where the request is shown, the same app piling up as many
// requests, and someone outside the organization reading the list.

const idp = mockIdp();

describe("app requests", { timeout: 60_000 }, () => {
  it("ask for an app the catalog doesn't have, listed to everyone in the organization, latest first, audited by its ID only", async () => {
    const [asker, builder] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "builder"),
    ]);
    const name = `Exact Online ${unique()}`;
    const why = "Book the invoices the mailbox gets";
    const asked: RequestedConnector[] = [];
    const audited = await auditedDuring(async () => {
      asked.push(
        await asker.api.connections.requestConnector({
          name: `  ${name} `,
          why,
          url: "https://www.exact.com/nl",
        })
      );
    });
    const [first] = asked;
    if (first === undefined) {
      throw new Error("Expected the request back");
    }
    const later = await builder.api.connections.requestConnector({
      name: `Twinfield ${unique()}`,
    });

    expect(first).toMatchObject({
      name,
      why,
      url: "https://www.exact.com/nl",
      requestedBy: { userId: asker.userId },
    });
    const listed = await builder.api.connections.requestedConnectors();
    expect(listed.slice(0, 2).map(({ id }) => id)).toStrictEqual([
      later.id,
      first.id,
    ]);
    expect(audited).toStrictEqual([
      expect.objectContaining({
        actor: { type: "person", userId: asker.userId },
        action: "connection.app_requested",
        target: { type: "app_request", id: first.id },
      }),
    ]);
    expect(JSON.stringify(audited)).not.toMatch(/Exact|invoices|exact\.com/u);
  });

  it("keep one request for an app, however its name is written, as the first to ask wrote it, with everyone who asked after among its askers", async () => {
    const [first, second] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "admin"),
    ]);
    const name = `AFAS Profit ${unique()}`;
    const asked = await first.api.connections.requestConnector({ name });
    expect(asked.askers).toStrictEqual([
      { userId: first.userId, askedAt: asked.requestedAt },
    ]);

    const joined: RequestedConnector[] = [];
    const audited = await auditedDuring(async () => {
      joined.push(
        await second.api.connections.requestConnector({
          name: name.toUpperCase(),
          why: "Payroll",
        })
      );
    });

    // The first request stands as it was written; the second person is
    // on it, and their asking is on record as theirs.
    expect(
      joined.map(({ askers, ...request }) => ({
        ...request,
        askers: askers.map(({ userId }) => userId),
      }))
    ).toStrictEqual([{ ...asked, askers: [first.userId, second.userId] }]);
    expect(audited).toStrictEqual([
      expect.objectContaining({
        actor: { type: "person", userId: second.userId },
        action: "connection.app_requested",
        target: { type: "app_request", id: asked.id },
      }),
    ]);
    const listed = await first.api.connections.requestedConnectors();
    expect(
      listed.filter(
        ({ name: each }) => each.toLowerCase() === name.toLowerCase()
      )
    ).toStrictEqual(joined);
  });

  it("count someone who asks for the same app again once, the first to ask and anyone after, recording nothing more", async () => {
    const [first, second] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "builder"),
    ]);
    const name = `Moneybird ${unique()}`;
    const asked = await first.api.connections.requestConnector({ name });
    const joined = await second.api.connections.requestConnector({ name });

    const audited = await auditedDuring(async () => {
      await expect(
        Promise.all([
          first.api.connections.requestConnector({ name: name.toLowerCase() }),
          second.api.connections.requestConnector({ name: name.toUpperCase() }),
        ])
      ).resolves.toStrictEqual([joined, joined]);
    });

    expect(audited).toStrictEqual([]);
    expect(joined.askers.map(({ userId }) => userId)).toStrictEqual([
      asked.requestedBy.userId,
      second.userId,
    ]);
  });

  it("keep one request with everyone who asked when people ask for a new app at the same moment, each ask recorded once", async () => {
    const [first, second, third] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "builder"),
      signedInApi(idp, "user"),
    ]);
    const name = `Afas ${unique()}`;
    const asked: RequestedConnector[] = [];
    const audited = await auditedDuring(async () => {
      asked.push(
        ...(await Promise.all([
          first.api.connections.requestConnector({ name }),
          second.api.connections.requestConnector({ name: name.toUpperCase() }),
          // The same person twice at once: one asker, one event.
          third.api.connections.requestConnector({ name }),
          third.api.connections.requestConnector({ name: name.toLowerCase() }),
        ]))
      );
    });

    const listed = await first.api.connections.requestedConnectors();
    const kept = listed.filter(
      ({ name: each }) => each.toLowerCase() === name.toLowerCase()
    );
    expect(kept).toHaveLength(1);
    const [request] = kept;
    expect(new Set(asked.map(({ id }) => id))).toStrictEqual(
      new Set([request?.id])
    );
    expect(
      request?.askers.map(({ userId }) => userId).toSorted()
    ).toStrictEqual([first.userId, second.userId, third.userId].toSorted());
    expect(
      audited
        .filter(({ action }) => action === "connection.app_requested")
        .flatMap(({ actor }) => (actor.type === "person" ? [actor.userId] : []))
        .toSorted()
    ).toStrictEqual([first.userId, second.userId, third.userId].toSorted());
  });

  it("refuse a request it can't keep, and anyone signed out, keeping and recording nothing", async () => {
    const person = await signedInApi(idp, "user");
    const nobody = await openRpc();

    const audited = await auditedDuring(async () => {
      await expect(
        Promise.all(
          [
            { name: "" },
            { name: "   " },
            { name: "x".repeat(129) },
            { name: "Exact", url: ["javascript", "alert(1)"].join(":") },
            { name: "Exact", url: "not a link" },
            { name: "Exact", why: "x".repeat(2001) },
            { name: "Exact", extra: true },
          ].map(
            async (request) =>
              await outcome(person.api.connections.requestConnector(request))
          )
        )
      ).resolves.toStrictEqual(
        Array.from({ length: 7 }, () => "connection.invalid")
      );
    });

    expect(audited).toStrictEqual([]);
    await expect(
      outcome(nobody.core.authenticate().connections.requestedConnectors())
    ).resolves.toBe("auth.unauthenticated");
  });
});
