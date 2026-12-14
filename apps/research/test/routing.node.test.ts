import { describe, expect, it } from "vite-plus/test";

import { researchRoute } from "../src/routing.ts";

const origin = "https://research.joingrasp.app";
const legacy = "https://interviews.joingrasp.app";
const id = "155131fc-435a-436b-a029-f3b218bcb5ac";
const visit = (path: string, host = origin, stage = "production") =>
  researchRoute(new Request(host + path), { STAGE: stage });

describe("Research origin routing", () => {
  it("uses only the visitor address supplied by Cloudflare", () => {
    const headers = new Headers({ "x-research-ip": "203.0.113.15" });
    const enroll = () =>
      researchRoute(new Request(`${origin}/api/enroll`, { headers }), {
        STAGE: "production",
      });
    expect(enroll()?.ip).toBeUndefined();
    headers.set("cf-connecting-ip", "invalid");
    expect(enroll()?.ip).toBeUndefined();
    for (const ip of ["192.0.2.1", "2001:db8::1"]) {
      headers.set("cf-connecting-ip", ip);
      expect(enroll()).toMatchObject({ ip, url: { origin } });
    }
  });

  it("isolates stages and indexes only public production pages", () => {
    const staging = "https://research.staging.joingrasp.app";
    expect(visit("/interviews", staging)).toBeNull();
    expect(visit("/interviews", origin, "staging")).toBeNull();
    expect(visit("/interviews", staging, "staging")).toMatchObject({
      indexable: false,
    });
    for (const path of ["/interviews", "/methodology", "/privacy"]) {
      const route = visit(path);
      expect(route).toMatchObject({ page: true, indexable: true });
      expect(route?.csp).toContain(
        "frame-src https://challenges.cloudflare.com"
      );
    }
  });

  it("keeps invitation pages private and excludes Turnstile", () => {
    const invite = visit(`/interviews/${id}`);
    expect(invite).toMatchObject({
      page: true,
      privateLink: true,
      indexable: false,
    });
    expect(invite?.csp).toContain(`${origin}/assets/`);
    expect(invite?.csp).not.toContain("challenges.cloudflare.com");
    expect(visit("/interviews/invalid")).toBeNull();
    expect(visit("/api/catalog")?.indexable).toBeFalsy();
  });

  it("keeps issued personal links and their sessions on the original host", () => {
    for (const path of ["/", "/experiments/interview"]) {
      expect(visit(`${path}?i=${id}`, legacy)).toMatchObject({
        page: true,
        privateLink: true,
        indexable: false,
        url: { origin: legacy },
      });
    }
    expect(visit("/api/session", legacy)?.url.origin).toBe(legacy);
    expect(visit("/assets/app.js", legacy)?.page).toBeFalsy();
    for (const path of [
      "/api/catalog",
      "/api/enroll",
      "/",
      "/?i=bad",
      "/interviews",
      `/interviews/${id}`,
      "/privacy",
    ]) {
      expect(visit(path, legacy)).toBeNull();
    }
  });
});
