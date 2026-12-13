import { describe, expect, it } from "vite-plus/test";

import { stages } from "../edge/stages.ts";
import { researchRoute } from "../src/routing.ts";

const env = { STAGE: "production" };
const origin = "https://research.joingrasp.com";
const headers = {
  "cf-worker": "joingrasp.com",
  "cf-connecting-ip": "2a06:98c0:3600::103",
  "x-research-origin": origin,
  "x-research-ip": "203.0.113.15",
};
const visit = (path: string, extra: Record<string, string> = {}) =>
  researchRoute(
    new Request(stages.production.upstream + path, {
      headers: { ...headers, ...extra },
    }),
    env
  );

const direct = (path: string) =>
  researchRoute(new Request(stages.production.upstream + path), env);
describe("Research origin routing", () => {
  it("uses the edge visitor address for verified cross-zone requests only", () => {
    expect(visit("/api/enroll")).toMatchObject({
      ip: "203.0.113.15",
      url: { origin },
    });
    for (const name of ["cf-worker", "cf-connecting-ip", "x-research-origin"]) {
      expect(visit("/api/enroll", { [name]: "forged" })).toBeNull();
    }
    expect(
      visit("/api/enroll", { "x-research-ip": "bogus" })?.ip
    ).toBeUndefined();
    expect(
      researchRoute(new Request(stages.staging.upstream, { headers }), env)
    ).toBeNull();
  });

  it("serves catalog routes with the public CSP, never indexes an invite", () => {
    for (const path of [
      "/",
      "/experiments/interview",
      "/methodology",
      "/papers/new",
    ]) {
      const route = visit(path);
      expect(route).toMatchObject({ page: true, indexable: true });
      expect(route?.csp).toContain(
        "frame-src https://challenges.cloudflare.com"
      );
    }
    const invite = visit("/experiments/interview?i=private");
    expect(invite?.indexable).toBeFalsy();
    expect(invite?.csp).toContain(`${origin}/assets/`);
    expect(invite?.csp).not.toContain("challenges.cloudflare.com");
    expect(visit("/assets/app.js")?.page).toBeFalsy();
    expect(visit("/api/catalog")?.indexable).toBeFalsy();
  });

  it("keeps issued personal links and their sessions on the original host", () => {
    expect(direct("/?i=original")).toMatchObject({
      page: true,
      indexable: false,
      url: { origin: stages.production.upstream },
    });
    expect(direct("/api/session")?.url.origin).toBe(stages.production.upstream);
    expect(direct("/api/catalog")).toBeNull();
    expect(direct("/api/enroll")).toBeNull();
    expect(direct("/")).toBeNull();
  });
});
