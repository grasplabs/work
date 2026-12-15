import { z } from "zod";

import { clientIdPattern, deriveClientSecret } from "./client-secrets.ts";
import { maxInboxNameLength } from "./inbound-mail.ts";

/**
 * The header the router adds to every request it forwards to a client's core,
 * carrying the secret the two share. Core refuses requests without it, so a
 * core's own address is no way around the router.
 */
export const routerSecretHeader = "x-grasp-router-secret";

/**
 * The header the router sets to the client's IP, from Cloudflare's
 * `cf-connecting-ip` at the router's edge, replacing any copy the client
 * sent. Behind the router, core's own view of the caller's address is the
 * router's; only requests that passed the router-secret check carry a copy
 * core can trust.
 */
export const routerClientIpHeader = "x-grasp-client-ip";

/** This machine's hostnames: local development, never a deployment. */
export const loopbackHosts: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
]);

/**
 * A script's name in a Workers for Platforms dispatch namespace, as
 * Cloudflare takes one: lowercase letters, digits, `-` and `_`, starting
 * and ending with a letter or digit, at most 63 characters.
 */
export const dispatchScriptPattern = /^[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?$/u;

/**
 * One entry of the router's hostname map (KV, key: the hostname as
 * `routerHostKey` gives it), written by the deployer. `generation` counts
 * the client's router secrets: raising it rotates the secret. `script` is
 * its core's user Worker in the dispatch namespace the router binds
 * (`DISPATCHER`, Workers for Platforms), reached through that binding
 * alone, never over the internet (GRA-283); core checks the router secret
 * too. Strict: an entry naming anything else, such as a core's own
 * address, routes nowhere.
 */
export const routerHostSchema = z.strictObject({
  clientId: z.string().regex(clientIdPattern),
  script: z.string().regex(dispatchScriptPattern),
  generation: z.int().nonnegative(),
});
export type RouterHost = z.infer<typeof routerHostSchema>;

/**
 * Hostnames no client gets: the platform's own, under `<domain>`. `admin`
 * is the admin's own host (`ADMIN_HOST`), `research` hosts interviews,
 * `interviews` serves the private links mailed before them until their
 * interviews' retention ends and stays reserved for good once it's
 * retired (@grasp-os/shared/names' `legacyInterviewHost`), `auth` the
 * auth relay's, `mail`
 * the platform's mail sender's domain, and `staging` staging's domain
 * below production's (@grasp-os/shared/names); `console` stays reserved
 * from when the admin was called that. A client id is also its inbox's
 * name (`<id>@<inbound mail domain>`), so the mailboxes mail servers and
 * senders expect at every domain (RFC 5321 4.5.1, RFC 2142) are no
 * client's either.
 */
export const reservedClientIds: ReadonlySet<string> = new Set([
  "admin",
  "interviews",
  "research",
  "auth",
  "mail",
  "console",
  "internal",
  "staging",
  "www",
  "api",
  "postmaster",
  "abuse",
  "hostmaster",
  "mailer-daemon",
  "webmaster",
  "noreply",
  "no-reply",
]);

/**
 * A new client's id, which is its hostname's label (`<id>.<domain>`) and
 * its inbox's name (`<id>@<inbound mail domain>`): a lowercase DNS label
 * of at most `maxInboxNameLength` (35) characters, so every address the
 * platform makes at its inbox fits before the `@` (./inbound-mail.ts);
 * and never a reserved one. So one hostname is one client's.
 */
export const newClientIdSchema = z
  .string()
  .max(maxInboxNameLength)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u)
  .refine((id) => !reservedClientIds.has(id), "a reserved name");

/**
 * A hostname as the map keys it: lowercase, without its trailing dots,
 * every one, as `isUnderAppsDomain` (./app-addresses.ts) takes them.
 */
export const routerHostKey = (hostname: string): string =>
  hostname.toLowerCase().replace(/\.+$/u, "");

/**
 * A client's router secret: `HMAC-SHA256(routerKey, "router:<clientId>:<generation>")`
 * as lowercase hex (`deriveClientSecret`). The router derives it on every
 * forward, the admin to set it on the client's core, so nothing per
 * client is stored anywhere. `routerKey` is the one `ROUTER_KEY` in
 * Secrets Store (Grasp's account).
 */
export const deriveRouterSecret = async (
  routerKey: string,
  clientId: string,
  generation: number
): Promise<string> =>
  await deriveClientSecret(routerKey, "router", clientId, generation);
