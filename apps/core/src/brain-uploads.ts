import { actorOf, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { brainExportErrors } from "@grasp-os/shared/brain-exports";
import {
  brainImageExtensionOf,
  brainImageTypes,
  brainSourceErrors,
  brainUploadErrors,
  brainUploadReadersSchema,
} from "@grasp-os/shared/brain-sources";
import type {
  BrainSharedUploadPage,
  BrainSharedWithMePage,
  BrainUpload,
  BrainUploadDeletion,
  BrainUploadFile,
  BrainUploadReaders,
} from "@grasp-os/shared/brain-sources";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { errorName, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  uploadErrors,
  uploadExtensionOf,
  uploadMaxBytes,
  uploadNameSchema,
  uploadTypes,
} from "@grasp-os/shared/uploads";
import type { UploadExtension } from "@grasp-os/shared/uploads";
import { and, asc, desc, eq, exists, isNull, lt, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { z } from "zod";

import {
  auditedBatch,
  outboxed,
  outboxedEvent,
  outboxedEventWhere,
  outboxedIfChanged,
  uuidFromHash,
} from "./audit-outbox.ts";
import { currentMembership } from "./auth/auth.ts";
import { isStaffUser, memberOf } from "./auth/identity.ts";
import type { Member } from "./auth/identity.ts";
import { activeMember, organizationId } from "./auth/membership-sql.ts";
import { uploadSource } from "./brain-next-origins.ts";
import {
  addSource,
  eraseSource,
  listVersionsAs,
  readSourceVersionAs,
  removeSource,
  sourceTextProblem,
} from "./brain-next.ts";
import type { SourceReaders, SourceVersionRef } from "./brain-next.ts";
import {
  brainUploads,
  members,
  teamMembers,
  teams,
  users,
} from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { ExtractorUnavailableError, localExtractor } from "./files/extract.ts";
import { imageHeaderOf } from "./files/image-header.ts";
import { hasText, signatures } from "./files/upload-checks.ts";
import { onboardingStore } from "./onboarding/store-stub.ts";

// Files a person uploads straight into the Brain, on Brain › Sources
// (GRA-1824; its threat model is on the issue). The uploader chooses who
// may read it: only them, one of their teams, or everyone. The file is
// checked as every upload is, by what arrived (its size, and that it
// starts as the type its name says), and its text read by the local
// extractor in its sandbox, as a chat's file is (chat-files.ts), so
// nothing of it leaves the deployment's Workers.
// Its text, under its file name, goes to the Brain at once as a version of
// the source `upload:<id>` (`uploadSource`), within the request: an upload
// is a person's deliberate act, so no queue stands between.
//
// Core remembers each upload in its own database (`brain_uploads`): who
// uploaded it and for whom, IDs only. Its row is written, with the audit
// event, before the Brain is given anything under its key, so every key
// the Brain holds is named by a row its uploader can delete; an add that
// failed, or whose answer was lost, leaves the row, to upload to again or
// delete. Readers are fixed for its life: a new version keeps them, and
// other readers are a new upload.
//
// A Brain removal keeps history, and only an admin's hard delete erases
// completely (Nick's rule). So a delete is one of two (GRA-1877; its
// threat model is on the issue):
//
// - Erasing, for good: its uploader's, for an upload theirs alone (nobody
//   else ever read it, and no admin may see that it exists), and an
//   admin's, for one shared with a team or everyone, removed or not. The
//   key is erased in the Brain first and the row forgotten only after, so
//   a failure leaves the upload as it was.
// - Removing: its uploader's, for one they shared, while they may still
//   read it. Its row is marked removed first, its file's name cleared and
//   the removal owed; then the Brain takes the source out of use for
//   everyone for good and keeps its history (brain-next.ts
//   `removeSource`); then the removal is no longer owed and its one event
//   is stored. One left owed (a failure, a lost answer, a Worker that
//   stopped) is completed by the clock, never by the person. Nobody reads
//   it again, its uploader neither, and nothing puts it back in use: a
//   shared upload is reached after only by an admin, who sees it was
//   removed and when (`sharedUploadsFor`), and may erase it.
//
// Once erased or removed, the Brain refuses any add to the key, also one
// whose file was being read while the delete ran.
//
// Who may do what, from core's records read now, never the page's word:
// readers are only the uploader, a team they are in, or everyone; a new
// version is its uploader's, or an admin's for one shared with everyone or
// a team they are in, while it is in use; a delete as above.
// An upload they may not read answers as one that doesn't exist, alike.
//
// The file each version came from is kept too, as it came, in the
// organization's bucket (`FILES`) under the upload's id and the version
// (`brainUploadFileKey`): never its name, which for an upload of its
// uploader's alone is theirs alone, and is kept with the file's own
// metadata. It is served only to whoever may read the upload now
// (`brainUploadFileResponse`), and goes with the upload's erasure, and
// with its uploader's (person-erasure.ts). A picture, or a PDF with no
// text core can read (a drawing, a scan), is kept too: its name and type
// are its text in the Brain, so it is found by its name and opened as it
// came.

type UploadRow = typeof brainUploads.$inferSelect;

/** Where the files of the upload `uploadId`'s versions are kept in `FILES`. */
const uploadFilesPrefix = (uploadId: string): string =>
  `brain-uploads/${uploadId}/`;

/**
 * Where the file version `version` of the upload `uploadId` came from is
 * kept in `FILES`: by IDs alone, never the file's name.
 */
export const brainUploadFileKey = (uploadId: string, version: number) =>
  `${uploadFilesPrefix(uploadId)}${version}`;

/**
 * Deletes every file kept for the upload `uploadId`'s versions, a page at
 * a time, as App pictures go (app-pictures.ts `deletePictures`). Safe to
 * repeat: what is gone already is nothing to delete.
 */
export const deleteBrainUploadFiles = async (
  env: Pick<Env, "FILES">,
  uploadId: string
): Promise<void> => {
  const prefix = uploadFilesPrefix(uploadId);
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- page after page
    const listed = await env.FILES.list({ prefix, limit: 1000 });
    if (listed.objects.length === 0) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- page after page
    await env.FILES.delete(listed.objects.map(({ key }) => key));
    if (!listed.truncated) {
      return;
    }
  }
};

const uploadFileSchema = z.strictObject({
  name: uploadNameSchema,
  bytes: z.custom<Uint8Array>((value) => value instanceof Uint8Array),
});

/** An upload's id, as core mints them. */
const uploadIdSchema = z.uuid();

/** The member `person` is now: refused once they are none. */
const memberNow = async (env: Env, person: Identity): Promise<Member> => {
  const member = await memberOf(env, person.userId);
  if (member === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  return member;
};

/** Whether `member` may name `readers` for an upload of theirs now. */
const mayGrant = (member: Member, readers: BrainUploadReaders): boolean =>
  readers.kind !== "team" ||
  member.teams.some(({ id }) => id === readers.teamId);

/** `row`'s readers, as the page names them. */
const readersOf = (row: UploadRow): BrainUploadReaders => {
  switch (row.readers) {
    case "team": {
      // The table refuses a team row without its team
      // (`brain_uploads_team_named`): one would be read nowhere.
      if (row.teamId === null) {
        throw new Error(`Upload ${row.id} is for a team, but names none`);
      }
      return { kind: "team", teamId: row.teamId };
    }
    case "everyone": {
      return { kind: "everyone" };
    }
    case "me": {
      return { kind: "me" };
    }
    default: {
      throw new Error(`Upload ${row.id} has unknown readers`);
    }
  }
};

/** `row`'s readers, as core's Brain module names them. */
const sourceReadersOf = (row: UploadRow): SourceReaders => {
  const readers = readersOf(row);
  switch (readers.kind) {
    case "me": {
      return { kind: "owner", personId: row.uploadedBy };
    }
    case "team": {
      return { kind: "team", teamId: readers.teamId };
    }
    case "everyone": {
      return { kind: "everyone" };
    }
    default: {
      throw new Error("Unknown readers");
    }
  }
};

/**
 * Whether `member` may read `row`'s upload now: as the Brain reads it, so
 * no one once it was removed.
 */
const mayRead = (member: Member, row: UploadRow): boolean => {
  if (row.removedAt !== null) {
    return false;
  }
  const readers = readersOf(row);
  switch (readers.kind) {
    case "me": {
      return row.uploadedBy === member.userId;
    }
    case "team": {
      return member.teams.some(({ id }) => id === readers.teamId);
    }
    case "everyone": {
      return true;
    }
    default: {
      return false;
    }
  }
};

/**
 * Whether `member` may add a version to `row`'s upload: its uploader, and
 * an admin for one shared with everyone or with a team they are in, while
 * it is in use. One its uploader alone reads stays theirs alone.
 */
const mayAddVersion = (member: Member, row: UploadRow): boolean =>
  row.removedAt === null &&
  (row.uploadedBy === member.userId ||
    (row.readers === "everyone" && isAdmin(member.role)) ||
    (row.readers === "team" && isAdmin(member.role) && mayRead(member, row)));

/**
 * What `member`'s delete of `row`'s upload does, if they may delete it
 * (above):
 *
 * - `erase`, for its uploader when it is theirs alone; and for an admin
 *   when it is shared, removed or not, also one they can't read (a team
 *   they aren't in, or one dissolved), so no shared upload is left that
 *   nobody can erase. Such an admin learns that it exists, by its team,
 *   uploader and when (`sharedUploadsFor`), and by its file's name only
 *   when they may read it; never its text. An admin's delete is the hard
 *   delete, of an upload of their own too.
 * - `remove`, for its uploader when it is shared and in use, while they
 *   may read it (a member of its team now, for a team's).
 */
const deletionOf = (
  member: Member,
  row: UploadRow
): BrainUploadDeletion | null => {
  if (row.readers === "me") {
    return row.uploadedBy === member.userId ? "erase" : null;
  }
  if (isAdmin(member.role)) {
    return "erase";
  }
  // Only while they may still read it: one who left its team reaches it
  // no more, as an upload nobody made.
  return row.uploadedBy === member.userId && mayRead(member, row)
    ? "remove"
    : null;
};

/** Whether `member` may reach `row`'s upload at all: read it, or delete it. */
const mayReach = (member: Member, row: UploadRow): boolean =>
  deletionOf(member, row) !== null || mayRead(member, row);

/**
 * The upload `uploadId` for `member`, when `may` lets them reach it:
 * `brain.upload_not_found` when there is none or it doesn't, alike.
 */
const reachableUpload = async (
  env: Env,
  member: Member,
  uploadId: unknown,
  may: (member: Member, row: UploadRow) => boolean
): Promise<UploadRow> => {
  const id = uploadIdSchema.safeParse(uploadId);
  if (!id.success) {
    throw brainUploadErrors.create("brain.upload_not_found");
  }
  const [row] = await drizzle(env.DB)
    .select()
    .from(brainUploads)
    .where(eq(brainUploads.id, id.data));
  if (row === undefined || !may(member, row)) {
    throw brainUploadErrors.create("brain.upload_not_found");
  }
  return row;
};

/** The upload `uploadId` for `member`, if they may read it (`reachableUpload`). */
const readableUpload = async (
  env: Env,
  member: Member,
  uploadId: unknown
): Promise<UploadRow> => await reachableUpload(env, member, uploadId, mayRead);

/** A file checked by what arrived (`checkedFile`). */
interface CheckedFile extends BrainUploadFile {
  /** The type its bytes were found to be: what it is kept and served as. */
  mediaType: string;
  /** Its type when core reads text from it; undefined for a picture. */
  reads: UploadExtension | undefined;
}

/**
 * The file `input` names, checked by what arrived: its name, size and
 * first bytes. A file core reads text from starts as its type does
 * (`signatures`); a picture's header is the type its name says
 * (`imageHeaderOf`).
 */
const checkedFile = (input: unknown): CheckedFile => {
  const { name, bytes } = uploadErrors.parse(
    "upload.invalid",
    uploadFileSchema,
    input
  );
  // By the bytes that arrived, never by a size anyone reported.
  if (bytes.byteLength > uploadMaxBytes) {
    throw uploadErrors.create("upload.too_large", {
      bytes: bytes.byteLength,
      maxBytes: uploadMaxBytes,
    });
  }
  const type = uploadExtensionOf(name);
  if (type !== undefined) {
    if (!signatures[type](bytes)) {
      throw uploadErrors.create("upload.unsupported");
    }
    return { name, bytes, mediaType: uploadTypes[type], reads: type };
  }
  const image = brainImageExtensionOf(name);
  if (
    image === undefined ||
    imageHeaderOf(bytes)?.type !== brainImageTypes[image]
  ) {
    throw uploadErrors.create("upload.unsupported");
  }
  return { name, bytes, mediaType: brainImageTypes[image], reads: undefined };
};

/**
 * The text the Brain keeps of a file it has no text of, a picture or a
 * PDF that is drawn rather than written (a floor plan, a scan): its name
 * and type, so it is found by its name and opened as it came.
 */
const visualTextOf = (file: CheckedFile): string =>
  `${file.name}\n\n(Visual document: ${file.mediaType})`.toWellFormed();

/**
 * The text of `file`, under its name, as the Brain keeps it: read in the
 * extractor's sandbox, its errors as the person reads them. The name is
 * the text's first line, so it is the source's title, found by search and
 * erased with it. A picture's, and a PDF's with no text to read, is its
 * name and type (`visualTextOf`); any other file without text is refused.
 */
const textOf = async (env: Env, file: CheckedFile): Promise<string> => {
  if (file.reads === undefined) {
    return visualTextOf(file);
  }
  let markdown: string;
  try {
    ({ markdown } = await localExtractor(env)({
      name: file.name,
      mediaType: uploadTypes[file.reads],
      bytes: file.bytes,
    }));
  } catch (error) {
    if (error instanceof ExtractorUnavailableError) {
      throw brainUploadErrors.create("brain.upload_busy");
    }
    // The file is within its size, its text isn't (files/extract.ts).
    if (uploadErrors.codeOf(error) === "upload.text_too_large") {
      throw brainUploadErrors.create("brain.upload_text_too_long");
    }
    if (isExpectedError(error)) {
      throw error;
    }
    // The error's name only: a parser's message may quote the file.
    log.warn("brain.upload.unreadable", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
    throw uploadErrors.create("upload.unreadable");
  }
  if (!hasText(markdown)) {
    if (file.reads === "pdf") {
      return visualTextOf(file);
    }
    throw uploadErrors.create("upload.no_text");
  }
  // A file's text may hold half a surrogate pair, which the Brain refuses:
  // each becomes U+FFFD, as a decoder would make it. Then the Brain's own
  // rules for a text (`sourceTextProblem`), before anything is written:
  // nothing the Brain would refuse as invalid or too large reaches a row.
  const text = `${file.name}\n\n${markdown}`.toWellFormed();
  const problem = sourceTextProblem(text);
  if (problem === "brain.source_no_text") {
    throw uploadErrors.create("upload.no_text");
  }
  if (problem === "brain.source_too_large") {
    throw brainUploadErrors.create("brain.upload_text_too_long");
  }
  return text;
};

/** What an upload's audit events say of it: IDs, its readers' kind and the file's type and size. */
const detailOf = (row: UploadRow, file: CheckedFile) => ({
  readers: row.readers,
  ...(row.teamId === null ? {} : { teamId: row.teamId }),
  mediaType: file.mediaType,
  bytes: file.bytes.byteLength,
});

/**
 * Why the Brain refused an add: as a hand-over is refused (`erased`,
 * `invalid`, `too_large`), or, for a retried first upload, that its id
 * was already added with another file (`other_file`).
 */
type RefusalReason =
  | "erased"
  | "removed"
  | "invalid"
  | "too_large"
  | "other_file"
  | "restoring";

/**
 * Each of the Brain's refusals of an add, which certainly didn't land:
 * why, whether it frees the row, and what the person is told (`first`
 * when the add was an upload's first version). Only `erased` frees it:
 * the key is closed, so the row names nothing the Brain holds, whoever
 * wrote it. `invalid` and `too_large` are ruled out before any row is
 * written (`textOf`), so they free none, never one whose version another
 * call may have landed. `other_file`: the first version made under this
 * id stands; nothing changed.
 */
const refusals: Readonly<
  Record<
    NonNullable<ReturnType<typeof brainSourceErrors.codeOf>>,
    {
      reason: RefusalReason;
      frees: boolean;
      error: (first: boolean) => Error;
    }
  >
> = {
  "brain.source_erased": {
    reason: "erased",
    frees: true,
    // A first upload's id was used before and deleted: a fresh one is the
    // way on, which the page mints for the next file chosen.
    error: (first) =>
      first
        ? brainUploadErrors.create("brain.upload_retry_refused")
        : brainUploadErrors.create("brain.upload_deleted"),
  },
  // Removed meanwhile, by its uploader: its key is closed, and the row is
  // the record of its removal, kept until an admin erases it.
  "brain.source_removed": {
    reason: "removed",
    frees: false,
    error: (first) =>
      first
        ? brainUploadErrors.create("brain.upload_retry_refused")
        : brainUploadErrors.create("brain.upload_deleted"),
  },
  // An argument core's own check refused, before the Brain was asked. Not
  // reached through an upload: everything `addSource` checks is core's own
  // (its ids, readers and change key) or checked before the add (its text,
  // `textOf`). Kept so every refusal of the family has its answer.
  "brain.request_invalid": {
    reason: "invalid",
    frees: false,
    error: () => uploadErrors.create("upload.invalid"),
  },
  "brain.source_no_text": {
    reason: "invalid",
    frees: false,
    error: () => uploadErrors.create("upload.no_text"),
  },
  "brain.source_too_large": {
    reason: "too_large",
    frees: false,
    error: () => brainUploadErrors.create("brain.upload_text_too_long"),
  },
  "brain.source_change_taken": {
    reason: "other_file",
    frees: false,
    error: () => brainUploadErrors.create("brain.upload_other_file"),
  },
};

/** How the Brain refused `error`'s add, or undefined when it isn't sure. */
const refusalOf = (error: unknown) => {
  // The Brain restores an export and adds nothing meanwhile: refused, the
  // row kept, and the same id taken again once the restore is done.
  if (brainExportErrors.codeOf(error) === "brain.restoring") {
    return {
      reason: "restoring",
      frees: false,
      error: () => brainExportErrors.create("brain.restoring"),
    } as const;
  }
  const code = brainSourceErrors.codeOf(error);
  return code === undefined ? undefined : refusals[code];
};

/**
 * Keeps `file` as the file version `version` of the upload `uploadId`
 * came from (`brainUploadFileKey`), its name and type in its metadata.
 * After the Brain answered the add with that version, so a retry of the
 * same change, answered with the same version, writes the same key: the
 * same file, never a second one. A put that fails throws, the version
 * added: the page sends the same change again, which keeps it then.
 *
 * An erasure may have run meanwhile: it deletes the upload's files, then
 * forgets its row, then deletes them again (`deleteBrainUpload`). So once
 * kept, the file is deleted again here should the row be gone: whichever
 * comes last, the erasure's second delete or this check, finds it.
 */
const keepFile = async (
  env: Env,
  uploadId: string,
  version: number,
  file: CheckedFile
): Promise<void> => {
  await env.FILES.put(brainUploadFileKey(uploadId, version), file.bytes, {
    httpMetadata: { contentType: file.mediaType },
    customMetadata: {
      fileName: file.name,
      mediaType: file.mediaType,
      bytes: String(file.bytes.byteLength),
    },
  });
  const [kept] = await drizzle(env.DB)
    .select({ id: brainUploads.id })
    .from(brainUploads)
    .where(eq(brainUploads.id, uploadId));
  if (kept === undefined) {
    await deleteBrainUploadFiles(env, uploadId);
  }
};

/**
 * Adds `text` to the Brain as the next version of `row`'s upload, as the
 * change `change`, with the one event the upload is audited by, its counts
 * with it, written before the person is answered. `first` when it is the
 * upload's first: its change is then the upload's own id, so a retry of
 * it (the page's, after a lost answer) is the same version, never a
 * second one.
 *
 * - `brain.upload.added`, with its version.
 * - `brain.upload.refused`, with why (`refusals`), when the Brain refused
 *   it: it certainly didn't land. The row goes with the event only when
 *   its key is erased (`frees`). The person is told why, in their words.
 * - `brain.upload.failed` for any other failure, whose outcome isn't
 *   known: the add may have landed (an answer lost), so the row always
 *   stays, naming the key: the upload can be deleted, and the same id
 *   tried again, which the Brain answers with the version it made.
 */
const addVersion = async (
  env: Env,
  person: Identity,
  row: UploadRow,
  file: CheckedFile,
  text: string,
  { first, change }: { first: boolean; change: string }
): Promise<SourceVersionRef> => {
  const db = drizzle(env.DB);
  const entry = (action: string, detail: Record<string, unknown>) => ({
    actor: actorOf(person),
    target: { type: "brain_upload", id: row.id },
    action,
    detail: { ...detailOf(row, file), ...detail },
  });
  const event = (action: string, detail: Record<string, unknown>) =>
    outboxed(db, entry(action, detail));
  const forgotten = db.delete(brainUploads).where(eq(brainUploads.id, row.id));
  let added: SourceVersionRef;
  try {
    added = await addSource(env, {
      source: uploadSource(row.id),
      change,
      text,
      readers: sourceReadersOf(row),
    });
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal === undefined) {
      await auditedBatch(env, db, [event("brain.upload.failed", {})]);
      throw error;
    }
    const refused = event("brain.upload.refused", { reason: refusal.reason });
    await (refusal.frees
      ? auditedBatch(env, db, [forgotten, refused])
      : auditedBatch(env, db, [refused]));
    throw refusal.error(first);
  }
  await keepFile(env, row.id, added.version, file);
  // Every answered add records its version, once: the same event each
  // time, its ID the upload's and the version's and its time the
  // version's, so the outbox and the log keep it once (`outboxedEvent`),
  // even one sent again after the first was logged: a duplicate the log
  // drops, never a conflict. Each version is audited exactly once
  // whatever order its adds land in or however often one is retried. Its
  // actor is who added it (`mayAddVersion`: its uploader, or an admin for
  // one shared), whose retry it is; so is its detail, but for a retry with
  // another file whose text is the same (its type and size; see the PR's Known). The
  // version's time is listed as its uploader reads it (no text, the
  // versions' own record), whom its readers were checked to include just
  // before the add: should they have left since (or it been erased), the
  // event takes the time now, and only a retry they can no longer make
  // would conflict. A listing that fails leaves the version unaudited
  // until the add is sent again, which the Brain answers with it. The
  // name moves only forward, to an add past the row's version: a retry
  // the Brain answers with an older version (its answer lost) leaves it.
  const { versions } = await listVersionsAs(env, person.userId, {
    source: added.source,
    before: added.version + 1,
  });
  const kept = versions.find(({ version }) => version === added.version);
  const addedEvent = {
    ...createAuditEvent(
      entry("brain.upload.added", { version: added.version }),
      "core"
    ),
    id: uuidFromHash(
      await sha256Hex(
        JSON.stringify(["brain.upload.added", row.id, added.version])
      )
    ),
    at: (kept?.addedAt ?? new Date()).toISOString(),
  };
  await auditedBatch(env, db, [
    db
      .update(brainUploads)
      .set({
        version: added.version,
        // The name of the file its current version came from, kept here
        // only for an upload shared with others: one for its uploader
        // alone keeps its name in their own store.
        ...(row.readers === "me" ? {} : { name: file.name }),
      })
      .where(
        and(
          eq(brainUploads.id, row.id),
          lt(brainUploads.version, added.version),
          // Removed since its add began: its name stays cleared.
          isNull(brainUploads.removedAt)
        )
      ),
    outboxedEvent(db, addedEvent),
  ]);
  return { source: added.source, version: added.version };
};

/**
 * Uploads `input` into the Brain for `readersInput`, as `person`: a new
 * upload, its first version, under `uploadIdInput`, the id the page mints
 * for the file it was given and sends again when it retries (a UUID).
 * Refused before the file is read when the readers aren't theirs to
 * choose, and again after, right before anything is written, should that
 * have changed meanwhile.
 *
 * A retry is the same upload: an id that is already this person's upload,
 * for the same readers, adds its first version again, which the Brain
 * answers with the version it made. An id anyone else's upload holds, or
 * theirs for other readers, is refused (`brain.upload_retry_refused`,
 * audited), never their upload: the page mints a fresh one for the next
 * file. The same id sent again with another file is refused as
 * `brain.upload_other_file`: the first file stays as it was.
 */
export const uploadToBrain = async (
  env: Env,
  person: Identity,
  input: unknown,
  readersInput: unknown,
  uploadIdInput: unknown
): Promise<SourceVersionRef> => {
  const readers = brainUploadErrors.parse(
    "brain.upload_readers",
    brainUploadReadersSchema,
    readersInput
  );
  const id = uploadIdSchema.safeParse(uploadIdInput);
  if (!id.success) {
    throw uploadErrors.create("upload.invalid");
  }
  if (!mayGrant(await memberNow(env, person), readers)) {
    throw brainUploadErrors.create("brain.upload_readers");
  }
  const file = checkedFile(input);
  const text = await textOf(env, file);
  // Read again: reading the file took time, and they may have left the
  // team, or the organization, meanwhile.
  if (!mayGrant(await memberNow(env, person), readers)) {
    throw brainUploadErrors.create("brain.upload_readers");
  }
  const now = new Date();
  const db = drizzle(env.DB);
  // Before the Brain is given anything under its key, so every key it
  // holds is named here for its deletion; kept as it is when the id is
  // already an upload's, which is then read back whoever made it.
  await db
    .insert(brainUploads)
    .values({
      id: id.data,
      uploadedBy: person.userId,
      // Shared only: an upload for its uploader alone keeps even its name
      // in their own store.
      name: readers.kind === "me" ? null : file.name,
      readers: readers.kind,
      teamId: readers.kind === "team" ? readers.teamId : null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  const [row] = await db
    .select()
    .from(brainUploads)
    .where(eq(brainUploads.id, id.data));
  // Removed since: its key is closed, and a fresh id is the way on.
  const theirs =
    row !== undefined &&
    row.removedAt === null &&
    row.uploadedBy === person.userId &&
    row.readers === readers.kind &&
    row.teamId === (readers.kind === "team" ? readers.teamId : null);
  if (!theirs) {
    // Audited as every refusal is: by the person and the id they sent,
    // with nothing of the upload that holds it.
    await auditedBatch(env, db, [
      outboxed(db, {
        actor: actorOf(person),
        target: { type: "brain_upload", id: id.data },
        action: "brain.upload.refused",
        detail: {
          reason: "id_taken",
          readers: readers.kind,
          mediaType: file.mediaType,
          bytes: file.bytes.byteLength,
        },
      }),
    ]);
    throw brainUploadErrors.create("brain.upload_retry_refused");
  }
  return await addVersion(env, person, row, file, text, {
    first: true,
    change: row.id,
  });
};

/**
 * Uploads `input` as the next version of `uploadId`, for its readers, as
 * `person`, who must be its uploader or an admin for one shared
 * (`mayAddVersion`), under `versionIdInput`: the id the
 * page mints for the file it was given and sends again when it retries (a
 * UUID). It is the version's change, so a retry after a lost answer is
 * the version it made, even after a later one, and the same id sent with
 * another file is refused (`brain.upload_other_file`). Its readers are
 * read again after the file is, right before the add.
 */
export const uploadVersionToBrain = async (
  env: Env,
  person: Identity,
  uploadId: unknown,
  input: unknown,
  versionIdInput: unknown
): Promise<SourceVersionRef> => {
  const versionId = uploadIdSchema.safeParse(versionIdInput);
  // The upload's own id is its first version's change.
  if (!versionId.success || versionId.data === uploadId) {
    throw uploadErrors.create("upload.invalid");
  }
  const asked = await memberNow(env, person);
  const before = await readableUpload(env, asked, uploadId);
  if (!mayAddVersion(asked, before)) {
    throw brainUploadErrors.create("brain.upload_not_allowed");
  }
  const file = checkedFile(input);
  const text = await textOf(env, file);
  // Read again: it may have been deleted, or they may have left its team,
  // while the file was read.
  const member = await memberNow(env, person);
  const row = await readableUpload(env, member, before.id);
  if (!mayGrant(member, readersOf(row))) {
    throw brainUploadErrors.create("brain.upload_readers");
  }
  await drizzle(env.DB)
    .update(brainUploads)
    .set({ updatedAt: new Date() })
    .where(eq(brainUploads.id, row.id));
  return await addVersion(env, person, row, file, text, {
    first: false,
    change: versionId.data,
  });
};

/**
 * The file version `version` of the upload `uploadId` came from, for
 * `person` while they may read the upload now (`mayRead`): its uploader
 * alone for one theirs alone (admins neither), a member of its team for a
 * team's, and nobody once it was removed. Null when there is none, they
 * are no member now, or they may not read it, alike.
 */
export const brainUploadFileFor = async (
  env: Env,
  person: Identity,
  uploadId: string,
  version: number
): Promise<R2ObjectBody | null> => {
  const member = await memberOf(env, person.userId);
  if (member === undefined) {
    return null;
  }
  let row: UploadRow;
  try {
    row = await readableUpload(env, member, uploadId);
  } catch (error) {
    if (brainUploadErrors.codeOf(error) === "brain.upload_not_found") {
      return null;
    }
    throw error;
  }
  return await env.FILES.get(brainUploadFileKey(row.id, version));
};

/**
 * Whether `kept`, a version of an upload of `person`'s, is still there for
 * them, as the Brain reads it now: the authoritative read of whether it
 * was deleted, since an erasure in the Brain answers only once nothing it
 * covers is read any more, while core's row of the upload goes last. A
 * read refused (they are no member any more) or failed counts as gone.
 */
export const uploadVersionKept = async (
  env: Env,
  person: Identity,
  kept: SourceVersionRef
): Promise<boolean> => {
  try {
    return (await readSourceVersionAs(env, person.userId, kept)) !== null;
  } catch {
    return false;
  }
};

/**
 * The upload `uploadId`, as `person` may act on it: for anyone who may
 * read or delete it (`mayReach`); null when there is none or they may do
 * neither, alike.
 */
export const brainUploadOf = async (
  env: Env,
  person: Identity,
  uploadId: unknown
): Promise<BrainUpload | null> => {
  const member = await memberNow(env, person);
  let row: UploadRow;
  try {
    row = await reachableUpload(env, member, uploadId, mayReach);
  } catch (error) {
    if (brainUploadErrors.codeOf(error) === "brain.upload_not_found") {
      return null;
    }
    throw error;
  }
  return {
    source: uploadSource(row.id),
    readers: readersOf(row),
    // A new version is for readers its uploader may still choose.
    mayAddVersion:
      mayAddVersion(member, row) && mayGrant(member, readersOf(row)),
    deletes: deletionOf(member, row),
  };
};

/**
 * The one event a removal of `row` is recorded by, the same each time it
 * is made: its ID derived from the upload's, its time when its uploader
 * removed it, its actor that uploader (only they remove), and its detail
 * from the row. So a completion repeated, by the person's call or the
 * clock's, stores the same event, which the outbox and the log keep once.
 */
const removedEvent = async (
  env: Env,
  row: UploadRow & { removedAt: Date }
): Promise<AuditEvent> => ({
  ...createAuditEvent(
    {
      actor: actorOf({
        userId: row.uploadedBy,
        staff: await isStaffUser(env.DB, row.uploadedBy),
      }),
      target: { type: "brain_upload", id: row.id },
      action: "brain.upload.removed",
      detail: {
        readers: row.readers,
        ...(row.teamId === null ? {} : { teamId: row.teamId }),
      },
    },
    "core"
  ),
  id: uuidFromHash(
    await sha256Hex(JSON.stringify(["brain.upload.removed", row.id]))
  ),
  at: row.removedAt.toISOString(),
});

/**
 * Completes the removal of `row`, marked removed and owed: the Brain takes
 * the source out of use (safe to repeat: a key removed or erased already
 * is left as it is), then the row is no longer owed and the removal's one
 * event (`removedEvent`) is stored with it, in one batch, by the
 * completion that cleared it. Throws when either step fails: the removal
 * stays owed, for the clock (`completeOwedRemovals`). Nothing records a
 * failure: a removal whose answer was lost may have happened, and is
 * completed all the same.
 */
const completeRemoval = async (
  env: Env,
  row: UploadRow & { removedAt: Date }
): Promise<void> => {
  await removeSource(env, {
    source: uploadSource(row.id),
    readers: sourceReadersOf(row),
  });
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db
      .update(brainUploads)
      .set({ removalOwed: false })
      .where(
        and(eq(brainUploads.id, row.id), eq(brainUploads.removalOwed, true))
      ),
    outboxedEventWhere(db, await removedEvent(env, row), sql`changes() > 0`),
  ]);
};

/**
 * Whether `userId` may read the upload the statement is on, as `mayRead`
 * decides it, in SQL: a member of the organization now, and, for a team's
 * upload, of that team now.
 */
const readableBySql = (db: DrizzleD1Database, userId: string) =>
  and(
    exists(
      db
        .select({ one: sql`1` })
        .from(members)
        .where(currentMembership(userId))
    ),
    or(
      eq(brainUploads.readers, "everyone"),
      and(
        eq(brainUploads.readers, "team"),
        // Named whole: inside the subquery a bare team_id would be the
        // member row's.
        sql`EXISTS (SELECT 1 FROM team_members
          WHERE team_members.team_id = brain_uploads.team_id
            AND team_members.user_id = ${userId})`
      )
    )
  );

/**
 * Removes the shared upload `row` as `member`, its uploader who may still
 * read it (`deletionOf`): out of use in the Brain for everyone for good,
 * its history kept. First, in one statement, the row is marked removed,
 * owed, and its file's name cleared, only while it is still theirs to
 * remove (they uploaded it, may read it now, and it is in use), so a
 * removal is never lost from core's record once the Brain may have it.
 * Then it is completed (`completeRemoval`); one that fails is completed by
 * the clock. From the mark on, core answers it as removed to everyone.
 */
const removeUpload = async (
  env: Env,
  member: Member,
  row: UploadRow
): Promise<void> => {
  const db = drizzle(env.DB);
  const now = new Date();
  await db
    .update(brainUploads)
    .set({ removedAt: now, removalOwed: true, name: null, updatedAt: now })
    .where(
      and(
        eq(brainUploads.id, row.id),
        isNull(brainUploads.removedAt),
        eq(brainUploads.uploadedBy, member.userId),
        readableBySql(db, member.userId)
      )
    );
  const [marked] = await db
    .select()
    .from(brainUploads)
    .where(eq(brainUploads.id, row.id));
  // Not theirs to remove any more (they left its team meanwhile), or gone:
  // as an upload nobody made. Marked already, by their removal at once
  // with this one: completed alike.
  if (
    marked?.removedAt === null ||
    marked?.removedAt === undefined ||
    marked.uploadedBy !== member.userId
  ) {
    throw brainUploadErrors.create("brain.upload_not_found");
  }
  if (marked.removalOwed) {
    await completeRemoval(env, { ...marked, removedAt: marked.removedAt });
  }
};

/**
 * Completes every removal still owed (`completeRemoval`), oldest first,
 * each on its own: one that fails is logged with its upload's id and its
 * error's name, and the run goes on to the rest, so it never holds up a
 * newer one; it is tried again at the clock's next run. The clock runs it
 * each minute. Unbounded, as `retryErasures` beside it: what is owed is
 * only a removal whose completion failed, and a run that overlaps the next
 * (or starts over after an interruption) repeats nothing, as a completion
 * is safe to repeat and stores its one event once.
 */
export const completeOwedRemovals = async (env: Env): Promise<void> => {
  const owed = await drizzle(env.DB)
    .select()
    .from(brainUploads)
    // As the partial index on owed removals is written, so it is used.
    .where(sql.raw("removal_owed = 1"))
    .orderBy(asc(brainUploads.removedAt));
  for (const row of owed) {
    if (row.removedAt === null) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one removal at a time
      await completeRemoval(env, { ...row, removedAt: row.removedAt });
    } catch (error) {
      log.warn("brain.upload.removal_owed", {
        uploadId: row.id,
        errorName: errorName(error),
      });
    }
  }
};

/**
 * Forgets the row of the upload `uploadId`, erased in the Brain, with
 * `brain.upload.deleted`, once however many deletes ran at once. Its
 * uploader's removal of it, if one is still owed (`completeRemoval`), is
 * recorded first, in the same batch: its one event, as a completion
 * would store it, so the row going never leaves a removal unaudited; D1
 * runs one batch at a time, so the two never both store it. The row is
 * forgotten only as it was read: should its uploader have marked it
 * removed since, it is read again and forgotten as it is then (once more
 * at most: a row is marked removed once).
 */
const forgetErased = async (
  env: Env,
  actor: ReturnType<typeof actorOf>,
  uploadId: string
): Promise<void> => {
  const db = drizzle(env.DB);
  const target = { type: "brain_upload", id: uploadId };
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- read again only if it changed
    const [row] = await db
      .select()
      .from(brainUploads)
      .where(eq(brainUploads.id, uploadId));
    if (row === undefined) {
      // Forgotten by another delete at once with this one, which recorded it.
      return;
    }
    const { removedAt } = row;
    const forgetting = db
      .delete(brainUploads)
      .where(
        and(
          eq(brainUploads.id, uploadId),
          removedAt === null
            ? isNull(brainUploads.removedAt)
            : eq(brainUploads.removedAt, removedAt)
        )
      )
      .returning({ id: brainUploads.id });
    // Only by the delete that took the row: two at once record it once.
    const deleted = outboxedIfChanged(db, {
      actor,
      target,
      action: "brain.upload.deleted",
      detail: {
        readers: row.readers,
        ...(removedAt === null ? {} : { removed: true }),
      },
    });
    let forgotten: readonly unknown[];
    if (removedAt === null) {
      // oxlint-disable-next-line no-await-in-loop -- read again only if it changed
      [forgotten] = await auditedBatch(env, db, [forgetting, deleted]);
    } else {
      // oxlint-disable-next-line no-await-in-loop -- read again only if it changed
      const owed = await removedEvent(env, { ...row, removedAt });
      // oxlint-disable-next-line no-await-in-loop -- read again only if it changed
      [, forgotten] = await auditedBatch(env, db, [
        outboxedEventWhere(
          db,
          owed,
          sql`EXISTS (SELECT 1 FROM brain_uploads
            WHERE id = ${uploadId} AND removal_owed = 1)`
        ),
        forgetting,
        deleted,
      ]);
    }
    if (forgotten.length > 0) {
      return;
    }
  }
};

