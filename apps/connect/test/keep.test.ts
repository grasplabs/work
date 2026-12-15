import { describe, expect, it } from "vite-plus/test";

import { agentFor, callAs } from "./connect.ts";
import { connectionTo } from "./connectors-harness.ts";

// What connect lets core keep of a call as sources in the Brain
// (`ConnectResult.keep`, GRA-1730). The ways it can fail, which these
// start from: a change, a held call or a stored answer replayed being
// kept. Never a connector's read, whose server isn't taken at its word on
// what it read (actions.test.ts). An error answer never comes back as one
// (`connect.action_failed`).

describe("what connect lets core keep of a call", () => {
  it("is a native connector's read carried out now that named its items, and nothing of a change, carried out or replayed, nor of a call held for its person", async () => {
    const { id: connectionId, person } = await connectionTo("sample");
    const chat = agentFor(person.userId, "agent-chat", "interactive");
    const run = agentFor(person.userId);
    const mailbox = "invoices@acme.test";
    const item = { mailbox, subject: "Payroll" };
    const send = {
      connectionId,
      action: "items.send",
      input: item,
      idempotencyKey: `run-${crypto.randomUUID()}:send`,
    };

    const read = await callAs(chat, {
      connectionId,
      action: "items.list",
      input: { mailbox },
    });
    const done = await callAs(run, send);
    const replayed = await callAs(run, send);
    const held = await callAs(chat, {
      connectionId,
      action: "items.send",
      input: item,
    });

    expect(
      [read, done, replayed, held].map(({ provenance, pending, keep }) => ({
        provenance,
        pending: pending !== undefined,
        keep,
      }))
    ).toStrictEqual([
      { provenance: [`${mailbox}/item-1`], pending: false, keep: true },
      { provenance: [], pending: false, keep: undefined },
      { provenance: [], pending: false, keep: undefined },
      { provenance: [], pending: true, keep: undefined },
    ]);
  });
});
