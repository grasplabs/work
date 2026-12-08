import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  packageAnswerBytes,
  packageBuildAnswerSchema,
  packageBuilderContract,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageImports,
  PackageTypesLock,
} from "@grasp-os/shared/packages";
import { z } from "zod";

// Core's one way to the package builder (packages/builder), the same on
// every topology: `PACKAGE_BUILDER`, a service binding. On Cloudflare the
// deployer binds it to the gateway's `Builder`, its props naming the
// organization, which hands each request to a container of its own
// (apps/gateway); on-prem to the builder the sandbox supervisor serves
// on a socket of its own (scripts/workerd-sandbox.ts); in local dev, the
// end-to-end tests and core's tests to the same program as a Node
// process. What could go wrong, and what stops it:
//
// - A builder that answers past what core holds: every answer is read as
//   it streams, its bytes counted, and dropped past `packageAnswerBytes`
//   (its version's past `versionAnswerBytes`); an answer is ASCII alone,
//   decoded and parsed once, and kept as it came, never written out
//   again.
// - An answer that isn't whole (not JSON, not a build, a refusal answered
//   200, an entry asked for left out, a types object whose lengths don't
//   add up): unavailable, and never kept: an answer is read and checked
//   whole before anything of it is kept.
// - Answers held at once: an App's object reads its answers one at a
//   time (`OneAtATime`), from their first byte to their check, so what
//   one holds as it is read (`builtByBuilder`) is never held twice.
// - A builder that never answers: core gives up on it after
//   `builderWaitMs`, the builder's own five minutes and a margin; on
//   Cloudflare the gateway then destroys its container.
// - A builder and a core deployed apart (the gateway's, each client's
//   release): each request names the contract it speaks
//   (`packageBuilderContract`), which the builder refuses unless it is its
//   own; and what core keeps is keyed by the builder's version
//   (`builderVersion`), kept only where the answer says it was made by
//   that version (`x-builder-version`), so a deploy or a rollback of the
//   builder between the two never files one builder's answer under
//   another's key.
// - A builder that can't answer now (busy, its limit per organization
//   reached, a container that didn't start, a registry down): never a
//   verdict on the packages. It is `dependency.unchecked`, nothing is
//   kept, and the next need asks again; an App keeps its last working
//   build meanwhile.

/** What core reads of the package builder: its binding. */
export interface BuilderEnv {
  PACKAGE_BUILDER: Fetcher;
}

/**
 * How long core waits for one answer, read whole: the builder's own five
 * minutes (packages/builder's `buildMs`), and a minute for a container to
 * start and the answer's way back.
 */
export const builderWaitMs = 6 * 60 * 1000;

/**
 * How long one shared run of a build or of types may take before a
 * request waiting on it takes it for abandoned and starts its own
 * (shared-runs.ts): the builder's wait, from inside the run, and a minute
 * for what the run does around it (the version, the cache's read and
 * write), so a waiter never replaces a run still within its own wait.
 */
export const builderRunMs = builderWaitMs + 60 * 1000;

/** How long core waits for the builder's version, which no build is behind. */
const versionWaitMs = 30_000;

/** The most core reads of the builder's version: `{ "version": … }`, 128 characters at most. */
const versionAnswerBytes = 1024;

/** The header each answer names the version of the builder that made it in. */
const versionHeader = "x-builder-version";

/**
 * The builder's version, as it answers `GET /version`: what core keys
 * what it keeps of the builder's work by (a path's part).
 */
const versionSchema = z.object({
  version: z.string().regex(/^[\w.-]{1,128}$/u),
});

/** What a build is for: an App's pages (`browser`) or its server (`worker`). */
export type PackageTarget = "browser" | "worker";

/** What a build request or a types request asks of the builder's lock. */
export type BuildRequest =
  | { lock: GraspLock; target: PackageTarget; imports: PackageImports }
  | { lock: GraspLock; types: PackageTypesLock };

/** A refusal of a whole build, as the builder answers it (422). */
const refusalSchema = z.object({
  refusal: z.string().min(1).max(500),
  final: z.literal(false).optional(),
});

/** A build's answer as kept: its 200's body, or its final 422's. */
const keptAnswerSchema = z.union([packageBuildAnswerSchema, refusalSchema]);

/**
 * The builder couldn't answer now: logged (`why`, and the answer's status
 * where there was one), and `dependency.unchecked`, which says to try
 * again. A 503 or a 429 is the builder saying so; anything else a fault,
 * logged as an error.
 */
const unavailable = (
  why: string,
  fields: Record<string, string | number> = {}
): Error => {
  const expected = fields.status === 503 || fields.status === 429;
  log[expected ? "warn" : "error"]("packages.builder_unavailable", {
    why,
    ...fields,
  });
  return dependencyErrors.create("dependency.unchecked");
};

