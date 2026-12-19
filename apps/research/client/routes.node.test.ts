import { describe, expect, it } from "vite-plus/test";

import { interviewPath, inviteOf, routeOf } from "./routes.ts";

const id = "155131fc-435a-436b-a029-f3b218bcb5ac";

describe("Research site routes", () => {
  it("opens the sign-up, an invitation and the information pages, with or without a trailing slash", () => {
    expect(routeOf(interviewPath)).toStrictEqual({ page: "interviews" });
    expect(routeOf("/interviews/")).toStrictEqual({ page: "interviews" });
    expect(routeOf(`/interviews/${id}/`)).toStrictEqual({
      page: "interview",
      id,
    });
    expect(routeOf("/privacy/")).toStrictEqual({
      page: "info",
      name: "privacy",
    });
    expect(routeOf("/methodology")).toStrictEqual({
      page: "info",
      name: "methodology",
    });
  });

  it("finds nothing at any other address", () => {
    for (const path of [
      "/",
      "/about",
      "/experiments/interview",
      "/papers/first-look",
      "/interviews/not-an-id",
      `/interviews/${id}/results`,
      `/interview/${id}`,
      "/api/catalog",
    ]) {
      expect(routeOf(path)).toStrictEqual({ page: "missing" });
    }
  });

  it("opens an invitation from its own path on the site, and nothing else", () => {
    expect(inviteOf(`/interviews/${id}`)).toBe(id);
    for (const path of [
      "/",
      "/experiments/interview",
      interviewPath,
      "/interviews/not-an-id",
    ]) {
      expect(inviteOf(path)).toBeNull();
    }
  });
});
