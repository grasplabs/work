import {
  appsOriginSchema,
  isUnderAppsDomain,
} from "@grasp-os/shared/app-addresses";

// Where the Apps' addresses are on this deployment, apart from their table
// (app-addresses.ts): every request core serves asks whether it came to
// one (entry.ts), a static file of the frontend's too, without loading
// the database's schema.

/** The deployment's `APPS_ORIGIN`, when it is one core takes. */
export const appsOriginOf = (
  env: Pick<Env, "APPS_ORIGIN">
): string | undefined => {
  const parsed = appsOriginSchema.safeParse(env.APPS_ORIGIN);
  return parsed.success ? parsed.data : undefined;
};

/**
 * Whether `host` (a URL's `host`) is the Apps' on this deployment: on or
 * under the domain their addresses are below (`isUnderAppsDomain`), and
 * not Grasp's own host name (`grasp`, whatever the port), which a local
 * deployment serves at `localhost` with its Apps below it. Its requests go to the Apps' routes
 * alone (app-hosts.ts), which answer one only once its host is found in
 * `app_addresses`, and nothing else: an install on its own premises has
 * no router in front to keep anything else of the domain from core.
 */
export const isAppHost = (
  env: Pick<Env, "APPS_ORIGIN">,
  host: string,
  grasp: string | undefined
): boolean => {
  const appsOrigin = appsOriginOf(env);
  return (
    appsOrigin !== undefined &&
    host.replace(/:\d*$/u, "") !== grasp &&
    isUnderAppsDomain(appsOrigin, host)
  );
};
