import { clientOfAppLabel } from "@grasp-os/shared/app-addresses";
import { log } from "@grasp-os/shared/log";
import {
  appsDomain,
  clientDomain,
  stageNamed,
  stageOfHost,
  stages,
} from "@grasp-os/shared/names";
import type { Stage } from "@grasp-os/shared/names";
import {
  deriveRouterSecret,
  reservedClientIds,
  routerHostSchema,
} from "@grasp-os/shared/router";

import { expiringCache } from "./expiring-cache.ts";

/** Where one hostname goes: its core's script, and the secret it expects. */
export interface Route {
  script: string;
  secret: string;
  /**
   * The next generation's secret. A rotation gives core the new secret,
   * keeping the old one as its previous, before the map takes the new
   * generation, and a router sees that only once this cache and KV's
   * propagation catch up: until then core already signs in to the
   * sign-in broker (`brokerOf`, ./oauth-relay.ts) and signs its relay
   * states with the next one.
   */
  nextSecret: string;
}

/**
 * How long this isolate trusts what it read from the hostname map (and
 * Secrets Store), found or not. A new or changed host, or a raised
 * generation, takes effect within this cache plus KV's propagation (about
 * 60 s), so while rotating, core must accept the previous secret for at
 * least 2 minutes.
 */
const routeCacheMs = 30_000;

/** Hostnames remembered per isolate. */
const maxCachedHosts = 1000;

const routes = expiringCache<Route | null>(maxCachedHosts, routeCacheMs);

/**
 * Reads a host's entry from the map and derives its secret. An entry that
 * doesn't parse (no script, a script that isn't a script's name, or
 * anything more) routes nowhere. Throws when the router key can't be read,
 * so nothing is forwarded (and nothing cached) without the right secret.
 */
const loadRoute = async (host: string, env: Env): Promise<Route | null> => {
  const stored = await env.ROUTER_HOSTS.get(host, "json");
  if (stored === null) {
    return null;
  }
  const parsed = routerHostSchema.safeParse(stored);
  if (!parsed.success) {
    log.error("router.host_refused", { host });
    return null;
  }
  const { clientId, script, generation } = parsed.data;
  const routerKey = await env.ROUTER_KEY.get();
  return {
    script,
    secret: await deriveRouterSecret(routerKey, clientId, generation),
    nextSecret: await deriveRouterSecret(routerKey, clientId, generation + 1),
  };
};

/**
 * The host whose map entry routes `host`: itself, or for an App's address
 * (`<key>-<client id>.<apps domain>`, @grasp-os/shared/app-addresses) its
 * client's own host, `<client id>.<client domain>`, so an App's address
 * reaches exactly its client's core, and goes with the client's entry
 * when the client is offboarded. Undefined, and never looked up, for the
 * Apps' domain itself, a host below it that is no App's, or one naming a
 * reserved client (`reservedClientIds`).
 */
const mappedHostOf = (host: string, stage: Stage): string | undefined => {
  const domain = appsDomain(stage);
  if (host === domain) {
    return undefined;
  }
  const apps = `.${domain}`;
  if (!host.endsWith(apps)) {
    return host;
  }
  const client = clientOfAppLabel(host.slice(0, -apps.length));
  return client === undefined || reservedClientIds.has(client)
    ? undefined
    : `${client}.${clientDomain(stage)}`;
};

/** Whether `host` is on or under either stage's Apps' domain. */
export const isAppsHost = (host: string): boolean =>
  stages.some((stage) => {
    const domain = appsDomain(stage);
    return host === domain || host.endsWith(`.${domain}`);
  });

/**
 * The route of `host`, or null for none: its own entry in the map, or
 * for an App's address its client's (`mappedHostOf`). A host of the other
 * stage is never this router's, whatever its map holds: staging's clients
 * are below production's domain (@grasp-os/shared/names, `stageOfHost`). A
 * router whose STAGE names neither stage routes nothing: it never takes
 * itself for production's.
 */
export const routeFor = async (
  host: string,
  env: Env
): Promise<Route | null> => {
  const stage = stageNamed(env.STAGE);
  const mapped =
    stage === undefined || stageOfHost(host) !== stage
      ? undefined
      : mappedHostOf(host, stage);
  if (mapped === undefined) {
    return null;
  }
  const cached = routes.get(mapped, Date.now());
  if (cached !== undefined) {
    return cached.value;
  }
  const route = await loadRoute(mapped, env);
  routes.set(mapped, route, Date.now());
  return route;
};

/**
 * Sends `request` to `route`'s core and answers what core answers: into its
 * user Worker through the dispatch namespace (`CLIENT_DISPATCHER`), never over the
 * internet, and to that one core alone: a script the namespace doesn't
 * have throws, and nothing is tried in its place (GRA-283). The request
 * names the client's hostname, so its core sees the address it was asked
 * at.
 */
export const toCore = async (
  route: Route,
  request: Request,
  env: Env
): Promise<Response> =>
  await env.CLIENT_DISPATCHER.get(route.script).fetch(request);
