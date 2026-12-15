import { describe, expect, it } from "vite-plus/test";

import {
  anotherInterview,
  interviewPath,
  inviteOf,
  isLegacyOrigin,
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

  it("opens an invitation from its own path on the site, and nothing else", () => {
    expect(inviteOf(`/interviews/${id}`, "", false)).toBe(id);
    expect(inviteOf(`/interviews/${id}`, "?i=other", false)).toBe(id);
    for (const [path, search] of [
      ["/", `?i=${id}`],
      ["/experiments/interview", `?i=${id}`],
      ["/", ""],
      [interviewPath, `?i=${id}`],
      ["/interviews/not-an-id", ""],
    ] as const) {
      expect(inviteOf(path, search, false)).toBeNull();
    }
  });

  it("opens only an issued link on the old host", () => {
    expect(inviteOf("/", `?i=${id}`, true)).toBe(id);
    expect(inviteOf("/experiments/interview", `?i=${id}`, true)).toBe(id);
    for (const [path, search] of [
      ["/", "?i="],
      ["/", "?i=private"],
      ["/", ""],
      [interviewPath, `?i=${id}`],
      ["/privacy", `?i=${id}`],
      [`/interviews/${id}`, ""],
    ] as const) {
      expect(inviteOf(path, search, true)).toBeNull();
    }
  });

  it("knows the old host of every stage and nothing else", () => {
    expect(isLegacyOrigin("https://interviews.joingrasp.app")).toBeTruthy();
    expect(
      isLegacyOrigin("https://interviews.staging.joingrasp.app")
    ).toBeTruthy();
    expect(isLegacyOrigin("https://research.joingrasp.app")).toBeFalsy();
    expect(isLegacyOrigin("http://interviews.joingrasp.app")).toBeFalsy();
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
