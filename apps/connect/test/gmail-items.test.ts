import {
  gmailContentOn,
  gmailPagesOn,
} from "@grasp-os/connector-google-workspace/gmail-items";
import {
  eventsPollMethod,
  syncModeMetaKey,
  syncPollResultSchemaOf,
} from "@grasp-os/runtime/connector";
import type { Api } from "@grasp-os/runtime/connector";
import { brainPagePartSchema } from "@grasp-os/shared/connect";
import { syncErrors } from "@grasp-os/shared/sync";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { nativeConnector } from "../src/bundled-connectors.ts";
import { eventServer } from "../src/connectors.ts";
import { connections, eventSources } from "../src/db/schema.ts";
import { declaredSyncOf } from "../src/declared-events.ts";
import {
  commitTakenPage,
  pageOfEvent,
  readSyncPage,
  syncPositionOf,
} from "../src/declared-syncs.ts";
import { requestBudget } from "../src/event-kinds.ts";
import { requestsPerSync } from "../src/event-polling.ts";
import { McpError } from "../src/mcp.ts";
import { rightsFor } from "../src/provider-rights.ts";
import { recordHash, syncIndex } from "../src/sync-index.ts";
import {
  connectAccount,
  ownAccount,
  pauseWaitedOut,
  someone,
} from "./connect.ts";
import { scopeRefusal, syncGrant } from "./google-scopes.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// A person's own mailbox as the Brain's items on the declared sync
// (gmail-items.ts), read through connect against one Gmail mocked at its
// host: a poll in a fresh isolate of the connector and the egress, with
// each item's content read by ID as core reads it. The sync takes no place:
// its read action (`gmail.users.me.messages.list`) and every route it sends
// name the connected account's own mailbox, Google's `me`. The egress
// binds a message (`messages/{message}`, the read action's route) and an
// attachment's message to the IDs asked for (declared-syncs.test.ts holds
// that binding). So the ways it can go wrong come first: say of an item anything
// but what the native sync it replaced said (an ID, a version, a title, a
// time, its sender, its reader, its content), so the cut-over adds the
// Brain's mail again or leaves old mail behind; read any mailbox but the
// account's own; read a
// message's content that wasn't asked for, or that is in the bin,
// in spam or a draft; take a lost history ID for a failure, or a failure
// for a lost history ID; say a message twice, or leave one out, where a
// page stops inside one of Gmail's; fail a read for good on one message's
// lasting refusal, or give up on one that passes; read past a content
// read's room, requests or deadline; send an ID no path can carry.
//
// The grant is a personal connection's today (`syncGrant`), and, as a
// company may have it, read own alone: the class of the sync's read
// action, whose `gmail.readonly` each of Gmail's reads takes.

const providers = fakeProviders();

const gmailHost = "gmail.googleapis.com";
const usersPath = "/gmail/v1/users/";
const declaredType = "google-workspace/gmail";

/** The bytes of `text` in UTF-8, a character each. */
const utf8 = (text: string): string =>
  String.fromCodePoint(...new TextEncoder().encode(text));

/** Base64url, as Gmail sends a part's data. */
const base64url = (text: string): string =>
  btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/** Gmail's answer to a refused request: its status, and the reason it names. */
const failure = (status: number, reason?: string): Response =>
  Response.json(
    {
      error: {
        code: status,
        message: reason ?? "Error",
        ...(reason === undefined ? {} : { errors: [{ reason }] }),
      },
    },
    { status }
  );

/** A selection of Google's partial response (`fields`): each name, and what of it. */
type Selection = Map<string, Selection | null>;

/**
 * Reads `fields` as Google does (https://developers.google.com/workspace/gmail/api/guides/performance#partial):
 * names by commas, a name's own fields in parentheses or after a `/`.
 */
const selectionOf = (fields: string): Selection => {
  let at = 0;
  const list = (): Selection => {
    const selected: Selection = new Map();
    while (at < fields.length && fields[at] !== ")") {
      let name = "";
      while (at < fields.length && !",()/".includes(fields[at] ?? "")) {
        name += fields[at];
        at += 1;
      }
      let inner: Selection | null = null;
      if (fields[at] === "(") {
        at += 1;
        inner = list();
        at += 1;
      } else if (fields[at] === "/") {
        at += 1;
        const [[child, rest] = ["", null]] = list().entries();
        inner = new Map([[child, rest]]);
      }
      selected.set(name.trim(), inner);
      if (fields[at] === ",") {
        at += 1;
      }
    }
    return selected;
  };
  return list();
};

/** `value` as far as `selection` keeps it. */
const selected = (value: unknown, selection: Selection | null): unknown => {
  if (selection === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((each) => selected(each, selection));
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, each]) =>
      selection.has(key)
        ? [[key, selected(each, selection.get(key) ?? null)]]
        : []
    )
  );
};

/** What the mailbox holds, for each test to set. */
interface Mailbox {
  /** The mailbox's address, as its path may name it: the person's. */
  address: string;
  /** Whose Gmail's profile says the mailbox is, in Google's own case. */
  profile: string;
  /** Every message's ID, as the listing gives them. */
  listed: string[];
  /** Each message as Gmail answers it in full, by ID. */
  messages: Record<string, Record<string, unknown>>;
  /** The history, by start history ID, and `<start>@<page token>` for its next pages. */
  history: Record<string, Record<string, unknown>>;
  /** Each attachment's bytes, by attachment ID. */
  attachments: Record<string, string>;
  /** Requests Gmail refuses, by their path below the mailbox: status and reason. */
  refusals: Record<string, { status: number; reason?: string }>;
  /** Messages a listing page holds, at most, besides what it asks. */
  pageSize: number;
}

const mail: Mailbox = {
  address: "",
  profile: "",
  listed: [],
  messages: {},
  history: {},
  attachments: {},
  refusals: {},
  pageSize: 100,
};

/** Gmail's answer, as far as the request's `fields` keep it. */
const answered = (url: URL, body: Record<string, unknown>): Response => {
  const fields = url.searchParams.get("fields");
  return Response.json(
    fields === null ? body : selected(body, selectionOf(fields))
  );
};

/** What Gmail answers a page of the listing. */
const listingAnswer = (url: URL): Response => {
  const from = Number(url.searchParams.get("pageToken") ?? 0);
  const next =
    from +
    Math.min(Number(url.searchParams.get("maxResults") ?? 100), mail.pageSize);
  return answered(url, {
    messages: mail.listed.slice(from, next).map((id) => ({ id })),
    ...(next < mail.listed.length ? { nextPageToken: String(next) } : {}),
    resultSizeEstimate: mail.listed.length,
  });
};

/**
 * What Gmail answers a page of the history: 404 for one it no longer has.
 * A page kept under its own token is answered as it is; one with more
 * records than the request's `maxResults` a part at a time, its next
 * page token where the next part begins.
 */
const historyAnswer = (url: URL): Response => {
  const start = url.searchParams.get("startHistoryId") ?? "";
  const token = url.searchParams.get("pageToken");
  const own = mail.history[token === null ? start : `${start}@${token}`];
  const from = own === undefined && token !== null ? Number(token) : 0;
  const page =
    own ?? (Number.isInteger(from) ? mail.history[start] : undefined);
  if (page === undefined) {
    return failure(404, "notFound");
  }
  const records = Array.isArray(page.history) ? page.history : [];
  const most = Number(url.searchParams.get("maxResults") ?? 100);
  return records.length - from > most
    ? answered(url, {
        ...page,
        history: records.slice(from, from + most),
        nextPageToken: String(from + most),
      })
    : answered(url, { ...page, history: records.slice(from) });
};

/** What Gmail answers below a message: the message, or one of its attachments. */
const messageAnswer = (url: URL, rest: readonly string[]): Response => {
  const [messages, id = "", attachments, attachment] = rest;
  const message = messages === "messages" ? mail.messages[id] : undefined;
  if (message === undefined) {
    return failure(404, "notFound");
  }
  if (attachments === "attachments" && attachment !== undefined) {
    const bytes = mail.attachments[attachment];
    return bytes === undefined
      ? failure(404, "notFound")
      : answered(url, { data: base64url(bytes), size: bytes.length });
  }
  return rest.length === 2 ? answered(url, message) : failure(404, "notFound");
};

const { sent } = fakeInternet((request, url) => {
  if (url.hostname !== gmailHost || !url.pathname.startsWith(usersPath)) {
    return failure(404, "notFound");
  }
  const refused = scopeRefusal(providers, request, url);
  if (refused !== undefined) {
    return refused;
  }
  const [user = "", ...rest] = url.pathname
    .slice(usersPath.length)
    .split("/")
    .map((segment) => decodeURIComponent(segment));
  // Another's mailbox: Gmail refuses a delegation it wasn't given.
  if (user !== "me" && user.toLowerCase() !== mail.address.toLowerCase()) {
    return failure(403, "forbidden");
  }
  const below = rest.join("/");
  const refusal = mail.refusals[below];
  if (refusal !== undefined) {
    return failure(refusal.status, refusal.reason);
  }
  if (below === "profile") {
    return answered(url, { emailAddress: mail.profile, historyId: "500" });
  }
  if (below === "messages") {
    return listingAnswer(url);
  }
  return below === "history" ? historyAnswer(url) : messageAnswer(url, rest);
});

/**
 * An attachment of `id`, its `at`-th: its part as Gmail gives it, its
 * size its bytes' unless `said` says another.
 */
const attachmentPart = (id: string, at: number, said?: number) => ({
  partId: String(at),
  mimeType: "application/pdf",
  filename: `quote-${at}.pdf`,
  headers: [{ name: "Content-Disposition", value: "attachment" }],
  body: {
    attachmentId: `${id}-attachment-${at}`,
    size: said ?? (mail.attachments[`${id}-attachment-${at}`] ?? "").length,
  },
});

/**
 * A message as Gmail answers it in full, with `attached` PDFs, each
 * attachment's bytes put in the mailbox: its `historyId`, `snippet` and
 * `sizeEstimate` as Gmail gives them, which neither sync reads.
 */
