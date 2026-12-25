import {
  brainContentVersion,
  brainItem,
  contentBytes,
  mailAbout,
  fromBase64,
  sync,
  toBase64,
  ToolError,
  v,
} from "@grasp-os/sdk/connector";
import type {
  Api,
  BrainContent,
  Infer,
  InferInput,
  SyncMode,
  SyncPage,
} from "@grasp-os/sdk/connector";
import { addressesOf, mailboxOf } from "@grasp-os/sdk/connector/formats";

import {
  gmailTools,
  ownMailbox,
  ownMessage as messageRoute,
  ownMessages as messagesRoute,
} from "./gmail.ts";
import { isLastingRefusal, isPathSegment, nextOf } from "./google.ts";
import {
  attachmentsOf,
  bodyParts,
  headerOf,
  messageContent,
  singlePlainBody,
  partSchema,
} from "./mime.ts";
import type { Part } from "./mime.ts";

// A person's own mailbox as the Brain's items, on the declared sync:
// every message in it, then what arrived, what went away and what came
// back, each attachment an item of its own (`partOf` its message), and
// each one's content read by its ID when the Brain asks for it. It
// replaced the native sync of the same name, and says of each item what
// that sync said (its ID, its version, title, when it was sent, who sent
// it, its one reader), so the cut-over neither added the Brain's mail
// again nor left old mail behind; connect's tests pin those items and
// their content (gmail-items.test.ts).
//
// Which mailbox: the connected account's own, as Google's `me` names
// it, through the tool that names no mailbox (`gmail.users.me.messages.list`):
// the sync takes no place, so the Brain reads it on a person's own
// connection alone, as theirs. Every page reads the mailbox's profile
// first, and its owner, the address Google gives, is each item's one
// reader, as core keeps a person's mail in their own store.
//
// How it reads (Gmail's "Synchronize clients with Gmail",
// https://developers.google.com/workspace/gmail/api/guides/sync): the
// mailbox's current `historyId` first, then a listing of every message,
// then the history from that ID, so nothing that arrived during the
// listing is missed. Drafts are left out: they are unfinished, and each
// save is a new message. Every request names its `fields`
// (https://developers.google.com/workspace/gmail/api/guides/performance).
//
// What goes away: a message deleted for good (`messagesDeleted`), one
// moved to the bin or to spam, and one Gmail no longer has when it is
// read; one taken out of the bin or spam comes back. Only label changes
// affecting the message's synced facts change its version. Read and starred
// do not. Where Gmail still gives a message that went away, its attachments
// go with it by their IDs; one deleted for good goes by its
// own ID alone, its attachments `partOf` it.
//
// A history ID Gmail no longer has answers 404 ("If you receive an HTTP
// 404 error response, your application should perform a full sync"):
// every history read sends the ID this sync kept, so a 404 there starts a
// new listing. A 404 anywhere else fails the page as Gmail answered.
//
// Where a page stops: within one call's 50 requests (the profile, one of
// Gmail's pages, then one read per message, five at once), a page's 100
// records and 100 deleted IDs, and its time: connect gives a page's poll
// ten seconds, so a page takes no more messages six seconds after it
// began, once it said one. Where they run out inside one of Gmail's pages, the
// next page reads the same Gmail page again and goes on after the entry
// said last (`after`), by its key, never by a count: Gmail's page may
// have changed in between, a message deleted out of the listing's or a
// new history record changing a message said already. Where that entry
// is no longer there, it reads the page from its start again, and the
// index tells core only what changed. Each message is said once per
// Gmail page, as its last change there has it, keyed by that change, so
// a page never holds an ID both as a record and as deleted, and a later
// change to a message said already is said again.

const profileRoute = `${ownMailbox}/profile`;
const historyRoute = `${ownMailbox}/history`;

/**
 * An attachment of a message: Gmail's attachment ID changes on every read
 * of the message, so the content read looks it up through the message
 * (`free`), and connect's egress holds `{message}` to the IDs asked for.
 */
const attachmentRoute = `${messagesRoute}/{message}/attachments/{attachment}`;

/** Every request one call of the connector may send (connect's `connectorIsolateRequests`). */
const requestsPerRead = 50;

/** What a page asks before its messages: the profile, and one of Gmail's pages. */
const requestsPerPage = 2;

