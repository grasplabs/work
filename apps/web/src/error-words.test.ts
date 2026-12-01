import { i18n } from "@lingui/core";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { failureText } from "./error-words.ts";
import { messages as dutch } from "./locales/nl/messages.po";

/** A refusal as core sends it: its code, its English, its reference. */
const refusal = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code, details: { requestId: "r-1" } });

// What a person reads when core refuses with a code: the page's words for
// it in their language, with core's reference; core's English for a code
// the page has no words for.
describe("a refusal's text", () => {
  afterEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("is the page's words for its code, in the reader's language, with the reference", () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });

    expect(
      failureText(
        refusal(
          "workflow.run_format_unsupported",
          "This run was stopped by a Grasp update. Start the workflow again."
        )
      )
    ).toBe(
      "Deze run is gestopt door een Grasp-update. Start de workflow opnieuw. Reference: r-1"
    );
  });

  it("is core's own message for a code the page has no words for, or none", () => {
    expect([
      failureText(refusal("connect.declined", "Core's words.")),
      failureText(refusal("constructor", "Core's words.")),
      failureText(new Error("Core's words.")),
    ]).toStrictEqual([
      "Core's words. Reference: r-1",
      "Core's words. Reference: r-1",
      "Core's words.",
    ]);
  });
});
