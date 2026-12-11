import {
  answerLengthHeader,
  requestOf,
  versionHeader,
} from "@grasp-os/builder/protocol";
import type { BuilderRequest } from "@grasp-os/builder/protocol";
import { builderLimits } from "@grasp-os/builder/settings";
import { clientIdPattern } from "@grasp-os/shared/client-secrets";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { readAtMost } from "@grasp-os/shared/http";
import { canonicalJson } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import { WorkerEntrypoint } from "cloudflare:workers";

import { cacheableHeader } from "./builder-instance.ts";
import type { BuilderInstance } from "./builder-instance.ts";
import { streamAndSave } from "./saved-stream.ts";

// The gateway's package builder: the one program that bundles an App's
// approved npm packages (packages/builder), in a container. A hosted
// organization's core reaches it through its `PACKAGE_BUILDER` binding,
// which the deployer binds to the `Builder` entrypoint with props naming the
// organization (apps/deployer's src/hosting/inventory.ts). Nothing else
// reaches it: the gateway has no address, and the container is reached
// only through the Durable Object that owns it.
//
// `Builder` takes a build or a types request and hands each to a
// `BuilderInstance` of its own, in the EU, with a fresh container
// (builder-instance.ts), an organization's held to `BUILD_LIMIT` a minute
// (wrangler.jsonc says how many, and why), counted by Cloudflare per
// organization: past it, a build is refused as unavailable (429), which
// core asks for again later, as it does a 503. The limit is counted per
// Cloudflare location, as the mail's is. And it answers which builder it
// runs (`GET /version`) with no container: the hash of the builder's
// image, which its deploy sets with the image (deploy-platform), so core
// can keep a build for as long as the builder is the same. Each build's
// answer names that version too (`x-builder-version`): a gateway deployed
// between core's two requests answers with its own, which core keeps no
// build under. A gateway deployed without one answers nothing but
// unavailable (503), as mail does without its stage.
//
// A build is a function of the builder and its request alone: its
// packages are public npm files, fetched by their integrity, and the
// request holds nothing of an organization's but which packages it uses.
// So the gateway keeps each build's answer in the package store's bucket
// (`PACKAGES`, under `builds/<version>/<hash>`, the hash of the version,
// the path and the request as read, in canonical JSON), and answers the
// same request again, from any organization, from there: no container
// starts and no build counts towards `BUILD_LIMIT`. The request is read
// (at most the builder's `requestBytes`, past it 413) and checked as the
// builder checks it (400) before either. Only a 200 the builder says was
// built whole (`cacheableHeader`, builder-instance.ts) is kept, and only
// once every byte its length says (`answerLengthHeader`) has passed:
// never a refusal, a build too large, an incomplete types answer, a
// failure, or an answer cut short or cancelled (saved-stream.ts). Neither
// header reaches core. Which organization built it first is never kept.

/** What the package builder binds. */
interface BuilderEnv {
  BUILDERS: DurableObjectNamespace<BuilderInstance>;
  BUILD_LIMIT: RateLimit;
  /** The package store's bucket (package-store.ts), which keeps each build's answer too (above). */
  PACKAGES: R2Bucket;
  /** The hash of the builder's image, its Dockerfile and context (deploy-platform). */
  BUILDER_VERSION?: string;
  /** "none" where workerd has no jurisdictions (the tests, as for mail-quota.ts). */
  DURABLE_OBJECT_JURISDICTION?: string;
}

/** The organization a binding's props name, or undefined for none. */
const organizationOf = (props: unknown): string | undefined => {
  const organization: unknown =
    typeof props === "object" && props !== null
      ? Reflect.get(props, "organization")
      : undefined;
  return typeof organization === "string" && clientIdPattern.test(organization)
    ? organization
    : undefined;
};

const errorResponse = (status: number, error: string): Response =>
  Response.json({ error }, { status });

const unavailableResponse = (status = 503): Response =>
  Response.json({ unavailable: true }, { status });

/** The key builder `version`'s answer to `request` at `pathname` is kept under (above). */
const keyOf = async (
  version: string,
  pathname: string,
  request: BuilderRequest
): Promise<string> =>
  `builds/${version}/${await sha256Hex(canonicalJson({ version, pathname, request }))}`;

