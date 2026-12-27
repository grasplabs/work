import { describe, expect, it } from "vite-plus/test";

import { identifierOf } from "./identifier.ts";

describe("a name as a definition takes it", () => {
  it("joins its words in camel case, an accented letter its plain one", () => {
    expect(
      ["due date", "Größte Länge", "prénom de l'élève", "2nd choice"].map(
        identifierOf
      )
    ).toStrictEqual([
      "dueDate",
      "grossteLange",
      "prenomDeLEleve",
      "_2ndChoice",
    ]);
  });
});
