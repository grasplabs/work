import { modelErrors } from "@grasp-os/shared/models";
import type { ModelErrorCode } from "@grasp-os/shared/models";
import { i18n } from "@lingui/core";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { codeText, failureText, inWords } from "./error-words.ts";
import { messages as dutch } from "./locales/nl/messages.po";

/** Each of the model gateway's error codes, which the type keeps complete. */
const modelCodes: Readonly<Record<ModelErrorCode, true>> = {
  "model.invalid_call": true,
  "model.unconfigured": true,
  "model.no_provider": true,
  "model.provider_key_failed": true,
  "model.provider_unavailable": true,
  "model.not_allowed": true,
  "model.rate_limited": true,
  "model.provider_out_of_credit": true,
  "model.answer_too_long": true,
  "model.grasp_limit_reached": true,
  "model.failed": true,
  "model.request_refused": true,
  "model.invalid_output": true,
  "model.timeout": true,
  "model.declined": true,
  "model.context_too_long": true,
};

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

  it("is what a frame is handed, its code kept: an error's in place, a refusal as data copied", () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const thrown = inWords(refusal("data.access_denied", "English."));
    const pushed = { code: "data.access_denied", message: "English." };
    const code: unknown = Reflect.get(thrown, "code");

    expect([
      { code, message: thrown.message },
      inWords(pushed),
      pushed.message,
      inWords("not a refusal"),
    ]).toStrictEqual([
      {
        code: "data.access_denied",
        message: "Je hebt geen toegang tot deze gegevens.",
      },
      {
        code: "data.access_denied",
        message: "Je hebt geen toegang tot deze gegevens.",
      },
      "English.",
      "not a refusal",
    ]);
  });

  it("has words of its own, translated, for every code the model gateway sends", () => {
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const codes = Object.keys(modelCodes).flatMap((code) => {
      const known = modelErrors.codeOf({ code });
      return known === undefined ? [] : [known];
    });
    const untranslated = codes.filter((code) => {
      const said = codeText(code, "");
      return said === "" || said === modelErrors.create(code).message;
    });

    expect({ codes: codes.length, untranslated }).toStrictEqual({
      codes: Object.keys(modelCodes).length,
      untranslated: [],
    });
  });
});
