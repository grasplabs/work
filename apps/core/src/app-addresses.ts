import type { AppAddressKind } from "@grasp-os/shared/app-addresses";
import {
  appLabel,
  appOriginOf,
  appsOriginSchema,
  isUnderAppsDomain,
} from "@grasp-os/shared/app-addresses";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { pageErrors } from "@grasp-os/shared/pages";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { appAddresses } from "./db/core/schema.ts";

// Where each App answers, apart from Grasp's own address
// (@grasp-os/shared/app-addresses says why and how the names are made):
// its published pages at one address, its draft's preview at another.
// An address is found again only by its whole host, in `app_addresses`:
// nothing reads an App out of a name, so a custom domain is one more row.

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

/** An App's address, and what it runs. */
export interface AppAddress {
  app: AppId;
  /** Its origin: `https://<label>-acme.graspusercontent.com`. */
  origin: string;
  host: string;
  kind: AppAddressKind;
}

/**
 * App `app`'s address of `kind` on this deployment, recorded
 * in `app_addresses` the first time it is asked for under the deployment's
 * `APPS_ORIGIN`: one read when it is there, one write more when it isn't.
 * `page.no_address` when the deployment has no `APPS_ORIGIN`: no App can
 * open there until it does. Two Apps whose keys met (80 bits of their
 * ids' hashes) would be refused the same way rather than share one.
 */
export const appAddress = async (
  env: Pick<Env, "APPS_ORIGIN" | "DB">,
  app: AppId,
  kind: AppAddressKind
): Promise<AppAddress> => {
  const appsOrigin = appsOriginOf(env);
  if (appsOrigin === undefined) {
    throw pageErrors.create("page.no_address");
  }
  // As the browser has it: a port its scheme has anyway (`:443`) goes.
  const { origin, host } = new URL(
    appOriginOf(appsOrigin, await appLabel(app, kind))
  );
  const db = drizzle(env.DB);
  const where = eq(appAddresses.host, host);
  let [row] = await db.select().from(appAddresses).where(where);
  if (row === undefined) {
    await db
      .insert(appAddresses)
      .values({ host, appId: app, kind })
      .onConflictDoNothing();
    [row] = await db.select().from(appAddresses).where(where);
  }
  if (row?.appId !== app || row.kind !== kind) {
    throw pageErrors.create("page.no_address");
  }
  return { app, origin, host, kind };
};

/** The App whose address `host` is, and what it runs there; undefined for none. */
export const appAtHost = async (
  env: Pick<Env, "DB">,
  host: string
): Promise<{ app: AppId; kind: AppAddressKind } | undefined> => {
  const [row] = await drizzle(env.DB)
    .select()
    .from(appAddresses)
    .where(eq(appAddresses.host, host.toLowerCase()));
  return row === undefined
    ? undefined
    : { app: appIdSchema.parse(row.appId), kind: row.kind };
};
