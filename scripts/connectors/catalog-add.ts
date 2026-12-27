/**
 * Adds vendors' MCP servers to the release's catalog, many at once. Each
 * line of the list names one app, its columns split by tabs:
 *
 *   <server address>  <name>  <category>  [<brand domain>]
 *
 * The category is one of the catalog's groups; the brand domain, for its
 * logo, only where it isn't the server's own (`domain`). Its ID is its name
 * in lowercase words joined by `-`. Blank lines and lines that start with
 * `#` are skipped.
 *
 * Each server is checked as scripts/connectors/connector-entry-check.ts checks it,
 * without a credential, and added only where that check's verdict is that
 * it connects in one click: its entry in packages/connectors/<id>, its logo
 * from Logo.dev where that one is usable (scripts/connectors/built-in-logos.ts judges
 * it; without one the web draws its letter mark), and its contract lines in
 * apps/connect/contracts.txt. Any other, one already in the catalog, and
 * one whose logo Logo.dev didn't answer for, is left out, and the table
 * says why; an app is added whole or not at all, so a run again picks up
 * where this one left off. No tagline is written: the web words an app
 * without one by its category.
 *
 * A server that asks for a sign-in lists its tools only to one signed in,
 * so the verdict can't judge its tools: the table says so for each, and
 * each needs one run of the entry check signed in before it merges.
 *
 * It prints a table of what came of each app, and writes outside the repo
 * that table in Markdown, for the pull request's description, and a page
 * with every new logo on the ground the product draws it on, for the
 * review. It exits with 1 where Logo.dev didn't answer.
 *
 *   LOGO_DEV_SECRET_KEY=… node scripts/connectors/catalog-add.ts <list.tsv>
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { connectorNameSchema, mcpServerKey } from "@grasp-os/runtime/connector";
import type { McpManifest } from "@grasp-os/runtime/connector";
import { catalogGroups } from "@grasp-os/shared/connect-names";
import type { CatalogGroup } from "@grasp-os/shared/connect-names";
import { connectorTitleSchema } from "@grasp-os/shared/connectors";

import {
  connectorEntries,
  contractLinesOf,
  readCatalog,
} from "../../apps/connect/build.ts";
import {
  logoDomainOf,
  publicDomainOf,
} from "../../apps/connect/src/logos/logo-domain.ts";
import { logoDevKey, lookUpLogos } from "./built-in-logos.ts";
import type { FoundLogo } from "./built-in-logos.ts";
import {
  addressProblem,
  checkServer,
  declaredAs,
  internet,
} from "./connector-entry-check.ts";
import type { Network } from "./connector-entry-check.ts";

/** One app of the list. */
export interface Row {
  /** Its server's address, as a connector names it. */
  address: string;
  name: string;
  id: string;
  category: CatalogGroup;
  /** Its brand's domain, where it isn't its server's. */
  domain: string | undefined;
}

/** Where the release's connectors are, and how the world is reached. */
export interface Place {
  /** The folder with a folder for each connector. */
  connectors: string;
  /** The reviewed contract lines (connect's contracts.txt). */
  contracts: string;
  network: Network;
  /** Logo.dev's secret key. */
  logoKey: string;
}

/** What came of one app. */
export interface Outcome {
  row: Row;
  added: boolean;
  /** Why it wasn't added, or how it connects. */
  result: string;
  /** Whether its tools were read, for one that was checked. */
  toolsRead: boolean | undefined;
  /** Its logo, for one that connects in one click. */
  logo: FoundLogo | undefined;
}

const checkout = path.join(import.meta.dirname, "../..");

/** An app's ID: its name in lowercase ASCII words joined by `-`. */
const idOf = (name: string): string =>
  name
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "");

const isGroup = (text: string): text is CatalogGroup =>
  catalogGroups.some((group) => group === text);

/** One line's app, or what is wrong with it. */
const rowOf = (line: string): Row | string => {
  const columns = line.split("\t").map((column) => column.trim());
  if (columns.length < 3 || columns.length > 4) {
    return "give an address, a name and a category, and a brand domain if it isn't the server's, split by tabs";
  }
  const [address = "", name = "", category = "", given = ""] = columns;
  const domain = given === "" ? undefined : given;
  const problem = addressProblem(address);
  if (problem !== undefined) {
    return problem;
  }
  if (!connectorTitleSchema.safeParse(name).success) {
    return "the name is one line of at most 80 characters";
  }
  const id = idOf(name);
  if (!connectorNameSchema.safeParse(id).success) {
    return `its ID would be "${id}", which isn't one: an ID starts with a letter, and has at most 63 letters, digits and -`;
  }
  if (!isGroup(category)) {
    return `the category is one of ${catalogGroups.join(", ")}`;
  }
  const brand = domain === undefined ? null : URL.parse(`https://${domain}`);
  if (
    domain !== undefined &&
    (brand === null || publicDomainOf(brand) !== domain)
  ) {
    return "the brand domain is a registrable public domain, such as acme.com";
  }
  return { address, name, id, category, domain };
};

