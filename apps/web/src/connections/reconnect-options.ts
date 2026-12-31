import type { Identity } from "@grasp-os/shared/rpc";

import { canReconnect } from "./connect-dialog.tsx";
import { mayDisconnect } from "./connection-list.tsx";
import type { Connector } from "./connectors.ts";

/**
 * What this person can do about an app whose connection ran out, as core
 * decides it: sign in again (their own, or a shared Microsoft or Google
 * one for an admin); disconnect one that
 * can't be signed in to again here (an app at an address of the company's
 * own, one no longer offered), theirs or, for an admin, a shared one, from
 * its Manage menu, and connect it again; or nothing, when only an admin
 * can.
 */
type Fix = "sign-in" | "disconnect" | "none";

export const fixOf = (
  connector: Connector,
  identity: Pick<Identity, "role">
): Fix => {
  const lapsed = connector.connections.find(
    ({ status }) => status === "needs_reauth"
  );
  if (lapsed === undefined) {
    return "none";
  }
  if (canReconnect(lapsed, connector, identity)) {
    return "sign-in";
  }
  return mayDisconnect(lapsed, identity) ? "disconnect" : "none";
};
