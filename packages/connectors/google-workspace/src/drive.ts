import {
  checkReadable,
  contentAs,
  page,
  tool,
  ToolError,
  v,
} from "@grasp-os/sdk/connector";
import type { Api, ConnectorTool, Infer } from "@grasp-os/sdk/connector";

import { apisHost, googleScope, nextOf } from "./google.ts";

// Drive, one shared drive per call. Google's Drive API has no path per
// drive: a file is `/drive/v3/files/{id}` whichever drive holds it, so
// the egress can't bind a request to the drive, and this code holds each
// call to it:
//
// - A list asks for the drive's corpus in the query
//   (`corpora=drive&driveId=...`), which Google holds it to, whatever its
//   `q` says. Only items Google says are in that drive (`driveId`) are
//   passed on.
// - A file read addresses the file by its ID alone. The tool reads the
//   file's metadata first (`fileIn`) and goes no further unless it is in
//   the bound drive and not trashed.
//
// Content: Google serves a stored file's bytes from www.googleapis.com
// itself (`alt=media`, no redirect, so the egress follows none). Google's
// own documents, spreadsheets and presentations have no bytes of their
// own; they are exported as text (`/export`), in one request, too.
//
// A person's My Drive isn't a shared drive and has no drive ID to hold a
// call to, or to check a file against: the shared drive's tools leave it
// out. An organization's files live in shared drives, so they reach
// `company`. Scoping is per drive, not per folder. Which shared drives
// there are, `drive.drives.list` says: those the signed-in account is a
// member of, by ID and name, so a drive can be asked for by its ID.
//
// The person's own Drive has two tools, neither held there by a path
// (Drive has no `/me/drive` path, and `/drive/v3/files/{id}` reaches any
// file the account may read), so each handler holds it:
//
// - `drive.files.root.list` lists the account's own corpus, as Drive
//   names it (`corpora=user`, "files owned by or shared to the user"):
//   the files in their My Drive and those shared with them, never a
//   shared drive's, which the query doesn't ask for and the handler
//   leaves out where Drive names one (`driveId`). It reads no content.
// - `drive.changes.list` reads the change feed, which carries the Brain's
//   sync of the files they own (own-drive-items.ts). Drive's change feed
//   without a `driveId` is the signed-in account's own, but it names every
//   file the account can open, its own, those shared with it and, asked,
//   shared drives'. So its handler passes on a change only where Drive
//   gives its file and says the account owns it (`ownedByMe`), in My Drive
//   (no `driveId`: `isOwnFile`). A change Drive gives without its file
//   (deleted for good, or out of the account's reach) is left out: Drive
//   doesn't say whose it was.
//
// Naming. Drive lists a shared drive's files and the account's own on one
// route (`GET /drive/v3/files`), and a tool is named from the route it
// declares first, so two tools can't both be named from that one. The
// own listing is named from the My Drive root (`/drive/v3/files/root`,
// Google's alias for the signed-in account's own top folder, as `primary`
// is for its calendar and `me` for its mailbox), which it declares first
// and never sends: the listing itself asks for the whole corpus.

const files = `${apisHost}/drive/v3/files`;

/** A file's metadata: its drive is checked from what it answers. */
const file = `${files}/{fileId}`;

/** A Google document, spreadsheet or presentation, as text. */
const fileExport = `${file}/export`;

/** Google's own formats, as the text each is exported to. */
const exportAs: Readonly<Record<string, string>> = {
  "application/vnd.google-apps.document": "text/plain",
  "application/vnd.google-apps.spreadsheet": "text/csv",
  "application/vnd.google-apps.presentation": "text/plain",
};

/** The route of a file's metadata, which a tool reads to check its drive. */
export const fileRoute = `GET ${file}` as const;

/** A shared drive's ID, as Drive's `driveId` names it. */
export const driveIdArg = v.string().min(1).max(256);

/** Drive's change feed of the signed-in account's own corpus. */
const changes = `${apisHost}/drive/v3/changes`;

/**
 * The signed-in account's My Drive root, by Google's alias: the route the
 * listing of the person's own Drive is named from (above).
 */
const ownRoot = `${files}/root`;

/** The shared drives the signed-in account is a member of. */
const drives = `${apisHost}/drive/v3/drives`;

/** A file's fields as Drive gives them, narrowed to `fileFields`. */
const driveFileFields = {
  id: v.string(),
  name: v.string(),
  mimeType: v.string(),
  /** In bytes, as a string (an int64); none for Google's own formats. */
  size: v.string().optional(),
  modifiedTime: v.string().optional(),
  webViewLink: v.string().optional(),
  parents: v.array(v.string()).optional(),
  driveId: v.string().optional(),
  trashed: v.boolean().optional(),
};

/** A file as Drive gives it, narrowed to `fileFields`. */
const driveFile = v.object(driveFileFields);
type DriveFile = Infer<typeof driveFile>;

const fileFields =
  "id,name,mimeType,size,modifiedTime,webViewLink,parents,driveId,trashed";

/**
 * The file `fileId`'s metadata, only when Google says it is in `driveId`,
 * is the file asked for and isn't trashed: anything else is refused as not
 * found, before anything of its content is asked for.
 */
