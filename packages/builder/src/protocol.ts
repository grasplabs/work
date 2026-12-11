/**
 * What the builder's way in takes and what its answers say beyond their
 * body (server.ts): read by the builder and by the gateway, a Worker,
 * which checks a request before a container starts for it and keeps a
 * build's answer for the next organization asking the same
 * (apps/gateway/src/builder.ts). Nothing here imports Node.
 */
import {
  graspLockSchema,
  packageBuildEntriesSchema,
  packageBuilderContract,
  packageManifestBytes,
  packageTypesLockSchema,
} from "@grasp-os/shared/packages";
import { z } from "zod";

/**
 * A build request (`POST /build`): the contract it speaks, a lock, a
 * target and what the App imports of it, at most `packageBuildEntries`
 * entries, each taking at most as many names as a manifest holds of one
 * (`packageManifestSchema`'s `exports`): past either, refused before any
 * package is fetched or built.
 */
export const buildRequestSchema = z.strictObject({
  contract: z.literal(packageBuilderContract),
  lock: graspLockSchema,
  target: z.enum(["browser", "worker"]),
  imports: packageBuildEntriesSchema(
    z.array(z.string().min(1).max(1024)).max(packageManifestBytes / 4)
  ),
});

/** A types request (`POST /types`): the contract it speaks, a lock and its types-only part. */
export const typesRequestSchema = z.strictObject({
  contract: z.literal(packageBuilderContract),
  lock: graspLockSchema,
  types: packageTypesLockSchema,
});

/** A build or types request, as read (`requestOf`). */
export type BuilderRequest =
  | ({ kind: "build" } & z.infer<typeof buildRequestSchema>)
  | ({ kind: "types" } & z.infer<typeof typesRequestSchema>);

/**
 * The request `body` (its JSON, parsed) is for `pathname`
 * (`/build` or `/types`), or why it isn't one, in words for a 400.
 */
export const requestOf = (
  pathname: "/build" | "/types",
  body: unknown
): { request: BuilderRequest } | { error: string } => {
  if (pathname === "/build") {
    const parsed = buildRequestSchema.safeParse(body);
    return parsed.success
      ? { request: { kind: "build", ...parsed.data } }
      : {
          error: `The request isn't a build: ${z.prettifyError(parsed.error)}`,
        };
  }
  const parsed = typesRequestSchema.safeParse(body);
  return parsed.success
    ? { request: { kind: "types", ...parsed.data } }
    : {
        error: `The request isn't a types request: ${z.prettifyError(parsed.error)}`,
      };
};

/**
 * The header a request's answer carries its log record in, as JSON: the
 * gateway logs it as its own (apps/gateway/src/builder-instance.ts) and
 * takes it off the answer.
 */
export const logHeader = "x-builder-log";

/**
 * The header a 200 states its body's length in, the answer file's size:
 * the gateway keeps an answer only once exactly that many bytes passed,
 * as the runtime sends a streamed body chunked, without its
 * `content-length`.
 */
export const answerLengthHeader = "x-answer-length";

/** The header each build's and types' answer names its builder's version in. */
export const versionHeader = "x-builder-version";
