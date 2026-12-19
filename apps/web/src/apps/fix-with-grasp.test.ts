import { setupI18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

import { fixQuestion, publishFixQuestion } from "./fix-with-grasp.ts";

// Fix with Grasp's question is the person's own to the agent: it says what
// Grasp itself words, and leaves everything whoever wrote the App chose, a
// name of a function or a file too, to the agent's own check.

const i18n = setupI18n({ locale: "en", messages: { en: {} } });

const inspects =
  "Inspect the App's build, code and diagnostics with your own check tools.";

describe("Fix with Grasp's question", () => {
  it("says which version is shown and the platform's code alone, asking for an app that works without it where a draft can't go, with no made-up data in its code, and which access is missing where the live App can't", () => {
    expect(
      [
        fixQuestion(i18n, {
          env: "draft",
          at: 3,
          code: "app.preview_no_sample",
        }),
        fixQuestion(i18n, {
          env: "live",
          at: 2,
          code: "permission.unavailable",
        }),
        fixQuestion(i18n, { env: "draft", reason: "timed-out" }),
        fixQuestion(i18n, { env: "draft" }),
      ].map((question) => question.split("\n"))
    ).toStrictEqual([
      [
        "Part of my version of the app asks for something a draft can't do. Make the rest work without it, say plainly in the app that this part only works on Live, and add no made-up data to the code:",
        "- Shown: Draft, revision 3",
        "- Error code: app.preview_no_sample",
        inspects,
      ],
      [
        "The live App can't reach something it needs. Find out which access is missing, and fix it or tell me what to connect:",
        "- Shown: Live, version 2",
        "- Error code: permission.unavailable",
        inspects,
      ],
      [
        "My version of the App didn't work. Find out why and fix it:",
        "- Shown: Draft",
        "- What failed: timed-out",
        inspects,
      ],
      [
        "Something in my version of the App isn't working as it should. Find out why and fix it:",
        "- Shown: Draft",
        inspects,
      ],
    ]);
  });

  it("asks to fix what stops publishing, naming nothing of the draft's", () => {
    expect(publishFixQuestion(i18n).split("\n")).toStrictEqual([
      "The check found problems in the draft. Fix them, so it can be published.",
      "Read the details with your check of the draft.",
    ]);
  });
});
