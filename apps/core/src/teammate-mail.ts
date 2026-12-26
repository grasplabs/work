import { teammateMailPrefix } from "@grasp-os/shared/connect";
import { isExpectedError } from "@grasp-os/shared/errors";
import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { cleanTeammateText } from "@grasp-os/shared/teammates";
import type { Mailbox, Slot } from "@grasp-os/shared/teammates";

import { signedHomeCall } from "./bindings/bindings.ts";
import {
  homeAuthority,
  homeCall,
  homeReachOf,
  mailboxSignature,
  sendActionOf,
  signed,
} from "./home-calls.ts";
import { refuse } from "./teammate-access.ts";
import type { Outcome, Receipt } from "./teammate-delivery.ts";

/** A new message: Home's own action for Outlook only answers one. */
const mailAction = (mailbox: Pick<Mailbox, "provider">) =>
  mailbox.provider === "google" ? sendActionOf(mailbox) : "users.sendMail";

/** The person's own mailboxes, each at its primary address, and whether each may send. */
const ownMailboxesOf = async (env: Env, person: Identity) => {
  const { suites, tools } = await homeReachOf(env, person);
  return suites
    .filter(({ primary }) => primary === true)
    .map(({ connectionId, provider, mailbox }) => ({
      mailbox: { connectionId, provider, from: mailbox },
      sends: tools.some(
        (tool) =>
          tool.connectionId === connectionId &&
          tool.action === mailAction({ provider })
      ),
    }));
};

/**
 * `mailbox` with the signature its mail goes out with. One that can't be read
 * now is left out, as it is then from what its reviewer reads as well.
 */
const withSignature = async (
  env: Env,
  personId: string,
  mailbox: Mailbox
): Promise<Mailbox> => {
  const signature = cleanTeammateText(
    (await mailboxSignature(env, personId, mailbox).catch((error: unknown) => {
      log.warn("teammate.signature_unread", errorFields(error));
      return null;
    })) ?? ""
  );
  return signature === "" ? mailbox : { ...mailbox, signature };
};

/** Whether `shown`, which a page put under the reply, is the signature its mailbox has now. */
export const signatureStands = async (
  env: Env,
  personId: string,
  { signature: shown, ...mailbox }: Mailbox
): Promise<boolean> => {
  if (shown === undefined) {
    return true;
  }
  const { signature } = await withSignature(env, personId, mailbox);
  return signature === shown;
};

/**
 * The mailboxes `person` may send a teammate's reply from, each with its
 * signature. None where they
 * have none; where they have, but none may send, their company hasn't turned
 * that on, and it says so.
 */
export const mailboxesOf = async (
  env: Env,
  person: Identity
): Promise<Mailbox[]> => {
  const own = await ownMailboxesOf(env, person);
  if (own.length > 0 && !own.some(({ sends }) => sends)) {
    throw homePreferencesErrors.create("home.sending_off");
  }
  return await Promise.all(
    own.flatMap(({ mailbox, sends }) =>
      sends ? [withSignature(env, person.userId, mailbox)] : []
    )
  );
};

/**
 * The mailbox `person` chose, if they may still send from it, with the
 * signature they read under the reply: never one that changed since.
 */
export const mailboxOf = async (
  env: Env,
  person: Identity,
  { connectionId, from, signature }: Omit<Mailbox, "provider">
): Promise<Mailbox> => {
  const own = await ownMailboxesOf(env, person);
  const { mailbox } =
    own.find(
      (each) =>
        each.sends &&
        each.mailbox.connectionId === connectionId &&
        each.mailbox.from === from
    ) ?? refuse("mailbox_unavailable");
  return signature === undefined ? mailbox : { ...mailbox, signature };
};

/**
 * Of the times a reply offered, those `text` may still name: any figure in
 * it that is their hour keeps them, however its reviewer shortened the rest.
 * Another time they typed is theirs to keep: no calendar vouches for it.
 */
export const slotsKept = (slots: Slot[], text: string): Slot[] => {
  if (slots.length === 0) {
    return [];
  }
  const figures = new Set((text.match(/\d+/gu) ?? []).map(Number));
  return slots.filter(({ start, zone }) => {
    const hour = Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        hour: "2-digit",
        hourCycle: "h23",
      }).format(new Date(start))
    );
    return figures.has(hour) || figures.has(hour % 12 || 12);
  });
};

/** One key for each approval: a repeat never sends again. */
export const receiptOf = (
  { provider, connectionId }: Mailbox,
  draftId: string,
  revision: number
): Receipt => ({
  provider,
  connectionId,
  press: `${teammateMailPrefix}${draftId}:${revision}`,
});

export const sendMail = async (
  env: Env,
  personId: string,
  mailbox: Mailbox,
  {
    to,
    subject,
    text,
    press,
    beforeSend,
  }: {
    to: string;
    subject: string;
    text: string;
    press: string;
    beforeSend: () => Promise<void>;
  }
) => {
  const { from, connectionId, provider, signature = null } = mailbox;
  const body = signed(text, signature);
  await homeCall(env, {
    personId,
    connectionId,
    action: mailAction(mailbox),
    press,
    beforeSend,
    input:
      provider === "google"
        ? { userId: from, to: [to], subject, body }
        : {
            mailbox: from,
            message: {
              subject,
              body: { contentType: "text", content: body },
              toRecipients: [{ emailAddress: { address: to } }],
            },
          },
  });
};

/**
 * What connect kept of the very send `receipt` names; undefined while it is
 * still under way or connect can't be asked. Only its own record says that
 * it was sent, or refused: one that is missing or expired says neither.
 */
export const outcomeOf = async (
  env: Env,
  personId: string | null,
  receipt: Receipt | null
): Promise<Outcome | undefined> => {
  if (personId === null || receipt === null) {
    return { state: "unknown" };
  }
  const { connectionId, press: idempotencyKey } = receipt;
  const call = { connectionId, action: mailAction(receipt), idempotencyKey };
  try {
    const { capability } = await signedHomeCall(
      env,
      { authority: homeAuthority(personId), connectionId, press: true },
      call
    );
    const result = await env.CONNECT.heldOutcome({ ...call, capability });
    if (result.state === "sending") {
      return undefined;
    }
    if (result.state === "done") {
      return { state: "sent" };
    }
    return result.state === "failed" &&
      result.reason === "connect.action_failed"
      ? { state: "refused", code: "teammate.send_refused" }
      : { state: "unknown" };
  } catch (error) {
    log.warn("teammate.send_unread", errorFields(error));
    return isExpectedError(error) ? { state: "unknown" } : undefined;
  }
};