/**
 * Messages asked of Gmail per page of the listing, and history records per
 * page of the history: within what one call may read of them, one request
 * each, after the profile and the page itself.
 */
const gmailPageSize = 40;

/** Message reads a page sends at once, as `gmail.ts` lists them. */
const concurrentReads = 5;

/**
 * How long after it starts a page takes no more messages, in ms, once it
 * has said one: connect gives a page's poll ten seconds, the isolate and
 * its requests together (declared-events.ts `pollTimeoutMs`), and a
 * page past that stages nothing and is read again from the same place.
 * The rest is for loading the isolate, the profile and Gmail's page
 * before, the reads under way, and the answer.
 */
const pageMillis = 6000;

/** Records, and deleted IDs, one page of a sync answers at most. */
const maxPageIds = 100;

/**
 * A message's attachments kept as items: all a page's records but the
 * message's own, so one message always fits a page. The rest of a message
 * with more are left out, and so never read (gmail-items.test.ts).
 */
const maxAttachments = maxPageIds - 1;

/**
 * The largest message or attachment whose content is read: what a tool
 * reads (`maxReadBytes`), as the native sync read, so nothing has content
 * after the cut-over that it hadn't before.
 */
const maxItemBytes = 4 * 1024 * 1024;

/**
 * The content one read answers together, as JSON (`syncPageLimits
 * .contentBytes`): an item that would take it past what is left of this
 * is left for the Brain to ask for again, and one past all of it gets
 * none. Checked before a download where Gmail says a part's size, and
 * again after it, so no more is held than the read answers.
 */
const maxReadBytes = 8 * 1024 * 1024;

/** What an item's content takes as JSON besides itself: its ID, type, keys. */
const contentOverheadBytes = 1024;

/** Labels whose messages aren't synced: they went away, or aren't sent yet. */
const awayLabels: ReadonlySet<string> = new Set(["TRASH", "SPAM", "DRAFT"]);

const profileFields = "emailAddress,historyId";
const listingFields = "messages(id),nextPageToken";
const historyFields =
  "history(id,messagesAdded(message(id)),messagesDeleted(message(id)),labelsAdded(message(id),labelIds),labelsRemoved(message(id),labelIds)),nextPageToken,historyId";
/**
 * A part's fields a page reads, and its parts' down to `levels` below
 * it: each part's headers, name and type, and its body's size and
 * attachment ID, never its data. A page says what a message is, not what
 * it says: a body Gmail gives inline could otherwise take a page's answer
 * past what connect's egress reads, and fail it every time.
 */
const pageFieldsOf = (levels: number): string =>
  `partId,mimeType,filename,headers,body(size,attachmentId)${
    levels > 0 ? `,parts(${pageFieldsOf(levels - 1)})` : ""
  }`;

/**
 * A message as a page reads it: its labels, when it was sent, and its
 * part tree as deep as `partSchema` reads one (twelve levels of parts),
 * without the bodies' data.
 */
const pageMessageFields = `id,labelIds,internalDate,payload(${pageFieldsOf(12)})`;

/** A message as its content read takes it: its parts with their data. */
const messageFields = "id,threadId,labelIds,internalDate,payload";
const attachmentFields = "data";

const Profile = v.object({
  emailAddress: v.string().min(1),
  historyId: v.string().min(1),
});

const Listing = v.object({
  messages: v
    .array(v.object({ id: v.string() }))
    .nullable()
    .optional(),
  nextPageToken: v.string().nullable().optional(),
});

const MessageRef = v.object({ message: v.object({ id: v.string() }) });

const LabelChange = v.object({
  message: v.object({ id: v.string() }),
  labelIds: v.array(v.string()).nullable().optional(),
});

const History = v.object({
  history: v
    .array(
      v.object({
        id: v.string(),
        messagesAdded: v.array(MessageRef).nullable().optional(),
        messagesDeleted: v.array(MessageRef).nullable().optional(),
        labelsAdded: v.array(LabelChange).nullable().optional(),
        labelsRemoved: v.array(LabelChange).nullable().optional(),
      })
    )
    .nullable()
    .optional(),
  nextPageToken: v.string().nullable().optional(),
  /** Where the history stands now: required, as the next read goes on from it. */
  historyId: v.string().min(1),
});

const MessageSchema = v.object({
  threadId: v.string().nullable().optional(),
  id: v.string(),
  labelIds: v.array(v.string()).nullable().optional(),
  internalDate: v.string(),
  payload: partSchema.nullable().optional(),
});
type Message = Infer<typeof MessageSchema>;