/**
 * Deletes the upload `uploadId` as `person` may (`deletionOf`): removes
 * it (`removeUpload`), or erases it for good. Anyone else who may read it
 * is refused, audited, as `brain.upload_not_allowed`.
 *
 * Erasing: its key erased in the Brain, every version, then its row
 * forgotten, with `brain.upload.deleted`, once however many deletes ran
 * at once. An erasure that failed is recorded
 * (`brain.upload.delete_failed`) and leaves the upload as it was, to
 * delete again: the erasure is safe to repeat.
 *
 * An upload for its uploader alone may be the file of a document they
 * shared in the onboarding (onboarding/documents.ts), whose ID it shares:
 * deleting it is that admin's hard delete, so what was read from it goes
 * too, the reading and every drawing made with it (the store's
 * `forgetDocuments`). So every such delete asks the onboarding's store,
 * which answers 0 at once, writing nothing and waiting for nothing, for
 * any upload that isn't a document its uploader shared. A forget that
 * fails is recorded as a failed erasure is, and leaves the row for the
 * next delete to finish.
 */
export const deleteBrainUpload = async (
  env: Env,
  person: Identity,
  uploadId: unknown
): Promise<void> => {
  const member = await memberNow(env, person);
  const row = await reachableUpload(env, member, uploadId, mayReach);
  const db = drizzle(env.DB);
  const actor = actorOf(person);
  const target = { type: "brain_upload", id: row.id };
  const deletion = deletionOf(member, row);
  if (deletion === null) {
    // A shared upload, asked of by one of its readers who isn't its
    // uploader or an admin.
    await auditedBatch(env, db, [
      outboxed(db, {
        actor,
        target,
        action: "brain.upload.refused",
        detail: { reason: "not_allowed", readers: row.readers },
      }),
    ]);
    throw brainUploadErrors.create("brain.upload_not_allowed");
  }
  if (deletion === "remove") {
    await removeUpload(env, member, row);
    return;
  }
  // One event, of how it ended, written before the person is answered.
  try {
    await eraseSource(env, {
      source: uploadSource(row.id),
      readers: sourceReadersOf(row),
      reason: "deleted",
    });
    if (row.readers === "me") {
      await onboardingStore(env).forgetDocuments(
        [row.id],
        actor,
        row.uploadedBy
      );
    }
    // Before the row goes, so a delete that fails here leaves the row,
    // naming the files, for the next delete to finish.
    await deleteBrainUploadFiles(env, row.id);
  } catch (error) {
    await auditedBatch(env, db, [
      outboxed(db, {
        actor,
        target,
        action: "brain.upload.delete_failed",
        detail: { readers: row.readers },
      }),
    ]);
    throw error;
  }
  await forgetErased(env, actor, row.id);
  // Again once the row is gone: a file an add kept meanwhile, after the
  // delete above, is deleted here, or by that add's own check (`keepFile`).
  // The upload is erased by now, so a failure is logged, not answered.
  try {
    await deleteBrainUploadFiles(env, row.id);
  } catch (error) {
    log.warn("brain.upload.files_left", {
      uploadId: row.id,
      errorName: errorName(error),
    });
  }
};

