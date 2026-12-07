import type { EventListener } from "@grasp-os/shared/connect";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { auditEvents, someone } from "./connect.ts";
import { sampleDealsHost } from "./fixtures/sample-deals/app.ts";
import { samplePlacesHost } from "./fixtures/sample-places-connector.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// Which declared syncs a workflow's listener may have connect read
// (events.ts `mayReadSync`), through connect's public path as core's
// clock drives it (`syncEventSources`), the apps faked at the network's
// edge. The ways it can go wrong come first:
//
// - A run handed the Brain's items: a sync of them carries each item's
//   title and readers, which only the Brain may apply, by its reader
//   rules. A workflow's listener never starts a source of one, and a
//   source started for a sync that a later release declares as the
//   Brain's items stops while its listener still names it.
// - A sync read every minute, unattended, whose read reaches others (a
//   read receipt, attendees told): never read for a listener.
// - A sync read where a native sync never would be (sync.ts `mayRead`):
//   the places of an account's own that a sync lists itself, read on a
//   shared connection, which no one person's account is; or places an
//   admin picks, read on a personal one, where nobody picks them.

// Registered first: the internet hands sign-in's own requests on to them.
fakeProviders();

/** Who connects every account here, as an admin: a personal one is theirs. */
const owner = someone("admin");

/** The account a key signs in to: each connection another. */
let accounts = 0;

fakeInternet((_request, url) => {
  if (url.hostname === samplePlacesHost && url.pathname === "/v1/me") {
    accounts += 1;
    return Response.json({ id: `account-${accounts}`, email: owner.email });
  }
  if (url.hostname === sampleDealsHost && url.pathname === "/api/v2/users/me") {
    accounts += 1;
    return Response.json({ data: { id: `crm-${accounts}` } });
  }
  return Response.json({ items: [] });
});

const audit = auditEvents();

/** A connection to `provider`, `scope`, made by `owner`. */
const connected = async (
  provider: "sample-places" | "sample-deals",
  scope: "personal" | "shared"
): Promise<string> => {
  const { connectionId } = await exports.default.connectWithKey({
    person: owner,
    provider,
    scope,
    key: "a-key",
  });
  return connectionIdSchema.parse(connectionId);
};

/** The listener of `owner`'s trigger on `type` at `connection`. */
const listener = (
  connection: string,
  type: string,
  action: string,
  resource: string | null = null
): EventListener => ({
  type,
  connection: connectionIdSchema.parse(connection),
  resource,
  owner: owner.userId,
  action,
});

/** Each source connect has, as `<connection>:<type>:<resource>`. */
const sources = async (): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT connection_id, type, resource FROM event_sources ORDER BY connection_id, type, resource"
  ).all<{ connection_id: string; type: string; resource: string }>();
  return results.map(
    (row) => `${row.connection_id}:${row.type}:${row.resource}`
  );
};

/**
 * Where the audit log says connect started or stopped listening, as
 * `<action> <type>`.
 */
const listening = async (): Promise<string[]> => {
  const events = await audit.events();
  return events
    .filter(
      ({ action }) =>
        action === "connection.events.started" ||
        action === "connection.events.stopped"
    )
    .map(({ action, detail }) => `${action} ${String(detail?.type)}`);
};

/**
 * The listeners of `owner`'s triggers at `connection` on the sample app's
 * folders (listed places), sites (picked places) and notes (no place).
 */
const onEachPlaceKind = (connection: string): EventListener[] => [
  listener(connection, "sample-places/folders", "folders.items.list", "inbox"),
  listener(connection, "sample-places/sites", "sites.items.list", "s1"),
  listener(connection, "sample-places/notes", "notes.list"),
];

describe("which syncs a workflow's listener has connect read", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM event_sources"),
      env.DB.prepare("DELETE FROM connector_events"),
    ]);
  });

  it("reads a pipeline's deals where a trigger listens, and never its notes, the Brain's items, starting and recording nothing for them", async () => {
    const crm = await connected("sample-deals", "shared");
    await exports.default.syncEventSources([
      listener(
        crm,
        "sample-deals/pipeline.deals",
        "pipelines.deals.list",
        "p1"
      ),
      listener(
        crm,
        "sample-deals/pipeline.notes",
        "pipelines.deals.list",
        "p1"
      ),
    ]);
    expect({
      sources: await sources(),
      recorded: await listening(),
    }).toStrictEqual({
      sources: [`${crm}:sample-deals/pipeline.deals:p1`],
      recorded: ["connection.events.started sample-deals/pipeline.deals"],
    });
  });

  it("stops a source started for a sync once the release declares it as the Brain's items, while its trigger still listens there", async () => {
    const crm = await connected("sample-deals", "shared");
    const type = "sample-deals/pipeline.notes";
    // Started under an earlier release, which declared it as a plain sync.
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO event_sources (id, connection_id, type, resource, poll_at, created_at, updated_at) VALUES (?, ?, ?, 'p1', ?, ?, ?)"
    )
      .bind(crypto.randomUUID(), crm, type, now, now, now)
      .run();
    await exports.default.syncEventSources([
      listener(crm, type, "pipelines.deals.list", "p1"),
    ]);
    expect({
      sources: await sources(),
      recorded: await listening(),
    }).toStrictEqual({
      sources: [],
      recorded: [`connection.events.stopped ${type}`],
    });
  });

  it("reads a sync of the account's own listed places only on a personal connection, one of places an admin picks only on a shared one, and one in no place on both", async () => {
    const personal = await connected("sample-places", "personal");
    const shared = await connected("sample-places", "shared");
    await exports.default.syncEventSources([
      ...onEachPlaceKind(personal),
      ...onEachPlaceKind(shared),
    ]);
    // In the order `sources` reads them, by connection, type and place.
    await expect(sources()).resolves.toStrictEqual(
      [
        `${personal}:sample-places/folders:inbox`,
        `${personal}:sample-places/notes:`,
        `${shared}:sample-places/notes:`,
        `${shared}:sample-places/sites:s1`,
      ].toSorted()
    );
  });

  it("never reads a sync whose read reaches others, on either connection, starting and recording nothing for it", async () => {
    const personal = await connected("sample-places", "personal");
    const shared = await connected("sample-places", "shared");
    await exports.default.syncEventSources([
      listener(personal, "sample-places/receipts", "receipts.list"),
      listener(shared, "sample-places/receipts", "receipts.list"),
    ]);
    expect({
      sources: await sources(),
      recorded: await listening(),
    }).toStrictEqual({ sources: [], recorded: [] });
  });
});