const AttachmentSchema = v.object({ data: v.string() });

const Token = v.string().min(1);

/**
 * Where a read goes on: in the listing, which began at the history ID
 * `start`, or in the history from `start`; in Gmail's page `token` (null:
 * its first), after the entry of it keyed `after` (null: from its start).
 */
const InPage = v.object({
  start: Token,
  token: Token.nullable(),
  after: Token.nullable(),
});
const Checkpoint = v.union(
  v.object({ listing: InPage }),
  v.object({ history: InPage })
);
type At = Infer<typeof InPage>;
type Position = Infer<typeof Checkpoint>;

/** Starts a new listing: the checkpoint isn't one to go on from. */
const restart = (why: string): ToolError =>
  new ToolError(why, { code: "restart" });

/**
 * The position `checkpoint` names: one it can't read, or doesn't recognise
 * as one mode's whole checkpoint (an empty or a mixed one), starts over.
 */
const checkpointPosition = (checkpoint: string): Position => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(checkpoint);
  } catch {
    parsed = undefined;
  }
  const checked = Checkpoint["~standard"].validate(parsed);
  if (checked instanceof Promise || checked.issues !== undefined) {
    throw restart("Not a checkpoint of this sync");
  }
  return checked.value;
};

/** The code of a ToolError, if `error` is one. */
const codeOf = (error: unknown): string | undefined =>
  error instanceof ToolError ? error.details?.code : undefined;

/**
 * The mailbox's owner, as its readers name them: the address Google gives
 * it, in lower case; and where its history stands now.
 * https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/getProfile
 */
const mailboxProfile = async (
  api: Api
): Promise<{ owner: string; historyId: string }> => {
  const profile = await api.get(profileRoute, {
    query: { fields: profileFields },
    returns: Profile,
  });
  return {
    owner: profile.emailAddress.toLowerCase(),
    historyId: profile.historyId,
  };
};

/**
 * The message `id` as Gmail has it now, or null where it has it no longer
 * (404). https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get
 */
const messageOf = async (
  api: Api,
  fields: string,
  id: string
): Promise<Message | null> => {
  try {
    return await api.get(messageRoute, {
      path: { message: id },
      query: { format: "full", fields },
      returns: MessageSchema,
    });
  } catch (error) {
    if (codeOf(error) === "not_found") {
      return null;
    }
    throw error;
  }
};

/** Gmail calls the primary tab personal. */
const categories = new Map<
  string,
  NonNullable<Parameters<typeof mailAbout>[0]["category"]>
>([
  ["CATEGORY_PERSONAL", "primary"],
  ["CATEGORY_PROMOTIONS", "promotions"],
  ["CATEGORY_UPDATES", "updates"],
  ["CATEGORY_FORUMS", "forums"],
  ["CATEGORY_SOCIAL", "social"],
] as const);

const mailLabels = (labels: Message["labelIds"]) =>
  (labels ?? [])
    .filter(
      (label) => label === "INBOX" || label === "SENT" || categories.has(label)
    )
    .toSorted();

const mailFacts = (labels: Message["labelIds"]) => ({
  sent: labels?.includes("SENT") ?? false,
  inInbox: labels?.includes("INBOX") ?? null,
  category:
    mailLabels(labels)
      .map((label) => categories.get(label))
      .find((value) => value !== undefined) ?? null,
});

/** Whether `labelIds` hold a label of messages that aren't synced. */
const isAwayIn = (labelIds: readonly string[] | null | undefined): boolean =>
  (labelIds ?? []).some((label) => awayLabels.has(label));

/** Whether `message` went away (the bin, spam) or isn't sent yet (a draft). */
const isAway = (message: Message): boolean => isAwayIn(message.labelIds);

/**
 * A message's attachments kept as items: the first `maxAttachments` whose
 * part ID a path can carry, as their item IDs' last part.
 */
const keptAttachments = (message: Message) =>
  attachmentsOf(message.payload ?? undefined)
    .filter(({ id }) => isPathSegment(id))
    .slice(0, maxAttachments);

/**
 * A message as the Brain's items, as the native sync said it: the message,
 * then each attachment kept (`keptAttachments`), `partOf` it. Attachments
 * keep their message ID as version. The message also changes when one of
 * the labels in its facts changes.
 */