const message = (
  id: string,
  fields: {
    labelIds?: string[];
    attached?: number;
    /** The body's parts instead of one plain-text part. */
    body?: Record<string, unknown>;
    subject?: string;
    recipients?: { name: string; value: string }[];
    from?: string;
    /** What Gmail says each attachment's size is, where not its bytes'. */
    said?: number;
  } = {}
): Record<string, unknown> => {
  for (let at = 1; at <= (fields.attached ?? 0); at += 1) {
    mail.attachments[`${id}-attachment-${at}`] ??= `%PDF-1.7 ${id} ${at}`;
  }
  return {
    id,
    threadId: id,
    historyId: "400",
    snippet: `Coffee (${id})`,
    sizeEstimate: 2048,
    labelIds: fields.labelIds ?? ["INBOX"],
    internalDate: String(Date.parse("2026-11-10T09:00:00.000Z")),
    payload: {
      partId: "",
      mimeType: "multipart/mixed",
      filename: "",
      headers: [
        {
          name: "From",
          value: fields.from ?? "Supplier <Sales@Supplier.test>",
        },
        ...(fields.recipients ?? [{ name: "To", value: mail.address }]),
        { name: "Subject", value: fields.subject ?? `Quote ${id}` },
      ],
      body: { size: 0 },
      parts: [
        fields.body ?? {
          partId: "0",
          mimeType: "text/plain",
          filename: "",
          body: { data: base64url(`Coffee 3.20 (${id})`), size: 18 },
        },
        ...Array.from({ length: fields.attached ?? 0 }, (_, at) =>
          attachmentPart(id, at + 1, fields.said)
        ),
      ],
    },
  };
};

/** A text part of the message `id`, its bytes behind an attachment ID. */
const behind = (id: string, at: number) => ({
  partId: String(at),
  mimeType: "text/plain",
  body: { attachmentId: `${id}-body-${at}`, size: 5 },
});

/** A text part of `text`, its bytes inline. */
const plain = (text: string) => ({
  mimeType: "text/plain",
  body: { data: base64url(text), size: text.length },
});

/**
 * Someone's own Google account, connected, the company having `classes`
 * on (the defaults, else) and Google granting their rights, with an empty
 * mailbox: its ID, and its source's place, none.
 */
const connected = async (classes?: ("read-own" | "read-company")[]) => {
  const person = someone();
  mail.address = person.email;
  // Google writes the address in its own case.
  mail.profile = person.email.replace(/^p/u, "P").replace("acme", "Acme");
  mail.listed = [];
  mail.messages = {};
  mail.history = { 500: { historyId: "500" } };
  mail.attachments = {};
  mail.refusals = {};
  mail.pageSize = 100;
  const connectionId = await connectAccount(
    providers,
    person,
    {
      ...ownAccount(person, "google"),
      granted:
        classes === undefined
          ? syncGrant
          : (rightsFor("google", classes) ?? []).join(" "),
    },
    classes === undefined ? {} : { classes }
  );
  // A sync of no place: its source's resource is empty.
  return { connectionId, place: "" };
};

type Mode = "listing" | "changes";

/**
 * What the declared sync on `connectionId` answers a poll in `mode` from
 * `checkpoint`, unchecked: through a fresh isolate and the egress, as
 * connect polls a sync of no place, its read action taking none.
 */
const poll = async (
  connectionId: string,
  mode: Mode,
  checkpoint: string | null
) => {
  const [connection] = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId));
  const connector = nativeConnector("google-workspace");
  const declared = connector?.manifest.events?.gmail;
  const action =
    declared === undefined
      ? undefined
      : connector?.manifest.actions[declared.action];
  if (
    connection === undefined ||
    connector === undefined ||
    declared === undefined ||
    action === undefined
  ) {
    throw new Error(`No ${declaredType} to poll on ${connectionId}`);
  }
  const server = await eventServer(
    env,
    connection,
    connector,
    { action, declared },
    null,
    2 * 1024 * 1024,
    10_000
  );
  return await server.send(eventsPollMethod, {
    name: "gmail",
    arguments: {},
    cursor: checkpoint,
    _meta: { [syncModeMetaKey]: mode },
  });
};

/** A Brain item as a page carries it, read as far as the tests compare it by. */
const keptRecordSchema = z.looseObject({
  id: z.string(),
  version: z.string(),
  partOf: z.string().nullable(),
});
type KeptRecord = z.infer<typeof keptRecordSchema>;

/** One page of the declared sync, as connect takes it. */
const page = async (
  connectionId: string,
  mode: Mode,
  checkpoint: string | null
) => {
  const read = syncPollResultSchemaOf({ mode, cursor: checkpoint }).parse(
    await poll(connectionId, mode, checkpoint)
  );
  return {
    ...read,
    records: read.records.map((record) => keptRecordSchema.parse(record)),
  };
};

const refusalDataSchema = z.looseObject({
  code: z.string(),
  retryAfterSeconds: z.number().optional(),
});

/**
 * How a poll was refused: its JSON-RPC data's code and wait; `error` for
 * a failure that names none, as a mistake of the caller's is.
 */
const refusalOf = async (
  connectionId: string,
  mode: Mode,
  checkpoint: string | null
) => {
  try {
    await poll(connectionId, mode, checkpoint);
  } catch (error) {
    if (error instanceof McpError && error.refusal?.data === undefined) {
      return { code: "error", retryAfterSeconds: undefined };
    }
    if (error instanceof McpError) {
      const { code, retryAfterSeconds } = refusalDataSchema.parse(
        error.refusal?.data
      );
      return { code, retryAfterSeconds };
    }
    throw error;
  }
  throw new Error("The poll was answered");
};

const restarted = { code: "restart", retryAfterSeconds: undefined };

/**
 * Drops `id` from `items` as the Brain drops an item said gone: with the
 * parts it holds of it (`partOf`, core's brain/sync.ts `unnamedParts`).
 */
const dropped = <Item extends object>(
  items: Map<string, Item>,
  id: string
): void => {
  items.delete(id);
  for (const [each, item] of items) {
    if ("partOf" in item && item.partOf === id) {
      items.delete(each);
    }
  }
};

/** A mailbox's items as a reader of the declared sync keeps them, and where it goes on. */
interface Kept {
  items: Map<string, KeptRecord>;
  mode: Mode;
  checkpoint: string | null;
}

const fresh = (): Kept => ({
  items: new Map(),
  mode: "listing",
  checkpoint: null,
});

/**
 * Reads the mailbox from where `kept` is until nothing more is due at once,
 * keeping what the pages say as their reader does: a listing's end drops
 * what it didn't list, changes apply their records and deletions. A
 * listing goes on into changes. Returns the pages read.
 */
const readOn = async (connectionId: string, kept: Kept) => {
  const pages: Awaited<ReturnType<typeof page>>[] = [];
  let listed = new Map<string, KeptRecord>();
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    const read = await page(connectionId, kept.mode, kept.checkpoint);
    pages.push(read);
    kept.checkpoint = read.cursor;
    if (kept.mode === "listing") {
      for (const record of read.records) {
        listed.set(record.id, record);
      }
      if (read.hasMore) {
        continue;
      }
      kept.items = listed;
      listed = new Map();
      kept.mode = "changes";
      return pages;
    }
    for (const record of read.records) {
      kept.items.set(record.id, record);
    }
    for (const id of read.deleted ?? []) {
      dropped(kept.items, id);
    }
    if (!read.hasMore) {
      return pages;
    }
  }
};

/**
 * The declared sync's source of `place` on `connectionId`, the
 * Brain's, as its lane makes it: made now or before.
 */
