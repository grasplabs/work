import { sha256HexOfBytes, toBase64 } from "@grasp-os/shared/encoding";
import {
  labRecording,
  labRecordingClipFrames,
  labRecordingFrameBytes,
  labRecordingMaxBytes,
} from "@grasp-os/shared/interview-lab";
import type { LabRecordingClip } from "@grasp-os/shared/interview-lab";
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  lte,
  min,
  sql,
  sum,
} from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { audioClips } from "./db/schema.ts";

const riffTag = 0x52_49_46_46;
const waveTag = 0x57_41_56_45;
const fmtTag = 0x66_6d_74_20;
const dataTag = 0x64_61_74_61;
const pcmFormat = 1;
const fmtBytes = 16;
const cleanupDelay = 120_000;
const { sampleRate, channels, bitsPerSample, headerBytes } = labRecording;
// One call's recording: an hour, in at most 720 ten-second clips.
const maxClips = 720;
const maxRecordedMs = 3_600_000;

// Accept only the recorder's fixed PCM layout: stereo, 16 kHz, 16-bit.
// No alternate formats, embedded metadata, partial frames, trailing data
// or claimed durations.
const pcm = (wav: ArrayBuffer) => {
  const view = new DataView(wav);
  const bytes = wav.byteLength;
  if (bytes <= headerBytes || bytes > labRecordingMaxBytes) {
    return null;
  }
  const frames = (bytes - headerBytes) / labRecordingFrameBytes;
  if (
    view.getUint32(0) !== riffTag ||
    view.getUint32(4, true) !== bytes - 8 ||
    view.getUint32(8) !== waveTag ||
    view.getUint32(12) !== fmtTag ||
    view.getUint32(16, true) !== fmtBytes ||
    view.getUint16(20, true) !== pcmFormat ||
    view.getUint16(22, true) !== channels ||
    view.getUint32(24, true) !== sampleRate ||
    view.getUint32(28, true) !== sampleRate * labRecordingFrameBytes ||
    view.getUint16(32, true) !== labRecordingFrameBytes ||
    view.getUint16(34, true) !== bitsPerSample ||
    view.getUint32(36) !== dataTag ||
    view.getUint32(40, true) !== bytes - headerBytes ||
    !Number.isInteger(frames) ||
    frames > labRecordingClipFrames
  ) {
    return null;
  }
  return {
    channels,
    bytes,
    durationMs: Math.ceil((frames * 1000) / sampleRate),
  } as const;
};

