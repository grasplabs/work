import { segmentValuePattern } from "@grasp-os/runtime/connector";
import type { OwnEventType } from "@grasp-os/shared/connector-events";
import { z } from "zod";

import {
  SourceError,
  isSince,
  newSince,
  providerLink,
  readFromProvider,
  stampOf,
} from "./event-kinds.ts";
import type {
  EventKind,
  PollAnswer,
  PollContext,
  ProviderAccess,
} from "./event-kinds.ts";

// Microsoft 365's events, read from Microsoft Graph with the connection's
// token, which stays in connect: Graph's delta queries say what changed in
// a mailbox's inbox or a drive since the last read, from the link the last
// read handed back. Nothing but graph.microsoft.com is ever sent the token:
// a link Graph hands back is kept only if it is on that host.
//
// A source is the resource a permission names (a mailbox, a drive) or,
// for a permission on the whole connection, the account's own mailbox or
// OneDrive (`''`), reached by its Entra object ID.
//
// Messages are asked for by their immutable IDs (`IdType="ImmutableId"`):
// a message's usual ID changes when it moves between folders, so one
// moved out of the inbox and back would be another event.

const graphHost = "graph.microsoft.com";
const hosts = [graphHost];
const v1 = `https://${graphHost}/v1.0`;

/**
 * A mailbox, as the connector's mail tools take it: an address or user
 * ID, never a dot segment.
 */
const isMailbox = (resource: string): boolean =>
  resource.length <= 256 &&
  segmentValuePattern.test(resource) &&
  resource !== "." &&
  resource !== "..";

/** A drive, as the connector's file tools take it: `b!...`. */
const isDrive = (resource: string): boolean =>
  resource.length <= 256 && /^b![\w=!.-]+$/u.test(resource);

/** The user a source of the account's own reaches: its Entra object ID. */
const ownUser = ({ connection }: PollContext): string => {
  if (connection.accountId === null) {
    throw new SourceError("The connection names no account");
  }
  return encodeURIComponent(connection.accountId);
};

/**
 * A query string as OData reads it: each value percent-encoded, a space
 * as `%20` (never `+`, which OData may take as a plus).
 */
const queryOf = (query: Readonly<Record<string, string>>): string =>
  Object.entries(query)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("&");

const pageOf = <Item extends z.ZodType>(item: Item) =>
  z.object({
    value: z.array(item),
    "@odata.nextLink": z.string().optional(),
    "@odata.deltaLink": z.string().optional(),
  });

/**
 * Graph, sent the token: only on its own host, over HTTPS, in pages of up
 * to `items`, with immutable message IDs.
 */
const graphOf = (items: number) =>
  readFromProvider({
    name: "Microsoft Graph",
    hosts,
    headers: {
      prefer: `odata.maxpagesize=${items}, IdType="ImmutableId"`,
    },
  });

/** Graph's pages by default: a read takes a few. */
const graph = graphOf(50);

/**
 * Graph's pages where a default one is too large to read: whoever sends a
 * mail chooses its headers, up to Exchange's 256 KB of them, which many
 * short ones make some 1.5 MB of JSON. Two such mails always fit
 * (event-kinds.ts `answerMaxBytes`).
 */
const smallPages = graphOf(2);

/** Graph's page, as one read of a delta query goes through them. */
const graphPage =
  <Item extends z.ZodType>(item: Item) =>
  async (access: ProviderAccess, url: string) => {
    let answer: unknown;
    try {
      answer = await graph(access, url);
    } catch (error) {
      if (!(error instanceof SourceError && error.tooLarge)) {
        throw error;
      }
      answer = await smallPages(access, url);
    }
    const page = pageOf(item).parse(answer);
    return {
      items: page.value,
      next: providerLink(page["@odata.nextLink"], hosts),
      end: providerLink(page["@odata.deltaLink"], hosts),
    };
  };

const address = z
  .object({
    emailAddress: z
      .object({
        name: z.string().nullish(),
        address: z.string().nullish(),
      })
      .nullish(),
  })
  .nullish();

const message = z.object({
  id: z.string(),
  "@removed": z.unknown().optional(),
  receivedDateTime: z.string().nullish(),
  subject: z.string().nullish(),
  from: address,
  hasAttachments: z.boolean().nullish(),
  conversationId: z.string().nullish(),
  internetMessageId: z.string().nullish(),
  webLink: z.string().nullish(),
  internetMessageHeaders: z
    .array(z.object({ name: z.string(), value: z.string() }))
    .nullish(),
});

const messageFields = [
  "id",
  "receivedDateTime",
  "subject",
  "from",
  "hasAttachments",
  "conversationId",
  "internetMessageId",
  "webLink",
  // For the stamp a run's mail carries (`stampOf`), never the payload.
  "internetMessageHeaders",
].join(",");

/**
 * `m365.mail.received`: mail that arrived in the mailbox's inbox after the
 * source started. A message a delta read shows again (read, flagged) is
 * left out once it's dated well before the last read, and has the same
 * ID anyway, so core starts nothing for it twice. Graph's delta of
 * messages can start from a time, so a poll without a cursor (a new
 * source, or one whose cursor is gone) reads from the last poll that
 * caught up, or from when the source started, not from now as the SEP's
 * `null` poll would (`PollRequest.cursor`): nothing that arrived in
 * between is lost, and what came before it is the same events again.
 */
