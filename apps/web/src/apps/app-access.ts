import type { ListedConnection } from "@grasp-os/shared/connect";
import type { Permission } from "@grasp-os/shared/permissions";

import type { Session } from "../core.ts";
import { readTeams } from "../directory.ts";
import { catalogOrNone } from "./binding-connect.ts";
import type { CatalogEntry } from "./binding-connect.ts";

/**
 * What an App may reach or asked to, with what names it: read once for
 * every part of its Connections page (app-settings.tsx).
 */
export interface AppAccess {
  permissions: Permission[];
  /** The connections the viewer sees. */
  connections: ListedConnection[];
  /** Null when it couldn't be read: integrations then go by their IDs. */
  catalog: CatalogEntry[] | null;
  /** Teams' names by ID, to name a Brain permission's teams. */
  teams: ReadonlyMap<string, string>;
}

export const readAppAccess = async (
  session: Session,
  app: string
): Promise<AppAccess> => {
  const [permissions, connections, catalog, teams] = await Promise.all([
    session.permissions.list({ type: "app", appId: app }),
    session.connections.list(),
    catalogOrNone(session),
    readTeams(session),
  ]);
  return { permissions, connections, catalog, teams };
};
