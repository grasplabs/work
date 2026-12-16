/**
 * Generates a connector's tools from its vendor's OpenAPI spec (GRA-2319):
 * downloads the spec, or reads it from `--file` where its address takes a
 * sign-in, keeps it in `folder` as it came, and writes `tools.gen.ts`
 * beside it with the compiler's generator. The generated file records the
 * spec's address (never its query or a user name and password in it,
 * which may be a key), its hash and
 * what it was read with, and connect's build holds the tools to the spec
 * beside the connector's entry, so a changed spec is a regeneration and a
 * review, never a silent drift. Regeneration replaces the file: the
 * connector's own code lives in its other files.
 *
 *   node scripts/connector-openapi.ts <folder> <spec URL> [options]
 *
 *   --file <path>      the spec, already downloaded: nothing is fetched
 *   --scheme <name>    the spec's name for the sign-in, where it has several
 *   --reach <reach>    whom the tools reach: own, company or others
 *   --methods <list>   the methods tools are made of, such as GET,POST
 *   --server <URL>     the API's address, in place of the spec's servers;
 *                      its host may be a template (https://{company}.…)
 *   --list <property>  where an answer holds its list, if the spec doesn't say
 *   --page <parameter> the query parameter that counts a list's pages from 1
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  specListSchema,
  specUrlSchema,
  toolReachSchema,
} from "@grasp-os/shared/connect";

import { generateConnector } from "../packages/compiler/src/openapi-source.ts";
import { isRouteMethod } from "../packages/runtime/src/connector/names.ts";

const option = { type: "string" } as const;
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    file: option,
    scheme: option,
    reach: option,
    methods: option,
    server: option,
    list: option,
    page: option,
  },
});
const [folder, given] = positionals;
if (folder === undefined || given === undefined) {
  throw new Error(
    "Usage: node scripts/connector-openapi.ts <folder> <spec URL> [--file <path>] [--scheme <name>] [--reach own|company|others] [--methods <GET,POST,…>] [--server <URL>] [--list <property> [--page <parameter>]]"
  );
}

const methods = values.methods?.split(",").map((method) => {
  if (!isRouteMethod(method)) {
    throw new Error(`No connector calls ${method}.`);
  }
  return method;
});
if (values.page !== undefined && values.list === undefined) {
  throw new Error("--page counts the pages of the lists --list names.");
}

const address = new URL(given);
address.username = "";
address.password = "";
address.search = "";
address.hash = "";
const url = specUrlSchema.parse(address.href);

const fetched = async (): Promise<string> => {
  const response = await fetch(given, { redirect: "error" });
  if (!response.ok) {
    throw new Error(`The spec answered ${response.status}.`);
  }
  return await response.text();
};
const text =
  values.file === undefined
    ? await fetched()
    : readFileSync(values.file, "utf-8");

const { source, spec } = await generateConnector(text, url, {
  scheme: values.scheme,
  server: values.server,
  list:
    values.list === undefined
      ? undefined
      : specListSchema.parse({ items: values.list, page: values.page }),
  methods,
  reach:
    values.reach === undefined
      ? undefined
      : toolReachSchema.parse(values.reach),
});

const extension = address.pathname.endsWith(".json") ? "json" : "yaml";
writeFileSync(path.join(folder, `openapi.${extension}`), text);
writeFileSync(path.join(folder, "tools.gen.ts"), source);

process.stdout.write(
  `${spec.operations.length} tools from ${url} (sha256 ${spec.sha256}).\n`
);
for (const skipped of spec.skipped) {
  process.stdout.write(
    `Skipped ${skipped.method} ${skipped.path}: ${skipped.reason}\n`
  );
}
