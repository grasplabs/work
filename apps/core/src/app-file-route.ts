import type { FilesOperation } from "@grasp-os/runtime/app";
import { declaredBinding, schemaHash } from "@grasp-os/runtime/host";
import {
  appFilesPath,
  downloadNameOf,
  fileChunkHashHeader,
  fileSavePart,
  fileLimits,
  isPreviewable,
  TextCheck,
  typeOfBytes,
} from "@grasp-os/shared/app-file-limits";
import type { FileType } from "@grasp-os/shared/app-file-limits";
import {
  deleteFileSchema,
  fileErrors,
  fileIdSchema,
  fileResourceSchema,
} from "@grasp-os/shared/app-files";
import type { UploadState } from "@grasp-os/shared/app-files";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { appErrors } from "@grasp-os/shared/apps";
import { actorOf, auditEventSchema } from "@grasp-os/shared/audit";
import { sha256Hex, toHex } from "@grasp-os/shared/encoding";
import {
  authErrors,
  internalErrors,
  isExpectedError,
  requestErrors,
} from "@grasp-os/shared/errors";
import { readAtMost } from "@grasp-os/shared/http";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { not } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { decidedFunctionRoles, functionRoleReads } from "./app-access.ts";
import type { FrameCaller } from "./app-hosts.ts";
import { loadRelease } from "./app-releases.ts";
import type { Release } from "./app-releases.ts";
import { usableApp } from "./apps.ts";
import {
  auditedBatch,
  outboxedEventWhere,
  storedEvent,
  uuidFromHash,
} from "./audit-outbox.ts";
import { storeFiles } from "./data-stores.ts";
import { errorResponse } from "./errors.ts";
import type {
  ChunkRecord,
  FileContent,
  FileReader,
  Publishable,
} from "./file-host.ts";
import { withDelivery } from "./page-delivery.ts";
import {
  releaseRevocationRead,
  requireInForce,
  requireInForceIn,
} from "./release-in-force.ts";
import { routeMember } from "./staff-audit.ts";

// Core's file channel (spec 10.7.5): how a running App's page moves the
// bytes of its App's files, which never travel in a JSON call, at its
// App's own address (app-hosts.ts). `<appFilesPath>/<alias>/…`, `<alias>`
// the files binding the App declares:
//
// - `POST   uploads`                       starts an upload (name, type, size, hash)
// - `GET    uploads/<file>`                where it is, to resume it
// - `PUT    uploads/<file>/chunks/<index>` one chunk of its bytes
// - `POST   uploads/<file>/finish`         checks and publishes it
// - `DELETE uploads/<file>`                cancels it
// - `GET    files/<file>`                  what a file is
// - `GET    files/<file>/save?…`           its bytes, as an attachment, through
//                                          the link core signed for Grasp's page
// - `GET    files/<file>/preview`          a previewable image's bytes
// - `POST   files/<file>/delete`           deletes it
//
// The store's file host decides what each may do to which file
// (file-host.ts, with its threat model); this route decides who is asking
// and through what. Threat model, and how each is closed:
//
// - Another site or App acts in the person's name: the App's address
//   takes only its own documents' requests (`Sec-Fetch-Site:
//   same-origin`), with its own cookie, and every request needs the mark
//   of a release's build the frame's document runs in a header, whatever
//   the App's data (no form or link sends one).
// - Someone without a role in the App, or who lost it, or a revoked
//   release: the address's cookie's session is read on every request
//   (app-hosts.ts), the role checked, the release of the App's current
//   version checked not revoked, and the request runs inside
//   `withDelivery`, which checks the marked build still gets the App's
//   data before and after. A download decides
//   again, before every chunk, whether the reader may read the file now
//   (their roles, the records holding it, its tombstone) and the build
//   still gets the App's data, and ends after `fileLimits.downloadMs`, so a revocation, a
//   lost role, a detachment or a deletion fences the bytes still to come.
// - A page does what its App didn't declare: each request needs its
//   binding's operation (`upload`, `read` or `delete`) in the sealed
//   release's `binding.files` declaration, never in what the request says.
// - A flood: each request but a chunk counts against the person's
//   requests of the App's pages (`AppHost.admitRequest`); each chunk
//   against a chunk budget of its own (`AppHost.admitChunk`), charged before it is
//   read or anything is looked up, a refused or repeated one too. What is
//   kept is bounded by the store's quotas (file-host.ts, `begin`).
// - A chunk larger than it says, or other bytes than it says: the body is
//   read no further than its chunk's size, which must be exact, and
//   checked against its hash before it is kept. The whole file is checked
//   against its declared hash, size and type before it is published.
// - A file runs on the product's origin, or once saved: bytes are only
//   ever sent as an attachment, with the type the host checked them to be
//   (never one a browser runs), `nosniff` and a sandboxing policy
//   (security-headers.ts), never cached, and saved under a name ending in
//   that type's extension, with no invisible formatting (`downloadNameOf`).
// - Nobody can tell who read someone else's file: a download, or a
//   preview, by anyone but its uploader is audited, each as what it was,
//   once a day per person and file.
// - A file saved without the person asking, or with other bytes or
//   another name than core's: the App's frame can't download at all (its
//   sandbox has no `allow-downloads`). Grasp's page saves, on the person's
//   click in the frame, asking core over its own connection
//   (pages-rpc.ts `saveFile`), which checks the person may read the file
//   now, from the build the page opened (`requireSaveable`), and signs a
//   link to it for 30 s (app-hosts.ts `saveAddressOf`), bound to the
//   App's published host, the person, the build, the binding and the
//   file. The page's own hidden frame follows it; core answers it only
//   to a frame's navigation from another origin, with the address's
//   cookie of a session of that same person signed in now, with the file
//   as an attachment under core's name (app-hosts.ts `saveResponse`), and
//   reads the file again as any download does.

