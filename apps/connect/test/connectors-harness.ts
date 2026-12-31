import {
  connectorManifestSchema,
  hostTemplateOf,
} from "@grasp-os/runtime/connector";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { toolClassOf } from "@grasp-os/shared/tool-classes";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import bundled from "#connectors";

import { onlyReads } from "../src/calls/tool-choices.ts";
import { releaseManifest } from "../src/connectors/bundled-connectors.ts";
import { bearer } from "../src/credentials/credential.ts";
import { connectionToolChoices, connections } from "../src/db/schema.ts";
import type { EgressProps } from "../src/network/egress.ts";
import { connectApp, fakeApps } from "./app-provider.ts";
import type { AppName } from "./app-provider.ts";
import {
  companyAccountOf,
  connectCompanyApp,
  fakeCompanyApp,
} from "./company-app.ts";
import { companyNetworkKey } from "./company-network-fake.ts";
import {
  choose,
  connectAccount,
  ownAccount,
  someone,
  classesNow,
} from "./connect.ts";
import type { Call } from "./connect.ts";
import { sampleHost } from "./fixtures/sample-connector.ts";
import { fakeProviders } from "./oauth-provider.ts";
import type { ProviderName } from "./oauth-provider.ts";
import { fakeSampleApi, sampleHostHost } from "./sample-api.ts";
import {
  connectTenantApp,
  fakeTenantApp,
  tenantAccountOf,
} from "./tenant-app.ts";
import { callTool as call } from "./tool-calls.ts";

// What connectors*.test.ts and native-tools-*.test.ts share: the fake
// providers, apps and API the connectors reach, the connections they call
// through, and every native tool.

export const providers = fakeProviders();
export const apps = fakeApps();
export const api = fakeSampleApi();
export const tenantApp = fakeTenantApp();
export const companyApp = fakeCompanyApp();

/**
 * A person's own Microsoft account, connected to `server`, with nothing
 * chosen for its tools: connecting started Microsoft's reads allowed,
 * whose names aren't `server`'s tools, so they go with the swap.
 */
export const connectionTo = async (
  server: string,
  provider: ProviderName = "microsoft",
  person: ConnectionPerson = someone()
): Promise<{ id: string; person: ConnectionPerson }> => {
  const id = await connectAccount(
    providers,
    person,
    ownAccount(person, provider)
  );
  await drizzle(env.DB).batch([
    drizzle(env.DB)
      .update(connections)
      .set({ server })
      .where(eq(connections.id, id)),
    drizzle(env.DB)
      .delete(connectionToolChoices)
      .where(eq(connectionToolChoices.connectionId, id)),
  ]);
  return { id, person };
};

export const appNames: ReadonlySet<string> = new Set<AppName>([
  "sample-oauth",
  "sample-key",
]);
export const isApp = (provider: string): provider is AppName =>
  appNames.has(provider);

/**
 * An admin's shared connection to `server`, a release connector that signs
 * in with a call, a value given for each field and its login answered with
 * a session; undefined for any other.
 */
const loginConnectionOf = async (
  server: string,
  provider: string
): Promise<{ id: string; person: ConnectionPerson } | undefined> => {
  const manifest = releaseManifest(server);
  const signIn = manifest?.signIn;
  if (
    manifest === undefined ||
    signIn?.kind !== "login" ||
    !("from" in signIn.token)
  ) {
    return undefined;
  }
  const person = someone("admin");
  api.logins.set(new URL(signIn.request.url).href, signIn.token.from);
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
    person,
    provider,
    scope: "shared",
    // Letters and underscores alone, as a vendor's own pattern for a
    // field (e-Boekhouden's `source`) may ask.
    fields: Object.fromEntries(
      signIn.fields.map((field) => [field, `a_${field}`])
    ),
  });
  // Each tool its class makes no read (one the rules find reaching
  // others) allowed as Write, as its admin would: Read refuses it.
  await Promise.all(
    Object.entries(manifest.actions)
      .filter(([, declared]) => !onlyReads(toolClassOf(declared)))
      .map(async ([action]) => {
        await choose(connectionId, action, "write");
      })
  );
  // Its login isn't what the test reads back.
  api.sent.length = 0;
  return { id: connectionId, person };
};

