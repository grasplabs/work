import { deadline } from "@grasp-os/shared/deadline";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { isolateBase, withNode } from "@grasp-os/shared/runtime";
import { transcriptSchema } from "@grasp-os/shared/transcripts";
import type { TranscriptInput } from "@grasp-os/shared/transcripts";
import {
  uploadErrors,
  uploadMaxBytes,
  uploadTypes,
} from "@grasp-os/shared/uploads";
import type { UploadMediaType } from "@grasp-os/shared/uploads";
import { tracing } from "cloudflare:workers";
import { z } from "zod";

import { LoadSlots } from "../load-slots.ts";
import type { Slot } from "../load-slots.ts";
import {
  boundedInCore,
  PlatformBoundError,
  platformWallMs,
  runPlatformCode,
  warmThenFresh,
} from "../platform-sandbox.ts";
import {
  functionCapability,
  inOrderReader,
  noPlaceOf,
} from "../sandbox-session.ts";
import { sessionHost } from "../sandboxed.ts";
import { extractedPart, extractorAssets } from "./extractor/asset.ts";
import type { ExtractorKind } from "./extractor/asset.ts";
import { markdownMaxBytes, strictUtf8 } from "./extractor/plain-text.ts";
import type { ExtractorWorker } from "./extractor/worker.ts";

// Extracting an uploaded file's text as Markdown. Every upload core reads
// now (into the Brain, a chat's files, the onboarding's documents) goes
// through the local extractor (`localExtractor`), in a sandbox on the
// deployment: nothing is sent out.

// Parser code runs outside core with no bindings, network or subrequests.
// A compromised parser could carry text into the next answer despite
// having no network. Reuse only within one private store and connection.
// Shared files (whose readers can change), uploads and asynchronous PDF.js
// each get a fresh isolate. Reused readers are synchronous, so their parses
// cannot interleave. All file state belongs to the individual call.
//
// Cloudflare lets one request have at most four distinct Dynamic Workers
// with calls in flight (a Durable Object ten, across its requests), and
// a fresh one past that fails. A browser's connection to core is one
// request however many calls it carries, so a person who drops several
// files at once (the onboarding's documents) had core load one Dynamic
// Worker for each at the same time, and the fifth failed as unreadable
// while a second try alone worked. So core extracts at most
// `extractionsAtOnce` files at a time in its own Loader, per isolate and
// so per request too, and an extraction past them waits its turn: each
// file dropped at once gets its turn.
//
// That holds where the runtime enforces the isolate's CPU limit. Plain
// workerd (on-prem) ignores `cpuMs` and runs a process's requests on one
// thread, so a Dynamic Worker core loads itself there holds all of core
// while a parser spins. Threat model on-prem, and how each is closed:
// - A file exhausts a parser (CPU or memory), or takes it over and loops.
//   With `SANDBOX_HOST` bound, the extraction runs on the sandbox host in
//   a session as the platform's other code does (`runPlatformCode`,
//   platform-sandbox.ts), the extractor handed over a chunk at a time as
//   the compiler is, and read the same way: the supervisor kills
//   its process past `extractorCpuMs` of CPU time, its memory cap or
//   `extractorWallMs`. Past its CPU time or memory the upload fails as
//   `upload.too_complex`; past its wall-clock time, or with its process
//   killed from outside, which load can cause, the extractor is
//   unavailable and the extraction is tried again (`PlatformBoundError`'s
//   `own`).
//   Chosen over bounding it here (a size limit doesn't bound how long
//   pdf.js may spin on a small file, and workerd has no worker threads)
//   and over a mechanism of its own: the session already bounds an
//   untrusted isolate's time, memory and answer.
// - Extractions take every sandbox process, starving Apps (or Apps starve
//   uploads). They run as one owner of their own, `platform:extractor`,
//   which the supervisor holds to its per-owner share of the pool like any
//   App. Past it, or with the pool full, the extractor is `busy`, and
//   the person is told to try again: crafted files or busy Apps delay
//   uploads but fail none a free place would read.
// - A crafted file's extractor asks for the file without end. Reads are
//   strictly in order, each from where the last ended, so an extraction
//   reads at most `size / chunkBytes` chunks, rounded up.
// - A deployment off Cloudflare forgets `SANDBOX_HOST`, and parsers run in
//   core unbounded again. Refused, as `sessionHost` refuses App code (the
//   extractor unavailable, retried and then failed), unless the
//   deployment accepts it with `SANDBOX_IN_PROCESS=unbounded`.
// - The extractor's answer is the file's doing: checked here whichever
//   way it ran (`extractedSchema`, `markdownMaxBytes`).

