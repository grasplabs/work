import type { ResearchContent } from "@grasp-os/shared/interview-lab";
import { describe, expect, it } from "vite-plus/test";

import {
  anotherInterview,
  contentKinds,
  interviewPath,
  inviteOf,
  kindsIn,
  ordered,
  paragraphsOf,
  pathOf,
  routeOf,
} from "./routes.ts";

const piece = (
  kind: ResearchContent["kind"],
  slug: string,
  featured = false
): ResearchContent => ({
  slug,
  kind,
  title: slug,
  description: slug,
  body: "",
  url: "",
  minutes: 0,
  featured,
  published: true,
});

describe("Research portal routes", () => {
  it("leads every piece's address back to that piece", () => {
    for (const kind of contentKinds) {
      expect(routeOf(pathOf({ kind, slug: "first-look" }))).toStrictEqual({
        page: "content",
        kind,
        slug: "first-look",
      });
    }
    expect(pathOf({ kind: "study", slug: "teams" })).toBe("/studies/teams");
    expect(routeOf(interviewPath)).toStrictEqual({
      page: "content",
      kind: "experiment",
      slug: "interview",
    });
  });

  it("returns an earlier invitation to its stage’s public experiment", () => {
    expect(anotherInterview("https://interviews.staging.joingrasp.app")).toBe(
      "https://research.staging.joingrasp.com/experiments/interview"
    );
    expect(anotherInterview("https://interviews.joingrasp.app")).toBe(
      "https://research.joingrasp.com/experiments/interview"
    );
    expect(anotherInterview("https://research.joingrasp.com")).toBe(
      interviewPath
    );
  });

  it("opens the home and information pages, with or without a trailing slash", () => {
    expect(routeOf("/")).toStrictEqual({ page: "home" });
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
      "/experiments",
      "/experiment/interview",
      "/papers/a/b",
      "/about/team",
      "/api/catalog",
    ]) {
      expect(routeOf(path)).toStrictEqual({ page: "missing" });
    }
  });

  it("claims only a link that names an invitation", () => {
    expect(inviteOf("?i=abc")).toBe("abc");
    expect(inviteOf("?i=")).toBeNull();
    expect(inviteOf("?kind=paper")).toBeNull();
  });

  it("offers a filter only for the kinds that are published, featured pieces first", () => {
    const content = [
      piece("paper", "a"),
      piece("experiment", "interview"),
      piece("paper", "b", true),
    ];
    expect(kindsIn(content)).toStrictEqual(["experiment", "paper"]);
    expect(ordered(content).map(({ slug }) => slug)).toStrictEqual([
      "b",
      "a",
      "interview",
    ]);
  });

  it("reads a body as plain paragraphs, markup and all", () => {
    expect(
      paragraphsOf("  First <b>line</b>\nsame paragraph\n\n \n\nSecond  ")
    ).toStrictEqual(["First <b>line</b>\nsame paragraph", "Second"]);
  });
});
