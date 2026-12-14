import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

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
});
