import { errorPayloadSchema } from "@grasp-os/shared/errors";
import { connectVersionPath } from "@grasp-os/shared/provision-probe";
import { routerSecretHeader } from "@grasp-os/shared/router";
import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import worker from "../src/index.ts";
import { routed } from "./sign-in.ts";

const requestIdHeader = "x-request-id";

/** A request with the secret header set to `presented`, or without it. */
const presenting = (url: string, presented: string | null) => {
  const headers = new Headers();
  if (presented !== null) {
    headers.set(routerSecretHeader, presented);
  }
  return new Request(url, { headers });
};

/** The error of a response, checked against the shared shape. */
const errorOf = async (response: Response) => {
  const payload = errorPayloadSchema.parse(await response.json());
  return {
    status: response.status,
    code: payload.code,
    requestIdMatches:
      payload.details?.requestId === response.headers.get(requestIdHeader),
  };
};

/** Stands in for the static assets, to see what core hands them. */
const assetsThat = (handle: (request: Request) => Response): Fetcher => ({
  fetch: async (input, init) =>
    await Promise.resolve(handle(new Request(input, init))),
  connect: () => {
    throw new Error("Core never opens sockets to its assets");
  },
});

describe("router secret", () => {
  it("refuses every path without the secret, static files included", async () => {
    const paths = [
      "/",
      "/index.html",
      "/assets/index-DkT3x9aQ.js",
      "/health",
      connectVersionPath,
      "/rpc",
      "/api/x",
    ];
    const errors = await Promise.all(
      paths.map(
        async (path) =>
          await errorOf(await exports.default.fetch(`https://core${path}`))
      )
    );
    for (const error of errors) {
      expect(error).toStrictEqual({
        status: 403,
        code: "request.forbidden",
        requestIdMatches: true,
      });
    }
  });

  it("refuses a wrong secret, however close, static files included", async () => {
    const secret = env.ROUTER_SECRET;
    const wrong = [
      "",
      secret.slice(0, -1),
      `${secret}x`,
      secret.toUpperCase(),
      `${secret}, ${secret}`,
    ];
    const paths = ["/health", "/", "/assets/index-DkT3x9aQ.js"];
    const responses = await Promise.all(
      paths.flatMap((path) =>
        wrong.map(
          async (presented) =>
            await exports.default.fetch(
              presenting(`https://core${path}`, presented)
            )
        )
      )
    );
    expect(responses.map((response) => response.status)).toStrictEqual(
      paths.flatMap(() => wrong.map(() => 403))
    );
  });

  it("lets a request with the right secret through", async () => {
    const response = await routed("/health");
    expect(response.status).toBe(200);
  });

  it("names the version answering in its health check", async () => {
    const response = await routed("/health");
    await expect(response.json()).resolves.toStrictEqual({
      ok: true,
      version: env.CF_VERSION_METADATA.id,
    });
  });

  it("refuses everything while no secret is configured", async () => {
    const unconfigured = { ...env, ROUTER_SECRET: "" };
    const responses = await Promise.all(
      [null, ""].map(
        async (presented) =>
          await worker.fetch(
            presenting("https://core/health", presented),
            unconfigured,
            createExecutionContext()
          )
      )
    );
    expect(responses.map((response) => response.status)).toStrictEqual([
      403, 403,
    ]);
  });

  it("accepts the previous secret too while rotating, and only then", async () => {
    const previous = "previous-router-secret";
    const rotating = { ...env, ROUTER_SECRET_PREVIOUS: previous };
    const presented = [env.ROUTER_SECRET, previous, `${previous}x`, ""];

    const whileRotating = await Promise.all(
      presented.map(
        async (secret) =>
          await worker.fetch(
            presenting("https://core/health", secret),
            rotating,
            createExecutionContext()
          )
      )
    );
    const afterwards = await worker.fetch(
      presenting("https://core/health", previous),
      env,
      createExecutionContext()
    );

    expect(whileRotating.map((response) => response.status)).toStrictEqual([
      200, 200, 403, 403,
    ]);
    expect(afterwards.status).toBe(403);
  });

  it("refuses everything with only a previous secret configured", async () => {
    const previous = "previous-router-secret";
    const response = await worker.fetch(
      presenting("https://core/health", previous),
      { ...env, ROUTER_SECRET: "", ROUTER_SECRET_PREVIOUS: previous },
      createExecutionContext()
    );
    expect(response.status).toBe(403);
  });

  it("skips the check in local development, for this machine only", async () => {
    const local = { ...env, ROUTER_SECRET: "", DEV_SKIP_ROUTER_SECRET: "true" };
    const fromHere = await worker.fetch(
      new Request("http://localhost:8787/health"),
      local,
      createExecutionContext()
    );
    expect(fromHere.status).toBe(200);

    const fromElsewhere = await worker.fetch(
      new Request("https://core.example.com/health"),
      local,
      createExecutionContext()
    );
    expect(fromElsewhere.status).toBe(403);
  });

  it("only skips the check when the dev flag is exactly true", async () => {
    const flags = ["", "false", "1", "TRUE"];
    const responses = await Promise.all(
      flags.map(async (flag) => {
        const local = { ...env, DEV_SKIP_ROUTER_SECRET: flag };
        return await worker.fetch(
          new Request("http://localhost:8787/health"),
          local,
          createExecutionContext()
        );
      })
    );
    expect(responses.map((response) => response.status)).toStrictEqual(
      flags.map(() => 403)
    );
  });

  it("strips the secret before anything else sees the request", async () => {
    const paths = ["/index.html", "/", "/assets/index-DkT3x9aQ.js"];
    const seen: Request[] = [];
    const assets = assetsThat((request) => {
      seen.push(request);
      return new Response("ok");
    });
    const responses = await Promise.all(
      paths.map(
        async (path) =>
          await worker.fetch(
            new Request(`https://core${path}`, {
              headers: {
                [routerSecretHeader]: env.ROUTER_SECRET,
                accept: "text/html",
              },
            }),
            { ...env, ASSETS: assets },
            createExecutionContext()
          )
      )
    );

    expect(responses.map((response) => response.status)).toStrictEqual(
      paths.map(() => 200)
    );
    expect(
      seen.map((request) => new URL(request.url).pathname).toSorted()
    ).toStrictEqual(paths.toSorted());
    for (const request of seen) {
      expect(request.headers.has(routerSecretHeader)).toBeFalsy();
      expect(request.headers.get("accept")).toBe("text/html");
    }
  });
});