/**
 * `request`'s body, read, checked as the builder reads it, and hashed
 * under `version`: the path, cache key and raw bytes (the parsed object
 * tree is dropped before any R2 or Durable Object wait), or the answer
 * refusing it.
 */
const readRequest = async (
  request: Request,
  pathname: "/build" | "/types",
  version: string
): Promise<Response | { pathname: string; key: string; bytes: Uint8Array }> => {
  // SAFETY: a request's body in workerd is a byte stream, of Uint8Array
  // chunks; its type says `any` only for streams in general.
  const stream = request.body as ReadableStream<Uint8Array> | null;
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  try {
    bytes =
      stream === null
        ? new Uint8Array()
        : await readAtMost(stream, builderLimits.requestBytes);
  } catch {
    // Its body didn't arrive in time: may pass.
    return unavailableResponse();
  }
  if (bytes === undefined) {
    return errorResponse(413, "The request is too large.");
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return errorResponse(400, "The request isn't JSON.");
  }
  const read = requestOf(pathname, body);
  return "request" in read
    ? {
        pathname,
        key: await keyOf(version, pathname, read.request),
        bytes,
      }
    : errorResponse(400, read.error);
};

export class Builder extends WorkerEntrypoint<BuilderEnv> {
  /**
   * A build (`POST /build`) or types request (`POST /types`), handed to a
   * builder of its own; or the builder's version (`GET /version`).
   */
  override async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const asked = `${request.method} ${pathname}`;
    if (!["GET /version", "POST /build", "POST /types"].includes(asked)) {
      return errorResponse(404, "Not found.");
    }
    const organization = organizationOf(Reflect.get(this.ctx, "props"));
    if (organization === undefined) {
      return errorResponse(403, "Not a builder here.");
    }
    // The gateway's own setting: core asks again once it's deployed with it.
    const version = this.env.BUILDER_VERSION;
    if (version === undefined || version === "") {
      await request.body?.cancel();
      log.error("gateway.builder_no_version", { organization });
      return unavailableResponse();
    }
    if (asked === "GET /version") {
      return Response.json({ version });
    }
    const read = await readRequest(
      request,
      pathname === "/build" ? "/build" : "/types",
      version
    );
    if (read instanceof Response) {
      return read;
    }
    const { key } = read;
    const kept = await this.kept(key);
    if (kept !== null) {
      return new Response(kept.body, {
        headers: {
          "content-type": "application/octet-stream",
          [versionHeader]: version,
        },
      });
    }
    const { success } = await this.env.BUILD_LIMIT.limit({
      key: organization,
    });
    if (!success) {
      log.warn("gateway.build_limited", { organization });
      return unavailableResponse(429);
    }
    const builders =
      this.env.DURABLE_OBJECT_JURISDICTION === "none"
        ? this.env.BUILDERS
        : this.env.BUILDERS.jurisdiction("eu");
    let answer: Response;
    try {
      answer = await builders.get(builders.newUniqueId()).fetch(
        new Request(`http://builder${read.pathname}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-grasp-organization": organization,
          },
          body: read.bytes,
          // Its asker gone, so is the build: the instance stops it.
          signal: request.signal,
        })
      );
    } catch {
      // Its object reset: may pass.
      return unavailableResponse();
    }
    const length = Number(answer.headers.get(answerLengthHeader));
    const cacheable =
      answer.status === 200 &&
      answer.headers.get(cacheableHeader) === "true" &&
      Number.isSafeInteger(length) &&
      length > 0;
    const passed = new Response(
      cacheable && answer.body !== null
        ? streamAndSave({
            source: answer.body,
            length,
            who: "The builder",
            save: async (copy) => {
              await this.env.PACKAGES.put(key, copy);
            },
            waitUntil: (promise) => {
              this.ctx.waitUntil(promise);
            },
          })
        : answer.body,
      answer
    );
    passed.headers.delete(cacheableHeader);
    passed.headers.delete(answerLengthHeader);
    passed.headers.set(versionHeader, version);
    return passed;
  }

  /** The answer kept under `key`, or null for none, or a bucket that fails now: the build is made again. */
  private async kept(key: string): Promise<R2ObjectBody | null> {
    try {
      return await this.env.PACKAGES.get(key);
    } catch {
      return null;
    }
  }
}
