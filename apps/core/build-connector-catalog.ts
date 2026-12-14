/**
 * Writes the SDK's connector catalog (packages/runtime/src/app/connector-catalog.gen.ts):
 * the type of every generated connector contract of this release, so an
 * App's `ctx.resources.<alias>.call(action, args)` infers the action's
 * arguments and answer from the contract its declaration names (spec 12).
 * Core's `typegen` runs it, and CI refuses the file when it is stale.
 *
 * It reads what the release serves, the way it serves it: the connectors
 * connect's build bundles (`connectorEntries`), each manifest as its
 * bundled code answers it in an isolate that reaches nothing, never run
 * in Node (`connectorManifests`), grouped into contracts as
 * connect groups them (`generatedContracts`), and each action's JSON
 * Schemas read as core reads them for a binding (`readContractSchema`). An
 * action core can't read can't be bound, so it isn't in the catalog
 * either; nor is a contract left with no action.
 *
 * Each contract is at the major the release's record gives it, which it
 * writes first (connect's contracts.gen.json, runtime/connector's
 * contract-change.ts): made from the record at the branch's merge base
 * with main (in the merge queue, at the commit its entry is built on), so
 * a major is set by what the branch changed since, never by an edit of the
 * record itself, and connect's build reads the same one.
 *
 * It also writes core's table of each native tool's class
 * (src/native-tool-classes.gen.ts), from the same manifests, which core
 * checks the chat's agent's calls against (src/tool-classes.ts).
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";

import {
  contractRecordText,
  generatedContracts,
  majorsOf,
  nextContractRecord,
  raisedContracts,
  readContractSchema,
} from "@grasp-os/runtime/connector";
import type {
  ConnectorManifest,
  ContractRecord,
} from "@grasp-os/runtime/connector";
import { connectorCatalogSource } from "@grasp-os/runtime/host";
import type { CatalogAction } from "@grasp-os/runtime/host";
import { toolClassOf } from "@grasp-os/shared/connect";
import type { ToolClass } from "@grasp-os/shared/connect";

import {
  connectorEntries,
  connectorManifests,
  contractRecordFile,
  readContractRecord,
} from "../connect/build.ts";

const catalogFile = path.join(
  import.meta.dirname,
  "../../packages/runtime/src/app/connector-catalog.gen.ts"
);

/**
 * Core's table of each native tool's class (src/native-tool-classes.gen.ts),
 * which the chat's agent's calls are checked against (tool-classes.ts).
 */
const classesFile = path.join(
  import.meta.dirname,
  "src/native-tool-classes.gen.ts"
);

/**
 * What a change that breaks the bindings of one of the release's
 * contracts does (runtime/connector's `contractBreaks`):
 *
 * - `raise`: the contract takes its next major, and the record says why.
 *   Bindings to the major before stop until their App or workflow is
 *   built again against the new one: connect serves one major of a
 *   contract, so approving again can't bring them back.
 * - `refuse`: typegen fails with why, and so does CI's `generated` job:
 *   the change can't land until it serves the bindings it had.
 */
type OnBreak = "raise" | "refuse";

/** The one place it is decided: see `OnBreak`. */
const onBreak: OnBreak = "raise";

/** `next`, unless it raises a major where a break is to be refused. */
export const settled = (
  previous: ContractRecord,
  next: ContractRecord,
  decided: OnBreak
): ContractRecord => {
  const raised = raisedContracts(previous, next);
  if (decided === "refuse" && raised.length > 0) {
    throw new Error(
      raised
        .map(
          ({ contract, raisedBy }) =>
            `${contract.slice(0, contract.lastIndexOf("@"))} no longer serves its bindings: ${raisedBy.join("; ")}`
        )
        .join("\n")
    );
  }
  return next;
};

const repository = path.join(import.meta.dirname, "../..");

/** The record's path in the repository, as git names it. */
export const recordPath = path
  .relative(repository, contractRecordFile)
  .split(path.sep)
  .join("/");

/**
 * How much of git's answer is read: the record keeps every contract ever
 * served, and git's answer is read whole (Node's own limit is 1 MiB).
 */
const gitAnswer = 256 * 1024 * 1024;

/**
 * The git command naming the commit whose record a build starts from, by
 * the GitHub Actions event it runs for (`GITHUB_EVENT_NAME`, unset
 * elsewhere). In the merge queue, the commit its entry is built on, its
 * first parent: main, or the entry ahead of it, whose record a change to
 * the same contract must start from, or both would land at one major
 * with two shapes. Elsewhere, where HEAD left main (origin/main, as
 * scripts/check-migrations.ts reads it).
 */
