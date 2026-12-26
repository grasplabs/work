import {
  attachedFiles,
  attachments,
  toBase64,
  tool,
  ToolError,
  v,
} from "@grasp-os/sdk/connector";
import type { Api, Infer } from "@grasp-os/sdk/connector";
import {
  addressesOf as mailboxesOf,
  isMessageId,
  mimeMessage,
} from "@grasp-os/sdk/connector/formats";

import { effectTag, graphId, mailbox, mailboxNamed } from "./graph.ts";
import {
  Draft,
  findByEffect,
  messageRoute,
  messagesRoute,
  recipients,
  stampOf,
} from "./mail.ts";
import { htmlLines } from "./text.ts";

// Replies to one message of a mailbox, in its conversation: a draft, made
// by Graph's `createReply` and left in the mailbox's Drafts for the person
// to send from Outlook, or sent at once by its `reply`, as users.sendMail
// sends a new message. Like users.messages.create, a draft stays in the
// mailbox, but the tool rules find it reaching whom it is addressed to, and
// it is declared as far as they find (users.messages.create says why).
//
// Whom it goes to is the call's args, so the person confirming the call
// sees it, and it can only be someone on the message replied to: its
// sender (or the address it asks replies to go to), and with `replyAll`
// also its To and Cc. The recipients are set as given, never left to
// Graph, so a reply goes to exactly whom the person was shown.

const draftRoute = "/users/{mailbox}/messages/{message}/createReply";
const replyRoute = "/users/{mailbox}/messages/{message}/reply";

const Recipient = v.object({
  emailAddress: v
    .object({ address: v.string().nullable().optional() })
    .nullable()
    .optional(),
});

/** The people on the message replied to. */
const Original = v.object({
  internetMessageId: v.string().nullable().optional(),
  subject: v.string().nullable().optional(),
  from: Recipient.nullable().optional(),
  replyTo: v.array(Recipient).nullable().optional(),
  toRecipients: v.array(Recipient).nullable().optional(),
  ccRecipients: v.array(Recipient).nullable().optional(),
});

type Address = { emailAddress?: { address?: string | null } | null } | null;

/** Addresses as they compare: Exchange matches them case-insensitively. */
const addressesOf = (values: readonly (Address | undefined)[]): Set<string> =>
  new Set(
    values.flatMap((value) => {
      const address = value?.emailAddress?.address ?? "";
      return address === "" ? [] : [address.toLowerCase()];
    })
  );

interface ReplyTo {
  mailbox: string;
  message: string;
  replyAll?: boolean | undefined;
  toRecipients: { emailAddress: { address: string } }[];
  ccRecipients?: { emailAddress: { address: string } }[] | undefined;
  bccRecipients?: { emailAddress: { address: string } }[] | undefined;
}

/**
 * Refuses a reply to anyone but the people on the message it answers,
 * which is read first, in the same mailbox: with `replyAll` any of them,
 * else its sender or the address it asks replies to go to.
 */
