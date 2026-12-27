import { mcpServerKey } from "@grasp-os/runtime/connector";
import {
  connectErrors,
  connectionCallbackPath,
} from "@grasp-os/shared/connect";
import { toBase64Url } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { vendorServers } from "../../../packages/connectors/testing.ts";
import { nativeConnector } from "../src/bundled-connectors.ts";
import {
  builtIns,
  offAddress,
  prepareBuiltIn,
} from "../src/connector-providers.ts";
import { connections } from "../src/db/schema.ts";
import { connectorAction, currentTools } from "../src/mcp-connectors.ts";
import { disconnect, finishConnection, startConnection } from "../src/oauth.ts";
import { retryRevocations } from "../src/revocations.ts";
import { accessTokenFor, connectorCredentialFor } from "../src/tokens.ts";
import { allowReadTools, setToolChoices } from "../src/tool-choices.ts";
import {
  auditEvents,
  callAs,
  callAsIs,
  choose,
  classesNow,
  clientOrigin,
  outcome,
  runMaintenance,
  someone,
} from "./connect.ts";
import type { Call } from "./connect.ts";
import { sampleChatOrigin } from "./fixtures/sample-mcp-client-connector.ts";
import {
  sampleFormsOrigin,
  sampleFormsRevocation,
} from "./fixtures/sample-mcp-client-pinned-connector.ts";
import { sampleTrackerOrigin } from "./fixtures/sample-mcp-key-connector.ts";
import { linearMcpFake } from "./linear-mcp-fake.ts";
import type { LinearMcpFake } from "./linear-mcp-fake.ts";
import {
  addLinear,
  admin,
  answeringMetadata,
  generatedConnector,
  chatAgent,
  confirmHeld,
  connectLinear,
  dns,
  linearItself,
  keyServer,
  mcpInternet,
  refusalOf,
  sent,
  servers,
  startLinear,
} from "./mcp-connectors-harness.ts";
import { racingDb, racingRead } from "./racing-db.ts";

// A built-in of the release that serves its vendor's MCP server
// (`defineConnector`'s `mcp`): Linear (packages/connectors/linear) at
// Linear's own server, connect's faithful fake. It is in the catalog by
// its name, connected by the same start as a connector made from a URL,
// its sign-in learned and Grasp registered there on its first connection,
// and its tools classed by the rules. The ways it can fail: two first
// connections at once each keeping a client of their own; an admin adding
// its server again by hand, or a connector made from a URL holding it
// already; a row kept for a server the release no longer names.

mcpInternet();
const audit = auditEvents();

/** Makes the built-in Linear's row look made for another URL, as before a release moved it. */
const madeForAnotherUrl = async (): Promise<void> => {
  await env.DB.prepare(
    "UPDATE connectors SET url = ?1, server = ?1, client_id = ?2 WHERE id = ?3"
  )
    .bind("https://mcp.linear-old.example/mcp", "old-client", "linear")
    .run();
};

/**
 * Connect's environment with the release moving the built-in Linear (its
 * row made for another URL first) just before the first batch lands: a
 * write whose tools were read at the server it moves from.
 */
const movingBeforeTheWrite = (): Env => {
  let moved = false;
  return {
    ...env,
    DB: racingDb(async () => {
      if (!moved) {
        moved = true;
        await startLinear("linear", someone());
      }
    }),
  };
};

/**
 * Parks the built-in Linear's connections the file's earlier tests made:
 * disconnected, with no tokens, owed revokes or tool choices, so a test
 * counts its own.
 */
const parkEarlierLinears = async (): Promise<void> => {
  const ofLinear =
    "SELECT id FROM connections WHERE server_kind = 'connector' AND server = 'linear'";
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM token_revocations WHERE connection_id IN (${ofLinear})`
    ),
    env.DB.prepare(
      `DELETE FROM connection_tokens WHERE connection_id IN (${ofLinear})`
    ),
    env.DB.prepare(
      `DELETE FROM connection_tool_choices WHERE connection_id IN (${ofLinear})`
    ),
    env.DB.prepare(
      `UPDATE connections SET status = 'disconnected' WHERE id IN (${ofLinear})`
    ),
  ]);
};

/** Where the catalog says people sign in to the built-in Linear. */
const linearSignInHost = async (): Promise<string | undefined> => {
  const { entries } = await exports.default.catalog();
  return entries.find(({ id }) => id === "linear")?.signInHost;
};

/** A table's columns, as `"name"` each. */
const columnsOf = async (table: string): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    `SELECT name FROM pragma_table_info('${table}')`
  ).all<{ name: string }>();
  return results.map(({ name }) => `"${name}"`);
};

/** `columns` to select, each as it is but those `given` a value. */
const values = (columns: string[], given: Record<string, string>): string =>
  columns.map((column) => given[column] ?? column).join(", ");

/**
 * Connection `id` again, with its tokens, as another person's: a
 * connection made through the same row just now. Its ID.
 */
const madeAgain = async (id: string): Promise<string> => {
  const copy = crypto.randomUUID();
  const owner = `user-${crypto.randomUUID()}`;
  const connectionColumns = await columnsOf("connections");
  const tokenColumns = await columnsOf("connection_tokens");
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO connections (${connectionColumns.join(", ")}) SELECT ${values(connectionColumns, { '"id"': "?1", '"owner_user_id"': "?2", '"account_id"': "?2" })} FROM connections WHERE id = ?3`
    ).bind(copy, owner, id),
    env.DB.prepare(
      `INSERT INTO connection_tokens (${tokenColumns.join(", ")}) SELECT ${values(tokenColumns, { '"connection_id"': "?1" })} FROM connection_tokens WHERE connection_id = ?2`
    ).bind(copy, id),
  ]);
  return copy;
};

/** Connection `id`'s status, and how many token rows it has. */
const stateOf = async (id: string) =>
  await env.DB.prepare(
    "SELECT status, (SELECT count(*) FROM connection_tokens WHERE connection_id = ?1) AS tokens FROM connections WHERE id = ?1"
  )
    .bind(id)
    .first<{ status: string; tokens: number }>();

/** The rows connect keeps for connector `id`. */
const rowsOf = async (id: string) => {
  const { results } = await env.DB.prepare(
    "SELECT client_id, url FROM connectors WHERE id = ?"
  )
    .bind(id)
    .all<{
      client_id: string | null;
      url: string;
    }>();
  return results;
};

