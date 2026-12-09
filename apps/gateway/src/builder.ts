import { clientIdPattern } from "@grasp-os/shared/client-secrets";
import { log } from "@grasp-os/shared/log";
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

/** What the package builder binds. */
interface BuilderEnv {
  BUILDERS: DurableObjectNamespace<BuilderInstance>;
  BUILD_LIMIT: RateLimit;
  /** The hash of the builder's image, its Dockerfile and context (deploy-platform). */
  BUILDER_VERSION?: string;
  /** "none" where workerd has no jurisdictions (the tests, as for mail-quota.ts). */
  DURABLE_OBJECT_JURISDICTION?: string;
}

/** A request's body, at most, by its stated length (the builder holds a streamed one to it too). */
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

export class Builder extends WorkerEntrypoint<BuilderEnv> {
  /**
   * A build (`POST /build`) or types request (`POST /types`), handed to a
   * builder of its own; or the builder's version (`GET /version`).
   */
  override async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const asked = `${request.method} ${pathname}`;
    if (!["GET /version", "POST /build", "POST /types"].includes(asked)) {
      return refused(404, "Not found.");
    }
    const organization = organizationOf(Reflect.get(this.ctx, "props"));
    if (organization === undefined) {
      return refused(403, "Not a builder here.");
    }
    // The gateway's own setting: core asks again once it's deployed with it.
    const version = this.env.BUILDER_VERSION;
    if (version === undefined || version === "") {
      await request.body?.cancel();
      log.error("gateway.builder_no_version", { organization });
      return Response.json({ unavailable: true }, { status: 503 });
    }
    if (asked === "GET /version") {
      return Response.json({ version });
    }
    if (Number(request.headers.get("content-length") ?? 0) > requestBytes) {
      await request.body?.cancel();
      return refused(413, "The request is too large.");
    }
    const { success } = await this.env.BUILD_LIMIT.limit({
      key: organization,
    });
    if (!success) {
      await request.body?.cancel();
      log.warn("gateway.build_limited", { organization });
      return Response.json({ unavailable: true }, { status: 429 });
    }
    const builders =
      this.env.DURABLE_OBJECT_JURISDICTION === "none"
        ? this.env.BUILDERS
        : this.env.BUILDERS.jurisdiction("eu");
    try {
      const answer = await builders.get(builders.newUniqueId()).fetch(
        new Request(`http://builder${pathname}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-grasp-organization": organization,
          },
          body: request.body,
          // Its asker gone, so is the build: the instance stops it.
          signal: request.signal,
        })
      );
      const passed = new Response(answer.body, answer);
      passed.headers.set("x-builder-version", version);
      return passed;
    } catch {
      // Its object reset: may pass.
      return Response.json({ unavailable: true }, { status: 503 });
    }
  }
}
