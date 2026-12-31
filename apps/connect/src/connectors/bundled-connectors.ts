import {
  connectorManifestSchema,
  isSuite,
  recordlessConnectors,
  shadowingConnectors,
} from "@grasp-os/runtime/connector";
import type { ConnectorManifest, SignIn } from "@grasp-os/runtime/connector";
import { log } from "@grasp-os/shared/log";

import bundled from "#connectors";

// The native connectors of this release, as build.ts bundled them, each
// checked again here: one whose manifest is broken, or that has no code
// to run its own tools, is left out, and none of its tools runs. A tool that doesn't say whom it reaches breaks it: it
// has no class, so nothing could say whether a company allows it. An app's
// connector carries its provider record (runtime/connector's sign-in.ts),
// which is all connect knows of how to sign in to the app.

/** A connector whose code connect runs: its manifest and its bundled module. */
export interface NativeConnector {
  manifest: ConnectorManifest;
  code: string;
  /** Set by the release build alone, never read from a manifest. */
  retainedHash?: string;
}

/** An app's provider record, and the connector that carries out its calls. */
export interface AppRecord {
  provider: string;
  server: string;
  signIn: SignIn;
  /** Its connector's hosts, host templates included. */
  hosts: readonly string[];
}

/**
 * A connector of this release that serves its vendor's own MCP server (its
 * manifest has `mcp`): its manifest alone. Its calls go to the vendor's
 * server (mcp/mcp-connectors.ts), so build.ts ships none of its code.
 */
interface VendorConnector {
  manifest: ConnectorManifest;
  code?: never;
}

/** The release's connectors by name. */
const connectors = new Map<string, NativeConnector | VendorConnector>();
for (const { manifest, code, retainedHash } of bundled) {
  const parsed = connectorManifestSchema.safeParse(manifest);
  if (!parsed.success) {
    log.error("connectors.invalid_manifest", {});
  } else if (parsed.data.mcp !== undefined) {
    connectors.set(parsed.data.name, { manifest: parsed.data });
  } else if (code === undefined) {
    log.error("connectors.without_code", { connector: parsed.data.name });
  } else {
    connectors.set(parsed.data.name, {
      manifest: parsed.data,
      code,
      ...(retainedHash === undefined ? {} : { retainedHash }),
    });
  }
}

// What build.ts refuses of a release as a whole, held again here in case
// one got through: a connector serving an MCP server under another's
// provider, whose connections would be taken for that provider's, and one
// without a record that no suite's record signs in for. Each is left out.
const loaded = [...connectors.values()].map(({ manifest }) => manifest);
for (const name of shadowingConnectors(loaded)) {
  connectors.delete(name);
  log.error("connectors.shadowing", { connector: name });
}
for (const name of recordlessConnectors(loaded)) {
  connectors.delete(name);
  log.error("connectors.recordless", { connector: name });
}

/**
 * The apps' records by provider. Two connectors each with a record for one
 * app would leave it unclear whose record signs in and whose code gets the
 * token: no record does (build.ts refuses such a release; this is in case
 * one got through). Test fixtures also exercise callers that run on
 * a suite connection. Only the suite owns its sign-in record.
 */
const apps = new Map<string, AppRecord>();
const claims = Map.groupBy(
  [...connectors.values()].flatMap(({ manifest }) =>
    manifest.signIn === undefined ? [] : [manifest]
  ),
  ({ provider }) => provider
);
for (const [provider, claimed] of claims) {
  const [manifest] = claimed;
  if (claimed.length === 1 && manifest?.signIn !== undefined) {
    apps.set(provider, {
      provider,
      server: manifest.name,
      signIn: manifest.signIn,
      hosts: manifest.hosts,
    });
  } else {
    log.error("connectors.duplicate_app", { provider });
  }
}

/**
 * The connector named `name` in this release whose code connect runs, if
 * there is one: none that serves its vendor's own MCP server, which is its
 * manifest alone (`releaseManifest`).
 */
export const nativeConnector = (name: string): NativeConnector | undefined => {
  const connector = connectors.get(name);
  return connector?.code === undefined ? undefined : connector;
};

/** The manifest of the connector named `name` in this release, if there is one. */
export const releaseManifest = (name: string): ConnectorManifest | undefined =>
  connectors.get(name)?.manifest;

/** The manifest of every connector of this release. */
export const releaseManifests = (): readonly ConnectorManifest[] =>
  [...connectors.values()].map(({ manifest }) => manifest);

/** The record of the app `provider`, if this release has its connector. */
export const appRecord = (provider: string): AppRecord | undefined =>
  apps.get(provider);

/** Every app's record of this release. */
export const appRecords = (): readonly AppRecord[] => [...apps.values()];

/**
 * The record of `provider` if it is one of this release's suites: an app
 * whose connector pins its sign-in to the organization's own tenant
 * (runtime/connector's `isSuite`).
 */
export const suiteRecord = (provider: string): AppRecord | undefined => {
  const record = apps.get(provider);
  return record !== undefined && isSuite(record) ? record : undefined;
};

/** The records of this release's suites. */
export const suiteRecords = (): readonly AppRecord[] =>
  appRecords().filter((record) => isSuite(record));

/**
 * Whether an app signs in with what an admin or a person types: an API
 * key, or fields.
 */
export const signsInTyped = (
  signIn: AppRecord["signIn"]
): signIn is Extract<
  AppRecord["signIn"],
  { kind: "login" | "api_key" | "fields" }
> => signIn.kind !== "oauth2";

/**
 * Whether the catalog lists `record`, an app that isn't a suite: one that
 * signs in with what is typed (`signsInTyped`), and a host for each of
 * its connector's host templates, if it has any. An app that signs in
 * with OAuth and is no suite has no flow here to connect it.
 */
const listsTyped = ({ signIn }: AppRecord): boolean => signsInTyped(signIn);

/**
 * The apps the catalog lists, as native entries: this release's suites,
 * then its apps that sign in with what is typed (`listsTyped`).
 */
export const listedRecords = (): readonly AppRecord[] => [
  ...suiteRecords(),
  ...appRecords().filter(listsTyped),
];

/** The record of `provider` if the catalog lists it (`listedRecords`). */
export const listedRecord = (provider: string): AppRecord | undefined => {
  const record = apps.get(provider);
  return record !== undefined && (isSuite(record) || listsTyped(record))
    ? record
    : undefined;
};
