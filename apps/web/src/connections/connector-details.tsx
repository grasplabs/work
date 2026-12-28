import { canSignInAgain } from "@grasp-os/shared/connections";
import type { ListedConnection } from "@grasp-os/shared/connections";
import type { CatalogTool } from "@grasp-os/shared/connector-catalog";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowLabel } from "@grasp-os/shared/workflow-resources";
import type { ConnectionWorkflows } from "@grasp-os/shared/workflows";
import { useLingui } from "@lingui/react/macro";

import { formatDate } from "../format.ts";
import { sentenceOf } from "./connector-facts.ts";
import type {
  ConnectorAccount,
  ConnectorDetails,
} from "./connector-page/model.ts";
import { rollUp } from "./connector-page/state.ts";
import type { Connector } from "./connectors.ts";
import { reliedOnLapsed, workflowsOf } from "./connectors.ts";
import { ProviderMark } from "./provider-mark.tsx";
import type { MarkSize } from "./provider-mark.tsx";
import { fixOf } from "./reconnect-options.ts";
import { connectorToolsOf } from "./tool-choices.ts";

// A connector as its parts draw it (connector-page/, #2503's library
// block): its mark at the size the part shows it, what it
// is for, its tools and what Grasp may do with each, the connection the
// company relies on, and the workflows that use it. Where that
// connection stands comes from the one rule the header card, the tiles,
// the panel and the page share (`fixOf`): it works, this person can sign
// in to it again, or it has to be connected anew.

/**
 * The connection an app's parts speak of: the one the company relies on
 * when that lapsed, else the first that works, else the newest.
 */
const primaryOf = (
  connector: Connector,
  uses?: readonly ConnectionWorkflows[]
): ListedConnection | undefined => {
  const lapsed = connector.connections.find(
    ({ status }) => status === "needs_reauth"
  );
  if (lapsed !== undefined && reliedOnLapsed(connector, uses)) {
    return lapsed;
  }
  return (
    connector.connections.find(({ status }) => status === "active") ??
    connector.connections[0]
  );
};

/** How a connection stands for the parts: it works, sign in again, or connect it anew. */
const connectorStateOf = (
  connection: ListedConnection,
  connector: Connector,
  identity: Pick<Identity, "role">
): ConnectorAccount["state"] => {
  if (connection.status === "active") {
    return "works";
  }
  return fixOf(connector, identity) === "sign-in" ? "sign-in" : "reconnect";
};

/**
 * How one account stands on its own row, as its own buttons do: it works,
 * this person signs in to it again, or it is connected anew.
 */
const rowStateOf = (
  connection: ListedConnection,
  connector: Connector,
  identity: Pick<Identity, "role">
): ConnectorAccount["state"] => {
  if (connection.status === "active") {
    return "works";
  }
  return canSignInAgain(connection, connector, identity)
    ? "sign-in"
    : "reconnect";
};

/**
 * How an app stands for this person, as its parts say it: the connection
 * the company relies on, when it ran out, by how it is fixed (`fixOf`);
 * else every account counts, and one that ran out beside one that works
 * needs someone. Undefined with no account. The one rule the Connectors
 * row, the panel and the page read.
 */
export const connectorStateFor = (
  connector: Connector,
  identity: Pick<Identity, "role">,
  uses?: readonly ConnectionWorkflows[]
): ConnectorAccount["state"] | undefined => {
  const primary = primaryOf(connector, uses);
  if (primary === undefined) {
    return undefined;
  }
  return primary.status === "active"
    ? rollUp(
        connector.connections.map((each) =>
          rowStateOf(each, connector, identity)
        )
      )
    : connectorStateOf(primary, connector, identity);
};

/** What an app's parts are given besides the connector. */
interface DetailsOptions {
  /** Its tools, once read; none before, or for an app the catalog doesn't list. */
  tools?: readonly CatalogTool[] | undefined;
  /** Which workflows use each connection, once read. */
  uses?: readonly ConnectionWorkflows[] | undefined;
  /** The mark's size: `sm` on a tile, `default` in the panel, `lg` on the page. */
  size: MarkSize;
}

/** What the parts draw of a connector, in this person's words. */
export const useConnectorDetails = (
  identity: Pick<Identity, "role" | "userId">
) => {
  const { t } = useLingui();
  return (
    connector: Connector,
    { tools, uses, size }: DetailsOptions
  ): ConnectorDetails => {
    const primary = primaryOf(connector, uses);
    // Each account, in its own state: the page's rows.
    const rows = connector.connections.map((each): ConnectorAccount => ({
      id: each.id,
      account: each.accountName ?? connector.name,
      ...(each.accountName === null ? {} : { signedInAs: each.accountName }),
      forWhom: each.scope === "shared" ? "company" : "you",
      by:
        each.connectedBy === identity.userId
          ? t`You`
          : (each.connectedByName ?? t`Someone no longer here`),
      on: formatDate(each.createdAt),
      state: rowStateOf(each, connector, identity),
    }));
    const row = rows.find(({ id }) => id === primary?.id);
    const connection: ConnectorAccount | undefined =
      row === undefined
        ? undefined
        : {
            ...row,
            state: connectorStateFor(connector, identity, uses) ?? row.state,
          };
    const workflows =
      uses === undefined
        ? undefined
        : workflowsOf(connector, uses).map((workflow) => ({
            // The name people gave it, else its key.
            name: workflowLabel(workflow),
            id: workflow.id,
          }));
    return {
      id: connector.key,
      name: connector.name,
      mark: (
        <ProviderMark
          id={connector.id}
          logo={connector.logo}
          name={connector.name}
          size={size}
        />
      ),
      description: sentenceOf(connector),
      ...(tools === undefined
        ? {}
        : {
            tools: connectorToolsOf(tools, connector.id),
            // A connector's or a suite's choices are each connection's,
            // read on its page (connector-page.tsx): counts alone here.
            chosen: false,
          }),
      ...(connection === undefined ? {} : { connection }),
      ...(rows.length === 0 ? {} : { connections: rows }),
      ...(workflows === undefined ? {} : { workflows }),
    };
  };
};
