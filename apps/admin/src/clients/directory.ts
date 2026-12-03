/**
 * Every organization as the deployer lists it (`directory`, src/deployer.ts):
 * the one place the admin's own reads (its calls to cores, billing and
 * CRM links, spend) learn which organizations there are, without a
 * staff member's token. Never the deploy pipeline's records themselves.
 */
import "@tanstack/react-start/server-only";
import type { DirectoryEntry } from "@grasp-os/shared/deployer";

import { deployer } from "../deployer.ts";

/** Every organization, as everyone may know it. */
export const organizationsOf = async (env: Env): Promise<DirectoryEntry[]> =>
  await deployer(env).directory();

/** Organization `clientId` as everyone may know it; null when there is none. */
export const organizationOf = async (
  env: Env,
  clientId: string
): Promise<DirectoryEntry | null> => {
  const organizations = await organizationsOf(env);
  return organizations.find(({ id }) => id === clientId) ?? null;
};