/**
 * A person's own account at `provider`, connected to `server`: through
 * the app's own sign-in for an app, whose connector is the one it names;
 * the sample ERP's account through the company network; the sample
 * tenant app's at its own authorization server; the sample company app's
 * at the host its token response names; an admin's shared one for an
 * app on a host of its own; and an admin's shared one, with a value for
 * each field, for a connector that signs in with fields or with a call.
 */
export const connectionOf = async (
  server: string,
  provider: string
): Promise<{ id: string; person: ConnectionPerson }> => {
  if (provider === "sample-erp") {
    // The system inside the company's network (company-network.test.ts),
    // connected for everyone by an admin.
    const person = someone("admin");
    const { connectionId } = await exports.default.connectWithKey({
      classes: classesNow.classes,
      person,
      provider,
      scope: "shared",
      key: companyNetworkKey,
      companyNetwork: String(Reflect.get(env, "COMPANY_NETWORK_TEST_ORIGIN")),
    });
    return { id: connectionId, person };
  }
  if (provider === "sample-tenant") {
    const person = someone();
    const id = await connectTenantApp(
      tenantApp,
      person,
      tenantAccountOf(person)
    );
    return { id, person };
  }
  if (provider === "sample-company") {
    const person = someone();
    const id = await connectCompanyApp(
      companyApp,
      person,
      companyAccountOf(person, "https://acme.sample-company.test")
    );
    return { id, person };
  }
  // An app on a host of its own: a shared connection an admin gives the
  // host of, with a key the sample API takes.
  if (provider === "sample-host") {
    const person = someone("admin");
    const { connectionId } = await exports.default.connectWithKey({
      classes: classesNow.classes,
      person,
      provider,
      scope: "shared",
      key: "a-key",
      hosts: { "{host}": sampleHostHost },
    });
    // Its account lookup isn't what the test reads back.
    api.sent.length = 0;
    return { id: connectionId, person };
  }
  // The app that declares events, and the one with a paid tool: a shared
  // connection an admin gives a key the app takes.
  if (provider === "sample-deals" || provider === "sample-paid") {
    const person = someone("admin");
    const { connectionId } = await exports.default.connectWithKey({
      classes: classesNow.classes,
      person,
      provider,
      scope: "shared",
      key: "an-app-key",
    });
    // Its account lookup isn't what the test reads back.
    api.sent.length = 0;
    return { id: connectionId, person };
  }
  // An app that signs in with a call: a shared connection an admin gives
  // the fields of, which the sample API logs in.
  if (
    provider === "sample-login" ||
    provider === "sample-cookie" ||
    provider === "sample-cookie-expiry"
  ) {
    const person = someone("admin");
    const user = `user-${crypto.randomUUID()}`;
    const { connectionId } = await exports.default.connectWithKey({
      classes: classesNow.classes,
      person,
      provider,
      scope: "shared",
      fields:
        provider === "sample-login"
          ? { userName: user, password: "a-password" }
          : { user, secret: "a-password" },
    });
    // Its login isn't what the test reads back.
    api.sent.length = 0;
    return { id: connectionId, person };
  }
  // A connector that signs in with fields an admin types: a shared
  // connection with a value for each, at the company's own address under
  // each host template's domain, its check answered as signed in.
  const manifest = releaseManifest(server);
  if (manifest?.signIn?.kind === "fields") {
    const person = someone("admin");
    const hosts = Object.fromEntries(
      manifest.hosts.flatMap((declared) => {
        const template = hostTemplateOf(declared);
        return template === undefined
          ? []
          : [[declared, `acme.${template.suffix ?? "fields.test"}`]];
      })
    );
    const { check, fields } = manifest.signIn;
    let checked = check.url;
    for (const [declared, host] of Object.entries(hosts)) {
      checked = checked.replace(declared, host);
    }
    api.fieldChecks.set(new URL(checked).href, check.holds);
    const { connectionId } = await exports.default.connectWithKey({
      classes: classesNow.classes,
      person,
      provider,
      scope: "shared",
      fields: Object.fromEntries(fields.map((field) => [field, `a-${field}`])),
      hosts,
    });
    // Its check isn't what the test reads back.
    api.sent.length = 0;
    return { id: connectionId, person };
  }
  const byLogin = await loginConnectionOf(server, provider);
  if (byLogin !== undefined) {
    return byLogin;
  }
  if (!isApp(provider)) {
    return await connectionTo(
      server,
      provider === "google" ? "google" : "microsoft"
    );
  }
  const person = someone();
  const id = await connectApp(
    apps,
    person,
    apps.account(provider, person.email)
  );
  return { id, person };
};

