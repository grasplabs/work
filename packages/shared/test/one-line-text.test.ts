import { describe, expect, it } from "vite-plus/test";

import { platformNameSchema } from "../src/channel-accounts.ts";
import { eventSourceNameSchema } from "../src/event-sources.ts";
import { personNameSchema } from "../src/members.ts";
import { organizationNameSchema } from "../src/organization.ts";
import { uploadNameSchema } from "../src/uploads.ts";
import { emailTriggerNameSchema } from "../src/workflow-triggers.ts";

// A name is read in the middle of what others wrote: "Link your Slack
// account Ada?". One must not reorder or hide what stands around it.

/** U+202E, which turns the text after it around. */
const turned = "\u202E";

describe("names shown as one line", () => {
  it.each([
    { of: "a person", schema: personNameSchema },
    { of: "an organization", schema: organizationNameSchema },
    { of: "an event source", schema: eventSourceNameSchema },
    { of: "an email trigger", schema: emailTriggerNameSchema },
    { of: "a chat account", schema: platformNameSchema },
  ])(
    "take $of's name as written, and refuse one that breaks the line or turns the text around it",
    ({ schema }) => {
      const taken = (name: string) => schema.safeParse(name).success;
      expect({
        plain: taken("Zoë 👩\u200D💻"),
        turned: taken(`Ada${turned}`),
        broken: taken("Ada\u2028Bob"),
      }).toStrictEqual({ plain: true, turned: false, broken: false });
    }
  );
});

describe("an uploaded file's name", () => {
  it("loses its invisible formatting, so it never reads as another's", () => {
    expect(uploadNameSchema.parse(`invoice${turned}fdp.txt`)).toBe(
      "invoicefdp.txt"
    );
  });

  it("is refused with a folder's or a link's characters, or a control", () => {
    const names = ["a/b.txt", "a|b.txt", "a[1].txt", "a\u0085b.txt", turned];
    expect(
      names.filter((name) => uploadNameSchema.safeParse(name).success)
    ).toStrictEqual([]);
  });
});