/** How many shared uploads one page of an admin's listing holds. */
const sharedPageSize = 50;

const sharedAfterSchema = z.strictObject({
  uploadedAt: z.iso.datetime(),
  id: uploadIdSchema,
});

/**
 * For an admin: a page of the uploads shared with a team or everyone,
 * newest first, after `afterInput` (where the page before ended): each by
 * who may read it, who uploaded it and when, when its uploader removed
 * it, and by its file's name when they may read it (never once removed),
 * so they can erase one they may not read. Never an upload one person
 * alone may read, and never any text. Refused (`role.forbidden`) for anyone else. Each
 * page asked is audited once, with how many it listed.
 */
export const sharedUploadsFor = async (
  env: Env,
  person: Identity,
  afterInput: unknown
): Promise<BrainSharedUploadPage> => {
  const member = await memberNow(env, person);
  if (!isAdmin(member.role)) {
    throw roleErrors.create("role.forbidden");
  }
  const after =
    afterInput === undefined || afterInput === null
      ? undefined
      : brainUploadErrors.parse(
          "brain.upload_not_found",
          sharedAfterSchema,
          afterInput
        );
  const db = drizzle(env.DB);
  const rows = await db
    .select({
      upload: brainUploads,
      teamName: teams.name,
      uploaderName: users.name,
      createdAt: brainUploads.createdAt,
    })
    .from(brainUploads)
    .innerJoin(users, eq(users.id, brainUploads.uploadedBy))
    .leftJoin(teams, eq(teams.id, brainUploads.teamId))
    .where(
      and(
        // Written out, not bound, so it is the condition of
        // `brain_uploads_shared_idx`, and the page after `after` one row
        // value, so the index seeks to it: each page reads its own rows.
        sql`${brainUploads.readers} <> 'me'`,
        after === undefined
          ? undefined
          : sql`(${brainUploads.createdAt}, ${brainUploads.id}) < (${new Date(after.uploadedAt).getTime()}, ${after.id})`
      )
    )
    .orderBy(desc(brainUploads.createdAt), desc(brainUploads.id))
    .limit(sharedPageSize + 1);
  // Shown by name only to an admin who may read it: a team's upload is
  // its members' alone, its name too.
  const page = rows.slice(0, sharedPageSize);
  await auditedBatch(env, db, [
    outboxed(db, {
      actor: actorOf(person),
      target: { type: "brain_uploads", id: "shared" },
      action: "brain.upload.listed",
      detail: { count: page.length },
    }),
  ]);
  const last = page.at(-1)?.upload;
  return {
    uploads: page.map(({ upload, teamName, uploaderName }) => ({
      source: uploadSource(upload.id),
      name: mayRead(member, upload) ? upload.name : null,
      readers: readersOf(upload),
      teamName,
      uploaderName,
      uploadedAt: upload.createdAt.toISOString(),
      removedAt: upload.removedAt?.toISOString() ?? null,
    })),
    next:
      rows.length > sharedPageSize && last !== undefined
        ? { uploadedAt: last.createdAt.toISOString(), id: last.id }
        : null,
  };
};

