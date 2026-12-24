import { endpointHost, hostTemplateOf } from "@grasp-os/runtime/connector";
import type { ConnectorManifest } from "@grasp-os/runtime/connector";
import {
  catalogLogoUrl,
  catalogRequestSchema,
  catalogToolsRequestSchema,
  connectErrors,
} from "@grasp-os/shared/connect";
import type {
  Catalog,
  CatalogEntry,
  CatalogTool,
} from "@grasp-os/shared/connect";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  listedRecord,
  listedRecords,
  signsInTyped,
} from "./bundled-connectors.ts";
import type { AppRecord } from "./bundled-connectors.ts";
import { manifestFor } from "./connector-lookup.ts";
import type { ConnectorManifestOf } from "./connector-lookup.ts";
import {
  builtInAt,
  builtIns,
  graspClientOf,
  holdsServer,
  manifestOf,
  networkAddressOf,
  storedManifest,
} from "./connector-providers.ts";
import { isSuggestable } from "./connector-suggestions.ts";
import { connectors, connectorVersions } from "./db/schema.ts";
import { logoDomainOf } from "./logo-domain.ts";
import { appProvider } from "./providers.ts";

// The catalog: what an admin can connect. The native providers come from
// this release (src/providers.ts and their connectors' manifests); the
// connectors served through a vendor's MCP server from the release's
// built-ins and those admins made from a URL. Connect carries out the
// actions of each, and holds its tokens.

/**
 * The connector that carries out the actions of `provider`, an app the
 * catalog lists (`listedRecord`): a suite, or an app that signs in with
 * what is typed.
 */
const listedConnector = async (
  env: Env,
  provider: string
): Promise<ConnectorManifestOf | undefined> => {
  const server = listedRecord(provider)?.server;
  return server === undefined ? undefined : await manifestFor(env, server);
};

/**
 * What a connection reaches, as people know it: a native connection's
 * provider by the name the catalog shows, its connector's title; any
 * other by its provider. By the connection's kind, never the provider
 * alone: a connector named like a native provider isn't shown as its
 * connector.
 */
export const providerName = async (
  env: Env,
  {
    serverKind,
    provider,
  }: {
    serverKind: "native" | "connector";
    provider: string;
  }
): Promise<string> => {
  const connector =
    serverKind === "native" ? await listedConnector(env, provider) : undefined;
  return connector?.manifest.title ?? provider;
};

/**
 * How the catalog shows a connector of the release, as its manifest's
 * `catalog` says: its categories, the products it reaches, its group and
 * the one region whose accounts it takes;
 * none of them, in the default group, where it says nothing.
 */
const shownAs = (
  shown: ConnectorManifest["catalog"]
): Pick<CatalogEntry, "categories" | "products" | "group" | "region"> => ({
  categories: shown?.categories ?? [],
  ...(shown === undefined ? {} : { products: shown.products }),
  group: shown?.group ?? "Other",
  ...(shown?.region === undefined ? {} : { region: shown.region }),
});

/**
 * What connecting a listed app takes, as its record says: a suite signs
 * in with the deployment's own app, which connect holds, at the host of
 * its authorization endpoint; any other signs in with what is typed
 * (`auth` `key`): an API key, or a login's fields (`CatalogEntry.login`),
 * their names, never a value; with a host for each of its connector's
 * host templates (`CatalogEntry.hosts`). Only an admin connects it, for
 * the company, where its provider takes shared connections alone
 * (`appProvider`'s `sharedOnly`).
 */
const signInOf = (
  record: AppRecord
): Pick<
  CatalogEntry,
  "suite" | "auth" | "signInHost" | "login" | "hosts" | "sharedOnly"
