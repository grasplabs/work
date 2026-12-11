import { logHeader } from "@grasp-os/builder/protocol";
import { log } from "@grasp-os/shared/log";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";

import { builderMachine } from "./builder-machine.ts";
import { packagesHost } from "./package-store.ts";

// One build of the package builder (builder.ts): an object of its own,
// which starts a fresh container for its one request (the deploy's image,
// no internet, its one way out the package store) and passes the
// builder's answer on as it streams, its log record (a header) logged with
// the organization. A container that doesn't start, or is lost before it
// answers, is the builder unavailable (503).
//
// The container is destroyed once its answer has settled: read to its
// end, failed, or cancelled by its reader once the answer has begun (the
// builder sends it only when the build is done). A container that is lost
// is destroyed as it is answered unavailable. That is one call (the
// Container API's `destroy()`), with no timer, made as soon as the
// answer settles and waited for by the object (`waitUntil`): if it
// fails, or the object is reset before it is made, Cloudflare stops the
// container shortly after its object becomes inactive (measured: about
// 26 s), as it would with no call. A build that doesn't answer is bounded
// by the builder's own `buildMs` (five minutes), behind it by the
// platform's own cap on an object's pending work (15 minutes).
//
// A 200 of a build the builder says was built whole (its log record's
// `outcome`, with no `why` such as an incomplete types fetch) is marked
// cacheable (`cacheableHeader`): the same request makes the same answer
// under the same builder, which the gateway keeps for the next to ask it
// (builder.ts). Anything else (a refusal, a build too large, an
// incomplete types answer, a failure) is never kept.

/** The port the builder serves on in its container (packages/builder's src/main.ts). */
const builderPort = 8080;

/** The header the object marks an answer the gateway may keep with (builder.ts takes it off). */
export const cacheableHeader = "x-builder-cacheable";

/** The waits between health checks as the container starts: short at first, as most start fast, then every 100 ms. */
const healthWaitMs = (tries: number): number => Math.min(25 * 2 ** tries, 100);

/** The builder's log record, as its answer's `logHeader` carries it. */
const recordSchema = z
  .object({ level: z.enum(["info", "warn", "error"]), event: z.string() })
  .catchall(z.union([z.string(), z.number()]));

/** `container` stopped at once; if that fails, the platform stops it once its object is inactive. */
const destroyContainer = async (
  container: Container | undefined
): Promise<void> => {
  try {
    await container?.destroy();
  } catch {
    // Left to the platform.
  }
};

/** Whether the builder behind `port` answers its health check. */
const isServing = async (port: Fetcher): Promise<boolean> => {
  try {
    const health = await port.fetch("http://container/health", {
      signal: AbortSignal.timeout(1000),
    });
    await health.body?.cancel();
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
        instance: builderMachine,
        enableInternet: false,
        env: { PACKAGES_URL: `http://${packagesHost}` },
      });
      // `start` returns before the builder listens: ready once it answers,
      // unless its asker went first.
      const port = container.getTcpPort(builderPort);
      // oxlint-disable-next-line no-await-in-loop -- until it serves
      for (let tries = 0; !(await isServing(port)); tries += 1) {
        if (tries >= 300 || request.signal.aborted) {
          throw new Error("The builder's container didn't start serving.");
        }
        // oxlint-disable-next-line no-await-in-loop -- until it serves
        await scheduler.wait(healthWaitMs(tries));
      }
      step = "request";
      const answer = await port.fetch(
        new Request(`http://container${new URL(request.url).pathname}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: request.body,
          // Its asker gone, so is the build: the builder stops it.
          signal: request.signal,
        })
      );
      let header: unknown = null;
      try {
        header = JSON.parse(answer.headers.get(logHeader) ?? "null");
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
      // Passed on as it streams; the container destroyed once the answer
      // has been read from it to its end, or the stream has failed or
      // been cancelled.
      const { readable, writable } = new TransformStream<Uint8Array>();
      const passed = new Response(readable, answer);
      passed.headers.delete(logHeader);
      passed.headers.delete(cacheableHeader);
      if (
        answer.status === 200 &&
        record.data?.outcome === "built" &&
        record.data.why === undefined
      ) {
        passed.headers.set(cacheableHeader, "true");
      }
      this.ctx.waitUntil(
        (async () => {
          try {
            await (answer.body === null
              ? writable.close()
              : answer.body.pipeTo(writable));
          } catch {
            // Failed or cancelled: the reader sees it.
          }
          await destroyContainer(container);
        })()
      );
      return passed;
    } catch {
      log.error("gateway.builder_lost", {
        step,
        ms: Date.now() - asked,
        organization,
      });
      this.ctx.waitUntil(destroyContainer(container));
      return Response.json({ unavailable: true }, { status: 503 });
    }
  }
}
