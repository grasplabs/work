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
 * `copied`: `edit` is what someone copied, not what they approved. That
 * outlives being finished too; erasing it leaves `copied` without `edit`.
 * `editors` are all who ever copied or approved an edit of it, or had it
 * written again from one, null once erased. It outlives every edit: whoever
 * saw one may write on from it, on a page that keeps their words, long after
 * it is gone here.
 * `signature` is what went out under it, and is its approver's as `edit` is.
 * `since` is when it first couldn't be asked whether it may go, or whether it went.
 */
type EditedMessage = Pick<NonNullable<Card["edit"]>, "subject" | "text">;
export type Mail = {
  edited?: true;
  edit?: EditedMessage;
  editors?: (string | null)[];
  copied?: true;
  signature?: string;
  /** Whom it goes to was said as it was approved, as its request didn't: taken back with it. */
  addressed?: true;
} & (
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
/** The message a card's reply is, as its reviewer reads it. */
export const messageOf = ({
  subject,
  body,
  block,
}: Pick<Card, "subject" | "body" | "block">) => ({
  subject,
  text: [body, block].filter(Boolean).join("\n\n"),
});
/** Who edited the draft of `mail`, now that `user` did. */
const editorsWith = (mail: Mail | null, user: string) => [
  ...new Set([...(mail?.editors ?? []), user]),
];
/** `edit`, which `user` copied or approved, for the `mail` of its draft. */
export const editBy = (
  mail: Mail | null,
  user: string,
  edit: EditedMessage
): Pick<Mail, "edit" | "editors"> => ({
  edit,
  editors: editorsWith(mail, user),
});
/** What is left of `mail` once its draft is written again: who edited it. */
export const editorsIn = (mail: Mail | null): Mail | null =>
  mail?.editors === undefined
    ? null
    : { state: "draft", editors: mail.editors };
/**
 * `mail` once a copy of its draft reached the clipboard: with `edit`, the
 * words it was changed to, or without those of the copy before it. Words
 * approved and not sent stay beside a copy as it was written.
 */
export const copiedMail = (
  mail: Mail | null,
  edit: Pick<Mail, "edit" | "editors"> | undefined
): Mail | null => {
  if (edit !== undefined) {
    return { ...(mail ?? { state: "draft" }), ...edit, copied: true };
  }
  if (mail?.copied !== true) {
    return mail;
  }
  const { edit: _, copied: __, ...rest } = mail;
  return rest.state === "draft" ? editorsIn(rest) : rest;
};
/** What is left of `mail` once its draft is written again from what `user` made of it. */
export const rewrittenBy = (mail: Mail | null, user: string): Mail => ({
  state: "draft",
  editors: editorsWith(mail, user),
});
/** What is left of `mail` once its draft is finished, dismissed or brought back: who edited it, and what was copied, as its reader has it. */
export const copyIn = (mail: Mail | null): Mail | null =>
  mail?.copied === true
    ? {
        ...editorsIn(mail),
        state: "draft",
        copied: true,
        ...(mail.edit === undefined ? {} : { edit: mail.edit }),
      }
    : editorsIn(mail);
/** What a draft's own row says of what went out of it. */
export interface OutRow extends Pick<MailRow, "mail"> {
  state: Card["state"];
  subject: string;
  body: string | null;
  copied_at: number | null;
  copied_edited: number | null;
  settled_at: number | null;
}
/**
 * What whoever a draft is for has read of it: as it was sent, else as it was
 * copied. Undefined where nothing went out, and where nobody can say what
 * did: it may have been sent, or the words it was changed to are gone.
 */
export const wentOut = (
  { state, subject, body, ...row }: OutRow,
  block: string
): (EditedMessage & { at: number; edited: boolean }) | undefined => {
  const mail = mailOf(row);
  const sent = mail?.state === "sent";
  const at = sent ? row.settled_at : row.copied_at;
  if (
    at === null ||
    body === null ||
    (!sent && (state === "dismissed" || isLocked(row)))
  ) {
    return undefined;
  }
  const edited = sent ? mail.edited === true : row.copied_edited === 1;
  if (!edited) {
    return { ...messageOf({ subject, body, block }), edited, at };
  }
  // Words approved but never sent aren't what was copied.
  const edit = sent || mail?.copied === true ? mail?.edit : undefined;
  return edit && { ...edit, edited, at };
};
/** Whose words the edit of `row` is: whoever copied it, else whoever approved it. Null without one. */
export const editorOf = (
  row: Pick<MailRow, "mail" | "decided_by"> & { copied_by: string | null }
): string | null => {
  const mail = mailOf(row);
  if (mail?.edit === undefined) {
    return null;
  }
  return mail.copied === true ? row.copied_by : row.decided_by;
};
/** Everybody whose words may be in the edit of `row`: whoever made it, and all who edited its draft before. */
export const editorsOf = (
  row: Parameters<typeof editorOf>[0]
): (string | null)[] => {
  const mail = mailOf(row);
  return [
    ...(mail?.editors ?? []),
    ...(mail?.edit === undefined ? [] : [editorOf(row)]),
  ];
};
/** Whose the signature under `row` is: whoever approved it. Null without one. */
export const signerOf = (
  row: Pick<MailRow, "mail" | "decided_by">
): string | null =>
  mailOf(row)?.signature === undefined ? null : row.decided_by;
/** What a card says went out under a reply. */
export const signatureOf = (
  row: Pick<MailRow, "mail"> & { body: string | null }
): Pick<Card, "signature"> => {
  const mail = mailOf(row);
  return mail?.state !== "sent" ||
    mail.signature === undefined ||
    row.body === null
    ? {}
    : { signature: mail.signature };
};
/** What a card says of an edited approval or copy, and of an edited copy whose wording was erased. */
export const editOf = (
  row: Pick<MailRow, "mail"> & { body: string | null }
): Pick<Card, "copiedEdited" | "edit"> => {
  const mail = mailOf(row);
  if (mail === null) {
    return {};
  }
  if (mail.edit === undefined) {
    return mail.copied === true ? { copiedEdited: true } : {};
  }
  return row.body === null
    ? {}
    : {
        edit: {
          ...mail.edit,
          ...(mail.copied ? { copied: true as const } : {}),
        },
      };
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