/**
 * `response`'s body, read as it streams, at most `limit` bytes: past it,
 * or should the stream fail (core gave up on it, the builder went), the
 * builder is unavailable.
 */
const bodyOf = async (
  response: Response,
  limit = packageAnswerBytes
): Promise<Uint8Array> => {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const reader = response.body?.getReader();
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one piece after another
      const read = await reader?.read();
      if (read === undefined || read.done) {
        break;
      }
      const piece: unknown = read.value;
      if (!(piece instanceof Uint8Array)) {
        throw new TypeError("A piece of the answer isn't bytes.");
      }
      bytes += piece.byteLength;
      if (bytes > limit) {
        // oxlint-disable-next-line no-await-in-loop -- the last of the loop
        await reader?.cancel();
        throw unavailable("too large", { status: response.status, bytes });
      }
      chunks.push(piece);
    }
  } catch (error) {
    if (dependencyErrors.codeOf(error) !== undefined) {
      throw error;
    }
    throw unavailable("cut", {
      status: response.status,
      ...errorFields(error),
    });
  }
  const whole = new Uint8Array(bytes);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  return whole;
};

/** `env`'s builder's answer to `path` (`/build`, `/types`), asked with `body`. */
const asked = async (
  env: BuilderEnv,
  path: "/build" | "/types",
  body: BuildRequest
): Promise<Response> => {
  try {
    return await env.PACKAGE_BUILDER.fetch(`https://builder${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contract: packageBuilderContract, ...body }),
      signal: AbortSignal.timeout(builderWaitMs),
    });
  } catch (error) {
    throw unavailable("unreachable", { path, ...errorFields(error) });
  }
};

/**
 * The version of `env`'s builder (`GET /version`), which what core keeps
 * of its work is keyed by: on Cloudflare the gateway answers it without
 * a container. `dependency.unchecked` where it can't be read now.
 */
export const builderVersion = async (env: BuilderEnv): Promise<string> => {
  let response: Response;
  try {
    response = await env.PACKAGE_BUILDER.fetch("https://builder/version", {
      signal: AbortSignal.timeout(versionWaitMs),
    });
  } catch (error) {
    throw unavailable("unreachable", {
      path: "/version",
      ...errorFields(error),
    });
  }
  const text = new TextDecoder().decode(
    await bodyOf(response, versionAnswerBytes)
  );
  let parsed: z.ZodSafeParseResult<z.infer<typeof versionSchema>> | undefined;
  try {
    parsed = versionSchema.safeParse(JSON.parse(text));
  } catch {
    parsed = undefined;
  }
  if (!response.ok || parsed?.success !== true) {
    throw unavailable("no version", {
      path: "/version",
      status: response.status,
    });
  }
  return parsed.data.version;
};

/**
 * Whether `response` was made by builder version `version`: what core
 * keys it by, so it may be kept under that key.
 */
const madeBy = (response: Response, version: string): boolean =>
  response.headers.get(versionHeader) === version;

/**
 * A build as core holds it (`answerOf`): its answer's text as it came,
 * every entry asked for among its modules or refused; or why none of it
 * builds, for good (`final`) or for now.
 */
export type BuildAnswered =
  | { text: string }
  | { refusal: string; final: boolean };

/**
 * `bytes`, an answer, as text: one byte a character, as the builder
 * escapes every character past ASCII (packages/builder's
 * src/ascii-json.ts), so its text is held in N bytes, never two a
 * character. Anything else is unavailable, never read.
 */
export const asciiText = (bytes: Uint8Array): string => {
  for (const byte of bytes) {
    if (byte > 0x7f) {
      throw unavailable("not ASCII");
    }
  }
  return new TextDecoder().decode(bytes);
};

/**
 * `text`, a build's answer for `request` with `status` (as the builder
 * answered it, or as it was kept with it), read: a 422's refusal; or the
 * text itself, a 200's build with every entry asked for among its
 * modules or refused, its parse let go of. `dependency.unchecked` for
 * anything else (not JSON, not a build, a refusal answered 200, an entry
 * left out), which is never used.
 */
export const answerOf = (
  text: string,
  request: Extract<BuildRequest, { target: unknown }>,
  status: 200 | 422
): BuildAnswered => {
  let parsed: z.ZodSafeParseResult<z.infer<typeof keptAnswerSchema>>;
  try {
    parsed = keptAnswerSchema.safeParse(JSON.parse(text));
  } catch {
    throw unavailable("not JSON", { status });
  }
  const answer = parsed.success ? parsed.data : undefined;
  if (answer !== undefined && "refusal" in answer && status === 422) {
    return { refusal: answer.refusal, final: answer.final === undefined };
  }
  if (
    answer === undefined ||
    "refusal" in answer ||
    status === 422 ||
    !Object.keys(request.imports)
      .filter((entry) => request.lock.entries.includes(entry))
      .every(
        (entry) =>
          Object.hasOwn(answer.modules, entry) ||
          Object.hasOwn(answer.refused, entry)
      )
  ) {
    throw unavailable("other shape", { status });
  }
  return { text };
};

/**
 * Runs `work` once each `work` before it has ended: an App's object reads
 * its packages' answers so (app-preview.ts), one at a time from their
 * first byte to their check, so their bytes, text and parse are never
 * held for two answers at once. The builder's calls themselves run
 * apart, each waiting for its turn only to be read.
 */
export type OneAtATime = <T>(work: () => Promise<T>) => Promise<T>;

/** A `OneAtATime` of its own: each `work` once the one before it ended, however it ended. */
export const oneAtATime = (): OneAtATime => {
  let last: Promise<null> = Promise.resolve(null);
  return async <T>(work: () => Promise<T>): Promise<T> => {
    const before = last;
    const { promise: ended, resolve } = Promise.withResolvers<null>();
    last = ended;
    try {
      await before;
      return await work();
    } finally {
      resolve(null);
    }
  };
};

/** Each `work` at once: where nothing else reads an answer beside it. */
export const atOnce: OneAtATime = async (work) => await work();

/**
 * What `env`'s builder makes of `request` (a lock, a target and what an
 * App imports of it), core having keyed it by builder version `version`
 * (`answerOf`), logged as `packages.built` with how long it took. Read in
 * its turn (`oneAtATime`): its bytes, as text, then checked whole; only
 * then kept (`keep`), where the builder of that version made it and it is
 * a build or a refusal for good, its bytes made again from its text (the
 * same bytes: it is ASCII), so the bytes it came in are let go of before
 * its text is parsed. So what is kept is only ever a build read whole or
 * a refusal for good, and an answer that isn't whole is never kept.
 * `dependency.unchecked` where the builder couldn't answer now, or
 * answered what isn't whole.
 *
 * Held at once, for an answer of N bytes: its pieces and the whole they
 * make (2N); then the whole and its text (2N); then the text and its
 * parse, a module past U+00FF two bytes a character (up to 3N, 4N with
 * the whole not yet collected); then the text and its bytes again, as
 * they are kept (2N); then the text alone (N), what the build is handed.
 * With what else its object holds: `packageAnswerBytes`.
 */
export const builtByBuilder = async (
  env: BuilderEnv,
  request: Extract<BuildRequest, { target: unknown }>,
  version: string,
  keep: (bytes: Uint8Array, status: 200 | 422) => Promise<void>,
  inTurn: OneAtATime
): Promise<BuildAnswered> => {
  const started = Date.now();
  const response = await asked(env, "/build", request);
  const { status } = response;
  if (status !== 200 && status !== 422) {
    await response.body?.cancel();
    throw unavailable("refused the request", { status });
  }
  const made = madeBy(response, version);
  const answered = await inTurn(async () => {
    const text = asciiText(await bodyOf(response));
    const answer = answerOf(text, request, status);
    if (made && (!("refusal" in answer) || answer.final)) {
      await keep(new TextEncoder().encode(text), status);
    }
    return answer;
  });
  log.info("packages.built", {
    outcome: "text" in answered ? "built" : "refused",
    final: String(!("refusal" in answered) || answered.final),
    ms: Date.now() - started,
  });
  return answered;
};

/**
 * The types of `request`'s lock and its types-only part, as `env`'s
 * builder gathers them into one object (`packageTypesSchema` and the
 * files after it), handed to `use` in their turn (`OneAtATime`) with
 * whether they were made by builder version `version`, which core keys
 * them by (`keep`). `dependency.unchecked` where the builder couldn't
 * answer now; an Error for a types request it refused (a version that
 * isn't the one approved).
 */
export const typesByBuilder = async <T>(
  env: BuilderEnv,
  request: Extract<BuildRequest, { types: unknown }>,
  version: string,
  inTurn: OneAtATime,
  use: (bytes: Uint8Array, keep: boolean) => Promise<T>
): Promise<T> => {
  const response = await asked(env, "/types", request);
  const { status } = response;
  if (status !== 200 && status !== 422) {
    await response.body?.cancel();
    throw unavailable("refused the request", { status });
  }
  return await inTurn(async () => {
    const bytes = await bodyOf(response);
    if (status === 200) {
      return await use(bytes, madeBy(response, version));
    }
    let refused: z.ZodSafeParseResult<z.infer<typeof refusalSchema>>;
    try {
      refused = refusalSchema.safeParse(
        JSON.parse(new TextDecoder().decode(bytes))
      );
    } catch {
      throw unavailable("not JSON", { status: 422 });
    }
    if (!refused.success) {
      throw unavailable("other shape", { status: 422 });
    }
    throw new Error(
      `The package builder refused the types: ${refused.data.refusal}`
    );
  });
};
