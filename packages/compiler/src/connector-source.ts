/**
 * The source of a connector made from an MCP server's URL: one
 * `defineConnector` with its name, title and server, and nothing else.
 * Core generates it from what an admin entered, once each field is
 * checked, and builds it with the `connector` target (connector.ts).
 * Connect keeps a version only when its source is exactly this, generated
 * from the fields of the manifest its code makes: until a person approves
 * a connector's code (GRA-1378), none written by a person or an agent is
 * ever stored or run.
 *
 * Each value goes in as a JSON string literal, which is a JavaScript one
 * (ECMAScript's JSON superset), so no text an admin typed is ever code;
 * the URL as the URL parser writes it.
 */

import type { AddConnector } from "@grasp-os/shared/connect";

/** The fields a connector made from a URL is generated from. */
export interface McpConnectorFields {
  name: string;
  title: string;
  mcp: {
    url: string;
    /**
     * As a manifest takes it: `grasp` is a built-in's alone, which connect
     * refuses for a connector made from a URL.
     */
    registration: "dcr" | "client" | "grasp" | { header: string };
    network?: "company";
  };
}

/**
 * The fields of the connector an admin asks for (`addConnectorSchema`,
 * once checked), named by the ID `id` core made: the name they typed as
 * its title, and its server as its manifest says it, its URL as the URL
 * parser writes it, for the manifest to check (`mcpManifestSchema`). How
 * Grasp gets a client there: a key in a header, the client its vendor
 * issued (kept beside the source, never in it), or one the server
 * registers.
 */
export const urlConnectorFields = (
  id: string,
  { name, url, companyNetwork, auth }: AddConnector
): McpConnectorFields => {
  let registration: McpConnectorFields["mcp"]["registration"] = "dcr";
  if (auth.kind === "header") {
    registration = { header: auth.header };
  } else if (auth.client !== undefined) {
    registration = "client";
  }
  return {
    name: id,
    title: name,
    mcp: {
      url: new URL(url).href,
      registration,
      ...(companyNetwork === true && { network: "company" as const }),
    },
  };
};

/** The module path a generated connector's source is built at. */
export const mcpConnectorEntry = "connector.ts";

const literal = (value: string): string => JSON.stringify(value);

/** The source of the connector `fields` describe. */
export const mcpConnectorSource = ({
  name,
  title,
  mcp,
}: McpConnectorFields): string => {
  const registration =
    typeof mcp.registration === "string"
      ? literal(mcp.registration)
      : `{ header: ${literal(mcp.registration.header)} }`;
  // Its own words, never the value it was given: only this one is taken.
  const network = mcp.network === "company" ? ', network: "company"' : "";
  return `import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: ${literal(name)},
  title: ${literal(title)},
  mcp: { url: ${literal(new URL(mcp.url).href)}, registration: ${registration}${network} },
});
`;
};
