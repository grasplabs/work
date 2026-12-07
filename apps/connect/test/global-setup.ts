import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { connectorBuilder } from "@grasp-os/compiler/build-connectors";
import {
  mcpConnectorEntry,
  mcpConnectorSource,
} from "@grasp-os/compiler/connector-source";
import {
  droppedEventsMetaKey,
  fixturesSchema,
  mcpProtocolVersion,
} from "@grasp-os/runtime/connector";
import type { Fixtures } from "@grasp-os/runtime/connector";
import type { TestProject } from "vite-plus/test/node";
import { z } from "zod";

import {
  buildConnectors,
  connectorEntries,
  connectorManifests,
  fixturesFileOf,
} from "../build.ts";
import {
  clientConnectorHost,
  clientConnectorPlaceholders,
} from "./client-connector-placeholders.ts";
import { sampleDealsHost } from "./fixtures/sample-deals/app.ts";
import { urlConnectorPlaceholders } from "./url-connector-placeholders.ts";

/**
 * The connector a live recording run records (fixtures.live.test.ts):
 * its entry, from the repo root, as `RECORD_CONNECTOR` names it.
 */
const recording =
  process.env.RECORD_CONNECTOR === undefined ||
  process.env.RECORD_CONNECTOR === ""
    ? undefined
    : path.resolve(
        import.meta.dirname,
        "../../..",
        process.env.RECORD_CONNECTOR
      );

/** What a live recording run records, as the tests `inject` it. */
export interface Recording {
  /** The connector's name. */
  name: string;
  /** Its fixtures file, which the run writes. */
  file: string;
  /** The cases it records, and the fields it holds personal. */
  plan: Fixtures;
}

declare module "vite-plus/test" {
  interface ProvidedContext {
    recording: Recording | null;
  }
}

/**
 * Connect's connectors as its tests load them: the release's, as build.ts
 * builds them, the sample connector the tests call through, one that
 * syncs (`sample-sync`), three apps
 * that sign in with their own records (OAuth 2.0, an API key, and OAuth
 * 2.0 pinned to a tenant as a suite's, `sample-tenant`), a built-in
 * serving its vendor's MCP server with a key (`sample-tracker`), two on a
 * host of each client's own (`sample-host`, given with the key, and
 * `sample-company`, named by the token response), one named
 * `composio`, whose contracts must never be served, `sample-unreached`
 * (`withUnreachedTool`), an app that declares events (`sample-deals`),
 * `sample-relay` (`withRelayConnector`), and Pipedrive, generated from its
 * OpenAPI spec, with a sync of its deals.
 */
export const testConnectorsFile = path.join(
  import.meta.dirname,
  "../dist/test/connectors.js"
);

const builtSchema = z.array(
  z.object({
    manifest: z.looseObject({
      name: z.string(),
      actions: z.record(z.string(), z.record(z.string(), z.unknown())),
    }),
    code: z.string(),
  })
);

/**
 * Adds a copy of the sample connector named `sample-unreached`, whose
 * `items.list` doesn't say whom it reaches: what a connector made before
 * tools had a reach would ship. The build refuses to make one, so it is
 * written in after it, for the tests to show connect refuses it too.
 */
const withUnreachedTool = (file: string): void => {
  const source = readFileSync(file, "utf-8");
  const built = builtSchema.parse(
    JSON.parse(source.slice("export default ".length, source.lastIndexOf(";")))
  );
  const sample = built.find(({ manifest }) => manifest.name === "sample");
  const listed = sample?.manifest.actions["items.list"];
  if (sample === undefined || listed === undefined) {
    throw new Error("The sample connector's items.list wasn't built");
  }
  const { reach: _reach, ...unreached } = listed;
  built.push({
    manifest: {
      ...sample.manifest,
      name: "sample-unreached",
      actions: { ...sample.manifest.actions, "items.list": unreached },
    },
    code: sample.code,
  });
  writeFileSync(file, `export default ${JSON.stringify(built)};\n`);
};

/**
 * Connector code that answers a poll of an event with whatever its vendor
 * says, unchecked: it asks the vendor through the event's read action's
 * route (the deals, or a pipeline's deals if the poll names one), with
 * the poll's params in the query, and answers the vendor's JSON as the
 * poll's JSON-RPC answer. From a cursor `probe:<url>` it sends a GET to
 * the URL instead, and answers `status:<status>` as its next cursor. What
 * connect makes of an answer no connector built on the SDK could give,
 * and how far the egress lets a poll reach.
 */
