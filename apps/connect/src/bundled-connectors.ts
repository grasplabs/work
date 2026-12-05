import {
  connectorManifestSchema,
  hostTemplateOf,
  isSuite,
  recordlessConnectors,
  shadowingConnectors,
} from "@grasp-os/runtime/connector";
import type { ConnectorManifest, SignIn } from "@grasp-os/runtime/connector";
import { log } from "@grasp-os/shared/log";

import bundled from "#connectors";

// The native connectors of this release, as build.ts bundled them, each
// checked again here: one whose manifest is broken is left out, and none
// of its tools runs. A tool that doesn't say whom it reaches breaks it: it
// has no class, so nothing could say whether a company allows it. An app's
// connector carries its provider record (runtime/connector's sign-in.ts),
// which is all connect knows of how to sign in to the app.

/** A connector of this release: its manifest and its bundled module. */
export interface NativeConnector {
  manifest: ConnectorManifest;
  code: string;
}

/** An app's provider record, and the connector that carries out its calls. */
export interface AppRecord {
  provider: string;
  server: string;
  signIn: SignIn;
  /** Its connector's hosts, host templates included. */
  hosts: readonly string[];
}

/** The release's connectors by name. */
const connectors = new Map<string, NativeConnector>();
for (const { manifest, code } of bundled) {
  const parsed = connectorManifestSchema.safeParse(manifest);
  if (parsed.success) {
    connectors.set(parsed.data.name, { manifest: parsed.data, code });
  } else {
    log.error("connectors.invalid_manifest", {});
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
 * one got through). A connector written with the old kit has no record:
 * it runs on its suite's connections, where one names it as their server
 * (connect's sample connectors), until GRA-2329 removes the kit.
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

/** The connector named `name` in this release, if there is one. */
export const nativeConnector = (name: string): NativeConnector | undefined =>
  connectors.get(name);

/** Every connector of this release. */
export const nativeConnectors = (): readonly NativeConnector[] => [
  ...connectors.values(),
];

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
 * Whether the catalog lists `record`, an app that isn't a suite: one that
 * signs in with a login (`auth.login`), which an admin connects with its
 * fields. One whose connector names a host template is left out, as an
 * app that signs in with an API key is: the connect form asks for no
 * template's host yet, so connecting it would always be refused. This
 * condition goes once the form asks for hosts.
 */
const listsLogin = ({ signIn, hosts }: AppRecord): boolean =>
  signIn.kind === "login" &&
  hosts.every((host) => hostTemplateOf(host) === undefined);

/**
 * The apps the catalog lists, as native entries: this release's suites,
 * then its apps that sign in with a login (`listsLogin`).
 */
export const listedRecords = (): readonly AppRecord[] => [
  ...suiteRecords(),
  ...appRecords().filter(listsLogin),
];

/** The record of `provider` if the catalog lists it (`listedRecords`). */
export const listedRecord = (provider: string): AppRecord | undefined => {
  const record = apps.get(provider);
  return record !== undefined && (isSuite(record) || listsLogin(record))
    ? record
    : undefined;
};
