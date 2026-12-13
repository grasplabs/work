import { sha256HexOfBytes, toBase64 } from "@grasp-os/shared/encoding";
import type { LabRecordingClip } from "@grasp-os/shared/interview-lab";
import { z } from "zod";

const riffTag = 0x52_49_46_46;
const waveTag = 0x57_41_56_45;
const fmtTag = 0x66_6d_74_20;
const dataTag = 0x64_61_74_61;
const sampleRate = 16_000;
const cleanupDelay = 120_000;
const maxBytes = 44 + 10 * sampleRate * 4;

// Accept only the recorder's fixed PCM layout. No alternate formats,
// embedded metadata, partial frames, trailing data or claimed durations.
const pcm = (wav: ArrayBuffer) => {
  const view = new DataView(wav);
  const bytes = wav.byteLength;
  if (bytes <= 44 || bytes > maxBytes) {
    return null;
  }
  const channels = view.getUint16(22, true);
  const frame = channels * 2;
  const samples = (bytes - 44) / frame;
  if (
    view.getUint32(0) !== riffTag ||
    view.getUint32(4, true) !== bytes - 8 ||
    view.getUint32(8) !== waveTag ||
    view.getUint32(12) !== fmtTag ||
    view.getUint32(16, true) !== 16 ||
    view.getUint16(20, true) !== 1 ||
    (channels !== 1 && channels !== 2) ||
    view.getUint32(24, true) !== sampleRate ||
    view.getUint32(28, true) !== sampleRate * frame ||
    view.getUint16(32, true) !== frame ||
    view.getUint16(34, true) !== 16 ||
    view.getUint32(36) !== dataTag ||
    view.getUint32(40, true) !== bytes - 44 ||
    !Number.isInteger(samples) ||
    samples > sampleRate * 10
  ) {
    return null;
  }
  return { channels, bytes, durationMs: Math.ceil(samples / 16) } as const;
};

const boundedWav = async (request: Request) => {
  if (
    !request.body ||
    Number(request.headers.get("content-length")) > maxBytes
  ) {
    await request.body?.cancel();
    return null;
  }
  const buffer = new Uint8Array(maxBytes);
  let length = 0;
  for await (const chunk of request.body) {
    if (
      !(chunk instanceof Uint8Array) ||
      length + chunk.byteLength > maxBytes
    ) {
      return null;
    }
    buffer.set(chunk, length);
    length += chunk.byteLength;
  }
  return buffer.buffer.slice(0, length);
};

export interface Upload {
  clip: LabRecordingClip;
  pass: string;
  wav: ArrayBuffer;
}

export const readUpload = async (
  request: Request
): Promise<Upload | 400 | 413> => {
  const id = z.uuidv4().safeParse(request.headers.get("x-clip-id"));
  const at = request.headers.get("x-clip-time") ?? "";
  const pass = request.headers.get("x-voice-pass") ?? "";
  if (!id.success || !/^\d{13}$/u.test(at) || !/^[\w-]{43}$/u.test(pass)) {
    return 400;
  }
  const wav = await boundedWav(request);
  if (!wav) {
    return 413;
  }
  const format = pcm(wav);
  return format
    ? { clip: { ...format, id: id.data, at: Number(at) }, pass, wav }
    : 400;
};