/**
 * The apps the list `text` names. Throws with what is wrong with each line
 * that isn't one, before anything is checked.
 */
export const rowsOf = (text: string): Row[] => {
  const rows: Row[] = [];
  const problems: string[] = [];
  for (const [at, line] of text.split(/\r?\n/u).entries()) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) {
      continue;
    }
    const row = rowOf(line);
    if (typeof row === "string") {
      problems.push(`Line ${at + 1}: ${row}`);
      continue;
    }
    const twice = rows.find(
      (each) =>
        each.id === row.id ||
        mcpServerKey(each.address) === mcpServerKey(row.address)
    );
    if (twice === undefined) {
      rows.push(row);
    } else {
      problems.push(`Line ${at + 1}: ${twice.name} is in the list already`);
    }
  }
  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }
  return rows;
};

/** The server a connector of `row` serves, as its entry declares it. */
const mcpOf = (row: Row): McpManifest => ({
  ...declaredAs(row.address),
  registration: "dcr",
});

/** A string as code writes it: in double quotes, unless it holds them alone. */
const stringText = (text: string): string =>
  text.includes('"') && !text.includes("'")
    ? `'${JSON.stringify(text).slice(1, -1).replaceAll('\\"', '"')}'`
    : JSON.stringify(text);

/** A property's name as code writes it: quoted only where it must be. */
const keyText = (name: string): string =>
  /^[A-Za-z_$][\w$]*$/u.test(name) ? name : stringText(name);

/**
 * An object's properties `entries` as code, on one line where that fits in
 * `width` after `indent`, and else one to a line.
 */
const objectText = (
  entries: readonly [string, string][],
  indent: string,
  width = 80
): string => {
  const pairs = entries.map(([name, value]) => `${keyText(name)}: ${value}`);
  const line = `{ ${pairs.join(", ")} }`;
  return indent.length + line.length <= width
    ? line
    : `{\n${pairs.map((pair) => `${indent}  ${pair},\n`).join("")}${indent}}`;
};

/** The entry of `row`'s connector, as the formatter writes it. */
const entryOf = (row: Row): string => {
  const { url, query } = declaredAs(row.address);
  const settings =
    query === undefined
      ? []
      : ([
          [
            "query",
            objectText(
              Object.entries(query).map(([name, value]) => [
                name,
                stringText(value),
              ]),
              // `query: ` and its closing `,`, at an indent of four.
              "    ",
              80 - "query: ".length - 1
            ),
          ],
        ] satisfies [string, string][]);
  const mcp: [string, string][] = [
    ["url", stringText(url)],
    ...settings,
    ["registration", '"dcr"'],
  ];
  // `mcp: ` and its closing `,`, at an indent of two.
  const mcpLine = objectText(mcp, "  ", 80 - "mcp: ".length - 1);
  return [
    'import { defineConnector } from "@grasp-os/sdk/connector";',
    "",
    "export default defineConnector({",
    `  id: ${stringText(row.id)},`,
    `  name: ${stringText(row.name)},`,
    `  catalog: { category: ${stringText(row.category)} },`,
    ...(row.domain === undefined
      ? []
      : [`  domain: ${stringText(row.domain)},`]),
    `  mcp: ${mcpLine},`,
    "});",
    "",
  ].join("\n");
};

/** The domain Logo.dev is asked for `row`'s logo, if it has a public one. */
const logoDomainOfRow = (row: Row): string | undefined =>
  row.domain ?? logoDomainOf(mcpOf(row));

/**
 * What comes of each of `rows` by the catalog at `place` and its server's
 * check, one after another: added stands for connecting in one click.
 */