const checkRecipients = async (
  api: Api,
  {
    mailbox: mailboxId,
    message,
    replyAll = false,
    toRecipients,
    ccRecipients = [],
    bccRecipients = [],
  }: ReplyTo,
  withFiles = false
): Promise<Infer<typeof Original>> => {
  const original = await api.get(messageRoute, {
    path: { mailbox: mailboxId, message },
    query: {
      $select: withFiles
        ? "from,replyTo,toRecipients,ccRecipients,internetMessageId,subject"
        : "from,replyTo,toRecipients,ccRecipients",
    },
    returns: Original,
  });
  const sender = addressesOf([original.from, ...(original.replyTo ?? [])]);
  const everyone = new Set([
    ...sender,
    ...addressesOf(original.toRecipients ?? []),
    ...addressesOf(original.ccRecipients ?? []),
  ]);
  const allowed = replyAll ? everyone : sender;
  const strangers = [...toRecipients, ...ccRecipients, ...bccRecipients].filter(
    ({ emailAddress }) => !allowed.has(emailAddress.address.toLowerCase())
  );
  if (!replyAll && ccRecipients.length > 0) {
    throw new ToolError("A reply has no Cc: reply to all for one", {
      code: "invalid",
    });
  }
  if (strangers.length > 0) {
    throw new ToolError(
      replyAll
        ? "A reply goes only to people on the message it replies to"
        : "A reply goes only to the message's sender: reply to all for its other recipients",
      { code: "invalid" }
    );
  }
  // Graph documents the original sender as a recipient of MIME replies.
  // Never send files to that address unless it was explicitly confirmed.
  if (
    withFiles &&
    !addressesOf(toRecipients).has(
      original.from?.emailAddress?.address?.toLowerCase() ?? ""
    )
  ) {
    throw new ToolError(
      "A reply with files must include the original sender in To",
      { code: "invalid" }
    );
  }
  return original;
};

const recipientAddresses = (values: ReplyTo["ccRecipients"] = []) =>
  values.map(({ emailAddress }) => emailAddress.address);

/**
 * A draft's plain text as Graph takes a `comment`, which is HTML: its
 * lines and spaces kept, where HTML would run them together.
 */
const commentOf = (text: string): string =>
  htmlLines(text)
    .map((line) => line.replaceAll(/^ | (?= )/gu, "&nbsp;"))
    .join("<br>");