const itemsOf = (
  owner: string,
  message: Message
): InferInput<typeof brainItem>[] => {
  if (!/^\d+$/u.test(message.internalDate)) {
    throw new ToolError("Gmail gave a message no time it was received", {
      code: "failed",
    });
  }
  const headers = message.payload?.headers;
  const from = addressesOf(headerOf(headers, "From"))[0]?.address;
  const common = {
    kind: "mail" as const,
    version: message.id,
    changedAt: new Date(Number(message.internalDate)).toISOString(),
    readers: [{ kind: "account" as const, id: owner }],
    changedBy: from?.toLowerCase() ?? null,
  };
  return [
    {
      ...common,
      id: message.id,
      version: brainContentVersion(
        [message.id, ...mailLabels(message.labelIds)].join(":")
      ),
      title: headerOf(headers, "Subject") ?? "",
      partOf: null,
    },
    // Gmail's attachment IDs change on every read; a part's ID doesn't.
    ...keptAttachments(message).map((attachment) => ({
      ...common,
      id: `${message.id}/${attachment.id}`,
      title: attachment.name,
      partOf: message.id,
    })),
  ];
};

/**
 * What a page does with one message: read it as it now is, or say it
 * went; keyed by what names it in Gmail's page (`key`), which a page goes
 * on after.
 */
interface Entry {
  key: string;
  id: string;
  act: "read" | "gone";
}

/**
 * The history's records as entries, each message once, as its last change
 * in the page has it (arrived, deleted, into the bin or spam and out of it
 * again, or a change to the labels in its facts), in the order of those last
 * changes, each keyed by its record's ID and the message's.
 */
const historyEntries = (history: Infer<typeof History>["history"]): Entry[] => {
  const last = new Map<string, Entry>();
  const change = (record: string, id: string, act: Entry["act"]): void => {
    // Out of its place, then in again at the end: ordered by this change.
    last.delete(id);
    last.set(id, { key: `${record}.${id}`, id, act });
  };
  for (const record of history ?? []) {
    for (const { message } of record.messagesAdded ?? []) {
      change(record.id, message.id, "read");
    }
    for (const { message } of record.messagesDeleted ?? []) {
      change(record.id, message.id, "gone");
    }
    for (const { message, labelIds } of record.labelsAdded ?? []) {
      if (isAwayIn(labelIds)) {
        change(record.id, message.id, "gone");
      } else if (mailLabels(labelIds).length > 0) {
        change(record.id, message.id, "read");
      }
    }
    for (const { message, labelIds } of record.labelsRemoved ?? []) {
      if (isAwayIn(labelIds) || mailLabels(labelIds).length > 0) {
        change(record.id, message.id, "read");
      }
    }
  }
  return [...last.values()];
};

/**
 * What `entries` say after the one keyed `after` (all of them where it is
 * null or no longer there), within a page's requests, records, deleted
 * IDs and time (`pageMillis` on the clock `now`, once one is said), its
 * messages read a few at a time: and the key of the entry said last, which the next page goes on
 * after, or `done` where all were said. A message is read as it now is;
 * one Gmail no longer has, or that went to the bin or spam, is deleted in
 * changes and left out of a listing. An ID no path can carry is never
 * read, and a message Gmail answers as another is never said: each is
 * left out.
 */