export const recordBase = (event: string | undefined): readonly string[] =>
  event === "merge_group"
    ? ["rev-parse", "--verify", "HEAD^1"]
    : ["merge-base", "origin/main", "HEAD"];

/** What git said when it failed, for a message of our own. */
const gitSaid = (error: unknown): string =>
  error instanceof Error &&
  "stderr" in error &&
  typeof error.stderr === "string"
    ? error.stderr.trim()
    : String(error);

/**
 * The record at the commit `recordBase` names, in the repository at
 * `root`: none only where that commit's tree holds none. Any failure of
 * git fails the build, saying what to do: read as no record, it would
 * set every raised major back to 1.
 */
export const recordAtBase = (root: string, event?: string): ContractRecord => {
  const git = (args: readonly string[]): string =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf-8",
      maxBuffer: gitAnswer,
      stdio: ["ignore", "pipe", "pipe"],
    });
  let base: string;
  try {
    base = git(recordBase(event)).trim();
  } catch (error) {
    throw new Error(
      event === "merge_group"
        ? `Typegen reads the record of connector contracts at the commit this queue entry is built on, and git found none: ${gitSaid(error)}`
        : `Typegen reads the record of connector contracts where this branch left main, and git couldn't find it (${gitSaid(error)}): fetch origin/main if it is missing (a shallow clone has none) and run it again`,
      { cause: error }
    );
  }
  let listed: string;
  try {
    listed = git(["ls-tree", "--name-only", base, "--", recordPath]).trim();
  } catch (error) {
    throw new Error(
      `Typegen couldn't list ${recordPath} at ${base}: ${gitSaid(error)}`,
      { cause: error }
    );
  }
  if (listed === "") {
    return {};
  }
  let text: string;
  try {
    text = git(["show", `${base}:${recordPath}`]);
  } catch (error) {
    throw new Error(
      `Typegen couldn't read ${recordPath} at ${base}, which holds it: fetch ${base} and run it again (${gitSaid(error)})`,
      { cause: error }
    );
  }
  return readContractRecord(text);
};

/**
 * Every generated contract of the connectors of `manifests`, by its
 * actions, each at the major `record` gives it: the release's here, and
 * core's tests', which have no record and so are each at their first
 * (test/global-setup.ts).
 */
export const catalogOf = (
  manifests: readonly ConnectorManifest[],
  record: ContractRecord = {}
): Map<string, Map<string, CatalogAction>> => {
  const catalog = new Map<string, Map<string, CatalogAction>>();
  for (const manifest of manifests) {
    for (const [contract, served] of generatedContracts(
      manifest,
      majorsOf(record, manifest)
    )) {
      const actions = new Map<string, CatalogAction>();
      for (const [action, { declared }] of served) {
        const input = readContractSchema(
          JSON.stringify(declared.contract.input)
        );
        const output = readContractSchema(
          JSON.stringify(declared.contract.output)
        );
        if (input !== undefined && output !== undefined) {
          actions.set(action, { input: input.schema, output: output.schema });
        }
      }
      if (actions.size > 0) {
        catalog.set(contract, actions);
      }
    }
  }
  return catalog;
};

/**
 * Each native tool's class, by its connector's provider, then its name, as
 * its manifest declares it (`toolClassOf`). Two connectors of one provider
 * declaring the same tool would leave its class ambiguous: refused.
 */
export const toolClassesOf = (
  manifests: readonly ConnectorManifest[]
): Map<string, Map<string, ToolClass>> => {
  const classes = new Map<string, Map<string, ToolClass>>();
  // A connector serving its vendor's MCP server isn't native: connect
  // classes its connections' tools from its server's list, by the rules.
  for (const { name, provider, actions } of manifests.filter(
    ({ mcp }) => mcp === undefined
  )) {
    const tools = classes.get(provider) ?? new Map<string, ToolClass>();
    for (const [tool, action] of Object.entries(actions)) {
      if (tools.has(tool)) {
        throw new Error(
          `${name} declares ${tool}, which another ${provider} connector declares too`
        );
      }
      tools.set(tool, toolClassOf(action));
    }
    classes.set(provider, tools);
  }
  return classes;
};

/** What a tool that answers one item answers: its content, or a file's. */
export type ItemRead = "item" | "file";

/**
 * Each native tool that answers one item's content (`answersItem`), by its
 * connector's provider, then its name: `file` when that content is a
 * file's (`answersFile`), read as text only when asked.
 */