export const fileIn = async (
  api: Api,
  driveId: string,
  fileId: string
): Promise<DriveFile> => {
  const found = await api.get(file, {
    path: { fileId },
    query: { supportsAllDrives: true, fields: fileFields },
    returns: driveFile,
  });
  if (
    found.driveId !== driveId ||
    found.id !== fileId ||
    found.trashed === true
  ) {
    throw new ToolError("This drive has no such file", { code: "not_found" });
  }
  return found;
};

/** A file's fields as `driveFile`, and whether the account owns it. */
const ownFileFields = {
  ...driveFileFields,
  ownedByMe: v.boolean().optional(),
};

/** A change of the person's own Drive, as the tool passes it on: with its file. */
const ownChange = v.object({
  fileId: v.string(),
  removed: v.boolean().optional(),
  time: v.string(),
  file: v.object(ownFileFields),
});

/**
 * Whether a file is one of the signed-in account's own in My Drive, as
 * Drive says: owned by it, and in no shared drive.
 */
const isOwnFile = ({
  ownedByMe,
  driveId,
}: {
  ownedByMe?: boolean | null | undefined;
  driveId?: string | null | undefined;
}): boolean => ownedByMe === true && (driveId ?? null) === null;

/** A page of Drive's change feed, as far as the tool reads it. */
const changePage = v.object({
  changes: v
    .array(
      v.object({
        fileId: v.string().optional(),
        removed: v.boolean().optional(),
        time: v.string(),
        file: v.object(ownFileFields).optional(),
      })
    )
    .optional(),
  nextPageToken: v.string().optional(),
});

const filePage = v.object({
  files: v.array(driveFile).optional(),
  nextPageToken: v.string().optional(),
});

/** A file of the person's own Drive: theirs, or shared with them. */
const ownFile = v.object(ownFileFields);

const ownFilePage = v.object({
  files: v.array(ownFile).optional(),
  nextPageToken: v.string().optional(),
});

/** A shared drive, as far as the tool passes it on. */
const sharedDrive = v.object({ id: v.string(), name: v.string() });

const drivePage = v.object({
  drives: v.array(sharedDrive).optional(),
  nextPageToken: v.string().optional(),
});

/** What a list asks of Drive: its search query, never the bin's items. */
const untrashed = (q: string | undefined): string =>
  q === undefined ? "trashed = false" : `(${q}) and trashed = false`;

/**
 * What a file's content is read as: its own bytes (`null`), or the text
 * Google exports it to; `undefined` for a folder, a form, a shortcut or
 * anything else of Google's own with nothing to read.
 */
const contentOf = (mimeType: string): string | null | undefined => {
  if (Object.hasOwn(exportAs, mimeType)) {
    return exportAs[mimeType];
  }
  return mimeType.startsWith("application/vnd.google-apps.") ? undefined : null;
};

const readAs = v.enum(["text", "base64"]);

