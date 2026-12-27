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
 *   node scripts/connectors/connector-openapi.ts <folder> <spec URL> [options]
 *
 *   --file <path>      the spec, already downloaded: nothing is fetched
 *   --scheme <name>    the spec's name for the sign-in, where it has several
 *   --reach <reach>    whom the tools reach: own, company or others
 *   --methods <list>   the methods tools are made of, such as GET,POST
 *   --server <URL>     the API's address, in place of the spec's servers;
 *                      its host may be a template (https://{company}.…)
 *   --list <property>  where an answer holds its list, if the spec doesn't say
 *   --page <parameter> the query parameter that counts a list's pages from 1
 *   --offset <parameter> --limit <parameter> --most <number>
 *                      or the query parameters that skip a number of a list's
 *                      items and ask for at most a number, at most --most
 *   --every-list       the API takes --offset and --limit on every list,
 *                      where the spec doesn't declare them on each
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  specListSchema,
  specUrlSchema,
  toolReachSchema,
} from "@grasp-os/shared/connector-specs";

import { generateConnector } from "../../packages/compiler/src/openapi-source.ts";
import { isRouteMethod } from "../../packages/runtime/src/connector/names.ts";

const option = { type: "string" } as const;
const options = {
  file: option,
  scheme: option,
  reach: option,
  methods: option,
  server: option,
  list: option,
  page: option,
  offset: option,
  limit: option,
  most: option,
  "every-list": { type: "boolean" },
} as const;

const read = (args: readonly string[]) =>
  parseArgs({ args: [...args], allowPositionals: true, options });

/** How the answers' lists are read, as the flags say; none without `--list`. */
const listOf = (values: ReturnType<typeof read>["values"]) => {
  const paging = [
    values.page,
    values.offset,
    values.limit,
    values.most,
    values["every-list"],
  ];
  if (
    values.list === undefined &&
    paging.some((value) => value !== undefined)
  ) {
    throw new Error("--page and --offset page the lists --list names.");
  }
  const byOffset =
    values.offset === undefined &&
    values.limit === undefined &&
    values.most === undefined &&
    values["every-list"] === undefined
      ? {}
      : {
          offset: values.offset,
          limit: values.limit,
          most: Number(values.most),
          ...(values["every-list"] === true && { everyList: true }),
        };
  return values.list === undefined
    ? undefined
    : specListSchema.parse({
        items: values.list,
        ...(values.page === undefined ? {} : { page: values.page }),
        ...byOffset,
      });
};

/**
 * The script's arguments, held to their shapes. Throws where they aren't,
 * before anything is fetched, read or written.
 */
export const optionsOf = (args: readonly string[]) => {
  const { positionals, values } = read(args);
  const [folder, given] = positionals;
  if (folder === undefined || given === undefined) {
    throw new Error(
      "Usage: node scripts/connectors/connector-openapi.ts <folder> <spec URL> [--file <path>] [--scheme <name>] [--reach own|company|others] [--methods <GET,POST,…>] [--server <URL>] [--list <property> [--page <parameter> | --offset <parameter> --limit <parameter> --most <number> [--every-list]]]"
    );
  }
  const methods = values.methods?.split(",").map((method) => {
    if (!isRouteMethod(method)) {
      throw new Error(`No connector calls ${method}.`);
    }
    return method;
  });
  const list = listOf(values);
  const address = new URL(given);
  address.username = "";
  address.password = "";
  address.search = "";
  address.hash = "";
  return {
    folder,
    given,
    file: values.file,
    address,
    url: specUrlSchema.parse(address.href),
    settings: {
      scheme: values.scheme,
      server: values.server,
      list,
      methods,
      reach:
        values.reach === undefined
          ? undefined
          : toolReachSchema.parse(values.reach),
    },
  };
};

const fetched = async (from: string): Promise<string> => {
  const response = await fetch(from, { redirect: "error" });
  if (!response.ok) {
    throw new Error(`The spec answered ${response.status}.`);
  }
  return await response.text();
};

const main = async (): Promise<void> => {
  const { folder, given, file, address, url, settings } = optionsOf(
    process.argv.slice(2)
  );
  const text =
    file === undefined ? await fetched(given) : readFileSync(file, "utf-8");
  const { source, spec } = await generateConnector(text, url, settings);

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
};

if (import.meta.main) {
  await main();
}