export const itemReadsOf = (
  manifests: readonly ConnectorManifest[]
): Map<string, Map<string, ItemRead>> => {
  const reads = new Map<string, Map<string, ItemRead>>();
  for (const { provider, actions } of manifests) {
    const tools = reads.get(provider) ?? new Map<string, ItemRead>();
    for (const [tool, action] of Object.entries(actions)) {
      if (action.answersItem === true) {
        tools.set(tool, action.answersFile === true ? "file" : "item");
      }
    }
    if (tools.size > 0) {
      reads.set(provider, tools);
    }
  }
  return reads;
};

/**
 * Each native connector's syncs (native sync, GRA-1758), by its provider:
 * the names of the feeds it can list and follow the changes of. A
 * provider with none is in none.
 */
export const syncsOf = (
  manifests: readonly ConnectorManifest[]
): Map<string, Set<string>> => {
  const syncs = new Map<string, Set<string>>();
  for (const { provider, syncs: feeds = {} } of manifests) {
    const names = syncs.get(provider) ?? new Set<string>();
    for (const feed of Object.keys(feeds)) {
      names.add(feed);
    }
    if (names.size > 0) {
      syncs.set(provider, names);
    }
  }
  return syncs;
};

/**
 * Each native connector's declared syncs of the Brain's items (an event
 * that is a sync whose record is `brainItem`), by its provider: their
 * types as connect names them (`<connector>/<event>`). A provider with
 * none is in none.
 */
export const brainSyncsOf = (
  manifests: readonly ConnectorManifest[]
): Map<string, Set<string>> => {
  const syncs = new Map<string, Set<string>>();
  for (const { name, provider, events = {} } of manifests) {
    const types = syncs.get(provider) ?? new Set<string>();
    for (const [event, { sync, record }] of Object.entries(events)) {
      if (sync === true && record === "brainItem") {
        types.add(`${name}/${event}`);
      }
    }
    if (types.size > 0) {
      syncs.set(provider, types);
    }
  }
  return syncs;
};

/** A native mail tool, as core holds it to the mail rules. */
export interface MailTool {
  readonly mailbox: string | null;
  readonly recipients: readonly string[];
}

/**
 * Each native tool that reads, changes or sends email (its manifest's
 * `mail`), by its connector's provider, then its name: the input
 * property its mailbox is in (its resource), and the input properties
 * holding the addresses it mails, none for one that mails no one.
 */
export const mailToolsOf = (
  manifests: readonly ConnectorManifest[]
): Map<string, Map<string, MailTool>> => {
  const mailTools = new Map<string, Map<string, MailTool>>();
  for (const { provider, actions } of manifests) {
    const tools = mailTools.get(provider) ?? new Map<string, MailTool>();
    for (const [tool, { mail, resource }] of Object.entries(actions)) {
      if (mail !== undefined) {
        tools.set(tool, {
          mailbox: resource,
          recipients: mail === true ? [] : mail.recipients,
        });
      }
    }
    if (tools.size > 0) {
      mailTools.set(provider, tools);
    }
  }
  return mailTools;
};
/**
 * The kind of tenant each native connector's sign-in is pinned to
 * (`tenant`, runtime/connector's sign-in.ts), by its provider: core gives
 * it the organization's own tenant of that kind from its sign-in config
 * (connections.ts `tenantOf`). A provider whose sign-in isn't pinned is in
 * none.
 */
export const tenantsOf = (
  manifests: readonly ConnectorManifest[]
): Map<string, string> =>
  new Map(
    manifests.flatMap(({ provider, signIn }) =>
      signIn?.kind === "oauth2" && signIn.tenant !== undefined
        ? [[provider, signIn.tenant] as const]
        : []
    )
  );

/** Orders keys by their code units, as the same on every machine. */
const byCodeUnits = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};

const byKey = <T>(map: ReadonlyMap<string, T>): [string, T][] =>
  [...map].toSorted(([a], [b]) => byCodeUnits(a, b));

/** A table of `{ provider: { tool: value } }` as TypeScript source. */
const tableSource = (
  table: ReadonlyMap<string, ReadonlyMap<string, string>>
): string =>
  byKey(table)
    .map(([provider, tools]) => {
      const lines = byKey(tools).map(
        ([tool, value]) =>
          `    ${JSON.stringify(tool)}: ${JSON.stringify(value)},`
      );
      return `  ${JSON.stringify(provider)}: {\n${lines.join("\n")}\n  },`;
    })
    .join("\n");

/** A table of `{ provider: [name, …] }` as TypeScript source. */
const listSource = (table: ReadonlyMap<string, ReadonlySet<string>>): string =>
  byKey(table)
    .map(
      ([provider, names]) =>
        `  ${JSON.stringify(provider)}: [${[...names]
          .toSorted(byCodeUnits)
          .map((name) => JSON.stringify(name))
          .join(", ")}],`
    )
    .join("\n");

