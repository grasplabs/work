import { toBase64, ToolError, v } from "@grasp-os/sdk/connector";
import type { Api, BrainContent, Infer } from "@grasp-os/sdk/connector";

import { graphHost } from "./graph.ts";

// What every sync of a drive's files reads alike: the token of a delta
// link Graph hands back, and a file's content by its ID. How a sync walks
// a drive's delta and what it makes of each entry stay its own.
//
// Content is read by ID: the item, for its size and type, then its
// download, which Graph answers with a redirect to the file's storage that
// connect's egress follows once without the token. Connect's egress binds
// `{item}` to the IDs asked for; an item Graph says is now in another
// drive, or in none, has no content here, never another drive's bytes.

/**
 * Every request one call of the connector may send (connect's
 * `connectorIsolateRequests`): a content read counts its own.
 */
export const requestsPerRead = 50;

/**
 * The largest file whose content is read: what a tool reads
 * (`maxReadBytes`), as the native sync of libraries it replaced read,
 * so no file has content that it hadn't before.
 */
const maxFileBytes = 4 * 1024 * 1024;

/**
 * The content one read answers together, as JSON (`syncPageLimits
 * .contentBytes`): a file that would take it past this is left for the
 * Brain to ask for again.
 */
const maxReadBytes = 8 * 1024 * 1024;

/** What a file's content takes as JSON besides its base64: its ID, type, keys. */
const contentOverheadBytes = 1024;

/** The content type of a file Graph names none for. */
const unknownType = "application/octet-stream";

const facet = v.object({}).nullable().optional();

/** A file as its content is read: its size and type, what it is and where. */
const Item = v.object({
  size: v.number().min(0).nullable().optional(),
  file: v
    .object({ mimeType: v.string().nullable().optional() })
    .nullable()
    .optional(),
  remoteItem: facet,
  deleted: facet,
  parentReference: v
    .object({ driveId: v.string().nullable().optional() })
    .nullable()
    .optional(),
});

const itemFields = "size,file,remoteItem,deleted,parentReference";

/** An ID a path can carry as `{item}`: the egress's own rule for a segment. */
export const itemId = v.string().segment();

/**
 * A drive whose files' content a sync reads: its ID, which an item must
 * name to be its own; the routes of an item and of its download, each
 * filled with `path` and the item's ID as `{item}`.
 */
export interface DriveFiles {
  driveId: string;
  routes: { item: string; content: string };
  path: Readonly<Record<string, string>>;
}

/** Starts a new listing: the checkpoint isn't one to go on from. */
export const restart = (why: string): ToolError =>
  new ToolError(why, { code: "restart" });

/** The code of a ToolError, if `error` is one. */
export const codeOf = (error: unknown): string | undefined =>
  error instanceof ToolError ? error.details?.code : undefined;

/**
 * The delta function a link's last path segment calls, as Graph writes it
 * (`delta(token=…)`, or namespace-qualified, `microsoft.graph.delta(…)`):
 * what its parentheses hold, still percent-encoded.
 */
const deltaCall = /^(?:microsoft\.graph\.)?delta\(token=(?<held>.*)\)$/u;

/** A query parameter written as a call, `(token=…)`: what it holds. */
const tokenCall = /^\(token=(?<held>.*)\)$/u;

/** How a link may write a token's quote: as it is, or percent-encoded. */
const quoteForms = ["'", "%27"] as const;

/** Whether `text` holds a quote in either form. */
const holdsQuote = (text: string): boolean =>
  quoteForms.some((quote) => text.includes(quote));

/**
 * The token `(token=…)` holds, still percent-encoded: between a quote on
 * each side, holding none of its own but an encoded one, or bare, with no
 * quote at all; never across a `)`. Null for anything else: quotes around
 * nothing, one quote alone, a quote on one side.
 */
const tokenHeld = (held: string): string | null => {
  if (held.includes(")")) {
    return null;
  }
  const open = quoteForms.find((quote) => held.startsWith(quote));
  const close = quoteForms.find((quote) => held.endsWith(quote));
  if (open === undefined && close === undefined) {
    return holdsQuote(held) || held === "" ? null : held;
  }
  if (
    open === undefined ||
    close === undefined ||
    held.length <= open.length + close.length
  ) {
    return null;
  }
  const inner = held.slice(open.length, -close.length);
  return inner.includes("'") ? null : inner;
};

/**
 * The delta token of a link Graph handed back, in each form the delta
 * page's examples write it, as the native sync reads them: its last path
 * segment calling `delta(token='…')` (or `delta(token=…)`,
 * namespace-qualified or not), a query parameter `(token='…')` among any
 * others, or `?token=…`; only from Graph, over HTTPS. The link itself is
 * never followed.
 */
export const tokenOf = (link: string): string => {
  let token: string | null = null;
  try {
    const url = new URL(link);
    if (url.protocol === "https:" && url.hostname === graphHost) {
      const held =
        deltaCall.exec(url.pathname.split("/").at(-1) ?? "")?.groups?.held ??
        url.search
          .slice(1)
          .split("&")
          .map((part) => tokenCall.exec(part)?.groups?.held)
          .find((each) => each !== undefined);
      if (held === undefined) {
        token = url.searchParams.get("token");
      } else {
        const raw = tokenHeld(held);
        token = raw === null ? null : decodeURIComponent(raw);
      }
    }
  } catch {
    throw new ToolError("Graph's delta link can't be read", {
      code: "failed",
    });
  }
  if (token === null || token === "") {
    throw new ToolError("Graph's delta link has no token", { code: "failed" });
  }
  return token;
};

