import { chunkBytes } from "@grasp-os/shared/chunks";
import {
  attachmentLimits,
  attachmentsSchema,
} from "@grasp-os/shared/connector-attachments";
import type {
  AttachmentBytes,
  AttachmentEntry,
} from "@grasp-os/shared/connector-attachments";
import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";

// A file ID alone grants nothing. Only the personal Workspace that issued it
// can look up the bytes, and only through the same item and draft revision.
// Keep the manifest separate so expiry never reads a mailbox's worth of bytes.
// Every change below runs synchronously in the Workspace's storage transaction.

interface Draft {
  itemId: string;
  revision: string;
}

interface StoredFile {
  id: string;
  entry: AttachmentEntry;
  expires: number;
}

interface Manifest {
  key: string;
  revision: string;
  files: StoredFile[];
}

export interface ReplyFiles {
  entries: AttachmentEntry[];
  bytes: AttachmentBytes;
}

const prefix = "home-attachments:";
export const attachmentLifetime = 24 * 60 * 60 * 1000;

const parts = ({ id, entry }: StoredFile) =>
  Array.from({ length: Math.ceil(entry.size / chunkBytes) }, (_, index) => ({
    key: `home-part:${id}:${index}`,
    offset: index * chunkBytes,
  }));

const discard = (kv: SyncKvStorage, file: StoredFile) => {
  for (const part of parts(file)) {
    kv.delete(part.key);
  }
};

const keep = (
  kv: SyncKvStorage,
  key: string,
  manifest: Manifest,
  wanted: (file: StoredFile) => boolean
) => {
  const files = manifest.files.filter((file) => {
    if (wanted(file)) {
      return true;
    }
    discard(kv, file);
    return false;
  });
  if (files.length === 0) {
    kv.delete(key);
  } else if (files.length !== manifest.files.length) {
    kv.put(key, { ...manifest, files });
  }
  return files;
};

/** Remove expired files and any drafts that left the brief. Return the next expiry. */
export const pruneAttachments = (
  kv: SyncKvStorage,
  now: number,
  retain?: (cardKey: string) => boolean
) => {
  let next = Number.POSITIVE_INFINITY;
  for (const [key, manifest] of kv.list<Manifest>({ prefix })) {
    const live = retain?.(manifest.key) ?? true;
    const files = keep(kv, key, manifest, (file) => live && file.expires > now);
    for (const file of files) {
      next = Math.min(next, file.expires);
    }
  }
  return next;
};

export const storeAttachment = (
  kv: SyncKvStorage,
  { itemId, revision }: Draft,
  cardKey: string,
  entry: AttachmentEntry,
  bytes: Uint8Array,
  expires: number
) => {
  const key = prefix + itemId;
  const previous = kv.get<Manifest>(key);
  const now = Date.now();
  const files =
    previous === undefined
      ? []
      : keep(
          kv,
          key,
          previous,
          (file) => previous.revision === revision && file.expires > now
        );
  if (
    !attachmentsSchema.safeParse([...files.map((file) => file.entry), entry])
      .success
  ) {
    throw homePreferencesErrors.create("home.attachment_limit");
  }
  const id = crypto.randomUUID();
  const file = { id, entry, expires };
  // Each SQLite-backed KV value must fit in one row.
  for (const part of parts(file)) {
    kv.put(part.key, bytes.slice(part.offset, part.offset + chunkBytes));
  }
  kv.put(key, { key: cardKey, revision, files: [...files, file] });
  return { attachmentId: id, name: entry.name };
};

export const removeAttachments = (
  kv: SyncKvStorage,
  { itemId, revision }: { itemId: string; revision?: string },
  id?: string
) => {
  const key = prefix + itemId;
  const manifest = kv.get<Manifest>(key);
  if (manifest && (revision === undefined || manifest.revision === revision)) {
    keep(kv, key, manifest, (file) => id !== undefined && file.id !== id);
  }
};

const missing = () => homePreferencesErrors.create("home.attachment_missing");

export const readAttachments = (
  kv: SyncKvStorage,
  { itemId, revision }: Draft,
  ids: readonly string[]
): ReplyFiles => {
  const manifest = kv.get<Manifest>(prefix + itemId);
  const now = Date.now();

  if (
    manifest?.revision !== revision ||
    ids.length > attachmentLimits.files ||
    new Set(ids).size !== ids.length
  ) {
    throw missing();
  }
  const files = ids.map((id) => {
    const file = manifest.files.find((each) => each.id === id);
    if (!file || file.expires <= now) {
      throw missing();
    }
    return file;
  });
  const entries = attachmentsSchema.safeParse(files.map((file) => file.entry));
  if (!entries.success) {
    throw missing();
  }
  const bytes: AttachmentBytes = {};
  for (const file of files) {
    const data = new Uint8Array(file.entry.size);
    for (const part of parts(file)) {
      const chunk = kv.get<Uint8Array>(part.key);
      if (chunk?.length !== Math.min(chunkBytes, data.length - part.offset)) {
        throw missing();
      }
      data.set(chunk, part.offset);
    }
    bytes[file.entry.sha256] = data;
  }
  return { entries: entries.data, bytes };
};