const saidOf = async (
  api: Api,
  {
    owner,
    changes,
    now,
  }: { owner: string; changes: boolean; now: () => number },
  entries: readonly Entry[],
  after: string | null
): Promise<{
  records: InferInput<typeof brainItem>[];
  deleted: string[];
  after: string | null;
  done: boolean;
}> => {
  const began = now();
  const records: InferInput<typeof brainItem>[] = [];
  const deleted: string[] = [];
  let requests = requestsPerRead - requestsPerPage;
  let last = after;
  let said = 0;
  const stopped = () => ({ records, deleted, after: last, done: false });
  const from =
    after === null ? 0 : entries.findIndex(({ key }) => key === after) + 1;
  const rest = entries.slice(from);
  const isRead = ({ act, id }: Entry): boolean =>
    act === "read" && isPathSegment(id);
  // Messages read ahead, by their entries' keys.
  const read = new Map<string, Message | null>();
  for (const [at, entry] of rest.entries()) {
    let gone: string[] = [];
    if (entry.act === "gone") {
      gone = [entry.id];
    } else if (isRead(entry)) {
      if (!read.has(entry.key)) {
        // Out of requests, or of time once one was said: the next page
        // goes on here.
        if (requests < 1 || (said > 0 && now() - began >= pageMillis)) {
          return stopped();
        }
        // This message and the next ones to read, a few at once.
        const batch = rest
          .slice(at)
          .filter(isRead)
          .slice(0, Math.min(concurrentReads, requests));
        requests -= batch.length;
        // oxlint-disable-next-line no-await-in-loop -- a few reads at a time, within the page's requests and time
        const answers = await Promise.all(
          batch.map(
            async ({ key, id }) =>
              [key, await messageOf(api, pageMessageFields, id)] as const
          )
        );
        for (const [key, message] of answers) {
          read.set(key, message);
        }
      }
      const found = read.get(entry.key) ?? null;
      if (found === null) {
        gone = [entry.id];
      } else if (found.id !== entry.id) {
        // Answered as another message than the one asked for: none of it
        // is said, as a content read gives it none.
      } else if (isAway(found)) {
        gone = [
          entry.id,
          ...keptAttachments(found).map(({ id }) => `${entry.id}/${id}`),
        ];
      } else {
        const items = itemsOf(owner, found);
        if (records.length + items.length > maxPageIds) {
          return stopped();
        }
        records.push(...items);
      }
    }
    // A listing says what there is: what went away is left out of it.
    if (changes && gone.length > 0) {
      if (deleted.length + gone.length > maxPageIds) {
        return stopped();
      }
      deleted.push(...gone);
    }
    last = entry.key;
    said += 1;
  }
  return { records, deleted, after: last, done: true };
};

/** One page of the listing of every message, from `position`. */
const listed = async (
  api: Api,
  position: At | null,
  now: () => number
): Promise<SyncPage<typeof brainItem>> => {
  const { owner, historyId } = await mailboxProfile(api);
  const start = position?.start ?? historyId;
  const token = position?.token ?? null;
  // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list
  const page = await api.get(messagesRoute, {
    query: {
      q: "-in:drafts",
      maxResults: gmailPageSize,
      pageToken: token ?? undefined,
      fields: listingFields,
    },
    returns: Listing,
  });
  const entries = (page.messages ?? []).map(({ id }): Entry => ({
    key: id,
    id,
    act: "read",
  }));
  const said = await saidOf(
    api,
    { owner, changes: false, now },
    entries,
    position?.after ?? null
  );
  const { records } = said;
  if (!said.done) {
    return {
      records,
      checkpoint: JSON.stringify({
        listing: { start, token, after: said.after },
      }),
      hasMore: true,
    };
  }
  const next = nextOf(page.nextPageToken ?? undefined);
  // The listing done, the history from before it is due at once.
  return next === null
    ? {
        records,
        checkpoint: JSON.stringify({
          history: { start, token: null, after: null },
        }),
        hasMore: false,
      }
    : {
        records,
        checkpoint: JSON.stringify({
          listing: { start, token: next, after: null },
        }),
        hasMore: true,
      };
};

/** One page of the history from `position`. */
const changed = async (
  api: Api,
  { start, token, after }: At,
  now: () => number
): Promise<SyncPage<typeof brainItem>> => {
  const { owner } = await mailboxProfile(api);
  let page: Infer<typeof History>;
  try {
    // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.history/list
    page = await api.get(historyRoute, {
      query: {
        startHistoryId: start,
        maxResults: gmailPageSize,
        pageToken: token ?? undefined,
        fields: historyFields,
      },
      returns: History,
    });
  } catch (error) {
    // Every history read sends the history ID this sync kept: a 404 says
    // Gmail no longer has it.
    if (codeOf(error) === "not_found") {
      throw restart("Gmail no longer has the history from there");
    }
    throw error;
  }
  const said = await saidOf(
    api,
    { owner, changes: true, now },
    historyEntries(page.history),
    after
  );
  const { records, deleted } = said;
  if (!said.done) {
    return {
      records,
      deleted,
      checkpoint: JSON.stringify({
        history: { start, token, after: said.after },
      }),
      hasMore: true,
    };
  }
  const next = nextOf(page.nextPageToken ?? undefined);
  return next === null
    ? {
        records,
        deleted,
        checkpoint: JSON.stringify({
          history: { start: page.historyId, token: null, after: null },
        }),
        hasMore: false,
      }
    : {
        records,
        deleted,
        checkpoint: JSON.stringify({
          history: { start, token: next, after: null },
        }),
        hasMore: true,
      };
};

