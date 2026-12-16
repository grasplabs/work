/**
 * Bundles the connect Worker the way its deploy does, so core's tests call
 * the real one over the CONNECT service binding.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

import type { ConnectorManifest } from "@grasp-os/runtime/connector";

import { buildConnectors, connectorEntries } from "../../connect/build.ts";
import { runNode } from "./run-node.ts";
import { testRun } from "./test-run.ts";

const connect = path.join(import.meta.dirname, "../../connect");
const wrangler = path.join(connect, "node_modules/wrangler/bin/wrangler.js");

/**
 * Where core's global setup writes the bundle for its tests, a directory
 * as Wrangler writes it: in the run's own directory, so another run can't
 * rewrite it while this one's config reads it.
 */
export const connectBundle = path.join(testRun, "connect");

/**
 * The native connectors core's tests bundle: the release's, and eight of
 * connect's sample connectors (its test/fixtures): the one that syncs,
 * whose items name what they are part of, as a mailbox's attachments do
 * (brain-sync.test.ts); an app that signs in with an API key, written on
 * `@grasp-os/sdk/connector`, which an App calls
 * (resource-connectors-sdk.test.ts); Pipedrive, generated from its
 * OpenAPI spec, which an App calls too (resource-connectors-openapi.test.ts);
 * a CRM that declares events, which workflows' triggers start on
 * (declared-event-triggers.test.ts); two apps that sign in with a login,
 * one of them on a host set per connection (login-apps.test.ts); an
 * app that signs in with an API key on a host set per connection
 * (server-address-apps.test.ts); one serving its vendor's MCP server
 * that signs in with Grasp's own app there (connections.test.ts); and one
 * serving its vendor's whose every tool costs money
 * (agent-connections.test.ts).
 */
export const testConnectorEntries = (): string[] => [
  ...connectorEntries(),
  path.join(connect, "test/fixtures/sample-sync-connector.ts"),
  path.join(connect, "test/fixtures/sample-key/connector.ts"),
  path.join(connect, "test/fixtures/pipedrive/connector.ts"),
  path.join(connect, "test/fixtures/sample-deals/connector.ts"),
  path.join(connect, "test/fixtures/sample-login-connector.ts"),
  path.join(connect, "test/fixtures/sample-login-host-connector.ts"),
  path.join(connect, "test/fixtures/sample-host-connector.ts"),
  path.join(connect, "test/fixtures/sample-mcp-paid-connector.ts"),
  path.join(connect, "test/fixtures/sample-mcp-grasp-connector.ts"),
];

/**
 * Builds the native connectors core's tests bundle (`testConnectorEntries`)
 * into `out`, for `bundleConnect`, never over connect's own build output,
 * and returns their manifests: the test kit's catalog is made of them, so
 * each connector is built and read once.
 */
export const buildTestConnectors = async (
  out: string
): Promise<ConnectorManifest[]> =>
  await buildConnectors(testConnectorEntries(), out);

/**
 * Bundles the connect Worker into `out`, with the `connectors`
 * `buildTestConnectors` built: its index.js and the modules Wrangler
 * writes beside it (its Durable Objects' migrations, as text), as its
 * release does. Not the README Wrangler writes there, which says when it
 * was written: the bundle is the same bytes each time it is built.
 */
export const bundleConnect = async (
  out: string,
  connectors: string
): Promise<void> => {
  rmSync(out, { recursive: true, force: true });
  // Its output is only shown if bundling fails, in the error. Not
  // blocking: the builder builds the App compiler meanwhile
  // (scripts/build-core-test-prebuilt.ts).
  await runNode(
    [
      wrangler,
      "deploy",
      "--dry-run",
      "--outdir",
      out,
      "--alias",
      `#connectors:${connectors}`,
    ],
    { cwd: connect, output: "quiet" }
  );
  // The launcher reports its CLI dying of a signal as success.
  if (!existsSync(path.join(out, "index.js"))) {
    throw new Error(
      "Wrangler exited without writing connect's bundle. Its launcher reports a CLI killed by a signal as success, so check for a crash."
    );
  }
  rmSync(path.join(out, "README.md"), { force: true });
};

/** What Wrangler's dry run writes beside the modules, none of them. */
const notModules = (file: string): boolean => file.endsWith(".map");

/**
 * Connect's bundle in `dir` as Miniflare's modules, index.js first: given
 * only its main module, connect fails to start on the first module it
 * imports. A file of another kind fails here, as the release's collecting
 * does (scripts/release/hash-lib.ts): a new kind needs a decision.
 */
export const connectModules = (
  dir: string
): { type: "ESModule" | "Text"; path: string; contents: string }[] => {
  const files = readdirSync(dir).filter((file) => !notModules(file));
  const others = files.filter((file) => file !== "index.js");
  const unknown = others.filter((file) => !file.endsWith(".sql"));
  if (unknown.length > 0) {
    throw new Error(
      `Unrecognised module in connect's bundle: ${unknown.join(", ")}`
    );
  }
  return [
    { type: "ESModule" as const, file: "index.js" },
    ...others.map((file) => ({ type: "Text" as const, file })),
  ].map(({ type, file }) => ({
    type,
    path: path.join(dir, file),
    contents: readFileSync(path.join(dir, file), "utf-8"),
  }));
};
