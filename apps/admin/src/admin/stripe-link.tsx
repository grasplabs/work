/**
 * Linking an organization to its customer in Grasp's Stripe, under its
 * Billing: a person at Grasp gives the customer's id as Stripe shows it
 * (`cus_...`), or unlinks it. Never matched by name or email
 * (src/billing/link.ts). Saved, audited, and the admin read again, so
 * Billing shows what Stripe says of the customer just linked.
 */
import { setStripeCustomerFn } from "../billing/functions.ts";
import type { StripeLinkErrorCode } from "../billing/link.ts";
import { RecordLink } from "./record-link.tsx";

/** What staff read when linking is refused, by its code. */
const refusals: Readonly<Record<StripeLinkErrorCode, string>> = {
  unknown_client: "Organization not found.",
  customer_id_invalid:
    "Invalid Stripe customer ID. Enter the ID starting with cus_ from the Stripe customer page.",
};

/** The form: the linked customer's id, to save, change or take away. */
export const StripeLink = ({
  clientId,
  customerId,
}: {
  clientId: string;
  customerId: string | null;
}) => (
  <RecordLink
    description="Found on the Stripe customer page (starts with cus_)."
    field={{
      name: "customerId",
      maxLength: 254,
      pattern: "cus_[A-Za-z0-9]+",
      placeholder: "cus_...",
    }}
    id={customerId}
    label="Stripe customer ID"
    onSave={async (next) =>
      await setStripeCustomerFn({ data: { clientId, customerId: next } })
    }
    refusals={refusals}
  />
);