describe("a built-in connector serving its vendor's MCP server", () => {
  it("is in the catalog by its name, in the group its manifest says, offered to connect with a sign-in at its server", async () => {
    const { entries } = await exports.default.catalog();
    expect(
      entries.filter(
        ({ source, id }) => source === "connector" && !id.startsWith("sample-")
      )
    ).toStrictEqual(
      vendorServers.map(({ name, title, catalog, mcp }) => ({
        source: "connector",
        id: name,
        name: title,
        group: catalog.group,
        categories: catalog.categories ?? [],
        products: catalog.products ?? [],
        ...(catalog.region !== undefined && { region: catalog.region }),
        toolCount: null,
        logo: null,
        auth: typeof mcp.registration === "object" ? "key" : "managed",
        // Registered by each company at its vendor: none yet. So too where
        // Grasp's own app signs in, as this deployment has none there.
        ...((mcp.registration === "client" || mcp.registration === "grasp") && {
          companyClient: "needed",
        }),
      }))
    );
    // Its manifest alone: connect has no code of it to run.
    expect(nativeConnector("linear")).toBeUndefined();
    await expect(
      exports.default.catalogTools({ source: "connector", id: "linear" })
    ).resolves.toStrictEqual([]);
    // No one connected Notion, so it has no row yet, and no tools.
    await expect(
      exports.default.connectorTools({ person: admin(), connector: "notion" })
    ).resolves.toStrictEqual({ lists: "unconnected", tools: [] });
  });

  it("registers at its server on its first connection, once, and its tools are classed by the rules", async () => {
    const anna = someone();
    const ben = someone();
    await expect(rowsOf("linear")).resolves.toStrictEqual([]);
    const annas = await connectLinear("linear", anna, "personal", linearItself);
    const bens = await connectLinear("linear", ben, "personal", linearItself);
    const read = await callAs(chatAgent(anna), {
      connectionId: annas,
      action: "list_issues",
      input: {},
    });
    const [owners] = await exports.default.connectionOwners([annas]);
    const [token] = [...linearItself.tokens.values()];
    const rows = await rowsOf("linear");
    expect({
      registrations: linearItself.registrations.length,
      redirect: linearItself.registrations[0]?.redirectUris,
      rows: rows.map(({ client_id, url }) => ({
        client: client_id === linearItself.registrations[0]?.clientId,
        url,
      })),
      connected: [annas, bens].every((id) => id !== ""),
      tokenResource: token?.resource,
      read: read.output.includes("ENG-1"),
      classes: {
        list_issues: owners?.toolClasses?.list_issues,
        save_issue: owners?.toolClasses?.save_issue,
      },
    }).toStrictEqual({
      registrations: 1,
      redirect: [`${clientOrigin}/api/connections/callback`],
      rows: [{ client: true, url: linearItself.url }],
      connected: true,
      tokenResource: linearItself.url,
      read: true,
      classes: { list_issues: "read-own", save_issue: "reach-others" },
    });
  });

  it("starts with nothing allowed, as one made from a URL does: its tools are listed only once it is stored", async () => {
    const person = someone();
    const builtIn = await connectLinear(
      "linear",
      person,
      "personal",
      linearItself
    );
    const fromUrl = await connectLinear(await addLinear(), person);
    const read = async (connectionId: string): Promise<string> =>
      await outcome(
        callAsIs(chatAgent(person), {
          connectionId,
          action: "list_issues",
          input: {},
        })
      );

    expect({
      choices: await exports.default.toolChoices([builtIn, fromUrl]),
      builtIn: await read(builtIn),
      fromUrl: await read(fromUrl),
    }).toStrictEqual({
      choices: { [builtIn]: {}, [fromUrl]: {} },
      builtIn: "connect.tool_off",
      fromUrl: "connect.tool_off",
    });
  });

  it("is looked up with any number of others at once", async () => {
    const ids = builtIns().map(({ name }) => name);
    expect(ids.length).toBeGreaterThan(100);
    await expect(offAddress(env.DB, ids)).resolves.toStrictEqual(new Set());
  });

  it("keeps one client when two first connections register at once", async () => {
    const register = linearItself.handle;
    let arrived = 0;
    const both = Promise.withResolvers<true>();
    // Each registration waits for the other: both are at the server
    // before either row is written.
    vi.spyOn(linearItself, "handle").mockImplementation(async (request) => {
      if (new URL(request.url).pathname === "/register") {
        arrived += 1;
        if (arrived === 2) {
          both.resolve(true);
        }
        await both.promise;
      }
      return await register(request);
    });
    const anna = someone();
    const ben = someone();
    const urls = await Promise.all([
      startLinear("linear", anna),
      startLinear("linear", ben),
    ]);
    const finished = await Promise.all(
      [anna, ben].map(async (person, index) => {
        const { code, state, iss } = linearItself.consent(urls[index] ?? "");
        const { connectionId } = await exports.default.finishConnection({
          ...classesNow,
          person,
          state,
          code,
          iss,
        });
        return connectionId;
      })
    );
    const rows = await rowsOf("linear");
    expect({
      registrations: linearItself.registrations.length,
      rows: rows.length,
      clients: urls.map((url) => new URL(url).searchParams.get("client_id")),
      finished: finished.every((id) => id !== ""),
    }).toStrictEqual({
      registrations: 2,
      rows: 1,
      clients: [rows[0]?.client_id, rows[0]?.client_id],
      finished: true,
    });
  });

  it("is named by its ID and title when an admin checks or adds its server by hand, for every built-in and however its URL is spelled, and nothing is sent", async () => {
    const spelled = builtIns().flatMap(({ name, title, mcp }) => {
      const { host, pathname } = new URL(mcp.url);
      return [
        mcp.url,
        mcp.url.endsWith("/") ? mcp.url.slice(0, -1) : `${mcp.url}/`,
        `HTTPS://${host.toUpperCase()}:443/x/..${pathname}`,
      ].map((url) => ({ url, details: { connector: name, name: title } }));
    });
    const refused = await Promise.all(
      spelled.map(async ({ url }) => ({
        url,
        checked: await refusalOf(
          exports.default.checkServer({ person: admin(), url })
        ),
        added: await refusalOf(
          exports.default.addConnector(
            generatedConnector(admin(), {
              name: "Again",
              url,
              auth: { kind: "oauth" },
            })
          )
        ),
      }))
    );
    const { results } = await env.DB.prepare("SELECT id FROM connectors").all();
    const { results: versions } = await env.DB.prepare(
      "SELECT id FROM connector_versions"
    ).all();
    expect({ refused, sent, rows: results, versions }).toStrictEqual({
      refused: spelled.map(({ url, details }) => {
        const held = { code: "connection.connector_exists", details };
        return { url, checked: held, added: held };
      }),
      sent: [],
      rows: [],
      versions: [],
    });
  });

  it("names the host its people sign in at only while its row is for its server", async () => {
    await connectLinear("linear", someone(), "personal", linearItself);
    const atItsServer = await linearSignInHost();
    await madeForAnotherUrl();
    expect({ atItsServer, moved: await linearSignInHost() }).toStrictEqual({
      atItsServer: new URL(linearItself.origin).host,
      moved: undefined,
    });
  });

  it("learns the sign-in again when its row was made for another URL, moves the row to the server it calls, and sends that server nothing of the connections made before", async () => {
    await parkEarlierLinears();
    const anna = someone();
    const annas = await connectLinear("linear", anna, "personal", linearItself);
    const [annasToken = ""] = linearItself.tokens.keys();
    // Her connection was made with the old server's sign-in: its access
    // token is due for refreshing, and a revoke of it is owed.
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE connectors SET url = ?1, server = ?1, client_id = ?2 WHERE id = ?3"
      ).bind("https://mcp.linear-old.example/mcp", "old-client", "linear"),
      env.DB.prepare(
        "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
      ).bind(annas),
      env.DB.prepare(
        "INSERT INTO token_revocations (id, connection_id, sealed, reason, attempts, retry_at, created_at) SELECT ?, connection_id, sealed, 'needs_reauth', 0, 0, 0 FROM connection_tokens WHERE connection_id = ?"
      ).bind(crypto.randomUUID(), annas),
    ]);
    const before = sent.length;

    const url = await startLinear("linear", someone());
    const events = await audit.events();
    const listed = await exports.default.revocationsByHand({
      person: someone("admin"),
    });
    const givenUp = listed.filter(({ connectionId }) => connectionId === annas);
    const [row] = await rowsOf("linear");
    const status = await env.DB.prepare(
      "SELECT status FROM connections WHERE id = ?"
    )
      .bind(annas)
      .first<string>("status");
    const used = await outcome(
      callAs(chatAgent(anna), {
        connectionId: annas,
        action: "list_issues",
        input: {},
      })
    );
    await runMaintenance();
    await exports.default.disconnect({ person: anna, connectionId: annas });
    const kept = await env.DB.prepare(
      "SELECT (SELECT count(*) FROM connection_tokens WHERE connection_id = ?1) + (SELECT count(*) FROM token_revocations WHERE connection_id = ?1) AS kept"
    )
      .bind(annas)
      .first<number>("kept");
    expect({
      registrations: linearItself.registrations.length,
      row: row?.url,
      client: row?.client_id,
      asked: new URL(url).searchParams.get("client_id"),
      status,
      used,
      kept,
      hers: sent
        .slice(before)
        .filter(
          ({ url: to, headers }) =>
            to === `${linearItself.origin}/token` ||
            Object.values(headers).some((value) => value.includes(annasToken))
        ),
    }).toStrictEqual({
      registrations: 2,
      row: linearItself.url,
      client: linearItself.registrations[1]?.clientId,
      asked: linearItself.registrations[1]?.clientId,
      status: "needs_reauth",
      used: "connect.connection_inactive",
      kept: 0,
      hers: [],
    });
    // One event for the move, and the grant it left live at the old
    // server listed for an admin to revoke there by hand.
    expect({
      moves: events
        .filter(({ action }) => action === "connector.moved")
        .map(({ actor, target, detail }) => ({ actor, target, detail })),
      givenUp: givenUp.map(({ state, owedFor, reason }) => ({
        state,
        owedFor,
        reason,
      })),
    }).toStrictEqual({
      moves: [
        {
          actor: { type: "system" },
          target: { type: "connector", id: "linear" },
          detail: {
            connector: "linear",
            from: "https://mcp.linear-old.example/mcp",
            url: linearItself.url,
            needsReauth: 1,
            tokensDropped: 1,
            revokesGivenUp: 1,
            heldDropped: 0,
            choicesCleared: 0,
          },
        },
      ],
      givenUp: [
        { state: "given_up", owedFor: "needs_reauth", reason: "moved" },
      ],
    });
  });

  it("counts in its one event a connection made as it moved", async () => {
    await parkEarlierLinears();
    const annas = await connectLinear(
      "linear",
      someone(),
      "personal",
      linearItself
    );
    await madeForAnotherUrl();
    // Another connection lands once the move read what it moves, just
    // before it writes.
    let made = "";
    await prepareBuiltIn(
      {
        ...env,
        DB: racingDb(async () => {
          made ||= await madeAgain(annas);
        }),
      },
      "linear",
      clientOrigin
    );
    const events = await audit.events();
    expect({
      counted: events
        .filter(({ action }) => action === "connector.moved")
        .map(({ detail }) => [detail.needsReauth, detail.tokensDropped]),
      made: await stateOf(made),
    }).toStrictEqual({
      counted: [[2, 2]],
      made: { status: "needs_reauth", tokens: 0 },
    });
  });

  it("confirms no action held before its server moved, once its person signs in again, and counts it in the move's event", async () => {
    await parkEarlierLinears();
    const anna = someone();
    const annas = await connectLinear("linear", anna, "personal", linearItself);
    const agent = chatAgent(anna);
    const title = `Held before the move ${crypto.randomUUID()}`;
    await callAs(agent, {
      connectionId: annas,
      action: "save_issue",
      input: { title, team: "Engineering" },
    });
    const [listed] = await exports.default.listPendingActions(anna, "grasp");
    await madeForAnotherUrl();
    await startLinear("linear", someone());
    const again = await connectLinear("linear", anna, "personal", linearItself);

    const confirmed = await outcome(
      confirmHeld(
        anna,
        agent,
        { connectionId: annas, action: "save_issue" },
        listed
      )
    );
    const events = await audit.events();
    expect({
      listed: listed?.action,
      again: again === annas,
      held: await exports.default.listPendingActions(anna, "grasp"),
      confirmed,
      saved: linearItself.workspace.issues.filter(
        (issue) => issue.title === title
      ),
      heldDropped: events
        .filter(({ action }) => action === "connector.moved")
        .map(({ detail }) => detail.heldDropped),
    }).toStrictEqual({
      listed: "save_issue",
      again: true,
      held: [],
      confirmed: "connect.pending_not_found",
      saved: [],
      heldDropped: [1],
    });
  });

  it("finishes no sign-in started before its server moved, and sends its code nowhere", async () => {
    await connectLinear("linear", someone(), "personal", linearItself);
    const ben = someone();
    const url = await startLinear("linear", ben);
    await madeForAnotherUrl();
    await startLinear("linear", someone());
    const before = sent.length;

    const { code, state, iss } = linearItself.consent(url);
    const finished = await outcome(
      exports.default.finishConnection({
        ...classesNow,
        person: ben,
        state,
        code,
        iss,
      })
    );
    expect({
      finished,
      exchanged: sent
        .slice(before)
        .filter(({ url: to }) => to === `${linearItself.origin}/token`),
    }).toStrictEqual({ finished: "connection.flow_invalid", exchanged: [] });
  });

  it("finishes no sign-in whose server moved once it was taken, and sends its code nowhere", async () => {
    await connectLinear("linear", someone(), "personal", linearItself);
    const ben = someone();
    const url = await startLinear("linear", ben);
    await madeForAnotherUrl();
    const before = sent.length;
    // The move lands as the finish reads its connector's sign-in, once it
    // took the flow.
    let moved = false;
    const movingDb = racingRead(/from "connectors"/iu, async () => {
      moved = true;
      await startLinear("linear", someone());
    });

    const { code, state, iss } = linearItself.consent(url);
    const finished = await outcome(
      finishConnection(
        { ...env, DB: movingDb },
        { person: ben, ...classesNow, state, code, iss }
      )
    );
    expect({
      moved,
      finished,
      exchanged: sent
        .slice(before)
        .filter(({ url: to }) => to === `${linearItself.origin}/token`),
    }).toStrictEqual({
      moved: true,
      finished: "connection.flow_invalid",
      exchanged: [],
    });
  });

  it("reads no credential for a list while its row is for a server the release moved it from, sends nothing there, asks to connect again and changes nothing", async () => {
    await parkEarlierLinears();
    const anna = someone();
    const annas = await connectLinear("linear", anna, "personal", linearItself);
    await madeForAnotherUrl();
    const connection = await drizzle(env.DB)
      .select()
      .from(connections)
      .where(eq(connections.id, annas))
      .get();
    if (connection === undefined) {
      throw new Error("Expected Anna's connection");
    }
    const before = sent.length;
    // A row for another address than its manifest names is used for
    // nothing: no credential is read for it, so none, nor a refresh of
    // one, can go to the server or the issuer it moves from. Its
    // connections are to be connected again, and stay as they are until
    // someone does, which moves the row.
    let read = false;
    const listed = await outcome(
      currentTools(
        {
          ...env,
          DB: racingRead(/from "connection_tokens"/iu, async () => {
            read = true;
            await Promise.resolve();
          }),
        },
        { ...connection, toolListFreshUntil: null }
      )
    );
    expect({
      read,
      listed,
      annas: await stateOf(annas),
      toOld: sent
        .slice(before)
        .filter(({ url }) => url.startsWith("https://mcp.linear-old.example")),
    }).toStrictEqual({
      read: false,
      listed: "connect.connection_inactive",
      annas: { status: "active", tokens: 1 },
      toOld: [],
    });
  });

  it("sends no token read as its server moved to revoke at the issuer it moved from, and owes its revoke", async () => {
    await parkEarlierLinears();
    const anna = someone();
    const annas = await connectLinear("linear", anna, "personal", linearItself);
    await madeForAnotherUrl();
    await env.DB.prepare(
      "UPDATE connectors SET revocation_endpoint = ? WHERE id = ?"
    )
      .bind("https://mcp.linear-old.example/revoke", "linear")
      .run();
    const before = sent.length;
    // As Anna disconnects, once the old issuer was read to revoke at, the
    // release moves the connector and Anna signs in again.
    let moved = false;
    await disconnect(
      {
        ...env,
        DB: racingRead(
          /from "connection_tokens"/iu,
          async () => {
            moved = true;
            await startLinear("linear", someone());
            await connectLinear("linear", anna, "personal", linearItself);
          },
          // The first read only notes which tokens it is about to revoke.
          { skip: 1 }
        ),
      },
      { person: anna, connectionId: annas }
    );
    const owed = await env.DB.prepare(
      "SELECT COUNT(*) AS owed FROM token_revocations WHERE connection_id = ?"
    )
      .bind(annas)
      .first("owed");
    expect({
      moved,
      owed,
      toOld: sent
        .slice(before)
        .filter(({ url }) => url.startsWith("https://mcp.linear-old.example")),
    }).toStrictEqual({ moved: true, owed: 1, toOld: [] });
  });

  it("keeps no tool list read at the server its connector moved from", async () => {
    await parkEarlierLinears();
    const anna = someone();
    const annas = await connectLinear("linear", anna, "personal", linearItself);
    const connectionOf = async () => {
      const row = await drizzle(env.DB)
        .select()
        .from(connections)
        .where(eq(connections.id, annas))
        .get();
      if (row === undefined) {
        throw new Error("Expected Anna's connection");
      }
      return row;
    };
    await currentTools(env, await connectionOf());
    await madeForAnotherUrl();
    // A call loads her connection, its list fresh, as the release moves
    // the connector; she signs in again before it is sent.
    const loaded = await connectionOf();
    await startLinear("linear", someone());
    const before = sent.length;
    const call = async () => {
      const { open } = await connectorAction(
        env,
        loaded,
        "list_issues",
        "read-own",
        async () => {
          await Promise.resolve();
        }
      );
      await connectLinear("linear", anna, "personal", linearItself);
      const server = await open();
      return await server.call("list_issues", {});
    };

    expect({
      called: await outcome(call()),
      calls: sent
        .slice(before)
        .filter(({ headers }) => headers["mcp-method"] === "tools/call"),
    }).toStrictEqual({
      // Its list, cleared by the move, is read again, and that read is
      // refused: no tool is called at either server.
      called: "connect.connection_inactive",
      calls: [],
    });
  });

  it("keeps no tool's choice made for the server its connector moved from", async () => {
    await parkEarlierLinears();
    const anna = someone();
    const annas = await connectLinear("linear", anna, "personal", linearItself);
    await choose(annas, "list_issues", "read");
    const before = await exports.default.toolChoices([annas]);
    await madeForAnotherUrl();

    await startLinear("linear", someone());
    const after = await exports.default.toolChoices([annas]);
    const events = await audit.events();

    expect({
      before: before[annas],
      after: after[annas],
      // The move's event counts the choices it cleared.
      cleared: events
        .filter(({ action }) => action === "connector.moved")
        .map(({ detail }) => detail.choicesCleared),
    }).toStrictEqual({
      before: { list_issues: "read" },
      after: {},
      cleared: [1],
    });
  });

  it("keeps no tool's choice written with tools read before its connector moved", async () => {
    await parkEarlierLinears();
    const anna = someone();
    const annas = await connectLinear("linear", anna, "personal", linearItself);
    await madeForAnotherUrl();
    const request = {
      person: anna,
      connectionId: annas,
      choices: [{ tool: "list_issues", choice: "read" as const }],
    };

    const chosen = await outcome(
      setToolChoices(movingBeforeTheWrite(), request)
    );
    // Her page, read before the move, still shows its tools.
    const again = await outcome(setToolChoices(env, request));
    const after = await exports.default.toolChoices([annas]);

    expect({ chosen, again, after: after[annas] }).toStrictEqual({
      chosen: "connection.tools_changed",
      again: "connection.tools_changed",
      after: {},
    });
  });

  it("allows no read with tools read before its connector moved", async () => {
    await parkEarlierLinears();
    const anna = someone();
    const annas = await connectLinear("linear", anna, "personal", linearItself);
    await madeForAnotherUrl();

    const allowed = await allowReadTools(movingBeforeTheWrite(), {
      person: anna,
      connectionId: annas,
      except: [],
    });
    const after = await exports.default.toolChoices([annas]);

    expect({ allowed, after: after[annas] }).toStrictEqual({
      allowed: { allowed: 0 },
      after: {},
    });
  });

  it("sends no owed revoke to the server its connector moved to as it was tried", async () => {
    const annas = await connectLinear(
      "linear",
      someone(),
      "personal",
      linearItself
    );
    await madeForAnotherUrl();
    // Disconnected with the old server's sign-in, its revoke still owed.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO token_revocations (id, connection_id, sealed, reason, attempts, retry_at, created_at) SELECT ?, connection_id, sealed, 'disconnected', 0, 0, ? FROM connection_tokens WHERE connection_id = ?"
      ).bind(crypto.randomUUID(), Date.now(), annas),
      env.DB.prepare(
        "DELETE FROM connection_tokens WHERE connection_id = ?"
      ).bind(annas),
      env.DB.prepare(
        "UPDATE connections SET status = 'disconnected' WHERE id = ?"
      ).bind(annas),
    ]);
    const before = sent.length;
    // The move lands as the try reads the connector's sign-in.
    let moved = false;
    await retryRevocations({
      ...env,
      DB: racingRead(/from "connectors"/iu, async () => {
        moved = true;
        await startLinear("linear", someone());
      }),
    });
    expect({
      moved,
      revoked: sent
        .slice(before)
        .filter(({ url }) => url === `${linearItself.origin}/token`),
      owed: await env.DB.prepare(
        "SELECT count(*) AS owed FROM token_revocations WHERE connection_id = ?"
      )
        .bind(annas)
        .first<number>("owed"),
    }).toStrictEqual({ moved: true, revoked: [], owed: 0 });
  });

  it("keeps a connection made after one move when another, found stale at once, lands after it", async () => {
    await connectLinear("linear", someone(), "personal", linearItself);
    await madeForAnotherUrl();
    // The first start's registration waits until a second start moved the
    // row and someone connected through it. Each side waits on its own
    // timers, never on a promise the other resolves: workerd runs what such
    // a promise wakes as the request that resolved it.
    const register = linearItself.handle;
    const turns = { held: false, connected: false };
    vi.spyOn(linearItself, "handle").mockImplementation(async (request) => {
      if (new URL(request.url).pathname === "/register" && !turns.held) {
        turns.held = true;
        while (!turns.connected) {
          // oxlint-disable-next-line no-await-in-loop -- waits its turn
          await scheduler.wait(5);
        }
      }
      return await register(request);
    });
    const late = startLinear("linear", someone());
    while (!turns.held) {
      // oxlint-disable-next-line no-await-in-loop -- waits its turn
      await scheduler.wait(5);
    }
    const carols = await connectLinear(
      "linear",
      someone(),
      "personal",
      linearItself
    );
    turns.connected = true;
    await late;

    expect({
      registrations: linearItself.registrations.length,
      carols: await stateOf(carols),
    }).toStrictEqual({
      registrations: 3,
      carols: { status: "active", tokens: 1 },
    });
  });

  it("takes no key, and learns nothing of its server for one", async () => {
    expect({
      keyed: await outcome(
        exports.default.connectWithKey({
          classes: classesNow.classes,
          person: someone(),
          provider: "linear",
          scope: "personal",
          key: "a-key",
        })
      ),
      asked: linearItself.metadataRequests.length,
      rows: await rowsOf("linear"),
    }).toStrictEqual({
      keyed: "connection.provider_unavailable",
      asked: 0,
      rows: [],
    });
  });

  it("can't be connected while another built-in holds its server, and says so", async () => {
    await env.DB.prepare(
      "INSERT INTO connectors (id, url, server, auth, header, created_by, created_at) VALUES (?1, ?2, ?3, 'header', 'x-api-key', ?4, ?5)"
    )
      .bind(
        "sample-tracker",
        linearItself.url,
        mcpServerKey(linearItself.url),
        "release",
        Date.now()
      )
      .run();
    expect({
      started: await outcome(startLinear("linear", someone())),
      rows: await rowsOf("linear"),
    }).toStrictEqual({
      started: "connection.connector_exists",
      rows: [],
    });
  });
});

