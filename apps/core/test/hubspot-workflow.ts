// An independent workflow bound to HubSpot, a connector an admin added by
// its URL, as an admin connects it and approves the binding: what Grasp's
// admin snapshot and Integrations read of the workflows that use a
// connection.
import { jsonSchemaOf, schemaFromDescriptor } from "@grasp-os/runtime/host";
import type { ConnectorContract } from "@grasp-os/shared/connector-contracts";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";

import { approveBinding } from "../src/bindings/approvals.ts";
import {
  grantPermission,
  requestPermission,
} from "../src/permissions/permissions.ts";
import { requireResourceRole } from "../src/permissions/resources.ts";
import { publishCatalogContract } from "../src/workflows/catalog.ts";
import { createWorkflowResource } from "../src/workflows/resources.ts";
import { chooseAudience } from "./brain-audiences.ts";
import type { Idp } from "./idp.ts";
import { objectSchema } from "./json-workflow-apps.ts";
import { addedConnector, serverControls } from "./mail-connection.ts";
import { openRpc, routed, signedInWithRole, unique } from "./sign-in.ts";
import { publishDefinition } from "./workflow-publishing.ts";

/** An admin, signed in, with their `connections` and `workflows` APIs and who they are to core. */
export const connectingAdmin = async (idp: Idp) => {
  const { session, userId, person } = await signedInWithRole(idp, "admin");
  const { core } = await openRpc(session);
  const identity: Identity = {
    userId,
    email: String(person.email),
    name: String(person.name),
    role: "admin",
    teams: [],
    staff: false,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
  return {
    session,
    identity,
    connections: core.authenticate().connections,
    workflows: core.authenticate().workflows,
    workflowResources: core.authenticate().workflowResources,
  };
};

type Admin = Awaited<ReturnType<typeof connectingAdmin>>;

/** The provider sending `session`'s browser back to core. */
export const backFromProvider = async (
  session: string,
  query: Record<string, string>
): Promise<void> => {
  await routed(
    `/api/connections/callback?${new URLSearchParams(query).toString()}`,
    { headers: { cookie: session } }
  );
};

/**
 * HubSpot's MCP server, added by an admin as a connector by its URL and
 * connected by `by` with a key, for the company: the new connection's ID,
 * and its connector's, which the connection's provider is.
 */
export const connectHubspot = async (
  by: Admin
): Promise<{ id: string; connector: string }> => {
  const name = `hubspot-${crypto.randomUUID()}`;
  const connector = await addedConnector(name, "HubSpot");
  await serverControls(name).serves([
    { name: "HUBSPOT_LIST_CONTACTS", inputSchema: { type: "object" } },
  ]);
  await by.connections.connectWithKey({
    source: "connector",
    provider: connector,
    scope: "shared",
    key: `key-${name}`,
    returnTo: "/connectors",
  });
  const listed = await by.connections.list();
  const hubspot = listed.find(({ provider }) => provider === connector);
  if (hubspot === undefined) {
    throw new Error("HubSpot wasn't connected");
  }
  await chooseAudience(by, hubspot.id, { kind: "everyone" });
  return { id: hubspot.id, connector };
};

/** The descriptor of an object with no fields, and of null. */
const emptyObject = {
  descriptorVersion: 1,
  kind: "object",
  presence: "required",
  nullable: false,
  fields: {},
};
const nullValue = {
  descriptorVersion: 1,
  kind: "null",
  presence: "required",
  nullable: false,
};

/** A step that calls HubSpot through the connection `alias` names. */
export const listsContacts = (alias: string) => ({
  id: alias,
  type: "call",
  connection: alias,
  action: "HUBSPOT_LIST_CONTACTS",
  args: {},
});

/**
 * A workflow whose current version binds `crm` to HubSpot, as an admin
 * approved through the workflow's own permission on `connectionId`, and
 * declares `mail` too, which no connection was approved for yet, unless
 * `aliases` leaves it out; each a step `stepOf` makes, a call by
 * default. With the IDs of `crm`'s approval and permission, and `env` as
 * connect serves the connection, for a start.
 */
export const crmWorkflow = async (
  by: Admin,
  connectionId: string,
  {
    aliases = ["crm", "mail"],
    stepOf = listsContacts,
  }: {
    aliases?: readonly string[];
    stepOf?: (alias: string) => unknown;
  } = {}
) => {
  const key = `crm-${unique()}`;
  const operation = {
    input: JSON.stringify(emptyObject),
    output: JSON.stringify(nullValue),
  };
  await publishCatalogContract(env, by.identity, {
    key,
    kind: "connector",
    operations: { HUBSPOT_LIST_CONTACTS: operation },
  });
  const workflow = await createWorkflowResource(
    env,
    by.identity,
    `crm-${unique()}`
  );
  await publishDefinition(
    env,
    by.identity,
    workflow.id,
    JSON.stringify({
      $schema: workflowSchemaUrl,
      args: objectSchema({}),
      returns: objectSchema({ status: { kind: "string" } }),
      result: { status: "done" },
      bindings: {
        connectors: Object.fromEntries(
          aliases.map((alias) => [alias, { contract: key }])
        ),
      },
      steps: aliases.map((alias) => stepOf(alias)),
    })
  );
  const asked = await requestPermission(
    env,
    by.identity,
    {
      subject: { type: "workflow", workflowId: workflow.id },
      object: { type: "connection", connectionId },
      actions: ["HUBSPOT_LIST_CONTACTS"],
      binding: `CRM_${unique().toUpperCase()}`,
    },
    {
      app: async () => await Promise.reject(new Error("No App here")),
      resource: async (ref, needed) => {
        await requireResourceRole(env, by.identity, ref, needed);
      },
    }
  );
  await grantPermission(env, by.identity, asked.id, { version: null });
  // What connect serves the connection as: HubSpot's tool, as its server
  // lists it.
  const served: ConnectorContract = {
    contract: "connector.hubspot@1",
    actions: {
      HUBSPOT_LIST_CONTACTS: {
        tool: "HUBSPOT_LIST_CONTACTS",
        readOnly: false,
        input: JSON.stringify(
          jsonSchemaOf(schemaFromDescriptor(operation.input).descriptor, {
            exact: true,
          })
        ),
        output: JSON.stringify(
          jsonSchemaOf(schemaFromDescriptor(operation.output).descriptor, {
            exact: true,
          })
        ),
      },
    },
  };
  const connecting: Env = {
    ...env,
    CONNECT: new Proxy(env.CONNECT, {
      get: (target, name): unknown =>
        name === "connectorContract"
          ? async () => await Promise.resolve(served)
          : Reflect.get(target, name),
    }),
  };
  const approval = await approveBinding(
    connecting,
    by.identity,
    { type: "workflow", id: workflow.id },
    {
      alias: "crm",
      target: {
        kind: "connector",
        permissionId: asked.id,
        contract: "connector.hubspot@1",
      },
      reviewed: { version: 1 },
    }
  );
  return {
    ...workflow,
    approval: approval.id,
    permission: asked.id,
    connecting,
  };
};
