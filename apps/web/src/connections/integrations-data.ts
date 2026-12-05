import type { AppRequest } from "@grasp-os/shared/connect";
import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

import type { CoreConnection } from "../core-connection.ts";
import type { Session } from "../core.ts";
import { listedOrNone } from "../directory.ts";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import type { HeldPermissions } from "./connection-list.tsx";
import type { Known } from "./recommended.ts";

// What the Integrations pages read: the catalog, the connections this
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

/**
 * The catalog, the connections and their workflows; with `held`, the
 * permissions too. Thrown when a `preload` didn't load (`loadFromCore`).
 */
export const loadIntegrations = async (
  core: CoreConnection,
  identity: Identity,
  { held, preload }: { held: boolean; preload: boolean }
) => {
  // Not awaited: which workflows use each app is a count beside it, and a
  // slow read of them never keeps anyone from their accounts.
  const uses = loadFromCore(
    core,
    async (session) => await session.workflows.byConnection()
  );
  const [catalog, connections, permissions] = await Promise.all([
    loadFromCore(
      core,
      async (session) => await session.connections.catalog(),
      undefined,
      preload
    ),
    loadFromCore(
      core,
      async (session) => await session.connections.list(),
      undefined,
      preload
    ),
    held && canBuild(identity.role)
      ? loadFromCore(core, heldPermissions, undefined, preload)
      : undefined,
  ]);
  return { catalog, connections, uses, held: permissions };
};

/**
 * What Recommended's reasons are read from: the brain's tools and teams,
 * as far as the person may read them; for the company's admins, the
 * suites the kickoff names (the onboarding is theirs); and the apps people
 * asked for. A read that fails gives no reasons, never an error, but for
 * a `preload`'s, which throws (`loadFromCore`).
 */
export const knownOf = async (
  core: CoreConnection,
  identity: Identity,
  requests: Promise<Loaded<AppRequest[]>>,
  preload: boolean
): Promise<Known> => {
  const [brain, onboarding, asked] = await Promise.all([
    loadFromCore(
      core,
      async (session) => await session.brain.read(),
      undefined,
      preload
    ),
    isAdmin(identity.role)
      ? loadFromCore(
          core,
          async (session) => await session.onboarding.view(),
          undefined,
          preload
        )
      : undefined,
    requests,
  ]);
  const workspace = brain.state === "ready" ? brain.data : undefined;
  return {
    suites: onboarding?.state === "ready" ? onboarding.data.context.suites : [],
    tools: workspace?.tools ?? [],
    teams: workspace?.teams ?? [],
    requests: asked.state === "ready" ? asked.data : [],
  };
};
