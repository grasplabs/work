import { toBase64, ToolError, v } from "@grasp-os/sdk/connector";
import type { Api, BrainContent, Infer } from "@grasp-os/sdk/connector";

import { codeOf, filesRoute } from "./drive-feed.ts";

// What every declared sync of Drive's files reads alike for the Brain's
// content: a file by its ID (`fileRoute`, `exportRoute`), whose `{item}`
// connect's egress binds to the IDs asked for. Nothing binds those
// requests to a drive or an owner, so each file's metadata is read first,
// and its content only while the sync's scope holds it (`ContentScope`),
// and again after its bytes (`contentOf`). Which files a scope holds stay
// each sync's own.
//
// NEEDS A REAL GOOGLE ACCOUNT TO CONFIRM (not documented by Google): that
// `alt=media` never answers with a redirect (none is followed: the egress
// refuses it).

export const fileRoute = `${filesRoute}/{item}`;
export const exportRoute = `${fileRoute}/export`;

/**
 * Every request one call of the connector may send (connect's
 * `connectorIsolateRequests`): a content read counts its own.
 */
const requestsPerRead = 50;

/** The requests a file's content takes: its metadata, its bytes, its metadata again. */
const requestsPerFile = 3;

/**
 * The largest file whose content is read: what a tool reads
 * (`maxReadBytes`), as the native syncs read, so no file has content
 * after the cutover that it hadn't before.
 */
const maxFileBytes = 4 * 1024 * 1024;

/**
 * The content one read answers together, as JSON (`syncPageLimits
 * .contentBytes`): a file that would take it past what is left of this is
 * left for the Brain to ask for again, and one past all of it gets none.
 * Checked before a download where Drive says a file's size, and again
 * after it, so no more is held than the read answers.
 */
const maxReadBytes = 8 * 1024 * 1024;

/** What a file's content takes as JSON besides itself: its ID, type, keys. */
const contentOverheadBytes = 1024;

const googleAppsPrefix = "application/vnd.google-apps.";

const xlsx =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * Google's own formats with content to read, as what each is exported to:
 * documents and presentations as text; spreadsheets as an xlsx workbook,
 * every sheet of it, for core's extractor. As the native syncs read them.
 */
const exportAs: Readonly<Record<string, string>> = {
  "application/vnd.google-apps.document": "text/plain",
  "application/vnd.google-apps.spreadsheet": xlsx,
  "application/vnd.google-apps.presentation": "text/plain",
};

/** The parameters every Drive call of a file sends. */
const ofAllDrives = { supportsAllDrives: true } as const;

/** A file as its content is read: what it is, where, and which version. */
const FileState = v.object({
  id: v.string(),
  mimeType: v.string(),
  /** In bytes, as a string (an int64); none for Google's own formats. */
  size: v.string().nullable().optional(),
  version: v.string(),
  trashed: v.boolean().nullable().optional(),
  driveId: v.string().nullable().optional(),
  /** Asked only where a scope reads it (`ContentScope.fields`). */
  ownedByMe: v.boolean().nullable().optional(),
});
export type FoundFile = Infer<typeof FileState>;

/** An ID a path can carry as `{item}`: the egress's own rule for a segment. */
const itemId = v.string().segment();

/**
 * The files a sync's content read may read: the fields of a file it asks
 * for, and whether Drive's answer is one of them.
 */
export interface ContentScope {
  fields: string;
  holds: (found: FoundFile) => boolean;
}

/** Base64's length for `size` bytes. */
const base64Length = (size: number): number => Math.ceil(size / 3) * 4;

/** UTF-8's length of `text` as JSON. */
const jsonBytes = (text: string): number =>
  new TextEncoder().encode(JSON.stringify(text)).byteLength;

/**
 * How a file's content is read: the type it is exported to, its own
 * bytes (`media`), or null for none (another of Google's own formats, a
 * folder, or a stored file Drive says is past `maxFileBytes`).
 */
