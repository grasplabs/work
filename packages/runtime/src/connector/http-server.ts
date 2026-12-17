import { schemaOf } from "../common/value-schema.ts";
import { tool } from "./define.ts";
import { getFromPlan, planDescriptor } from "./http.ts";
import type { ActionManifest, ConnectorManifest } from "./manifest.ts";
import { serveRead } from "./server.ts";
import type { Connector } from "./server.ts";

export interface HttpCall {
  connector: Pick<
    ConnectorManifest,
    "name" | "title" | "hosts" | "credentialHosts"
  >;
  name: string;
  action: ActionManifest;
}

/** Rebuild only the approved GET, using the SDK's own argument, result,
 * error and provenance checks. Neither the connector module nor its
 * sign-in configuration enters the shared runner. */
const readTool = (
  { connector, name, action }: HttpCall,
  send: (request: Request) => Promise<Response>
) => {
  const [route] = action.routes;
  const plan = action.http;
  if (
    !plan ||
    !action.readOnly ||
    action.routes.length !== 1 ||
    route?.method !== "GET"
  ) {
    throw new Error("Expected one read-only GET");
  }
  const input = planDescriptor(plan.input);
  if (input.kind !== "object") {
    throw new Error("Expected GET arguments");
  }
  const args = Object.fromEntries(
    Object.entries(input.fields).map(([key, value]) => [key, schemaOf(value)])
  );
  return tool({
    description: action.description,
    readOnly: true,
    reach: action.reach,
    args,
    returns: schemaOf(planDescriptor(plan.output)),
    ...(action.resource === null ? {} : { resource: action.resource }),
    ...(plan.idField === undefined ? {} : { idField: plan.idField }),
    ...(action.answersItem ? { answersItem: true } : {}),
    ...(action.mail === undefined ? {} : { mail: true }),
    ...(action.paid ? { paid: true } : {}),
    handler: getFromPlan(route.host + route.path, plan),
  }).serve(name, {
    hosts: connector.hosts,
    credentialHosts: connector.credentialHosts,
    title: connector.title ?? connector.name,
    request: async (url, init) => await send(new Request(url, init)),
  });
};

export const httpServer = (
  call: HttpCall,
  send: (request: Request) => Promise<Response>
): Pick<Connector, "fetch"> =>
  serveRead(call.connector.name, () => readTool(call, send));
