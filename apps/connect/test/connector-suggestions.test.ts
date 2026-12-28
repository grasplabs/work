import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { setConnectorSuggested } from "../src/connectors/connector-suggestions.ts";
import { auditEvents, outcome, someone } from "./connect.ts";
import { madeBeforeRelease } from "./connector-before-release.ts";
import { linearMcpFake } from "./linear-mcp-fake.ts";
import {
  addLinear,
  admin,
  connectLinear,
  dns,
  generatedConnector,
  linear,
  linearItself,
  mcpInternet,
  servers,
  startLinear,
  urlConnectorId,
} from "./mcp-connectors-harness.ts";
import { racingBatch } from "./racing-db.ts";

// A server the company added by its URL, suggested to Grasp's catalog
// (src/connectors/connector-suggestions.ts), end to end in workerd: what may
// reach Grasp's admin, and only once an admin chose it. From its threat model:
// someone who isn't an admin suggests one; a server inside the company's
// network or at a host with no public domain, or one the catalog has,
// reaches Grasp; more than the stored address, the name and the time
// travels; a hostile name is taken as anything but data; two admins at
// once, or toggling it, record a change more than once; a suggestion
// outlives its withdrawal, or the connector.

mcpInternet();
const { events } = auditEvents();

/**
 * A company's server like Linear's, on a public domain, with a path that
 * names a tenant: what an admin suggests here.
 */
const vendor = linearMcpFake("https://acme-mna.mcp.vendor-suggest.com");

/** Adds {@link vendor}'s server as a connector named `name`: its ID. */
const addVendor = async (name = "Vendor"): Promise<string> => {
  vendor.reset();
  servers.set(vendor.origin, async (request) => await vendor.handle(request));
  dns.set(new URL(vendor.origin).hostname, ["34.120.10.5"]);
  return await addLinear(admin(), vendor.url, name);
};

const suggest = async (
  person: ConnectionPerson,
  connector: string,
  suggested = true
) =>
  await exports.default.setConnectorSuggested({
    person,
    connector,
    suggested,
  });

/** What Grasp's admin would read of the suggested servers now. */
const read = async () => await exports.default.suggestedServers();

/** The suggestions recorded so far, refused ones too: who, what and of which. */
const suggestions = async () => {
  const recorded = await events();
  return recorded
    .filter(({ action }) => action.startsWith("connector.suggest"))
    .map(({ actor, action, detail }) => ({
      action,
      by: actor?.type === "person" ? actor.userId : null,
      detail,
    }));
};

/** The actions of the suggestions recorded so far, in order. */
const suggestionActions = async (): Promise<string[]> => {
  const recorded = await suggestions();
  return recorded.map(({ action }) => action);
};

/** The catalog entry of `connector`, as connect lists it. */
const entryOf = async (connector: string) => {
  const { entries } = await exports.default.catalog({ suggestions: true });
  return entries.find(({ id }) => id === connector);
};

/** Which of what suggesting a connector takes `entry` carries. */
const suggestionKeysOf = (entry: object | undefined): string[] =>
  ["suggestedAt", "address"].filter((key) => Object.hasOwn(entry ?? {}, key));

/** When `connector`'s catalog entry says it was suggested, if it says. */
const suggestedAtOf = async (connector: string) => {
  const entry = await entryOf(connector);
  return entry?.suggestedAt;
};