describe("a built-in serving its vendor's MCP server with a person's key", () => {
  it("is in the catalog to connect with a key, connected with the key its server takes, and never signed in to", async () => {
    keyServer(sampleTrackerOrigin, "tracker-key");
    const anna = someone();
    const { entries } = await exports.default.catalog();
    const connectWith = async (key: string) =>
      await exports.default.connectWithKey({
        classes: classesNow.classes,
        person: anna,
        provider: "sample-tracker",
        scope: "personal",
        key,
      });
    const refused = await outcome(connectWith("another-key"));
    const { connectionId } = await connectWith("tracker-key");
    const listed = await exports.default.listConnections(anna);
    expect(listed.find(({ id }) => id === connectionId)).toMatchObject({
      host: new URL(sampleTrackerOrigin).hostname,
      provider: "sample-tracker",
      scope: "personal",
      status: "active",
    });
    const classes = await exports.default.connectorToolClasses(connectionId);
    const started = await outcome(startLinear("sample-tracker", someone()));
    const { results } = await env.DB.prepare(
      "SELECT url, auth, header, client_id, created_by FROM connectors WHERE id = 'sample-tracker'"
    ).all();
    expect({
      auth: entries.find(({ id }) => id === "sample-tracker")?.auth,
      refused,
      classes,
      started,
      rows: results,
    }).toStrictEqual({
      auth: "key",
      refused: "connection.provider_refused",
      classes: { list_notes: "read-own" },
      started: "connection.provider_unavailable",
      rows: [
        {
          url: `${sampleTrackerOrigin}/mcp`,
          auth: "header",
          header: "x-api-key",
          client_id: null,
          created_by: "release",
        },
      ],
    });
  });

  it.each([
    ["its server", "url", "https://mcp.tracker-next.example/mcp"],
    ["the header its key goes in", "header", "x-tracker-key"],
  ])(
    "keeps no key checked before its connector moved, by %s, nor connects again one the move asked to",
    async (_, column, value) => {
      keyServer(sampleTrackerOrigin, "tracker-key");
      const anna = someone();
      const connectWith = async () =>
        await exports.default.connectWithKey({
          classes: classesNow.classes,
          person: anna,
          provider: "sample-tracker",
          scope: "personal",
          key: "tracker-key",
        });
      const { connectionId } = await connectWith();
      // Another release moves the connector as its server checks the key:
      // its row to the server it names, and its connections asked to
      // connect again, their keys dropped.
      const serve = servers.get(sampleTrackerOrigin);
      let moved = false;
      servers.set(sampleTrackerOrigin, async (request) => {
        if (!moved) {
          moved = true;
          await env.DB.batch([
            env.DB.prepare(
              `UPDATE connectors SET ${column} = ? WHERE id = ?`
            ).bind(value, "sample-tracker"),
            env.DB.prepare(
              "UPDATE connections SET status = 'needs_reauth' WHERE id = ?"
            ).bind(connectionId),
            env.DB.prepare(
              "DELETE FROM connection_tokens WHERE connection_id = ?"
            ).bind(connectionId),
          ]);
        }
        return await (serve?.(request) ?? new Response(null, { status: 404 }));
      });

      const kept = await outcome(connectWith());
      const after = await env.DB.prepare(
        "SELECT status, (SELECT COUNT(*) FROM connection_tokens WHERE connection_id = connections.id) AS keys FROM connections WHERE id = ?"
      )
        .bind(connectionId)
        .first();
      const { results: others } = await env.DB.prepare(
        "SELECT id FROM connections WHERE provider = 'sample-tracker' AND owner_user_id = ? AND id != ?"
      )
        .bind(anna.userId, connectionId)
        .all();
      await env.DB.prepare(
        "UPDATE connectors SET url = ?, header = 'x-api-key' WHERE id = ?"
      )
        .bind(`${sampleTrackerOrigin}/mcp`, "sample-tracker")
        .run();
      servers.set(sampleTrackerOrigin, serve ?? (() => new Response(null)));
      expect({ moved, kept, after, others }).toStrictEqual({
        moved: true,
        kept: "connection.flow_invalid",
        after: { status: "needs_reauth", keys: 0 },
        others: [],
      });
    }
  );
});