/** A file channel request, as its path names it. */
type FileRequest =
  | { readonly kind: "begin" }
  | { readonly kind: "status" | "cancel" | "finish"; readonly file: string }
  | { readonly kind: "chunk"; readonly file: string; readonly index: number }
  | {
      readonly kind: "describe" | "save" | "preview" | "delete";
      readonly file: string;
    };

/** Where a request is, as the path names it. */
interface FileRoute {
  readonly alias: string;
  readonly request: FileRequest;
}

const segment = /^[A-Za-z0-9_-]{1,64}$/u;
const chunkIndex = /^(?:0|[1-9][0-9]{0,5})$/u;

/** What `method` asks of the upload path after `uploads`. */
const uploadRequestOf = (
  method: string,
  file: string | undefined,
  part: string | undefined,
  index: string | undefined
): FileRequest | undefined => {
  const route = `${method} ${file === undefined ? "" : "file"}${part === undefined ? "" : `/${part}`}${index === undefined ? "" : "/index"}`;
  switch (route) {
    case "POST ": {
      return { kind: "begin" };
    }
    case "GET file": {
      return file === undefined ? undefined : { kind: "status", file };
    }
    case "DELETE file": {
      return file === undefined ? undefined : { kind: "cancel", file };
    }
    case "POST file/finish": {
      return file === undefined ? undefined : { kind: "finish", file };
    }
    case "PUT file/chunks/index": {
      return file === undefined ||
        index === undefined ||
        !chunkIndex.test(index)
        ? undefined
        : { kind: "chunk", file, index: Number(index) };
    }
    default: {
      return undefined;
    }
  }
};

/** What `method` asks of the path of file `file` (`part` after it). */
const fileRequestOf = (
  method: string,
  file: string,
  part: string | undefined
): FileRequest | undefined => {
  switch (`${method} ${part ?? ""}`) {
    case "GET ": {
      return { kind: "describe", file };
    }
    case `GET ${fileSavePart}`: {
      return { kind: "save", file };
    }
    case "GET preview": {
      return { kind: "preview", file };
    }
    case "POST delete": {
      return { kind: "delete", file };
    }
    default: {
      return undefined;
    }
  }
};

