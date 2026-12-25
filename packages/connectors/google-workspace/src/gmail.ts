import {
  attachedFiles,
  attachments,
  checkReadable,
  contentAs,
  fromBase64,
  page,
  tool,
  ToolError,
  v,
} from "@grasp-os/sdk/connector";
import type { Api, Infer, ToolArgs, ToolCall } from "@grasp-os/sdk/connector";
import { isMessageId } from "@grasp-os/sdk/connector/formats";

import { checkAddressed, gmailHost, googleScope, nextOf } from "./google.ts";
import {
  attachmentsOf,
  bodyPartOf,
  headerSchema,
  partSchema,
  rawMessage,
  textOf,
} from "./mime.ts";
import type { Part } from "./mime.ts";

// Gmail, one mailbox per call, always as `/gmail/v1/users/{userId}` with
// the mailbox's address, never `me`, so a call's capability binds every
// request to its mailbox; but for `gmail.users.me.messages.list`, which names
// none and reads the connected account's own (`ownMailbox`). Google lets a person's token reach their own
// mailbox only; the binding still holds each call to the one a permission
// names. Labels aren't a scope: a permission is for a whole mailbox.
// Reading, labelling and drafting stay in the person's own mailbox
// (`own`), unlike Microsoft's shared mailboxes; sending reaches whoever the
// message goes to (`others`). Labelling never moves a message to the trash
// or to spam: Gmail deletes either for good after 30 days, and spam
// reports its sender to Google.

const users = `${gmailHost}/gmail/v1/users/{userId}`;
const messages = `${users}/messages`;
const message = `${messages}/{id}`;
const attachment = `${messages}/{messageId}/attachments/{id}`;
const thread = `${users}/threads/{id}`;
const labels = `${users}/labels`;
const modify = `${message}/modify`;
const send = `${messages}/send`;
const drafts = `${users}/drafts`;

/** A mailbox: its address (`checkAddressed`). Google's `me` alias isn't one. */
const userIdArg = v.string().max(256).segment();

/**
 * The connected account's own mailbox, as Google's `me` names it, its
 * messages and one message: the one tool that takes no mailbox
 * (`gmail.users.me.messages.list`) reads only these, and so does the sync of
 * the person's own mailbox for the Brain (gmail-items.ts), which reads
 * through that tool's routes. A user's token reaches its own mailbox
 * only, so `me` is no alias of another: it is the connection's own. A
 * message is `{message}`, as the sync's items name it, so connect's
 * egress holds a content read of the sync to the messages asked for.
 */
export const ownMailbox = `${gmailHost}/gmail/v1/users/me`;
export const ownMessages = `${ownMailbox}/messages`;
export const ownMessage = `${ownMessages}/{message}`;

/**
 * What each Gmail tool's description says of its mailbox, as no argument
 * carries words of its own: Google names it `userId` and takes `me`, which
 * no call here does (`checkAddressed`), nor connect's check of a chat's
 * agent (its mailboxes.ts).
 */
const mailboxNamed =
  "Name the mailbox in userId by its email address, such as name@company.com: Google's alias me isn't taken.";

/**
 * What each list of messages says of `snippet`: read as the whole message,
 * it hides what stands further down.
 */
const snippetNamed =
  "no bodies (snippet is only how a message begins: open the message with gmail.users.messages.get for what it says)";

/** An ID Gmail gives a message. */
const idArg = v.string().min(1).max(1024).segment();

/** Label IDs: system ones (`INBOX`, `UNREAD`) or the mailbox's own (`Label_12`). */
const labelIdsArg = v.array(v.string().min(1).max(128)).max(100).optional();

/**
 * The system labels a label change never adds: Gmail deletes what is in
 * them for good after 30 days, and spam also reports the sender.
 */
const deletingLabels: ReadonlySet<string> = new Set(["TRASH", "SPAM"]);

/** The headers a message's metadata is read with. */
const summaryHeaders = ["Subject", "From", "To", "Cc", "Message-ID"];

/** The headers a conversation's messages are read with: what a reply needs too. */
const threadHeaders = [...summaryHeaders, "Reply-To", "References"];

