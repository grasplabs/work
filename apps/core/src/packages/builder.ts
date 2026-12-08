import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  packageAnswerBytes,
  packageBuildAnswerSchema,
  packageBuilderContract,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageBuildAnswer,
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
//   it streams, its bytes counted, and dropped past `packageAnswerBytes`.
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

/** How long core waits for the builder's version, which no build is behind. */
const versionWaitMs = 30_000;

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

/**
 * What the builder answers a build with: its modules and why each entry
 * that doesn't build doesn't (`built`), or why none of it builds
 * (`refusal`), for good or, where a busier moment may have caused it
 * (`final: false`, the build ran out of time), for now.
 */
export type BuildOutcome =
  | { built: PackageBuildAnswer }
  | { refusal: string; final: boolean };

/** A refusal of a whole build, as the builder answers it (422). */
const refusalSchema = z.object({
  refusal: z.string().min(1).max(500),
  final: z.literal(false).optional(),
});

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
 * `response`'s body, read as it streams, at most `packageAnswerBytes`:
 * past it, or should the stream fail (core gave up on it, the builder
 * went), the builder is unavailable.
 */
const bodyOf = async (response: Response): Promise<Uint8Array> => {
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
      if (bytes > packageAnswerBytes) {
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
  const text = new TextDecoder().decode(await bodyOf(response));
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
 * What `env`'s builder makes of `request` (a lock, a target and what an
 * App imports of it), core having keyed it by builder version `version`:
 * the outcome, and whether it may be kept, for as long as the builder is
 * that version (`keep`): its modules and a refusal for good, made by that
 * version. Logged as `packages.built`, with how long it took.
 * `dependency.unchecked` where the builder couldn't answer now.
 */
export const builtByBuilder = async (
  env: BuilderEnv,
  request: Extract<BuildRequest, { target: unknown }>,
  version: string
): Promise<{ outcome: BuildOutcome; keep: boolean }> => {
  const started = Date.now();
  const response = await asked(env, "/build", request);
  const bytes = await bodyOf(response);
  const ms = Date.now() - started;
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    body = undefined;
  }
  if (response.status === 200) {
    const built = packageBuildAnswerSchema.safeParse(body);
    if (!built.success) {
      throw unavailable("other shape", { status: 200, ms });
    }
    log.info("packages.built", { outcome: "built", ms });
    return {
      outcome: { built: built.data },
      keep: madeBy(response, version),
    };
  }
  const refused = refusalSchema.safeParse(body);
  if (response.status === 422 && refused.success) {
    const final = refused.data.final === undefined;
    log.info("packages.built", {
      outcome: final ? "refused" : "too long",
      ms,
    });
    return {
      outcome: { refusal: refused.data.refusal, final },
      keep: final && madeBy(response, version),
    };
  }
  throw unavailable("refused the request", { status: response.status, ms });
};

/**
 * The types of `request`'s lock and its types-only part, as `env`'s
 * builder gathers them into one object (`packageTypesSchema` and the
 * files after it), and whether they were made by builder version
 * `version`, which core keys them by (`keep`). `dependency.unchecked`
 * where the builder couldn't answer now; an Error for a types request it
 * refused (a version that isn't the one approved).
 */
export const typesByBuilder = async (
  env: BuilderEnv,
  request: Extract<BuildRequest, { types: unknown }>,
  version: string
): Promise<{ bytes: Uint8Array; keep: boolean }> => {
  const response = await asked(env, "/types", request);
  const bytes = await bodyOf(response);
  if (response.status === 200) {
    return { bytes, keep: madeBy(response, version) };
  }
  if (response.status === 422) {
    throw new Error(
      `The package builder refused the types: ${new TextDecoder().decode(bytes).slice(0, 500)}`
    );
  }
  throw unavailable("refused the request", { status: response.status });
};
