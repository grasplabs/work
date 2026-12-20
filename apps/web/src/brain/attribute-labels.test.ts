import { setupI18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

import { attributeLabelOf, keyLabel } from "./attribute-labels.ts";

describe("Brain vocabulary labels", () => {
  it("uses readable text for open keys, including inherited property names", () => {
    const i18n = setupI18n({ locale: "en", messages: { en: {} } });
    expect([
      keyLabel("vessel"),
      attributeLabelOf("operating_area", i18n),
      attributeLabelOf("sample-type", i18n),
      attributeLabelOf("constructor", i18n),
    ]).toStrictEqual([
      "Vessel",
      "Operating area",
      "Sample type",
      "Constructor",
    ]);
  });
});
