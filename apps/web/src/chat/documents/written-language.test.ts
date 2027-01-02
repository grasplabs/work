import { describe, expect, it } from "vite-plus/test";

import { writtenLanguage } from "./written-language.ts";

describe("the language a document is written in", () => {
  it.each([
    [
      "en",
      "# Tea\n\nA good cup of tea is a small break. Pour it in, and wait for 5 minutes.",
    ],
    [
      "nl",
      "We openen op 5 maart met twaalf bureaus. Het netwerk is er dan ook.",
    ],
    [
      "de",
      "Wir eröffnen am 5. März mit zwölf Tischen, und das Netz ist fertig.",
    ],
    ["es", "Abrimos el 5 de marzo con doce mesas, y la red es lo más difícil."],
    ["fr", "Nous ouvrons le 5 mars avec douze bureaux, et le réseau est prêt."],
  ])("is told by its small words: %s", (language, text) => {
    expect(writtenLanguage(text, "xx")).toBe(language);
  });

  it("is the one it is given where the words don't tell", () => {
    expect(writtenLanguage("Budget 2027: 12 × €420", "nl")).toBe("nl");
    expect(writtenLanguage("Otwieramy nowe biuro w marcu.", "nl")).toBe("nl");
  });
});
