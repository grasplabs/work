import {
  interviewChoiceSchema,
  publicEnrollmentSchema,
} from "@grasp-os/shared/interview-lab";
import { describe, expect, it } from "vite-plus/test";

import { choiceOf, enrollmentOf } from "./enrollment.ts";

const formOf = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    form.set(name, value);
  }
  return form;
};

// What someone may have typed before switching to a fictional person.
const typed = {
  email: " ada@example.com ",
  locale: "nl",
  name: " Ada ",
  title: "Engineer",
  company: "  ",
  team: "",
  kind: "lead",
  personaId: "9c1f4f0e-6f1d-4d7b-9a55-2f9c7c1f3b21",
};

describe("Research enrollment", () => {
  it("sends someone's own profile without the fields they left empty", () => {
    const sent = enrollmentOf(formOf(typed), "self", "token");
    expect(sent).toStrictEqual({
      email: "ada@example.com",
      locale: "nl",
      turnstileToken: "token",
      role: "self",
      name: "Ada",
      kind: "lead",
      title: "Engineer",
    });
    expect(publicEnrollmentSchema.safeParse(sent).success).toBeTruthy();
  });

  it("sends no profile for a fictional person, even one typed before", () => {
    const random = enrollmentOf(formOf(typed), "random", "token");
    const chosen = enrollmentOf(formOf(typed), "persona", "token");
    expect(random).toStrictEqual({
      email: "ada@example.com",
      locale: "nl",
      turnstileToken: "token",
      role: "random",
    });
    expect(chosen).toStrictEqual({
      ...random,
      role: "persona",
      personaId: typed.personaId,
    });
    expect(publicEnrollmentSchema.safeParse(random).success).toBeTruthy();
    expect(publicEnrollmentSchema.safeParse(chosen).success).toBeTruthy();
  });

  it("sends a staff invitation's choice in the shape the Worker takes, without the sign-up's fields", () => {
    const own = choiceOf(formOf(typed), "self");
    const chosen = choiceOf(formOf(typed), "persona");
    const random = choiceOf(formOf({ ...typed, locale: "xx" }), "random");
    expect([own, chosen, random]).toStrictEqual([
      {
        locale: "nl",
        role: "self",
        name: "Ada",
        kind: "lead",
        title: "Engineer",
      },
      { locale: "nl", role: "persona", personaId: typed.personaId },
      { locale: "en", role: "random" },
    ]);
    for (const choice of [own, chosen, random]) {
      expect(interviewChoiceSchema.safeParse(choice).success).toBeTruthy();
    }
  });
});
