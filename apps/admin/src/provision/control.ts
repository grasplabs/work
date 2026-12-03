/**
 * Adding a client (spec 40.1): staff record it, with no account of its
 * own, then place it in a hosting destination and provision it there
 * from its Setup (src/hosting/placement.ts), in its stage's one shared
 * destination. No account is adopted or created for a client.
 */
import "@tanstack/react-start/server-only";
import { clientIdProblem } from "@grasp-os/shared/deployer/client-id";
import { provisionInputSchema } from "@grasp-os/shared/deployer/organizations";
import type { ProvisionInput } from "@grasp-os/shared/deployer/organizations";
import { eq } from "drizzle-orm";

import type { Staff } from "../access-token.ts";
import { clientDomain } from "../client-domain.ts";
import { actIfChanged, adminDatabase } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import { clients } from "../db/schema.ts";
import { signInApps } from "../deploy/context.ts";
import { missingSignInApp } from "../deploy/core-config.ts";
import { ProvisionError } from "./errors.ts";

/**
 * Why `clientId` can't be a new organization's web address, in words, or
 * null when it can: the server's own rule for an id (`clientIdProblem`),
 * and that no organization has it.
 */
export const clientIdAvailability = async (
  db: AdminDatabase,
  clientId: string
): Promise<{ problem: string | null }> => {
  const problem = clientIdProblem(clientId);
  if (problem !== null) {
    return { problem };
  }
  const taken = await db
    .select({ id: clients.id })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();
  return {
    problem:
      taken === undefined ? null : `${clientId} is taken: choose another.`,
  };
};

/**
 * Records the client `input` describes, as `staff`, being provisioned and
 * with no account of its own, and returns its id. Refused while the admin
 * has no client domain, for a sign-in naming an IdP the admin has no app
 * for, and for an id a client has already (`client_exists`), also one
 * recorded at the same moment.
 */
export const createClient = async (
  env: Env,
  staff: Staff,
  input: ProvisionInput
): Promise<string> => {
  const db = adminDatabase(env.DB);
  const parsed = provisionInputSchema.parse(input);
  const { clientId } = parsed;
  if (clientDomain(env) === null) {
    throw new ProvisionError(
      "domain_not_set",
      "Set CLIENT_DOMAIN on the admin before adding a client"
    );
  }
  const missing = missingSignInApp(parsed.signIn, signInApps(env));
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
        name: parsed.name,
        signIn: JSON.stringify(parsed.signIn),
        hosting: parsed.hosting,
        jurisdiction: parsed.jurisdiction,
        startingFlow: parsed.onboarding === "full" ? null : parsed.onboarding,
        closedFrom: parsed.onboarding === "none" ? null : now,
        createdBy: staff.email,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing(),
    {
      action: "client.create",
      clientId,
      detail: {
        hosting: parsed.hosting,
        jurisdiction: parsed.jurisdiction,
        onboarding: parsed.onboarding,
      },
    }
  );
  if (!created) {
    throw new ProvisionError("client_exists", `Client ${clientId} exists`);
  }
  return clientId;
};