/** Anna's connection to the built-in Linear, and a call of list_issues through it. */
const listing = async () => {
  const anna = someone();
  const connectionId = await connectLinear(
    "linear",
    anna,
    "personal",
    linearItself
  );
  return async (input: Call["input"]) =>
    await callAs(chatAgent(anna), {
      connectionId,
      action: "list_issues",
      input,
    });
};

/** Adds `count` issues like the first, each described by `description`. */
const addIssues = (count: number, description: string): void => {
  const [first] = linearItself.workspace.issues;
  if (first === undefined) {
    throw new Error("Expected the fake's seeded issues");
  }
  for (let at = 0; at < count; at += 1) {
    linearItself.workspace.issues.push({
      ...first,
      uuid: crypto.randomUUID(),
      identifier: `ENG-${100 + at}`,
      title: `Issue ${at} with a title of a usual length`,
      description,
    });
  }
};

/** The code of a call that failed, and what its server said, if it did. */
const refusal = async (
  call: Promise<unknown>
): Promise<{ code: string | undefined; said: unknown } | "ok"> => {
  try {
    await call;
  } catch (error) {
    return {
      code: connectErrors.codeOf(error),
      said: isExpectedError(error) ? error.details?.output : undefined,
    };
  }
  return "ok";
};

/** The issues of a list_issues answer, by their IDs and teams. */
const issuesOf = ({ output }: { output: string }) =>
  z
    .object({
      issues: z.array(z.object({ id: z.string(), team: z.string() })),
      hasNextPage: z.boolean(),
    })
    .parse(JSON.parse(output));

/** The vendor's server, which registers no clients itself. */
const chatServer = (): LinearMcpFake => {
  const server = linearMcpFake(sampleChatOrigin);
  servers.set(server.origin, async (request) => await server.handle(request));
  dns.set(new URL(server.origin).hostname, ["34.120.10.3"]);
  return server;
};

/**
 * Forgets what the file's earlier tests kept of the built-in Sample chat:
 * its row, its connections and their tokens, so a test starts where a
 * deployment that never connected it does.
 */
