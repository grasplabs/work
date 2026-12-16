import { resolve4, resolve6 } from "node:dns/promises";
/**
 * Checks a vendor's own MCP server before it becomes a connector of the
 * release: whether it answers, how it signs in, how Grasp gets a client
 * there and, with a credential, what class Grasp's rules give each of its
 * tools. Each server gets one block, its verdict last. It only reads: it
 * registers no client, signs in nowhere and calls no tool.
 *
 *   node scripts/connector-entry-check.ts [--json] [<server URL>…]
 *
 * Without a URL it checks the release's own connectors that serve a
 * vendor's MCP server. To read one server's tools, put its credential in
 * the environment, never on the command line, which a shell keeps:
 * MCP_CHECK_TOKEN for a bearer token, or MCP_CHECK_HEADER for a key in a
 * header of its own, as `Name: value`.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import {
  connectorManifestSchema,
  mcpManifestSchema,
} from "@grasp-os/runtime/connector";
import { isRecord } from "@grasp-os/shared/json";

import {
  checkServer,
  reportText,
  verdictText,
} from "./connector-entry-check-lib.ts";
import type { Credential, Network } from "./connector-entry-check-lib.ts";

/** A server to check, by the name of its connector if it has one. */
interface Server {
  name?: string | undefined;
  url: string;
}

/** The release's connectors that serve a vendor's MCP server, by name. */
const builtIns = async (): Promise<Server[]> => {
  const folder = path.join(import.meta.dirname, "../packages/connectors");
  const manifests = await Promise.all(
    readdirSync(folder)
      .toSorted()
      .map(async (name) => {
        const module: unknown = await import(
          path.join(folder, name, "src/index.ts")
        );
        const connector = isRecord(module) ? module.default : undefined;
        return connectorManifestSchema.parse(
          isRecord(connector) ? connector.manifest : undefined
        );
      })
  );
  return manifests.flatMap(({ title, mcp }) =>
    mcp === undefined ? [] : [{ name: title, url: mcp.url }]
  );
};

/** The credential in the environment; its value is in no error. */
const credentialIn = (env: NodeJS.ProcessEnv): Credential | undefined => {
  const token = env.MCP_CHECK_TOKEN;
  const header = env.MCP_CHECK_HEADER;
  if (token !== undefined && header !== undefined) {
    throw new Error("Set MCP_CHECK_TOKEN or MCP_CHECK_HEADER, not both.");
  }
  if (token === undefined && header === undefined) {
    return undefined;
  }
  const colon = header?.indexOf(":") ?? -1;
  const credential =
    header === undefined
      ? { header: "authorization", value: `Bearer ${token}` }
      : {
          header: header.slice(0, Math.max(colon, 0)).trim(),
          value: header.slice(colon + 1).trim(),
        };
  try {
    // Refuses what no header can hold, in words that quote it.
    const headers = new Headers([[credential.header, credential.value]]);
    return { ...credential, value: headers.get(credential.header) ?? "" };
  } catch {
    throw new Error(
      "The credential can't go in a header. MCP_CHECK_HEADER is written as `Name: value`."
    );
  }
};

const nodeFetch = globalThis.fetch;

const internet: Network = {
  fetch: async (request) => await nodeFetch(request),
  addresses: async (host, type) => {
    try {
      return await (type === "A" ? resolve4(host) : resolve6(host));
    } catch (error) {
      const code = isRecord(error) ? error.code : undefined;
      if (code === "ENOTFOUND" || code === "ENODATA") {
        return [];
      }
      throw error;
    }
  },
};

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { json: { type: "boolean", default: false } },
});
for (const url of positionals) {
  if (!mcpManifestSchema.safeParse({ url, registration: "dcr" }).success) {
    throw new Error(
      "A server's address is an https URL without credentials, query or fragment."
    );
  }
}
const credential = credentialIn(process.env);
if (credential !== undefined && positionals.length !== 1) {
  throw new Error(
    "A credential is for one server: give that server's address alone."
  );
}
const servers: Server[] =
  positionals.length === 0
    ? await builtIns()
    : positionals.map((url) => ({ url }));

const reports: object[] = [];
for (const server of servers) {
  // oxlint-disable-next-line no-await-in-loop -- one server after another (`checkServer`)
  const report = await checkServer(server, internet, credential);
  if (values.json) {
    reports.push({ ...report, verdictText: verdictText(report.verdict) });
  } else {
    process.stdout.write(`${reportText(report)}\n\n`);
  }
}
if (values.json) {
  process.stdout.write(
    `${JSON.stringify(reports, (_key, value: unknown) => value ?? null, 2)}\n`
  );
}