const boundedWav = async (request: Request) => {
  if (
    !request.body ||
    Number(request.headers.get("content-length")) > labRecordingMaxBytes
  ) {
    await request.body?.cancel();
    return null;
  }
  const buffer = new Uint8Array(labRecordingMaxBytes);
  let length = 0;
  for await (const chunk of request.body) {
    if (
      !(chunk instanceof Uint8Array) ||
      length + chunk.byteLength > labRecordingMaxBytes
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

// Everything that could identify a clip, erased at once when it goes.
const erased = {
  interviewId: null,
  clipId: null,
  attempt: null,
  channels: null,
  durationMs: null,
  sizeBytes: null,
  sha256: null,
  recordedAt: null,
  status: "deleting",
} as const;

// A pending write already consumes its quota and has a durable deletion
// deadline. Only a successful put and a fresh consent check can clear it.
// Each attempt has its own object key so late puts cannot clobber retries.
export class ResearchAudio {
  readonly #db: DrizzleSqliteDODatabase;

  constructor(db: DrizzleSqliteDODatabase) {
    this.#db = db;
  }

  clips(interview: string): LabRecordingClip[] {
    return this.#db
      .select({
        id: audioClips.clipId,
        at: audioClips.recordedAt,
        durationMs: audioClips.durationMs,
        bytes: audioClips.sizeBytes,
        channels: audioClips.channels,
      })
      .from(audioClips)
      .where(
        and(
          eq(audioClips.interviewId, interview),
          eq(audioClips.status, "stored")
        )
      )
      .orderBy(asc(audioClips.recordedAt), asc(audioClips.clipId))
      .all()
      .flatMap(({ id, at, durationMs, bytes, channels: stored }) =>
        id === null ||
        at === null ||
        durationMs === null ||
        bytes === null ||
        (stored !== 1 && stored !== 2)
          ? []
          : [{ id, at, durationMs, bytes, channels: stored }]
      );
  }

  /** A new call needs room for a full clip. Count pending uploads as well as saved clips. */
  hasRoom(
    interview: string,
    durationMs: number = labRecording.clipMs
  ): boolean {
    const used = this.#db
      .select({
        clips: count(),
        duration: sql<number>`total(${audioClips.durationMs})`,
      })
      .from(audioClips)
      .where(eq(audioClips.interviewId, interview))
      .get();
    return (
      !used ||
      (used.clips < maxClips && used.duration + durationMs <= maxRecordedMs)
    );
  }

  reserve(
    interview: string,
    attempt: number,
    clip: LabRecordingClip,
    digest: string
  ) {
    const existing = this.#db
      .select({
        at: audioClips.recordedAt,
        sha256: audioClips.sha256,
        status: audioClips.status,
      })
      .from(audioClips)
      .where(
        and(
          eq(audioClips.interviewId, interview),
          eq(audioClips.clipId, clip.id)
        )
      )
      .get();
    if (existing) {
      return existing.status === "stored" &&
        existing.sha256 === digest &&
        existing.at === clip.at
        ? 204
        : 409;
    }
    if (!this.hasRoom(interview, clip.durationMs)) {
      // Older interview tabs treat 429 as permission to continue without audio.
      return 422;
    }
    const key = crypto.randomUUID();
    this.#db
      .insert(audioClips)
      .values({
        objectKey: key,
        interviewId: interview,
        clipId: clip.id,
        attempt,
        status: "pending",
        channels: clip.channels,
        durationMs: clip.durationMs,
        sizeBytes: clip.bytes,
        sha256: digest,
        recordedAt: clip.at,
        cleanupAt: Date.now() + cleanupDelay,
      })
      .run();
    return key;
  }

  commit(key: string) {
    return (
      this.#db
        .update(audioClips)
        .set({ status: "stored", cleanupAt: null })
        .where(
          and(
            eq(audioClips.objectKey, key),
            eq(audioClips.status, "pending"),
            sql`${audioClips.cleanupAt} > ${Date.now()}`
          )
        )
        .returning({ key: audioClips.objectKey })
        .get() !== undefined
    );
  }

  // Forget identifying metadata immediately. An interrupted or uncertain
  // put keeps its delayed sweep even if removal races the network write.
  remove(interview: string, attempt: number | null = null) {
    this.#db
      .update(audioClips)
      .set({
        ...erased,
        cleanupAt: sql`coalesce(${audioClips.cleanupAt}, ${Date.now()})`,
      })
      .where(
        and(
          eq(audioClips.interviewId, interview),
          attempt === null ? undefined : eq(audioClips.attempt, attempt)
        )
      )
      .run();
  }

  recordedMs(interview: string): number {
    return (
      Number(
        this.#db
          .select({ duration: sum(audioClips.durationMs) })
          .from(audioClips)
          .where(
            and(
              eq(audioClips.interviewId, interview),
              eq(audioClips.status, "stored")
            )
          )
          .get()?.duration
      ) || 0
    );
  }

  discard(key: string, uncertain: boolean) {
    const cleanupAt = Date.now() + (uncertain ? cleanupDelay : 0);
    this.#db
      .insert(audioClips)
      .values({ objectKey: key, ...erased, cleanupAt })
      .onConflictDoUpdate({
        target: audioClips.objectKey,
        set: { ...erased, cleanupAt },
      })
      .run();
  }

  /** When the next clip's object is due for deletion, if any is. */
  nextCleanup(): number | null {
    return (
      this.#db
        .select({ at: min(audioClips.cleanupAt) })
        .from(audioClips)
        .where(isNotNull(audioClips.cleanupAt))
        .get()?.at ?? null
    );
  }

  /**
   * Deletes the objects of clips past their deadline. Claims a batch and
   * moves its deadline on before leaving SQLite, so a failed delete or an
   * eviction retries later rather than exhausting the alarm's retries.
   */
  async clean(bucket?: R2Bucket) {
    const now = Date.now();
    const retry = now + cleanupDelay;
    const due = this.#db
      .select({ key: audioClips.objectKey })
      .from(audioClips)
      .where(lte(audioClips.cleanupAt, now))
      .orderBy(asc(audioClips.cleanupAt))
      .limit(1000);
    const keys = this.#db
      .update(audioClips)
      .set({ ...erased, cleanupAt: retry })
      .where(inArray(audioClips.objectKey, due))
      .returning({ key: audioClips.objectKey })
      .all()
      .map(({ key }) => key);
    if (!keys.length || !bucket) {
      return;
    }
    try {
      await bucket.delete(keys);
    } catch {
      console.error("research.audio_cleanup_failed");
      return;
    }
    // A put completing during deletion requeues its key for immediate
    // cleanup, which moves its deadline off this batch's.
    this.#db
      .delete(audioClips)
      .where(
        and(
          eq(audioClips.cleanupAt, retry),
          sql`${audioClips.objectKey} IN (SELECT value FROM json_each(${JSON.stringify(keys)}))`
        )
      )
      .run();
  }

  async read(bucket: R2Bucket, interview: string, clip: string) {
    const stored = () =>
      and(
        eq(audioClips.interviewId, interview),
        eq(audioClips.clipId, clip),
        eq(audioClips.status, "stored")
      );
    const found = this.#db
      .select({
        key: audioClips.objectKey,
        bytes: audioClips.sizeBytes,
        sha256: audioClips.sha256,
      })
      .from(audioClips)
      .where(stored())
      .get();
    if (!found) {
      return null;
    }
    const object = await bucket.get(found.key);
    if (object?.size !== found.bytes) {
      return null;
    }
    const wav = await object.arrayBuffer();
    if ((await sha256HexOfBytes(wav)) !== found.sha256) {
      return null;
    }
    // Discard can remove this call during playback without revoking consent.
    const available = this.#db
      .select({ key: audioClips.objectKey })
      .from(audioClips)
      .where(and(eq(audioClips.objectKey, found.key), stored()))
      .get();
    return available ? toBase64(new Uint8Array(wav)) : null;
  }
}
