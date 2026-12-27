import { questionEmbedder } from "@grasp-os/embed/embedder";
import type { Embedder } from "@grasp-os/embed/embedder";
import {
  modelFileKey,
  modelFilesOf,
  modelIdentity,
  shippedModel,
} from "@grasp-os/embed/model-files";
import type {
  EmbedModel,
  ModelFile,
  ModelIdentity,
} from "@grasp-os/embed/model-files";
import { embedWithPool } from "@grasp-os/embed/pool";
import type { PoolReply } from "@grasp-os/embed/pool";
import { embedQuestionWithPool } from "@grasp-os/embed/question";
import type { QuestionVector } from "@grasp-os/embed/question";
import { withinTime } from "@grasp-os/shared/deadline";
import { toHex } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import { deployedModelPrefix } from "@grasp-os/shared/release";

import { inJurisdiction } from "../platform/durable-objects.ts";

// Core's embedder: the `Embedder` class of @grasp-os/embed, bound as
// EMBEDDER in the EU, running `shippedModel` from the MODEL_FILES bucket.
// The model's files reach that bucket with each release: the admin's deploy
// copies in the files the release names before core goes live
// (apps/deployer/src/deploy/model-files.ts); on-prem, the clock copies them
// from the install's release directory as it starts
// (`ensureModelFilesFrom`, clock/clock.ts). The
// embedder checks every file by its hash as it loads it, so neither copy
// is trusted: that check is the last line, whatever is checked before it.
//
// Two uses, never sharing an object: questions go to the question
// embedder; the Brain's background work embeds passages through the bulk
// embedders, a pool of objects of the same namespace (@grasp-os/embed/pool,
// `embedInBulk`), so a first load never slows a question. Every one is got
// in core's jurisdiction, the EU's.
//
// Hosted questions keep only the primary warm. A second question
// embedder loads on demand while the primary is busy. On-prem keeps
// one question embedder and copies the files once per clock start.

/** The question embedder, in core's jurisdiction. */
export const questionEmbedderOf = (
  env: Pick<Env, "EMBEDDER" | "DURABLE_OBJECT_JURISDICTION">
): DurableObjectStub<Embedder> =>
  questionEmbedder(inJurisdiction(env, env.EMBEDDER));

/**
 * How long a recall waits for its question's vector before it goes ahead
 * without. Measured locally (workerd on a laptop) with a 10-layer model
 * of width 384: one warm question of 17 to 152 characters through
 * `embedMany` took p50 5 ms, p95 7 ms, at most 13 ms. On Cloudflare a call
 * costs 10 to 36 ms of round trip and such a model about 0.61 ms a token,
 * so some 20 to 55 ms for a question of up to 30 tokens. 250 ms is about
 * four times that, and a quarter of recall's p95 target of 1 s: a busy
 * embedder still answers, a broken one costs a recall no more. A question
 * after an idle spell or deploy can still go without a vector while the
 * model reloads.
 */
export const questionVectorMs = 250;

/** The model core's embedders run, and its build. */
export const embedderModel = async (): Promise<ModelIdentity> =>
  await modelIdentity(shippedModel);

/**
 * Whether `head` is `file`: there at its size, and with its SHA-256 where
 * the bucket kept one (R2 keeps the one a put was made with). One kept
 * without a SHA-256 passes on its size: the embedder's own hash check, as
 * it loads it, is the last line.
 */
const isFile = (head: R2Object | null, file: ModelFile): boolean => {
  const sha256 = head?.checksums.sha256;
  return (
    head?.size === file.size &&
    (sha256 === undefined || toHex(new Uint8Array(sha256)) === file.sha256)
  );
};

/**
 * Whether `bucket` holds every file of `model` (the one core runs), each
 * at its size and, where the bucket kept it, its SHA-256.
 */
export const holdsModelFiles = async (
  bucket: R2Bucket,
  model: EmbedModel = shippedModel
): Promise<boolean> => {
  const held = await Promise.all(
    modelFilesOf(model).map(async (file) =>
      isFile(await bucket.head(modelFileKey(file)), file)
    )
  );
  return held.every(Boolean);
};

/**
 * Whether this isolate last found the model's files missing from
 * `MODEL_FILES`: a local stack started without them
 * (scripts/local-model-files.ts), or a deployment whose deploy didn't put
 * them there, which fails its probe. Undefined until it has looked.
 */
let filesMissing: boolean | undefined;

/**
 * Whether the model's files are known to be missing from `bucket`, asked
 * within `ms`, and said once in the log: a read that fails or answers late
 * knows nothing, so a bucket that is down or slow never holds a recall up
 * past its limit.
 */
const knownMissing = async (bucket: R2Bucket, ms: number): Promise<boolean> => {
  let missing = false;
  try {
    missing = !(await withinTime(
      async () => await holdsModelFiles(bucket),
      Math.max(0, ms)
    ));
  } catch {
    // Not known.
  }
  if (missing && filesMissing !== true) {
    log.warn("embed.model_files_missing", {
      model: shippedModel.name,
      from: "bucket",
    });
  }
  filesMissing = missing;
  return missing;
};

/**
 * `texts` embedded by the bulk embedders (@grasp-os/embed/pool), in core's
 * jurisdiction, within `timeoutMs`: for the Brain's background work, never
 * a question. It looks for the model's files before the first batch, after
 * one that gave nothing, and while they are missing: without them every
 * batch would start loads that can only fail, each an error of its own.
 */