/** The headers a read of a whole message passes on. */
const messageHeaders = new Set(
  [...summaryHeaders, "Bcc", "Reply-To"].map((name) => name.toLowerCase())
);

/** A message as Gmail gives it, narrowed to what a summary says. */
const listedMessage = v.object({
  id: v.string(),
  threadId: v.string().optional(),
  labelIds: v.array(v.string()).optional(),
  snippet: v.string().optional(),
  internalDate: v.string().optional(),
  payload: v
    .object({
      mimeType: v.string().optional(),
      headers: v.array(headerSchema).optional(),
    })
    .optional(),
});
type ListedMessage = Infer<typeof listedMessage>;

/**
 * A message as a read answers it, with `internalDate` in ISO too: from
 * milliseconds an agent can't tell which day "tomorrow" in a mail is.
 */
const datedMessage = listedMessage.extend({
  receivedAt: v.string().optional(),
});

/**
 * `read` with when Gmail received it, if Gmail says so. Never its Date
 * header: that is its sender's word.
 */
const dated = <Read extends Pick<ListedMessage, "internalDate">>(
  read: Read
): Read & { receivedAt?: string } =>
  /^\d{1,15}$/u.test(read.internalDate ?? "")
    ? {
        ...read,
        receivedAt: new Date(Number(read.internalDate)).toISOString(),
      }
    : read;

/** A message as Gmail gives it with all its parts. */
const fullMessage = v.object({
  id: v.string(),
  threadId: v.string().optional(),
  labelIds: v.array(v.string()).optional(),
  snippet: v.string().optional(),
  internalDate: v.string().optional(),
  payload: partSchema.optional(),
});

/** How a message's body comes back: as its text part, or its HTML part. */
const bodyType = v.enum(["text", "html"]);

/** Messages a list returns unless asked for more. */
const defaultMaxResults = 10;

/** Message reads a list sends at once. */
const concurrentReads = 5;

/**
 * How one message of a mailbox is read: its route, its mailbox's part of
 * the path, and the parameter that names the message.
 */
interface MessageRoute {
  route: string;
  path: Readonly<Record<string, string>>;
  param: "id" | "message";
}

/** A message's metadata, or `null` if it's gone since it was listed. */
const metadataOf = async (
  api: Api,
  { route, path, param }: MessageRoute,
  id: string
): Promise<ListedMessage | null> => {
  try {
    return await api.get(route, {
      path: { ...path, [param]: id },
      query: { format: "metadata", metadataHeaders: summaryHeaders },
      returns: listedMessage,
    });
  } catch (error) {
    if (error instanceof ToolError && error.details?.code === "not_found") {
      return null;
    }
    throw error;
  }
};

/**
 * A page of a mailbox's messages with their metadata, listed through
 * `list` and each read as `one` says, within the path its `path` names.
 */
const messagesPage = async (
  api: Api,
  { list, one }: { list: string; one: MessageRoute },
  {
    labelIds,
    q,
    maxResults = defaultMaxResults,
    pageToken,
  }: {
    labelIds?: string[] | undefined;
    q?: string | undefined;
    maxResults?: number | undefined;
    pageToken?: string | undefined;
  }
) => {
  const listed = await api.get(list, {
    path: one.path,
    query: { maxResults, q, labelIds, pageToken },
    returns: v.object({
      messages: v.array(v.object({ id: v.string() })).optional(),
      nextPageToken: v.string().optional(),
    }),
  });
  // No more than a page, a few at a time; one deleted since it was
  // listed (404) is left out.
  const ids = (listed.messages ?? []).slice(0, maxResults).map(({ id }) => id);
  const items: ListedMessage[] = [];
  for (let start = 0; start < ids.length; start += concurrentReads) {
    // oxlint-disable-next-line no-await-in-loop -- a few reads at a time
    const read = await Promise.all(
      ids
        .slice(start, start + concurrentReads)
        .map(async (id) => await metadataOf(api, one, id))
    );
    items.push(...read.filter((each) => each !== null));
  }
  return { items: items.map(dated), next: nextOf(listed.nextPageToken) };
};

/**
 * A part's bytes: inline, or fetched by the attachment ID this read of the
 * message gave it. Within the read limit by the size Gmail reports before
 * a fetch, and by the size of what came after it: the report is Gmail's
 * word, not the content.
 */