/**
 * The uploader's name while they are an active member, else null, as a
 * column of a statement that joins `users` on the uploader.
 */
const activeNameOf = (env: Pick<Env, "SIGN_IN">) =>
  sql<
    string | null
  >`CASE WHEN ${activeMember(env, brainUploads.uploadedBy)} THEN ${users.name} END`;

/**
 * Who may read each of the uploads `uploadIds` that is shared with a team
 * or everyone, with the team's name (null for a team since deleted), and
 * who uploaded it: their ID, and their name while they are an active
 * member (null once they aren't: someone removed or erased is never
 * named). For the Sources and Documents pages, of a source the person
 * was already listed, so it says nothing of an upload they may not read.
 * One read, however many.
 */
export const sharedReadersOf = async (
  env: Pick<Env, "DB" | "SIGN_IN">,
  uploadIds: readonly string[]
): Promise<
  Map<
    string,
    {
      readers: "team" | "everyone";
      teamId: string | null;
      teamName: string | null;
      uploadedBy: string;
      uploaderName: string | null;
    }
  >
> => {
  if (uploadIds.length === 0) {
    return new Map();
  }
  const rows = await drizzle(env.DB)
    .select({
      id: brainUploads.id,
      readers: brainUploads.readers,
      teamId: brainUploads.teamId,
      teamName: teams.name,
      uploadedBy: brainUploads.uploadedBy,
      uploaderName: activeNameOf(env),
    })
    .from(brainUploads)
    .leftJoin(teams, eq(teams.id, brainUploads.teamId))
    .leftJoin(users, eq(users.id, brainUploads.uploadedBy))
    .where(
      and(
        inList(brainUploads.id, uploadIds),
        sql`${brainUploads.readers} <> 'me'`
      )
    );
  return new Map(
    rows.flatMap(({ id, readers, ...rest }) =>
      readers === "me" ? [] : [[id, { readers, ...rest }] as const]
    )
  );
};