export const embedInBulk = async (
  env: Pick<
    Env,
    | "EMBEDDER"
    | "MODEL_FILES"
    | "DURABLE_OBJECT_JURISDICTION"
    | "RUNTIME_PROFILE"
  >,
  texts: readonly string[],
  timeoutMs: number
): Promise<PoolReply> => {
  const endsAt = Date.now() + timeoutMs;
  if (
    filesMissing !== false &&
    (await knownMissing(env.MODEL_FILES, timeoutMs))
  ) {
    return { kind: "unavailable" };
  }
  const reply = await embedWithPool(inJurisdiction(env, env.EMBEDDER), texts, {
    timeoutMs: endsAt - Date.now(),
    sharedThread: env.RUNTIME_PROFILE !== "cloudflare",
  });
  if (reply.kind === "unavailable") {
    filesMissing = undefined;
  }
  return reply;
};

/**
 * `question`'s vector by the question embedder, in core's jurisdiction,
 * within `questionVectorMs` (@grasp-os/embed/question), or why there is
 * none; `files_missing` when the embedder failed for want of the model's
 * files. Once they are found missing the embedder isn't asked again, each
 * failing call an error of its own, until they are there: then each
 * question costs a look at the bucket instead, and the first after they
 * arrive is embedded. Every look at the bucket is inside the same limit,
 * and one that takes all of it leaves the embedder unasked.
 */
export const questionVectorOf = async (
  env: Pick<
    Env,
    | "EMBEDDER"
    | "MODEL_FILES"
    | "DURABLE_OBJECT_JURISDICTION"
    | "RUNTIME_PROFILE"
  >,
  question: string
): Promise<QuestionVector | { kind: "files_missing" }> => {
  const endsAt = Date.now() + questionVectorMs;
  const left = (): number => endsAt - Date.now();
  if (filesMissing === true && (await knownMissing(env.MODEL_FILES, left()))) {
    return { kind: "files_missing" };
  }
  if (left() <= 0) {
    // The look at the bucket took the whole limit: a call now would reach
    // the embedder after this recall gave up on it, for nothing.
    return { kind: "none", reason: "timed_out" };
  }
  const embedded = await embedQuestionWithPool(
    inJurisdiction(env, env.EMBEDDER),
    question,
    {
      sharedThread: env.RUNTIME_PROFILE !== "cloudflare",
      timeoutMs: Math.max(0, left()),
    }
  );
  if (
    embedded.kind === "none" &&
    embedded.reason === "failed" &&
    (await knownMissing(env.MODEL_FILES, left()))
  ) {
    return { kind: "files_missing" };
  }
  return embedded;
};

/**
 * On-prem only: copies each file of `model` (the one core runs) from the
 * install's release directory (`source`, workerd's disk service over its
 * `blobs/models`, by hash) into `bucket` unless it's there already
 * (`isFile`), stored with its SHA-256, which the on-prem R2 service checks
 * before it keeps a byte of it. Then removes every other model file from
 * `bucket`: the release that runs is the only one that reads it, and an
 * older one put back copies its own files again. `missing` when the
 * release directory lacks a file, copying nothing more.
 */
export const ensureModelFilesFrom = async (
  source: Fetcher,
  bucket: R2Bucket,
  model: EmbedModel = shippedModel
): Promise<"ensured" | "missing"> => {
  const files = modelFilesOf(model);
  for (const file of files) {
    const key = modelFileKey(file);
    // oxlint-disable-next-line no-await-in-loop -- three files, one at a time
    if (isFile(await bucket.head(key), file)) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- three files, one at a time
    const response = await source.fetch(`http://release/${file.sha256}`);
    if (!response.ok || response.body === null) {
      // oxlint-disable-next-line no-await-in-loop -- once, before returning
      await response.body?.cancel();
      return "missing";
    }
    const body = new FixedLengthStream(file.size);
    // oxlint-disable-next-line no-await-in-loop -- three files, one at a time
    await Promise.all([
      response.body.pipeTo(body.writable),
      bucket.put(key, body.readable, { sha256: file.sha256 }),
    ]);
  }
  const keep = new Set(files.map(modelFileKey));
  let cursor: string | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page names the next
    const page = await bucket.list({
      prefix: deployedModelPrefix,
      ...(cursor === undefined ? {} : { cursor }),
    });
    const old = page.objects
      .map(({ key }) => key)
      .filter((key) => !keep.has(key));
    if (old.length > 0) {
      // oxlint-disable-next-line no-await-in-loop -- each page names the next
      await bucket.delete(old);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  return "ensured";
};

/**
 * On-prem the clock first copies the model's files from the release directory
 * (`MODEL_SOURCE`). Without the model's files (a local stack started
 * before they were on the machine, scripts/local-model-files.ts; an
 * on-prem release directory that lacks them) it says so and does nothing
 * more: a deployment without them fails its probe, never here.
 */
export const warmQuestionEmbedder = async (env: Env): Promise<void> => {
  const copied =
    env.MODEL_SOURCE === undefined
      ? "ensured"
      : await ensureModelFilesFrom(env.MODEL_SOURCE, env.MODEL_FILES);
  if (copied === "missing" || !(await holdsModelFiles(env.MODEL_FILES))) {
    log.warn("embed.model_files_missing", {
      model: shippedModel.name,
      from: copied === "missing" ? "release_directory" : "bucket",
    });
    filesMissing = true;
    return;
  }
  await questionEmbedderOf(env).warm();
};
