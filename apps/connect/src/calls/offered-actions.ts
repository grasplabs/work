import {
  generatedContracts,
  readContractSchema,
} from "@grasp-os/runtime/connector";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import type { OfferedAction } from "@grasp-os/shared/connector-contracts";
import { catalogOperationPattern } from "@grasp-os/shared/workflow-resources";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { listedRecords } from "../connectors/bundled-connectors.ts";
import { manifestFor } from "../connectors/connector-lookup.ts";
import { listConnections } from "../credentials/oauth.ts";
import { connections } from "../db/schema.ts";
import { connectorContractId, listedActions } from "../mcp/mcp-connectors.ts";
import { suiteBlockedOf } from "./tool-choices.ts";

// The actions a workflow's builder may pick from (core's
// workflows/actions.ts), from what describes each app already: a native
// app's from its connector's manifest, connected or not, and a
// connector's from its server's list as kept, which only a connection
// has: a shared one, never a person's own, whose server may answer their
// account with what is theirs. A native app's are the release's whoever
// connected it, so a person's own connection to one counts. No list of actions is kept here. It says what there is; whether a
// workflow may call one is its binding's approval, and every call is
// checked again (call.ts). A client's own connector isn't offered: its
// schemas may hold patterns nobody reviewed in this repository, so no
// catalog contract takes them (connectors/contracts.ts `nativeOperation`).

/** Most characters of an action's description a builder is shown. */
const shownChars = 500;

/** Whether a catalog contract can hold `action`, each value of it checked exactly. */
const isCheckable = (action: string, input: string, output: string): boolean =>
  catalogOperationPattern.test(action) &&
  readContractSchema(input) !== undefined &&
  readContractSchema(output) !== undefined;

/** The start of `description`; a character the cut splits reads U+FFFD. */
const shown = (description: string): string =>
  description.slice(0, shownChars).toWellFormed();

/** The native apps' actions, each with those of `active` that reach it. */
const nativeActions = async (
  env: Env,
  active: ReadonlyMap<string, readonly string[]>
): Promise<OfferedAction[]> => {
  const apps = await Promise.all(
    listedRecords().map(async ({ provider, server }) => {
      const [connector, blocked] = await Promise.all([
        manifestFor(env, server),
        suiteBlockedOf(env.DB, provider),
      ]);
      if (connector === undefined) {
        return [];
      }
      const { manifest } = connector;
      return [...generatedContracts(manifest)].flatMap(([contract, served]) =>
        [...served.values()]
          .filter(({ tool }) => !blocked.has(tool))
          .map(({ tool, declared }): OfferedAction => ({
            source: "native",
            connector: provider,
            app: manifest.title ?? provider,
            contract,
            action: tool,
            description: shown(declared.description),
            readOnly: declared.readOnly,
            ...(declared.answersFile === true ? { answersFile: true } : {}),
            ...(declared.takesFiles === true ? { takesFiles: true } : {}),
            connections: [...(active.get(provider) ?? [])],
            checkable: isCheckable(
              tool,
              JSON.stringify(declared.contract.input),
              JSON.stringify(declared.contract.output)
            ),
          }))
      );
    })
  );
  return apps.flat();
};

/** The actions of `person`'s choice, as `ConnectApi.offeredActions` describes them. */
export const offeredActions = async (
  env: Env,
  person: ConnectionPerson,
  later: (work: Promise<unknown>) => void
): Promise<OfferedAction[]> => {
  const listed = await listConnections(env, person);
  const active = listed.filter(({ status }) => status === "active");
  const native = new Map<string, string[]>();
  for (const { source, provider, id } of active) {
    if (source === "native") {
      native.set(provider, [...(native.get(provider) ?? []), id]);
    }
  }
  // The company's alone: what a server lists to one person's account is
  // theirs, and an action of it becomes a contract every builder may read.
  const reached = active.filter(
    ({ source, scope }) => source === "connector" && scope === "shared"
  );
  // By ID, in as many reads as D1's 100 bound values take.
  const batches: string[][] = [];
  for (let at = 0; at < reached.length; at += 100) {
    batches.push(reached.slice(at, at + 100).map(({ id }) => id));
  }
  const rows = await Promise.all(
    batches.map(
      async (ids) =>
        await drizzle(env.DB)
          .select()
          .from(connections)
          .where(inArray(connections.id, ids))
    )
  );
  const rowOf = new Map(rows.flat().map((row) => [row.id, row]));
  const lists = await Promise.all(
    reached.map(async ({ id, name, provider }) => {
      const row = rowOf.get(id);
      if (row === undefined) {
        return [];
      }
      const tools = await listedActions(env, row, later);
      return tools.map((tool) => ({
        ...tool,
        app: name,
        connector: provider,
        contract: connectorContractId(row.server),
        connection: id,
      }));
    })
  );
  // One entry an action of a connector, whichever of its connections list it.
  // A connection whose schema is checkable wins over one whose schema isn't,
  // and stands first so preparing the action reads from a connection that serves it.
  const found = new Map<string, OfferedAction>();
  for (const tool of lists.flat()) {
    const key = JSON.stringify([tool.connector, tool.name]);
    const checkable =
      tool.served !== undefined &&
      isCheckable(tool.name, tool.served.input, tool.served.output);
    const known = found.get(key);
    if (known !== undefined) {
      if (checkable && !known.checkable) {
        found.set(key, {
          source: "connector",
          connector: tool.connector,
          app: tool.app,
          contract: tool.contract,
          action: tool.name,
          description: shown(tool.description),
          readOnly: tool.readOnly,
          connections: [tool.connection, ...known.connections],
          checkable: true,
        });
      } else {
        known.connections.push(tool.connection);
      }
      continue;
    }
    found.set(key, {
      source: "connector",
      connector: tool.connector,
      app: tool.app,
      contract: tool.contract,
      action: tool.name,
      description: shown(tool.description),
      readOnly: tool.readOnly,
      connections: [tool.connection],
      checkable,
    });
  }
  return [...(await nativeActions(env, native)), ...found.values()];
};