const checkRows = async (
  rows: readonly Row[],
  place: Place
): Promise<Outcome[]> => {
  const existing = await readCatalog(connectorEntries(place.connectors));
  const byServer = new Map(
    existing.flatMap(({ manifest: { name, mcp } }) =>
      mcp === undefined ? [] : [[mcpServerKey(mcp.url), name]]
    )
  );
  // A connector's ID is its provider too, which no other may have.
  const taken = new Set(
    existing.flatMap(({ manifest: { name, provider } }) => [name, provider])
  );
  const outcomes: Outcome[] = [];
  for (const row of rows) {
    const served = byServer.get(mcpServerKey(row.address));
    if (taken.has(row.id)) {
      outcomes.push({
        row,
        added: false,
        result: `not added: ${row.id} is in the catalog already`,
        toolsRead: undefined,
        logo: undefined,
      });
      continue;
    }
    if (served !== undefined) {
      outcomes.push({
        row,
        added: false,
        result: `not added: ${served} serves this server already`,
        toolsRead: undefined,
        logo: undefined,
      });
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one server after another (`checkServer`)
    const { verdict, oneClick, toolsRead } = await checkServer(
      { name: row.name, url: row.address },
      place.network
    );
    outcomes.push({
      row,
      added: oneClick,
      result: oneClick ? verdict : `not added: ${verdict}`,
      toolsRead,
      logo: undefined,
    });
  }
  return outcomes;
};

/**
 * Gives each of `oneClick` its logo, and leaves out one Logo.dev didn't
 * answer for: a run again fetches it, rather than the app shipping with
 * its letter mark for an outage.
 */
const fetchLogos = async (
  oneClick: readonly Outcome[],
  place: Place
): Promise<void> => {
  const logos = await lookUpLogos(
    place.logoKey,
    oneClick.flatMap(({ row }) => logoDomainOfRow(row) ?? [])
  );
  for (const outcome of oneClick) {
    const domain = logoDomainOfRow(outcome.row);
    outcome.logo =
      domain === undefined
        ? {
            image: undefined,
            flaws: ["its server has no public domain"],
            unanswered: false,
          }
        : logos.get(domain);
    if (outcome.logo?.unanswered === true) {
      outcome.added = false;
      outcome.result = `not added: its logo couldn't be fetched (${outcome.logo.flaws.join("; ")})`;
    }
  }
};

/** Puts the apps `added` in the catalog at `place`, with their contract lines. */
const writeAdded = async (
  added: readonly Outcome[],
  place: Place
): Promise<void> => {
  // Nothing lands in the catalog until its contract lines are written:
  // the entries are read where they are made, outside it, and then each
  // goes in with its logo first and its entry last, as a folder without
  // an entry is none. A run cut off anywhere leaves either nothing, or
  // contract lines for apps whose entry isn't in yet, which a run again
  // checks, adds and writes the same lines for.
  const staged = mkdtempSync(path.join(tmpdir(), "catalog-add-"));
  const next = `${place.contracts}.next`;
  try {
    for (const { row } of added) {
      mkdirSync(path.join(staged, row.id));
      writeFileSync(path.join(staged, row.id, "index.ts"), entryOf(row));
    }
    // The release's build reads each new entry as it reads every other.
    const read = await readCatalog(
      added.map(({ row }) => path.join(staged, row.id, "index.ts"))
    );
    const lines = contractLinesOf(read.map(({ manifest }) => manifest));
    const saved = existsSync(place.contracts)
      ? readFileSync(place.contracts, "utf-8").split("\n")
      : [];
    for (const line of saved) {
      const [id = ""] = line.split(" ", 1);
      if (id !== "" && !lines.has(id)) {
        lines.set(id, line);
      }
    }
    // Written whole beside it, then put in its place in one step.
    writeFileSync(next, `${[...lines.values()].toSorted().join("\n")}\n`);
    renameSync(next, place.contracts);
  } finally {
    rmSync(staged, { recursive: true, force: true });
    rmSync(next, { force: true });
  }
  for (const { row, logo } of added) {
    const folder = path.join(place.connectors, row.id);
    mkdirSync(folder, { recursive: true });
    const image = logo?.image;
    // A run cut off here may have left a logo: only this run's stays.
    rmSync(path.join(folder, "logo.png"), { force: true });
    if (image !== undefined && logo?.flaws.length === 0) {
      writeFileSync(path.join(folder, "logo.png"), image);
    }
    // The entry makes it a catalog entry, so it lands whole, in one step.
    const entry = path.join(folder, "index.ts");
    const written = `${entry}.next`;
    try {
      writeFileSync(written, entryOf(row));
      if (existsSync(entry)) {
        throw new Error(`${row.id}: the catalog has this entry already`);
      }
      renameSync(written, entry);
    } finally {
      rmSync(written, { force: true });
    }
  }
};

/**
 * Adds `rows`' apps to the release's catalog at `place`, one after another,
 * as the head of this file says. Returns what came of each.
 */
export const addToCatalog = async (
  rows: readonly Row[],
  place: Place
): Promise<Outcome[]> => {
  const outcomes = await checkRows(rows, place);
  const oneClick = outcomes.filter((outcome) => outcome.added);
  if (oneClick.length > 0) {
    await fetchLogos(oneClick, place);
  }
  const added = oneClick.filter((outcome) => outcome.added);
  if (added.length > 0) {
    await writeAdded(added, place);
  }
  return outcomes;
};

/** What became of an added app's logo, in a few words. */
const logoText = ({ added, logo }: Outcome): string => {
  if (!added) {
    return "";
  }
  return logo === undefined || logo.flaws.length > 0
    ? `letter mark: ${logo?.flaws.join("; ") ?? "none found"}`
    : "logo.png";
};

/** Whether an added app's tools were judged, in a few words. */
const toolsText = ({ added, toolsRead }: Outcome): string => {
  if (!added) {
    return "";
  }
  return toolsRead === true ? "read" : "not read: needs a sign-in";
};

/** Whether any app's logo couldn't be fetched, which fails the run. */
export const logoDevFailed = (outcomes: readonly Outcome[]): boolean =>
  outcomes.some((outcome) => outcome.logo?.unanswered === true);

/** The table of `outcomes`, a line each, its columns lined up. */
export const tableOf = (outcomes: readonly Outcome[]): string => {
  const rows = [
    ["App", "ID", "Tools", "Logo", "Result"],
    ...outcomes.map((outcome) => [
      outcome.row.name,
      outcome.row.id,
      toolsText(outcome),
      logoText(outcome),
      outcome.result,
    ]),
  ];
  const widths = [0, 1, 2, 3].map((column) =>
    Math.max(...rows.map((row) => row[column]?.length ?? 0))
  );
  const added = outcomes.filter((outcome) => outcome.added);
  const unread = added.filter((outcome) => outcome.toolsRead !== true).length;
  const notes = [
    `${added.length} of ${outcomes.length} added. Without a tagline, each shows its category.`,
    ...(unread === 0
      ? []
      : [
          `${unread} added without their tools read: check each signed in (node scripts/connectors/connector-entry-check.ts with MCP_CHECK_TOKEN) before the pull request merges.`,
        ]),
    ...(logoDevFailed(outcomes)
      ? ["Logo.dev didn't answer for some: run again later to add them."]
      : []),
  ];
  return `${rows
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column] ?? 0))
        .join("  ")
        .trimEnd()
    )
    .join("\n")}\n\n${notes.join("\n")}\n`;
};

/** `text` as Markdown shows it, in a table's cell too: no markup of its own. */
const markdownText = (text: string): string =>
  text.replaceAll(/[\\`*_[\]<>|#!~]/gu, (character) => `\\${character}`);

/**
 * The table of `outcomes` in Markdown, for the pull request's description,
 * and under a heading of their own the apps added without their tools
 * read, each with the check it needs signed in before the pull request
 * merges.
 */
export const markdownOf = (outcomes: readonly Outcome[]): string => {
  const cells = (row: readonly string[]) =>
    `| ${row.map(markdownText).join(" | ")} |`;
  const unread = outcomes.filter(
    (outcome) => outcome.added && outcome.toolsRead !== true
  );
  const added = outcomes.filter((outcome) => outcome.added).length;
  return [
    cells(["App", "ID", "Tools", "Logo", "Result"]),
    "| --- | --- | --- | --- | --- |",
    ...outcomes.map((outcome) =>
      cells([
        outcome.row.name,
        outcome.row.id,
        toolsText(outcome),
        logoText(outcome),
        outcome.result,
      ])
    ),
    "",
    markdownText(
      `${added} of ${outcomes.length} added. Without a tagline, each shows its category.`
    ),
    ...(unread.length === 0
      ? []
      : [
          "",
          "## Added without their tools read",
          "",
          "Each asks for a sign-in before it lists its tools. Check each signed in, with `MCP_CHECK_TOKEN` set to a test account's token, before this pull request merges:",
          "",
          ...unread.map(
            ({ row }) =>
              `- ${markdownText(row.name)}: \`node scripts/connectors/connector-entry-check.ts '${row.address.replaceAll("'", "'\\''")}'\``
          ),
        ]),
    "",
  ].join("\n");
};