/** A file to extract: its name, its type (by its extension) and itself. */
export interface ExtractInput {
  name: string;
  mediaType: UploadMediaType;
  bytes: Uint8Array;
}

/** A file's text as Markdown, and its transcript when it is one (WebVTT). */
export interface Extracted {
  markdown: string;
  transcript?: TranscriptInput;
}

/**
 * Turns a file into Markdown. Throws an expected error for what no retry
 * changes (`upload.too_complex`, `upload.text_too_large`),
 * `ExtractorUnavailableError` when it couldn't try, and any other error
 * when it couldn't read the file.
 */
export type Extractor = (file: ExtractInput) => Promise<Extracted>;

/**
 * The extractor couldn't be reached, or failed for a moment, before it
 * read the file: trying again may work. `busy` when it had no place for
 * it (the sandbox host's share for it taken or its pool full, or no turn
 * in core's own Loader came in time): nothing about the file.
 */
export class ExtractorUnavailableError extends Error {
  readonly busy: boolean;

  constructor(options?: ErrorOptions & { busy?: boolean }) {
    super(
      options?.busy === true
        ? "The extractor has no place free in the sandbox"
        : "The extractor couldn't be reached",
      options
    );
    this.name = "ExtractorUnavailableError";
    this.busy = options?.busy === true;
  }
}

/**
 * How the extractor's isolate runs: no bindings, no importable env, no
 * network (`globalOutbound: null` and no subrequests), and at most 20 s of
 * CPU. Only the fresh PDF worker adds Node compatibility for PDF.js.
 */
const isolateSettings = {
  ...isolateBase,
  env: {},
  globalOutbound: null,
  limits: { cpuMs: 20_000, subRequests: 0 },
} satisfies Omit<WorkerLoaderWorkerCode, "mainModule" | "modules">;

/**
 * The extractor's module, from core's static assets. They answer unknown
 * paths with the frontend's index.html, so anything but JavaScript means
 * it is missing: a deployment built without it.
 */
const extractorSource = async (
  assets: Fetcher,
  kind: ExtractorKind
): Promise<string> => {
  const response = await assets.fetch(
    `https://assets/${extractorAssets[kind]}`
  );
  const type = response.headers.get("content-type") ?? "";
  if (!(response.ok && type.includes("javascript"))) {
    // A deployment built without it (build-extractor.ts): nothing about
    // the file, so retried, and failed as unexpected once retries run out.
    log.error("extractor.missing", { kind, status: response.status });
    throw new Error("Missing extractor asset");
  }
  return await response.text();
};

/**
 * What the sandbox may answer. Its code is core's, but it runs what it was
 * handed, so its answer is checked like any other input: a transcript as
 * the Brain takes one.
 */
const extractedSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    markdown: z.string(),
    transcript: transcriptSchema.optional(),
  }),
  z.strictObject({
    ok: z.literal(false),
    reason: z.enum(["unreadable", "too_large"]),
  }),
]);

interface ExtractorModule {
  source: string;
  hash?: string;
}

// Cache successful asset reads only. A Loader key includes the actual
// code digest so different releases cannot share an outdated parser.
const sources = new WeakMap<
  Fetcher,
  Partial<Record<ExtractorKind, ExtractorModule>>
>();

const cachedSource = async (
  assets: Fetcher,
  kind: ExtractorKind
): Promise<ExtractorModule> => {
  const cache = sources.get(assets) ?? {};
  sources.set(assets, cache);
  try {
    cache[kind] ??= { source: await extractorSource(assets, kind) };
    return cache[kind];
  } catch (error) {
    throw new ExtractorUnavailableError({ cause: error });
  }
};

const extractorKind = (mediaType: UploadMediaType): ExtractorKind => {
  if (mediaType === uploadTypes.pdf) {
    return "pdf";
  }
  return mediaType === uploadTypes.html ? "html" : "documents";
};

