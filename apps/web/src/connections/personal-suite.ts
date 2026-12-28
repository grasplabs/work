import type { OfferedCatalog } from "@grasp-os/shared/connector-catalog";

import type { Session } from "../core/core.ts";
import { membersConnect } from "./connect-dialog.tsx";
import { integrationsOf } from "./integrations.ts";

/** Shared accounts never stand in for the person's own. A lapsed
 * account already has its own sign-in again path on Home. */
export const personalSuite = async (session: Session) => {
  const connections = await session.connections.list();
  const personal = connections.filter(
    ({ suite, scope }) => suite === true && scope === "personal"
  );
  if (personal.some(({ status }) => status === "active")) {
    return "active";
  }
  return personal.some(({ status }) => status !== "disconnected")
    ? "lapsed"
    : "none";
};

/** The work accounts the catalog offers that a member connects themselves. */
export const suitesOf = (entries: OfferedCatalog["entries"]) =>
  integrationsOf(
    entries.filter((entry) => entry.suite),
    []
  ).filter((app) => app.offered && membersConnect(app));

export const offeredSuites = async (session: Session) => {
  const { entries } = await session.connections.catalog();
  return suitesOf(entries);
};