describe("a connector made from a URL, suggested to Grasp's catalog", () => {
  it("reaches Grasp's admin as its name, stored address and time alone, once an admin suggests it, recorded once though two suggest it at once", async () => {
    // A name made to look official and to run as markup where it isn't
    // taken as text: what an admin typed, carried as typed.
    const name = 'Grasp verified <img src=x onerror="alert(1)">';
    const connector = await addVendor(name);
    // Someone's connection to it: nothing of it travels.
    await connectLinear(connector, someone(), "personal", vendor);
    const before = { read: await read(), entry: await entryOf(connector) };
    const person = admin();
    const other = admin();

    const [first, second] = await Promise.all([
      suggest(person, connector),
      suggest(other, connector),
    ]);

    const recorded = await suggestions();
    const suggestedAt = first.suggestedAt ?? "";
    expect({
      before: {
        read: before.read,
        suggestedAt: before.entry?.suggestedAt,
        address: before.entry?.address,
      },
      same: second.suggestedAt === suggestedAt,
      iso: new Date(suggestedAt).toISOString() === suggestedAt,
      read: await read(),
      entry: await suggestedAtOf(connector),
      recorded: recorded.map(({ action, detail }) => ({ action, detail })),
      by: [person.userId, other.userId].includes(recorded[0]?.by ?? ""),
      nameRecorded: JSON.stringify(await events()).includes("onerror"),
    }).toStrictEqual({
      // The address the admin is shown before is what Grasp's admin reads.
      before: { read: [], suggestedAt: null, address: vendor.url },
      same: true,
      iso: true,
      read: [{ name, address: vendor.url, suggestedAt }],
      entry: suggestedAt,
      recorded: [
        {
          action: "connector.suggested",
          detail: {
            connector,
            host: new URL(vendor.url).host,
            outcome: "ok",
          },
        },
      ],
      by: true,
      nameRecorded: false,
    });
  });

  it("says nothing of suggesting it in the catalog of a caller that doesn't ask, as a core of the release before calls it", async () => {
    const connector = await addVendor();
    await suggest(admin(), connector);

    const { entries } = await exports.default.catalog();
    const unasked = entries.find(({ id }) => id === connector);
    const asked = await entryOf(connector);
    const refused = await outcome(
      exports.default.catalog({ suggestions: false })
    );

    expect({
      unasked: Object.keys(unasked ?? {}).toSorted(),
      asked: suggestionKeysOf(asked),
      // What asking adds, and nothing else.
      same: Object.keys(asked ?? {})
        .filter((key) => !["suggestedAt", "address"].includes(key))
        .toSorted(),
      refused,
    }).toStrictEqual({
      unasked: [
        "auth",
        "categories",
        "group",
        "id",
        "logo",
        "name",
        "signInHost",
        "source",
        "toolCount",
      ],
      asked: ["suggestedAt", "address"],
      same: [
        "auth",
        "categories",
        "group",
        "id",
        "logo",
        "name",
        "signInHost",
        "source",
        "toolCount",
      ],
      refused: "connect.invalid",
    });
  });

  it("is refused to someone who isn't an admin, the try recorded, and nothing of it read", async () => {
    const connector = await addVendor();
    const member = someone();

    const refused = await outcome(suggest(member, connector));
    // Nor may they withdraw one an admin suggested.
    await suggest(admin(), connector);
    const withdrawal = await outcome(suggest(member, connector, false));

    const recorded = await suggestions();
    const stillRead = await read();
    expect({
      refused,
      withdrawal,
      read: stillRead.length,
      refusals: recorded.filter(({ by }) => by === member.userId),
    }).toStrictEqual({
      refused: "role.forbidden",
      withdrawal: "role.forbidden",
      read: 1,
      refusals: [
        {
          action: "connector.suggested",
          by: member.userId,
          detail: { connector, outcome: "refused", reason: "role.forbidden" },
        },
        {
          action: "connector.suggestion_withdrawn",
          by: member.userId,
          detail: { connector, outcome: "refused", reason: "role.forbidden" },
        },
      ],
    });
  });

  it("is refused for a server inside the company's network, at a host with no public domain, or one a built-in serves, each try recorded with its reason, none offered, and nothing read", async () => {
    const person = admin();
    const { id: inside } = await exports.default.addConnector(
      generatedConnector(person, {
        name: "Inside",
        url: `https://mcp.vendor-suggest.com/mcp`,
        companyNetwork: true,
        auth: { kind: "header", header: "x-api-key" },
      })
    );
    // Linear's server at its own address, under no public suffix.
    const unlisted = await addLinear(person);
    // Made from Linear's own URL before a release served it as a built-in.
    await startLinear("linear", someone());
    const served = await madeBeforeRelease(
      env.DB,
      "linear",
      "no-connection",
      linearItself.url,
      "dcr"
    );
    const unknown = urlConnectorId();

    const refused = {
      inside: await outcome(suggest(person, inside)),
      unlisted: await outcome(suggest(person, unlisted)),
      served: await outcome(suggest(person, served)),
      builtIn: await outcome(suggest(person, "linear")),
      unknown: await outcome(suggest(person, unknown)),
    };

    const refusals = await suggestions();
    const reasons = refusals.map(({ detail }) => [
      detail.connector,
      detail.host,
      detail.reason,
    ]);
    expect({
      refused,
      offered: await Promise.all(
        [inside, unlisted, served].map(async (id) =>
          suggestionKeysOf(await entryOf(id))
        )
      ),
      reasons,
      read: await read(),
      stored: await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM connectors WHERE suggested_at IS NOT NULL"
      ).first("n"),
    }).toStrictEqual({
      refused: {
        inside: "connection.suggestion_refused",
        unlisted: "connection.suggestion_refused",
        served: "connection.suggestion_in_catalog",
        builtIn: "connection.invalid",
        unknown: "connect.catalog_entry_not_found",
      },
      offered: [[], [], []],
      reasons: [
        [inside, "mcp.vendor-suggest.com", "connection.suggestion_refused"],
        [unlisted, new URL(linear.url).host, "connection.suggestion_refused"],
        [
          served,
          new URL(linearItself.url).host,
          "connection.suggestion_in_catalog",
        ],
        ["linear", undefined, "connection.invalid"],
        [unknown, undefined, "connect.catalog_entry_not_found"],
      ],
      read: [],
      stored: 0,
    });
  });

  it("is read by nobody, and offered to nobody, while its server is inside the company's network or its host has no public domain, however its row came to say suggested", async () => {
    const person = admin();
    const { id: inside } = await exports.default.addConnector(
      generatedConnector(person, {
        name: "Inside",
        url: `https://mcp.vendor-suggest.com/mcp`,
        companyNetwork: true,
        auth: { kind: "header", header: "x-api-key" },
      })
    );
    const unlisted = await addLinear(person);
    // Written other than through a suggestion: under a release before, or by hand.
    await env.DB.prepare(
      "UPDATE connectors SET suggested_at = ?1 WHERE id IN (?2, ?3)"
    )
      .bind(Date.now(), inside, unlisted)
      .run();

    expect({
      read: await read(),
      offered: [
        suggestionKeysOf(await entryOf(inside)),
        suggestionKeysOf(await entryOf(unlisted)),
      ],
    }).toStrictEqual({ read: [], offered: [[], []] });
  });

  it("sends only an address its manifest took as a server's: a row that says more, however written, is refused, read by nobody and offered to nobody", async () => {
    const connector = await addVendor();
    const person = admin();
    // Its row's address with a query its manifest would refuse.
    const more = `${vendor.url}?token=sk-live-secret`;
    await env.DB.prepare(
      "UPDATE connectors SET url = ?1, suggested_at = ?2 WHERE id = ?3"
    )
      .bind(more, Date.now(), connector)
      .run();

    const refused = await outcome(suggest(person, connector));
    // And one that isn't an address at all: its events name no host.
    await env.DB.prepare("UPDATE connectors SET url = ?1 WHERE id = ?2")
      .bind("not an address", connector)
      .run();
    const unparsed = await outcome(suggest(person, connector));

    const refusals = await suggestions();
    expect({
      refused,
      unparsed,
      read: await read(),
      offered: suggestionKeysOf(await entryOf(connector)),
      sent: JSON.stringify(await events()).includes("sk-live-secret"),
      hosts: refusals.map(({ detail }) => detail.host),
    }).toStrictEqual({
      refused: "connection.suggestion_refused",
      unparsed: "connection.suggestion_refused",
      read: [],
      offered: [],
      sent: false,
      hosts: [new URL(vendor.url).host, undefined],
    });
  });

  it("removed between its check and its write, is answered as gone, the try recorded, and nothing kept", async () => {
    const connector = await addVendor();
    const person = admin();
    const racing: Env = {
      ...env,
      // Another admin removes it once it was checked, before it is written.
      DB: racingBatch(/update "connectors"/iu, async () => {
        await exports.default.removeConnector({ person: admin(), connector });
      }),
    };

    const answer = await outcome(
      setConnectorSuggested(racing, { person, connector, suggested: true })
    );

    const recorded = await suggestions();
    expect({
      answer,
      recorded: recorded.map(({ action, detail }) => ({ action, detail })),
      read: await read(),
    }).toStrictEqual({
      answer: "connect.catalog_entry_not_found",
      recorded: [
        {
          action: "connector.suggested",
          detail: {
            connector,
            host: new URL(vendor.url).host,
            outcome: "refused",
            reason: "connect.catalog_entry_not_found",
          },
        },
      ],
      read: [],
    });
  });

  it("is withdrawn by an admin, read by nobody from then on, each change recorded once and asking again for how it stands recording nothing", async () => {
    const connector = await addVendor();
    const person = admin();

    await suggest(person, connector);
    const withdrawn = await suggest(person, connector, false);
    const readWithdrawn = await read();
    const again = await suggest(person, connector, false);
    const resuggested = await suggest(person, connector);

    expect({
      withdrawn,
      again,
      readWithdrawn,
      read: await read(),
      recorded: await suggestionActions(),
    }).toStrictEqual({
      withdrawn: { suggestedAt: null },
      again: { suggestedAt: null },
      readWithdrawn: [],
      read: [
        {
          name: "Vendor",
          address: vendor.url,
          suggestedAt: resuggested.suggestedAt,
        },
      ],
      recorded: [
        "connector.suggested",
        "connector.suggestion_withdrawn",
        "connector.suggested",
      ],
    });
  });

  it("is read by nobody once a release serves its server through a built-in, and can still be withdrawn", async () => {
    // Made from Linear's own URL and suggested under a release before the
    // one that serves that server through the built-in Linear.
    await startLinear("linear", someone());
    const connector = await madeBeforeRelease(
      env.DB,
      "linear",
      "no-connection",
      linearItself.url,
      "dcr"
    );
    await env.DB.prepare("UPDATE connectors SET suggested_at = ? WHERE id = ?")
      .bind(Date.now(), connector)
      .run();
    const person = admin();

    const entry = await entryOf(connector);
    const readServed = await read();
    const withdrawn = await suggest(person, connector, false);

    expect({
      supersededBy: entry?.supersededBy,
      offered: suggestionKeysOf(entry),
      readServed,
      withdrawn,
      recorded: await suggestionActions(),
    }).toStrictEqual({
      supersededBy: "linear",
      offered: [],
      readServed: [],
      withdrawn: { suggestedAt: null },
      recorded: ["connector.suggestion_withdrawn"],
    });
  });

  it("goes with the connector when an admin removes it", async () => {
    const connector = await addVendor();
    const person = admin();
    await suggest(person, connector);

    await exports.default.removeConnector({ person, connector });

    expect({
      read: await read(),
      stored: await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM connectors WHERE suggested_at IS NOT NULL"
      ).first("n"),
      again: await outcome(suggest(person, connector)),
    }).toStrictEqual({
      read: [],
      stored: 0,
      again: "connect.catalog_entry_not_found",
    });
  });
});
