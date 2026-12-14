import type { PersonaBrief } from "@grasp-os/shared/interview-lab";
import { describe, expect, it } from "vite-plus/test";

import { factsFor, roleFacts, topicsAskedIn } from "./role-match.ts";

// While they talk, a participant's role shows the facts that fit the interviewer's last
// question, looked up by words in the browser alone: in any of the interview's languages, and
// nothing when nothing fits.

const persona: PersonaBrief = {
  id: "0d2b8d7e-7f4f-4f43-9f43-5b8f5a7e2c11",
  version: 3,
  createdAt: 0,
  archived: false,
  name: "Mara Visser",
  title: "Planner",
  company: "Northwind",
  team: "Logistics",
  kind: "own",
  background: "You plan the routes for twelve drivers.",
  facts: [
    "I plan the weekly routes for twelve drivers.",
    "Routes are rebuilt every Monday in a spreadsheet.",
    "We plan in RouteBoard, but the drivers only read WhatsApp.",
    "When a driver calls in sick before six, I call the agency myself.",
    "I keep a paper list of customers who refuse early deliveries.",
  ],
  factGuides: [
    { topic: "responsibilities", depth: "surface" },
    { topic: "workflow", depth: "operational" },
    { topic: "tools", depth: "surface" },
    { topic: "exceptions", depth: "hidden" },
    { topic: "workarounds", depth: "hidden" },
  ],
  variant: "open",
};

const fitting = (question: string, of = persona): string[] =>
  factsFor(question, roleFacts(of)).map(({ text }) => text);

describe("role reference", () => {
  it("picks the facts under the topic a question asks about, in any interview language", () => {
    expect(
      fitting("Which tools or systems do you use for that?")
    ).toStrictEqual([
      "We plan in RouteBoard, but the drivers only read WhatsApp.",
    ]);
    expect(fitting("Met welke software werk je eigenlijk?")).toStrictEqual([
      "We plan in RouteBoard, but the drivers only read WhatsApp.",
    ]);
    expect(fitting("Wie sieht Ihr Arbeitsablauf am Montag aus?")).toStrictEqual(
      ["Routes are rebuilt every Monday in a spreadsheet."]
    );
    expect(
      fitting("Et que faites-vous quand il y a une erreur ou un imprévu ?")
    ).toStrictEqual([
      "When a driver calls in sick before six, I call the agency myself.",
    ]);
    expect(topicsAskedIn("¿Qué cambiarías si pudieras?")).toStrictEqual([
      "improvements",
    ]);
  });

  it("shows nothing for a line that asks about none of the role", () => {
    expect(fitting("Hi Mara, thanks for taking the time today.")).toStrictEqual(
      []
    );
  });

  it("ties a question to a fact of an older role by a word they share, not by one most facts use", () => {
    const { factGuides: _, ...unguided } = persona;
    const older: PersonaBrief = {
      ...unguided,
      version: 1,
      facts: [
        "Invoices from customers are checked every Friday.",
        "Customers often pay late in December.",
        "Customers call the warehouse directly.",
      ],
    };
    expect(fitting("How do you deal with an invoice?", older)).toStrictEqual([
      "Invoices from customers are checked every Friday.",
    ]);
    expect(fitting("Tell me about your customers.", older)).toStrictEqual([]);
  });
});
