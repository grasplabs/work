import { canSignInAgain } from "@grasp-os/shared/connect";
import type { CatalogTool, ListedConnection } from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowLabel } from "@grasp-os/shared/workflow-resources";
import type { ConnectionWorkflows } from "@grasp-os/shared/workflows";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import { formatDate } from "../format.ts";
import type { App, AppConnection } from "./app/model.ts";
import { rollUp } from "./app/state.ts";
import { useAppIntegrationWords } from "./app/words.ts";
import type { AppIntegrationWords } from "./app/words.ts";
import { fixOf } from "./fix.ts";
import { groupLabel } from "./groups.ts";
import { aboutOf } from "./integration-facts.ts";
import type { Integration } from "./integrations.ts";
import { reliedOnLapsed, workflowsOf } from "./integrations.ts";
import { ProviderMark } from "./provider-mark.tsx";
import type { MarkSize } from "./provider-mark.tsx";
import { appToolsOf } from "./tool-choices.ts";

// An integration as its app parts draw it (app/, #2503's library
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
  integration: Integration,
  uses?: readonly ConnectionWorkflows[]
): ListedConnection | undefined => {
  const lapsed = integration.connections.find(
    ({ status }) => status === "needs_reauth"
  );
  if (lapsed !== undefined && reliedOnLapsed(integration, uses)) {
    return lapsed;
  }
  return (
    integration.connections.find(({ status }) => status === "active") ??
    integration.connections[0]
  );
};

/** How a connection stands for the parts: it works, sign in again, or connect it anew. */
const appStateOf = (
  connection: ListedConnection,
  integration: Integration,
  identity: Pick<Identity, "role">
): AppConnection["state"] => {
  if (connection.status === "active") {
    return "works";
  }
  return fixOf(integration, identity) === "sign-in" ? "sign-in" : "reconnect";
};

/**
 * How one account stands on its own row, as its own buttons do: it works,
 * this person signs in to it again, or it is connected anew.
 */
const rowStateOf = (
  connection: ListedConnection,
  integration: Integration,
  identity: Pick<Identity, "role">
): AppConnection["state"] => {
  if (connection.status === "active") {
    return "works";
  }
  return canSignInAgain(connection, integration, identity)
    ? "sign-in"
    : "reconnect";
};

/** A promise's value once it settles, for as long as it is the promise given; undefined until then. */
export const useSettled = <T,>(
  promise: Promise<T> | undefined
): T | undefined => {
  const [settled, setSettled] = useState<{ promise: Promise<T>; value: T }>();
  useEffect(() => {
    let live = true;
    const settle = async (given: Promise<T>): Promise<void> => {
      const value = await given;
      if (live) {
        setSettled({ promise: given, value });
      }
    };
    if (promise !== undefined) {
      void settle(promise);
    }
    return () => {
      live = false;
    };
  }, [promise]);
  return settled?.promise === promise ? settled?.value : undefined;
};

/** What an app's parts are given besides the integration. */
interface AppOptions {
  /** Its tools, once read; none before, or for an app the catalog doesn't list. */
  tools?: readonly CatalogTool[] | undefined;
  /** Which workflows use each connection, once read. */
  uses?: readonly ConnectionWorkflows[] | undefined;
  /**
   * The connection whose tools are shown, where a change of them goes to
   * it (an admin's page); else the one the parts speak of.
   */
  toolsOf?: ListedConnection | undefined;
  /** The mark's size: `sm` on a tile, `default` in the panel, `lg` on the page. */
  size: MarkSize;
}

/** The parts' App for an integration, in this person's words. */
export const useAppOf = (identity: Pick<Identity, "role" | "userId">) => {
  const { t } = useLingui();
  return (
    integration: Integration,
    { tools, uses, toolsOf, size }: AppOptions
  ): App => {
    const primary = primaryOf(integration, uses);
    // Each account, in its own state: the page's rows.
    const rows = integration.connections.map((each): AppConnection => ({
      id: each.id,
      account: each.accountName ?? integration.name,
      ...(each.accountName === null ? {} : { signedInAs: each.accountName }),
      forWhom: each.scope === "shared" ? "everyone" : "you",
      by:
        each.connectedBy === identity.userId
          ? t`You`
          : (each.connectedByName ?? t`Someone no longer here`),
      on: formatDate(each.createdAt),
      state: rowStateOf(each, integration, identity),
    }));
    const row = rows.find(({ id }) => id === primary?.id);
    // The one the company relies on, when it ran out, says how to fix it
    // (`fixOf`); else every account counts: one that ran out beside one that
    // works needs someone.
    const connection: AppConnection | undefined =
      row === undefined || primary === undefined
        ? undefined
        : {
            ...row,
            state:
              primary.status === "active"
                ? (rollUp(rows.map(({ state }) => state)) ?? row.state)
                : appStateOf(primary, integration, identity),
          };
    const workflows =
      uses === undefined
        ? undefined
        : workflowsOf(integration, uses).map((workflow) => ({
            // The name people gave it, else its key.
            name: workflowLabel(workflow),
            kind: "workflow" as const,
            href: `/workflows/${encodeURIComponent(workflow.id)}`,
          }));
    return {
      id: integration.key,
      name: integration.name,
      mark: (
        <ProviderMark
          id={integration.id}
          logo={integration.logo}
          name={integration.name}
          size={size}
        />
      ),
      ...(integration.logo === null ? {} : { markSrc: integration.logo }),
      description: aboutOf(integration) ?? "",
      ...(tools === undefined
        ? {}
        : {
            tools: appToolsOf(
              tools,
              integration,
              toolsOf ?? primary,
              t`No longer offered`
            ),
            // A connector's or a suite's choices are each connection's,
            // read on its page (app-page.tsx): counts alone here.
            ...(integration.source === "composio" ? {} : { chosen: false }),
          }),
      ...(integration.toolCount === undefined
        ? {}
        : { toolCount: integration.toolCount }),
      ...(connection === undefined ? {} : { connection }),
      ...(rows.length === 0 ? {} : { connections: rows }),
      ...(workflows === undefined ? {} : { workflows }),
    };
  };
};

/**
 * A tile's own words, where its one fact says more than the part's: a
 * hidden app is not offered; one the company built says so, its tools
 * counted where it opens; one without a tool count is of its kind; a
 * Composio app says how many of its tools its admin allowed; and an app
 * that stopped working which this person can't connect again waits for an
 * admin.
 */
export const useTileWords = (identity: Pick<Identity, "role">) => {
  const { t, i18n } = useLingui();
  const words = useAppIntegrationWords();
  return (
    integration: Integration,
    uses?: readonly ConnectionWorkflows[]
  ): Partial<AppIntegrationWords> => {
    const primary = primaryOf(integration, uses);
    if (primary === undefined) {
      if (integration.listed && !integration.offered) {
        return { tools: () => t`Not offered` };
      }
      if (integration.companyBuilt === true) {
        return { tools: () => t`Built by your company` };
      }
      return integration.toolCount === undefined
        ? { tools: () => i18n._(groupLabel[integration.group]) }
        : {};
    }
    if (
      primary.status === "needs_reauth" &&
      fixOf(integration, identity) === "none"
    ) {
      return { needsConnect: t`Waiting for an admin` };
    }
    const allowed = primary.offeredTools ?? primary.tools;
    return integration.source === "composio" &&
      allowed !== undefined &&
      integration.toolCount !== undefined
      ? { works: words.allowed(allowed.length, integration.toolCount) }
      : {};
  };
};
