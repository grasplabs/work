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
 * It also writes what core knows of the native connectors
 * (src/connections/native-connectors.gen.ts), from the same manifests: each
 * tool's class, which core checks the chat's agent's calls against
 * (src/connections/tool-classes.ts), the tools that read an item, the mail
 * tools, the Brain's syncs and the sign-ins that name a company's tenant.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";

import {
  generatedContracts,
  readContractSchema,
} from "@grasp-os/runtime/connector";
import type { ConnectorManifest } from "@grasp-os/runtime/connector";
import { connectorCatalogSource } from "@grasp-os/runtime/host";
import type { CatalogAction } from "@grasp-os/runtime/host";
import { mailboxOf, toolClassOf } from "@grasp-os/shared/tool-classes";
import type { ToolClass } from "@grasp-os/shared/tool-classes";

import { connectorEntries, connectorManifests } from "../../connect/build.ts";

const catalogFile = path.join(
  import.meta.dirname,
  "../../../packages/runtime/src/app/connector-catalog.gen.ts"
);

/** What core knows of the native connectors (see the top of this file). */
const nativeConnectorsFile = path.join(
  import.meta.dirname,
  "../src/connections/native-connectors.gen.ts"
);

/**
 * Every generated contract of the connectors of `manifests`, by its
 * actions: the release's here, and core's tests' (test/global-setup.ts).
 */
export const catalogOf = (
  manifests: readonly ConnectorManifest[]
): Map<string, Map<string, CatalogAction>> => {
  const catalog = new Map<string, Map<string, CatalogAction>>();
  for (const manifest of manifests) {
    for (const [contract, served] of generatedContracts(manifest)) {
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
const toolClassesOf = (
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
type ItemRead = "item" | "file";

/**
 * Each native tool that answers one item's content (`answersItem`), by its
 * connector's provider, then its name: `file` when that content is a
 * file's (`answersFile`), read as text only when asked.
 */
const itemReadsOf = (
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
 * Each native connector's declared syncs of the Brain's items (an event
 * that is a sync whose record is `brainItem`), by its provider: their
 * types as connect names them (`<connector>/<event>`). A provider with
 * none is in none.
 */
const brainSyncsOf = (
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
interface MailTool {
  readonly mailbox: string | null;
  readonly place?: string;
  readonly recipients: readonly string[];
}

/**
 * Each native tool that reads, changes or sends email (its manifest's
 * `mail`), by its connector's provider, then its name: the input
 * property its mailbox is in (its resource), and the input properties
 * holding the addresses it mails, none for one that mails no one. A tool
 * that a sync reads the places of the connection's own account with
 * (`places`, `listed`) takes no mailbox: its resource is such a `place`, a
 * folder of the account's one mailbox.
 */
const mailToolsOf = (
  manifests: readonly ConnectorManifest[]
): Map<string, Map<string, MailTool>> => {
  const mailTools = new Map<string, Map<string, MailTool>>();
  for (const { provider, actions, events = {} } of manifests) {
    const tools = mailTools.get(provider) ?? new Map<string, MailTool>();
    const ofOwnPlaces = new Set(
      Object.values(events).flatMap(({ action, places }) =>
        places?.kind === "listed" ? [action] : []
      )
    );
    for (const [tool, declared] of Object.entries(actions)) {
      const mailbox = mailboxOf(declared);
      if (mailbox !== undefined) {
        tools.set(tool, {
          ...(mailbox !== null && ofOwnPlaces.has(tool)
            ? { mailbox: null, place: mailbox }
            : { mailbox }),
          recipients:
            declared.mail === undefined || declared.mail === true
              ? []
              : declared.mail.recipients,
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
 * (connections/provider-tenant.ts `tenantOf`). A provider whose sign-in isn't
 * pinned is in none.
 */
const tenantsOf = (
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

/**
 * The source of src/connections/native-connectors.gen.ts for `classes`,
 * `itemReads`, `mailTools`, `brainSyncs` and `tenants`.
 */
const nativeConnectorsSource = (
  classes: ReadonlyMap<string, ReadonlyMap<string, ToolClass>>,
  itemReads: ReadonlyMap<string, ReadonlyMap<string, ItemRead>>,
  mailTools: ReadonlyMap<string, ReadonlyMap<string, MailTool>>,
  brainSyncs: ReadonlyMap<string, ReadonlySet<string>>,
  tenants: ReadonlyMap<string, string>
): string =>
  `// Generated by Grasp from the native connectors of this release (apps/core/typegen/generate-connector-catalog.ts).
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
 * (captures/capture.ts).
 */
export const nativeItemReads: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
${tableSource(itemReads)}
};

/**
 * Each native tool that reads, changes or sends email (its manifest's
 * \`mail\`), by its connector's provider, then its name: the input
 * property its mailbox is in (its resource), null for one that takes none,
 * the one the \`place\` of it is in that a sync reads by, such as a folder,
 * and the input properties holding the addresses it mails. Core holds them
 * to the mail rules: the shared-mailbox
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
          readonly place?: string;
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
 * Each native connector's declared syncs of the Brain's items, by its
 * provider: their types (\`<connector>/<event>\`). Core reads those it
 * takes (brain/sync/taken.ts \`takesBrainSync\`).
 */
export const nativeBrainSyncs: Readonly<Record<string, readonly string[]>> = {
${listSource(brainSyncs)}
};

/**
 * The kind of tenant each native connector's sign-in is pinned to, by its
 * provider: \`guid\`, an Entra tenant ID; \`domain\`, a hosted domain. Its
 * providers are the release's suites (runtime/connector's \`isSuite\`,
 * tool-classes.ts \`isSuiteProvider\`). Core gives their connections the
 * organization's own (provider-tenant.ts \`tenantOf\`).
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
  writeFileSync(catalogFile, connectorCatalogSource(catalogOf(manifests)));
  writeFileSync(
    nativeConnectorsFile,
    nativeConnectorsSource(
      toolClassesOf(manifests),
      itemReadsOf(manifests),
      mailToolsOf(manifests),
      brainSyncsOf(manifests),
      tenantsOf(manifests)
    )
  );
}