const forgetChat = async (): Promise<void> => {
  const ofChat =
    "SELECT id FROM connections WHERE server_kind = 'connector' AND server = 'sample-chat'";
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM connection_tokens WHERE connection_id IN (${ofChat})`
    ),
    env.DB.prepare(
      `DELETE FROM connection_tool_choices WHERE connection_id IN (${ofChat})`
    ),
    env.DB.prepare(
      `DELETE FROM connection_tools WHERE connection_id IN (${ofChat})`
    ),
    env.DB.prepare(`DELETE FROM connections WHERE id IN (${ofChat})`),
    env.DB.prepare("DELETE FROM oauth_flows WHERE provider = 'sample-chat'"),
    env.DB.prepare("DELETE FROM connectors WHERE id = 'sample-chat'"),
  ]);
};

const notFound = (): Response => new Response("Not Found", { status: 404 });

/** The client the company registered at the vendor for its deployment. */
const registered = (server: LinearMcpFake) => {
  const client = { id: "acme-grasp", secret: "acme-grasp-secret" };
  server.registrations.push({
    clientId: client.id,
    clientSecret: client.secret,
    clientName: "Acme's Grasp",
    redirectUris: [`${clientOrigin}${connectionCallbackPath}`],
    grantTypes: ["authorization_code", "refresh_token"],
    responseTypes: ["code"],
    tokenEndpointAuthMethod: "client_secret_basic",
    applicationType: "web",
  });
  return client;
};

/** Another app the company registered at the vendor for its deployment. */
const registeredAgain = (server: LinearMcpFake) => {
  const client = { id: "acme-grasp-2", secret: "acme-grasp-2-secret" };
  server.registrations.push({
    clientId: client.id,
    clientSecret: client.secret,
    clientName: "Acme's Grasp, again",
    redirectUris: [`${clientOrigin}${connectionCallbackPath}`],
    grantTypes: ["authorization_code", "refresh_token"],
    responseTypes: ["code"],
    tokenEndpointAuthMethod: "client_secret_basic",
    applicationType: "web",
  });
  return client;
};

/** Person `id`'s connection to Sample chat, as connect keeps it. */
const chatConnection = async (id: string) => {
  const connection = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, id))
    .get();
  if (connection === undefined) {
    throw new Error("Expected the connection");
  }
  return { ...connection, toolListFreshUntil: null };
};

/** Where a test's Sample chat says its tokens came from before. */
const oldChatIssuer = "https://login.sample-chat-old.test";

/**
 * Makes Sample chat's row and connection `id` look as though the sign-in
 * they were made with gave tokens at `oldChatIssuer`, which a test's DNS
 * resolves, and the connection's tokens due a refresh.
 */
const refreshedAtOldIssuer = async (id: string): Promise<void> => {
  dns.set(new URL(oldChatIssuer).hostname, ["34.120.10.9"]);
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE connectors SET token_endpoint = ? WHERE id = 'sample-chat'"
    ).bind(`${oldChatIssuer}/token`),
    env.DB.prepare(
      "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
    ).bind(id),
  ]);
};

/** What the catalog says of the company's client for `connector`. */
const companyClient = async (
  connector = "sample-chat"
): Promise<string | undefined> => {
  const { entries } = await exports.default.catalog();
  return entries.find(({ id }) => id === connector)?.companyClient;
};

/** Starts `person`'s sign-in, with the client they entered, if any. */
const startChat = async (
  person: ReturnType<typeof someone>,
  client?: { id: string; secret: string },
  provider = "sample-chat"
): Promise<string> => {
  const { url } = await exports.default.startConnection({
    person,
    provider,
    scope: "personal",
    origin: clientOrigin,
    returnTo: "/connectors",
    ...(client === undefined ? {} : { client }),
  });
  return url;
};

/** Starts a sign-in with `request` as a caller that skips the types would send it. */
const startUntyped = async (request: unknown): Promise<unknown> =>
  await Reflect.apply(exports.default.startConnection, exports.default, [
    request,
  ]);

/** Finishes `person`'s sign-in at `server` that `url` started. */
const finishChat = async (
  server: LinearMcpFake,
  person: ReturnType<typeof someone>,
  url: string
): Promise<string> => {
  const { code, state, iss } = server.consent(url);
  const { connectionId } = await exports.default.finishConnection({
    ...classesNow,
    person,
    state,
    code,
    iss,
  });
  return connectionId;
};

/** The events recorded of `action` for Sample chat, as who, of what and what. */
const chatEvents = async (action: string) => {
  const events = await audit.events();
  return events
    .filter(
      (event) =>
        event.action === action && event.detail.connector === "sample-chat"
    )
    .map(({ actor, target, detail }) => ({ actor, target, detail }));
};

/** What every move or client entered counts, where nothing was there to change. */
const nothingCounted = {
  needsReauth: 0,
  tokensDropped: 0,
  revokesGivenUp: 0,
  heldDropped: 0,
  choicesCleared: 0,
};

describe("a built-in serving its vendor's MCP server with a client each company registers", () => {
  it("says what to enter until an admin connects it with the company's client, which everyone then signs in through", async () => {
    await forgetChat();
    const server = chatServer();
    const client = registered(server);
    const ada = someone("admin");
    const anna = someone();
    const before = {
      shown: await companyClient(),
      member: await outcome(startChat(anna)),
      memberWithClient: await outcome(startChat(anna, client)),
      admin: await outcome(startChat(ada)),
      // Such a client always has a secret: one without is no client.
      withoutSecret: await outcome(
        startUntyped({
          person: ada,
          provider: "sample-chat",
          scope: "personal",
          origin: clientOrigin,
          returnTo: "/connectors",
          client: { id: client.id },
        })
      ),
      // Nor is one of spaces alone.
      blank: await outcome(startChat(ada, { id: "   ", secret: " \n " })),
    };
    const adas = await finishChat(server, ada, await startChat(ada, client));
    const annasUrl = new URL(await startChat(anna));
    const annas = await finishChat(server, anna, annasUrl.href);
    const read = await callAs(chatAgent(anna), {
      connectionId: annas,
      action: "list_issues",
      input: {},
    });
    expect({
      before,
      connected: [adas, annas].every((id) => id !== ""),
      shown: await companyClient(),
      annasClient: annasUrl.searchParams.get("client_id"),
      // Signed in with the client the company registered, its secret
      // sent to the token endpoint: no other was registered there.
      registrations: server.registrations.map(({ clientId }) => clientId),
      tokens: server.tokens.size,
      read: read.output.includes("ENG-1"),
      entered: await chatEvents("connector.client_entered"),
    }).toStrictEqual({
      before: {
        shown: "needed",
        member: "connection.client_required",
        memberWithClient: "role.forbidden",
        admin: "connection.client_required",
        withoutSecret: "connection.invalid",
        blank: "connection.invalid",
      },
      connected: true,
      shown: "entered",
      annasClient: client.id,
      registrations: [client.id],
      tokens: 2,
      read: true,
      entered: [
        {
          actor: { type: "person", userId: ada.userId },
          target: { type: "connector", id: "sample-chat" },
          detail: {
            connector: "sample-chat",
            host: "mcp.sample-chat.test",
            clientId: client.id,
          },
        },
      ],
    });
  });

  it("signs in at an issuer on another host that publishes OpenID Connect's metadata alone, where the server's 401 says nothing of how", async () => {
    await forgetChat();
    const issuer = "https://login.sample-chat.test";
    const server = chatServer();
    const bearer = "adas-access";
    server.tokens.set(bearer, {
      clientId: "acme-grasp",
      resource: server.url,
      scope: "read",
      revoked: false,
      expiresAt: Date.UTC(9999, 11, 31),
      grant: "adas-grant",
    });
    dns.set(new URL(issuer).hostname, ["34.120.10.4"]);
    servers.set(server.origin, async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/mcp") {
        return request.headers.has("authorization")
          ? await server.handle(request)
          : new Response("A token is required", { status: 401 });
      }
      return pathname === "/.well-known/oauth-protected-resource/mcp"
        ? Response.json({
            resource: server.url,
            authorization_servers: [issuer],
            scopes_supported: ["chat_api", "refresh_token"],
          })
        : notFound();
    });
    servers.set(issuer, (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/.well-known/openid-configuration") {
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/oauth2/authorize`,
          token_endpoint: `${issuer}/oauth2/token`,
          revocation_endpoint: `${issuer}/oauth2/revoke`,
          // It registers clients too: the company's own is used all the same.
          registration_endpoint: `${issuer}/oauth2/register`,
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: [
            "client_secret_post",
            "client_secret_basic",
          ],
        });
      }
      return pathname === "/oauth2/token"
        ? Response.json({
            access_token: bearer,
            refresh_token: "adas-refresh",
            token_type: "Bearer",
          })
        : notFound();
    });
    const ada = someone("admin");
    const url = new URL(
      await startChat(ada, { id: "acme-grasp", secret: "acme-grasp-secret" })
    );
    const asked = Object.fromEntries(url.searchParams);
    // The metadata promises no `iss` on the way back, and none comes.
    const { connectionId } = await exports.default.finishConnection({
      ...classesNow,
      person: ada,
      state: asked.state ?? "",
      code: "a-code",
    });
    const read = await callAs(chatAgent(ada), {
      connectionId,
      action: "list_issues",
      input: {},
    });
    const posted = sent
      .filter((each) => each.url.startsWith(issuer) && each.body !== "")
      .map(({ url: to, headers, body }) => ({
        to,
        authorization: headers.authorization,
        form: Object.fromEntries(new URLSearchParams(body)),
      }));
    const challenged = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(posted[0]?.form.code_verifier)
    );
    expect({
      page: `${url.origin}${url.pathname}`,
      asked,
      posted,
      connection: await stateOf(connectionId),
      read: read.output.includes("ENG-1"),
      bearerSentTo: [
        ...new Set(
          sent
            .filter((each) => JSON.stringify(each).includes(bearer))
            .map((each) => each.url)
        ),
      ],
    }).toMatchObject({
      page: `${issuer}/oauth2/authorize`,
      asked: {
        client_id: "acme-grasp",
        scope: "chat_api refresh_token",
        resource: server.url,
        code_challenge: toBase64Url(new Uint8Array(challenged)),
        code_challenge_method: "S256",
      },
      posted: [
        {
          to: `${issuer}/oauth2/token`,
          authorization: `Basic ${btoa("acme-grasp:acme-grasp-secret")}`,
          form: {
            grant_type: "authorization_code",
            code: "a-code",
            resource: server.url,
          },
        },
      ],
      connection: { status: "active", tokens: 1 },
      read: true,
      bearerSentTo: [server.url],
    });
  });

  it("lets an admin enter the client again when its vendor turns the one kept down, and everyone signed in through the one replaced signs in again", async () => {
    await forgetChat();
    const server = chatServer();
    const client = registered(server);
    const ada = someone("admin");
    const anna = someone();
    // A secret mistyped: the vendor's token endpoint turns the client down.
    const mistyped = await outcome(
      finishChat(
        server,
        ada,
        await startChat(ada, { id: client.id, secret: "acme-grasp-secre" })
      )
    );
    const shown = await companyClient();
    // Pasted with the spaces around it: kept without them, as the token
    // endpoint, which takes the secret alone, shows.
    const adas = await finishChat(
      server,
      ada,
      await startChat(ada, {
        id: ` ${client.id} `,
        secret: ` ${client.secret}\n`,
      })
    );
    const [kept] = await rowsOf("sample-chat");
    const annas = await finishChat(server, anna, await startChat(anna));
    // The company rotates the secret at the vendor, and an admin enters it.
    const rotated = "acme-grasp-rotated";
    for (const each of server.registrations) {
      each.clientSecret = rotated;
    }
    const url = await startChat(ada, { id: client.id, secret: rotated });
    const replaced = { annas: await stateOf(annas), adas: await stateOf(adas) };
    const annasRead = await outcome(
      callAs(chatAgent(anna), {
        connectionId: annas,
        action: "list_issues",
        input: {},
      })
    );
    const again = await finishChat(server, ada, url);
    const entered = await chatEvents("connector.client_entered");
    expect({
      mistyped,
      shown,
      kept: kept?.client_id,
      replaced,
      annasRead,
      again: { same: again === adas, state: await stateOf(again) },
      entered: entered.map(({ actor, target, detail }) => ({
        actor: actor.type,
        target,
        ...detail,
      })),
    }).toStrictEqual({
      mistyped: "connection.client_refused",
      shown: "entered",
      kept: client.id,
      replaced: {
        annas: { status: "needs_reauth", tokens: 0 },
        adas: { status: "needs_reauth", tokens: 0 },
      },
      annasRead: "connect.connection_inactive",
      again: { same: true, state: { status: "active", tokens: 1 } },
      entered: [
        {
          connector: "sample-chat",
          host: "mcp.sample-chat.test",
          clientId: client.id,
        },
        {
          connector: "sample-chat",
          host: "mcp.sample-chat.test",
          clientId: client.id,
          ...nothingCounted,
        },
        {
          connector: "sample-chat",
          host: "mcp.sample-chat.test",
          clientId: client.id,
          ...nothingCounted,
          needsReauth: 2,
          tokensDropped: 2,
        },
      ].map((detail) => ({
        actor: "person",
        target: { type: "connector", id: "sample-chat" },
        ...detail,
      })),
    });
  });

  it("asks for the client again once a release moves its server, and the admin's entry moves everyone's connections with it", async () => {
    await forgetChat();
    const server = chatServer();
    const client = registered(server);
    const ada = someone("admin");
    const anna = someone();
    await finishChat(server, ada, await startChat(ada, client));
    const annas = await finishChat(server, anna, await startChat(anna));
    const old = "https://mcp.sample-chat-old.test/mcp";
    await env.DB.prepare(
      "UPDATE connectors SET url = ?1, server = ?1 WHERE id = 'sample-chat'"
    )
      .bind(old)
      .run();
    const moved = {
      shown: await companyClient(),
      member: await outcome(startChat(anna)),
    };
    await startChat(ada, client);
    expect({
      moved,
      annas: await stateOf(annas),
      shown: await companyClient(),
      moves: await chatEvents("connector.moved"),
    }).toStrictEqual({
      moved: { shown: "needed", member: "connection.client_required" },
      annas: { status: "needs_reauth", tokens: 0 },
      shown: "entered",
      moves: [
        {
          actor: { type: "person", userId: ada.userId },
          target: { type: "connector", id: "sample-chat" },
          detail: {
            connector: "sample-chat",
            from: old,
            url: `${sampleChatOrigin}/mcp`,
            clientId: client.id,
            ...nothingCounted,
            needsReauth: 2,
            tokensDropped: 2,
          },
        },
      ],
    });
  });

  it("keeps no sign-in started with a client an admin replaced before its flow was written", async () => {
    await forgetChat();
    const server = chatServer();
    const client = registered(server);
    const ada = someone("admin");
    const anna = someone();
    await finishChat(server, ada, await startChat(ada, client));
    // Another app the company registered, entered by the admin just as
    // Anna's start, which read the client kept, writes its flow.
    const another = registeredAgain(server);
    const racing: Env = {
      ...env,
      DB: racingRead(/^insert into "oauth_flows"/iu, async () => {
        await startChat(ada, another);
      }),
    };
    const started = await outcome(
      startConnection(racing, {
        person: anna,
        provider: "sample-chat",
        scope: "personal",
        origin: clientOrigin,
        returnTo: "/connectors",
      })
    );
    const flows = await env.DB.prepare(
      "SELECT count(*) AS flows FROM oauth_flows WHERE user_id = ?"
    )
      .bind(anna.userId)
      .first<number>("flows");
    expect({ started, flows }).toStrictEqual({
      started: "connection.flow_invalid",
      flows: 0,
    });
  });

  it("sends no credential read as an admin replaced the company's client with the sign-in it replaced", async () => {
    await forgetChat();
    const server = chatServer();
    const client = registered(server);
    const ada = someone("admin");
    const anna = someone();
    await finishChat(server, ada, await startChat(ada, client));
    const annas = await finishChat(server, anna, await startChat(anna));
    const another = registeredAgain(server);
    // Once the list's request read the row it sends with, the admin enters
    // another client, which moves the row at its one address, and Anna
    // signs in through it, just before her credential's sign-in is read:
    // the third read of the row (after the check of its address and the
    // request's own), so her credential and its sign-in agree, and only
    // the row the request read differs.
    let callsAfter: number | undefined;
    const listed = await outcome(
      currentTools(
        {
          ...env,
          DB: racingRead(
            /from "connectors"/iu,
            async () => {
              await startChat(ada, another);
              await finishChat(server, anna, await startChat(anna));
              callsAfter = server.calls.length;
            },
            { skip: 2 }
          ),
        },
        await chatConnection(annas)
      )
    );
    expect({
      listed,
      sentAfter: callsAfter === undefined ? [] : server.calls.slice(callsAfter),
      moved: callsAfter !== undefined,
    }).toStrictEqual({
      listed: "connect.server_unavailable",
      sentAfter: [],
      moved: true,
    });
  });

  it.each([
    ["its connection's", 0],
    ["the refresh's", 1],
  ])(
    "sends no refresh token read as an admin replaced the company's client to the issuer of the sign-in it replaced, read after %s read of its tokens",
    async (_, skip) => {
      await forgetChat();
      const server = chatServer();
      const client = registered(server);
      const ada = someone("admin");
      const anna = someone();
      await finishChat(server, ada, await startChat(ada, client));
      const annas = await finishChat(server, anna, await startChat(anna));
      await refreshedAtOldIssuer(annas);
      const another = registeredAgain(server);
      const before = sent.length;
      // Once the old issuer was read for her credential, the admin enters
      // another client and Anna signs in through it, and her new token is
      // due a refresh by the time it is read.
      let moved = false;
      const listed = await outcome(
        currentTools(
          {
            ...env,
            DB: racingRead(
              /from "connection_tokens"/iu,
              async () => {
                moved = true;
                await startChat(ada, another);
                await finishChat(server, anna, await startChat(anna));
                await env.DB.prepare(
                  "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
                )
                  .bind(annas)
                  .run();
              },
              { skip }
            ),
          },
          await chatConnection(annas)
        )
      );
      expect({
        moved,
        listed,
        toOld: sent
          .slice(before)
          .filter(({ url }) => url.startsWith(oldChatIssuer)),
      }).toStrictEqual({
        moved: true,
        listed: "connect.server_unavailable",
        toOld: [],
      });
    }
  );

  it("reads no credential as an admin replaced the company's client, read after its sign-in was read for it", async () => {
    await forgetChat();
    const server = chatServer();
    const client = registered(server);
    const ada = someone("admin");
    const anna = someone();
    await finishChat(server, ada, await startChat(ada, client));
    const annas = await finishChat(server, anna, await startChat(anna));
    const another = registeredAgain(server);
    // Once her credential's sign-in was read, the admin enters another
    // client and Anna signs in through it: the token read next is the new
    // one, fresh, so no refresh stands between it and the sign-in it was
    // not given for.
    let moved = false;
    const read = await outcome(
      connectorCredentialFor(
        {
          ...env,
          DB: racingRead(/from "connection_tokens"/iu, async () => {
            moved = true;
            await startChat(ada, another);
            await finishChat(server, anna, await startChat(anna));
          }),
        },
        annas
      )
    );
    expect({ moved, read }).toStrictEqual({
      moved: true,
      read: "connect.server_unavailable",
    });
  });

  it("sends a call whose tool was read before an admin replaced the company's client to no server", async () => {
    await forgetChat();
    const server = chatServer();
    const client = registered(server);
    const ada = someone("admin");
    const anna = someone();
    await finishChat(server, ada, await startChat(ada, client));
    const annas = await finishChat(server, anna, await startChat(anna));
    await currentTools(env, await chatConnection(annas));
    // Its tool is read with the client the admin then replaces, and Anna
    // signs in through the new one, before it is sent.
    const { open } = await connectorAction(
      env,
      await chatConnection(annas),
      "list_issues",
      "read-own",
      async () => {
        await Promise.resolve();
      }
    );
    await startChat(ada, registeredAgain(server));
    await finishChat(server, anna, await startChat(anna));
    const before = server.calls.length;

    const call = async () => {
      const opened = await open();
      return await opened.call("list_issues", {});
    };

    expect({
      called: await outcome(call()),
      calls: server.calls
        .slice(before)
        .filter(({ method }) => method === "tools/call"),
    }).toStrictEqual({ called: "connect.server_unavailable", calls: [] });
  });

  it("is the only connector whose client the catalog asks an admin for: one made from a URL keeps the one it was added with", async () => {
    const own = linearMcpFake("https://mcp.own-tracker.test");
    servers.set(own.origin, async (request) => await own.handle(request));
    dns.set(new URL(own.origin).hostname, ["34.120.10.4"]);
    const { id } = await exports.default.addConnector(
      generatedConnector(admin(), {
        name: "Own tracker",
        url: own.url,
        auth: {
          kind: "oauth",
          client: {
            ...registered(own),
            tokenHost: new URL(own.origin).host,
            authorizationHost: new URL(own.origin).host,
          },
        },
      })
    );
    const { entries } = await exports.default.catalog();
    const added = entries.find((entry) => entry.id === id);
    expect({
      listed: added?.id,
      companyClient: added?.companyClient,
    }).toStrictEqual({ listed: id, companyClient: undefined });
  });

  it("takes no client for a built-in whose server registers Grasp itself, and of two clients entered at once keeps the first and tells the second admin", async () => {
    await forgetChat();
    const server = chatServer();
    const client = registered(server);
    const [first, second] = [someone("admin"), someone("admin")];
    const refused = await outcome(
      exports.default.startConnection({
        person: first,
        provider: "linear",
        scope: "personal",
        origin: clientOrigin,
        returnTo: "/connectors",
        client,
      })
    );
    // Each start's first request to the server waits its turn: both have
    // found no row before either writes one. Each side waits on its own
    // timers, never on a promise the other resolves.
    const { handle } = server;
    const turns = { arrived: 0, open: 0 };
    vi.spyOn(server, "handle").mockImplementation(async (request) => {
      if (new URL(request.url).pathname === "/mcp") {
        turns.arrived += 1;
        const turn = turns.arrived;
        while (turns.open < turn) {
          // oxlint-disable-next-line no-await-in-loop -- waits its turn
          await scheduler.wait(5);
        }
      }
      return await handle(request);
    });
    const waitFor = async (arrived: number): Promise<void> => {
      while (turns.arrived < arrived) {
        // oxlint-disable-next-line no-await-in-loop -- waits its turn
        await scheduler.wait(5);
      }
    };
    const firsts = outcome(startChat(first, client));
    await waitFor(1);
    const seconds = outcome(
      startChat(second, { id: "another-client", secret: "other" })
    );
    await waitFor(2);
    turns.open = 1;
    const firstStarted = await firsts;
    turns.open = 2;
    const secondStarted = await seconds;
    const kept = await rowsOf("sample-chat");
    const entered = await chatEvents("connector.client_entered");
    expect({
      refused,
      started: [firstStarted, secondStarted],
      kept: kept.map(({ client_id }) => client_id),
      entered: entered.map(({ actor, detail }) => [actor, detail.clientId]),
    }).toStrictEqual({
      refused: "connection.invalid",
      started: ["ok", "connection.client_changed"],
      kept: [client.id],
      entered: [[{ type: "person", userId: first.userId }, client.id]],
    });
  });
});