/** What extracting runs as on the sandbox host: an owner of its own. */
const extractorOwner = "platform:extractor";

/** The CPU time an extraction may use: the isolate's limit on Cloudflare. */
const extractorCpuMs = isolateSettings.limits.cpuMs;

/**
 * The wall-clock time an extraction may take on the sandbox host, the
 * file's reads included: well past its CPU time, which bounds the work.
 */
const extractorWallMs = 60_000;

/**
 * How many files core extracts at once in Dynamic Workers of its own, per
 * isolate: half of the four Cloudflare lets a request have in flight, so
 * the request's other Dynamic Workers (an App's call, the compiler) keep
 * room beside them.
 */
export const extractionsAtOnce = 2;

/**
 * How long an extraction waits for its turn in core's own Loader, past
 * which the extractor is busy (`ExtractorUnavailableError`): half a turn's
 * most, so a turn whose request ended without giving it back (it ends by
 * itself then) leaves the extractor busy for a while, never stuck.
 */
export const extractionTurnWaitMs = extractorWallMs / 2;

/**
 * The turns at extracting in core's own Loader: each lasts at most as long
 * as an extraction may take on the sandbox host.
 */
const extractionSlots = new LoadSlots(extractionsAtOnce, extractorWallMs);

/**
 * A turn at extracting in core's own Loader (`extractionSlots`); the
 * extractor busy when none came in time. Each extraction is a taker of its
 * own, under a key of its own: the limit is on Dynamic Workers in flight,
 * whoever asks, and one person's files dropped together wait as anyone's.
 */
const extractionTurn = async (): Promise<Slot> => {
  const wait = deadline(extractionTurnWaitMs);
  try {
    return await extractionSlots.take(crypto.randomUUID(), wait.signal);
  } catch (error) {
    throw new ExtractorUnavailableError({ cause: error, busy: true });
  } finally {
    wait.clear();
  }
};

/** Only Core's confirmed private destination may scope a reusable sync parser. */
interface PrivateSync {
  personId: string;
  connectionId: string;
  beforeRetry: () => void;
}

type Origin = "upload" | "sync" | PrivateSync;

/** What the extractor answers in a Dynamic Worker of core's own, in its turn. */
const extractedInCore = async (
  env: LocalExtractorEnv,
  origin: Origin,
  kind: ExtractorKind,
  bundle: ExtractorModule,
  { mediaType, bytes }: Pick<ExtractInput, "mediaType" | "bytes">
): Promise<unknown> => {
  const turn = await extractionTurn();
  try {
    const loader = quietLoader(env.LOADER, {
      tracing,
      purpose: origin === "upload" ? "extract" : "extractSync",
    });
    const code = {
      mainModule: "extractor.js",
      modules: { "extractor.js": bundle.source },
    };
    const run = async (worker: ReturnType<WorkerLoader["load"]>) =>
      await boundedInCore(
        async () =>
          await worker
            .getEntrypoint<ExtractorWorker>()
            .extract({ mediaType, bytes })
      );
    const fresh = async () =>
      await run(
        loader.load({
          ...isolateSettings,
          compatibilityFlags:
            kind === "pdf"
              ? withNode(isolateBase.compatibilityFlags)
              : isolateBase.compatibilityFlags,
          ...code,
        })
      );
    if (
      typeof origin === "string" ||
      env.RUNTIME_PROFILE !== "cloudflare" ||
      kind === "pdf" ||
      // Large DOMs can consume much more heap than their source bytes.
      (kind === "html" && bytes.byteLength > markdownMaxBytes)
    ) {
      return await fresh();
    }
    const scope = await sha256Hex(
      JSON.stringify([origin.personId, origin.connectionId])
    );
    bundle.hash ??= await sha256Hex(bundle.source);
    const { hash } = bundle;
    // Memory pressure can come from an earlier file. Confirm it once in
    // isolation before rejecting this file. CPU time is already per call.
    return await warmThenFresh(
      async () =>
        await run(
          loader.kept(
            `extractor:${kind}:${scope}`,
            hash,
            isolateSettings,
            async () => await Promise.resolve(code)
          )
        ),
      async () => {
        origin.beforeRetry();
        return await fresh();
      },
      true
    );
  } catch (error) {
    if (error instanceof PlatformBoundError) {
      throw uploadErrors.create("upload.too_complex");
    }
    throw new ExtractorUnavailableError({ cause: error });
  } finally {
    turn.giveBack();
  }
};