const sourceOf = async (connectionId: string, place: string) => {
  const now = new Date();
  await drizzle(env.DB)
    .insert(eventSources)
    .values({
      id: crypto.randomUUID(),
      connectionId,
      type: declaredType,
      resource: place,
      consumer: "brain",
      pollAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  const source = await drizzle(env.DB)
    .select()
    .from(eventSources)
    .where(
      and(
        eq(eventSources.connectionId, connectionId),
        eq(eventSources.type, declaredType),
        eq(eventSources.resource, place)
      )
    )
    .get();
  if (source === undefined) {
    throw new Error("No source listened for");
  }
  return source;
};

/**
 * Has the declared sync's source for `place` listened for, as core's
 * listener makes it, and its index hold `ids`, as a page of them core
 * took would: only what the index holds has its content read.
 */
const held = async (
  connectionId: string,
  place: string,
  ids: readonly string[]
): Promise<void> => {
  const source = await sourceOf(connectionId, place);
  const index = syncIndex(env, { connectionId, feed: declaredType, place });
  const at = await index.checkpoint("listing");
  const staged = await index.stage({
    source: source.id,
    stream: "listing",
    from: at.checkpoint,
    after: at.after,
    records: await Promise.all(
      ids.map(async (each) => ({ id: each, hash: await recordHash({ each }) }))
    ),
    deleted: [],
    checkpoint: "held",
    hasMore: false,
    leaseEnds: Date.now(),
    readAt: Date.now(),
    whole: true,
  });
  if (staged.outcome !== "staged") {
    throw new Error(`Not staged: ${staged.outcome}`);
  }
  await index.commit(staged.pageId);
};

/**
 * One page of the declared sync on `connectionId`, read where its index
 * stands, through connect's own read of a source, staged in the index
 * and committed as once core took its events: what core was told, the
 * records' IDs and the IDs deleted.
 */
const toldOnce = async (connectionId: string) => {
  const source = await sourceOf(connectionId, "");
  const connection = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  const sync = declaredSyncOf(declaredType);
  if (connection === undefined || sync === undefined) {
    throw new Error("No connection or sync to read");
  }
  const now = Date.now();
  const read = await readSyncPage(
    env,
    sync,
    source,
    connection,
    requestBudget(requestsPerSync),
    { readAt: now, leaseEnds: now + 60_000 },
    await syncPositionOf(env, source, now)
  );
  if (!("events" in read)) {
    throw new Error(`Not read: ${JSON.stringify(read)}`);
  }
  const pages = new Set(read.events.map(({ key = "" }) => pageOfEvent(key)));
  await Promise.all(
    pages.size === 0
      ? [read.commit()]
      : [...pages].map(
          async (pageId) => await commitTakenPage(env, source, pageId)
        )
  );
  const payloads = read.events.map(({ payload }) =>
    brainPagePartSchema.parse(payload)
  );
  return {
    records: payloads.flatMap(({ records }) => records.map(({ id }) => id)),
    deleted: payloads.flatMap(({ deleted }) => deleted),
  };
};

/** What connect answers core's read of `ids`' content in `place`, or the code it refused with. */
const contentOf = async (
  connectionId: string,
  place: string,
  ids: readonly string[]
) => {
  try {
    return await exports.default.readSyncContent({
      connectionId,
      type: declaredType,
      place,
      ids: [...ids],
    });
  } catch (error) {
    return syncErrors.codeOf(error) ?? String(error);
  }
};

/** The IDs a content read answered, each with what it found: a type, or none. */
const answeredOf = (read: Awaited<ReturnType<typeof contentOf>>) =>
  typeof read === "string"
    ? read
    : read.contents.map(({ id, content }) => [id, content?.type ?? null]);

/** Each item of the mailbox as the declared sync's reader keeps it, its content read by ID, sorted. */
const declaredView = async (
  connectionId: string,
  place: string,
  kept: Kept
) => {
  const ids = [...kept.items.keys()];
  await held(connectionId, place, ids);
  const read = await contentOf(connectionId, place, ids);
  if (typeof read === "string") {
    throw new TypeError(`Content refused: ${read}`);
  }
  const contents = new Map(
    read.contents.map(({ id, content }) => [id, content])
  );
  return [...kept.items.values()]
    .map((record) => ({ ...record, content: contents.get(record.id) }))
    .toSorted((one, other) => one.id.localeCompare(other.id));
};

/**
 * An item of the mailbox as the native sync said it: sent at the time
 * Gmail gives, read by the mailbox's own address alone, a part's version
 * its message's.
 */
const nativelySaid = (
  id: string,
  title: string,
  content: unknown,
  {
    partOf = null,
    changedBy = "sales@supplier.test",
  }: { partOf?: string | null; changedBy?: string | null } = {}
) => ({
  id,
  version: partOf ?? `v3:${id}:INBOX`,
  partOf,
  kind: "mail",
  changedAt: "2026-11-10T09:00:00.000Z",
  title,
  readers: [{ kind: "account", id: mail.address }],
  changedBy,
  content,
});

/** A message's text: its header lines, then its body. */
const textOf = (
  id: string,
  body = `Coffee 3.20 (${id})`,
  from = "Supplier <Sales@Supplier.test>",
  subject = `Quote ${id}`
) => ({
  type: "text",
  text: `From: ${from}\nTo: ${mail.address}\nSubject: ${subject}\n\n${body}`,
});

/** A file's content: its type and its bytes. */
const fileOf = (contentType: string, bytes: string) => ({
  type: "file",
  contentType,
  base64: btoa(bytes),
});

/** The `at`th PDF attached to message `id` (`message`). */
const pdfOf = (id: string, at: number) =>
  fileOf("application/pdf", `%PDF-1.7 ${id} ${at}`);

/** The path below the mailbox of the `at`th PDF attached to message `id` (`message`). */
const attachmentBelow = (id: string, at: number) =>
  `messages/${id}/attachments/${id}-attachment-${at}`;

/** Gmail's requests since `before`: each one's path below the mailbox, and its query. */
const gmailSince = (before: number) =>
  sent.slice(before).map(({ host, path }) => {
    const url = new URL(`https://${host}${path}`);
    return {
      host,
      mailbox: decodeURIComponent(
        url.pathname.slice(usersPath.length).split("/")[0] ?? ""
      ),
      below: url.pathname
        .slice(usersPath.length)
        .split("/")
        .slice(1)
        .map((segment) => decodeURIComponent(segment))
        .join("/"),
      query: url.searchParams,
    };
  });

/** The paths below the mailbox Gmail was asked for since `before`. */
const askedSince = (before: number) =>
  gmailSince(before).map(({ below }) => below);

describe("a person's own mailbox, declared", () => {
  it("says of every item what the native sync said, field by field, with its content, through a listing over Gmail's pages and the history after it", async () => {
    const { connectionId, place } = await connected();
    mail.pageSize = 2;
    mail.listed = ["m1", "m2", "m3", "m4", "m5", "m6"];
    mail.messages = {
      m1: message("m1", { attached: 1 }),
      m2: message("m2", { attached: 2 }),
      m3: message("m3", {
        body: {
          mimeType: "multipart/alternative",
          parts: [
            plain("Plain words"),
            {
              mimeType: "text/html",
              body: { data: base64url("<p>Rich words</p>"), size: 17 },
            },
          ],
        },
      }),
      m4: message("m4", {
        body: {
          mimeType: "text/html",
          body: { data: base64url("<p>Hi</p>"), size: 9 },
        },
        from: '"Ann, Sales" <Ann@Acme.test>, bob@acme.test',
      }),
      m5: message("m5", {
        // Apple Mail: text, an inline picture, more text.
        body: {
          mimeType: "multipart/mixed",
          parts: [
            plain("Hello"),
            {
              partId: "0.1",
              mimeType: "image/png",
              filename: "logo.png",
              headers: [{ name: "Content-Disposition", value: "inline" }],
              body: { data: base64url("png"), size: 3 },
            },
            plain("Regards"),
          ],
        },
        from: "undisclosed-recipients:;",
      }),
      m6: message("m6", { subject: "Re: ".repeat(300) }),
    };

    const kept = fresh();
    await readOn(connectionId, kept);
    const listed = await declaredView(connectionId, place, kept);

    // Then: an arrival with an attachment; a draft; one deleted for good
    // with its attachments; one binned; one to spam; one starred; one
    // binned and taken out again; one arrived and deleted in the same
    // page, which Gmail no longer has; and Gmail's next page of history.
    const { m2: _deletedForGood, ...kept2 } = mail.messages;
    mail.messages = {
      ...kept2,
      m1: message("m1", { attached: 1, labelIds: ["TRASH"] }),
      m3: message("m3", { labelIds: ["SPAM"] }),
      // Starred: Gmail gives it with its new label, what it says unchanged.
      m5: { ...mail.messages.m5, labelIds: ["INBOX", "STARRED"] },
      m6: message("m6", { subject: "Re: ".repeat(300) }),
      m7: message("m7", { attached: 1 }),
      m8: message("m8", { labelIds: ["DRAFT"] }),
    };
    mail.history = {
      500: {
        historyId: "510",
        nextPageToken: "next",
        history: [
          { id: "501", messagesAdded: [{ message: { id: "m7" } }] },
          { id: "502", messagesAdded: [{ message: { id: "m8" } }] },
          { id: "503", messagesDeleted: [{ message: { id: "m2" } }] },
          {
            id: "504",
            labelsAdded: [{ message: { id: "m1" }, labelIds: ["TRASH"] }],
          },
        ],
      },
      "500@next": {
        historyId: "510",
        history: [
          {
            id: "505",
            labelsAdded: [{ message: { id: "m3" }, labelIds: ["SPAM"] }],
          },
          {
            id: "506",
            labelsAdded: [{ message: { id: "m5" }, labelIds: ["STARRED"] }],
          },
          {
            id: "507",
            labelsAdded: [{ message: { id: "m6" }, labelIds: ["TRASH"] }],
          },
          {
            id: "508",
            labelsRemoved: [{ message: { id: "m6" }, labelIds: ["TRASH"] }],
          },
          { id: "509", messagesAdded: [{ message: { id: "m9" } }] },
          { id: "510", messagesDeleted: [{ message: { id: "m9" } }] },
        ],
      },
      510: { historyId: "510" },
    };
    await readOn(connectionId, kept);
    const changed = await declaredView(connectionId, place, kept);

    // Only the message version tracks its labels. Attachments keep the
    // message ID. The sole reader is the mailbox's own address in lower case.
    const subject = "Re: ".repeat(300);
    const m4 = nativelySaid(
      "m4",
      "Quote m4",
      {
        type: "file",
        contentType: "text/html",
        headers: `From: "Ann, Sales" <Ann@Acme.test>, bob@acme.test\nTo: ${mail.address}\nSubject: Quote m4`,
        base64: btoa("<p>Hi</p>"),
      },
      { changedBy: "ann@acme.test" }
    );
    const m5 = [
      nativelySaid(
        "m5",
        "Quote m5",
        textOf("m5", "Hello\n\nRegards", "undisclosed-recipients:;"),
        { changedBy: null }
      ),
      nativelySaid("m5/0.1", "logo.png", fileOf("image/png", "png"), {
        partOf: "m5",
        changedBy: null,
      }),
    ];
    const m6 = nativelySaid(
      "m6",
      subject.slice(0, 1024),
      textOf("m6", "Coffee 3.20 (m6)", undefined, subject)
    );
    expect({ listed, changed }).toStrictEqual({
      listed: [
        nativelySaid("m1", "Quote m1", textOf("m1")),
        nativelySaid("m1/1", "quote-1.pdf", pdfOf("m1", 1), { partOf: "m1" }),
        nativelySaid("m2", "Quote m2", textOf("m2")),
        nativelySaid("m2/1", "quote-1.pdf", pdfOf("m2", 1), { partOf: "m2" }),
        nativelySaid("m2/2", "quote-2.pdf", pdfOf("m2", 2), { partOf: "m2" }),
        nativelySaid("m3", "Quote m3", textOf("m3", "Plain words")),
        m4,
        ...m5,
        m6,
      ],
      // The mail left, its attachments with it.
      changed: [
        m4,
        ...m5,
        m6,
        nativelySaid("m7", "Quote m7", textOf("m7")),
        nativelySaid("m7/1", "quote-1.pdf", pdfOf("m7", 1), { partOf: "m7" }),
      ],
    });
  });

  it("reads the connected account's own mailbox alone, names its fields in every request, and sends nothing past Gmail", async () => {
    const { connectionId, place } = await connected();
    mail.listed = ["m1"];
    mail.messages = { m1: message("m1", { attached: 1 }) };
    mail.history = {
      500: {
        historyId: "501",
        history: [{ id: "501", messagesAdded: [{ message: { id: "m1" } }] }],
      },
      501: { historyId: "501" },
    };
    const before = sent.length;
    const kept = fresh();
    await readOn(connectionId, kept);
    await readOn(connectionId, kept);
    await held(connectionId, place, ["m1", "m1/1"]);
    const read = answeredOf(await contentOf(connectionId, place, ["m1/1"]));
    const requests = gmailSince(before);
    expect({
      read,
      hosts: [...new Set(requests.map(({ host }) => host))],
      mailboxes: [...new Set(requests.map(({ mailbox }) => mailbox))],
      unfielded: requests.flatMap(({ below, query }) =>
        query.has("fields") ? [] : [below]
      ),
      // Drafts are left out of the listing.
      searched: requests.flatMap(({ below, query }) =>
        below === "messages" ? [query.get("q")] : []
      ),
      // A page reads what a message is, never its body's data: its parts'
      // fields named one by one.
      narrowed: requests
        .flatMap(({ below, query }) =>
          below === "messages/m1" ? [query.get("fields") ?? ""] : []
        )
        .map(
          (fields) => fields.includes("payload(") && !fields.includes("data")
        ),
    }).toStrictEqual({
      read: [["m1/1", "file"]],
      hosts: [gmailHost],
      mailboxes: ["me"],
      unfielded: [],
      searched: ["-in:drafts"],
      // The listing's and the history's read of m1, then the content
      // read's, which takes the parts' data.
      narrowed: [true, true, false],
    });
  });

  it("starts over when Gmail no longer has the history it kept, fails a first page on the same answer, and fails a rate limit from the same checkpoint", async () => {
    const { connectionId } = await connected();
    const kept = fresh();
    await readOn(connectionId, kept);
    const caughtUp = kept.checkpoint;

    mail.refusals = { history: { status: 429, reason: "rateLimitExceeded" } };
    const throttled = await refusalOf(connectionId, "changes", caughtUp);
    await pauseWaitedOut(connectionId);
    mail.refusals = {};
    const waited = await page(connectionId, "changes", caughtUp);

    mail.history = {};
    const gone = await refusalOf(connectionId, "changes", caughtUp);
    // A 404 to a request that sent no history ID kept is Gmail's answer.
    mail.refusals = { profile: { status: 404, reason: "notFound" } };
    const profile = await refusalOf(connectionId, "listing", null);
    mail.refusals = { messages: { status: 404, reason: "notFound" } };
    const listing = await refusalOf(connectionId, "listing", null);
    // A message Gmail gives no time it was received: the page fails.
    mail.refusals = {};
    mail.listed = ["undated"];
    mail.messages = { undated: { ...message("undated"), internalDate: "" } };
    const undated = await refusalOf(connectionId, "listing", null);
    const notFound = { code: "not_found", retryAfterSeconds: undefined };
    expect({
      throttled,
      waited: waited.hasMore,
      gone,
      profile,
      listing,
      undated,
    }).toStrictEqual({
      throttled: { code: "throttled", retryAfterSeconds: 60 },
      waited: false,
      gone: restarted,
      profile: notFound,
      listing: notFound,
      undated: { code: "failed", retryAfterSeconds: undefined },
    });
  });

  it("starts a new listing from a checkpoint it didn't write, and fails one of the other mode", async () => {
    const { connectionId } = await connected();
    const unwritten: unknown[] = [];
    for (const checkpoint of [
      "not JSON",
      "{}",
      JSON.stringify({ history: { start: "", token: null, after: null } }),
      JSON.stringify({ history: { start: "500", token: null, after: "" } }),
      JSON.stringify({
        history: { start: "500", token: null, after: null },
        listing: null,
      }),
      // An older version's: where it went on by a count.
      JSON.stringify({ history: { start: "500", token: null, skip: 0 } }),
    ]) {
      unwritten.push(
        // oxlint-disable-next-line no-await-in-loop -- one poll at a time, as connect polls a source
        await refusalOf(connectionId, "changes", checkpoint)
      );
    }
    const otherMode = await refusalOf(
      connectionId,
      "listing",
      JSON.stringify({ history: { start: "500", token: null, after: null } })
    );
    expect({ unwritten, otherMode: otherMode.code }).toStrictEqual({
      unwritten: Array.from({ length: 6 }, () => restarted),
      // The caller asked wrong: no restart, which would erase what it holds.
      otherMode: "error",
    });
  });

  it("goes on inside Gmail's page where a page runs out of records, requests or deleted IDs, saying each message once", async () => {
    const { connectionId } = await connected();
    // 30 messages of five items each: 150 records in one of Gmail's pages.
    mail.listed = Array.from({ length: 30 }, (_, at) => `l${at}`);
    for (const id of mail.listed) {
      mail.messages[id] = message(id, { attached: 4 });
    }
    // 60 arrivals, a message each, and 150 deletions, in one history page.
    const arrived = Array.from({ length: 60 }, (_, at) => `a${at}`);
    for (const id of arrived) {
      mail.messages[id] = message(id);
    }
    const deleted = Array.from({ length: 150 }, (_, at) => `d${at}`);
    mail.history = {
      500: {
        historyId: "502",
        history: [
          {
            id: "501",
            messagesAdded: arrived.map((id) => ({ message: { id } })),
          },
          {
            id: "502",
            messagesDeleted: deleted.map((id) => ({ message: { id } })),
          },
        ],
      },
      502: { historyId: "502" },
    };
    const kept = fresh();
    const listing = await readOn(connectionId, kept);
    const changes = await readOn(connectionId, kept);
    const said = (pages: typeof listing) =>
      pages.flatMap(({ records, deleted: gone }) => [
        ...records.map(({ id }) => id),
        ...(gone ?? []),
      ]);
    expect({
      listing: listing.map(({ records }) => records.length),
      listedOnce: new Set(said(listing)).size === said(listing).length,
      changes: changes.map(({ records, deleted: gone }) => [
        records.length,
        gone?.length ?? 0,
      ]),
      changedOnce: new Set(said(changes)).size === said(changes).length,
      kept: kept.items.size,
    }).toStrictEqual({
      // 20 messages fill a page's 100 records; the next goes on at the 21st.
      listing: [100, 50],
      listedOnce: true,
      // 48 reads in a call's requests, after the profile and Gmail's page;
      // then the rest, and 100 deleted IDs a page besides its records.
      changes: [
        [48, 0],
        [12, 100],
        [0, 50],
      ],
      changedOnce: true,
      kept: 150 + 60,
    });
  });

  it("reads more than a page's 100 messages and history records over Gmail's pages of 40, going on inside one of them after a page token", async () => {
    const { connectionId } = await connected();
    mail.listed = Array.from({ length: 120 }, (_, at) => `l${at}`);
    for (const id of mail.listed) {
      mail.messages[id] = message(id);
    }
    // 110 history records, read 40 a page: those of Gmail's second page
    // add two messages each, 80 reads, past one call's requests.
    const records = Array.from({ length: 110 }, (_, at) => {
      const ids = at >= 40 && at < 80 ? [`h${at}_0`, `h${at}_1`] : [`h${at}_0`];
      for (const id of ids) {
        mail.messages[id] = message(id);
      }
      return {
        id: String(600 + at),
        messagesAdded: ids.map((id) => ({ message: { id } })),
      };
    });
    mail.history = { 500: { historyId: "709", history: records } };
    const kept = fresh();
    const listing = await readOn(connectionId, kept);
    const changes = await readOn(connectionId, kept);
    // Inside Gmail's second page, after the 48th message said there.
    const inside: unknown = JSON.parse(changes[1]?.cursor ?? "null");
    expect({
      listing: listing.map(({ records: read }) => read.length),
      changes: changes.map(({ records: read }) => read.length),
      inside,
      kept: kept.items.size,
    }).toStrictEqual({
      listing: [40, 40, 40],
      changes: [40, 48, 32, 30],
      inside: { history: { start: "500", token: "40", after: "663.h63_1" } },
      kept: 120 + 150,
    });
  });

  it("goes on after the message it said last where one before it left Gmail's listing page, never skipping one", async () => {
    const { connectionId } = await connected();
    // 30 messages of five items each, in one of Gmail's pages.
    mail.listed = Array.from({ length: 30 }, (_, at) => `l${at}`);
    for (const id of mail.listed) {
      mail.messages[id] = message(id, { attached: 4 });
    }
    const first = await page(connectionId, "listing", null);
    // Deleted between two pages: Gmail's page now begins one later.
    mail.listed = mail.listed.filter((id) => id !== "l5");
    const second = await page(connectionId, "listing", first.cursor);
    const messages = (read: typeof first) =>
      read.records.filter(({ partOf }) => partOf === null).map(({ id }) => id);
    expect({
      first: messages(first),
      second: messages(second),
      hasMore: [first.hasMore, second.hasMore],
    }).toStrictEqual({
      first: Array.from({ length: 20 }, (_, at) => `l${at}`),
      second: Array.from({ length: 10 }, (_, at) => `l${at + 20}`),
      hasMore: [true, false],
    });
  });

  it("says again a message it said already that a later record of Gmail's same history page changes, before going on past it", async () => {
    const { connectionId } = await connected();
    mail.listed = [];
    const listing = await page(connectionId, "listing", null);
    const arrived = Array.from({ length: 60 }, (_, at) => `a${at}`);
    for (const id of arrived) {
      mail.messages[id] = message(id);
    }
    const added = {
      id: "501",
      messagesAdded: arrived.map((id) => ({ message: { id } })),
    };
    mail.history = { 500: { historyId: "501", history: [added] } };
    const first = await page(connectionId, "changes", listing.cursor);
    // Before the next page: a3, said already, goes to the bin, a record
    // of the same history page.
    mail.messages.a3 = message("a3", { labelIds: ["TRASH"] });
    mail.history = {
      500: {
        historyId: "503",
        history: [
          added,
          {
            id: "503",
            labelsAdded: [{ message: { id: "a3" }, labelIds: ["TRASH"] }],
          },
        ],
      },
    };
    const second = await page(connectionId, "changes", first.cursor);
    const start: unknown = JSON.parse(second.cursor ?? "null");
    expect({
      first: first.records.length,
      second: second.records.map(({ id }) => id),
      deleted: second.deleted,
      start,
    }).toStrictEqual({
      first: 48,
      second: arrived.slice(48),
      deleted: ["a3"],
      start: { history: { start: "503", token: null, after: null } },
    });
  });

  it("says a message it reads gone where Gmail no longer has it or it is in spam, with each attachment it kept, and leaves one a listing finds gone out of it", async () => {
    const { connectionId } = await connected();
    mail.listed = ["m1", "vanished"];
    mail.messages = { m1: message("m1", { attached: 2 }) };
    const kept = fresh();
    const listing = await readOn(connectionId, kept);
    // Taken out of the bin, into spam; and an arrival Gmail no longer has.
    mail.messages = { m1: message("m1", { attached: 2, labelIds: ["SPAM"] }) };
    mail.history = {
      500: {
        historyId: "502",
        history: [
          {
            id: "501",
            labelsRemoved: [{ message: { id: "m1" }, labelIds: ["TRASH"] }],
          },
          { id: "502", messagesAdded: [{ message: { id: "m2" } }] },
        ],
      },
      502: { historyId: "502" },
    };
    const changes = await readOn(connectionId, kept);
    expect({
      listed: listing.flatMap(({ records }) => records.map(({ id }) => id)),
      listingDeleted: listing.flatMap(({ deleted }) => deleted ?? []),
      changed: changes.map(({ records, deleted }) => [
        records.map(({ id }) => id),
        deleted ?? [],
      ]),
    }).toStrictEqual({
      listed: ["m1", "m1/1", "m1/2"],
      // A listing says what there is: one gone is left out of it.
      listingDeleted: [],
      changed: [[[], ["m1", "m1/1", "m1/2", "m2"]]],
    });
  });

  // The history names the message alone: connect's index takes its parts
  // with it, so they are told again when it comes back.
  it("tells core of a message's attachments again when it comes back out of the bin, through connect's index", async () => {
    const { connectionId } = await connected();
    mail.listed = ["m1", "m2"];
    mail.messages = { m1: message("m1", { attached: 2 }), m2: message("m2") };
    const listing = await toldOnce(connectionId);
    mail.messages.m1 = message("m1", { attached: 2, labelIds: ["TRASH"] });
    mail.history = {
      500: {
        historyId: "501",
        history: [
          {
            id: "501",
            labelsAdded: [{ message: { id: "m1" }, labelIds: ["TRASH"] }],
          },
        ],
      },
    };
    const binned = await toldOnce(connectionId);
    mail.messages.m1 = message("m1", { attached: 2 });
    mail.history = {
      501: {
        historyId: "502",
        history: [
          {
            id: "502",
            labelsRemoved: [{ message: { id: "m1" }, labelIds: ["TRASH"] }],
          },
        ],
      },
    };
    const back = await toldOnce(connectionId);
    expect({ listing, binned, back }).toStrictEqual({
      listing: { records: ["m1", "m1/1", "m1/2", "m2"], deleted: [] },
      // The history names the message alone: core takes its attachments
      // out with it.
      binned: { records: [], deleted: ["m1"] },
      back: { records: ["m1", "m1/1", "m1/2"], deleted: [] },
    });
  });

  it("keeps a message and its first 99 attachments of more, so one message always fits a page", async () => {
    const { connectionId } = await connected();
    mail.listed = ["many", "next"];
    mail.messages = {
      many: message("many", { attached: 120 }),
      next: message("next"),
    };
    const kept = fresh();
    const pages = await readOn(connectionId, kept);
    expect(
      pages.map(({ records }) => [
        records.length,
        records[0]?.id,
        records.at(-1)?.id,
      ])
    ).toStrictEqual([
      [100, "many", "many/99"],
      [1, "next", "next"],
    ]);
  });

  it("says nothing of a message whose ID no path can carry, sending nothing for it, nor of one Gmail answers as another, and reads the messages around it", async () => {
    const { connectionId } = await connected();
    const odd = [
      "a/b",
      "..",
      ".",
      "batch",
      "a?b",
      "a#b",
      "50%",
      "a:b",
      "a;b",
      "a\u0001b",
    ];
    mail.listed = ["first", ...odd, "swapped", "last"];
    mail.messages = {
      // An attachment of its own, and one whose part ID no path can carry.
      first: message("first", {
        attached: 1,
        body: {
          partId: "0",
          mimeType: "multipart/mixed",
          parts: [plain("Hi"), { ...attachmentPart("first", 2), partId: ".." }],
        },
      }),
      // Answered as another message than the one asked for.
      swapped: message("other"),
      last: message("last"),
    };
    mail.history = {
      500: {
        historyId: "501",
        history: [
          {
            id: "501",
            messagesAdded: odd.map((id) => ({ message: { id } })),
          },
        ],
      },
      501: { historyId: "501" },
    };
    const before = sent.length;
    const kept = fresh();
    const listing = await readOn(connectionId, kept);
    const changes = await readOn(connectionId, kept);
    expect({
      listed: listing.flatMap(({ records }) => records.map(({ id }) => id)),
      changed: changes.flatMap(({ records }) => records.map(({ id }) => id)),
      asked: askedSince(before).filter((below) =>
        below.startsWith("messages/")
      ),
    }).toStrictEqual({
      listed: ["first", "first/1", "last"],
      changed: [],
      asked: ["messages/first", "messages/swapped", "messages/last"],
    });
  });
});

describe("the grant the declared Gmail sync needs", () => {
  it("reads sent and direct mail facts with the message, outside its listing hash", async () => {
    const { connectionId, place } = await connected();
    const ids = ["sent", "direct", "copy", "many", "list"];
    mail.listed = ids;
    mail.messages = {
      sent: message("sent", { labelIds: ["SENT"] }),
      direct: message("direct", {
        labelIds: ["INBOX", "CATEGORY_PERSONAL"],
        recipients: [{ name: "To", value: "Alex <A@Example.test>" }],
      }),
      copy: message("copy", {
        recipients: [{ name: "Cc", value: mail.address }],
      }),
      many: message("many", {
        recipients: [
          {
            name: "To",
            value: Array.from(
              { length: 51 },
              (_, i) => `a${i}@example.test`
            ).join(", "),
          },
        ],
      }),
      list: message("list", {
        recipients: [{ name: "List-Id", value: "<list.example.test>" }],
      }),
    };
    const hash = async () => {
      const listed = await page(connectionId, "listing", null);
      return await recordHash(z.json().parse(listed.records));
    };
    const before = await hash();
    mail.messages.direct = {
      ...mail.messages.direct,
      threadId: "conversation",
    };
    await held(connectionId, place, ids);
    const read = await contentOf(connectionId, place, ids);
    expect(
      typeof read === "string" ? read : read.contents.map(({ about }) => about)
    ).toMatchObject([
      { sent: true, automated: false, inInbox: false, category: null },
      {
        sent: false,
        thread: "conversation",
        inInbox: true,
        category: "primary",
        from: "sales@supplier.test",
        fromName: "Supplier",
        link: null,
        bodyLength: "Coffee 3.20 (direct)".length,
        to: ["a@example.test"],
        title: "Quote direct",
        at: "2026-11-10T09:00:00.000Z",
      },
      { to: [] },
      { to: [] },
      { automated: true },
    ]);
    await expect(hash()).resolves.toBe(before);
  });

  it("distinguishes original submissions from delivered, ambiguous and threaded SENT mail", async () => {
    const { connectionId, place } = await connected();
    const submission = { labelIds: ["SENT"], from: mail.address };
    const html = {
      mimeType: "text/html",
      body: {
        data: base64url('<blockquote class="gmail_quote">Other</blockquote>'),
      },
    };
    mail.messages = {
      original: message("original", submission),
      inbox: message("inbox", { ...submission, labelIds: ["SENT", "INBOX"] }),
      multiple: message("multiple", {
        ...submission,
        from: `${mail.address}, other@example.test`,
      }),
      group: message("group", {
        ...submission,
        from: `Team: ${mail.address};`,
      }),
      reply: { ...message("reply", submission), threadId: "earlier" },
      forward: message("forward", { ...submission, subject: "Fwd: Proposal" }),
      html: message("html", { ...submission, body: html }),
      alternative: message("alternative", {
        ...submission,
        body: {
          mimeType: "multipart/alternative",
          parts: [plain("Hello"), html],
        },
      }),
      ...Object.fromEntries(
        [
          "fRoM",
          "Delivered-To",
          "Return-Path",
          "Received-SPF",
          "Authentication-Results",
          "Received",
          "In-Reply-To",
          "References",
        ].map((name) => [
          name,
          message(name, {
            ...submission,
            recipients: [{ name, value: mail.address }],
          }),
        ])
      ),
      service: message("service", {
        ...submission,
        recipients: [{ name: "X-SG-EID", value: "bulk" }],
      }),
      automated: message("automated", {
        ...submission,
        recipients: [{ name: "Auto-Submitted", value: "auto-replied" }],
      }),
    };
    const ids = Object.keys(mail.messages);
    mail.listed = ids;
    await held(connectionId, place, ids);
    const read = await contentOf(connectionId, place, ids);
    if (typeof read === "string") {
      throw new TypeError(read);
    }
    const facts = Object.fromEntries(
      read.contents.map(({ id, about }) => [id, about])
    );
    expect(Object.keys(facts)).toStrictEqual(ids);
    expect(facts).toMatchObject({
      original: { outbound: true, from: mail.address },
      inbox: { sent: true, inInbox: true },
      service: { viaService: true },
      automated: { automated: true },
    });
    expect(
      read.contents
        .filter(
          ({ about }) =>
            about !== undefined && "sent" in about && about.outbound === true
        )
        .map(({ id }) => id)
    ).toStrictEqual(["original"]);
  });

  it("keeps sender facts separate from quoted headers and measures the body independently of the title", async () => {
    const { connectionId, place } = await connected();
    const ids = ["plain", "html"];
    const body = "From: quoted@example.test\n\nReply 📨";
    const subject = "a".repeat(1023);
    const html = "<p>Link: https://example.test</p>";
    mail.listed = ids;
    mail.messages = {
      plain: message("plain", {
        subject: `${subject}📨`,
        body: {
          mimeType: "text/plain",
          body: {
            data: base64url(
              String.fromCodePoint(...new TextEncoder().encode(body))
            ),
            size: new TextEncoder().encode(body).length,
          },
        },
      }),
      html: message("html", {
        from: '"Ann, Sales" <Ann@Acme.test>',
        body: {
          mimeType: "text/html",
          body: { data: base64url(html), size: html.length },
        },
      }),
    };
    await held(connectionId, place, ids);
    const read = await contentOf(connectionId, place, ids);
    expect(read).toMatchObject({
      contents: [
        {
          about: {
            title: subject,
            bodyLength: body.length,
            fromName: "Supplier",
          },
        },
        {
          about: {
            fromName: "Ann, Sales",
            from: "ann@acme.test",
            link: null,
            bodyLength: 0,
          },
          content: {
            type: "file",
            contentType: "text/html",
            base64: btoa(html),
          },
        },
      ],
    });
  });

  it("reads each body as Gmail hands it over, in UTF-8 whatever charset it names or in that charset's own bytes", async () => {
    const { connectionId, place } = await connected();
    // The body's bytes, a character each, and the charset it names.
    const bodies: Record<string, { charset: string; bytes: string }> = {
      latin: { charset: "iso-8859-1", bytes: utf8("Café €5") },
      japanese: { charset: "iso-2022-jp", bytes: utf8("請求書") },
      latinRaw: { charset: "windows-1252", bytes: "Caf\u{E9} \u{80}5" },
      japaneseRaw: {
        charset: '"csISO2022JP"',
        bytes: "\u{1B}$B@A5a=q\u{1B}(B",
      },
      utf16Raw: { charset: "utf-16le", bytes: "C\0a\0f\0e\0" },
      unknown: { charset: "x-unknown", bytes: utf8("Café") },
    };
    const ids = Object.keys(bodies);
    mail.listed = ids;
    mail.messages = Object.fromEntries(
      Object.entries(bodies).map(([id, { charset, bytes }]) => [
        id,
        message(id, {
          body: {
            mimeType: "text/plain",
            headers: [
              { name: "Content-Type", value: `text/plain; charset=${charset}` },
            ],
            body: { data: base64url(bytes), size: bytes.length },
          },
        }),
      ])
    );
    await held(connectionId, place, ids);
    const read = await contentOf(connectionId, place, ids);

    expect(
      typeof read === "string"
        ? read
        : Object.fromEntries(
            read.contents.map(({ id, content }) => [
              id,
              content?.type === "text" && content.text.split("\n\n").at(-1),
            ])
          )
    ).toStrictEqual({
      latin: "Café €5",
      japanese: "請求書",
      latinRaw: "Café €5",
      japaneseRaw: "請求書",
      utf16Raw: "Cafe",
      unknown: "Café",
    });
  });

  it("refreshes the message and its inbox and category facts when archived", async () => {
    const { connectionId, place } = await connected();
    mail.listed = ["m1"];
    mail.messages = { m1: message("m1") };
    const kept = fresh();
    await readOn(connectionId, kept);
    const before = kept.items.get("m1")?.version;
    mail.messages.m1 = message("m1", { labelIds: ["CATEGORY_UPDATES"] });
    mail.history = {
      500: {
        historyId: "501",
        history: [
          {
            id: "501",
            labelsRemoved: [{ message: { id: "m1" }, labelIds: ["INBOX"] }],
          },
        ],
      },
      501: { historyId: "501" },
    };
    await readOn(connectionId, kept);
    expect(kept.items.get("m1")?.version).not.toBe(before);
    await held(connectionId, place, ["m1"]);
    await expect(contentOf(connectionId, place, ["m1"])).resolves.toMatchObject(
      {
        contents: [{ about: { inInbox: false, category: "updates" } }],
      }
    );
  });

  it("lists and reads content on a grant of read own alone", async () => {
    const { connectionId, place } = await connected(["read-own"]);
    mail.listed = ["m1"];
    mail.messages = { m1: message("m1", { attached: 1 }) };
    const listed = await page(connectionId, "listing", null);
    await held(connectionId, place, ["m1", "m1/1"]);
    expect({
      ids: listed.records.map(({ id }) => id),
      read: answeredOf(await contentOf(connectionId, place, ["m1", "m1/1"])),
    }).toStrictEqual({
      ids: ["m1", "m1/1"],
      read: [
        ["m1", "text"],
        ["m1/1", "file"],
      ],
    });
  });

  it("fails a page and a content read whose mailbox Google refuses the grant for, never starting over", async () => {
    // Read company alone holds none of Gmail's scopes: Google answers 403.
    const { connectionId, place } = await connected(["read-company"]);
    mail.listed = ["m1"];
    mail.messages = { m1: message("m1") };
    const before = sent.length;
    const listing = await refusalOf(connectionId, "listing", null);
    const changes = await refusalOf(
      connectionId,
      "changes",
      JSON.stringify({ history: { start: "500", token: null, after: null } })
    );
    await held(connectionId, place, ["m1"]);
    const content = await contentOf(connectionId, place, ["m1"]);
    expect({
      listing: listing.code,
      changes: changes.code,
      content,
      // The profile alone, for each page; the one message asked for.
      asked: askedSince(before),
    }).toStrictEqual({
      listing: "access_denied",
      changes: "access_denied",
      content: "sync.provider_failed",
      asked: ["profile", "profile", "messages/m1"],
    });
  });
});

describe("a person's own mailbox's content", () => {
  it("reads only the items asked for: a message's text, an attachment through its message, none for one in the bin, spam, a draft, gone, answered as another, or past the bound, and reads on", async () => {
    const { connectionId, place } = await connected();
    const large = "x".repeat(5 * 1024 * 1024);
    mail.attachments["bulky-attachment-1"] = large;
    mail.messages = {
      text: message("text", { attached: 2 }),
      binned: message("binned", { labelIds: ["TRASH"] }),
      spam: message("spam", { labelIds: ["SPAM"] }),
      draft: message("draft", { labelIds: ["DRAFT"] }),
      asked: message("other"),
      // 5 MiB, past the 4 MiB an item is read at: said so before any read.
      large: message("large", {
        body: {
          mimeType: "text/plain",
          body: { size: large.length, attachmentId: "large-body" },
        },
      }),
      // An attachment of 5 MiB, said so before any read.
      bulky: message("bulky", { attached: 1 }),
      last: message("last"),
    };
    mail.attachments["large-body"] = large;
    const ids = [
      "text/2",
      "binned",
      "spam",
      "draft",
      "gone",
      "asked",
      "large",
      "bulky/1",
      "text/9",
      "last",
    ];
    await held(connectionId, place, ids);
    const before = sent.length;
    const read = await contentOf(connectionId, place, ids);
    expect({
      read: answeredOf(read),
      text:
        typeof read === "string"
          ? read
          : read.contents.find(({ id }) => id === "text/2")?.content,
      asked: askedSince(before),
    }).toStrictEqual({
      read: [
        ["text/2", "file"],
        ["binned", null],
        ["spam", null],
        ["draft", null],
        ["gone", null],
        ["asked", null],
        ["large", null],
        ["bulky/1", null],
        ["text/9", null],
        ["last", "text"],
      ],
      text: {
        type: "file",
        contentType: "application/pdf",
        base64: btoa("%PDF-1.7 text 2"),
      },
      // The second attachment of `text` alone, through its message; no
      // other attachment, nor the large body's or attachment's bytes.
      asked: [
        "messages/text",
        "messages/text/attachments/text-attachment-2",
        "messages/binned",
        "messages/spam",
        "messages/draft",
        "messages/gone",
        "messages/asked",
        "messages/large",
        "messages/bulky",
        "messages/text",
        "messages/last",
      ],
    });
  });

  it("reads a message once for all its items asked together, whether or not any of it is readable, and again in the next read", async () => {
    const { connectionId, place } = await connected();
    mail.messages = {
      // With its own read and its text, 50 items in exactly a call's 50
      // requests, only the message counted once.
      full: message("full", { attached: 49 }),
      binned: message("binned", { attached: 2, labelIds: ["TRASH"] }),
      refused: message("refused", { attached: 2 }),
      other: message("other", { attached: 1 }),
    };
    mail.refusals = {
      "messages/refused": { status: 403, reason: "forbidden" },
    };
    const full = [
      "full",
      ...Array.from({ length: 49 }, (_, at) => `full/${at + 1}`),
    ];
    const mixed = [
      "binned",
      "binned/1",
      "binned/2",
      "refused/1",
      "refused/2",
      "other",
      "other/1",
      "full/1",
    ];
    await held(connectionId, place, [...new Set([...full, ...mixed])]);
    const askedIn = async (ids: readonly string[]) => {
      const before = sent.length;
      const read = await contentOf(connectionId, place, ids);
      return {
        read: typeof read === "string" ? read : read.contents,
        asked: askedSince(before),
      };
    };
    const whole = await askedIn(full);
    expect({
      ...whole,
      read: Array.isArray(whole.read)
        ? whole.read.map(({ id, content }) => ({ id, content }))
        : whole.read,
    }).toStrictEqual({
      read: full.map((id, at) => ({
        id,
        content: at === 0 ? textOf("full") : pdfOf("full", at),
      })),
      asked: [
        "messages/full",
        ...Array.from({ length: 49 }, (_, at) =>
          attachmentBelow("full", at + 1)
        ),
      ],
    });
    const rest = await askedIn(mixed);
    expect({
      read: Array.isArray(rest.read)
        ? rest.read.map(({ id, content }) => [id, content])
        : rest.read,
      asked: rest.asked,
    }).toStrictEqual({
      read: [
        ["binned", null],
        ["binned/1", null],
        ["binned/2", null],
        ["refused/1", null],
        ["refused/2", null],
        ["other", textOf("other")],
        ["other/1", pdfOf("other", 1)],
        ["full/1", pdfOf("full", 1)],
      ],
      asked: [
        "messages/binned",
        "messages/refused",
        "messages/other",
        attachmentBelow("other", 1),
        "messages/full",
        attachmentBelow("full", 1),
      ],
    });
  });

  it("gives none for a message or an attachment refused for a reason not known to pass, or past what connect reads, and reads on", async () => {
    const { connectionId, place } = await connected();
    mail.messages = {
      refused: message("refused"),
      attached: message("attached", { attached: 2 }),
      last: message("last"),
    };
    // 11 MiB, past the 10 MiB connect's egress reads, said to be 8 bytes.
    mail.attachments["giant-attachment-1"] = "x".repeat(11 * 1024 * 1024);
    mail.messages.giant = message("giant", { attached: 1, said: 8 });
    // 5 MiB, under what connect reads but past what an item may have, said
    // to be 8 bytes: an attachment, and a body behind its attachment ID.
    mail.attachments["fivefold-attachment-1"] = "x".repeat(5 * 1024 * 1024);
    mail.messages.fivefold = message("fivefold", { attached: 1, said: 8 });
    mail.attachments["longread-body"] = "x".repeat(5 * 1024 * 1024);
    mail.messages.longread = message("longread", {
      body: {
        partId: "0",
        mimeType: "text/plain",
        filename: "",
        body: { attachmentId: "longread-body", size: 8 },
      },
    });
    // An attachment ID no path can carry, and one Gmail no longer has.
    mail.messages.slashed = {
      ...message("slashed"),
      payload: {
        mimeType: "multipart/mixed",
        parts: [
          plain("Hi"),
          {
            ...attachmentPart("slashed", 1),
            body: { attachmentId: "x/y", size: 8 },
          },
        ],
      },
    };
    mail.messages.lost = {
      ...message("lost"),
      payload: {
        mimeType: "multipart/mixed",
        parts: [
          plain("Hi"),
          {
            ...attachmentPart("lost", 1),
            body: { attachmentId: "lost-1", size: 8 },
          },
        ],
      },
    };
    mail.refusals = {
      "messages/refused": { status: 403, reason: "forbidden" },
      "messages/attached/attachments/attached-attachment-1": {
        status: 403,
        reason: "FORBIDDEN",
      },
    };
    const ids = [
      "refused",
      "attached/1",
      "attached/2",
      "giant/1",
      "fivefold/1",
      "longread",
      "slashed/1",
      "lost/1",
      "last",
    ];
    await held(connectionId, place, ids);
    const before = sent.length;
    const read = answeredOf(await contentOf(connectionId, place, ids));
    expect({
      read,
      slashed: askedSince(before).filter((below) =>
        below.startsWith("messages/slashed/")
      ),
    }).toStrictEqual({
      read: [
        ["refused", null],
        ["attached/1", null],
        ["attached/2", "file"],
        ["giant/1", null],
        ["fivefold/1", null],
        ["longread", null],
        ["slashed/1", null],
        ["lost/1", null],
        ["last", "text"],
      ],
      slashed: [],
    });
  });

  it("fails a read on a refusal known to pass, a rate limit or one that names no reason, of a message or an attachment, then reads the same items", async () => {
    const { connectionId, place } = await connected();
    mail.messages = {
      first: message("first"),
      attached: message("attached", { attached: 1 }),
    };
    const ids = ["first", "attached", "attached/1"];
    await held(connectionId, place, ids);
    const outcomes: Record<string, unknown> = {};
    for (const [name, path, refusal] of [
      [
        "rate limit",
        "messages/attached",
        { status: 429, reason: "rateLimitExceeded" },
      ],
      [
        "scope",
        "messages/attached",
        { status: 403, reason: "insufficientPermissions" },
      ],
      [
        "scope in capitals",
        "messages/attached",
        { status: 403, reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" },
      ],
      [
        "token",
        "messages/attached/attachments/attached-attachment-1",
        { status: 401, reason: "authError" },
      ],
      [
        "no reason",
        "messages/attached/attachments/attached-attachment-1",
        { status: 403 },
      ],
      ["server", "messages/attached", { status: 503, reason: "backendError" }],
      [
        "use limit",
        "messages/attached/attachments/attached-attachment-1",
        { status: 403, reason: "quotaExceeded" },
      ],
    ] as const) {
      mail.refusals = { [path]: refusal };
      // oxlint-disable-next-line no-await-in-loop -- one answer of Gmail's at a time
      outcomes[name] = await contentOf(connectionId, place, ids);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await pauseWaitedOut(connectionId);
    }
    mail.refusals = {};
    outcomes.allowed = answeredOf(await contentOf(connectionId, place, ids));
    expect(outcomes).toStrictEqual({
      "rate limit": "sync.provider_failed",
      scope: "sync.provider_failed",
      "scope in capitals": "sync.provider_failed",
      token: "sync.provider_failed",
      "no reason": "sync.provider_failed",
      server: "sync.provider_failed",
      "use limit": "sync.provider_failed",
      allowed: [
        ["first", "text"],
        ["attached", "text"],
        ["attached/1", "file"],
      ],
    });
  });

  it("answers none for an ID no path can carry or of no item's shape, sending nothing for it, and reads the items around it", async () => {
    const { connectionId, place } = await connected();
    mail.messages = { first: message("first"), last: message("last") };
    const odd = [
      "batch",
      "..",
      "a:b",
      "50%",
      "a?b",
      "a/b/c",
      "first/",
      "../1",
      "batch/1",
      "first/..",
      "first/a?b",
    ];
    const ids = ["first", ...odd, "last"];
    await held(connectionId, place, ids);
    const before = sent.length;
    const read = answeredOf(await contentOf(connectionId, place, ids));
    expect({ read, asked: askedSince(before) }).toStrictEqual({
      read: [
        ["first", "text"],
        ...odd.map((id) => [id, null]),
        ["last", "text"],
      ],
      asked: ["messages/first", "messages/last"],
    });
  });

  it("reads no more items than a call's requests allow, nor more content together than a read answers, leaving the rest for later, and none for content past a whole read", async () => {
    const { connectionId, place } = await connected();
    // As many attachments as one read asks for (`syncPageLimits.requests`), each read through its
    // message: two requests each.
    const many = Array.from({ length: 50 }, (_, at) => `m${at}/1`);
    for (let at = 0; at < many.length; at += 1) {
      mail.messages[`m${at}`] = message(`m${at}`, { attached: 1 });
    }
    // Three attachments of 3 MiB: each 4 MiB in base64, so two don't fit in 8.
    const big = ["b0", "b1", "b2"];
    for (const id of big) {
      mail.attachments[`${id}-attachment-1`] = "x".repeat(3 * 1024 * 1024);
      mail.messages[id] = message(id, { attached: 1 });
    }
    // An attachment Gmail says is small, whose bytes are 3 MiB.
    mail.attachments["understated-attachment-1"] = "x".repeat(3 * 1024 * 1024);
    mail.messages.understated = message("understated", {
      attached: 1,
      said: 8,
    });
    mail.messages.after = message("after");
    // Three bodies of 3 MiB, each read by its attachment ID: 4 MiB in
    // base64 by Gmail's size, 3 MiB as text once read.
    const bodies = ["t0", "t1", "t2"];
    for (const id of bodies) {
      mail.attachments[`${id}-body`] = "y".repeat(3 * 1024 * 1024);
      mail.messages[id] = message(id, {
        body: {
          mimeType: "text/plain",
          body: { size: 3 * 1024 * 1024, attachmentId: `${id}-body` },
        },
      });
    }
    // A body of 2 MiB whose text, as JSON, is 12 MiB: a control character
    // takes six bytes escaped.
    mail.messages.escaped = message("escaped", {
      body: plain("\u0001".repeat(2 * 1024 * 1024)),
    });
    // Two 3 KiB subjects fit in the 10 KiB left by the escaped body.
    // Counting both titles again as facts leaves the second for later.
    const subject = "€".repeat(1024);
    const bodyBudget = 8 * 1024 * 1024 - 10 * 1024;
    mail.messages.first = message("first", {
      subject,
      body: plain("\u0001".repeat(Math.floor(bodyBudget / 6))),
    });
    mail.messages.next = message("next", { subject });
    const ids = [
      ...many,
      ...big.map((id) => `${id}/1`),
      "understated/1",
      "after",
      "escaped",
      "first",
      "next",
      ...bodies,
    ];
    await held(connectionId, place, ids);
    const askedIn = async (asked: readonly string[]) => {
      const before = sent.length;
      const read = answeredOf(await contentOf(connectionId, place, asked));
      return { read, asked: askedSince(before) };
    };
    expect({
      many: await askedIn(many).then(({ read, asked }) => ({
        read,
        asked: asked.length,
      })),
      withFacts: await askedIn(["first", "next", "after"]),
      deferred: await askedIn(["next", "after"]),
      bodies: await askedIn(bodies),
      big: await askedIn(big.map((id) => `${id}/1`)),
      understated: await askedIn(["b0/1", "understated/1", "after"]),
      alone: answeredOf(
        await contentOf(connectionId, place, ["understated/1"])
      ),
      escaped: answeredOf(
        await contentOf(connectionId, place, ["escaped", "after"])
      ),
    }).toStrictEqual({
      // 25 in a call's 50 requests, and no request past them.
      many: {
        read: many.slice(0, 25).map((id) => [id, "file"]),
        asked: 50,
      },
      withFacts: {
        read: [["first", "text"]],
        asked: ["messages/first", "messages/next"],
      },
      deferred: {
        read: [
          ["next", "text"],
          ["after", "text"],
        ],
        asked: ["messages/next", "messages/after"],
      },
      // The third, which Gmail's size says won't fit, never downloaded.
      bodies: {
        read: [
          ["t0", "text"],
          ["t1", "text"],
        ],
        asked: [
          "messages/t0",
          "messages/t0/attachments/t0-body",
          "messages/t1",
          "messages/t1/attachments/t1-body",
          "messages/t2",
        ],
      },
      // The second, which Gmail says won't fit, never downloaded, and
      // nothing asked after it.
      big: {
        read: [["b0/1", "file"]],
        asked: [
          "messages/b0",
          "messages/b0/attachments/b0-attachment-1",
          "messages/b1",
        ],
      },
      // Found past the room only once downloaded: left for later, and
      // nothing after it asked for; read in a read with room for it.
      understated: {
        read: [["b0/1", "file"]],
        asked: [
          "messages/b0",
          "messages/b0/attachments/b0-attachment-1",
          "messages/understated",
          "messages/understated/attachments/understated-attachment-1",
        ],
      },
      alone: [["understated/1", "file"]],
      // Past a whole read: no read has room for it.
      escaped: [
        ["escaped", null],
        ["after", "text"],
      ],
    });
  });

  // The content read's own function, with a stub API: connect's isolate
  // sets the deadline itself (`Date.now()` and the SDK's `syncPageLimits`,
  // in the isolate), so no read through connect can be handed one already
  // past, and Gmail's fake can't make time pass without a wall clock.
  it("stops at the deadline it is handed, sending nothing", async () => {
    const asked: string[] = [];
    const refuse = (route: string): never => {
      asked.push(route);
      throw new Error("Not reached");
    };
    const api: Api = {
      get: async (route: string) => await Promise.resolve(refuse(route)),
      head: async (route: string) => await Promise.resolve(refuse(route)),
      post: async (route: string) => await Promise.resolve(refuse(route)),
      put: async (route: string) => await Promise.resolve(refuse(route)),
      patch: async (route: string) => await Promise.resolve(refuse(route)),
    };
    const read = await gmailContentOn(() => 0)(
      { ids: ["a", "b"], deadline: 0 },
      api
    );
    expect({ read, asked }).toStrictEqual({ read: [], asked: [] });
  });

  // As above, a stub: connect trims an answer past what a read answers,
  // so only the function shows that it holds no more itself.
  it("leaves an item for later that it finds past the room only once downloaded, asking nothing after it", async () => {
    const mib = 1024 * 1024;
    const asked: string[] = [];
    const data = base64url("x".repeat(3 * mib));
    const answer = async (
      route: string,
      options?: { path?: Record<string, string> }
    ): Promise<unknown> => {
      const id = options?.path?.id ?? options?.path?.message ?? "";
      const attachment = route.endsWith("{attachment}");
      asked.push(`${attachment ? "attachment" : "message"} ${id}`);
      // `a`'s attachment said as large as it is, `b`'s said to be 8 bytes.
      return await Promise.resolve(
        attachment
          ? { data }
          : {
              id,
              labelIds: ["INBOX"],
              internalDate: "1",
              payload: {
                mimeType: "multipart/mixed",
                parts: [
                  plain("Hi"),
                  attachmentPart(id, 1, id === "a" ? 3 * mib : 8),
                ],
              },
            }
      );
    };
    // SAFETY: the stub answers a message and an attachment, as Gmail does.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const get = answer as Api["get"];
    const api: Api = { get, head: get, post: get, put: get, patch: get };
    const read = await gmailContentOn(() => 0)(
      { ids: ["a/1", "b/1", "c"], deadline: 1 },
      api
    );
    expect({
      read: read.map(({ id, content }) => [id, content?.type ?? null]),
      asked,
    }).toStrictEqual({
      read: [["a/1", "file"]],
      asked: ["message a", "attachment a", "message b", "attachment b"],
    });
  });

  // As above, a stub: the deadline passes while the message is read.
  it("leaves an attachment for later when the deadline passes between its message and its download", async () => {
    const deadline = 1000;
    let time = 0;
    const asked: string[] = [];
    const answer = async (route: string): Promise<unknown> => {
      asked.push(route);
      time = deadline;
      return await Promise.resolve({
        id: "a",
        labelIds: ["INBOX"],
        internalDate: "1",
        payload: {
          mimeType: "multipart/mixed",
          parts: [plain("Hi"), attachmentPart("a", 1)],
        },
      });
    };
    // SAFETY: the stub answers only the message, as Gmail does.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const get = answer as Api["get"];
    const api: Api = { get, head: get, post: get, put: get, patch: get };
    const read = await gmailContentOn(() => time)(
      { ids: ["a/1", "b"], deadline },
      api
    );
    expect({ read, asked }).toStrictEqual({
      read: [],
      asked: [`${gmailHost}/gmail/v1/users/me/messages/{message}`],
    });
  });

  // As above, a stub: a body of more downloads than a read sends, and the
  // deadline passing between two of a body's downloads.
  it("gives none for a body of more downloads than a whole read sends, counts no part that sends nothing, and leaves a body for later when the deadline passes between its downloads", async () => {
    const deadline = 1000;
    let time = 0;
    const asked: string[] = [];
    // `many`: 50 parts behind attachment IDs, with its own read 51
    // requests; `inline`: 50 parts given inline though they name an
    // attachment ID, and 50 whose attachment ID no path carries, which
    // send none; `slow`: two parts behind attachment IDs, the deadline
    // passing as the first downloads.
    const bodies: Record<string, unknown[]> = {
      many: Array.from({ length: 50 }, (_, at) => behind("many", at + 1)),
      inline: [
        ...Array.from({ length: 50 }, (_, at) => ({
          mimeType: "text/plain",
          body: {
            attachmentId: `inline-body-${at}`,
            size: 5,
            data: base64url("words"),
          },
        })),
        ...Array.from({ length: 50 }, (_, at) => ({
          mimeType: "text/plain",
          body: { attachmentId: `inline/${at}`, size: 5 },
        })),
      ],
      slow: [behind("slow", 1), behind("slow", 2)],
    };
    const answer = async (
      route: string,
      options?: { path?: Record<string, string> }
    ): Promise<unknown> => {
      const { message: id = "", attachment } = options?.path ?? {};
      asked.push(attachment ?? id);
      if (attachment !== undefined) {
        time = id === "slow" ? deadline : time;
        return await Promise.resolve({ data: base64url("words") });
      }
      return await Promise.resolve({
        id,
        labelIds: ["INBOX"],
        internalDate: "1",
        payload: { mimeType: "multipart/mixed", parts: bodies[id] },
      });
    };
    // SAFETY: the stub answers a message and an attachment, as Gmail does.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const get = answer as Api["get"];
    const api: Api = { get, head: get, post: get, put: get, patch: get };
    const read = await gmailContentOn(() => time)(
      { ids: ["many", "inline", "slow"], deadline },
      api
    );
    expect({
      read: read.map(({ id, content }) => [id, content?.type ?? null]),
      asked,
    }).toStrictEqual({
      read: [
        ["many", null],
        ["inline", "text"],
      ],
      asked: ["many", "inline", "slow", "slow-body-1"],
    });
  });

  // As above, a stub: connect lets a 51st request through in tests, so only
  // the function shows what a body's downloads take of a call's requests.
  it("counts each download a body sends toward a call's requests, leaving the next body for later where its downloads don't fit", async () => {
    const asked: string[] = [];
    const answer = async (
      route: string,
      options?: { path?: Record<string, string> }
    ): Promise<unknown> => {
      const { message: id = "", attachment } = options?.path ?? {};
      asked.push(attachment ?? id);
      if (attachment !== undefined) {
        return await Promise.resolve({ data: base64url("words") });
      }
      // Each message's body in 30 parts behind attachment IDs.
      return await Promise.resolve({
        id,
        labelIds: ["INBOX"],
        internalDate: "1",
        payload: {
          mimeType: "multipart/mixed",
          parts: Array.from({ length: 30 }, (_, at) => ({
            mimeType: "text/plain",
            body: { attachmentId: `${id}-${at}`, size: 5 },
          })),
        },
      });
    };
    // SAFETY: the stub answers a message and an attachment, as Gmail does.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const get = answer as Api["get"];
    const api: Api = { get, head: get, post: get, put: get, patch: get };
    // `a` takes 31 of the call's 50 requests; `b` would take 31 more.
    const read = await gmailContentOn(() => 0)(
      { ids: ["a", "b"], deadline: 1 },
      api
    );
    expect({
      read: read.map(({ id, content }) => [id, content?.type ?? null]),
      asked: asked.length,
    }).toStrictEqual({ read: [["a", "text"]], asked: 32 });
  });
});

describe("a person's own mailbox's pages, on a clock", () => {
  // The sync's read itself, with a stub API: connect gives a page's poll
  // ten seconds (declared-events.ts `pollTimeoutMs`), which no read
  // through connect's fake can show without a wall clock. Each message
  // read takes 300 ms on the clock the read is handed.
  it("reads a page's messages a few at a time, stops taking more once its time share is spent, and goes on after the last it said, skipping and repeating none", async () => {
    let time = 0;
    let inFlight = 0;
    let most = 0;
    const ids = Array.from({ length: 30 }, (_, at) => `m${at}`);
    const answer = async (
      route: string,
      options?: { path?: Record<string, string> }
    ): Promise<unknown> => {
      if (route.endsWith("/profile")) {
        return await Promise.resolve({
          emailAddress: "someone@acme.test",
          historyId: "100",
        });
      }
      if (route.endsWith("/messages")) {
        return await Promise.resolve({ messages: ids.map((id) => ({ id })) });
      }
      const id = options?.path?.message ?? "";
      inFlight += 1;
      most = Math.max(most, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      time += 300;
      return {
        id,
        labelIds: ["INBOX"],
        internalDate: "1",
        payload: { mimeType: "text/plain", headers: [], body: { size: 0 } },
      };
    };
    // SAFETY: the stub answers the profile, a listing and a message, as Gmail does.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const get = answer as Api["get"];
    const api: Api = { get, head: get, post: get, put: get, patch: get };
    const read = gmailPagesOn(() => time);
    const pages: { ids: string[]; more: boolean }[] = [];
    let checkpoint: string | null = null;
    let more = true;
    // Until the listing is done, at most three pages.
    while (more && pages.length < 3) {
      // oxlint-disable-next-line no-await-in-loop -- one page after another, as connect reads them
      const got = await read({ checkpoint, mode: "listing" }, api);
      pages.push({
        ids: got.records.map(({ id }) => id),
        more: got.hasMore,
      });
      ({ checkpoint } = got);
      more = got.hasMore;
    }
    expect({ pages, most }).toStrictEqual({
      pages: [
        { ids: ids.slice(0, 20), more: true },
        { ids: ids.slice(20), more: false },
      ],
      most: 5,
    });
  });
});