describe("routing", () => {
  it("serves the frontend's files", async () => {
    const response = await routed("/");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    await expect(response.text()).resolves.toContain('<div id="root">');
  });

  it("serves the frontend for its own routes, as a single-page app", async () => {
    const response = await routed("/apps/some-app");
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toContain('<div id="root">');
  });

  it("lets a browser keep a hashed file for a year, and every page only once checked again", async () => {
    // The static files as a dispatch namespace answers them: max-age=0 for
    // every one (GRA-430), and index.html for any path that isn't a file.
    const files: Record<string, { body: string; type: string }> = {
      "/assets/index-DkT3x9aQ.js": {
        body: "export {};",
        type: "text/javascript",
      },
      "/assets/index-C2bWq7Zp.css": { body: "body{}", type: "text/css" },
      "/favicon.svg": { body: "<svg/>", type: "image/svg+xml" },
    };
    const assets = assetsThat((request) => {
      const file = files[new URL(request.url).pathname] ?? {
        body: '<div id="root"></div>',
        type: "text/html",
      };
      return new Response(file.body, {
        headers: {
          "content-type": file.type,
          "cache-control": "public, max-age=0, must-revalidate",
        },
      });
    });
    /** The cache-control core answers `path` with. */
    const cacheOf = async (path: string) => {
      const response = await worker.fetch(
        presenting(`https://core${path}`, env.ROUTER_SECRET),
        { ...env, ASSETS: assets },
        createExecutionContext()
      );
      await response.body?.cancel();
      return response.headers.get("cache-control");
    };
    const year = "public, max-age=31536000, immutable";

    expect({
      script: await cacheOf("/assets/index-DkT3x9aQ.js"),
      style: await cacheOf("/assets/index-C2bWq7Zp.css"),
      index: await cacheOf("/"),
      route: await cacheOf("/apps/some-app"),
      // A hashed name the build doesn't have answers index.html: never
      // kept, or a release could never replace it.
      missing: await cacheOf("/assets/gone-Zz99Yy88.js"),
      // Not named by its hash: as the static files answered it.
      unhashed: await cacheOf("/favicon.svg"),
    }).toStrictEqual({
      script: year,
      style: year,
      index: "no-cache",
      route: "no-cache",
      missing: "no-cache",
      unhashed: "public, max-age=0, must-revalidate",
    });
  });

  it("answers a path the static files would read as another with a 404, without asking them", async () => {
    // The browser matches the page's policy on the path as written; the
    // static files would decode these into a path outside the frontend's.
    const asked: string[] = [];
    const assets = assetsThat((request) => {
      asked.push(new URL(request.url).pathname);
      return new Response("ok");
    });
    const paths = [
      "/assets/..%2Fdocs/x",
      "/assets/..%5Chealth",
      "/assets/%2e%2e%2Fhealth",
      "/assets/%E0%A4%A",
    ];
    const errors = await Promise.all(
      paths.map(
        async (path) =>
          await errorOf(
            await worker.fetch(
              presenting(`https://core${path}`, env.ROUTER_SECRET),
              { ...env, ASSETS: assets },
              createExecutionContext()
            )
          )
      )
    );
    expect(errors).toStrictEqual(
      paths.map(() => ({
        status: 404,
        code: "request.not_found",
        requestIdMatches: true,
      }))
    );
    expect(asked).toStrictEqual([]);
  });

  it("answers unknown API routes with a 404 error, not the frontend", async () => {
    const paths = ["/api", "/api/", "/api/unknown"];
    const errors = await Promise.all(
      paths.map(async (path) => await errorOf(await routed(path)))
    );
    for (const error of errors) {
      expect(error).toStrictEqual({
        status: 404,
        code: "request.not_found",
        requestIdMatches: true,
      });
    }
  });

  it("gives every response its own request ID, static files included", async () => {
    const responses = await Promise.all(
      ["/health", "/health", "/", "/assets/index-DkT3x9aQ.js"].map(
        async (path) => await routed(path)
      )
    );
    const ids = responses.map((response) =>
      response.headers.get(requestIdHeader)
    );
    expect(ids.every((id) => id !== null && id !== "")).toBeTruthy();
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("answers an unexpected failure with a 500 that leaks nothing", async () => {
    const assets = assetsThat(() => {
      throw new Error("Bucket grasp-internal unreachable at /srv/assets.ts:12");
    });
    const request = presenting("https://core/", env.ROUTER_SECRET);
    const response = await worker.fetch(
      request,
      { ...env, ASSETS: assets },
      createExecutionContext()
    );

    const body = await response.clone().text();
    expect(body).not.toContain("grasp-internal");
    expect(body).not.toContain("assets.ts");
    await expect(errorOf(response)).resolves.toStrictEqual({
      status: 500,
      code: "internal.unexpected",
      requestIdMatches: true,
    });
  });
});

/** A request's log line, the part that says who served it. */
const requestLine = z.object({
  event: z.literal("request"),
  requestId: z.string(),
  isolate: z.string(),
  isolateRequests: z.number(),
});

describe("each request's log line", () => {
  it("names the isolate that served it, and how many it has served, static files included", async () => {
    const logged = vi.spyOn(console, "info");
    const first = await routed("/assets/index-DkT3x9aQ.js");
    const second = await routed("/health");
    const lines = logged.mock.calls.flatMap(([fields]: unknown[]) => {
      const line = requestLine.safeParse(fields);
      return line.success ? [line.data] : [];
    });
    logged.mockRestore();
    const lineOf = (response: Response) =>
      lines.find(
        ({ requestId }) => requestId === response.headers.get(requestIdHeader)
      );
    const before = lineOf(first);
    expect(lineOf(second)).toStrictEqual({
      event: "request",
      requestId: second.headers.get(requestIdHeader),
      isolate: before?.isolate,
      isolateRequests: (before?.isolateRequests ?? 0) + 1,
    });
  });
});
