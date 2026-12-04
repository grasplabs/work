import { DurableObject } from "cloudflare:workers";

import { packagesHost } from "./package-store.ts";

// One container of the package builder (builder.ts): started on the image
// the deploy built (`images.builder`, pinned by digest), 1 vCPU and 2 GiB,
// with no internet, its one way out `packagesHost`, routed to the package
// store. It keeps running five minutes after its last request, so an
// editing session's builds find it warm, and starts again on a newer
// image after a deploy, at a moment it serves nothing.
//
// Set only at its start, a container's five minutes ran as if from then,
// not from the object's last request (measured on staging: one stopped
// 9 s after the last of seven minutes of builds, others 2 to 4 minutes
// after theirs). So they are set again as each request starts and ends,
// and every minute while any is served, as one request may take longer
// than five (90 s for a fetch place, an untimed fetch, 90 s for the turn
// and the build's 60 s); nothing runs while none is.

/** The port the builder serves on in its container (packages/builder's src/main.ts). */
const builderPort = 8080;

/** One container: what every graph measured builds in, with room (findings: package-builds-container-test). */
const instance = { vcpu: 1, memoryMib: 2048, diskMb: 4000 };

/** How long a container keeps running after its last request. */
const inactivityMs = 5 * 60 * 1000;

/** How often the timeout is set again while a request is served: well inside it. */
const renewMs = 60 * 1000;

/** `container`'s five minutes set again from now; nothing if it stopped meanwhile (the next request starts it again). */
const renewed = async (container: Container): Promise<void> => {
  try {
    await container.setInactivityTimeout(inactivityMs);
  } catch {
    // Stopped: nothing to keep.
  }
};

const refused = (status: number, error: string): Response =>
  Response.json({ error }, { status });

export class BuilderInstance extends DurableObject {
  #starting: Promise<void> | undefined;
  /** Requests the container is serving now: it never starts again under one. */
  #serving = 0;
  /** Sets the timeout again every `renewMs` while any request is served. */
  #renewing: ReturnType<typeof setInterval> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // A container still running from before this object restarted keeps
    // its timeout, which a restart drops.
    if (ctx.container?.running === true) {
      void ctx.blockConcurrencyWhile(async () => {
        await ctx.container?.setInactivityTimeout(inactivityMs);
      });
    }
  }

  /** A request for the builder, once its container serves. */
  override async fetch(request: Request): Promise<Response> {
    const { container } = this.ctx;
    if (container === undefined) {
      return refused(500, "The builder has no container.");
    }
    this.#starting ??= this.#startedOnce(container);
    await this.#starting;
    const { pathname } = new URL(request.url);
    this.#serving += 1;
    this.#renewing ??= setInterval(() => {
      void renewed(container);
    }, renewMs);
    await renewed(container);
    try {
      return await container
        .getTcpPort(builderPort)
        .fetch(new Request(`http://container${pathname}`, request));
    } finally {
      this.#serving -= 1;
      if (this.#serving === 0) {
        clearInterval(this.#renewing);
        this.#renewing = undefined;
      }
      await renewed(container);
    }
  }

  /** `#started`, shared by the requests that wait for it, then forgotten. */
  async #startedOnce(container: Container): Promise<void> {
    try {
      await this.#started(container);
    } finally {
      this.#starting = undefined;
    }
  }

  /** The container running on the deploy's image, started if it isn't, and serving. */
  async #started(container: Container): Promise<void> {
    const image = container.images.builder ?? "";
    const startedOn = await this.ctx.storage.get<string>("image");
    // The image it started on, while it serves or still has the newest:
    // a newer one waits for a moment it serves nothing.
    if (container.running && (startedOn === image || this.#serving > 0)) {
      return;
    }
    if (container.running) {
      // An image from before the last deploy: started again on the new one.
      await container.destroy();
    }
    await container.interceptOutboundHttp(
      packagesHost,
      this.ctx.exports.PackageStore
    );
    container.start({
      image,
      instance,
      enableInternet: false,
      env: { PACKAGES_URL: `http://${packagesHost}` },
    });
    await this.ctx.storage.put("image", image);
    await container.setInactivityTimeout(inactivityMs);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- until it serves
        const health = await container
          .getTcpPort(builderPort)
          .fetch("http://container/health", {
            signal: AbortSignal.timeout(1000),
          });
        if (health.ok) {
          return;
        }
      } catch {
        // Not serving yet.
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      await scheduler.wait(200);
    }
    throw new Error("The builder's container didn't start serving");
  }
}
