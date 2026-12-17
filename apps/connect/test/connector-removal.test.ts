import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { removeConnector } from "../src/connector-removal.ts";
import {
  auditEvents,
  callAs,
  classesNow,
  outcome,
  someone,
} from "./connect.ts";
import {
  addLinear,
  admin,
  chatAgent,
  connectLinear,
  linear,
  mcpInternet,
  startLinear,
} from "./mcp-connectors-harness.ts";
import { racingDb } from "./racing-db.ts";

// Removing a connector an admin made from a URL, end to end in workerd
// against a faithful fake of Linear's server, from its threat model
// (src/connector-removal.ts): someone who may not removes it, or a
// connector of another kind goes; a token, a held action or a block
// outlives it; a connection made, or a call running, as it goes gets
// through; the record misses it or counts wrong; the same server added
// again is not a new one.

mcpInternet();
const { events } = auditEvents();

const remove = async (person: ConnectionPerson, connector: string) =>
  await exports.default.removeConnector({ person, connector });

/** What connect still holds by `connector` or its connections. */
const left = async (connector: string) =>
  await env.DB.prepare(
    `SELECT
      (SELECT COUNT(*) FROM connectors WHERE id = ?1) AS connectors,
      (SELECT COUNT(*) FROM connector_blocked_tools WHERE connector_id = ?1) AS blocks,
      (SELECT COUNT(*) FROM oauth_flows WHERE provider = ?1) AS flows,
      (SELECT COUNT(*) FROM connections WHERE server = ?1 AND status <> 'disconnected') AS connected,
      (SELECT COUNT(*) FROM connection_tokens WHERE connection_id IN (SELECT id FROM connections WHERE server = ?1)) AS tokens,
      (SELECT COUNT(*) FROM connection_tools WHERE connection_id IN (SELECT id FROM connections WHERE server = ?1)) AS tools,
      (SELECT COUNT(*) FROM connection_tool_choices WHERE connection_id IN (SELECT id FROM connections WHERE server = ?1)) AS choices,
      (SELECT COUNT(*) FROM token_revocations WHERE connection_id IN (SELECT id FROM connections WHERE server = ?1)) AS owed`
  )
    .bind(connector)
    .first();

const nothing = {
  connectors: 0,
  blocks: 0,
  flows: 0,
  connected: 0,
  tokens: 0,
  tools: 0,
  choices: 0,
  owed: 0,
};

/** Whether the catalog names `connector`. */
const isListed = async (connector: string): Promise<boolean> => {
  const { entries } = await exports.default.catalog();
  return entries.some(({ id }) => id === connector);
};

/** The removals recorded so far: who, and what of it. */
const removals = async () => {
  const recorded = await events();
  return recorded
    .filter(({ action }) => action === "connector.removed")
    .map(({ actor, detail }) => ({
      by: actor?.type === "person" ? actor.userId : null,
      detail,
    }));
};

/** What each removal recorded so far says of `key`. */
const removalsSay = async (key: string) => {
  const recorded = await removals();
  return recorded.map(({ detail }) => detail[key]);
};

/**
 * Linear's token endpoint meeting `first` before it answers a request
 * `form` fits; what `first` gives is the answer, where it gives one.
 */
const atTokenEndpoint = (
  fits: (form: URLSearchParams) => boolean,
  first: () => Promise<Response | null>
): void => {
  const through =
    vi.mocked(globalThis.fetch).getMockImplementation() ?? globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);
    const met =
      origin === linear.origin &&
      pathname === "/token" &&
      fits(new URLSearchParams(await request.clone().text()));
    return (met ? await first() : null) ?? (await through(request));
  });
};

/** `who` coming back from consenting at `url`: how that ended. */
const finish = async (who: ConnectionPerson, url: string) => {
  const { code, state, iss } = linear.consent(url);
  return await outcome(
    exports.default.finishConnection({
      ...classesNow,
      person: who,
      state,
      code,
      iss,
    })
  );
};

const isRevoke = (form: URLSearchParams) => !form.has("grant_type");