// A pending write already consumes its quota and has a durable deletion
// deadline. Only a successful put and a fresh consent check can clear it.
// Each attempt has its own object key so late puts cannot clobber retries.
export class ResearchAudio {
  readonly #sql: SqlStorage;
  constructor(sql: SqlStorage) {
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS audio(
      key TEXT PRIMARY KEY, interview TEXT, attempt INTEGER, id TEXT, at INTEGER, durationMs INTEGER,
      bytes INTEGER, channels INTEGER, digest TEXT, cleanup INTEGER,
      UNIQUE(interview,id)
    );
    CREATE INDEX IF NOT EXISTS audio_cleanup ON audio(cleanup) WHERE cleanup IS NOT NULL;`);
  }

  clips(interview: string) {
    return this.#sql
      .exec<LabRecordingClip & Record<string, SqlStorageValue>>(
        "SELECT id,at,durationMs,bytes,channels FROM audio WHERE interview=? AND cleanup IS NULL ORDER BY at,id",
        interview
      )
      .toArray();
  }

  reserve(
    interview: string,
    attempt: number,
    clip: LabRecordingClip,
    digest: string
  ) {
    const [existing] = this.#sql
      .exec<{ at: number; digest: string; cleanup: number | null }>(
        "SELECT at,digest,cleanup FROM audio WHERE interview=? AND id=?",
        interview,
        clip.id
      )
      .toArray();
    if (existing) {
      return existing.cleanup === null &&
        existing.digest === digest &&
        existing.at === clip.at
        ? 204
        : 409;
    }
    const used = this.#sql
      .exec<{ clips: number; duration: number }>(
        "SELECT count(*) AS clips, total(durationMs) AS duration FROM audio WHERE interview=?",
        interview
      )
      .one();
    if (used.clips >= 720 || used.duration + clip.durationMs > 3_600_000) {
      return 429;
    }
    const key = crypto.randomUUID();
    this.#sql.exec(
      "INSERT INTO audio VALUES(?,?,?,?,?,?,?,?,?,?)",
      key,
      interview,
      attempt,
      clip.id,
      clip.at,
      clip.durationMs,
      clip.bytes,
      clip.channels,
      digest,
      Date.now() + cleanupDelay
    );
    return key;
  }

  commit(key: string) {
    return (
      this.#sql.exec(
        "UPDATE audio SET cleanup=NULL WHERE key=? AND interview IS NOT NULL AND cleanup>?",
        key,
        Date.now()
      ).rowsWritten === 1
    );
  }

  // Forget identifying metadata immediately. An interrupted or uncertain
  // put keeps its delayed sweep even if removal races the network write.
  remove(interview: string, attempt: number | null = null) {
    this.#sql.exec(
      "UPDATE audio SET interview=NULL,attempt=NULL,id=NULL,at=NULL,durationMs=NULL,bytes=NULL,channels=NULL,digest=NULL,cleanup=coalesce(cleanup,?) WHERE interview=? AND (? IS NULL OR attempt=?)",
      Date.now(),
      interview,
      attempt,
      attempt
    );
  }

  recordedMs(interview: string) {
    return this.#sql
      .exec<{ duration: number }>(
        "SELECT total(durationMs) AS duration FROM audio WHERE interview=? AND cleanup IS NULL",
        interview
      )
      .one().duration;
  }

  discard(key: string, uncertain: boolean) {
    this.#sql.exec(
      "INSERT OR REPLACE INTO audio(key,cleanup) VALUES(?,?)",
      key,
      Date.now() + (uncertain ? cleanupDelay : 0)
    );
  }

  async clean(arm: () => void, bucket?: R2Bucket) {
    // Claim a batch and schedule its retry before leaving SQLite. A failed
    // delete or eviction must not exhaust the platform's alarm retries.
    const now = Date.now();
    const retry = now + cleanupDelay;
    const keys = this.#sql
      .exec<{ key: string }>(
        `UPDATE audio SET interview=NULL,attempt=NULL,id=NULL,at=NULL,durationMs=NULL,bytes=NULL,channels=NULL,digest=NULL,cleanup=?
         WHERE key IN (SELECT key FROM audio WHERE cleanup<=? ORDER BY cleanup LIMIT 1000)
         RETURNING key`,
        retry,
        now
      )
      .toArray()
      .map(({ key }) => key);
    if (!keys.length) {
      return;
    }
    arm();
    if (!bucket) {
      return;
    }
    try {
      await bucket.delete(keys);
    } catch {
      return;
    }
    // A put completing during deletion requeues its key for immediate cleanup.
    this.#sql.exec(
      "DELETE FROM audio WHERE cleanup=? AND key IN (SELECT value FROM json_each(?))",
      retry,
      JSON.stringify(keys)
    );
  }

  async read(bucket: R2Bucket, interview: string, id: string) {
    const [clip] = this.#sql
      .exec<{ key: string; bytes: number; digest: string }>(
        "SELECT key,bytes,digest FROM audio WHERE interview=? AND id=? AND cleanup IS NULL",
        interview,
        id
      )
      .toArray();
    if (!clip) {
      return null;
    }
    const object = await bucket.get(clip.key);
    if (object?.size !== clip.bytes) {
      return null;
    }
    const wav = await object.arrayBuffer();
    if ((await sha256HexOfBytes(wav)) !== clip.digest) {
      return null;
    }
    // Discard can remove this call during playback without revoking consent.
    const [available] = this.#sql
      .exec("SELECT key FROM audio WHERE key=? AND cleanup IS NULL", clip.key)
      .toArray();
    return available ? toBase64(new Uint8Array(wav)) : null;
  }
}