const relayCode = `const answer = (id, body) => Response.json({ jsonrpc: "2.0", id, ...body });
export default {
  async fetch(request) {
    const message = await request.json();
    if (message.id === undefined) {
      return new Response(null, { status: 202 });
    }
    if (message.method === "initialize") {
      return answer(message.id, {
        result: {
          protocolVersion: ${JSON.stringify(mcpProtocolVersion)},
          capabilities: {},
          serverInfo: { name: "sample-relay", version: "1.0.0" },
        },
      });
    }
    const params = message.params ?? {};
    const cursor = typeof params.cursor === "string" ? params.cursor : "";
    if (cursor.startsWith("probe:")) {
      const probed = await fetch(cursor.slice("probe:".length));
      await probed.body?.cancel();
      return answer(message.id, {
        result: {
          resultType: "complete",
          events: [],
          cursor: "status:" + probed.status,
          hasMore: false,
          truncated: false,
          _meta: { ${JSON.stringify(droppedEventsMetaKey)}: 0 },
        },
      });
    }
    const pipeline = params.arguments?.pipeline;
    const path =
      pipeline === undefined
        ? "/api/v2/deals"
        : "/api/v2/pipelines/" + encodeURIComponent(pipeline) + "/deals";
    const asked = await fetch(
      "https://${sampleDealsHost}" + path + "?poll=" + encodeURIComponent(JSON.stringify(params))
    );
    return answer(message.id, await asked.json());
  },
};
`;

/**
 * Adds `sample-relay`: the `sample-deals` app's manifest, as an app of its
 * own, run by `relayCode`, which no build would make. Written in after the
 * build, as `withUnreachedTool` writes its connector, for the tests to
 * show what connect refuses of a poll's answer whatever its isolate says.
 */
const withRelayConnector = (file: string): void => {
  const source = readFileSync(file, "utf-8");
  const built = builtSchema.parse(
    JSON.parse(source.slice("export default ".length, source.lastIndexOf(";")))
  );
  const deals = built.find(({ manifest }) => manifest.name === "sample-deals");
  if (deals === undefined) {
    throw new Error("The sample-deals connector wasn't built");
  }
  built.push({
    manifest: {
      ...deals.manifest,
      name: "sample-relay",
      provider: "sample-relay",
      title: "Sample relay",
    },
    code: relayCode,
  });
  writeFileSync(file, `export default ${JSON.stringify(built)};\n`);
};

/**
 * The connector `recording` names, for a live run to record: its name, and
 * the cases its fixtures file lists, which must be written first.
 */
const recordingOf = async (entry: string): Promise<Recording> => {
  // The guard that matters most is one no code can check: the account
  // recorded from is Grasp's own and holds only made-up data.
  if (process.env.RECORD_MADE_UP_DATA !== "yes") {
    throw new Error(
      "Record only from an account Grasp owns that holds made-up data, and say so with RECORD_MADE_UP_DATA=yes"
    );
  }
  const file = fixturesFileOf(entry);
  if (!existsSync(file)) {
    throw new Error(`Write the cases to record in ${file} first`);
  }
  // Read as the build reads it, in an isolate that reaches nothing: this
  // run's environment holds the vendor account's credentials.
  const [manifest] = await connectorManifests([entry]);
  if (manifest === undefined) {
    throw new Error(`${entry} has no manifest`);
  }
  return {
    name: manifest.name,
    file,
    plan: fixturesSchema.parse(JSON.parse(readFileSync(file, "utf-8"))),
  };
};

/**
 * A connector made from a URL as core builds it, its fields placeholders
 * (url-connector-placeholders.ts): what the tests add in core's place,
 * each field put in as the compiler puts in a string (`generatedConnector`
 * in mcp-connectors-harness.ts). Built once, with the `connector` target.
 */
export const testUrlConnectorFile = path.join(
  import.meta.dirname,
  "../dist/test/url-connector.js"
);

const writeUrlConnector = async (): Promise<void> => {
  const { name, title, url, registration } = urlConnectorPlaceholders;
  const source = mcpConnectorSource({
    name,
    title,
    mcp: { url, registration },
  });
  const built = await (
    await connectorBuilder()
  )({
    entry: mcpConnectorEntry,
    read: (file) => (file === mcpConnectorEntry ? source : undefined),
  });
  if (!built.ok) {
    throw new Error(built.refusals.join("\n"));
  }
  for (const placeholder of [name, title, url, registration]) {
    if (built.code.split(JSON.stringify(placeholder)).length !== 2) {
      throw new Error(
        `${placeholder} isn't in the built code once, as written`
      );
    }
  }
  writeFileSync(
    testUrlConnectorFile,
    `export default ${JSON.stringify(built.code)};\n`
  );
};