/** Base64's length for `size` bytes. */
const base64Length = (size: number): number => Math.ceil(size / 3) * 4;

/**
 * A part's bytes: inline, or behind its attachment ID, read through the
 * message `messageId`; null where there are none to read: no ID a path
 * can carry, Gmail no longer has them, past what connect's egress reads
 * of one answer (`too_large`), or refused for a reason not known to pass
 * (`isLastingRefusal`). Any other failure fails the read.
 * https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages.attachments/get
 */
const partBytes = async (
  api: Api,
  messageId: string,
  part: Part
): Promise<Uint8Array | null> => {
  const { attachmentId, data } = part.body ?? {};
  if (data !== undefined) {
    return fromBase64(data);
  }
  if (attachmentId === undefined || !isPathSegment(attachmentId)) {
    return null;
  }
  try {
    const read = await api.get(attachmentRoute, {
      path: { message: messageId, attachment: attachmentId },
      query: { fields: attachmentFields },
      returns: AttachmentSchema,
    });
    return fromBase64(read.data);
  } catch (error) {
    const code = codeOf(error);
    if (
      code === "not_found" ||
      code === "too_large" ||
      isLastingRefusal(error)
    ) {
      return null;
    }
    throw error;
  }
};

/**
 * Whether `partBytes` sends a request for `part`: its bytes aren't inline
 * and its attachment ID is one a path can carry.
 */
const isFetched = ({ body }: Part): boolean =>
  body?.data === undefined &&
  body?.attachmentId !== undefined &&
  isPathSegment(body.attachmentId);

// SENT alone can describe imported mail. Reject all Received hops, since
// their text cannot prove a local submission. A reply or a second author
// anywhere in the headers rules out attributing the entire message.
const deliveryOrReply = new Set([
  "received",
  "delivered-to",
  "return-path",
  "received-spf",
  "authentication-results",
  "arc-authentication-results",
  "sender",
  "in-reply-to",
  "references",
  "x-forwarded-for",
  "x-forwarded-to",
]);

const isOutbound = (message: Message): boolean => {
  const { labelIds, payload, threadId, id } = message;
  if (
    labelIds?.includes("SENT") !== true ||
    labelIds.includes("INBOX") ||
    threadId !== id ||
    !payload ||
    !singlePlainBody(payload)
  ) {
    return false;
  }
  const headers = payload.headers ?? [];
  const from = headers.filter(({ name }) => name.toLowerCase() === "from");
  return (
    from.length === 1 &&
    mailboxOf(from[0]?.value) !== null &&
    !headers.some(({ name, value }) => {
      const field = name.toLowerCase();
      return (
        deliveryOrReply.has(field) ||
        field.startsWith("resent-") ||
        (field === "subject" &&
          /^\s*(?:(?:re|fwd?|aw|wg|tr|rv|sv|vs)\s*:|=\?)/iu.test(value))
      );
    })
  );
};

/** How many of `parts` `partBytes` sends a request for. */
const fetched = (parts: readonly Part[]): number =>
  parts.filter(isFetched).length;

/**
 * What an item gives, its message read: its content, or "later", and the
 * requests that took besides the message's own.
 */
interface Read {
  content: BrainContent["content"] | "later";
  about?: BrainContent["about"];
  requests: number;
}

/**
 * What is left of a read for one item: room, requests, and time, by
 * `now` (the clock, passed in) before `deadline`.
 */
interface Left {
  room: number;
  requests: number;
  deadline: number;
  now: () => number;
}

/**
 * A message's own content (mime.ts `messageContent`): none past
 * `maxItemBytes` (by Gmail's sizes before any download, and by its bytes
 * after), nor where its downloads would take more requests than a whole
 * read has; "later" where it takes more requests or room than are left,
 * or the deadline passes before a download.
 */