/** What a probe reports about its attempt. */
export interface Attempt {
  status: number | null;
  bytes: number;
  error: string | null;
}

export const isAttempt = (value: unknown): value is Attempt =>
  typeof value === "object" &&
  value !== null &&
  "status" in value &&
  "bytes" in value &&
  "error" in value;

/**
 * Has a connector's code send a request with one of its `probe.*` tools,
 * called through `via` (as the sample connector's tools are, unless
 * given), and says how it went.
 */
export const probe = async (
  connection: { id: string; person: ConnectionPerson },
  input: {
    url: string;
    httpMethod?: string;
    headers?: [string, string][];
    mailbox?: string;
  },
  extra: Partial<Call> = {},
  via: typeof call = call
): Promise<Attempt> => {
  // A request other than a GET is the write probe's: a read sends none.
  const writes =
    input.mailbox === undefined &&
    input.httpMethod !== undefined &&
    input.httpMethod !== "GET";
  let tool = writes ? "probe.send" : "probe.fetch";
  if (input.mailbox !== undefined) {
    tool = "probe.mailbox";
  }
  const { output } = await via(connection, tool, input, {
    ...(writes && { idempotencyKey: `probe:${crypto.randomUUID()}` }),
    ...extra,
  });
  const attempt: unknown = JSON.parse(output);
  if (!isAttempt(attempt)) {
    throw new TypeError("Not a probe's report");
  }
  return attempt;
};

/** A probe's report of a request the egress handler refused. */
export const refused = { status: 403, error: null };

/** Props for the egress handler, as connect sets them for one call. */
export const egressProps = (
  fields: Partial<EgressProps> = {}
): EgressProps => ({
  connector: "sample",
  connectionId: "connection-1",
  callId: "call-1",
  run: crypto.randomUUID(),
  hosts: [sampleHost],
  credentialHosts: [sampleHost],
  connectionHosts: {},
  routes: [{ method: "GET", host: sampleHost, path: "/v1/probe/{case}" }],
  values: {},
  credential: bearer("a-token-for-one-call"),
  expiresAt: Date.now() + 30_000,
  ...fields,
});

// The connector contract: a tool may select a resource by its one declared
// property only, and parses its input strictly, so no second selector, at
// the top or nested, gets past it. Connect sees only top-level keys; the
// connector refuses the rest itself, before anything goes out.
export const tools = bundled.flatMap(({ manifest }) => {
  const parsed = connectorManifestSchema.safeParse(manifest);
  // `sample-unreached`, which connect refuses whole (above); one serving
  // an MCP server, whose own tools aren't served as native ones;
  // `sample-relay`, written in after the build too, whose code answers
  // nothing but polls (declared-events.test.ts), with whatever its vendor
  // says; Pipedrive, generated from its spec, there for its sync alone
  // (declared-syncs.test.ts), whose tools are its generator's;
  // `sample-places`, there for its syncs' places alone
  // (declared-sync-places.test.ts); `sample-login-host`, there for the
  // catalog to leave out alone (catalog.test.ts), whose one tool is the
  // sample login app's; and `sample-books`, there for a host under its
  // vendor's domain (egress-credentials.test.ts), whose account is looked
  // up at a host this harness doesn't answer for.
  if (
    !parsed.success ||
    parsed.data.mcp !== undefined ||
    parsed.data.name === "sample-relay" ||
    parsed.data.name === "sample-pipedrive" ||
    parsed.data.name === "sample-places" ||
    parsed.data.name === "sample-login-host" ||
    parsed.data.name === "sample-books"
  ) {
    return [];
  }
  const { name, provider, actions } = parsed.data;
  return Object.keys(actions).map((action) => ({
    connector: name,
    provider,
    action,
  }));
});