const howToRead = (
  file: FoundFile
): { export: string } | { media: true } | null => {
  if (Object.hasOwn(exportAs, file.mimeType)) {
    return { export: exportAs[file.mimeType] ?? "text/plain" };
  }
  if (file.mimeType.startsWith(googleAppsPrefix)) {
    return null;
  }
  return Number(file.size ?? 0) > maxFileBytes ? null : { media: true };
};

/** Whether `found` is the file `id` the scope holds, as a content read may read it. */
const isReadableIn = (
  scope: ContentScope,
  id: string,
  found: FoundFile
): boolean => found.id === id && scope.holds(found);

/**
 * The reasons a refused download is known to pass, or to be no refusal of
 * the file at all
 * (https://developers.google.com/workspace/drive/api/guides/handle-errors):
 * the file's download quota (`downloadQuotaExceeded`), a token Google no
 * longer takes (a 401's `authError`, or the newer APIs' `UNAUTHENTICATED`)
 * and one without the scope (`insufficientPermissions`,
 * `ACCESS_TOKEN_SCOPE_INSUFFICIENT`), which hold for every file alike.
 * Each fails the read, which is tried again. Drive's rate limits come as
 * `throttled` already (`googleErrors.isThrottled`), and fail it too.
 */
const passingRefusals: ReadonlySet<string> = new Set([
  "downloadQuotaExceeded",
  "authError",
  "UNAUTHENTICATED",
  "insufficientPermissions",
  "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
]);

/**
 * The bytes of the file `id`, as `how` reads them, or null where there are
 * none to read: gone, past what connect's egress reads of one answer
 * (`too_large`) whatever Drive said of its size, or its download refused
 * for a reason not known to pass (`passingRefusals`): its owner blocked
 * downloads (`cannotDownloadFile`), it is too large to export
 * (`exportSizeLimitExceeded`), or a reason Google may add. Such a file has
 * no content until its version moves, and a refusal of one file never
 * fails the files read with it, on every try. A refusal that names no
 * reason fails the read: it can't be told from a token refused.
 */
const downloadOf = async (
  api: Api,
  id: string,
  how: { export: string } | { media: true }
): Promise<Uint8Array | null> => {
  try {
    // `files.export` takes only `mimeType`
    // (https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export).
    return "export" in how
      ? await api.get(exportRoute, {
          path: { item: id },
          query: { mimeType: how.export },
          as: "bytes",
        })
      : await api.get(fileRoute, {
          path: { item: id },
          query: { ...ofAllDrives, alt: "media" },
          as: "bytes",
        });
  } catch (error) {
    const code = codeOf(error);
    if (
      code === "not_found" ||
      code === "too_large" ||
      (code === "access_denied" &&
        error instanceof ToolError &&
        error.reason !== undefined &&
        !passingRefusals.has(error.reason))
    ) {
      return null;
    }
    throw error;
  }
};

/** The content `bytes` hold, as `how` read them: null for text that isn't UTF-8. */
const contentFrom = (
  found: FoundFile,
  how: { export: string } | { media: true },
  bytes: Uint8Array
): BrainContent["content"] => {
  if ("export" in how && how.export.startsWith("text/")) {
    try {
      return {
        type: "text",
        text: new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: false,
        }).decode(bytes),
      };
    } catch {
      return null;
    }
  }
  return {
    type: "file",
    contentType: "export" in how ? how.export : found.mimeType,
    base64: toBase64(bytes),
  };
};

/** The bytes of JSON `content` takes in a read's answer, with its ID's. */
const sizeOf = (content: BrainContent["content"]): number => {
  if (content === null) {
    return contentOverheadBytes;
  }
  return (
    (content.type === "file"
      ? content.base64.length
      : jsonBytes(content.text)) + contentOverheadBytes
  );
};

