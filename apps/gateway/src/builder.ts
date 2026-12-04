import { clientIdPattern } from "@grasp-os/shared/client-secrets";
import { WorkerEntrypoint } from "cloudflare:workers";

import type { BuilderInstance } from "./builder-instance.ts";

// The gateway's package builder: the one program that bundles an App's
// approved npm packages (packages/builder), in a container. A hosted
// organization's core reaches it through its `PACKAGE_BUILDER` binding,
// which the deployer binds to the `Builder` entrypoint with props naming the
// organization (apps/deployer's src/hosting/inventory.ts). Nothing else
// reaches it: the gateway has no address, and the container is reached
// only through the Durable Object that owns it.
//
// `Builder` takes only a build or a types request, and hands it to one of
// a fixed pool of `BuilderInstance` objects (builder-instance.ts), each
// owning one container, chosen by the organization and App, so one App's
// builds find its packages already unpacked: Cloudflare's own pattern for
// a pool of containers, as the `durable_object` scheduling policy has no
// autoscaling and no instance cap (`builderPool` is the cap). Every object
// is in the EU jurisdiction. The container's one way out is the package
// store (package-store.ts).
//
// Until core calls it (its cutover to this builder), only the deploy's
// smoke test does (scripts/builder-smoke.ts).

/** What the package builder binds. */
interface BuilderEnv {
  BUILDERS: DurableObjectNamespace<BuilderInstance>;
  /** About how many builds an organization may ask for a minute (wrangler.jsonc): a backstop. */
  BUILD_LIMIT: RateLimit;
}

/** How many containers build, at most: the pool's only cap. */
export const builderPool = 2;

/** A request's body, at most: a lock and what an App imports of it. */
const requestBytes = 4 * 1024 * 1024;

/**
 * Pool member `member`, in the EU jurisdiction: the only place a builder
 * object is named, so none runs outside the EU.
 */
export const builderObject = (
  namespace: DurableObjectNamespace<BuilderInstance>,
  member: number
): DurableObjectStub<BuilderInstance> =>
  namespace.get(namespace.jurisdiction("eu").idFromName(`builder-${member}`));

/** Which pool member builds for `owner`: the same one every time, by its SHA-256. */
const memberOf = async (owner: string): Promise<number> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(owner)
  );
  return new DataView(digest).getUint32(0) % builderPool;
};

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

const refused = (status: number, error: string): Response =>
  Response.json({ error }, { status });

/** `request`'s body, or undefined past `requestBytes`, read only as far as that. */
const bodyOf = async (request: Request): Promise<Uint8Array | undefined> => {
  if (Number(request.headers.get("content-length") ?? 0) > requestBytes) {
    await request.body?.cancel();
    return undefined;
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request.body ?? []) {
    if (part instanceof Uint8Array) {
      size += part.byteLength;
      if (size > requestBytes) {
        return undefined;
      }
      parts.push(part);
    }
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    body.set(part, at);
    at += part.byteLength;
  }
  return body;
};

export class Builder extends WorkerEntrypoint<BuilderEnv> {
  /** A build (`POST /build`) or types request (`POST /types`), handed to the organization's App's builder. */
  override async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (
      request.method !== "POST" ||
      (pathname !== "/build" && pathname !== "/types")
    ) {
      return refused(404, "Not found.");
    }
    const organization = organizationOf(Reflect.get(this.ctx, "props"));
    if (organization === undefined) {
      return refused(403, "Not a builder here.");
    }
    // A backstop only, against one organization's sudden burst: Cloudflare's
    // rate limit counts on each machine and shares the counts in the
    // background, per location, so it cuts a burst at about its limit but
    // lets a steady flood through (measured on staging: 600 requests of
    // one organization in 48 s all passed its 120 a minute). What bounds
    // the container is the builder's own admission: 2 requests an
    // organization and 32 in all, each further one answered busy.
    const { success } = await this.env.BUILD_LIMIT.limit({ key: organization });
    if (!success) {
      return refused(
        429,
        "More builds than an organization asks for a minute."
      );
    }
    const app = request.headers.get("x-grasp-app") ?? "";
    if (!clientIdPattern.test(app)) {
      return refused(400, "The request names no App.");
    }
    const body = await bodyOf(request);
    if (body === undefined) {
      return refused(413, "The request is too large.");
    }
    // Only what the builder reads: the body, its type and whose it is (its
    // queue holds each organization to its share).
    const member = await memberOf(`${organization}:${app}`);
    return await builderObject(this.env.BUILDERS, member).fetch(
      new Request(`http://builder${pathname}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-grasp-organization": organization,
        },
        body,
      })
    );
  }
}