const escaped = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** One added app on the page: its logo as the product draws it, or why not. */
const cardOf = ({ row, logo }: Outcome): string => {
  const image =
    logo?.image === undefined
      ? undefined
      : `data:image/png;base64,${Buffer.from(logo.image).toString("base64")}`;
  const saved = logo?.image !== undefined && logo.flaws.length === 0;
  const letter = escaped(row.name.slice(0, 1).toUpperCase());
  const mark = (size: string) =>
    saved && image !== undefined
      ? `<span class="tile ${size}"><img alt="" src="${image}"></span>`
      : `<span class="tile ${size} letter">${letter}</span>`;
  return `<li class="${saved ? "" : "flagged"}">
  <div class="marks">${mark("small")}${mark("large")}${image === undefined ? "" : `<img class="whole" alt="What Logo.dev gave" src="${image}">`}</div>
  <p class="name">${escaped(row.name)}</p>
  <p>${escaped(row.id)} · ${escaped(row.category)}</p>
  <p class="state">${saved ? "logo.png" : `Letter mark: ${escaped(logo?.flaws.join("; ") ?? "none found")}`}</p>
</li>`;
};

/**
 * A page with every added app's logo on the light ground the product
 * draws a logo on (apps/web's connections/logo-ground.ts), in the tiles of
 * BrandIcon's sizes, with what Logo.dev gave beside them, flagged where it
 * isn't saved.
 */