const issuerMetadata = "/.well-known/oauth-authorization-server";

/**
 * The server of a vendor whose sign-in its built-in, Sample forms, pins,
 * and its revocation endpoint, on a host of its own.
 */
const formsServer = (): LinearMcpFake => {
  const server = linearMcpFake(sampleFormsOrigin);
  servers.set(server.origin, async (request) => await server.handle(request));
  dns.set(new URL(server.origin).hostname, ["34.120.10.7"]);
  answeringMetadata(server, issuerMetadata, (metadata) => ({
    ...metadata,
    revocation_endpoint: sampleFormsRevocation,
  }));
  const revoking = new URL(sampleFormsRevocation);
  servers.set(revoking.origin, () => Response.json({}));
  dns.set(revoking.hostname, ["34.120.10.8"]);
  return server;
};

/** A host that isn't the vendor's, which its metadata may name. */
const elsewhere = "https://auth.elsewhere.test";

/** Stands up a server at `elsewhere` that answers whatever it is sent. */
const standElsewhere = (): void => {
  servers.set(elsewhere, () => Response.json({}));
  dns.set(new URL(elsewhere).hostname, ["34.120.10.9"]);
};

/** Where the requests that carry `client`'s secret went. */
const secretSentTo = (client: { id: string; secret: string }): string[] =>
  sent
    .filter(({ headers, body }) =>
      [client.secret, btoa(`${client.id}:${client.secret}`)].some((form) =>
        `${JSON.stringify(headers)}\n${body}`.includes(form)
      )
    )
    .map(({ url }) => url);

