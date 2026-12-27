/**
 * Linking an organization to its company in Grasp's Attio, under its
 * Details: a person at Grasp gives the company record's id, as Attio shows
 * it in the company's address, or unlinks it. Never matched by name or
 * domain (src/crm/link.ts). Saved, audited, and the admin read again, so
 * Details shows what Attio says of the company just linked.
 */
import { setAttioCompanyFn } from "../crm/functions.ts";
import type { AttioLinkErrorCode } from "../crm/link.ts";
import { RecordLink } from "./record-link.tsx";

/** What staff read when linking is refused, by its code. */
const refusals: Readonly<Record<AttioLinkErrorCode, string>> = {
  unknown_client: "Organization not found.",
  record_id_invalid:
    "Invalid Attio company record ID. Copy the ID after /company/ in the Attio URL.",
};

/** The form: the linked company's record id, to save, change or take away. */
export const AttioLink = ({
  clientId,
  recordId,
}: {
  clientId: string;
  recordId: string | null;
}) => (
  <RecordLink
    description="Found after /company/ in the Attio company URL."
    field={{
      name: "recordId",
      maxLength: 36,
      placeholder: "Paste company record ID",
    }}
    id={recordId}
    label="Attio company record ID"
    onSave={async (next) =>
      await setAttioCompanyFn({ data: { clientId, recordId: next } })
    }
    refusals={refusals}
  />
);