/**
 * A connector a client built in Grasp, as core builds it from its draft,
 * its ID and title placeholders (client-connector-placeholders.ts), each
 * replaced by what a test proposes. Signs in with an API key and reads
 * one list: what v1 lets a client's connector be. Built once, with the
 * `connector` target.
 */
export const testClientConnectorFile = path.join(
  import.meta.dirname,
  "../dist/test/client-connector.js"
);

const writeClientConnector = async (): Promise<void> => {
  const { id, title } = clientConnectorPlaceholders;
  const host = clientConnectorHost;
  const source = `import { auth, defineConnector, tool, v } from "@grasp-os/sdk/connector";

const Items = v.object({ items: v.array(v.object({ id: v.string() })) });

export default defineConnector({
  name: ${JSON.stringify(id)},
  title: ${JSON.stringify(title)},
  hosts: [${JSON.stringify(host)}],
  auth: auth.apiKey({
    hosts: [${JSON.stringify(host)}],
    header: "x-api-key",
    account: { url: "https://${host}/me", id: "/id" },
  }),
  tools: {
    "items.list": tool({
      description: "Lists the items",
      readOnly: true,
      reach: "own",
      routes: ["GET ${host}/items"],
      args: {},
      returns: Items,
      handler: async (_args, api) =>
        await api.get("${host}/items", { returns: Items }),
    }),
  },
});
`;
  const built = await (
    await connectorBuilder()
  )({
    entry: mcpConnectorEntry,
    read: (file) => (file === mcpConnectorEntry ? source : undefined),
  });
  if (!built.ok) {
    throw new Error(built.refusals.join("\n"));
  }
  for (const placeholder of [id, title]) {
    if (built.code.split(JSON.stringify(placeholder)).length !== 2) {
      throw new Error(
        `${placeholder} isn't in the built code once, as written`
      );
    }
  }
  writeFileSync(
    testClientConnectorFile,
    `export default ${JSON.stringify(built.code)};\n`
  );
};

/**
 * A connector a client built in Grasp with `probe.*` tools
 * (fixtures/client-probe/connector.ts), as core builds it from its draft,
 * its ID and title placeholders each replaced by what a test proposes
 * (client-connector-runs.test.ts `probeCode`).
 */
export const testClientProbeConnectorFile = path.join(
  import.meta.dirname,
  "../dist/test/client-probe-connector.js"
);

const writeClientProbeConnector = async (): Promise<void> => {
  const source = readFileSync(
    path.join(import.meta.dirname, "fixtures/client-probe/connector.ts"),
    "utf-8"
  );
  const built = await (
    await connectorBuilder()
  )({
    entry: mcpConnectorEntry,
    read: (file) => (file === mcpConnectorEntry ? source : undefined),
  });
  if (!built.ok) {
    throw new Error(built.refusals.join("\n"));
  }
  const { id, title } = clientConnectorPlaceholders;
  for (const placeholder of [id, title]) {
    if (built.code.split(JSON.stringify(placeholder)).length !== 2) {
      throw new Error(
        `${placeholder} isn't in the built probe connector once, as written`
      );
    }
  }
  writeFileSync(
    testClientProbeConnectorFile,
    `export default ${JSON.stringify(built.code)};\n`
  );
};

const setup = async (project: TestProject): Promise<void> => {
  project.provide(
    "recording",
    recording === undefined ? null : await recordingOf(recording)
  );
  const entries = [
    ...connectorEntries(),
    path.join(import.meta.dirname, "fixtures/sample-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-sync-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-oauth-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-key/connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-erp-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-tenant-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-mcp-key-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-host-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-company-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-login-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-login-host-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-cookie-connector.ts"),
    path.join(
      import.meta.dirname,
      "fixtures/sample-cookie-expiry-connector.ts"
    ),
    path.join(import.meta.dirname, "fixtures/composio-named-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-deals/connector.ts"),
    path.join(import.meta.dirname, "fixtures/pipedrive/connector.ts"),
  ];
  await buildConnectors(
    recording === undefined || entries.includes(recording)
      ? entries
      : [...entries, recording],
    testConnectorsFile,
    // Its cases are being recorded: they can't replay yet.
    { recording }
  );
  withUnreachedTool(testConnectorsFile);
  withRelayConnector(testConnectorsFile);
  await writeUrlConnector();
  await writeClientConnector();
  await writeClientProbeConnector();
};

export default setup;