/** What the extractor answers on the sandbox host, in a session. */
const extractedOnHost = async (
  host: Fetcher,
  wallMs: number,
  source: string,
  { mediaType, bytes }: Pick<ExtractInput, "mediaType" | "bytes">
): Promise<unknown> => {
  try {
    return await runPlatformCode(
      host,
      {
        mainModule: "extractor.js",
        modules: {
          "extractor.js": {
            type: "js",
            bytes: new TextEncoder().encode(source),
          },
        },
        nodejsCompat: false,
        cpuMs: extractorCpuMs,
      },
      {
        method: "extractRead",
        args: [
          { value: mediaType },
          { value: bytes.byteLength },
          // The isolate asks for the file a chunk at a time, each from
          // where the last one ended and never again: at most as many
          // reads as chunks.
          {
            capability: functionCapability(
              inOrderReader([[extractedPart, bytes]])
            ),
          },
        ],
        wallMs,
        owner: extractorOwner,
      }
    );
  } catch (error) {
    // The file's own stop fails it for good; one the load can cause (its
    // deadline, its process killed) is tried again, as a busy sandbox is.
    if (error instanceof PlatformBoundError && error.own) {
      throw uploadErrors.create("upload.too_complex");
    }
    throw new ExtractorUnavailableError({
      cause: error,
      busy: noPlaceOf(error),
    });
  }
};

/** What `localExtractor` reads from core's env. */
export type LocalExtractorEnv = Pick<
  Env,
  | "ASSETS"
  | "LOADER"
  | "RUNTIME_PROFILE"
  | "SANDBOX_DEADLINE_MS"
  | "SANDBOX_HOST"
  | "SANDBOX_IN_PROCESS"
>;

/**
 * Sync already takes text directly. On Cloudflare, a bounded UTF-8 file
 * needing only a decode and trim can take the same path. Files that
 * need a parser always go through the sandbox.
 */
export const localExtractor =
  (env: LocalExtractorEnv, origin: Origin = "upload"): Extractor =>
  async ({ mediaType, bytes }) => {
    if (bytes.byteLength > uploadMaxBytes) {
      throw uploadErrors.create("upload.too_large");
    }
    let host: Fetcher | undefined;
    try {
      host = sessionHost(env);
    } catch (error) {
      // Nothing bounds a parser here: none starts.
      log.error("extractor.unbounded", {});
      throw new ExtractorUnavailableError({ cause: error });
    }
    if (
      origin !== "upload" &&
      host === undefined &&
      env.RUNTIME_PROFILE === "cloudflare" &&
      (mediaType === uploadTypes.txt || mediaType === uploadTypes.md) &&
      bytes.byteLength <= markdownMaxBytes
    ) {
      // As in textMarkdown, trimming strict UTF-8 cannot increase its
      // byte length. Other encodings and larger files need the sandbox.
      const text = strictUtf8(bytes);
      if (text !== undefined) {
        return { markdown: text.trim() };
      }
    }
    const kind = extractorKind(mediaType);
    const bundle = await cachedSource(env.ASSETS, kind);
    const file = { mediaType, bytes };
    const answer =
      host === undefined
        ? await extractedInCore(env, origin, kind, bundle, file)
        : await extractedOnHost(
            host,
            platformWallMs(env, extractorWallMs),
            bundle.source,
            file
          );
    const parsed = extractedSchema.safeParse(answer);
    if (!parsed.success) {
      throw new Error("The extractor answered what it may not");
    }
    const extracted = parsed.data;
    if (
      extracted.ok &&
      new TextEncoder().encode(extracted.markdown).byteLength <=
        markdownMaxBytes
    ) {
      const { markdown, transcript } = extracted;
      return transcript === undefined ? { markdown } : { markdown, transcript };
    }
    if (extracted.ok || extracted.reason === "too_large") {
      throw uploadErrors.create("upload.text_too_large");
    }
    throw new Error("The extractor couldn't read the file");
  };