> => {
  const { signIn } = record;
  if (signsInTyped(signIn)) {
    const hosts = record.hosts.flatMap((template) => {
      const parsed = hostTemplateOf(template);
      return parsed === undefined ? [] : [{ template, under: parsed.suffix }];
    });
    const provider = appProvider(record);
    return {
      auth: "key",
      ...(signIn.kind !== "api_key" && {
        login: { fields: [...signIn.fields], account: signIn.account },
      }),
      ...(hosts.length > 0 && { hosts }),
      ...(provider.kind !== "oauth" &&
        provider.sharedOnly === true && { sharedOnly: true }),
    };
  }
  // Any other the catalog lists is a suite (`listedRecords`). `{tenant}`
  // stands only past an endpoint's host (sign-in.ts).
  const signInHost =
    signIn.kind === "oauth2"
      ? endpointHost(signIn.authorizationEndpoint)
      : undefined;
  return {
    suite: true,
    auth: "managed",
    ...(signInHost === undefined ? {} : { signInHost }),
  };
};

/**
 * The apps the catalog lists (`listedRecords`: the release's suites and
 * its apps that sign in with what is typed), as their connectors, each found by
 * `manifestFor`, declare them: by title, as their manifests show them
 * (`shownAs`), and how each signs in (`signInOf`). They carry no
 * description: the web words the suites in each of its languages, by their
 * ids. The app that reaches the most comes first (the most tools, then by
 * provider), so the order is the connectors' to say and not the release's
 * file order.
 */
const nativeEntries = async (env: Env): Promise<CatalogEntry[]> => {
  const apps = await Promise.all(
    listedRecords().map(async (record) => {
      const connector = await manifestFor(env, record.server);
      return connector === undefined
        ? []
        : [{ record, manifest: connector.manifest }];
    })
  );
  return apps
    .flat()
    .toSorted(
      (one, other) =>
        Object.keys(other.manifest.actions).length -
          Object.keys(one.manifest.actions).length ||
        one.record.provider.localeCompare(other.record.provider)
    )
    .map(({ record, manifest }): CatalogEntry => ({
      source: "native",
      id: record.provider,
      name: manifest.title ?? record.provider,
      ...shownAs(manifest.catalog),
      toolCount: Object.keys(manifest.actions).length,
      logo: null,
      ...signInOf(record),
    }));
};

/**
 * The connectors served through a vendor's MCP server (mcp-connectors.ts):
 * this release's built-ins, by their names and as their manifests show
 * them (`shownAs`), then those admins made from a URL, by their titles
 * alone. What connecting one takes is signing in at its server, or a key
 * its server takes in a header, and for a sign-in, the host its sign-in
 * page is on. A built-in that signs in with a client each company
 * registers needs an admin's client while its row isn't for the server
 * it names, and has one entered once it is (connector-providers.ts
 * `prepareBuiltIn`); one that signs in with Grasp's app needs none while
 * the deployment has that app, unless its row keeps the company's. Its
 * tools are listed only to a connection, so none are counted here. The web
 * words the built-ins in each of its languages, by their ids. A built-in has
 * no logo, as the web draws its mark; one made from a URL has its server's
 * domain's, where that is a public one and Logo.dev is configured. With
 * `suggestions`, one that may be suggested to Grasp's catalog says whether
 * it is and the address that sends; without it, nothing of either.
 */
