import { log } from "@grasp-os/shared/log";
import type { LogFields } from "@grasp-os/shared/log";
import { DurableObject } from "cloudflare:workers";

import { packagesHost } from "./package-store.ts";

// One build of the package builder (builder.ts): a container started for
// one request on the image the deploy built (`images.builder`, pinned by
// digest), 1 vCPU and 2 GiB, with no internet, its one way out
// `packagesHost`, routed to the package store; destroyed once its answer
// is read, or on any failure, so no build sees another's files and a
// build that filled the disk or the memory leaves nothing behind.
//
// The builder holds each build to its time (packages/builder's
// `buildMs`, five minutes) and answers past it itself; `requestMs` here,
// a minute longer for the container to start and answer, is the backstop
// for a builder that doesn't. A container lost before it answers (it
// didn't start, it stopped, its port closed, or it ran past `requestMs`)
// is the builder unavailable, as the builder itself would say (503):
// asked again later, never a failure of the gateway's.
//
// The builder's log record comes back with its answer (`logHeader`) and
// is logged here, beside the gateway's own: a container's own output
// doesn't reach Workers Logs (staging, with its logs switched on).

/** The port the builder serves on in its container (packages/builder's src/main.ts). */
const builderPort = 8080;

/** One container: what every graph measured builds in, with room (findings: package-builds-container-test). */
const instance = { vcpu: 1, memoryMib: 2048, diskMb: 4000 };

/** The longest a request holds its container: the builder's own five minutes and one more. */
const requestMs = 6 * 60 * 1000;

/** The header the builder's answer carries its log record in (packages/builder's `logHeader`). */
const logHeader = "x-builder-log";

/** The builder's record `header` holds, its plain fields only; none from anything else. */
const recordOf = (
  header: string | null
):
  | { level: "info" | "warn" | "error"; event: string; fields: LogFields }
  | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(header ?? "null");
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return undefined;
  }
  const fields: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === "string" || typeof value === "number") {
      fields[key] = value;
    }
  }
  const { level, event, ...rest } = fields;
  return (level === "info" || level === "warn" || level === "error") &&
    typeof event === "string" &&
    event.startsWith("builder.")
    ? { level, event, fields: rest }
    : undefined;
};

/** Where a build stopped before the builder answered. */
type Lost = "start" | "request" | "time";

/** The container lost at `step`, as an error to answer for. */
const lost = (step: Lost): Error =>
  new Error(`The builder's container was lost at ${step}.`, { cause: step });

/** The step `error` says the container was lost at; a request's where it says none. */
const stepOf = (error: unknown): Lost =>
  error instanceof Error && (error.cause === "start" || error.cause === "time")
    ? error.cause
    : "request";

export class BuilderInstance extends DurableObject {
  /** One build: a fresh container, its answer, the container destroyed. */
  override async fetch(request: Request): Promise<Response> {
    const { container } = this.ctx;
    if (container === undefined) {
      return Response.json(
        { error: "The builder has no container." },
        { status: 500 }
      );
    }
    const asked = Date.now();
    const { promise: late, reject } = Promise.withResolvers<never>();
    const timer = setTimeout(() => {
      reject(lost("time"));
    }, requestMs);
    try {
      return await Promise.race([this.#answered(container, request), late]);
    } catch (error) {
      log.error("gateway.builder_lost", {
        step: stepOf(error),
        ms: Date.now() - asked,
      });
      return Response.json({ unavailable: true }, { status: 503 });
    } finally {
      clearTimeout(timer);
      try {
        await container.destroy();
      } catch {
        // Never started, or gone already.
      }
    }
  }

  /** `request` answered by a container started for it, read whole, its log record logged. */
  async #answered(container: Container, request: Request): Promise<Response> {
    const asked = Date.now();
    await this.#started(container);
    const startMs = Date.now() - asked;
    const { pathname } = new URL(request.url);
    let status: number;
    let headers: Headers;
    let body: ArrayBuffer;
    try {
      const answer = await container
        .getTcpPort(builderPort)
        .fetch(new Request(`http://container${pathname}`, request));
      ({ status, headers } = answer);
      body = await answer.arrayBuffer();
    } catch {
      throw lost("request");
    }
    const record = recordOf(headers.get(logHeader));
    if (record !== undefined) {
      log[record.level](record.event, { ...record.fields, startMs });
    }
    const passed = new Headers(headers);
    passed.delete(logHeader);
    return new Response(body, { status, headers: passed });
  }

  /** The container started on the deploy's image, and serving. */
  async #started(container: Container): Promise<void> {
    try {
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
    } catch {
      throw lost("start");
    }
    for (let attempt = 0; attempt < 300; attempt += 1) {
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
      await scheduler.wait(100);
    }
    throw lost("start");
  }
}
