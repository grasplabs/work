import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import worker from "../src/index.ts";

const visit = async (url: string, cookie = "") =>
  await worker.fetch(new Request(url, { headers: { cookie } }), {
    LAB: env.LAB,
    ASSETS: env.ASSETS,
    STAGE: "production",
  });

describe("Interview navigation", () => {
  it("redirects the public root without setting a session", async () => {
    const origin = "https://research.joingrasp.app";
    const response = await visit(`${origin}/?source=mail`);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${origin}/interviews`);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it.each(["/", "/experiments/interview"])(
    "retains the original host and cookie for issued links on %s",
    async (path) => {
      const url = `https://interviews.joingrasp.app${path}?i=155131fc-435a-436b-a029-f3b218bcb5ac`;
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
});