/**
 * The file channel request `url` names with `method`; undefined when
 * it names none, or isn't under `appFilesPath`.
 */
const fileRouteOf = (url: URL, method: string): FileRoute | undefined => {
  if (!url.pathname.startsWith(`${appFilesPath}/`)) {
    return undefined;
  }
  const [alias = "", kind, file, part, index, ...more] = url.pathname
    .slice(appFilesPath.length + 1)
    .split("/");
  let request: FileRequest | undefined;
  if (more.length === 0 && kind === "uploads") {
    request = uploadRequestOf(method, file, part, index);
  } else if (
    more.length === 0 &&
    kind === "files" &&
    file !== undefined &&
    index === undefined
  ) {
    request = fileRequestOf(method, file, part);
  }
  const named =
    segment.test(alias) &&
    (request === undefined ||
      !("file" in request) ||
      segment.test(request.file));
  return request !== undefined && named ? { alias, request } : undefined;
};

/** The operation a request needs its binding to declare. */
const operationOf = (request: FileRequest): FilesOperation => {
  if (
    request.kind === "describe" ||
    request.kind === "save" ||
    request.kind === "preview"
  ) {
    return "read";
  }
  return request.kind === "delete" ? "delete" : "upload";
};

/** The HTTP status of each refusal that isn't a plain 403. */
const statuses: Readonly<Record<string, number>> = {
  "page.rate_limited": 429,
  // A chunk write too slow to settle: lost, for the page to send again.
  "internal.unexpected": 503,
  "auth.unauthenticated": 401,
  "auth.principal_changed": 401,
  "app.not_found": 404,
  "file.not_found": 404,
  "file.upload_expired": 410,
  "file.too_large": 413,
  "file.invalid": 422,
  "file.type_unsupported": 422,
  "file.content_mismatch": 422,
  "request.too_large": 413,
  // A body that took too long to arrive (`readAtMost`): lost, for the
  // page to send again.
  "request.timeout": 408,
  "file.referenced": 409,
  "file.cancelled": 409,
  "file.incomplete": 409,
  "file.uploads_open": 409,
  "submission.key_conflict": 409,
};

/** The status a refusal answers with. */
const statusOf = (code: string): number =>
  Object.hasOwn(statuses, code) ? (statuses[code] ?? 403) : 403;

/** The longest JSON body the channel reads: a start's or a deletion's. */
const jsonMaxBytes = 4096;

/** A request's body, as the byte stream workerd gives it. */
const bodyOf = (request: Request): ReadableStream<Uint8Array> | null =>
  request.body;

/** A JSON request body, read no further than `jsonMaxBytes`. */
const jsonBody = async (request: Request): Promise<unknown> => {
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim() !==
    "application/json"
  ) {
    throw fileErrors.create("file.invalid");
  }
  const stream = bodyOf(request);
  const bytes =
    stream === null ? undefined : await readAtMost(stream, jsonMaxBytes);
  if (bytes === undefined) {
    throw requestErrors.create("request.too_large");
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw fileErrors.create("file.invalid");
  }
};

/** The SHA-256 of `bytes`, as lower-case hex. */
const sha256Of = async (bytes: Uint8Array): Promise<string> =>
  toHex(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)))
  );

/**
 * Whether the chunks of an upload are, together, the file it declared:
 * its size and hash, and bytes of its type (text all UTF-8, no NUL).
 * Read one chunk at a time, in order.
 */
