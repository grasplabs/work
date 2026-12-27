import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  droppedEventsMetaKey,
  mcpProtocolVersion,
} from "@grasp-os/runtime/connector";
import { fixturesSchema } from "@grasp-os/runtime/connector/fixtures";
import type { Fixtures } from "@grasp-os/runtime/connector/fixtures";
import type { TestProject } from "vite-plus/test/node";
import { z } from "zod";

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
 * builds them, the sample connector the tests call through, three apps
 * that sign in with their own records (OAuth 2.0, an API key, and OAuth
 * 2.0 pinned to a tenant as a suite's, `sample-tenant`), a built-in
 * serving its vendor's MCP server with a key (`sample-tracker`), three on
 * a host of each client's own (`sample-host`, a whole host given with the
 * key, `sample-books`, the company's name under the vendor's, given with
 * the key, and `sample-company`, named by the token response), one
 * generated from a spec that says little (`sample-hire`: several fields
 * sent in headers, at the company's name under the vendor's domain), one
 * whose lists are read by an offset its spec documents once
 * (`sample-tally`), `sample-unreached`
 * (`withUnreachedTool`), an app that declares events (`sample-deals`),
 * `sample-relay` (`withRelayConnector`), the same app's connector run on
 * Microsoft's connections (`sample-suite-deals`, `withSuiteDeals`), one
 * whose syncs say how their places are found (`sample-places`), and
 * Pipedrive, generated from its OpenAPI spec, with a sync of its deals.
 */
export const testConnectorsFile = path.join(
  import.meta.dirname,
  "../dist/test/connectors.js"
);

/** A built manifest's declared events and syncs, as far as these read them. */
const eventsSchema = z.record(
  z.string(),
  z.looseObject({ record: z.string().optional() })
);

const builtSchema = z.array(
  z.object({
    manifest: z.looseObject({
      name: z.string(),
      actions: z.record(z.string(), z.record(z.string(), z.unknown())),
    }),
    code: z.string().optional(),
    retainedHash: z.string().optional(),
  })
);

/** The first line holds the connectors. Preserve the platform runner unchanged. */
const editableBundle = (file: string) => {
  const source = readFileSync(file, "utf-8");
  const end = source.indexOf(";\n");
  const built = builtSchema.parse(
    JSON.parse(source.slice("export default ".length, end))
  );
  return {
    built,
    save: () => {
      writeFileSync(
        file,
        `export default ${JSON.stringify(built)}${source.slice(end)}`
      );
    },
  };
};

/**
 * These two probes deliberately violate the release naming rules. The
 * sample also tries importing Worker APIs that the SDK compiler refuses.
 * Bundle them only here, then read their manifests in the usual isolate.
 */
const withProbes = async (file: string): Promise<void> => {
  const { isolateEntry } = await import("@grasp-os/compiler/connector");
  const { readBundle, bundleIsolate } = await import("../build.ts");
  const { callTimeoutMs } = await import("../src/mcp/mcp.ts");
  const { built, save } = editableBundle(file);
  const probe = async (name: string) => {
    const entry = path.join(
      import.meta.dirname,
      "fixtures",
      `${name}-connector.ts`
    );
    const id = "\0probe";
    const chunk = await bundleIsolate(id, [
      {
        name: "test-connector",
        resolveId: (source) => (source === id ? id : null),
        load: (source) => (source === id ? isolateEntry(entry) : null),
      },
    ]);
    const { manifest, code } = await readBundle(
      entry,
      chunk.code,
      callTimeoutMs
    );
    if (name === "sample") {
      // The sample runs against the team's existing Microsoft connection.
      const { signIn: _signIn, ...suite } = manifest;
      return { manifest: { ...suite, provider: "microsoft" }, code };
    }
    return { manifest, code };
  };
  built.push(...(await Promise.all(["sample", "sample-oauth"].map(probe))));
  save();
};

/**
 * Adds a copy of the sample connector named `sample-unreached`, whose
 * `items.list` doesn't say whom it reaches: what a connector made before
 * tools had a reach would ship. The build refuses to make one, so it is
 * written in after it, for the tests to show connect refuses it too.
 */
