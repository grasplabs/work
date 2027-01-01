import {
  codeOf,
  contentBytes,
  fileContentBytes,
  isPathSegment,
  maxReadBytes,
  syncPageLimits,
  toBase64,
  v,
} from "@grasp-os/sdk/connector";
import type { Api, BrainContent, Infer } from "@grasp-os/sdk/connector";

import { filesRoute } from "./drive-feed.ts";
import { isLastingRefusal } from "./google.ts";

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

/** The requests a file's content takes: its metadata, its bytes, its metadata again. */
const requestsPerFile = 3;

/**
 * Files read at once: three, as the isolate (128 MB) holds each one's
 * answer, up to the 10 MiB connect's egress reads, beside the content
 * already read and the copies made to measure it. Google's own limit is
 * further off: 325,000 units a minute of one person, a file costing 210
 * (https://developers.google.com/workspace/drive/api/guides/quotas). An
 * export's size is known only from its bytes, so up to three are
 * downloaded where only one of them may fit.
 */
const filesAtOnce = 3;

const googleAppsPrefix = "application/vnd.google-apps.";

const xlsx =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * Google's own formats with content to read, as what each is exported to:
 * documents and presentations as text; spreadsheets as an xlsx workbook,
 * every sheet of it, for core's extractor.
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

/**
 * The files a sync's content read may read: the fields of a file it asks
 * for, and whether Drive's answer is one of them.
 */
export interface ContentScope {
  fields: string;
  holds: (found: FoundFile) => boolean;
}

/**
 * How a file's content is read: the type it is exported to, its own
 * bytes (`media`), or null for none (another of Google's own formats, a
 * folder, or a stored file Drive says is past `maxReadBytes`).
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
  return Number(file.size ?? 0) > maxReadBytes ? null : { media: true };
};

/** Whether `found` is the file `id` the scope holds, as a content read may read it. */
const isReadableIn = (
  scope: ContentScope,
  id: string,
  found: FoundFile
): boolean => found.id === id && scope.holds(found);

/**
 * The bytes of the file `id`, as `how` reads them, or null where there are
 * none to read: gone, past what connect's egress reads of one answer
 * (`too_large`) whatever Drive said of its size, or its download refused
 * for a reason not known to pass (google.ts `isLastingRefusal`): its owner blocked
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
      isLastingRefusal(error)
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
 * `maxReadBytes` as Drive says or as its bytes are, content past a whole
 * read, text that isn't UTF-8, one whose download Drive refuses for the
 * file itself, or one that changed or left the scope while its bytes were
 * read); "later" where it would take the read past the `room` left or past
 * `deadline`; the version of the file it read, wherever Drive still has
 * it in the scope (Drive's `version`, which moves with its content and
 * its sharing alike): of a file that changed while its bytes came, the
 * version it changed to, with none, `moved`, which none readable at a
 * version is never taken for. So the Brain keeps content only for
 * the version its page named, and content never runs ahead of the
 * readers that page gave; and the requests it took. A refusal of
 * the file's metadata fails the read: the SDK can't tell a 401 (the token
 * revoked) from a 403, and the metadata is the change feed's, which the
 * account reads; a file blocked for download alone is refused at its
 * download. What it reads is taken off `room`, from before its download
 * where Drive says its size, so files read at once never pass it together.
 */
const contentOf = async (
  api: Api,
  scope: ContentScope,
  id: string,
  { room, deadline }: { room: { left: number }; deadline: number }
): Promise<{
  content: BrainContent["content"] | "later";
  version?: string;
  moved?: true;
  requests: number;
}> => {
  if (!isPathSegment(id)) {
    return { content: null, requests: 0 };
  }
  const found = await stateOf(api, scope, id);
  if (found === null || !isReadableIn(scope, id, found)) {
    return { content: null, requests: 1 };
  }
  const { version } = found;
  const how = howToRead(found);
  if (how === null) {
    return { content: null, version, requests: 1 };
  }
  const held = "media" in how ? fileContentBytes(Number(found.size ?? 0)) : 0;
  if (held > room.left || Date.now() >= deadline) {
    return { content: "later", requests: 1 };
  }
  room.left -= held;
  const bytes = await downloadOf(api, id, how);
  room.left += held;
  if (bytes === null || bytes.byteLength > maxReadBytes) {
    return { content: null, version, requests: 2 };
  }
  const content = contentFrom(found, how, bytes);
  if (content === null) {
    return { content: null, version, requests: 2 };
  }
  // Larger than Drive said, or an export, whose size only its bytes tell:
  // past what is left of the read, it is left for a read with room for
  // it, and its bytes are dropped here rather than held to the end of
  // the read. One past a whole read gets none (below).
  const size = contentBytes(content);
  const fits = size <= syncPageLimits.contentBytes;
  if (fits && size > room.left) {
    return { content: "later", requests: 2 };
  }
  const taken = fits ? size : 0;
  room.left -= taken;
  // Content never runs ahead of the metadata it was let through by: a file
  // that changed, or left the scope, while its bytes came gives none, and
  // its bytes are dropped.
  const now = await stateOf(api, scope, id);
  const gone = now === null || !isReadableIn(scope, id, now);
  if (gone || now.version !== version) {
    room.left += taken;
    return {
      content: null,
      requests: 3,
      ...(gone ? {} : { version: now.version, moved: true }),
    };
  }
  return { content: fits ? content : null, version, requests: 3 };
};

/**
 * The content of `ids` the scope holds, a few files at a time
 * (`filesAtOnce`), taken and answered in order, while time, requests and
 * room last: a file takes up to three requests. The IDs left out are the
 * Brain's to ask for again. A file that fails fails the read, once those
 * under way have ended.
 */
export const scopeContent = async (
  api: Api,
  scope: ContentScope,
  {
    ids,
    deadline,
    requestsUsed = 0,
  }: {
    ids: readonly string[];
    deadline: number;
    /** A shared drive checks membership before reading its files. */
    requestsUsed?: number;
  }
): Promise<BrainContent[]> => {
  const read = new Map<string, BrainContent>();
  const room = { left: syncPageLimits.contentBytes };
  let requests = syncPageLimits.requests - requestsUsed;
  let ended = false;
  // One iterator shared by every reader: each takes the next file.
  const files = ids.values();
  const readFiles = async (): Promise<void> => {
    // Out of time, of requests for a whole file, or of room for even a
    // file without content: nothing more is asked.
    while (
      !ended &&
      Date.now() < deadline &&
      requests >= requestsPerFile &&
      room.left >= contentBytes(null)
    ) {
      const next = files.next();
      if (next.done === true) {
        return;
      }
      const id = next.value;
      requests -= requestsPerFile;
      // oxlint-disable-next-line no-await-in-loop -- each reader reads one file at a time
      const each = await contentOf(api, scope, id, { room, deadline });
      requests += requestsPerFile - each.requests;
      const none = each.content === null ? contentBytes(null) : 0;
      if (each.content === "later" || room.left < none) {
        ended = true;
        return;
      }
      room.left -= none;
      read.set(id, {
        id,
        content: each.content,
        ...(each.version === undefined ? {} : { version: each.version }),
        ...(each.moved === true ? { moved: each.moved } : {}),
      });
    }
  };
  const readers = await Promise.allSettled(
    Array.from({ length: filesAtOnce }, async () => {
      try {
        await readFiles();
      } catch (error) {
        ended = true;
        throw error;
      }
    })
  );
  for (const reader of readers) {
    if (reader.status === "rejected") {
      throw reader.reason;
    }
  }
  return ids.flatMap((id) => read.get(id) ?? []);
};