const connectorEntries = async (
  env: Env,
  suggestions: boolean
): Promise<CatalogEntry[]> => {
  // A built-in's row is its state, with no version: listed as the built-in.
  const rows = await drizzle(env.DB)
    .select({
      id: connectors.id,
      url: connectors.url,
      auth: connectors.auth,
      header: connectors.header,
      registration: connectors.registration,
      clientId: connectors.clientId,
      issuer: connectors.issuer,
      authorizationEndpoint: connectors.authorizationEndpoint,
      tokenEndpoint: connectors.tokenEndpoint,
      revocationEndpoint: connectors.revocationEndpoint,
      suggestedAt: connectors.suggestedAt,
      manifest: connectorVersions.manifest,
    })
    .from(connectors)
    .leftJoin(connectorVersions, eq(connectors.version, connectorVersions.id))
    .orderBy(
      sql`json_extract(${connectorVersions.manifest}, '$.title')`,
      connectors.id
    );
  const rowOf = new Map(rows.map((row) => [row.id, row]));
  const made = rows.flatMap(({ id, url, suggestedAt, manifest }) => {
    const stored = manifest === null ? undefined : storedManifest(id, manifest);
    if (stored?.mcp === undefined) {
      return [];
    }
    const { mcp } = stored;
    // Keep the original ID for existing accounts and for removal.
    const replacement = builtInAt(mcp.url);
    return [
      {
        name: id,
        title: stored.title ?? id,
        mcp,
        catalog: undefined,
        isBuiltIn: false,
        details: {
          logo:
            (env.LOGO_DEV_SECRET_KEY ?? "") === "" ||
            logoDomainOf(mcp) === undefined
              ? null
              : catalogLogoUrl(id),
          ...(replacement && { supersededBy: replacement.name }),
          // Only where it may be suggested to Grasp's catalog
          // (connector-suggestions.ts).
          ...(suggestions &&
            isSuggestable(url, mcp) && {
              suggestedAt: suggestedAt?.toISOString() ?? null,
              // What suggesting it would send, exactly (`suggestedServers`).
              address: url,
            }),
        },
      },
    ];
  });
  return [
    ...builtIns().map((each) => ({
      ...each,
      isBuiltIn: true,
      details: { logo: null },
    })),
    ...made,
  ].map(({ name, title, catalog: shown, mcp, isBuiltIn, details }) => {
    const network = networkAddressOf(mcp);
    const auth = typeof mcp.registration === "object" ? "header" : "oauth";
    const row = rowOf.get(name);
    const grasp = isBuiltIn ? graspClientOf(env, name) : undefined;
    // Its row's sign-in only while the row is for the server it names:
    // a release's move learns the new one on its next connection.
    // One that signs in with the company's client holds it only as one
    // an admin entered (`holdsServer`).
    const current = row !== undefined && holdsServer(row, mcp, grasp);
    const authorizationEndpoint = current ? row.authorizationEndpoint : null;
    const entered = current && row.registration === "preregistered";
    const signInHost =
      authorizationEndpoint === null
        ? undefined
        : URL.parse(authorizationEndpoint)?.host;
    return {
      source: "connector",
      id: name,
      name: title,
      ...details,
      ...shownAs(shown),
      toolCount: null,
      auth: auth === "header" ? "key" : "managed",
      ...(network !== undefined && { companyNetwork: network }),
      // A built-in's alone: one made from a URL keeps the client it was
      // added with, which nobody enters again.
      // One that signs in with Grasp's app asks only where the deployment
      // has none, or its row keeps the company's client.
      ...(isBuiltIn &&
        (mcp.registration === "client" ||
          (mcp.registration === "grasp" &&
            (grasp === undefined ||
              row?.registration === "preregistered"))) && {
          companyClient: entered ? ("entered" as const) : ("needed" as const),
        }),
      ...(signInHost === undefined ? {} : { signInHost }),
    };
  });
};

/** The catalog, as `ConnectApi.catalog` describes it. */
export const catalog = async (
  env: Env,
  request?: unknown
): Promise<Catalog> => {
  const parsed = catalogRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  return {
    entries: [
      ...(await nativeEntries(env)),
      ...(await connectorEntries(env, parsed.data?.suggestions === true)),
    ],
  };
};

/** One entry's tools, as `ConnectApi.catalogTools` describes them. */
export const catalogTools = async (
  env: Env,
  request: unknown
): Promise<CatalogTool[]> => {
  const parsed = catalogToolsRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { source, id } = parsed.data;
  // A connector's server lists its tools only to a connection
  // (mcp-connectors.ts `currentTools`): its entry has none to show.
  if (source === "connector") {
    if ((await manifestOf(env.DB, id)) === undefined) {
      throw connectErrors.create("connect.catalog_entry_not_found");
    }
    return [];
  }
  const connector = await listedConnector(env, id);
  if (connector === undefined) {
    throw connectErrors.create("connect.catalog_entry_not_found");
  }
  // A tool Grasp never runs is none of these: no connector may declare
  // one (`declarationProblem`).
  return Object.entries(connector.manifest.actions).map(
    ([name, { description, input, readOnly, paid }]) => ({
      name,
      description,
      inputs: input,
      readOnly,
      ...(paid === true ? { paid } : {}),
    })
  );
};