const mailReceived: EventKind = {
  provider: "microsoft",
  server: "microsoft-365",
  action: "users.messages.list",
  description: "New mail arrives in a mailbox",
  isResource: isMailbox,
  wholeConnection: true,
  primed: false,
  poll: async (request, context): Promise<PollAnswer> => {
    const mailbox =
      request.resource === ""
        ? ownUser(context)
        : encodeURIComponent(request.resource);
    // Without a cursor: from when the source last caught up, or started.
    const from = (request.caughtUpAt ?? request.startedAt).toISOString();
    const start = `${v1}/users/${mailbox}/mailFolders/inbox/messages/delta?${queryOf(
      {
        $select: messageFields,
        $filter: `receivedDateTime ge ${from}`,
      }
    )}`;
    const { items, cursor, hasMore } = await context.pages(
      graphPage(message),
      request.cursor ?? start
    );
    const since = newSince(request);
    const events = items.flatMap((item) => {
      if (
        item["@removed"] !== undefined ||
        !isSince(item.receivedDateTime, since)
      ) {
        return [];
      }
      const stamp = stampOf(item.internetMessageHeaders);
      return [
        {
          id: item.id,
          ...(stamp === undefined ? {} : { stamp }),
          payload: {
            mailbox:
              request.resource === ""
                ? (context.connection.accountId ?? "")
                : request.resource,
            id: item.id,
            folder: "inbox",
            subject: item.subject ?? null,
            from:
              item.from?.emailAddress === null ||
              item.from?.emailAddress === undefined
                ? null
                : {
                    name: item.from.emailAddress.name ?? null,
                    address: item.from.emailAddress.address ?? null,
                  },
            receivedAt: item.receivedDateTime ?? null,
            hasAttachments: item.hasAttachments ?? false,
            conversationId: item.conversationId ?? null,
            internetMessageId: item.internetMessageId ?? null,
            webLink: item.webLink ?? null,
          },
        },
      ];
    });
    return { events, cursor, hasMore };
  },
};

const driveItem = z.object({
  id: z.string(),
  name: z.string().nullish(),
  file: z.object({ mimeType: z.string().nullish() }).nullish(),
  deleted: z.unknown().optional(),
  createdDateTime: z.string().nullish(),
  size: z.number().nullish(),
  webUrl: z.string().nullish(),
  parentReference: z
    .object({ driveId: z.string().nullish(), id: z.string().nullish() })
    .nullish(),
});

const driveItemFields = [
  "id",
  "name",
  "file",
  "deleted",
  "createdDateTime",
  "size",
  "webUrl",
  "parentReference",
].join(",");

/**
 * `m365.file.created`: files created in the drive after the source
 * started, in any folder of it. A drive's delta can't start from a time,
 * only from now (`token=latest`): the source takes that position as soon
 * as it starts (`primed`), so what the drive already holds is never read,
 * and a first poll that comes late misses nothing. Files created while a
 * source has no position (its first poll from now failing, or its cursor
 * gone) aren't reported: priming is tried again within five minutes, and
 * a late one is recorded (`connection.events.primed_late`, event-polling.ts).
 */
const fileCreated: EventKind = {
  provider: "microsoft",
  server: "microsoft-365",
  action: "drives.items.children.list",
  description: "A new file is created in a drive",
  isResource: isDrive,
  wholeConnection: true,
  primed: true,
  poll: async (request, context): Promise<PollAnswer> => {
    if (request.cursor === null) {
      const drive =
        request.resource === ""
          ? `users/${ownUser(context)}/drive`
          : `drives/${encodeURIComponent(request.resource)}`;
      const now = await graphPage(driveItem)(
        context.access,
        `${v1}/${drive}/root/delta?${queryOf({
          token: "latest",
          $select: driveItemFields,
        })}`
      );
      if (now.end === undefined) {
        throw new SourceError("Graph handed back no delta link for now");
      }
      return { events: [], cursor: now.end, hasMore: false };
    }
    const { items, cursor, hasMore } = await context.pages(
      graphPage(driveItem),
      request.cursor
    );
    const since = newSince(request);
    const events = items.flatMap((item) =>
      item.deleted === undefined &&
      item.file !== null &&
      item.file !== undefined &&
      isSince(item.createdDateTime, since)
        ? [
            {
              id: item.id,
              payload: {
                drive:
                  item.parentReference?.driveId ??
                  (request.resource === "" ? null : request.resource),
                id: item.id,
                name: item.name ?? null,
                mimeType: item.file.mimeType ?? null,
                size: item.size ?? null,
                folderId: item.parentReference?.id ?? null,
                createdAt: item.createdDateTime ?? null,
                webUrl: item.webUrl ?? null,
              },
            },
          ]
        : []
    );
    return { events, cursor, hasMore };
  },
};

/** Microsoft 365's event types, each one of the release's own. */
export const microsoftEventKinds = {
  "m365.mail.received": mailReceived,
  "m365.file.created": fileCreated,
} satisfies Readonly<Partial<Record<OwnEventType, EventKind>>>;
