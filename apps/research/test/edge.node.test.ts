import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import edge from "../edge/index.ts";

const production = "https://research.joingrasp.com";
const staging = "https://research.staging.joingrasp.com";
const cookie = `__Host-lab=${"a".repeat(43)}`;

const upstream = vi
  .fn<(url: URL, init: RequestInit) => Promise<Response>>()
  .mockResolvedValue(new Response("ok"));

const forwardedRequest = () => {
  const [call] = upstream.mock.calls;
  if (!call) {
    throw new Error("Expected a request to the research app");
  }
  return call;
};

const visit = async (
  url: string,
  init?: RequestInit,
  stage: "production" | "staging" = "production"
) => {
  vi.stubGlobal("fetch", upstream);
  return await edge.fetch(new Request(url, init), { STAGE: stage });
};

describe("Research public edge", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    upstream.mockClear();
  });

  it.each([
    [production, "staging"],
    [staging, "production"],
    [`${production}.example.org`, "production"],
    [`${production}:8443`, "production"],
    ["http://research.joingrasp.com", "production"],
  ] as const)("rejects %s on %s", async (origin, stage) => {
    const response = await visit(origin, {}, stage);
    expect(response.status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([undefined, staging, "null", `${production}/`])(
    "rejects POST origin %s",
    async (origin) => {
      const response = await visit(`${production}/api/enroll`, {
        method: "POST",
        headers: origin === undefined ? {} : { origin },
      });
      expect(response.status).toBe(403);
      expect(upstream).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["GET", "/api/session"],
    ["POST", "/api/catalog"],
    ["POST", "/api/manage"],
    ["GET", "/api/private"],
    ["POST", "/"],
    ["PUT", "/api/session"],
  ])("blocks %s %s", async (method, path) => {
    const response = await visit(production + path, {
      method,
      headers: { origin: production },
    });
    expect(response.status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("preserves recording bytes and clip credentials on upload", async () => {
    const audio = {
      "x-voice-pass": "pass",
      "x-clip-id": "clip",
      "x-clip-time": "1234",
    };
    await visit(`${production}/api/audio`, {
      method: "POST",
      headers: { origin: production, ...audio, "content-type": "audio/wav" },
      body: new Uint8Array([0, 1, 255]),
    });
    const [, init] = forwardedRequest();
    expect(Object.fromEntries(new Headers(init.headers))).toMatchObject(audio);
    await expect(new Response(init.body).bytes()).resolves.toStrictEqual(
      new Uint8Array([0, 1, 255])
    );
  });

  it.each(["session", "interview", "enroll", "speech", "results"])(
    "forwards only participant credentials for %s",
    async (route) => {
      const response = await visit(
        `${staging}/api/${route}`,
        {
          method: "POST",
          body: "{}",
          headers: {
            origin: staging,
            authorization: "Bearer other",
            cookie: `other=secret; ${cookie}; analytics=id`,
            "cf-access-jwt-assertion": "staff",
            "cf-connecting-ip": "192.0.2.1",
            "cf-worker": "spoofed",
            "content-type": "application/json",
            "x-interview-id": "participant",
            "x-research-origin": production,
            "x-research-ip": "spoofed",
            "x-forwarded-for": "spoofed",
            "x-voice-pass": "not-a-recording",
          },
        },
        "staging"
      );
      expect(response.status).toBe(200);
      const [url, init] = forwardedRequest();
      expect(url.href).toBe(
        `https://interviews.staging.joingrasp.app/api/${route}`
      );
      expect(init.method).toBe("POST");
      await expect(new Response(init.body).text()).resolves.toBe("{}");
      expect(Object.fromEntries(new Headers(init.headers))).toStrictEqual({
        origin: staging,
        cookie,
        "content-type": "application/json",
        "x-interview-id": "participant",
        "x-research-ip": "192.0.2.1",
        "x-research-origin": staging,
      });
    }
  );

  it.each([
    "/",
    "/experiments/interview?i=id",
    "/assets/main.js",
    "/api/catalog",
    "//other.example/path",
  ])(
    "keeps %s on the production upstream and preserves browser protections",
    async (path) => {
      upstream.mockResolvedValueOnce(
        new Response("page", {
          headers: {
            "content-security-policy": "default-src 'self'",
            "set-cookie": `${cookie}; Secure; HttpOnly; Path=/`,
            "cache-control": "public",
          },
        })
      );
      const response = await visit(production + path, {
        headers: { cookie: "other=secret", "x-research-ip": "spoofed" },
      });
      const [url, init] = forwardedRequest();
      expect(url.href).toBe(`https://interviews.joingrasp.app${path}`);
      expect(Object.fromEntries(new Headers(init.headers))).toStrictEqual({
        "x-research-origin": production,
      });
      expect(init.cache).toBe("no-store");
      expect(Object.fromEntries(response.headers)).toMatchObject({
        "cache-control": "private, no-store",
        "set-cookie": `${cookie}; Secure; HttpOnly; Path=/`,
        "content-security-policy": "default-src 'self'",
      });
      await expect(response.text()).resolves.toBe("page");
    }
  );

  it("stops redirects at the edge", async () => {
    const cancel = vi.fn<() => void>();
    upstream.mockResolvedValueOnce(
      new Response(new ReadableStream({ cancel }), {
        status: 302,
        headers: { location: "https://other.example" },
      })
    );
    const response = await visit(production);
    expect(upstream.mock.calls[0]?.[1].redirect).toBe("manual");
    expect(response.status).toBe(502);
    expect(response.headers.has("location")).toBeFalsy();
    expect(cancel).toHaveBeenCalledOnce();
  });
});