const verifyUpload = async (
  env: Env,
  upload: Publishable
): Promise<boolean> => {
  const digest = new crypto.DigestStream("SHA-256");
  const writer = digest.getWriter();
  const text = new TextCheck();
  const isText =
    upload.mimeType === "text/plain" || upload.mimeType === "text/csv";
  let size = 0;
  for (const [index, chunk] of upload.chunks.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- the file's bytes, in order
    const object = await env.FILES.get(chunk.key);
    // oxlint-disable-next-line no-await-in-loop -- the file's bytes, in order
    const bytes = object === null ? null : await object.bytes();
    size += bytes?.byteLength ?? 0;
    const fits =
      bytes !== null &&
      // The object is the one recorded, as recorded.
      // oxlint-disable-next-line no-await-in-loop -- the file's bytes, in order
      (await sha256Of(bytes)) === chunk.sha256 &&
      size <= upload.size &&
      (index > 0 || typeOfBytes(bytes, upload.mimeType) !== undefined) &&
      (!isText || text.add(bytes));
    if (!fits) {
      // Closed, not aborted: an aborted digest's promise would reject
      // with nobody waiting for it.
      // oxlint-disable-next-line no-await-in-loop -- once, then out
      await writer.close();
      // oxlint-disable-next-line no-await-in-loop -- once, then out
      await digest.digest;
      return false;
    }
    // oxlint-disable-next-line no-await-in-loop -- the file's bytes, in order
    await writer.write(bytes);
  }
  await writer.close();
  const hash = toHex(new Uint8Array(await digest.digest));
  return (
    size === upload.size && hash === upload.sha256 && (!isText || text.end())
  );
};

const isUploadState = (
  value: Publishable | UploadState
): value is UploadState => "state" in value;

