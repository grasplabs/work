import type { RequestedConnector } from "@grasp-os/shared/connections";
import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

import type { CoreConnection } from "../core/core-connection.ts";
import type { Session } from "../core/core.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { listedOrNone } from "../directory.ts";
import type { HeldPermissions } from "./connection-list.tsx";
import { nothingKnown } from "./recommended.ts";
import type { Known } from "./recommended.ts";

// What the Connectors pages read: the catalog, the connections this
// person can see, which of the workflows they can open use each, and,
// for those who may list them (admins and builders), the permissions Apps
// and agents hold. Each part is read on its own, and
// says on its own why it failed: one read that fails or hangs leaves the
// others.

/**
 * The Apps' names by ID; IDs stand in for them if the Apps can't be read
 * in time.
 */
const appNamesOf = async (
  session: Session
): Promise<ReadonlyMap<string, string>> => {
  const apps = await listedOrNone(session.apps.list());
  return new Map(apps.map(({ id, name }) => [id, name]));
};

/** Every active permission the person may list, with the Apps' names. */
const heldPermissions = async (session: Session): Promise<HeldPermissions> => {
  const [permissions, appNames] = await Promise.all([
    session.permissions.list(undefined, "active"),
    appNamesOf(session),
  ]);
  return { permissions, appNames };
};

/** The catalog, the connections and their workflows; with `held`, the permissions too. */
export const loadConnectors = async (
  core: CoreConnection,
  identity: Identity,
  { held }: { held: boolean }
) => {
  // Not awaited: which workflows use each app is a count beside it, and a
  // slow read of them never keeps anyone from their accounts.
  const uses = loadFromCore(
    core,
    async (session) => await session.workflows.byConnection()
  );
  const [catalog, connections, permissions] = await Promise.all([
    loadFromCore(core, async (session) => await session.connections.catalog()),
    loadFromCore(core, async (session) => await session.connections.list()),
    held && canBuild(identity.role)
      ? loadFromCore(core, heldPermissions)
      : undefined,
  ]);
  return { catalog, connections, uses, held: permissions };
};

/**
 * What Recommended's reasons are read from: the brain's tools and teams
 * (`brain.tools`, not the whole Brain), as far as the person may read
 * them; for the company's admins, the suites the kickoff names (the
 * onboarding is theirs); and the apps people asked for. A read that fails
 * gives what `last` had of it, else no reasons, never an error.
 */
export const knownOf = async (
  core: CoreConnection,
  identity: Identity,
  requests: Promise<Loaded<RequestedConnector[]>>,
  last: Known = nothingKnown
): Promise<Known> => {
  const [brain, onboarding, asked] = await Promise.all([
    loadFromCore(core, async (session) => await session.brain.tools()),
    isAdmin(identity.role)
      ? loadFromCore(core, async (session) => await session.onboarding.view())
      : undefined,
    requests,
  ]);
  const { tools, teams } = brain.state === "ready" ? brain.data : last;
  // Only the company's admins read the kickoff's suites.
  let suites: Known["suites"] = [];
  if (onboarding !== undefined) {
    suites =
      onboarding.state === "ready"
        ? onboarding.data.context.suites
        : last.suites;
  }
  return {
    suites,
    tools,
    teams,
    requests: asked.state === "ready" ? asked.data : last.requests,
  };
};
