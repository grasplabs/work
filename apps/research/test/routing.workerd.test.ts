import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import worker from "../src/index.ts";

const origin = "https://research.joingrasp.app";
const legacy = "https://interviews.joingrasp.app";
const invite = "?i=155131fc-435a-436b-a029-f3b218bcb5ac";
const visit = async (url: string, cookie = "", method = "GET") =>
  await worker.fetch(new Request(url, { headers: { cookie }, method }), {
    LAB: env.LAB,
    ASSETS: env.ASSETS,
    STAGE: "production",
  });

describe("Interview navigation", () => {
  it("redirects the public root without setting a session", async () => {
    const response = await visit(`${origin}/?source=mail`);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${origin}/interviews`);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it.each(["/", "/experiments/interview"])(
    "retains the original host and cookie for issued links on %s",
    async (path) => {
      const url = `${legacy}${path}${invite}`;
      const response = await visit(url);
      expect(response.status).toBe(200);
      const cookie = response.headers.get("set-cookie");
      expect(cookie).toMatch(
        /^__Host-lab=[\w-]{43}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/u
      );
      const resumed = await visit(url, cookie?.split(";")[0]);
      expect(resumed.status).toBe(200);
      expect(resumed.headers.get("set-cookie")).toBeNull();
    }
  );

  it.each([
    `${origin}/`,
    `${origin}/interviews`,
    `${origin}/methodology`,
    `${origin}/privacy`,
    `${origin}/robots.txt`,
    `${legacy}/${invite}`,
    `${legacy}/experiments/interview${invite}`,
    `${legacy}/robots.txt`,
  ])("keeps %s out of search indexes", async (url) => {
    const response = await visit(url);
    expect(response.status).toBeLessThan(400);
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it.each([origin, legacy])(
    "disallows every crawler in robots.txt on %s",
    async (host) => {
      const response = await visit(`${host}/robots.txt`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(
        "text/plain; charset=utf-8"
      );
      await expect(response.text()).resolves.toBe(
        "User-agent: *\nDisallow: /\n"
      );
      const post = await visit(`${host}/robots.txt`, "", "POST");
      expect(post.status).toBe(405);
      expect(post.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
  );

  it("answers a path with no page with the page, a 404 and the page's headers", async () => {
    const response = await visit(`${origin}/papers/first-look`);
    const old = await visit(`${legacy}/papers/first-look`);
    expect({
      status: response.status,
      body: await response.text(),
      csp: response.headers
        .get("content-security-policy")
        ?.startsWith("default-src 'self'"),
      turnstile: response.headers
        .get("content-security-policy")
        ?.includes("frame-src https://challenges.cloudflare.com"),
      cache: response.headers.get("cache-control"),
      robots: response.headers.get("x-robots-tag"),
      old: old.status,
    }).toStrictEqual({
      status: 404,
      body: "Interview",
      csp: true,
      turnstile: true,
      cache: "private, no-store",
      robots: "noindex, nofollow",
      old: 404,
    });
  });

  it("lets browsers keep a built asset for good, and nothing else", async () => {
    const asset = await visit(`${origin}/assets/app-1a2b3c.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable"
    );
    const page = await visit(`${origin}/interviews`);
    expect(page.headers.get("cache-control")).toBe("private, no-store");
  });

  it("answers an unexpected failure with a 500 and logs where, never what", async () => {
    const failures = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // A study missing its settings row, which only a broken database is.
      await runInDurableObject(env.LAB.getByName("research"), (_, ctx) => {
        ctx.storage.sql.exec("DELETE FROM settings");
      });
      const response = await worker.fetch(
        new Request(`${origin}/api/catalog`),
        {
          LAB: env.LAB,
          ASSETS: env.ASSETS,
          STAGE: "production",
          DURABLE_OBJECT_JURISDICTION: "none",
        }
      );
      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toStrictEqual({
        code: "internal.unexpected",
      });
      const logged = JSON.stringify(failures.mock.calls);
      expect({
        event: failures.mock.calls.map((call): unknown => call[0]),
        name: logged.includes('"name":"Error"'),
        stack: logged.includes('"stack":"'),
        message: logged.includes("Missing research settings"),
      }).toStrictEqual({
        event: ["research.unexpected"],
        name: true,
        stack: true,
        message: false,
      });
    } finally {
      failures.mockRestore();
      await reset();
    }
  });
});