/** Base64's length for `size` bytes. */
const base64Length = (size: number): number => Math.ceil(size / 3) * 4;

/** A file's item, as its read found it. */
type FoundItem = Infer<typeof Item>;

/**
 * Whether `item` is a file of the drive `driveId` with content to read: a
 * file, no shortcut, not deleted, in this drive (one moved to another
 * drive under the same ID, or named in no drive, could be another's
 * bytes), neither empty nor past `maxFileBytes`.
 */
const isReadableIn = (driveId: string, item: FoundItem): boolean => {
  const size = item.size ?? 0;
  const inDrive = item.parentReference?.driveId;
  return (
    item.file !== undefined &&
    item.file !== null &&
    (item.remoteItem === undefined || item.remoteItem === null) &&
    (item.deleted === undefined || item.deleted === null) &&
    typeof inDrive === "string" &&
    inDrive.toLowerCase() === driveId.toLowerCase() &&
    size > 0 &&
    size <= maxFileBytes
  );
};

/**
 * The bytes of the file `id` of `drive`, or null where there are none to
 * read: gone, blocked from download, or past what connect's egress reads
 * of one answer (`too_large`), whatever Graph said of its size.
 */
const downloadOf = async (
  api: Api,
  drive: DriveFiles,
  id: string
): Promise<Uint8Array | null> => {
  try {
    // Graph redirects to the file's storage, which the egress follows.
    return await api.get(drive.routes.content, {
      path: { ...drive.path, item: id },
      as: "bytes",
    });
  } catch (error) {
    const code = codeOf(error);
    if (
      code === "not_found" ||
      code === "access_denied" ||
      code === "too_large"
    ) {
      return null;
    }
    throw error;
  }
};

/**
 * The content of the file `id` of `drive`, or null where none is
 * readable (an ID no path can carry, not a file, a shortcut, deleted, in
 * another drive or in none, empty, past `maxFileBytes` as Graph says or
 * as connect's egress finds, one Graph no longer has, or one whose
 * download it refuses); "later" where it would take the read past `room`
 * bytes or past `deadline`; and the requests it took. A refusal of the
 * item itself fails the read: the SDK can't tell a 401 (the token
 * revoked, Conditional Access) from a 403, and the item's metadata is the
 * delta's, which the account reads; a file blocked for download alone is
 * refused at its download.
 */
const contentOf = async (
  api: Api,
  drive: DriveFiles,
  id: string,
  { room, deadline }: { room: number; deadline: number }
): Promise<{
  content: BrainContent["content"] | "later";
  requests: number;
}> => {
  const named = itemId["~standard"].validate(id);
  if (named instanceof Promise || named.issues !== undefined) {
    return { content: null, requests: 0 };
  }
  let item: FoundItem;
  try {
    item = await api.get(drive.routes.item, {
      path: { ...drive.path, item: id },
      query: { $select: itemFields },
      returns: Item,
    });
  } catch (error) {
    if (codeOf(error) === "not_found") {
      return { content: null, requests: 1 };
    }
    throw error;
  }
  if (!isReadableIn(drive.driveId, item)) {
    return { content: null, requests: 1 };
  }
  if (
    base64Length(item.size ?? 0) + contentOverheadBytes > room ||
    Date.now() >= deadline
  ) {
    return { content: "later", requests: 1 };
  }
  const bytes = await downloadOf(api, drive, id);
  if (bytes === null || bytes.byteLength > maxFileBytes) {
    return { content: null, requests: 2 };
  }
  // Larger than Graph said: left for a read with room for it.
  if (base64Length(bytes.byteLength) + contentOverheadBytes > room) {
    return { content: "later", requests: 2 };
  }
  return {
    content: {
      type: "file",
      contentType: item.file?.mimeType ?? unknownType,
      base64: toBase64(bytes),
    },
    requests: 2,
  };
};

/**
 * The content of `ids` in `drive`, one file at a time, in order, while
 * time, the `requests` the call has left and room last: a file takes up
 * to two requests. The IDs left out are the Brain's to ask for again. A
 * drive named by no ID has no files: asking for its content is a mistake
 * of the caller's.
 */
export const driveContent = async (
  api: Api,
  drive: DriveFiles,
  {
    ids,
    deadline,
    requests,
  }: { ids: readonly string[]; deadline: number; requests: number }
): Promise<BrainContent[]> => {
  if (drive.driveId === "") {
    throw new Error("A drive's content is read by the drive's ID");
  }
  const read: BrainContent[] = [];
  let left = requests;
  let room = maxReadBytes;
  for (const id of ids) {
    if (Date.now() >= deadline || !(left >= 2)) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- one file after another, within the read's room
    const each = await contentOf(api, drive, id, { room, deadline });
    if (each.content === "later") {
      break;
    }
    read.push({ id, content: each.content });
    left -= each.requests;
    room -=
      each.content?.type === "file"
        ? each.content.base64.length + contentOverheadBytes
        : contentOverheadBytes;
  }
  return read;
};
