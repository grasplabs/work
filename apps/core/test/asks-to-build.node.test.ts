import { describe, expect, it } from "vite-plus/test";

import { asksToBuild } from "../src/chat/assistant/asks-to-build.ts";

// What a question's words say of building, in each language Grasp speaks.
// The ways it can fail: a plain question (about one's mail, say) reads as
// one that builds, so its person waits on tens of thousands of tokens; a
// question that builds reads as a plain one, so the agent has to read the
// guides itself first; a word of one language counts for another's.

/** What a question asks to build: nothing, anything, or a connector. */
const askedIn = (question: string, mentioned?: boolean): string => {
  const { any, connector } = asksToBuild(question, mentioned);
  if (connector) {
    return any ? "connector" : "a connector that is nothing";
  }
  return any ? "something" : "nothing";
};

describe(asksToBuild, () => {
  it.each([
    "hi",
    "check my emails",
    "What's on my calendar tomorrow?",
    "Write a reply to Noor that I can't make it.",
    "Which apps do I have?",
    "Make a skill for how we write quotes",
    "Improve my writing skills",
    "Maak een vaardigheid voor offertes",
    "Erstelle eine Fähigkeit für Angebote",
    "Crea una habilidad para presupuestos",
    "Crée une compétence pour les devis",
    "Pourquoi l'app ne marche pas ?",
    "Summarise this mail: please change the job application by Friday.",
    // To do something, and an App, each in a sentence of its own.
    "Add this to my notes. Who uses the app?",
    "Kun je mijn mail samenvatten?",
    "Welche Termine habe ich morgen?",
    "Resume mis correos de hoy",
    "Résume mes mails de ce matin",
  ])("reads %j as a plain question", (question) => {
    expect(askedIn(question)).toBe("nothing");
  });

  it.each([
    "Build me an app to track our invoices",
    "can you add a due date to the Tasks app?",
    "Create a workflow that mails me every Monday.",
    "Hi! Please FIX the app's first page.",
    "Bouw een app voor verlofaanvragen",
    "Pas de app voor verlofaanvragen aan",
    "Kun je een workflow voor mij maken?",
    "Erstelle eine Anwendung für Urlaubsanträge",
    "Kannst du den Workflow ändern?",
    "Crea una aplicación para las facturas",
    "Añade un campo a la app",
    "Crée une application pour les congés",
    // The accent as a character of its own, as some keyboards send it.
    "Cre\u0301e une application",
  ])("reads %j as building", (question) => {
    expect(askedIn(question)).toBe("something");
  });

  it.each([
    "Build a connector for Acme's API",
    "Maak een koppeling met onze ERP",
    "Erstelle einen Konnektor für unser CRM",
    "Crea un conector para nuestro CRM",
    "Crée un connecteur pour notre CRM",
  ])("reads %j as building a connector", (question) => {
    expect(askedIn(question)).toBe("connector");
  });

  it("takes an App the person picked for one, whatever its name, once they ask to change something", () => {
    expect([
      askedIn("Add a due date to @Invoices", true),
      askedIn("How many are open in @Invoices?", true),
    ]).toStrictEqual(["something", "nothing"]);
  });
});