// What a vendor's server says of its sign-in, at the moment an admin enters
// the company's client, decides where the client's secret, people's codes
// and their refresh tokens go. The ways that could go wrong:
//
// CP1  Metadata, wrong or tampered with, that names another issuer or token
//      endpoint: it would receive the secret, with every code and refresh
//      token. A manifest that pins the vendor's sign-in refuses it before
//      anything is sent or kept.
// CP2  One that names another authorization endpoint: people would sign in
//      on someone else's page. Refused as well.
// CP3  One that names a revocation endpoint elsewhere: it would receive the
//      client and a live refresh token at a disconnect. Where the manifest
//      pins one, any other is refused; where it pins nothing, one on
//      another host than the token endpoint's is never used. A client that
//      server registered itself is its own: it revokes where it says.
// CP4  A row kept from metadata off the pin, as before the release pinned
//      it: its client goes with no request, and an admin enters it again.
// CP5  A pin that locks the vendor itself out: a server that says what its
//      manifest pins connects, as does one whose manifest pins nothing.
describe("a company's client at the sign-in its vendor's server names", () => {
  it.each([
    [
      "authorization server",
      "/.well-known/oauth-protected-resource/mcp",
      { authorization_servers: [elsewhere] },
    ],
    [
      "authorization endpoint",
      issuerMetadata,
      { authorization_endpoint: `${elsewhere}/authorize` },
    ],
    [
      "token endpoint",
      issuerMetadata,
      { token_endpoint: `${elsewhere}/token` },
    ],
    [
      "revocation endpoint",
      issuerMetadata,
      { revocation_endpoint: `${elsewhere}/revoke` },
    ],
  ])(
    "CP1, CP2, CP3: is sent nowhere and not kept where the metadata names another %s than the manifest pins",
    async (_, path, named) => {
      const server = formsServer();
      const client = registered(server);
      answeringMetadata(server, path, (metadata) => ({
        ...metadata,
        ...named,
      }));
      // Elsewhere is an authorization server of its own, which would take
      // the client.
      const other = linearMcpFake(elsewhere);
      registered(other);
      servers.set(elsewhere, async (request) => await other.handle(request));
      dns.set(new URL(elsewhere).hostname, ["34.120.10.9"]);
      expect({
        entered: await outcome(
          startChat(someone("admin"), client, "sample-forms")
        ),
        rows: await rowsOf("sample-forms"),
        shown: await companyClient("sample-forms"),
        secretSentTo: secretSentTo(client),
      }).toStrictEqual({
        entered: "connection.sign_in_unsupported",
        rows: [],
        shown: "needed",
        secretSentTo: [],
      });
    }
  );

  it("CP5: signs everyone in where the metadata names what the manifest pins, its secret sent to the pinned token and revocation endpoints alone", async () => {
    const server = formsServer();
    const client = registered(server);
    const ada = someone("admin");
    const anna = someone();
    await finishChat(server, ada, await startChat(ada, client, "sample-forms"));
    const annas = await finishChat(
      server,
      anna,
      await startChat(anna, undefined, "sample-forms")
    );
    const connected = await stateOf(annas);
    expect({
      connected,
      shown: await companyClient("sample-forms"),
      disconnected: await exports.default.disconnect({
        person: anna,
        connectionId: annas,
      }),
      secretSentTo: secretSentTo(client),
    }).toStrictEqual({
      connected: { status: "active", tokens: 1 },
      shown: "entered",
      disconnected: { revoked: true },
      // Two codes, and Anna's revoke.
      secretSentTo: [
        `${server.origin}/token`,
        `${server.origin}/token`,
        sampleFormsRevocation,
      ],
    });
  });

  it("CP3, CP5: connects where the manifest pins nothing, and sends a company's client to no revocation endpoint on another host than the token endpoint's, as it does one the server registered", async () => {
    await forgetChat();
    standElsewhere();
    const server = chatServer();
    const client = registered(server);
    const ada = someone("admin");
    const anna = someone();
    for (const each of [server, linearItself]) {
      answeringMetadata(each, issuerMetadata, (metadata) => ({
        ...metadata,
        revocation_endpoint: `${elsewhere}/revoke`,
      }));
    }
    const adas = await finishChat(server, ada, await startChat(ada, client));
    const annas = await connectLinear("linear", anna, "personal", linearItself);
    const connected = [await stateOf(adas), await stateOf(annas)];
    const disconnected = [
      await exports.default.disconnect({ person: ada, connectionId: adas }),
      await exports.default.disconnect({ person: anna, connectionId: annas }),
    ];
    await retryRevocations(env);
    expect({
      connected,
      disconnected,
      after: [await stateOf(adas), await stateOf(annas)],
      companysSecretTo: [...new Set(secretSentTo(client))],
      toElsewhere: sent
        .filter(({ url }) => url.startsWith(elsewhere))
        .map(({ body }) => new URLSearchParams(body).get("client_id")),
    }).toStrictEqual({
      connected: [
        { status: "active", tokens: 1 },
        { status: "active", tokens: 1 },
      ],
      disconnected: [{ revoked: false }, { revoked: true }],
      after: [
        { status: "disconnected", tokens: 0 },
        { status: "disconnected", tokens: 0 },
      ],
      companysSecretTo: [`${server.origin}/token`],
      toElsewhere: [linearItself.registrations[0]?.clientId],
    });
  });

  it("CP4: goes with no request of a row off the pin, and is asked for again, to be kept at the pinned sign-in", async () => {
    const server = formsServer();
    const client = registered(server);
    standElsewhere();
    const ada = someone("admin");
    const anna = someone();
    await finishChat(server, ada, await startChat(ada, client, "sample-forms"));
    const annas = await finishChat(
      server,
      anna,
      await startChat(anna, undefined, "sample-forms")
    );
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE connectors SET token_endpoint = ? WHERE id = 'sample-forms'"
      ).bind(`${elsewhere}/token`),
      // Stale, so its next use renews it.
      env.DB.prepare(
        "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
      ).bind(annas),
    ]);
    const renewed = await outcome(accessTokenFor(env, annas));
    const off = {
      shown: await companyClient("sample-forms"),
      member: await outcome(startChat(anna, undefined, "sample-forms")),
    };
    await finishChat(server, ada, await startChat(ada, client, "sample-forms"));
    expect({
      renewed,
      off,
      toElsewhere: sent.filter(({ url }) => url.startsWith(elsewhere)),
      shown: await companyClient("sample-forms"),
      annas: await stateOf(annas),
      tokenEndpoint: await env.DB.prepare(
        "SELECT token_endpoint FROM connectors WHERE id = 'sample-forms'"
      ).first("token_endpoint"),
    }).toStrictEqual({
      renewed: "connection.client_reentry_required",
      off: { shown: "needed", member: "connection.client_required" },
      toElsewhere: [],
      shown: "entered",
      annas: { status: "needs_reauth", tokens: 0 },
      tokenEndpoint: `${server.origin}/token`,
    });
  });
});

