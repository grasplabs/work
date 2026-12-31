import { canConnect } from "@grasp-os/shared/connector-catalog";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import type { Connector } from "./connectors.ts";
import { descriptionOf } from "./descriptions.ts";
import { groupLabel } from "./groups.ts";

// What the Connectors pages say about one app, in the same words
// wherever they say it: what it is for, and why this person can't connect
// it.

/**
 * Whether an admin turned `connector` off for the organization, so no one
 * can use it: never one the catalog doesn't list, whose accounts go on.
 */
export const isTurnedOff = (connector: Connector): boolean =>
  connector.listed && !connector.offered;

/** Whether `connector` is listed in the catalog, not connected, and not offered to the organization. */
export const isNotOffered = (connector: Connector): boolean =>
  connector.connections.length === 0 && isTurnedOff(connector);

/** What a grayed-out, non-offered connector says on hover or focus. */
export const useNotOfferedTip = (identity: Pick<Identity, "role">): string => {
  const { t } = useLingui();
  return isAdmin(identity.role)
    ? t`Not offered in your company yet. Open to enable it.`
    : t`Not offered in your company. Ask an admin to enable it.`;
};

/** The translated catalog category. Unclassified entries have no label. */
export const categoryOf = (connector: Connector): string | undefined =>
  connector.group === "Other" ? undefined : i18n._(groupLabel[connector.group]);

/** What the app is for, in a short tagline for list rows where there is one, else its kind. */
export const aboutOf = (connector: Connector): string | undefined =>
  descriptionOf(connector) ?? categoryOf(connector);

/**
 * What the app is for, always in a sentence, for its own page: its own
 * where it has one, else what Grasp does with an app of its kind. Read
 * when rendering, so it follows the page's language.
 */
export const sentenceOf = (connector: Connector): string => {
  const said = descriptionOf(connector)?.trim();
  if (said !== undefined && said !== "") {
    return said;
  }
  const app = connector.name;
  return connector.source === "connector"
    ? i18n._(
        msg`Use ${app} in Grasp through its connected tools. Grasp reads on its own and asks before making changes.`
      )
    : i18n._(
        msg`Use ${app} in Grasp to read data and take approved actions directly from chat.`
      );
};

/**
 * Why this person can't connect it, where no one can: an entry not
 * offered, which stops every use of the accounts connected to it too. That
 * an admin connects it, the page says itself (connector-page.tsx).
 */
export const useWhyNoConnect = () => {
  const { t } = useLingui();
  return (connector: Connector, identity: Identity): string | undefined => {
    if (canConnect(connector, identity)) {
      return undefined;
    }
    // An app the catalog doesn't list can't be offered: its own notice says so.
    if (isTurnedOff(connector)) {
      if (connector.connections.length === 0) {
        return isAdmin(identity.role)
          ? t`It isn't offered to your company yet: offer it before connecting it.`
          : t`It isn't offered to your company.`;
      }
      return isAdmin(identity.role)
        ? t`This connector is turned off for your company, so no one can use it. Turn on Team access in its settings to use it again.`
        : t`This connector is turned off for your company, so no one can use it. An admin can turn it on again.`;
    }
    return undefined;
  };
};
