import { describe, expect, it } from "vite-plus/test";

import { topics } from "./fixtures.ts";
import type { Topic } from "./fixtures.ts";
import { heightOn, hollowAt, inLens, landOf, openOn, span } from "./terrain.ts";

const topicOf = (id: string): Topic => {
  const topic = topics.find((each) => each.id === id);
  if (topic === undefined) {
    throw new Error(`No topic ${id}`);
  }
  return topic;
};

describe("the land of the landscape", () => {
  it("stands higher today than a month ago, where things were learned since", () => {
    const pricing = topicOf("pricing");
    expect(heightOn(pricing, 0, "all")).toBeGreaterThan(
      heightOn(pricing, span, "all")
    );
  });

  it("stands higher where more is known, and more recently", () => {
    expect(heightOn(topicOf("pricing"), 0, "all")).toBeGreaterThan(
      heightOn(topicOf("hiring"), 0, "all")
    );
  });

  it("flattens what a lens is not about", () => {
    const aside = topics.filter((topic) => !inLens("contested", topic));
    expect(aside.length).toBeGreaterThan(0);
    for (const topic of aside) {
      expect(heightOn(topic, 0, "contested")).toBeLessThan(0.1);
    }
  });

  it("has a hollow for each open question, on the land", () => {
    const land = landOf(6000);
    const faded = openOn(0).filter((gap) => {
      const place = hollowAt(gap);
      return !land.x.some(
        (x, dot) =>
          (land.shore[dot] ?? 0) > 0.4 &&
          Math.hypot(x - place.x, (land.z[dot] ?? 0) - place.z) < 0.05
      );
    });
    expect(openOn(0)).not.toHaveLength(0);
    expect(faded).toStrictEqual([]);
  });
});