/** The source of src/native-tool-classes.gen.ts for `classes`, `itemReads`, `mailTools`, `syncs`, `brainSyncs` and `tenants`. */
const toolClassesSource = (
  classes: ReadonlyMap<string, ReadonlyMap<string, ToolClass>>,
  itemReads: ReadonlyMap<string, ReadonlyMap<string, ItemRead>>,
  mailTools: ReadonlyMap<string, ReadonlyMap<string, MailTool>>,
  syncs: ReadonlyMap<string, ReadonlySet<string>>,
  brainSyncs: ReadonlyMap<string, ReadonlySet<string>>,
  tenants: ReadonlyMap<string, string>
): string =>
  `// Generated by Grasp from the native connectors of this release (apps/core/build-connector-catalog.ts).
// Don't edit it: \`vp run -r typegen\` makes it again, and CI refuses it stale.

/**
 * Each native connector tool's class (\`toolClassOf\`), by its connector's
 * provider, then the tool's name. Core reads and checks it in
 * tool-classes.ts.
 */
export const nativeToolClasses: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
${tableSource(classes)}
};

/**
 * Each native connector tool that answers one item's content
 * (\`answersItem\`), by its connector's provider, then the tool's name:
 * \`file\` when that content is a file's (\`answersFile\`). Core keeps
 * what such a tool reads of a person's own things in the Brain
 * (connection-capture.ts).
 */
export const nativeItemReads: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
${tableSource(itemReads)}
};

/**
 * Each native tool that reads, changes or sends email (its manifest's
 * \`mail\`), by its connector's provider, then its name: the input
 * property its mailbox is in (its resource), and the input properties
 * holding the addresses it mails. Core holds them to the mail rules: the shared-mailbox
 * pointer (tool-classes.ts), a card's word that the turn read mail
 * (channels/held.ts) and a run's mail stamps (workflows/mail-stamps.ts).
 */
export const nativeMailTools: Readonly<
  Record<
    string,
    Readonly<
      Record<
        string,
        {
          readonly mailbox: string | null;
          readonly recipients: readonly string[];
        }
      >
    >
  >
> = {
${byKey(mailTools)
  .map(([provider, tools]) => {
    const lines = byKey(tools).map(
      ([tool, value]) =>
        `    ${JSON.stringify(tool)}: ${JSON.stringify(value)},`
    );
    return `  ${JSON.stringify(provider)}: {\n${lines.join("\n")}\n  },`;
  })
  .join("\n")}
};

/**
 * Each native connector's syncs, by its provider: the feeds it can list
 * and follow the changes of. Core reads each of them (brain-sync.ts
 * \`takesBrainSync\`).
 */
export const nativeSyncs: Readonly<Record<string, readonly string[]>> = {
${listSource(syncs)}
};

/**
 * Each native connector's declared syncs of the Brain's items, by its
 * provider: their types (\`<connector>/<event>\`). Core reads those it
 * takes (brain-sync.ts \`takesBrainSync\`).
 */
export const nativeBrainSyncs: Readonly<Record<string, readonly string[]>> = {
${listSource(brainSyncs)}
};

/**
 * The kind of tenant each native connector's sign-in is pinned to, by its
 * provider: \`guid\`, an Entra tenant ID; \`domain\`, a hosted domain. Its
 * providers are the release's suites (runtime/connector's \`isSuite\`,
 * connections.ts \`isSuiteProvider\`). Core gives their connections the
 * organization's own (connections.ts \`tenantOf\`).
 */
export const nativeTenants: Readonly<Record<string, "guid" | "domain">> = {
${byKey(tenants)
  .map(
    ([provider, kind]) =>
      `  ${JSON.stringify(provider)}: ${JSON.stringify(kind)},`
  )
  .join("\n")}
};
`;

if (import.meta.main) {
  const manifests = await connectorManifests(connectorEntries());
  const previous = recordAtBase(repository, process.env.GITHUB_EVENT_NAME);
  const record = settled(
    previous,
    nextContractRecord(previous, manifests),
    onBreak
  );
  writeFileSync(contractRecordFile, contractRecordText(record));
  writeFileSync(
    catalogFile,
    connectorCatalogSource(catalogOf(manifests, record))
  );
  writeFileSync(
    classesFile,
    toolClassesSource(
      toolClassesOf(manifests),
      itemReadsOf(manifests),
      mailToolsOf(manifests),
      syncsOf(manifests),
      brainSyncsOf(manifests),
      tenantsOf(manifests)
    )
  );
}
