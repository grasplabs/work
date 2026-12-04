/**
 * Which customer in Grasp's Stripe a client is, as someone at Grasp says
 * by hand: its id (`cus_...`), as Stripe shows it. The admin never
 * matches one by name or billing email, which two companies can share or
 * a typo can hand to the wrong one; a person who has both in front of
 * them links them. Audited (`client.stripe_customer`, the customer's id as
 * its target, none when unlinked) in the same batch as the change, and
 * only when it changes something.
 */
import "@tanstack/react-start/server-only";
import type { Staff } from "@grasp-os/shared/deployer/access-token";
import { z } from "zod";

import { setOrgLink } from "../admin/org-links.ts";
import { directoryEntryOf } from "../clients/directory.ts";
import { adminDatabase } from "../db/act.ts";

/** A Stripe customer's id, as Stripe makes them. */
export const stripeCustomerIdPattern = /^cus_[A-Za-z0-9]{1,250}$/u;

/** Why linking was refused, as the page words it. */
export type StripeLinkErrorCode = "unknown_client" | "customer_id_invalid";

export class StripeLinkError extends Error {
  readonly code: StripeLinkErrorCode;

  constructor(code: StripeLinkErrorCode, message: string) {
    super(message);
    this.name = "StripeLinkError";
    this.code = code;
  }
}

/**
 * A link as the page sends it: the customer's id, or null to unlink.
 * The id is checked here, not by the server function's validator, so a
 * refusal comes back as its code.
 */
export const stripeLinkInputSchema = z.object({
  clientId: z.string().min(1),
  customerId: z.string().nullable(),
});

/**
 * Links client `clientId` to Stripe customer `customerId`, or unlinks it
 * for null, as `staff`. Returns whether it changed.
 */
export const setStripeCustomer = async (
  env: Env,
  staff: Staff,
  input: z.input<typeof stripeLinkInputSchema>
): Promise<boolean> => {
  const { clientId, customerId: given } = stripeLinkInputSchema.parse(input);
  const customerId = given === null ? null : given.trim();
  if (customerId !== null && !stripeCustomerIdPattern.test(customerId)) {
    throw new StripeLinkError(
      "customer_id_invalid",
      `Not a Stripe customer id for ${clientId}`
    );
  }
  if ((await directoryEntryOf(env, clientId)) === null) {
    throw new StripeLinkError("unknown_client", `No client ${clientId}`);
  }
  return await setOrgLink(
    adminDatabase(env.ADMIN_DB),
    staff,
    clientId,
    "stripeCustomerId",
    customerId,
    {
      action: "client.stripe_customer",
      clientId,
      ...(customerId === null ? {} : { target: customerId }),
    }
  );
};