describe("a connector made from a URL, removed", () => {
  it("goes with everyone's connections to it, each revoked at its server, recorded once with who and how many", async () => {
    const connector = await addLinear();
    const person = admin();
    const anna = someone();
    const annas = await connectLinear(connector, anna);
    const bens = await connectLinear(connector, someone());
    const companys = await connectLinear(connector, person, "shared");
    const agent = chatAgent(anna);
    await callAs(agent, {
      connectionId: annas,
      action: "save_issue",
      input: { title: "Held as it went", team: "Engineering" },
    });
    await exports.default.blockConnectorTools({
      person,
      connector,
      changes: [{ tool: "list_teams", blocked: true }],
    });
    const heldBefore = await exports.default.listPendingActions(anna, "grasp");
    const counted = await exports.default.connectorAccounts({
      person,
      connector,
    });

    const removed = await remove(person, connector);

    const recorded = await events();
    expect({
      held: heldBefore.length,
      counted,
      removed,
      left: await left(connector),
      live: [...linear.tokens.values()].filter(({ revoked }) => !revoked)
        .length,
      heldAfter: await exports.default.listPendingActions(anna, "grasp"),
      removals: await removals(),
      stopped: new Set(
        recorded
          .filter(({ action }) => action === "connection.disconnect")
          .map(({ target }) => target?.id)
      ),
      listed: await isListed(connector),
      // Nothing of it can be used, or connected, from now on.
      call: await outcome(
        callAs(agent, {
          connectionId: annas,
          action: "list_issues",
          input: {},
        })
      ),
      start: await outcome(startLinear(connector, someone())),
      again: await outcome(remove(person, connector)),
    }).toStrictEqual({
      held: 1,
      counted: 3,
      removed: { shared: [companys] },
      left: nothing,
      live: 0,
      heldAfter: [],
      removals: [
        {
          by: person.userId,
          detail: {
            connector,
            host: new URL(linear.url).host,
            connections: 3,
            revokesGivenUp: 0,
            outcome: "ok",
          },
        },
      ],
      stopped: new Set([annas, bens, companys]),
      listed: false,
      call: "connect.connection_inactive",
      start: "connection.provider_unavailable",
      again: "connect.catalog_entry_not_found",
    });
  });

  it("stays when someone who isn't an admin asks, who isn't told how many use it either; the try is recorded", async () => {
    const connector = await addLinear();
    const member = someone();
    const connectionId = await connectLinear(connector, member);

    expect({
      counted: await outcome(
        exports.default.connectorAccounts({ person: member, connector })
      ),
      removed: await outcome(remove(member, connector)),
      read: await outcome(
        callAs(chatAgent(member), {
          connectionId,
          action: "list_issues",
          input: {},
        })
      ),
      removals: await removals(),
    }).toStrictEqual({
      counted: "role.forbidden",
      removed: "role.forbidden",
      read: "ok",
      removals: [
        {
          by: member.userId,
          detail: { connector, outcome: "refused", reason: "role.forbidden" },
        },
      ],
    });
  });

  it("is never one of another kind: a built-in of the release named by its ID stays, and the try is recorded", async () => {
    const person = admin();
    const builtIn = "linear";

    expect({
      removed: await outcome(remove(person, builtIn)),
      listed: await isListed(builtIn),
      removals: await removals(),
    }).toStrictEqual({
      removed: "connection.connector_not_removable",
      listed: true,
      removals: [
        {
          by: person.userId,
          detail: {
            connector: builtIn,
            outcome: "refused",
            reason: "connection.connector_not_removable",
          },
        },
      ],
    });
  });

  it("takes with it a connection made while it is removed, and counts it", async () => {
    const connector = await addLinear();
    const person = admin();
    let late = "";
    const racing: Env = {
      ...env,
      // Connected once the removal found nobody, just before it deletes.
      DB: racingDb(async () => {
        late ||= await connectLinear(connector, someone());
      }),
    };

    await removeConnector(racing, { person, connector });

    expect({
      made: late !== "",
      left: await left(connector),
      live: [...linear.tokens.values()].filter(({ revoked }) => !revoked)
        .length,
      counted: await removalsSay("connections"),
    }).toStrictEqual({ made: true, left: nothing, live: 0, counted: [1] });
  });

  it("stays, and says so, while people keep connecting to it", async () => {
    const connector = await addLinear();
    const person = admin();
    const racing: Env = {
      ...env,
      DB: racingDb(async () => {
        await connectLinear(connector, someone());
      }),
    };

    const tried = await outcome(removeConnector(racing, { person, connector }));
    const before = await left(connector);
    await remove(person, connector);

    expect({
      tried,
      before: before?.connectors,
      left: await left(connector),
    }).toStrictEqual({
      tried: "connection.connector_in_use",
      before: 1,
      left: nothing,
    });
  });

  it("keeps nothing of a sign-in finished after it went, or under way as it goes", async () => {
    const connector = await addLinear();
    const person = admin();
    const anna = someone();
    const ben = someone();
    const annas = await startLinear(connector, anna);
    const bens = await startLinear(connector, ben);
    let going: Promise<unknown> | undefined;
    // Anna's code is being redeemed as the connector goes.
    atTokenEndpoint(
      (form) => form.get("grant_type") === "authorization_code",
      async () => {
        going ??= remove(person, connector);
        await going;
        return null;
      }
    );

    const finished = [await finish(anna, annas), await finish(ben, bens)];

    expect({
      connected: finished.includes("ok"),
      left: await left(connector),
      live: [...linear.tokens.values()].filter(({ revoked }) => !revoked)
        .length,
    }).toStrictEqual({ connected: false, left: nothing, live: 0 });
  });

  it("keeps nothing of a call running as it goes, whose next one is refused", async () => {
    const connector = await addLinear();
    const person = admin();
    const anna = someone();
    const connectionId = await connectLinear(connector, anna);
    const agent = chatAgent(anna);
    const read = async () =>
      await outcome(
        callAs(agent, { connectionId, action: "list_issues", input: {} })
      );
    const handle = linear.handle.bind(linear);
    let going: Promise<unknown> | undefined;
    vi.spyOn(linear, "handle").mockImplementation(async (request) => {
      const body = await request.clone().text();
      if (body.includes("tools/call")) {
        // Sent, and not answered yet, as the connector goes.
        going ??= remove(person, connector);
        await going;
      }
      return await handle(request);
    });

    await read();

    expect({
      went: going !== undefined,
      left: await left(connector),
      next: await read(),
    }).toStrictEqual({
      went: true,
      left: nothing,
      next: "connect.connection_inactive",
    });
  });

  it("leaves a revoke its server wouldn't take to be made by hand, by the connector's name", async () => {
    const connector = await addLinear();
    const person = admin();
    const anna = someone();
    const annas = await connectLinear(connector, anna);
    atTokenEndpoint(isRevoke, async () => {
      await Promise.resolve();
      return new Response("Down", { status: 503 });
    });

    await remove(person, connector);

    const listed = await exports.default.revocationsByHand({ person });
    expect({
      left: await left(connector),
      byHand: listed.filter(({ connectionId }) => connectionId === annas),
      givenUp: await removalsSay("revokesGivenUp"),
    }).toMatchObject({
      left: nothing,
      byHand: [
        {
          name: "Linear",
          provider: connector,
          state: "given_up",
          reason: "removed",
          ownerUserId: anna.userId,
        },
      ],
      givenUp: [1],
    });
  });

  it("can be added again from the same URL, as a new connector with none of the old one's blocks", async () => {
    const person = admin();
    const first = await addLinear(person);
    await exports.default.blockConnectorTools({
      person,
      connector: first,
      changes: [{ tool: "list_issues", blocked: true }],
    });
    await remove(person, first);

    const second = await addLinear(person);
    const anna = someone();
    const connectionId = await connectLinear(second, anna);
    const read = await callAs(chatAgent(anna), {
      connectionId,
      action: "list_issues",
      input: {},
    });

    expect({
      another: second !== first,
      read: read.output.includes("ENG-1"),
    }).toStrictEqual({ another: true, read: true });
  });
});