/** The file `id`'s state as Drive says it is now, or null where Drive has it no longer. */
const stateOf = async (
  api: Api,
  scope: ContentScope,
  id: string
): Promise<FoundFile | null> => {
  try {
    return await api.get(fileRoute, {
      path: { item: id },
      query: { ...ofAllDrives, fields: scope.fields },
      returns: FileState,
    });
  } catch (error) {
    if (codeOf(error) === "not_found") {
      return null;
    }
    throw error;
  }
};

/**
 * The content of the file `id` the scope holds, or null where none is
 * readable (an ID no path can carry, one Drive no longer has, one the
 * scope doesn't hold, a folder or another of Google's own formats, past
 * `maxFileBytes` as Drive says or as its bytes are, content past a whole
 * read, text that isn't UTF-8, or one whose download Drive refuses for
 * the file itself); "later" where it would take the read past `room`
 * bytes or past `deadline`; "moved" where the file changed or left the
 * scope while its bytes were read; and the requests it took. A refusal of
 * the file's metadata fails the read: the SDK can't tell a 401 (the token
 * revoked) from a 403, and the metadata is the change feed's, which the
 * account reads; a file blocked for download alone is refused at its
 * download.
 */
const contentOf = async (
  api: Api,
  scope: ContentScope,
  id: string,
  { room, deadline }: { room: number; deadline: number }
): Promise<{
  content: BrainContent["content"] | "later" | "moved";
  requests: number;
}> => {
  const named = itemId["~standard"].validate(id);
  if (named instanceof Promise || named.issues !== undefined) {
    return { content: null, requests: 0 };
  }
  const found = await stateOf(api, scope, id);
  if (found === null || !isReadableIn(scope, id, found)) {
    return { content: null, requests: 1 };
  }
  const how = howToRead(found);
  if (how === null) {
    return { content: null, requests: 1 };
  }
  if (
    ("media" in how &&
      base64Length(Number(found.size ?? 0)) + contentOverheadBytes > room) ||
    Date.now() >= deadline
  ) {
    return { content: "later", requests: 1 };
  }
  const bytes = await downloadOf(api, id, how);
  if (bytes === null || bytes.byteLength > maxFileBytes) {
    return { content: null, requests: 2 };
  }
  // Larger than Drive said, or an export, whose size only its bytes tell:
  // past what is left of the read, it is left for a read with room for
  // it, and its bytes are dropped here rather than held to the end of
  // the read. One past a whole read gets none (below).
  const content = contentFrom(found, how, bytes);
  const size = sizeOf(content);
  if (size > room && size <= maxReadBytes) {
    return { content: "later", requests: 2 };
  }
  // Content never runs ahead of the metadata it was let through by: a file
  // that changed, or left the scope, while its bytes came is left for the
  // Brain to ask for again, and its bytes are dropped.
  const now = await stateOf(api, scope, id);
  if (
    now === null ||
    !isReadableIn(scope, id, now) ||
    now.version !== found.version
  ) {
    return { content: "moved", requests: 3 };
  }
  return {
    content: size > maxReadBytes ? null : content,
    requests: 3,
  };
};

/**
 * The content of `ids` the scope holds, one file at a time, in order,
 * while time, requests and room last: a file takes up to three requests.
 * The IDs left out are the Brain's to ask for again.
 */
export const scopeContent = async (
  api: Api,
  scope: ContentScope,
  { ids, deadline }: { ids: readonly string[]; deadline: number }
): Promise<BrainContent[]> => {
  const read: BrainContent[] = [];
  let requests = requestsPerRead;
  let room = maxReadBytes;
  for (const id of ids) {
    // Out of time, of requests for a whole file, or of room for even a
    // file without content: nothing more is asked.
    if (
      Date.now() >= deadline ||
      requests < requestsPerFile ||
      room <= contentOverheadBytes
    ) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- one file after another, within the read's room
    const each = await contentOf(api, scope, id, { room, deadline });
    if (each.content === "later") {
      break;
    }
    requests -= each.requests;
    if (each.content !== "moved") {
      read.push({ id, content: each.content });
      room -= sizeOf(each.content);
    }
  }
  return read;
};