/** How many uploads one page of what others shared holds. */
const sharedWithMePageSize = 50;

/**
 * A page of the uploads others shared with `person`, newest first, after
 * `afterInput` (where the page before ended): only those shared with
 * everyone or with a team they are in now (`readableBySql`, as
 * `mayRead`), in use, and in the Brain already (its first version
 * landed), each by its file's name, who made it, who may read it and
 * when it was shared. Read on `brain_uploads_shared_idx`, so a page reads
 * the shared rows down to its own and never anyone's own uploads. Not
 * audited, as no read of what a person may read is (brain-sources-rpc.ts).
 */
export const sharedWithMeFor = async (
  env: Env,
  person: Identity,
  afterInput: unknown
): Promise<BrainSharedWithMePage> => {
  const after =
    afterInput === undefined || afterInput === null
      ? undefined
      : brainUploadErrors.parse(
          "brain.upload_not_found",
          sharedAfterSchema,
          afterInput
        );
  const db = drizzle(env.DB);
  const rows = await db
    .select({
      id: brainUploads.id,
      name: brainUploads.name,
      readers: brainUploads.readers,
      teamId: brainUploads.teamId,
      teamName: teams.name,
      uploaderName: activeNameOf(env),
      createdAt: brainUploads.createdAt,
    })
    .from(brainUploads)
    .leftJoin(users, eq(users.id, brainUploads.uploadedBy))
    .leftJoin(teams, eq(teams.id, brainUploads.teamId))
    .where(
      and(
        // Written out, not bound, so it is the condition of
        // `brain_uploads_shared_idx`; the page after `after` one row value.
        sql`${brainUploads.readers} <> 'me'`,
        after === undefined
          ? undefined
          : sql`(${brainUploads.createdAt}, ${brainUploads.id}) < (${new Date(after.uploadedAt).getTime()}, ${after.id})`,
        sql`${brainUploads.uploadedBy} <> ${person.userId}`,
        isNull(brainUploads.removedAt),
        sql`${brainUploads.version} > 0`,
        readableBySql(db, person.userId)
      )
    )
    .orderBy(desc(brainUploads.createdAt), desc(brainUploads.id))
    .limit(sharedWithMePageSize + 1);
  const page = rows.slice(0, sharedWithMePageSize);
  const last = page.at(-1);
  return {
    uploads: page.flatMap(
      ({ id, name, readers, teamId, teamName, uploaderName, createdAt }) =>
        // A shared upload in use always has its name, and a team's its
        // team (`brain_uploads_team_named`): the check keeps the types
        // honest, never a row.
        readers === "me" || name === null
          ? []
          : [
              {
                source: uploadSource(id),
                name,
                madeBy: uploaderName,
                scope:
                  readers === "team" && teamId !== null
                    ? { kind: "team" as const, teamId, teamName }
                    : { kind: "company" as const },
                uploadedAt: createdAt.toISOString(),
              },
            ]
    ),
    next:
      rows.length > sharedWithMePageSize && last !== undefined
        ? { uploadedAt: last.createdAt.toISOString(), id: last.id }
        : null,
  };
};