const partBytes = async (
  api: Api,
  userId: string,
  messageId: string,
  part: Part
): Promise<Uint8Array> => {
  const { attachmentId = "", data, size } = part.body ?? {};
  let encoded = data;
  if (encoded === undefined) {
    checkReadable(size ?? 0);
    ({ data: encoded } = await api.get(attachment, {
      path: { userId, messageId, id: attachmentId },
      returns: v.object({ data: v.string() }),
    }));
  }
  const bytes = fromBase64(encoded);
  checkReadable(bytes.byteLength);
  return bytes;
};

/** A message Gmail sent, made or relabelled, as it answers. */
const writtenMessage = v.object({
  id: v.string(),
  threadId: v.string().optional(),
  labelIds: v.array(v.string()).optional(),
});

const draft = v.object({ id: v.string(), message: writtenMessage });

const recipients = v.array(v.string().max(256).email()).max(100);

/** A Message-ID in angle brackets (`checkThreading` checks it is one). */
const messageIdArg = v.string().min(5).max(512);

/** A message to send or keep as a draft. */
const outgoingArgs = {
  userId: userIdArg,
  subject: v.string().max(1024),
  body: v.string().max(1024 * 1024),
  bodyType: bodyType.optional(),
  to: recipients.min(1),
  cc: recipients.optional(),
  bcc: recipients.optional(),
  replyTo: recipients.optional(),
  /** For a reply: the conversation it goes in, and the message it answers. */
  threadId: idArg.optional(),
  inReplyTo: messageIdArg.optional(),
  references: v.array(messageIdArg).max(100).optional(),
  attachments,
};

/**
 * Refuses, before anything is sent, a message only half in a conversation
 * (Gmail files a reply by both its thread and its headers), or one naming
 * something that isn't a Message-ID, which its headers would carry.
 */
const checkThreading = ({
  threadId,
  inReplyTo,
  references = [],
}: Pick<
  ToolArgs<typeof outgoingArgs>,
  "threadId" | "inReplyTo" | "references"
>): void => {
  if (
    (threadId === undefined) !== (inReplyTo === undefined) ||
    (inReplyTo === undefined && references.length > 0)
  ) {
    throw new ToolError(
      "A reply names both its conversation (threadId) and the message it answers (inReplyTo)",
      { code: "invalid" }
    );
  }
  if (
    ![...(inReplyTo === undefined ? [] : [inReplyTo]), ...references].every(
      isMessageId
    )
  ) {
    throw new ToolError(
      "Invalid input: inReplyTo and references take Message-IDs, such as <id@example.com>",
      { code: "invalid" }
    );
  }
};

/** What an outgoing message's description says of a reply. */
const replyNamed =
  "To reply in a conversation, give its threadId, the answered message's Message-ID header as inReplyTo and its References header's IDs as references (all from gmail.users.threads.get), and its subject.";

/**
 * A message as the person asked to confirm it reads it: every one of
 * {@link outgoingArgs}, so nothing it sends goes unshown.
 */
const outgoingFields = [
  { label: "From", arg: "userId" },
  { label: "To", arg: "to" },
  { label: "Cc", arg: "cc" },
  { label: "Bcc", arg: "bcc" },
  { label: "Reply to", arg: "replyTo" },
  { label: "Conversation", arg: "threadId" },
  { label: "Answers message", arg: "inReplyTo" },
  { label: "Earlier messages", arg: "references" },
  { label: "Subject", arg: "subject" },
  { label: "Body", arg: "body" },
  { label: "Body format", arg: "bodyType" },
  { label: "Attachments", arg: "attachments" },
] as const;

/** Who a message goes to: what core records with a run's stamp. */
const outgoingMail = { recipients: ["to", "cc", "bcc"] } as const;

/**
 * The message as Gmail's `raw` takes it, from the mailbox itself, with
 * the call's stamp as a header if it has one: each copy Gmail delivers
 * keeps it, so the copy a watched mailbox receives names the run that sent
 * it (core's workflows/mail-stamps.ts).
 */
