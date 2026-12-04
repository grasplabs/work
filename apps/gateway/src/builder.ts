import { clientIdPattern } from "@grasp-os/shared/client-secrets";
import { WorkerEntrypoint } from "cloudflare:workers";

import type { BuilderInstance } from "./builder-instance.ts";

// The gateway's package builder: the one program that bundles an App's
// approved npm packages (packages/builder), in a container. A hosted
// organization's core reaches it through its `PACKAGE_BUILDER` binding,
// which the admin binds to the `Builder` entrypoint with props naming the
// organization (apps/admin's src/hosting/inventory.ts). Nothing else
// reaches it: the gateway has no address, and the container is reached
// only through the Durable Object that owns it.
//
// `Builder` takes only a build or a types request, and hands each to a
// `BuilderInstance` of its own (builder-instance.ts), in the EU
// jurisdiction, which starts a fresh container for it and throws it away
// with the answer: no build sees another's files, and nothing is kept
// between builds but the tarballs in the package store (package-store.ts),
// the container's one way out, and core's own cache of what was built.
//
// How many build at once is core's to bound: one build in flight per App,
// and what was built kept and reused (core's cutover to this builder). No
// rate limit of the gateway's: Cloudflare's is approximate (measured on
// staging: a steady flood passed it whole), and each build is bounded by
// its own time (builder-instance.ts).
//
// Until core calls it (its cutover to this builder), only the deploy's
// smoke test does (scripts/builder-smoke.ts).

/** What the package builder binds. */
interface BuilderEnv {
  BUILDERS: DurableObjectNamespace<BuilderInstance>;
}

/** A request's body, at most: a lock and what an App imports of it. */
const requestBytes = 4 * 1024 * 1024;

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
  /** A build (`POST /build`) or types request (`POST /types`), handed to a builder of its own. */
  override async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (
      request.method !== "POST" ||
      (pathname !== "/build" && pathname !== "/types")
    ) {
      return refused(404, "Not found.");
    }
    if (organizationOf(Reflect.get(this.ctx, "props")) === undefined) {
      return refused(403, "Not a builder here.");
    }
    const body = await bodyOf(request);
    if (body === undefined) {
      return refused(413, "The request is too large.");
    }
    const builders = this.env.BUILDERS.jurisdiction("eu");
    return await builders.get(builders.newUniqueId()).fetch(
      new Request(`http://builder${pathname}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      })
    );
  }
}