/** Who uploaded an upload, as `uploadersOf` names them. */
export interface Uploader {
  uploadId: string;
  userId: string;
  name: string;
}

/**
 * Of the uploads `uploadIds`, those whose uploader `reader` may be told
 * (brain-recall.ts `whoKnowsFor`), with who uploaded each: read in the
 * one statement that checks each again, so none is told on the strength
 * of what the reader may not read or of a person no longer here. Only an
 * upload in use (not removed, its removal in the Brain owed or not);
 * shared with everyone, or with a team both the reader (`reader.person`,
 * as their teams read; none when they read as the company alone) and its
 * uploader are in now (one who left it is no longer named for what they
 * may not read); never one its uploader alone reads; and only while its
 * uploader is an active member now: an erased or removed person is never
 * named.
 */
export const uploadersOf = async (
  env: Env,
  uploadIds: readonly string[],
  reader: { person: string | null }
): Promise<Uploader[]> => {
  if (uploadIds.length === 0) {
    return [];
  }
  const db = drizzle(env.DB);
  /** That `userId` is in the upload's team now. */
  const inUploadsTeam = (userId: string | SQLiteColumn) =>
    exists(
      db
        .select({ one: sql`1` })
        .from(teamMembers)
        .innerJoin(teams, eq(teams.id, teamMembers.teamId))
        .where(
          and(
            eq(teamMembers.teamId, brainUploads.teamId),
            eq(teamMembers.userId, userId),
            eq(teams.organizationId, organizationId)
          )
        )
    );
  return await db
    .select({
      uploadId: brainUploads.id,
      userId: brainUploads.uploadedBy,
      name: users.name,
    })
    .from(brainUploads)
    .innerJoin(users, eq(users.id, brainUploads.uploadedBy))
    .where(
      and(
        inList(brainUploads.id, uploadIds),
        isNull(brainUploads.removedAt),
        // The reader's access, again: the Brain found these as this reader
        // already, and filters inside its own search, so this second layer
        // only holds the answer to the same reader should the Brain's
        // answer and these rows ever disagree. `readers = 'me'` is
        // neither: what only one person may read is never evidence for
        // anyone else.
        or(
          eq(brainUploads.readers, "everyone"),
          reader.person === null
            ? undefined
            : and(
                eq(brainUploads.readers, "team"),
                inUploadsTeam(reader.person),
                inUploadsTeam(brainUploads.uploadedBy)
              )
        ),
        activeMember(env, brainUploads.uploadedBy)
      )
    );
};