const rawOf = (
  args: ToolArgs<typeof outgoingArgs>,
  call: Pick<ToolCall, "stamp" | "files">
): string =>
  rawMessage({
    from: args.userId,
    subject: args.subject,
    body: args.body,
    bodyType: args.bodyType ?? "text",
    to: args.to,
    cc: args.cc ?? [],
    bcc: args.bcc ?? [],
    replyTo: args.replyTo ?? [],
    inReplyTo: args.inReplyTo,
    references: args.references,
    stamp: call.stamp,
    attachments: attachedFiles(args.attachments, call),
  });

export const gmailTools = {
  "gmail.users.messages.list": tool({
    description: `Lists the messages of a mailbox by its address, newest first, with their metadata and ${snippetNamed}: those with every label in labelIds (a label ID from gmail.users.labels.list, or a system one such as INBOX or UNREAD) and matching q, a Gmail search such as 'from:billing has:attachment after:2026/09/01'. ${mailboxNamed}`,
    args: {
      userId: userIdArg,
      labelIds: labelIdsArg,
      q: v.string().min(1).max(512).optional(),
      maxResults: v.number().integer().min(1).max(25).optional(),
      pageToken: v.string().min(1).max(4096).optional(),
    },
    returns: page(datedMessage),
    readOnly: true,
    mail: true,
    reach: "own",
    resource: "userId",
    scopes: [googleScope("gmail.readonly")],
    // Gmail lists IDs only; each message's metadata is one more request.
    routes: [`GET ${messages}`, `GET ${message}`],
    handler: async ({ api }, { userId, ...args }) => {
      checkAddressed("userId", userId);
      return await messagesPage(
        api,
        {
          list: messages,
          one: { route: message, path: { userId }, param: "id" },
        },
        args
      );
    },
  }),
  // The connected account's own mailbox, naming none: the read the sync of
  // the person's own mailbox for the Brain is carried by (gmail-items.ts),
  // which is read on a person's own connection only, of a sync that takes
  // no place. Its class is the list tool's, by the same declaration.
  "gmail.users.me.messages.list": tool({
    description: `Lists messages in the connected mailbox, the connected account's own, newest first, with their metadata and ${snippetNamed}: those with every label in labelIds (a label ID from gmail.users.labels.list, or a system one such as INBOX or UNREAD) and matching q, a Gmail search such as 'from:billing has:attachment after:2026/09/01'.`,
    args: {
      labelIds: labelIdsArg,
      q: v.string().min(1).max(512).optional(),
      maxResults: v.number().integer().min(1).max(25).optional(),
      pageToken: v.string().min(1).max(4096).optional(),
    },
    returns: page(datedMessage),
    readOnly: true,
    mail: true,
    reach: "own",
    scopes: [googleScope("gmail.readonly")],
    routes: [`GET ${ownMessages}`, `GET ${ownMessage}`],
    handler: async ({ api }, args) =>
      await messagesPage(
        api,
        {
          list: ownMessages,
          one: { route: ownMessage, path: {}, param: "message" },
        },
        args
      ),
  }),
  "gmail.users.messages.get": tool({
    description: `Gets one message of a mailbox with its headers, its body as text (bodyType html for its HTML part), and its attachments' parts, names, types and sizes (read one with gmail.users.messages.attachments.get). The body is null when the message has no text or HTML body. ${mailboxNamed}`,
    args: { userId: userIdArg, id: idArg, bodyType: bodyType.optional() },
    returns: datedMessage.extend({
      body: v.object({ contentType: bodyType, content: v.string() }).nullable(),
      attachments: v.array(
        v.object({
          partId: v.string(),
          filename: v.string(),
          mimeType: v.string().nullable(),
          size: v.number(),
          isInline: v.boolean(),
        })
      ),
    }),
    readOnly: true,
    // One item's content: what the Brain keeps of a person's own (GRA-1730).
    answersItem: true,
    mail: true,
    reach: "own",
    resource: "userId",
    scopes: [googleScope("gmail.readonly")],
    routes: [`GET ${message}`, `GET ${attachment}`],
    handler: async ({ api }, { userId, id, bodyType: prefer = "text" }) => {
      checkAddressed("userId", userId);
      const { payload, ...read } = await api.get(message, {
        path: { userId, id },
        query: { format: "full" },
        returns: fullMessage,
      });
      // A body too large for Gmail to send inline is fetched as its
      // attachments are, up to the same limit.
      const found = bodyPartOf(payload, prefer);
      const body =
        found === null
          ? null
          : {
              contentType: found.contentType,
              content: textOf(
                found.part,
                await partBytes(api, userId, read.id, found.part)
              ),
            };
      return {
        ...dated(read),
        payload: {
          mimeType: payload?.mimeType,
          headers: payload?.headers?.filter(({ name }) =>
            messageHeaders.has(name.toLowerCase())
          ),
        },
        body,
        attachments: attachmentsOf(payload).map(
          ({ id: partId, name, contentType, size, isInline }) => ({
            partId,
            filename: name,
            mimeType: contentType,
            size,
            isInline,
          })
        ),
      };
    },
  }),
  "gmail.users.messages.attachments.get": tool({
    description: `Reads an attachment of a message by its partId (from gmail.users.messages.get): as text, or as base64 to extract its content (a PDF, say). Up to 4 MiB. ${mailboxNamed}`,
    args: {
      userId: userIdArg,
      messageId: idArg,
      partId: v.string().min(1).max(64),
      as: v.enum(["text", "base64"]).optional(),
    },
    returns: v.object({
      /** The part, named apart from its message: `<messageId>/<partId>`. */
      id: v.string(),
      messageId: v.string(),
      partId: v.string(),
      name: v.string(),
      contentType: v.string().nullable(),
      size: v.number(),
      encoding: v.enum(["text", "base64"]),
      content: v.string(),
    }),
    readOnly: true,
    // One item's content: what the Brain keeps of a person's own (GRA-1730).
    answersItem: true,
    // A workflow action may keep it as a file of its run (GRA-886).
    answersFile: true,
    mail: true,
    reach: "own",
    resource: "userId",
    scopes: [googleScope("gmail.readonly")],
    routes: [`GET ${attachment}`, `GET ${message}`],
    handler: async ({ api }, { userId, messageId, partId, as = "base64" }) => {
      checkAddressed("userId", userId);
      // The message first, for the part's name, size and current attachment
      // ID: Gmail's attachment IDs change on every read, its part IDs don't.
      const read = await api.get(message, {
        path: { userId, id: messageId },
        query: { format: "full" },
        returns: fullMessage,
      });
      const found = attachmentsOf(read.payload).find(
        (each) => each.id === partId
      );
      if (found === undefined) {
        throw new ToolError("This message has no such attachment", {
          code: "not_found",
        });
      }
      checkReadable(found.size);
      const bytes = await partBytes(api, userId, read.id, found.part);
      return {
        id: `${read.id}/${found.id}`,
        messageId: read.id,
        partId: found.id,
        name: found.name,
        contentType: found.contentType,
        size: bytes.byteLength,
        ...contentAs(bytes, as),
      };
    },
  }),
  "gmail.users.threads.get": tool({
    description: `Gets a conversation of a mailbox by its threadId: its messages, oldest first, with their metadata and no bodies (read one with gmail.users.messages.get). ${mailboxNamed}`,
    args: { userId: userIdArg, id: idArg },
    returns: v.object({ id: v.string(), messages: v.array(datedMessage) }),
    readOnly: true,
    mail: true,
    reach: "own",
    resource: "userId",
    scopes: [googleScope("gmail.readonly")],
    routes: [`GET ${thread}`],
    handler: async ({ api }, { userId, id }) => {
      checkAddressed("userId", userId);
      const read = await api.get(thread, {
        path: { userId, id },
        query: { format: "metadata", metadataHeaders: threadHeaders },
        returns: v.object({
          id: v.string(),
          messages: v.array(listedMessage).optional(),
        }),
      });
      return { id: read.id, messages: (read.messages ?? []).map(dated) };
    },
  }),
  "gmail.users.labels.list": tool({
    description: `Lists a mailbox's labels, system ones (INBOX, UNREAD) and its own, with the IDs gmail.users.messages.list and gmail.users.messages.modify take. ${mailboxNamed}`,
    args: { userId: userIdArg },
    returns: page(
      v.object({
        id: v.string(),
        name: v.string(),
        type: v.string().optional(),
      })
    ),
    readOnly: true,
    mail: true,
    reach: "own",
    resource: "userId",
    scopes: [googleScope("gmail.readonly")],
    routes: [`GET ${labels}`],
    handler: async ({ api }, { userId }) => {
      checkAddressed("userId", userId);
      const listed = await api.get(labels, {
        path: { userId },
        returns: v.object({
          labels: v
            .array(
              v.object({
                id: v.string(),
                name: v.string(),
                type: v.string().optional(),
              })
            )
            .optional(),
        }),
      });
      // Gmail answers every label at once.
      return { items: listed.labels ?? [], next: null };
    },
  }),
  "gmail.users.messages.modify": tool({
    description: `Adds labels to a message of a mailbox and removes others: to label it, mark it read (remove UNREAD) or move it (add a label, remove INBOX to archive). Adding SPAM or TRASH is refused. ${mailboxNamed}`,
    args: {
      userId: userIdArg,
      id: idArg,
      addLabelIds: labelIdsArg,
      removeLabelIds: labelIdsArg,
    },
    returns: writtenMessage,
    readOnly: false,
    mail: true,
    reach: "own",
    // Adding labels a message has and removing ones it lacks changes
    // nothing: sent again, it leaves the same labels (within the recovery
    // horizon, before people relabel it).
    repeatable: true,
    resource: "userId",
    scopes: [googleScope("gmail.modify")],
    routes: [`POST ${modify}`],
    describe: {
      title: "Change an email's labels",
      fields: [
        { label: "Mailbox", arg: "userId" },
        { label: "Message", arg: "id" },
        { label: "Add labels", arg: "addLabelIds" },
        { label: "Remove labels", arg: "removeLabelIds" },
      ],
    },
    handler: async (
      { api },
      { userId, id, addLabelIds = [], removeLabelIds = [] }
    ) => {
      checkAddressed("userId", userId);
      if (
        addLabelIds.some((label) =>
          deletingLabels.has(label.trim().toUpperCase())
        )
      ) {
        throw new ToolError(
          "Moving a message to the trash or to spam deletes it: no label change does that",
          { code: "invalid" }
        );
      }
      if (addLabelIds.length === 0 && removeLabelIds.length === 0) {
        throw new ToolError("Name a label to add or to remove", {
          code: "invalid",
        });
      }
      return await api.post(modify, {
        path: { userId, id },
        body: { addLabelIds, removeLabelIds },
        returns: writtenMessage,
      });
    },
  }),
  "gmail.users.messages.send": tool({
    description: `Sends a message from a mailbox, keeping a copy in its Sent label. ${replyNamed} ${mailboxNamed}`,
    args: outgoingArgs,
    returns: writtenMessage,
    readOnly: false,
    takesFiles: true,
    mail: outgoingMail,
    reach: "others",
    resource: "userId",
    scopes: [googleScope("gmail.send")],
    routes: [`POST ${send}`],
    describe: {
      title: "Send an email",
      fields: outgoingFields,
      shows: {
        kind: "email",
        to: ["to"],
        cc: ["cc"],
        bcc: ["bcc"],
        subject: ["subject"],
        body: ["body"],
      },
    },
    handler: async ({ api, call }, args) => {
      checkAddressed("userId", args.userId);
      checkThreading(args);
      return await api.post(send, {
        path: { userId: args.userId },
        body: { raw: rawOf(args, call), threadId: args.threadId },
        returns: writtenMessage,
      });
    },
  }),
  "gmail.users.drafts.create": tool({
    description: `Creates a draft in a mailbox, for a person to review and send. ${replyNamed} ${mailboxNamed}`,
    args: outgoingArgs,
    returns: draft,
    readOnly: false,
    takesFiles: true,
    mail: outgoingMail,
    reach: "own",
    resource: "userId",
    scopes: [googleScope("gmail.modify")],
    routes: [`POST ${drafts}`],
    describe: { title: "Create a draft email", fields: outgoingFields },
    handler: async ({ api, call }, args) => {
      checkAddressed("userId", args.userId);
      checkThreading(args);
      return await api.post(drafts, {
        path: { userId: args.userId },
        body: { message: { raw: rawOf(args, call), threadId: args.threadId } },
        returns: draft,
      });
    },
  }),
};
