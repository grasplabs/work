import { signCapability } from "@grasp-os/shared/capability";
import type { ConnectionPerson, PendingAction } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { connectionTokens } from "../src/db/schema.ts";
import {
  agentFor,
  auditEvents,
  callAs,
  chatOrigin,
  classesNow,
  connectAccount,
  outcome,
  ownAccount,
  someone,
} from "./connect.ts";
import { invoices } from "./fixtures/graph.ts";
import { fakeGraph } from "./graph-api.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { callTool as call, claimedAgo, parsedRequests } from "./tool-calls.ts";
import type { Connection } from "./tool-calls.ts";

// A call on a Microsoft 365 connection whose company's own settings refuse
// Grasp a token (Conditional Access, AADSTS53003): its renewal is refused
// as the call reads its credential, before anything reaches Graph. What
// can go wrong, first: the call answered or audited as connect's own
// failure (`internal`), so nobody learns who can fix it; a held write's
// claim freed as an internal failure; a recovery whose lookup found no
// write answered as of unknown outcome, saying a write that was never
// sent may have happened.

const providers = fakeProviders();
const graph = fakeGraph();
const audit = auditEvents();

const connected = async (): Promise<Connection> => {
  const person = someone();
  const id = await connectAccount(providers, person, ownAccount(person));
  return { id, person };
};

/** The connection's access token run out, so a call renews it first. */
const expireAccess = async ({ id }: Connection): Promise<void> => {
  await drizzle(env.DB)
    .update(connectionTokens)
    .set({ accessExpiresAt: new Date(0) })
    .where(eq(connectionTokens.connectionId, id));
};

/** Entra's answer to a renewal its tenant's Conditional Access refuses. */
const blocked = () =>
  providers.oauthError("interaction_required", 400, [53_003]);

/** The requests that reached Graph, parsed. */
const requests = () =>
  parsedRequests(graph.sent).filter(
    ({ host }) => host === "graph.microsoft.com"
  );

const writes = () => requests().filter(({ method }) => method !== "GET");

/**
 * Each audited call, as `<outcome> <reason>`, and `replayed` for a read of
 * how an earlier one ended.
 */
const audited = async (): Promise<string[]> => {
  const events = await audit.events();
  return events
    .filter(({ action }) => action === "connection.call")
    .map(({ detail }) =>
      [detail.outcome, detail.reason, detail.replayed === true && "replayed"]
        .filter((part) => part !== undefined && part !== false)
        .map(String)
        .join(" ")
    );
};

const draft = {
  mailbox: invoices,
  subject: "Payment of invoice 2026-0041",
  body: { content: "Paid today." },
  toRecipients: [
    { emailAddress: { address: "billing@northwind.example.org" } },
  ],
};

/** The chat's agent, its person there: connect holds its writes for them. */
const inChat = (person: string) =>
  agentFor(person, "agent-chat", "interactive");

/** Confirms `held` as core does. */
const confirm = async (person: ConnectionPerson, held: PendingAction) =>
  await exports.default.confirmAction({
    person,
    id: held.id,
    inputHash: held.inputHash,
    capability: await signCapability(
      env.CAPABILITY_SIGNING_KEY,
      inChat(person.userId),
      {
        connectionId: held.connectionId,
        resource: held.resource ?? undefined,
        action: held.action,
        idempotencyKey: held.idempotencyKey,
        origin: chatOrigin,
        classesOn: classesNow.classes,
        decision: { kind: "confirm", pendingActionId: held.id },
        mailboxes: [invoices],
      }
    ),
  });

describe("a call on a connection its company's settings refuse a token", () => {
  it("reads nothing, and is answered and audited once as the company's block", async () => {
    const connection = await connected();
    await expireAccess(connection);
    providers.state.refresh = blocked;
    const before = requests().length;
    const read = await outcome(
      call(connection, "users.messages.list", { mailbox: invoices })
    );
    expect({
      read,
      audited: await audited(),
      reached: requests().length - before,
    }).toStrictEqual({
      read: "connection.org_blocked",
      audited: ["refused connection.org_blocked"],
      reached: 0,
    });
  });

  it("sends nothing of a held write its person confirmed, and ends it as the company's block", async () => {
    // A chat's write, under the key connect makes for it: refused before it
    // went out, the key keeps why, for the chat to read.
    const connection = await connected();
    const { pending } = await callAs(
      inChat(connection.person.userId),
      {
        connectionId: connection.id,
        action: "users.messages.create",
        input: draft,
        resource: invoices,
      },
      { origin: chatOrigin, mailboxes: [invoices] }
    );
    const [held] = await exports.default.listPendingActions(
      connection.person,
      "grasp"
    );
    if (pending === undefined || held === undefined) {
      throw new Error("Expected a held write");
    }
    await expireAccess(connection);
    providers.state.refresh = blocked;
    const confirmed = await outcome(confirm(connection.person, held));
    const keyed = {
      connectionId: connection.id,
      action: held.action,
      idempotencyKey: held.idempotencyKey,
      resource: invoices,
    };
    const ended = await exports.default.heldOutcome({
      ...keyed,
      capability: await signCapability(
        env.CAPABILITY_SIGNING_KEY,
        inChat(connection.person.userId),
        { ...keyed, origin: chatOrigin, classesOn: classesNow.classes }
      ),
    });
    expect({
      confirmed,
      ended,
      audited: await audited(),
      writes: writes().length,
    }).toStrictEqual({
      confirmed: "connection.org_blocked",
      ended: {
        state: "failed",
        reason: "connection.org_blocked",
        output: null,
      },
      // Held, sent, then the read of how it ended.
      audited: [
        "held",
        "refused connection.org_blocked",
        "refused connection.org_blocked replayed",
      ],
      writes: 0,
    });
  });

  it("left unknown and found not to have happened, is not sent again and answered as the company's block, not as unknown", async () => {
    const connection = await connected();
    // Graph fails the write before making anything: of unknown outcome.
    graph.failWrite(503);
    const lost = await outcome(
      call(connection, "users.messages.create", draft, {
        resource: invoices,
        idempotencyKey: "run-1:draft",
      })
    );
    await claimedAgo(connection);
    // The lookup's renewal goes through, with a token that runs out at
    // once; the send's, right after it found nothing, is refused.
    await expireAccess(connection);
    providers.state.expiresIn = 30;
    let renewals = 0;
    providers.state.refresh = () => {
      renewals += 1;
      return renewals === 1 ? new Response(null, { status: 200 }) : blocked();
    };
    const recovered = await outcome(
      call(connection, "users.messages.create", draft, {
        resource: invoices,
        idempotencyKey: "run-1:draft",
      })
    );
    const lookups = requests().filter(
      ({ query }) => query.$filter !== undefined
    );
    const calls = await audited();
    expect({
      lost,
      recovered,
      renewals,
      lookups: lookups.length,
      writes: writes().length,
      audited: calls.slice(-1),
    }).toStrictEqual({
      lost: "connect.outcome_unknown",
      recovered: "connection.org_blocked",
      renewals: 2,
      lookups: 1,
      writes: 1,
      audited: ["refused connection.org_blocked"],
    });
  });
});
