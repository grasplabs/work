import type { ListedConnection } from "@grasp-os/shared/connections";
import type { Permission } from "@grasp-os/shared/permissions";

import type { Session } from "../core/core.ts";
import { readTeams } from "../directory.ts";
import { catalogOrNone } from "./binding-connect.ts";
import type { CatalogEntry } from "./binding-connect.ts";

// What every part of an App's Connections page needs, read once for them
// all (app-settings.tsx).

/** What an App may reach or asked to, and the connections the viewer sees. */
export interface AppAccess {
  permissions: Permission[];
  connections: ListedConnection[];
}

export const readAppAccess = async (
  session: Session,
  app: string
): Promise<AppAccess> => {
  const [permissions, connections] = await Promise.all([
    session.permissions.list({ type: "app", appId: app }),
    session.connections.list(),
  ]);
  return { permissions, connections };
};

/** What names it all, as far as it can be read in time: anything else goes by its ID. */
export interface AccessNames {
  /** Null when it couldn't be read. */
  catalog: CatalogEntry[] | null;
  /** Teams' names by ID, to name a Brain permission's teams. */
  teams: ReadonlyMap<string, string>;
}

export const readAccessNames = async (
  session: Session
): Promise<AccessNames> => {
  const [catalog, teams] = await Promise.all([
    catalogOrNone(session),
    readTeams(session),
  ]);
  return { catalog, teams };
};
