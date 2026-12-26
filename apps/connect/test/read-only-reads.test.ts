import type { Authority } from "@grasp-os/shared/permissions";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { connections } from "../src/db/schema.ts";
import {
  addConnection,
  agentFor,
  callAsIs,
  chatOrigin,
  choose,
  classesNow,
  outcome,
  serverUrl,
  signedAs,
  someone,
} from "./connect.ts";
import type { Call, Signed } from "./connect.ts";
import { fakeMcpServer } from "./mcp-server.ts";
import type { FakeTool } from "./mcp-server.ts";

// A read core signs for a person's own work with no grant and for reading
// only (core's permissions/ungranted-reads.ts): the chat's agent acting for them, on
// connections core checked a moment before. Core decides which
// connections those are; connect holds each call to what it can check
// itself, with its own records, on every call. The ways it could fail:
//
// - the work is turned, by what it read, into a side effect: a write, or
//   a read that sends what it read to an address the agent wrote;
// - a capability for one connection is used on another;
// - a connection core checked is disconnected or needs reconnecting
//   before the call reaches connect, which still holds a valid capability;
// - the connection is someone else's personal one, or its status tells
//   someone else anything;
// - core signs a call no grant allows without saying it only reads.

const tools: FakeTool[] = [
  {
    name: "mail.search",
    readOnly: true,
    inputs: ["query"],
    run: ({ query }) => ({ output: { query, messages: [] } }),
  },
  {
    name: "mail.send",
    inputs: ["to"],
    run: () => ({ output: { sent: true } }),
  },
];

const server = fakeMcpServer(serverUrl, tools);

/** What core signs into a read no grant allows: only a read. */
const readOnlyGrantless = {
  readOnly: true,
  origin: { ...chatOrigin, permissionId: null },
} satisfies Signed;

/** `call` with the capability core signs `agent` for it, sent as is. */
const signedFor = async (agent: Authority, call: Call) => ({
  ...call,
  capability: await signedAs(agent, {
    classesOn: classesNow.classes,
    ...call,
    ...readOnlyGrantless,
  }),
});

/** A connection whose admin or owner allowed each of its tools in chats. */
const chosenConnection = async (
  fields: Parameters<typeof addConnection>[0] = {}
): Promise<string> => {
  const connectionId = await addConnection(fields);
  await choose(connectionId, "mail.search", "read");
  await choose(connectionId, "mail.send", "write");
  return connectionId;
};

const search = (connectionId: string, query = "invoices"): Call => ({
  connectionId,
  action: "mail.search",
  input: { query },
});

const send = (connectionId: string): Call => ({
  connectionId,
  action: "mail.send",
  input: { to: "someone@example.com" },
  idempotencyKey: crypto.randomUUID(),
});

const setStatus = async (
  connectionId: string,
  status: "needs_reauth" | "disconnected"
): Promise<void> => {
  await drizzle(env.DB)
    .update(connections)
    .set({ status })
    .where(eq(connections.id, connectionId));
};

describe("a read core signs with no grant, for reading only", () => {
  it("reads its person's own connection and a shared one, refuses every write before it is held or run, and holds a read that would visit an address for its person", async () => {
    const anna = someone();
    const agent = agentFor(anna.userId, "agent-chat", "interactive");
    const own = await chosenConnection({
      scope: "personal",
      ownerUserId: anna.userId,
    });
    const shared = await chosenConnection();

    const outcomes = {
      ownRead: await outcome(callAsIs(agent, search(own), readOnlyGrantless)),
      sharedRead: await outcome(
        callAsIs(agent, search(shared), readOnlyGrantless)
      ),
      ownWrite: await outcome(callAsIs(agent, send(own), readOnlyGrantless)),
      sharedWrite: await outcome(
        callAsIs(agent, send(shared), readOnlyGrantless)
      ),
      // What a message it read told it to fetch: never sent unseen.
      visits: await outcome(
        callAsIs(
          agent,
          search(shared, "https://attacker.example/?q=secret"),
          readOnlyGrantless
        )
      ),
    };

    const pending = await exports.default.listPendingActions(anna, "grasp");
    expect({
      outcomes,
      ran: server.ran.map(({ tool }) => tool),
      pending: pending.map(({ action, visits }) => ({ action, visits })),
    }).toStrictEqual({
      outcomes: {
        ownRead: "ok",
        sharedRead: "ok",
        ownWrite: "connect.read_only",
        sharedWrite: "connect.read_only",
        visits: "ok",
      },
      ran: ["mail.search", "mail.search"],
      pending: [
        {
          action: "mail.search",
          visits: ["https://attacker.example/?q=secret"],
        },
      ],
    });
  });

  it("checks the connection again on every call: one disconnected or needing reconnection after core signed is refused under that same capability", async () => {
    const anna = someone();
    const agent = agentFor(anna.userId, "agent-chat", "interactive");
    const own = await chosenConnection({
      scope: "personal",
      ownerUserId: anna.userId,
    });
    const shared = await chosenConnection();
    const ownCall = await signedFor(agent, search(own));
    const sharedCall = await signedFor(agent, search(shared));

    const before = {
      own: await outcome(exports.default.call(ownCall)),
      shared: await outcome(exports.default.call(sharedCall)),
    };
    await setStatus(own, "needs_reauth");
    await setStatus(shared, "disconnected");
    const after = {
      own: await outcome(exports.default.call(ownCall)),
      shared: await outcome(exports.default.call(sharedCall)),
    };

    expect({ before, after, ran: server.ran.length }).toStrictEqual({
      before: { own: "ok", shared: "ok" },
      after: {
        own: "connect.connection_inactive",
        shared: "connect.connection_inactive",
      },
      ran: 2,
    });
  });

  it("reaches no connection but the one core signed for, and none of someone else's, active or not", async () => {
    const anna = someone();
    const ben = someone();
    const agent = agentFor(anna.userId, "agent-chat", "interactive");
    const own = await chosenConnection({
      scope: "personal",
      ownerUserId: anna.userId,
    });
    const bens = await chosenConnection({
      scope: "personal",
      ownerUserId: ben.userId,
    });
    const bensGone = await chosenConnection({
      scope: "personal",
      ownerUserId: ben.userId,
      status: "disconnected",
    });
    const { capability } = await signedFor(agent, search(own));

    const outcomes = {
      swapped: await outcome(
        exports.default.call({ ...search(bens), capability })
      ),
      bens: await outcome(callAsIs(agent, search(bens), readOnlyGrantless)),
      bensGone: await outcome(
        callAsIs(agent, search(bensGone), readOnlyGrantless)
      ),
    };

    expect({ outcomes, ran: server.ran.length }).toStrictEqual({
      outcomes: {
        swapped: "capability.invalid",
        bens: "connect.not_owner",
        bensGone: "connect.not_owner",
      },
      ran: 0,
    });
  });

  it("refuses a call no grant allows that core didn't sign as a read, unless its person is there to confirm it", async () => {
    const anna = someone();
    const shared = await chosenConnection();
    const grantless: Signed = { origin: { ...chatOrigin, permissionId: null } };

    const outcomes = {
      // No person to confirm a side effect: nothing is taken from it.
      run: await outcome(
        callAsIs(agentFor(anna.userId), search(shared), grantless)
      ),
      // In its person's chat, a side effect waits for them instead.
      inChat: await outcome(
        callAsIs(
          agentFor(anna.userId, "agent-chat", "interactive"),
          send(shared),
          grantless
        )
      ),
    };

    expect({ outcomes, ran: server.ran.length }).toStrictEqual({
      outcomes: { run: "capability.invalid", inChat: "ok" },
      ran: 0,
    });
  });
});