const bodyOf = async (
  api: Api,
  message: Message,
  { room, requests, deadline, now }: Left
): Promise<Read> => {
  const payload = message.payload ?? undefined;
  const parts = bodyParts(payload);
  const said = parts.reduce((sum, { body }) => sum + (body?.size ?? 0), 0);
  // The message's own read, then one per download: past a whole read's
  // requests it never fits, however early in a read it comes.
  if (said > maxItemBytes || 1 + fetched(parts) > requestsPerRead) {
    return { content: null, requests: 0 };
  }
  if (
    fetched(parts) > requests ||
    base64Length(said) + contentOverheadBytes > room ||
    now() >= deadline
  ) {
    return { content: "later", requests: 0 };
  }
  const bodies: { part: Part; bytes: Uint8Array }[] = [];
  let size = 0;
  let requested = 0;
  for (const part of parts) {
    if (isFetched(part)) {
      if (now() >= deadline) {
        return { content: "later", requests: requested };
      }
      requested += 1;
    }
    // oxlint-disable-next-line no-await-in-loop -- one part after another, within the read's room
    const bytes = await partBytes(api, message.id, part);
    if (bytes !== null) {
      size += bytes.byteLength;
      bodies.push({ part, bytes });
    }
  }
  if (size > maxItemBytes) {
    return { content: null, requests: requested };
  }
  const headers = payload?.headers ?? [];
  const { content, bodyLength } = messageContent(payload, bodies);
  const [from] = addressesOf(headerOf(headers, "From"));
  const about = mailAbout(
    {
      at: Number(message.internalDate),
      thread: message.threadId ?? "",
      ...mailFacts(message.labelIds),
      outbound: isOutbound(message),
      from: from?.address ?? null,
      fromName: from?.name ?? null,
      link: null,
      bodyLength,
      to: addressesOf(headerOf(headers, "To")).map(({ address }) => address),
      title: headerOf(headers, "Subject") ?? "",
    },
    headers
  );
  return {
    content,
    requests: requested,
    about,
  };
};

/**
 * An attachment's content, `part` of `message`: none where the message
 * has no such part or it is past `maxItemBytes` (by Gmail's size before
 * the download, and by its bytes after), "later" where it takes more room
 * than is left or the deadline passed.
 */
const attachmentOf = async (
  api: Api,
  { message, part }: { message: Message; part: string },
  { room, requests, deadline, now }: Left
): Promise<Read> => {
  const found = attachmentsOf(message.payload ?? undefined).find(
    ({ id }) => id === part
  );
  if (found === undefined || found.size > maxItemBytes) {
    return { content: null, requests: 0 };
  }
  if (
    fetched([found.part]) > requests ||
    base64Length(found.size) + contentOverheadBytes > room ||
    now() >= deadline
  ) {
    return { content: "later", requests: 0 };
  }
  const bytes = await partBytes(api, message.id, found.part);
  const requested = fetched([found.part]);
  if (bytes === null || bytes.byteLength > maxItemBytes) {
    return { content: null, requests: requested };
  }
  return {
    content: {
      type: "file",
      contentType: found.contentType ?? "application/octet-stream",
      base64: toBase64(bytes),
    },
    requests: requested,
  };
};

/**
 * The message `id` for its content: null where none of it is readable
 * (Gmail no longer has it or answers another, it went to the bin or spam,
 * it is past what connect's egress reads, or it was refused for a reason
 * not known to pass).
 */
const readableMessage = async (
  api: Api,
  id: string
): Promise<Message | null> => {
  try {
    const message = await messageOf(api, messageFields, id);
    return message === null || message.id !== id || isAway(message)
      ? null
      : message;
  } catch (error) {
    if (codeOf(error) === "too_large" || isLastingRefusal(error)) {
      return null;
    }
    throw error;
  }
};

/**
 * The message a content read read last. A page names a message's
 * attachments right after it, so all of them are read through the one
 * read of it: Gmail counts a whole message as 60 of the 6,000 units it
 * gives a person a minute
 * (https://developers.google.com/workspace/gmail/api/reference/quota).
 * Only the last is held, and only within one read.
 */
interface LastRead {
  id: string;
  message: Message | null;
}

/**
 * The content of the item `id` of the mailbox: a message's text,
 * or an attachment's file (`<message>/<part>`), through `last` where that
 * is its message; null where none is readable (an ID no path can carry or
 * of no item's shape, a message with none (`readableMessage`), content
 * past `maxItemBytes`); "later" where it would take the read past `room`,
 * its requests or `deadline`; the requests it took; and the message read
 * last.
 */