export const driveTools: Readonly<Record<string, ConnectorTool>> = {
  "drive.files.list": tool({
    description:
      "Lists the files and folders of a shared drive that match q, Drive's search query: \"'<folder ID>' in parents\" for a folder's (the drive's own ID for its top folder), \"fullText contains 'invoice'\" to search by name and content, most relevant first. Trashed items are left out.",
    args: {
      driveId: driveIdArg,
      q: v.string().min(1).max(2048).optional(),
      orderBy: v.string().min(1).max(256).optional(),
      pageSize: v.number().integer().min(1).max(100).optional(),
      pageToken: v.string().min(1).max(4096).optional(),
    },
    returns: page(driveFile),
    readOnly: true,
    reach: "company",
    resource: "driveId",
    scopes: [googleScope("drive.readonly")],
    routes: [`GET ${files}`],
    handler: async ({ driveId, q, orderBy, pageSize, pageToken }, api) => {
      const answered = await api.get(files, {
        query: {
          corpora: "drive",
          driveId,
          includeItemsFromAllDrives: true,
          supportsAllDrives: true,
          q: untrashed(q),
          orderBy,
          pageSize: pageSize ?? 50,
          pageToken,
          fields: `nextPageToken,files(${fileFields})`,
        },
        returns: filePage,
      });
      return {
        items: (answered.files ?? []).filter(
          (each) => each.driveId === driveId && each.trashed !== true
        ),
        next: nextOf(answered.nextPageToken),
      };
    },
  }),
  "drive.files.root.list": tool({
    description:
      "Lists the files and folders of the person's own Drive, those in their My Drive and those shared with them, that match q, Drive's search query: \"name contains 'budget'\" to search by name, \"'<folder ID>' in parents\" for a folder's ('root' for the top of their My Drive), \"fullText contains 'invoice'\" to search by name and content, \"'me' in owners\" for the ones they own, \"sharedWithMe\" for the ones shared with them. orderBy \"modifiedTime desc\" lists the most recently changed first (Drive sorts no fullText search). Shared drives' files and trashed items are left out.",
    args: {
      q: v.string().min(1).max(2048).optional(),
      orderBy: v.string().min(1).max(256).optional(),
      pageSize: v.number().integer().min(1).max(100).optional(),
      pageToken: v.string().min(1).max(4096).optional(),
    },
    returns: page(ownFile),
    readOnly: true,
    // The person's own corpus alone, held there by the query and the
    // handler, not by its path (above).
    reach: "own",
    scopes: [googleScope("drive.readonly")],
    // Named from the root, which it never sends (above).
    routes: [`GET ${ownRoot}`, `GET ${files}`],
    handler: async ({ q, orderBy, pageSize, pageToken }, api) => {
      const answered = await api.get(files, {
        query: {
          corpora: "user",
          q: untrashed(q),
          orderBy,
          pageSize: pageSize ?? 50,
          pageToken,
          fields: `nextPageToken,files(${fileFields},ownedByMe)`,
        },
        returns: ownFilePage,
      });
      return {
        items: (answered.files ?? []).filter(
          (each) => (each.driveId ?? null) === null && each.trashed !== true
        ),
        next: nextOf(answered.nextPageToken),
      };
    },
  }),
  "drive.drives.list": tool({
    description:
      "Lists the shared drives the person is a member of, each with its ID and name: the driveId drive.files.list and drive.files.get take.",
    args: {
      pageSize: v.number().integer().min(1).max(100).optional(),
      pageToken: v.string().min(1).max(4096).optional(),
    },
    returns: page(sharedDrive),
    readOnly: true,
    reach: "company",
    scopes: [googleScope("drive.readonly")],
    routes: [`GET ${drives}`],
    handler: async ({ pageSize, pageToken }, api) => {
      const answered = await api.get(drives, {
        query: {
          pageSize: pageSize ?? 50,
          pageToken,
          fields: "nextPageToken,drives(id,name)",
        },
        returns: drivePage,
      });
      return {
        items: answered.drives ?? [],
        next: nextOf(answered.nextPageToken),
      };
    },
  }),
  "drive.files.get": tool({
    description:
      "Reads a file of a shared drive: as text, or as base64 to extract its content (a PDF, say). Google Docs and Slides come as plain text, Sheets as CSV (the first sheet). Up to 4 MiB.",
    args: {
      driveId: driveIdArg,
      fileId: v.string().min(1).max(1024).segment(),
      as: readAs.optional(),
    },
    returns: v.object({
      id: v.string(),
      name: v.string(),
      mimeType: v.string(),
      /** The content's type: the file's own, or what it was exported to. */
      contentType: v.string(),
      /** The content's size in bytes, as Drive gives a size: a string. */
      size: v.string(),
      encoding: readAs,
      content: v.string(),
    }),
    readOnly: true,
    // A workflow action may keep it as a file of its run (GRA-886).
    answersFile: true,
    reach: "company",
    resource: "driveId",
    scopes: [googleScope("drive.readonly")],
    // A file has no drive in its path: the handler checks its metadata
    // before its content.
    routes: [`GET ${file}`, `GET ${fileExport}`],
    handler: async ({ driveId, fileId, as = "text" }, api) => {
      const found = await fileIn(api, driveId, fileId);
      const exportType = contentOf(found.mimeType);
      if (exportType === undefined) {
        throw new ToolError("This isn't a file with content to read", {
          code: "not_a_file",
        });
      }
      checkReadable(Number(found.size ?? 0));
      const bytes =
        exportType === null
          ? await api.get(file, {
              path: { fileId },
              query: { alt: "media", supportsAllDrives: true },
              as: "bytes",
            })
          : await api.get(fileExport, {
              path: { fileId },
              query: { mimeType: exportType },
              as: "bytes",
            });
      return {
        id: found.id,
        name: found.name,
        mimeType: found.mimeType,
        contentType: exportType ?? found.mimeType,
        size: String(bytes.byteLength),
        ...contentAs(bytes, as),
      };
    },
  }),
  "drive.changes.list": tool({
    description:
      "Lists what changed in the files the person owns in their own My Drive since pageToken, a position in Drive's change feed, oldest first: each change's file as it is now (trashed: true once it is in the bin). Changes of files shared with them, of shared drives, and those Drive gives without their file are left out.",
    args: {
      pageToken: v.string().min(1).max(4096),
      pageSize: v.number().integer().min(1).max(100).optional(),
    },
    returns: page(ownChange),
    readOnly: true,
    // The person's own files alone, held there by the handler, not by its
    // path (above).
    reach: "own",
    scopes: [googleScope("drive.readonly")],
    routes: [`GET ${changes}`],
    handler: async ({ pageToken, pageSize }, api) => {
      const answered = await api.get(changes, {
        query: {
          pageToken,
          pageSize: pageSize ?? 50,
          fields: `nextPageToken,changes(fileId,removed,time,file(${fileFields},ownedByMe))`,
        },
        returns: changePage,
      });
      return {
        items: (answered.changes ?? []).flatMap(
          ({ fileId, removed, time, file: changed }) =>
            changed === undefined ||
            fileId === undefined ||
            changed.id !== fileId ||
            !isOwnFile(changed)
              ? []
              : [{ fileId, removed, time, file: changed }]
        ),
        next: nextOf(answered.nextPageToken),
      };
    },
  }),
};
