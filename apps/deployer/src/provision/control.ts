/**
 * Adding a client (spec 40.1): staff record it, with no account of its
 * own, then place it in a hosting destination and provision it there
 * from its Setup (src/hosting/placement.ts), in its stage's one shared
 * destination. No account is adopted or created for a client.
 */
import type { Staff } from "@grasp-os/shared/deployer/access-token";
import { clientDomain } from "@grasp-os/shared/deployer/client-domain";
import { clientIdProblem } from "@grasp-os/shared/deployer/client-id";
import type { ProvisionInput } from "@grasp-os/shared/deployer/organizations";
import { eq } from "drizzle-orm";

import { actIfChanged, adminDatabase } from "../db/act.ts";
import { clients } from "../db/schema.ts";
import { signInApps } from "../deploy/context.ts";
import { missingSignInApp } from "../deploy/core-config.ts";
import { ProvisionError } from "./errors.ts";

/**
 * Whether a hostname of `clientId` is routed already, on any domain the
 * router's map holds (`<id>.<domain>`): an organization of that id runs
 * somewhere, such as one the platform left on its old domain, whose
 * secrets and mail state a new one of the same id would share.
 */
const isRouted = async (env: Env, clientId: string): Promise<boolean> => {
  const { keys } = await env.ROUTER_HOSTS.list({
    prefix: `${clientId}.`,
    limit: 1,
  });
  return keys.length > 0;
};

/**
 * Why `clientId` can't be a new organization's web address, in words, or
 * null when it can: the server's own rule for an id (`clientIdProblem`),
 * that no organization has it, and that none runs under it anywhere.
 */
export const clientIdAvailability = async (
  env: Env,
  clientId: string
): Promise<{ problem: string | null }> => {
  const problem = clientIdProblem(clientId);
  if (problem !== null) {
    return { problem };
  }
  const taken = await adminDatabase(env.DB)
    .select({ id: clients.id })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();
  return {
    problem:
      taken === undefined && !(await isRouted(env, clientId))
        ? null
        : `${clientId} is taken: choose another.`,
  };
};

/**
 * Records the client `input` describes, as `staff`, being provisioned and
 * with no account of its own, and returns its id. Refused while the admin
 * has no client domain, for a sign-in naming an IdP the admin has no app
 * for, and for an id a client has already (`client_exists`), also one
 * recorded at the same moment or one whose hostname is routed.
 */
export const createClient = async (
  env: Env,
  staff: Staff,
  input: ProvisionInput
): Promise<string> => {
  const db = adminDatabase(env.DB);
  const { clientId } = input;
  if (clientDomain(env) === null) {
    throw new ProvisionError(
      "domain_not_set",
      "Set CLIENT_DOMAIN on the deployer before adding a client"
    );
  }
  if (await isRouted(env, clientId)) {
    throw new ProvisionError("client_exists", `Client ${clientId} is routed`);
  }
  const missing = missingSignInApp(input.signIn, signInApps(env));
  if (missing !== null) {
    throw new ProvisionError(
      "sign_in_app_missing",
      `The admin has no ${missing} app id for ${clientId}'s sign-in`
    );
  }
  const now = new Date();
  const created = await actIfChanged(
    db,
    staff,
    db
      .insert(clients)
      .values({
        id: clientId,
        name: input.name,
        signIn: JSON.stringify(input.signIn),
        hosting: input.hosting,
        jurisdiction: input.jurisdiction,
        startingFlow: input.onboarding === "full" ? null : input.onboarding,
        closedFrom: input.onboarding === "none" ? null : now,
        createdBy: staff.email,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing(),
    {
      action: "client.create",
      clientId,
      detail: {
        hosting: input.hosting,
        jurisdiction: input.jurisdiction,
        onboarding: input.onboarding,
      },
    }
  );
  if (!created) {
    throw new ProvisionError("client_exists", `Client ${clientId} exists`);
  }
  return clientId;
};
