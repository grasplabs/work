import { log } from "@grasp-os/shared/log";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";

import { packagesHost } from "./package-store.ts";

// One build of the package builder (builder.ts): an object of its own,
// which starts a fresh container for its one request (the deploy's image,
// no internet, its one way out the package store) and passes the
// builder's answer on as it streams, its log record (a header) logged with
// the organization. A container that doesn't start, or is lost before it
// answers, is the builder unavailable (503).
//
// The platform owns the container's life: with no inactivity timeout set,
// Cloudflare stops a container shortly after its object becomes inactive
// (the answer streamed, or the object reset; measured: 16 to 24 s), so
// nothing here stops it or keeps a timer. A build that doesn't answer is
// bounded by the builder's own `buildMs` (five minutes), behind it by the
// platform's own cap on an object's pending work (15 minutes).

/** The port the builder serves on in its container (packages/builder's src/main.ts). */
const builderPort = 8080;

/** One container: what every graph measured builds in, with room (findings: package-builds-container-test). */
const instance = { vcpu: 1, memoryMib: 2048, diskMb: 4000 };

/** The builder's log record, as its answer's `x-builder-log` header carries it (packages/builder's `logHeader`). */
const recordSchema = z
  .object({ level: z.enum(["info", "warn", "error"]), event: z.string() })
  .catchall(z.union([z.string(), z.number()]));

/** Whether the builder behind `port` answers its health check. */
const serving = async (port: Fetcher): Promise<boolean> => {
  try {
    const health = await port.fetch("http://container/health", {
      signal: AbortSignal.timeout(1000),
    });
    return health.ok;
  } catch {
    return false;
  }
};

export class BuilderInstance extends DurableObject {
  /** One build: a fresh container, the builder's answer passed on as it streams. */
  override async fetch(request: Request): Promise<Response> {
    const { container } = this.ctx;
    const organization = request.headers.get("x-grasp-organization") ?? "";
    const asked = Date.now();
    let step = "start";
    try {
      if (container === undefined) {
        throw new Error("The builder has no container.");
      }
      await container.interceptOutboundHttp(
        packagesHost,
        this.ctx.exports.PackageStore
      );
      container.start({
        image: container.images.builder ?? "",
        instance,
        enableInternet: false,
        env: { PACKAGES_URL: `http://${packagesHost}` },
      });
      // `start` returns before the builder listens: ready once it answers.
      const port = container.getTcpPort(builderPort);
      // oxlint-disable-next-line no-await-in-loop -- until it serves
      for (let tries = 0; !(await serving(port)); tries += 1) {
        if (tries >= 300) {
          throw new Error("The builder's container didn't start serving.");
        }
        // oxlint-disable-next-line no-await-in-loop -- until it serves
        await scheduler.wait(100);
      }
      step = "request";
      const answer = await port.fetch(
        new Request(`http://container${new URL(request.url).pathname}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: request.body,
        })
      );
      let header: unknown = null;
      try {
        header = JSON.parse(answer.headers.get("x-builder-log") ?? "null");
      } catch {
        // No record: nothing to log.
      }
      const record = recordSchema.safeParse(header);
      if (record.success) {
        const { level, event, ...fields } = record.data;
        log[level](event, {
          ...fields,
          organization,
          startMs: Date.now() - asked - Number(fields.ms ?? 0),
        });
      }
      const passed = new Response(answer.body, answer);
      passed.headers.delete("x-builder-log");
      return passed;
    } catch {
      log.error("gateway.builder_lost", {
        step,
        ms: Date.now() - asked,
        organization,
      });
      return Response.json({ unavailable: true }, { status: 503 });
    }
  }
}