/** A mailbox's replies, by name, each named from its route. */
export const mailReplyTools = {
  "users.messages.createReply": tool({
    description: `Creates a draft reply to one message of a mailbox, in its conversation, for a person to review and send from Outlook; it never sends. toRecipients is the message's sender (or its reply-to address); with replyAll, toRecipients and ccRecipients may also hold the message's other recipients. The comment is plain text, and goes above the quoted message. ${mailboxNamed}`,
    readOnly: false,
    reach: "others",
    scopes: ["Mail.ReadWrite", "Mail.ReadWrite.Shared"],
    resource: "mailbox",
    mail: { recipients: ["toRecipients", "ccRecipients"] },
    // One write, and no send: the routes that send aren't this tool's, so
    // the egress lets no call of it send anything. `createReply` with
    // the recipients set serves reply-all too, as one tool has one write.
    routes: [
      `POST ${draftRoute}`,
      `GET ${messageRoute}`,
      `GET ${messagesRoute}`,
    ],
    describe: {
      title: "Draft a reply to an email",
      fields: [
        { label: "From", arg: "mailbox" },
        { label: "In reply to", arg: "message" },
        { label: "Reply all", arg: "replyAll" },
        { label: "To", arg: "toRecipients" },
        { label: "Cc", arg: "ccRecipients" },
        { label: "Subject", arg: "subject" },
        { label: "Body", arg: "comment" },
      ],
    },
    args: {
      mailbox,
      message: graphId,
      replyAll: v.boolean().optional(),
      toRecipients: recipients.min(1),
      ccRecipients: recipients.optional(),
      subject: v.string().max(1024),
      comment: v.string().max(1024 * 1024),
    },
    returns: Draft,
    handler: async ({ api, call }, args) => {
      await checkRecipients(api, args);
      // Graph puts the comment above the quoted message, and takes it as
      // HTML (`message.body` would drop the quote); the draft carries
      // the call's effect key, as users.messages.create's does, so `find`
      // can look it up, and the run's stamp, so a watched mailbox's copy
      // names the run.
      return await api.post(draftRoute, {
        path: { mailbox: args.mailbox, message: args.message },
        body: {
          comment: commentOf(args.comment),
          message: {
            subject: args.subject,
            toRecipients: args.toRecipients,
            ccRecipients: args.ccRecipients ?? [],
            ...stampOf(call.stamp),
            ...effectTag(call.key),
          },
        },
        returns: Draft,
      });
    },
    // Made, if a message with its key is in the mailbox: the draft, or the
    // message it became once the person sent it.
    find: async ({ mailbox: mailboxId }, api, call) =>
      await findByEffect(api, mailboxId, call.key),
  }),
  "users.messages.reply": tool({
    description: `Sends a reply to one message of a mailbox, in its conversation, keeping a copy in its Sent Items. toRecipients is the message's sender (or its reply-to address); with replyAll, the recipients may also be the message's other recipients. The body is plain text. To attach files, include the original sender in toRecipients. ${mailboxNamed}`,
    readOnly: false,
    reach: "others",
    takesFiles: true,
    // To send, and to read the message answered.
    scopes: [
      "Mail.Send",
      "Mail.Send.Shared",
      "Mail.Read",
      "Mail.ReadWrite.Shared",
    ],
    resource: "mailbox",
    mail: { recipients: ["toRecipients", "ccRecipients", "bccRecipients"] },
    // No recovery, for the reasons users.sendMail has none.
    routes: [`POST ${replyRoute}`, `GET ${messageRoute}`],
    describe: {
      title: "Reply to an email",
      fields: [
        { label: "From", arg: "mailbox" },
        { label: "In reply to", arg: "message" },
        { label: "Reply all", arg: "replyAll" },
        { label: "To", arg: "toRecipients" },
        { label: "Cc", arg: "ccRecipients" },
        { label: "Bcc", arg: "bccRecipients" },
        { label: "Body", arg: "body" },
        { label: "Attachments", arg: "attachments" },
      ],
    },
    args: {
      mailbox,
      message: graphId,
      replyAll: v.boolean().optional(),
      toRecipients: recipients.min(1),
      ccRecipients: recipients.optional(),
      bccRecipients: recipients.optional(),
      attachments,
      body: v
        .string()
        .min(1)
        .max(1024 * 1024),
    },
    // Graph answers 202, with nothing.
    returns: v.object({}),
    handler: async ({ api, call }, args) => {
      const files = attachedFiles(args.attachments, call);
      const original = await checkRecipients(api, args, files.length > 0);
      const path = { mailbox: args.mailbox, message: args.message };
      // Only MIME can carry files in the one write allowed for a reply.
      if (files.length > 0) {
        const id = original.internetMessageId ?? "";
        if (id.length > 998 - "In-Reply-To: ".length || !isMessageId(id)) {
          throw new ToolError(
            "The original email has no valid Message-ID for a reply with files",
            { code: "invalid" }
          );
        }
        if (mailboxesOf(args.mailbox)[0]?.address !== args.mailbox) {
          throw new ToolError(
            "Use the mailbox email address to reply with files",
            { code: "invalid" }
          );
        }
        const subject = (original.subject ?? "")
          .replaceAll(/[\r\n]+/gu, " ")
          .trim();
        await api.post(replyRoute, {
          path,
          contentType: "text/plain",
          body: toBase64(
            mimeMessage({
              date: new Date(),
              from: args.mailbox,
              to: recipientAddresses(args.toRecipients),
              cc: recipientAddresses(args.ccRecipients),
              bcc: recipientAddresses(args.bccRecipients),
              replyTo: [],
              subject: /^re:/iu.test(subject) ? subject : `Re: ${subject}`,
              inReplyTo: id,
              body: args.body,
              bodyType: "text",
              stamp: call.stamp,
              attachments: files,
            })
          ),
        });
        return {};
      }
      await api.post(replyRoute, {
        path,
        body: {
          message: {
            // The body rather than Graph's `comment`, which it puts in the
            // message as HTML: what was shown is what goes out.
            body: { contentType: "text", content: args.body },
            toRecipients: args.toRecipients,
            ccRecipients: args.ccRecipients ?? [],
            bccRecipients: args.bccRecipients ?? [],
            ...stampOf(call.stamp),
            ...effectTag(call.key),
          },
        },
      });
      return {};
    },
  }),
};
