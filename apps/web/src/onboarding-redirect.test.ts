import { describe, expect, it } from "vite-plus/test";

import { heldWhileOnboarding } from "./onboarding-redirect.ts";

// Where someone signed in is held while their company's onboarding isn't
// behind it: its admins in the onboarding, or on the interviews' page
// alone; everyone else waiting.

const admin = { role: "admin" } as const;
const member = { role: "user" } as const;

describe("someone signed in while the company onboards", () => {
  it.each([
    { who: "an admin", identity: admin, path: "/", to: "/setup" },
    {
      who: "an admin on a link",
      identity: admin,
      path: "/inbox",
      to: "/setup",
    },
    {
      who: "an admin on the interviews' own page in the Brain, which they see alone",
      identity: admin,
      path: "/brain/interviews",
      to: "/onboarding/interviews",
    },
    {
      who: "an admin on the interviews' own page, its address ending in a slash",
      identity: admin,
      path: "/brain/interviews/",
      to: "/onboarding/interviews",
    },
    {
      who: "an admin on the interviews' own page, its address in capitals",
      identity: admin,
      path: "/Brain/Interviews",
      to: "/onboarding/interviews",
    },
    {
      who: "an admin on the interviews' page alone",
      identity: admin,
      path: "/onboarding/interviews",
      to: "/onboarding/interviews",
    },
    {
      who: "an admin in the rest of the Brain",
      identity: admin,
      path: "/brain",
      to: "/setup",
    },
    { who: "a member", identity: member, path: "/", to: "/waiting" },
    {
      who: "a builder on a link",
      identity: { role: "builder" } as const,
      path: "/apps",
      to: "/waiting",
    },
  ])("holds $who: $to", ({ identity, path, to }) => {
    expect(heldWhileOnboarding({ path, identity, behind: false })).toBe(to);
  });

  it.each([admin, member])(
    "lets everyone go on once the onboarding is behind the company",
    (identity) => {
      expect(
        heldWhileOnboarding({ path: "/inbox", identity, behind: true })
      ).toBeNull();
    }
  );
});
