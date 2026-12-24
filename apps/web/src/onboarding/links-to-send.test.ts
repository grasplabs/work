import type { LinkToSend } from "@grasp-os/shared/onboarding";
import { interviewPagePath } from "@grasp-os/shared/page-paths";
import { describe, expect, it } from "vite-plus/test";

import { linksCsv } from "./links-to-send.ts";

const link = (
  person: string,
  out: boolean,
  fresh: boolean,
  name = person
): LinkToSend => ({
  person,
  name,
  team: "Sales",
  email: "",
  path: out ? interviewPagePath : null,
  fresh,
  mailFailed: false,
});

describe("the links the admin takes", () => {
  it("go into a spreadsheet as text, never as a formula, and without links not out", () => {
    expect(
      linksCsv(
        [link("a", true, true, "=HYPERLINK(1)"), link("b", false, false)],
        "https://acme.test",
        ["Name", "Email", "Team", "Link"]
      )
    ).toBe(
      `Name,Email,Team,Link\n'=HYPERLINK(1),,Sales,https://acme.test${interviewPagePath}`
    );
  });
});