const contentOf = async (
  api: Api,
  id: string,
  last: LastRead | null,
  left: Left
): Promise<Read & { last: LastRead | null }> => {
  const [messageId = "", part, ...rest] = id.split("/");
  if (
    !isPathSegment(messageId) ||
    rest.length > 0 ||
    (part !== undefined && !isPathSegment(part))
  ) {
    return { content: null, requests: 0, last };
  }
  const isHeld = last?.id === messageId;
  const read = isHeld
    ? last
    : { id: messageId, message: await readableMessage(api, messageId) };
  const asked = isHeld ? 0 : 1;
  const { message } = read;
  if (message === null) {
    return { content: null, requests: asked, last: read };
  }
  const remaining = { ...left, requests: left.requests - asked };
  const each =
    part === undefined
      ? await bodyOf(api, message, remaining)
      : await attachmentOf(api, { message, part }, remaining);
  return { ...each, requests: asked + each.requests, last: read };
};

/**
 * The content of `ids`, one item at a time, in order, while time on the
 * clock `now`, requests and room last. The IDs left out are the Brain's
 * to ask for again. Exported for connect's tests of its deadline, which
 * the isolate sets itself and no test can pass, on a clock they move.
 */
export const gmailContentOn =
  (now: () => number) =>
  async (
    { ids, deadline }: { ids: readonly string[]; deadline: number },
    api: Api
  ): Promise<BrainContent[]> => {
    const read: BrainContent[] = [];
    let requests = requestsPerRead;
    let room = maxReadBytes;
    let last: LastRead | null = null;
    for (const id of ids) {
      // Out of time, of a request for the next item, or of room for even an
      // item without content: nothing more is asked.
      if (now() >= deadline || requests < 1 || room < contentBytes(null)) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- one item after another, within the read's room
      const each = await contentOf(api, id, last, {
        room,
        requests,
        deadline,
        now,
      });
      if (each.content === "later") {
        break;
      }
      ({ last } = each);
      requests -= each.requests;
      const size = contentBytes(each.content, each.about);
      if (size > maxReadBytes) {
        read.push({ id, content: null });
        room -= contentBytes(null);
        continue;
      }
      if (size > room) {
        break;
      }
      read.push({
        id,
        content: each.content,
        ...(each.about === undefined ? {} : { about: each.about }),
      });
      room -= size;
    }
    return read;
  };

/**
 * One page of the mailbox from `checkpoint`, in `mode`, on the clock
 * `now`. Exported for connect's tests of its time share, which no read
 * through connect can show without a wall clock, on a clock they move.
 */
export const gmailPagesOn =
  (now: () => number) =>
  async (
    { checkpoint, mode }: { checkpoint: string | null; mode: SyncMode },
    api: Api
  ): Promise<SyncPage<typeof brainItem>> => {
    const position =
      checkpoint === null ? null : checkpointPosition(checkpoint);
    if (mode === "listing") {
      // A checkpoint of changes, read as a listing's: the caller asked wrong.
      if (position !== null && !("listing" in position)) {
        throw new Error("Not a listing's checkpoint");
      }
      return await listed(api, position?.listing ?? null, now);
    }
    if (position === null || !("history" in position)) {
      throw new Error("Not a checkpoint of changes");
    }
    return await changed(api, position.history, now);
  };

/** A person's own mailbox: every message, its arrivals and what went away. */
export const gmailItems = sync({
  description: "The mail of a person's own mailbox, for the Brain",
  // The tool that names no mailbox: the sync takes no place, and is read
  // on a person's own connection alone.
  action: gmailTools["gmail.users.me.messages.list"],
  // The mailbox's profile and its history, the connected account's own,
  // as the action's routes are.
  routes: [`GET ${profileRoute}`, `GET ${historyRoute}`],
  record: brainItem,
  handler: async ({ api, checkpoint, mode }) =>
    await gmailPagesOn(() => Date.now())({ checkpoint, mode }, api),
  // A message by its ID through the action's own route
  // (`messages/{message}`), which connect's egress holds to the messages
  // asked for, as it holds the attachment route; an attachment through the
  // message asked for, its attachment ID as Gmail gives it on that read
  // (`free`).
  content: {
    routes: [`GET ${attachmentRoute}`],
    itemId: ["{message}", "{message}/{part}"],
    free: "attachment",
    read: gmailContentOn(() => Date.now()),
  },
});