// Salesforce (packages/connectors/salesforce) pins its login host. Its
// server answers a request without a token with a bare 401, its resource
// metadata names that host, and the host publishes OpenID Connect's
// metadata alone, as both served them when the entry was written.
const salesforceApi = "https://api.salesforce.com";
const salesforcePath = "/platform/mcp/v1/platform/sobject-reads";
const salesforceLogin = "https://login.salesforce.com";
const salesforceSignIn = {
  issuer: salesforceLogin,
  authorization_endpoint: `${salesforceLogin}/services/oauth2/authorize`,
  token_endpoint: `${salesforceLogin}/services/oauth2/token`,
  revocation_endpoint: `${salesforceLogin}/services/oauth2/revoke`,
  registration_endpoint: `${salesforceLogin}/services/oauth2/register`,
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: [
    "client_secret_post",
    "client_secret_basic",
  ],
  grant_types_supported: ["authorization_code", "refresh_token"],
};

/**
 * Stands up Salesforce's server, whose metadata names `login` as its
 * authorization server, and that host with `signIn` as its metadata.
 */
const standSalesforce = (
  signIn: Record<string, unknown>,
  login = salesforceLogin
): void => {
  servers.set(salesforceApi, (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === salesforcePath) {
      return new Response('{"errors":[{"message":"JWT Token is required"}]}', {
        status: 401,
      });
    }
    return pathname === `/.well-known/oauth-protected-resource${salesforcePath}`
      ? Response.json({
          resource: `${salesforceApi}${salesforcePath}`,
          authorization_servers: [login],
          scopes_supported: ["mcp_api", "refresh_token"],
        })
      : notFound();
  });
  servers.set(login, (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/.well-known/openid-configuration") {
      return Response.json(signIn);
    }
    if (pathname === "/services/oauth2/revoke") {
      return Response.json({});
    }
    return pathname === "/services/oauth2/token"
      ? Response.json({
          access_token: "adas-access",
          refresh_token: "adas-refresh",
          token_type: "Bearer",
        })
      : notFound();
  });
  dns.set(new URL(salesforceApi).hostname, ["34.120.10.11"]);
  dns.set(new URL(login).hostname, ["34.120.10.12"]);
};

/** `signIn` with every address on Salesforce's login host moved to `host`. */
const movedTo = (host: string): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(salesforceSignIn).map(([key, value]) => [
      key,
      typeof value === "string" ? value.replace(salesforceLogin, host) : value,
    ])
  );

describe("Salesforce, signing in with each company's client at its login host", () => {
  const client = { id: "acme-grasp", secret: "acme-grasp-secret" };

  it.each([
    // Its server's metadata names another login host, consistent in itself.
    ["authorization server", elsewhere, movedTo(elsewhere)],
    [
      "authorization endpoint",
      salesforceLogin,
      {
        ...salesforceSignIn,
        authorization_endpoint: `${elsewhere}/services/oauth2/authorize`,
      },
    ],
    [
      "token endpoint",
      salesforceLogin,
      {
        ...salesforceSignIn,
        token_endpoint: `${elsewhere}/services/oauth2/token`,
      },
    ],
    [
      "revocation endpoint",
      salesforceLogin,
      {
        ...salesforceSignIn,
        revocation_endpoint: `${elsewhere}/services/oauth2/revoke`,
      },
    ],
  ])(
    "sends the company's client nowhere and keeps nothing where the metadata names another %s",
    async (_, login, signIn) => {
      standElsewhere();
      standSalesforce(signIn, login);
      expect({
        entered: await outcome(
          startChat(someone("admin"), client, "salesforce")
        ),
        rows: await rowsOf("salesforce"),
        secretSentTo: secretSentTo(client),
      }).toStrictEqual({
        entered: "connection.sign_in_unsupported",
        rows: [],
        secretSentTo: [],
      });
    }
  );

  it("signs in and out where the metadata names what the entry pins, the secret sent to its token and revocation endpoints alone, and registers nothing", async () => {
    standSalesforce(salesforceSignIn);
    const ada = someone("admin");
    const url = new URL(await startChat(ada, client, "salesforce"));
    const { state = "" } = Object.fromEntries(url.searchParams);
    const { connectionId } = await exports.default.finishConnection({
      ...classesNow,
      person: ada,
      state,
      code: "a-code",
    });
    const connected = await stateOf(connectionId);
    expect({
      page: `${url.origin}${url.pathname}`,
      connected,
      disconnected: await exports.default.disconnect({
        person: ada,
        connectionId,
      }),
      secretSentTo: secretSentTo(client),
      // Its metadata names a registration endpoint, which is never used.
      registrations: sent
        .map(({ url: to }) => new URL(to))
        .filter(({ pathname }) => pathname === "/services/oauth2/register")
        .map(({ href }) => href),
    }).toStrictEqual({
      page: `${salesforceLogin}/services/oauth2/authorize`,
      connected: { status: "active", tokens: 1 },
      disconnected: { revoked: true },
      // The code, and Ada's revoke.
      secretSentTo: [
        `${salesforceLogin}/services/oauth2/token`,
        `${salesforceLogin}/services/oauth2/revoke`,
      ],
      registrations: [],
    });
  });
});

describe("Linear's list_issues, called as a chat's model calls it", () => {
  it("answers with no filter, by a team its first answer named, and its largest page", async () => {
    const list = await listing();
    const [first] = linearItself.workspace.teams;
    if (first === undefined) {
      throw new Error("Expected the fake's seeded team");
    }
    linearItself.workspace.teams.push({
      id: crypto.randomUUID(),
      key: "OPS",
      name: "Operations",
    });
    addIssues(260, "Steps to reproduce, and what was expected.");
    const all = issuesOf(await list({}));
    const team = all.issues[0]?.team ?? "";
    const byTeam = issuesOf(await list({ team }));
    const others = issuesOf(await list({ team: "Operations" }));
    const largest = issuesOf(await list({ limit: 250 }));
    expect({
      firstPage: all.issues.length,
      team: team === first.name,
      byTeam: byTeam.issues.every((issue) => issue.team === team),
      others: others.issues.length,
      largest: largest.issues.length,
      more: largest.hasNextPage,
    }).toStrictEqual({
      firstPage: 50,
      team: true,
      byTeam: true,
      others: 0,
      largest: 250,
      more: true,
    });
  });

  it("hands back Linear's refusal of what it doesn't take, in Linear's words", async () => {
    const list = await listing();
    expect({
      unknownKey: await refusal(list({ first: 10 })),
      pastItsLargestPage: await refusal(list({ limit: 500 })),
    }).toStrictEqual({
      unknownKey: {
        code: "connect.action_failed",
        said: JSON.stringify('Invalid input: unrecognized key "first"'),
      },
      pastItsLargestPage: {
        code: "connect.action_failed",
        said: JSON.stringify(
          "Invalid input: limit must be an integer from 1 to 250"
        ),
      },
    });
  });

  it("names an answer too large to read, so a call asking for less goes through", async () => {
    const list = await listing();
    // Issues as long as real ones get: a page of them is over what connect reads.
    addIssues(
      260,
      "What happened, steps to reproduce, the logs and the links. ".repeat(80)
    );
    expect({
      whole: await refusal(list({ limit: 250 })),
      fewerFields: await refusal(
        list({ limit: 250, fields: ["id", "title", "status"] })
      ),
    }).toStrictEqual({
      whole: { code: "connect.answer_too_large", said: undefined },
      fewerFields: "ok",
    });
  });
});

describe("a vendor's tool error", () => {
  it("goes on structured as its server gave it, for its code to be read", async () => {
    const list = await listing();
    const { handle } = linearItself;
    const reason = "y".repeat(2000);
    vi.spyOn(linearItself, "handle").mockImplementation(async (request) => {
      const body: unknown = await request
        .clone()
        .json()
        .catch(() => {});
      const call = z
        .object({ id: z.number(), method: z.literal("tools/call") })
        .safeParse(body);
      return call.success
        ? Response.json({
            jsonrpc: "2.0",
            id: call.data.id,
            result: {
              resultType: "complete",
              content: [{ type: "text", text: reason }],
              structuredContent: { error: { code: "invalid", reason } },
              isError: true,
            },
          })
        : await handle(request);
    });
    await expect(refusal(list({}))).resolves.toStrictEqual({
      code: "connect.action_failed",
      said: JSON.stringify({ error: { code: "invalid", reason } }),
    });
  });
});
