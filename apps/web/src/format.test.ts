import { i18n } from "@lingui/core";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { typedNumber } from "./format.ts";

/** Numbers typed on a page in `locale`. */
const read = (locale: string): number[] => {
  i18n.loadAndActivate({ locale, messages: {} });
  return ["1.5", "1,5", "-5"].map(typedNumber);
};

describe("a number as a person types it", () => {
  afterEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("takes a decimal comma only in a language that writes one", () => {
    expect({ en: read("en"), nl: read("nl") }).toStrictEqual({
      en: [1.5, Number.NaN, -5],
      nl: [1.5, 1.5, -5],
    });
  });
});
