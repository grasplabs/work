import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { auditEvents } from "./connect.ts";
import { api, connectionTo } from "./connectors-harness.ts";
import { callTool as call } from "./tool-calls.ts";

// What a call read is in the audit log by the IDs of the items it read,
// however many, as a native connector says it read them: never anything
// they hold. A connector's server isn't taken at its word
// (actions.test.ts).

const audit = auditEvents();

/** The events of calls the test made, in the order core takes them. */
const callEvents = async () => {
  const events = await audit.events();
  return events.filter(({ action }) => action.startsWith("connection.call"));
};

describe("the audit log of a read", () => {
  it("records the items it read, and nothing of what they hold", async () => {
    const connection = await connectionTo("sample");
    await call(connection, "items.list", { mailbox: "invoices@acme.test" });
    const audited = await callEvents();
    expect(audited).toMatchObject([
      {
        action: "connection.call",
        target: { type: "connection", id: connection.id },
        provenance: ["invoices@acme.test/item-1"],
        detail: { action: "items.list", outcome: "ok", provenanceCount: 1 },
      },
    ]);
    // The item's subject, which the read answered.
    expect(JSON.stringify(audited)).not.toContain("Invoice");
  });

  it("records every item a large read touched, over as many events as they take, in order", async () => {
    const connection = await connectionTo("sample");
    api.listing = 250;
    await call(connection, "items.list", { mailbox: "invoices@acme.test" });
    const audited = await callEvents();
    const [first, ...rest] = audited;
    expect(first).toMatchObject({
      action: "connection.call",
      detail: { action: "items.list", provenanceCount: 250 },
    });
    expect(rest.length).toBeGreaterThan(0);
    for (const event of rest) {
      expect(event).toMatchObject({
        action: "connection.call.provenance",
        requestId: first?.requestId,
        target: first?.target,
      });
    }
    // In the order they were stored, which is the order core takes them in.
    expect(audited.flatMap((event) => event.provenance)).toStrictEqual(
      Array.from(
        { length: 250 },
        (_, index) => `invoices@acme.test/item-${index + 1}`
      )
    );
    const taken = await exports.default.takeAuditEvents();
    expect(
      taken
        .map(({ id }) => id)
        .filter((id) => audited.some((event) => event.id === id))
    ).toStrictEqual(audited.map(({ id }) => id));
  });
});
