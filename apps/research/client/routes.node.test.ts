import { describe, expect, it } from "vite-plus/test";

import {
  anotherInterview,
  interviewPath,
  inviteOf,
  routeOf,
} from "./routes.ts";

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

  it("opens an invitation from its own path or an issued link, and nothing else", () => {
    expect(inviteOf(`/interviews/${id}`, "")).toBe(id);
    expect(inviteOf(`/interviews/${id}`, "?i=other")).toBe(id);
    expect(inviteOf("/", `?i=${id}`)).toBe(id);
    expect(inviteOf("/experiments/interview", `?i=${id}`)).toBe(id);
    for (const [path, search] of [
      ["/", "?i="],
      ["/", "?i=private"],
      ["/", ""],
      [interviewPath, `?i=${id}`],
      ["/privacy", `?i=${id}`],
      ["/interviews/not-an-id", ""],
    ] as const) {
      expect(inviteOf(path, search)).toBeNull();
    }
  });

  it("leads an issued link to its stage’s own sign-up for another interview", () => {
    expect(anotherInterview("https://interviews.staging.joingrasp.app")).toBe(
      "https://research.staging.joingrasp.app/interviews"
    );
    expect(anotherInterview("https://interviews.joingrasp.app")).toBe(
      "https://research.joingrasp.app/interviews"
    );
    expect(anotherInterview("https://research.joingrasp.app")).toBe(
      interviewPath
    );
  });
});