export const pageOf = (outcomes: readonly Outcome[]): string => {
  const added = outcomes.filter((outcome) => outcome.added);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>New catalog logos</title>
<style>
  body { margin: 0; padding: 24px 16px; background: #f4f4f5; color: #18181b; font: 14px/1.4 system-ui, sans-serif; }
  h1 { font-size: 18px; margin: 0 0 16px; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
  li { background: #fff; border: 1px solid #e4e4e7; border-radius: 8px; padding: 12px; }
  li.flagged { border-color: #dc2626; }
  p { margin: 4px 0 0; color: #52525b; overflow-wrap: anywhere; }
  .name { color: #18181b; font-weight: 600; }
  .state { color: #18181b; }
  .flagged .state { color: #b91c1c; }
  .marks { display: flex; align-items: center; gap: 12px; min-height: 64px; }
  .tile { display: inline-grid; place-items: center; overflow: hidden; box-sizing: border-box; background: #fff; border: 1px solid #d4d4d8; border-radius: 8px; }
  .tile img { width: 60%; height: 60%; object-fit: contain; }
  .small { width: 32px; height: 32px; }
  .large { width: 48px; height: 48px; }
  .letter { color: #52525b; font-weight: 600; background: #f4f4f5; }
  .whole { width: 64px; height: 64px; object-fit: contain; background: #fff; outline: 1px dashed #d4d4d8; }
</style>
</head>
<body>
<h1>${added.length} new catalog ${added.length === 1 ? "logo" : "logos"}, on the light ground the product draws them on</h1>
<ul>
${added.map(cardOf).join("\n")}
</ul>
</body>
</html>
`;
};

const main = async (): Promise<void> => {
  const { positionals } = parseArgs({ allowPositionals: true });
  const [list] = positionals;
  if (list === undefined || positionals.length !== 1) {
    throw new Error(
      "Give the list's file: node scripts/connectors/catalog-add.ts <list>"
    );
  }
  const rows = rowsOf(readFileSync(list, "utf-8"));
  const outcomes = await addToCatalog(rows, {
    connectors: path.join(checkout, "packages/connectors"),
    contracts: path.join(checkout, "apps/connect/contracts.txt"),
    network: internet,
    logoKey: logoDevKey(),
  });
  process.stdout.write(tableOf(outcomes));
  const folder = mkdtempSync(path.join(tmpdir(), "catalog-add-"));
  const table = path.join(folder, "table.md");
  writeFileSync(table, markdownOf(outcomes));
  process.stdout.write(
    `The table, for the pull request's description: ${table}\n`
  );
  if (outcomes.some((outcome) => outcome.added)) {
    const page = path.join(folder, "logos.html");
    writeFileSync(page, pageOf(outcomes));
    process.stdout.write(`The new logos, to review: ${page}\n`);
  }
  if (logoDevFailed(outcomes)) {
    process.exitCode = 1;
  }
};

if (import.meta.main) {
  await main();
}
