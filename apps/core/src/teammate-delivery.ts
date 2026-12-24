import type { Card, Delivery, Mailbox } from "@grasp-os/shared/teammates";
import { z } from "zod";

import { personIn } from "./teammate-access.ts";
import type { People } from "./teammate-access.ts";

/** What finds an approved reply's send again at connect, whose words it never holds. */
export type Receipt = Pick<Mailbox, "provider" | "connectionId"> & {
  press: string;
};
/**
 * Where an approved reply is, kept apart from what the teammate wrote.
 * `edit` is what its reviewer sends in its place, and outlives an undo;
 * erasing it leaves `edited`, and never frees a reply that may have gone out.
 * `since` is when it first couldn't be asked whether it may go, or whether it went.
 */
export type Mail = { edited?: true; edit?: NonNullable<Card["edit"]> } & (
  | { state: "draft" }
  | {
      state: "queued";
      generation: number;
      revision: number;
      mailbox: Mailbox | null;
      since?: number;
    }
  | {
      state: "sending";
      generation: number;
      receipt: Receipt | null;
      since?: number;
    }
  | { state: "unknown"; receipt: Receipt | null }
  | Exclude<Outcome, { state: "unknown" }>
);
/** How the send of an approved reply went. */
export type Outcome =
  | { state: "sent" }
  | { state: "unknown" }
  | Extract<Delivery, { state: "refused" }>;
/** What a draft's own row says of its mail. */
export interface MailRow {
  mail: string | null;
  mail_due: number | null;
  decided_by: string | null;
}
// Written only by the teammate's object, from a `Mail`.
const mailSchema = z.custom<Mail>(
  (value) => value !== null && typeof value === "object" && "state" in value
);
export const mailOf = ({ mail }: Pick<MailRow, "mail">): Mail | null =>
  mail === null ? null : mailSchema.parse(JSON.parse(mail));
/** Whether nothing else may be done with a draft: its reply is going out, has gone, or may have. */
export const isLocked = (row: Pick<MailRow, "mail">): boolean => {
  const state = mailOf(row)?.state;
  return state !== undefined && state !== "draft" && state !== "refused";
};
/** What a card and a list say of an approved reply. */
export const deliveryOf = (
  row: MailRow,
  people: People
): Pick<Card, "approvedBy" | "delivery"> => {
  const mail = mailOf(row);
  if (mail === null || mail.state === "draft") {
    return {};
  }
  const edited = mail.edited ? { edited: true as const } : {};
  if (mail.state === "refused") {
    return { delivery: { ...edited, state: mail.state, code: mail.code } };
  }
  return {
    approvedBy: personIn(people, row.decided_by),
    delivery:
      mail.state === "queued"
        ? {
            ...edited,
            state: mail.state,
            sendAt: new Date(row.mail_due ?? 0).toISOString(),
          }
        : { ...edited, state: mail.state },
  };
};