/** What RFC 8187's attr-char leaves out and `encodeURIComponent` doesn't. */
const notAttrChar = /['()*]/gu;

/**
 * `Content-Disposition` for a file of `type` stored as `name`: an
 * attachment, saved under `downloadNameOf` it (its type's extension, no
 * invisible formatting), ASCII first and the name in full after.
 */
const contentDisposition = (name: string, type: FileType): string => {
  const saved = downloadNameOf(name, type);
  const fallback = saved.replaceAll(/[^\u0020-\u007E]|["\\]/gu, "_");
  const encoded = encodeURIComponent(saved).replaceAll(
    notAttrChar,
    (character) =>
      `%${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
};

/** The `Content-Type` a file of `type` is sent with. */
const contentTypeOf = (type: FileType): string =>
  type.startsWith("text/") ? `${type}; charset=utf-8` : type;

/**
 * The release of the App's current version, for a person with a role in
 * it, not revoked, declaring `alias` as files with `operation`; and
 * its store. Refused otherwise, as each check says.
 */
const filesAccess = async (
  env: Env,
  person: Identity,
  app: AppId,
  alias: string,
  operation: FilesOperation
) => {
  const found = await usableApp(env, person, app);
  if (found.currentVersion === null) {
    throw versionErrors.create("version.not_sealed");
  }
  const release: Release = await loadRelease(
    env,
    found.id,
    found.currentVersion
  );
  await requireInForce(env, found.id, found.currentVersion);
  const declared = declaredBinding(release.app, alias, "files");
  if (declared === undefined || !declared.operations.includes(operation)) {
    throw fileErrors.create("file.operation_denied");
  }
  if (release.store === null) {
    throw fileErrors.create("file.unavailable");
  }
  const { storeId, stub } = await storeFiles(env, release.store.storeId);
  return { release, version: found.currentVersion, storeId, stub };
};

/**
 * Who reads in App `app`, `person` as `read` says they are now, pinned
 * to its release `release` of version `version`: their roles now, its
 * schema. Asked again for each chunk of a download: refused once the
 * session ended or is someone else's, or another release is current, or
 * this one was revoked. The schema's hash is the pinned release's, so it
 * is hashed once.
 */
const readerOf = (
  env: Env,
  read: () => Promise<Identity | undefined>,
  person: Identity,
  app: AppId,
  release: Release,
  version: number
): (() => Promise<FileReader>) => {
  let hashed: Promise<string> | undefined;
  return async (): Promise<FileReader> => {
    // The session, as it is now: a sign-out or a revoked session ends
    // a download between chunks.
    const now = await read();
    if (now?.userId !== person.userId) {
      throw authErrors.create("auth.unauthenticated");
    }
    const db = drizzle(env.DB);
    const [standing, ...rows] = await db.batch([
      releaseRevocationRead(db, app, version),
      ...functionRoleReads(env, db, now.userId, app),
    ]);
    const roles = await decidedFunctionRoles(env, now, app, rows);
    // Pinned to the release it began on: another one current, or this
    // one out of force, delivers no more of it.
    if (rows[0][0]?.currentVersion !== version) {
      throw versionErrors.create("version.mismatch");
    }
    requireInForceIn(standing);
    return {
      principal: now.userId,
      roles,
      schemaHash: await (hashed ??= schemaHash(release.app.schema)),
    };
  };
};

/**
 * Refuses, as a download of it would be, unless `person` may read file
 * `file` of App `app`'s files binding `resource`, its alias, now: what Grasp's page
 * asks before it saves one (pages-rpc.ts `saveFile`). Names held to what
 * core names them by, so neither carries a path into the link.
 */
export const requireSaveable = async (
  env: Env,
  person: Identity,
  app: AppId,
  named: { resource: unknown; file: unknown }
): Promise<{ resource: string; file: string }> => {
  const alias = fileErrors.parse(
    "file.invalid",
    fileResourceSchema,
    named.resource
  );
  const file = fileErrors.parse("file.invalid", fileIdSchema, named.file);
  const { release, version, storeId, stub } = await filesAccess(
    env,
    person,
    app,
    alias,
    "read"
  );
  const reader = readerOf(
    env,
    async () => await Promise.resolve(person),
    person,
    app,
    release,
    version
  );
  await stub.fileContent(storeId, await reader(), alias, file);
  return { resource: alias, file };
};

/**
 * The file `url` saves (`GET …/files/<file>/save`), if it names one:
 * what an App's address follows a signed link to (app-hosts.ts).
 */
export const savedFileOf = (
  url: URL,
  method: string
): { resource: string; file: string } | undefined => {
  const route = fileRouteOf(url, method);
  return route?.request.kind === "save"
    ? { resource: route.alias, file: route.request.file }
    : undefined;
};

/** Whether `url` sends a chunk of an upload, which counts on its own (app-hosts.ts). */
export const isFileChunk = (url: URL, method: string): boolean =>
  fileRouteOf(url, method)?.request.kind === "chunk";

/** What every request of the channel works with, once admitted. */
interface Channel {
  readonly env: Env;
  readonly request: Request;
  readonly storeId: Awaited<ReturnType<typeof storeFiles>>["storeId"];
  readonly stub: Awaited<ReturnType<typeof storeFiles>>["stub"];
  readonly principal: string;
  /** Whether who reads is one of Grasp's staff, as the audit log names them. */
  readonly staff: boolean;
  readonly alias: string;
  /** Runs `work` while the frame's build gets the App's data, before and after. */
  readonly within: <Answer>(work: () => Promise<Answer>) => Promise<Answer>;
  /**
   * Who reads, as the App's functions do: their roles now, its schema.
   * Asked again for each chunk of a download: refused once the session
   * ended or is someone else's, or the App's current release is no
   * longer the one the request began on, or it was revoked.
   */
  readonly reader: () => Promise<FileReader>;
  /**
   * Whether the request follows an address core signed for Grasp's page
   * to save a file from (app-hosts.ts `saveResponse`): the one way to a
   * file's bytes past a preview's; never the App's frame's own request.
   */
  readonly saving: boolean;
}

/**
 * The key the store recorded for chunk `index` of `file` (null for none),
 * or undefined when that can't be known now either.
 */
const recordedKey = async (
  stub: Channel["stub"],
  storeId: Channel["storeId"],
  principal: string,
  file: string,
  index: number
): Promise<string | null | undefined> => {
  try {
    return await stub.chunkKey(storeId, principal, file, index);
  } catch (error) {
    log.warn("app_file.chunk_unknown", errorFields(error));
    return undefined;
  }
};

/**
 * Keeps one chunk of an upload: read no further than a chunk may be,
 * checked against the hash it carries, then admitted by the file host
 * (exactly the size its place says), which names an R2 key of this
 * write's own, and recorded once it is stored. A write that isn't
 * recorded (the upload ended, another write of the chunk was recorded
 * first, the store is gone) or fails on the way removes its own object,
 * which nothing else names. A chunk core holds already is answered
 * without being stored again.
 */
const receiveChunk = async (
  { env, request, storeId, stub, principal, alias }: Channel,
  file: string,
  index: number
): Promise<Response> => {
  const hash = request.headers.get(fileChunkHashHeader)?.toLowerCase();
  // Read no further than a chunk may be, whatever the request says of its
  // length; then held to the size its place says (`admitChunk`).
  const stream = bodyOf(request);
  // Given as long as the page gives a chunk to be sent: a slow link whose
  // page still waits is never cut off first.
  const bytes =
    stream === null
      ? undefined
      : await readAtMost(stream, fileLimits.chunkBytes, fileLimits.chunkSendMs);
  if (
    hash === undefined ||
    bytes === undefined ||
    bytes.byteLength === 0 ||
    (await sha256Of(bytes)) !== hash
  ) {
    throw fileErrors.create("file.content_mismatch");
  }
  const declared = bytes.byteLength;
  const key = await stub.admitChunk(
    storeId,
    principal,
    alias,
    file,
    index,
    declared,
    hash
  );
  if (key === null) {
    return Response.json({ kept: true });
  }
  try {
    await env.FILES.put(key, bytes);
  } catch (error) {
    // Nothing recorded names a key before `chunkStored`: removed.
    await env.FILES.delete(key);
    throw error;
  }
  let record: ChunkRecord;
  try {
    record = await stub.chunkStored(
      storeId,
      principal,
      file,
      index,
      declared,
      hash,
      key
    );
  } catch (error) {
    // The answer was lost, and may have been a commit: the object is
    // removed only once the store says the chunk isn't recorded under its
    // key, and kept when it is. Should even that not be known, it stays,
    // until the store's alarm removes it unless it is recorded
    // (`fileWrites`, file-host.ts); the page resumes from what the store
    // says it holds.
    const recorded = await recordedKey(stub, storeId, principal, file, index);
    if (recorded === key) {
      return Response.json({ kept: true });
    }
    if (recorded !== undefined) {
      await env.FILES.delete(key);
    }
    throw error;
  }
  // A write that isn't the chunk's removes its own object, never the one
  // another write recorded.
  if (record !== "recorded") {
    await env.FILES.delete(key);
  }
  // The same bytes recorded by another write (one sent again while the
  // first still ran) are this chunk kept; other bytes are a mismatch.
  if (record === "mismatch") {
    throw fileErrors.create("file.content_mismatch");
  }
  if (record === "ended") {
    throw fileErrors.create("file.cancelled");
  }
  // A write too slow to settle, its upload still open: answered as a lost
  // one is, so the page asks which chunks core holds and sends this again.
  if (record === "expired") {
    throw internalErrors.create("internal.unexpected");
  }
  return Response.json({ kept: true });
};

/** Checks an upload whose chunks all arrived, and publishes it if it passes. */
const finishUpload = async (
  { env, storeId, stub, principal, staff, alias }: Channel,
  file: string
): Promise<UploadState> => {
  const upload = await stub.publishable(storeId, principal, alias, file);
  if (isUploadState(upload)) {
    return upload;
  }
  let verified: boolean;
  try {
    verified = await verifyUpload(env, upload);
  } catch (error) {
    // The check couldn't say: the next finish checks again at once.
    try {
      await stub.abandonFinish(file, upload.claim);
    } catch (abandonError) {
      // Its claim then runs out on its own; the check's failure is the
      // answer.
      log.warn("app_file.abandon_failed", errorFields(abandonError));
    }
    throw error;
  }
  return await stub.publish(
    storeId,
    { userId: principal, staff },
    alias,
    file,
    verified,
    upload.claim
  );
};

/**
 * Records that `reader` downloaded or previewed `content` (`action`), if
 * they aren't its uploader: once a day per person, file and action (the
 * event's ID is derived from them), as access to someone else's document.
 * Descriptions aren't audited.
 */
const auditDownload = async (
  env: Env,
  storeId: string,
  reader: { userId: string; staff: boolean },
  content: FileContent,
  action: "file.downloaded" | "file.previewed"
): Promise<void> => {
  if (reader.userId === content.ownerId) {
    return;
  }
  const day = new Date().toISOString().slice(0, 10);
  const event = auditEventSchema.parse({
    id: uuidFromHash(
      await sha256Hex(
        `${action}:${storeId}:${content.id}:${reader.userId}:${day}`
      )
    ),
    // The same event however often that day: one sent again after the
    // first was logged (its outbox row gone) is a duplicate the log drops,
    // never one that conflicts with it. The log records when it came.
    at: `${day}T00:00:00.000Z`,
    source: "core",
    actor: actorOf(reader),
    action,
    target: { type: "file", id: content.id },
    detail: { store: storeId, uploadedBy: content.ownerId, day },
  });
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    outboxedEventWhere(db, event, not(storedEvent(event.id))),
  ]);
};

/**
 * A readable file's bytes, as an attachment, chunk by chunk, its recorded
 * chunks only: each chunk only while the reader may still read the file,
 * as decided again with their roles now, the build is still trusted, and
 * the download is within its time (`fileLimits.downloadMs`).
 */
const contentResponse = async (
  { env, storeId, stub, alias, within, reader, staff }: Channel,
  file: string,
  preview = false
): Promise<Response> => {
  const reading = await reader();
  const content = await within(
    async () => await stub.fileContent(storeId, reading, alias, file)
  );
  // A preview is a previewable image the page shows in the frame, audited
  // as one: anything else is read only as a download.
  if (preview && !isPreviewable(content.mimeType, content.size)) {
    throw fileErrors.create("file.invalid");
  }
  await auditDownload(
    env,
    storeId,
    { userId: reading.principal, staff },
    content,
    preview ? "file.previewed" : "file.downloaded"
  );
  const endsAt = Date.now() + fileLimits.downloadMs;
  let next = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      pull: async (controller) => {
        const chunk = content.chunks[next];
        if (chunk === undefined) {
          controller.close();
          return;
        }
        next += 1;
        if (Date.now() > endsAt) {
          throw fileErrors.create("file.not_found");
        }
        // Its bytes read inside the trust check, which looks again once
        // they are: a build revoked while they came delivers none of them.
        const bytes = await within(async () => {
          const now = await stub.fileContent(
            storeId,
            await reader(),
            alias,
            file
          );
          const key = now.chunks[next - 1]?.key;
          const object = key === chunk.key ? await env.FILES.get(key) : null;
          if (object === null) {
            return null;
          }
          const read = await object.bytes();
          // Still the reader's to read once the bytes came: a file detached
          // or deleted meanwhile delivers none of them.
          const after = await stub.fileContent(
            storeId,
            await reader(),
            alias,
            file
          );
          return after.chunks[next - 1]?.key === chunk.key ? read : null;
        });
        // Nor past the download's time, however long they took.
        if (bytes === null || Date.now() > endsAt) {
          throw fileErrors.create("file.not_found");
        }
        controller.enqueue(bytes);
      },
    },
    // Nothing read ahead: each chunk is checked when it is asked for.
    { highWaterMark: 0 }
  );
  return new Response(body, {
    headers: {
      "content-type": contentTypeOf(content.mimeType),
      "content-disposition": contentDisposition(content.name, content.mimeType),
      "content-length": String(content.size),
      "cache-control": "private, no-store",
    },
  });
};

/** Answers `asked` on `channel`. */
const channelResponse = async (
  channel: Channel,
  asked: FileRequest
): Promise<Response> => {
  const { request, storeId, stub, principal, staff, alias, within, reader } =
    channel;
  switch (asked.kind) {
    case "begin": {
      const body = await jsonBody(request);
      return Response.json(
        await within(
          async () => await stub.beginUpload(storeId, principal, alias, body)
        )
      );
    }
    case "status": {
      return Response.json(
        await within(
          async () =>
            await stub.uploadStatus(storeId, principal, alias, asked.file)
        )
      );
    }
    case "cancel": {
      return Response.json(
        await within(
          async () =>
            await stub.cancelUpload(storeId, principal, alias, asked.file)
        )
      );
    }
    case "chunk": {
      return await within(
        async () => await receiveChunk(channel, asked.file, asked.index)
      );
    }
    case "finish": {
      return Response.json(
        await within(async () => await finishUpload(channel, asked.file))
      );
    }
    case "describe": {
      const { id, name, mimeType, size } = await within(
        async () =>
          await stub.fileContent(storeId, await reader(), alias, asked.file)
      );
      return Response.json({ id, name, mimeType, size });
    }
    case "save": {
      if (!channel.saving) {
        throw requestErrors.create("request.not_found");
      }
      return await contentResponse(channel, asked.file);
    }
    case "preview": {
      return await contentResponse(channel, asked.file, true);
    }
    case "delete": {
      const { idempotencyKey } = fileErrors.parse(
        "file.invalid",
        deleteFileSchema,
        await jsonBody(request)
      );
      await within(async () => {
        await stub.deleteFile(
          storeId,
          { userId: principal, staff },
          alias,
          asked.file,
          idempotencyKey
        );
      });
      return Response.json({ deleted: true });
    }
    default: {
      throw requestErrors.create("request.not_found");
    }
  }
};

/**
 * A request of core's file channel (see the header) under
 * `appFilesPath`, for `caller`, whom
 * the App's address read from its cookie (app-hosts.ts `frameCaller`), as
 * their frame running the release's build its mark names; or, `saving`,
 * as Grasp's page following an address core signed for it to save a file
 * from, from the build that address names.
 */
export const appFileResponse = async (
  request: Request,
  env: Env,
  caller: FrameCaller,
  requestId: string,
  saving = false
): Promise<Response> => {
  const url = new URL(request.url);
  const route = fileRouteOf(url, request.method);
  if (route === undefined) {
    return errorResponse(
      404,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  const { request: asked, alias } = route;
  try {
    // A staff member's ask is in the client's audit log, refused or
    // not (staff-audit.ts).
    const person = await routeMember(env, caller.person, "app.files", {
      app: caller.app,
      resource: alias,
    });
    if (person === undefined) {
      throw authErrors.create("auth.unauthenticated");
    }
    // Counted already, as the frame's request (app-hosts.ts `admitOf`).
    const { id: app } = await usableApp(env, person, caller.app);
    const { run } = caller;
    // Only a release's page moves files: a draft's preview has none, and
    // code core didn't serve moves none, whatever the App's data.
    if (run?.kind === "draft") {
      throw appErrors.create("app.preview_side_effect");
    }
    const build = run?.build;
    if (build === undefined) {
      throw requestErrors.create("request.forbidden");
    }
    const within = async <Answer>(
      work: () => Promise<Answer>
    ): Promise<Answer> =>
      await withDelivery(env, person, app, build, "file", work);
    const { release, version, storeId, stub } = await within(
      async () => await filesAccess(env, person, app, alias, operationOf(asked))
    );
    return await channelResponse(
      {
        env,
        request,
        storeId,
        stub,
        principal: person.userId,
        staff: person.staff,
        alias,
        within,
        reader: readerOf(env, caller.read, person, app, release, version),
        saving,
      },
      asked
    );
  } catch (error) {
    if (isExpectedError(error)) {
      return errorResponse(statusOf(error.code), error, requestId);
    }
    log.error("app_file.failed", { requestId, ...errorFields(error) });
    return errorResponse(
      500,
      internalErrors.create("internal.unexpected"),
      requestId
    );
  }
};
