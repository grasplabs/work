import { companyNameOf } from "@grasp-os/shared/organization";
import { drizzle } from "drizzle-orm/d1";

import { signInConfig } from "../auth/config.ts";
import { organizations } from "../db/core/schema.ts";

/**
 * The company's name, for what people read, from the organization's stored
 * `name` (`companyNameOf`): its own, else the name staff gave the client in
 * Grasp's admin (`CLIENT_NAME`), else its first sign-in domain's. Null when
 * none gives one.
 */
export const companyNameIn = (
  env: Pick<Env, "CLIENT_NAME" | "SIGN_IN">,
  name: string
): string | null =>
  companyNameOf(
    name,
    signInConfig(env)?.domains ?? [],
    typeof env.CLIENT_NAME === "string" ? env.CLIENT_NAME : ""
  );

/**
 * What the company is called now (`companyNameIn`): the deployment's one
 * organization. Empty when nothing names it. Read here rather than through
 * organization.ts, which reaches sign-in and so the onboarding store.
 */
export const organizationName = async (
  env: Pick<Env, "CLIENT_NAME" | "DB" | "SIGN_IN">
): Promise<string> => {
  const row = await drizzle(env.DB)
    .select({ name: organizations.name })
    .from(organizations)
    .limit(1)
    .get();
  return companyNameIn(env, row?.name ?? "") ?? "";
};