const withUnreachedTool = (file: string): void => {
  const { built, save } = editableBundle(file);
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
  save();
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
  const { built, save } = editableBundle(file);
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
  save();
};

/**
 * Adds `sample-suite-deals`: the `sample-deals` app's connector, with no
 * sign-in of its own, run on Microsoft's connections as the sample
 * connectors are, so a poll of it carries a grant whose rights are asked
 * for by class. For the tests of a poll the vendor refuses, which marks
 * the connection only where its grant lacks the rights of the poll's
 * class (test/refused-polls.test.ts).
 */
const withSuiteDeals = (file: string): void => {
  const { built, save } = editableBundle(file);
  const deals = built.find(({ manifest }) => manifest.name === "sample-deals");
  if (deals === undefined) {
    throw new Error("The sample-deals connector wasn't built");
  }
  // It signs in as the suite does, through Microsoft's connections: not
  // with the key the sample CRM takes. Nor does it carry the CRM's Brain
  // items, which only a connector that names its own account among their
  // readers may (`ownReader`).
  const { signIn: _ownSignIn, events, ...manifest } = deals.manifest;
  built.push({
    manifest: {
      ...manifest,
      events: Object.fromEntries(
        Object.entries(eventsSchema.parse(events)).filter(
          ([, { record }]) => record !== "brainItem"
        )
      ),
      name: "sample-suite-deals",
      provider: "microsoft",
      title: "Sample suite deals",
    },
    code: deals.code,
  });
  save();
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
  const { connectorManifests, fixturesFileOf } = await import("../build.ts");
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
  const { connectorBuilder } =
    await import("@grasp-os/compiler/build-connectors");
  const { mcpConnectorEntry, mcpConnectorSource } =
    await import("@grasp-os/compiler/connector-source");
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
  const { connectorBuilder } =
    await import("@grasp-os/compiler/build-connectors");
  const { mcpConnectorEntry } =
    await import("@grasp-os/compiler/connector-source");
  const { id, title } = clientConnectorPlaceholders;
  const host = clientConnectorHost;
  const source = `import { auth, defineConnector, tool, v } from "@grasp-os/sdk/connector";

const Items = v.object({ items: v.array(v.object({ id: v.string() })) });

export default defineConnector({
  id: ${JSON.stringify(id)},
  name: ${JSON.stringify(title)},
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
      handler: async ({ api }, _args) =>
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
  const { connectorBuilder } =
    await import("@grasp-os/compiler/build-connectors");
  const { mcpConnectorEntry } =
    await import("@grasp-os/compiler/connector-source");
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

/** What a live recording run records, as the build below writes it for the setup. */
const recordingFile = path.join(
  import.meta.dirname,
  "../dist/test/recording.json"
);

/**
 * Builds the test connectors and what the tests add to them, and writes
 * what a live recording run records (`recordingFile`). What builds them
 * is imported here, in the build's own process alone.
 */
const buildTestConnectors = async (): Promise<void> => {
  const { buildConnectors, connectorEntries } = await import("../build.ts");
  const recorded =
    recording === undefined ? null : await recordingOf(recording);
  const entries = [
    ...connectorEntries(),
    path.join(import.meta.dirname, "fixtures/sample-key/connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-erp-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-tenant-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-mcp-key-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-mcp-client-connector.ts"),
    path.join(
      import.meta.dirname,
      "fixtures/sample-mcp-client-pinned-connector.ts"
    ),
    path.join(import.meta.dirname, "fixtures/sample-mcp-grasp-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-mcp-settings-connector.ts"),
    path.join(
      import.meta.dirname,
      "fixtures/sample-mcp-settings-key-connector.ts"
    ),
    path.join(import.meta.dirname, "fixtures/sample-mcp-scopes-connector.ts"),
    path.join(
      import.meta.dirname,
      "fixtures/sample-mcp-scopes-client-connector.ts"
    ),
    path.join(
      import.meta.dirname,
      "fixtures/sample-mcp-scopes-grasp-connector.ts"
    ),
    path.join(
      import.meta.dirname,
      "fixtures/sample-mcp-grasp-unrevoked-connector.ts"
    ),
    path.join(import.meta.dirname, "fixtures/sample-mcp-paid-connector.ts"),
    path.join(
      import.meta.dirname,
      "fixtures/sample-mcp-paid-except-connector.ts"
    ),
    path.join(import.meta.dirname, "fixtures/sample-paid-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-host-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-books-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-hire/connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-tally/connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-company-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-login-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-login-host-connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-cookie-connector.ts"),
    path.join(
      import.meta.dirname,
      "fixtures/sample-cookie-expiry-connector.ts"
    ),
    path.join(import.meta.dirname, "fixtures/sample-deals/connector.ts"),
    path.join(import.meta.dirname, "fixtures/sample-places-connector.ts"),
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
  await withProbes(testConnectorsFile);
  withUnreachedTool(testConnectorsFile);
  withRelayConnector(testConnectorsFile);
  withSuiteDeals(testConnectorsFile);
  await writeUrlConnector();
  await writeClientConnector();
  await writeClientProbeConnector();
  writeFileSync(recordingFile, JSON.stringify(recorded));
};

// The build, in a Node process of its own (`setup` below).
if (import.meta.main) {
  await buildTestConnectors();
}

const recordingSchema = z
  .object({ name: z.string(), file: z.string(), plan: fixturesSchema })
  .nullable();

/** How long the test connectors' build may take, at most. */
const buildMs = 120_000;

/**
 * What of this process's environment the build gets: what Node and
 * workerd need, and what names a live recording run. Never the vendor
 * account's credentials a recording run holds, which the build never
 * reads (`recordingOf`).
 */
const buildEnv = (): NodeJS.ProcessEnv => {
  const kept = new Set([
    "PATH",
    "HOME",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SystemRoot",
    "RECORD_CONNECTOR",
    "RECORD_MADE_UP_DATA",
  ]);
  // SAFETY: only the names above and Node's and Miniflare's own. The keys
  // the type requires are the Worker's (worker-configuration.d.ts), which
  // no Node script reads.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        kept.has(name) ||
        name.startsWith("NODE_") ||
        name.startsWith("MINIFLARE_")
    )
  ) as NodeJS.ProcessEnv;
};

/**
 * Builds the connectors in a Node process of its own, then hands the tests
 * what a live recording run records. Not in this one: the setup runs under
 * the test runner's module resolution, which for a Workers project
 * resolves a package as a browser would (the Cloudflare plugin's
 * conditions), and esbuild-wasm's browser build can't build in Node.
 */
const setup = async (project: TestProject): Promise<void> => {
  const build = spawn(process.execPath, [import.meta.filename], {
    env: buildEnv(),
    stdio: "inherit",
  });
  // Killed outright past the limit, whatever it then exits with. Only the
  // build itself: a bundler or workerd it started may outlive it on a
  // developer's machine (CI's runner is thrown away after the run).
  let tooLong = false;
  const limit = setTimeout(() => {
    tooLong = true;
    build.kill("SIGKILL");
  }, buildMs);
  const built = Promise.withResolvers<null>();
  build.on("error", built.reject);
  build.on("close", (code, signal) => {
    clearTimeout(limit);
    if (tooLong) {
      built.reject(
        new Error(
          `The test connectors' build took longer than ${String(buildMs / 1000)} s`
        )
      );
      return;
    }
    if (code === 0) {
      built.resolve(null);
      return;
    }
    built.reject(
      new Error(
        `The test connectors' build ${signal === null ? `exited with ${String(code)}` : `got ${signal}`}`
      )
    );
  });
  await built.promise;
  let recorded: Recording | null;
  try {
    recorded = recordingSchema.parse(
      JSON.parse(readFileSync(recordingFile, "utf-8"))
    );
  } finally {
    rmSync(recordingFile, { force: true });
  }
  project.provide("recording", recorded);
};

export default setup;
