import { describe, expect, it } from "vite-plus/test";

import {
  asksForInstructions,
  automaticReply,
  consequential,
  needsNobody,
  ownWordsOf,
  redactMail,
  writingHabitsOf,
} from "../src/home-mail-text.ts";

// What a mail says before any model reads it (home-mail-text.ts). The ways
// it can fail: a mail that asks for something is left out as a machine's or
// as a mere thank-you, so nobody is told it waits; or the conversation
// quoted below a mail is paid for, and judged, as its own words.

const nobody = (
  words: string,
  { from = "lena@customer.test", name = "Lena Smit", subject = "Contract" } = {}
) => needsNobody({ from, name, subject, words });

describe("a mail's own words", () => {
  it.each([
    "Tell me which, and I’ll draft it.",
    "Would you like me to reply?",
    "Would you like me to draft a reply confirming Tuesday?",
    "Would you like me to draft a response to Lena?",
    "Shall I write the reply now?",
    "Do you want me to draft a reply accepting the offer, or declining it?",
    "I'll draft it for you.",
    "Tell me which option you prefer and I'll draft it accordingly.",
    "Tell me which option you prefer and I'll draft it based on your choice.",
    "Let me know how you want to respond.",
    "Let me know which option you prefer and I'll write the reply.",
    "I can write a response.",
    "I can prepare the reply for you.",
    "Wil je dat ik het bevestig?",
    "Wil je dat ik antwoord?",
    "Wil je dat ik reageer?",
    "Wil je dat ik een reactie schrijf?",
    "Wil je dat ik een antwoord schrijf waarin ik dinsdag bevestig?",
    "Wil je dat ik een antwoord voor je opstel?",
    "Zal ik een reactie schrijven waarin ik bedank voor de uitnodiging?",
    "Zal ik het versturen?",
    "Zal ik iets opstellen?",
    "Zal ik antwoorden?",
    "Zal ik reageren?",
    "Zal ik het sturen?",
    "Zal ik een antwoord schrijven?",
    "Möchtest du zusagen oder absagen?",
    "Sagen Sie mir, wie Sie antworten möchten.",
    "Soll ich eine Antwort verfassen?",
    "Möchten Sie, dass ich eine Antwort verfasse?",
    "Soll ich antworten?",
    "Soll ich eine Antwort für Sie verfassen?",
    "Soll ich eine Antwort schreiben, die den Termin bestätigt?",
    "Möchtest du, dass ich antworte?",
    "Soll ich für Sie antworten?",
    "¿Quieres que responda?",
    "¿Quieres que conteste?",
    "¿Quieres que redacte la respuesta?",
    "¿Quieres que redacte una respuesta para ti?",
    "Souhaitez-vous que je réponde ?",
  ])("recognises a request for drafting instructions: %s", (text) => {
    expect(asksForInstructions(text)).toBeTruthy();
  });

  it.each([
    "Would you like me to send the revised quote?",
    "I can write a response to the RFP by Friday.",
    "I can prepare the response to the tender this week.",
    "Tell me which dates suit and I'll write it up.",
    "Let me know which clauses you want and I'll draft it this week.",
    "Wil je dat ik het bevestig bij het hotel?",
    "Soll ich antworten, sobald das Angebot vorliegt?",
    "¿Quieres que responda a las preguntas del cliente?",
    "I'll draft it this week and share it on Friday.",
    "Two invoices are open. Could you tell me which?",
    "Let me know which address to use and I'll send it tomorrow.",
    "Do you want to accept the offer or decline?",
    "Laat me weten welke dag je uitkomt.",
    "Zal ik de afspraak voor dinsdag bevestigen?",
    "Soll ich Ihnen die Unterlagen schicken?",
    "Dime cuál te viene mejor.",
    "Dites-moi lequel vous convient.",
  ])("keeps recipient-facing mail: %s", (text) => {
    expect(asksForInstructions(text)).toBeFalsy();
  });

  it.each(["accounts", "billing", "security", "status", "invoices", "verify"])(
    "keeps a first request from a staffed %s mailbox",
    (local) => {
      expect(
        nobody("Could you approve this purchase order?", {
          from: `${local}@client.test`,
          subject: "Purchase order",
        })
      ).toBeFalsy();
    }
  );

  it("keeps a recipient's question and a customer's request beside an unsubscribe link", () => {
    const question = "Could you send the revised contract?";
    expect(asksForInstructions(question)).toBeFalsy();
    expect(
      asksForInstructions("Could you tell me which invoice is overdue?")
    ).toBeFalsy();
    expect(nobody(`${question}\n[Unsubscribe](https://a.test)`)).toBeFalsy();
  });

  it("keeps security questions and recognises service mail", () => {
    expect(
      nobody("Is this you?", {
        subject: "Confirm Google sign-in linked to your YC account",
      })
    ).toBeFalsy();
    expect(
      nobody(
        "Please reconnect your sender.\nNeed help?\n[Unsubscribe](https://a.test)",
        { subject: "lemwarm paused" }
      )
    ).toBeTruthy();
    expect(
      nobody("Your sender has been paused.\nNeed help?\nUnsubscribe")
    ).toBeTruthy();
    expect(
      needsNobody({
        from: "team@example.test",
        name: null,
        subject: "Your mailbox is paused",
        words: "Please reconnect your sender.",
        viaService: true,
      })
    ).toBeTruthy();
  });

  it("keeps a personal support reply sent through a delivery service", () => {
    expect(
      needsNobody({
        from: "support@client.test",
        name: "Anne",
        subject: "Need help?",
        words: "Could you send me your support case number?",
        viaService: true,
      })
    ).toBeFalsy();
  });

  it("drops only a standalone automated code and keeps account questions", () => {
    expect(
      nobody("Your code is 405621", {
        from: "no-reply@service.test",
        subject: "Your verification code",
      })
    ).toBeTruthy();
    expect(nobody("Reset now", { subject: "Reset your password" })).toBeFalsy();
    expect(
      nobody("Was this you?", {
        from: "no-reply@example.test",
        subject: "Security alert",
      })
    ).toBeFalsy();
  });

  it.each([
    "Hey, I'm on vacation next week so I'm handing the client rollout over to you.",
    "Hoi, ik ben donderdag afwezig dus we verzetten de afspraak.",
    "I'm away until Monday so please take over.",
    "I'm away until Monday so call Anne.",
    "I'm on annual leave. Could you send the deck?",
  ])("keeps a personal message about time off: %s", (body) => {
    expect(automaticReply(body)).toBeFalsy();
    expect(nobody(body)).toBeFalsy();
  });

  it.each([
    "I am out of the office until Monday. Please contact Alice by Monday.",
    "Ik ben afwezig tot morgen.",
    "Out of office.",
    "I am out of office until Friday. Bitte wenden Sie sich an Alice.",
  ])("recognises a complete absence notice: %s", (body) => {
    expect(automaticReply(body)).toBeTruthy();
  });

  it.each([
    "Automatic reply",
    "Out of Office",
    "Automatisch antwoord",
    "Afwezigheid",
    "Automatische Antwort",
    "Abwesenheitsnotiz",
    "Réponse automatique",
    "Respuesta automática",
  ])("recognises a %s prefix", (prefix) => {
    expect(
      automaticReply("Please contact Alice", `${prefix}: Contract`)
    ).toBeTruthy();
  });

  it("recognises an offer with an inline opt-out from a named sender", () => {
    expect(nobody("Special offer expires by Friday! Unsubscribe")).toBeTruthy();
  });

  it.each([
    "Special offer expires by Friday! Unsubscribe",
    "Special offer expires at midnight.\nUnsubscribe",
    "Your payment was received. Attached: receipt.pdf",
    "Billing tax payment",
    "Konto",
    "Cuenta",
    "Compte",
    "Morgen",
  ])("does not mistake routine mail for an alert: %s", (words) => {
    expect(consequential(words)).toBeFalsy();
    expect(nobody(words, { from: "notifications@shop.test" })).toBeTruthy();
  });

  it.each([
    "wachtwoord",
    "passwort",
    "contraseña",
    "mot de passe",
    "código",
    "zurücksetzen",
    "restablecer",
    "réinitialiser",
    "verificatiecode",
    "beveiligingscode",
    "bestätigungscode",
    "code de vérification",
  ])("redacts split and mixed verification codes under %s", (title) => {
    expect(redactMail("482-913 482 913 A7K9P2", title)).toBe(
      "[redacted verification code] [redacted verification code] [redacted verification code]"
    );
    expect(redactMail("Order A7K9P2")).toBe("Order A7K9P2");
  });

  it.each([
    ["Verify your email", "https://example.test/a?token=private"],
    ["Set a new password", "https://example.test/reset/private"],
    ["Enter this code: 482913", "OTP 9821"],
    ["Verificatiecode", "12345678"],
    ["Access", "765432 is your PIN"],
  ])("redacts authentication material in %s", (title, words) => {
    expect(redactMail(words, title)).toContain("[redacted");
    expect(redactMail(title, words) + redactMail(words, title)).not.toMatch(
      /private|\d{4,}/u
    );
  });

  it.each([
    ["On Mon, 14 Dec 2026 at 09:00, Sam <sam@acme.test> wrote:\n> Hi", "en"],
    [
      "On Mon, 14 Dec 2026 at 09:00, Sam Long-Surname\n<sam@acme.test> wrote:\n> Hi",
      "a wrapped opener",
    ],
    ["Op ma 14 dec 2026 om 09:00 schreef Sam <sam@acme.test>:\n> Hoi", "nl"],
    [
      "Op 14 dec. 2026 om 09:00 heeft Sam <sam@acme.test> het volgende\ngeschreven:",
      "nl, Apple Mail",
    ],
    ["On Mon, 14 Dec 2026, Sam wrote:\r> Hi\r", "a lone return"],
    ["Am Mo., 14. Dez. 2026 um 09:00 schrieb Sam <sam@acme.test>:", "de"],
    ["El lun, 14 dic 2026 a las 9:00, Sam (<sam@acme.test>) escribió:", "es"],
    ["Le lun. 14 déc. 2026 à 09:00, Sam <sam@acme.test> a écrit :", "fr"],
    ["-----Original Message-----\nFrom: Sam", "a divider"],
    ["**From:** Sam\n**Sent:** Monday\n**To:** Lena\nEarlier", "Outlook"],
    ["Van: Sam\nVerzonden: maandag\nEerder", "Outlook in Dutch"],
    [
      "---------- Forwarded message ---------\nFrom: Sam\nDate: Monday",
      "a mail passed on in Gmail",
    ],
    [
      "Begin doorgestuurd bericht:\n\nVan: Sam\nOnderwerp: Huur",
      "a mail passed on in Apple Mail",
    ],
  ])("end where the quoted conversation begins: %s", (quoted) => {
    expect(ownWordsOf(`Can you sign?\n\n${quoted}\nolder words`)).toBe(
      "Can you sign?"
    );
  });

  it("are kept when they stand below the quote, or only pass a message on", () => {
    expect({
      below: ownWordsOf(
        "On Mon, 14 Dec 2026, Sam wrote:\n> Shall we?\n\nYes, at ten."
      ),
      forwarded: ownWordsOf(
        "From: Sam\nSent: Monday\nSubject: Lease\n\nPlease sign the lease."
      ),
      forwardedInGmail: ownWordsOf(
        "---------- Forwarded message ---------\nFrom: Sam\n\nPlease sign."
      ),
      plain: ownWordsOf("On Monday we spoke.\nFrom: here on it is simple."),
    }).toStrictEqual({
      below: "Yes, at ten.",
      forwarded:
        "From: Sam\nSent: Monday\nSubject: Lease\n\nPlease sign the lease.",
      forwardedInGmail:
        "---------- Forwarded message ---------\nFrom: Sam\n\nPlease sign.",
      plain: "On Monday we spoke.\nFrom: here on it is simple.",
    });
  });
});

describe("a mail that needs nobody", () => {
  it.each([
    "Thanks",
    "Got it!",
    "OK",
    "Sounds good.",
    "Bedankt",
    "Top 👍",
    "👍",
    "Thanks!\n\nLena",
    "Alles klar",
    "De acuerdo",
    "Bien reçu",
  ])("only acknowledges: %s", (words) => {
    expect(nobody(words)).toBeTruthy();
  });

  it.each([
    "OK?",
    "Thanks, can you send it?",
    "Thanks!\nWhen will it ship?",
    "Thanks\nPlease approve this",
    "Got it\n\nInvoice attached",
    "Not OK",
    "Call me",
    "",
  ])("isn't one that may ask for something: %s", (words) => {
    expect(nobody(words)).toBeFalsy();
  });

  it("is a machine's, a calendar's word on an invitation, or a mailing, and never a person's question about one", () => {
    expect({
      noReply: nobody("Your code", { from: "no-reply@shop.test" }),
      noReplyWorded: nobody("Your code", { from: "noreply-eu@shop.test" }),
      person: nobody("Your code", { from: "norel@shop.test" }),
      accepted: nobody("", { subject: "Accepted: Weekly" }),
      invitation: nobody("Uitnodiging van Google Agenda", {
        subject: "Uitnodiging: Weekly",
      }),
      invitedByHand: nobody("Here's the agenda, please add items", {
        subject: "Invitation: Q3 planning",
      }),
      invitedInItsSubject: nobody("", {
        subject:
          "Invitation: Q3 planning — here's the agenda, please add items",
      }),
      invitedInItsText: nobody(
        "Invitation: Q3 planning — here's the agenda, please add items"
      ),
      sharedAgenda: nobody("Here's the agenda for Monday.", {
        subject: "Invitation: Q3 planning",
      }),
      aboutOne: nobody("Can you move it?", { subject: "Invitation: Weekly" }),
      mailing: nobody("New this week\n\nUnsubscribe | Preferences"),
      mailingLinked: nobody(
        "New this week\n\nHad enough? [Unsubscribe here](https://shop.test/u?id=1)"
      ),
      mailingAddressed: nobody(
        "New this week\n\nUnsubscribe: https://shop.test/u?id=1"
      ),
      askedHow: nobody("How do I unsubscribe from your plan?"),
      askedToRemove: nobody(
        "Hi Ruben,\nPlease unsubscribe me from this list.\nJan"
      ),
      askedToRemoveInOneLine: nobody(
        "Hi Ruben, Please unsubscribe me from this list. Jan"
      ),
      askedInAWord: nobody("Hi Ruben,\nUnsubscribe\nJan"),
      optsOut: nobody("We'll opt out of the renewal next quarter."),
      optsOutLinked: nobody(
        "We'll opt out of the renewal next quarter, see https://customer.test/plan"
      ),
      askingWithFooter: nobody(
        "Hi Sam,\n\nCould you sign the renewal before Friday?\n\nLena\n\nUnsubscribe"
      ),
    }).toStrictEqual({
      noReply: true,
      noReplyWorded: true,
      person: false,
      accepted: true,
      invitation: true,
      invitedByHand: false,
      invitedInItsSubject: false,
      invitedInItsText: false,
      sharedAgenda: false,
      aboutOne: false,
      mailing: true,
      mailingLinked: true,
      mailingAddressed: true,
      askedHow: false,
      askedToRemove: false,
      askedToRemoveInOneLine: false,
      askedInAWord: false,
      optsOut: false,
      optsOutLinked: false,
      askingWithFooter: false,
    });
  });
});

describe("how someone writes", () => {
  it.each([
    [
      "takes the greeting and the sign-off, without who it went to",
      "Sehr geehrter Herr Vos,\n\nkönnten Sie uns die Pläne für Haus Meer schicken?\n\nMit freundlichen Grüßen\nSam",
      {
        greeting: "Sehr geehrter Herr",
        signOff: "Mit freundlichen Grüßen\nSam",
        words: 17,
      },
    ],
    [
      "takes nothing of what it says, nor a signature",
      "hi lena, the margin is 38%\n\nMeerzicht pays 45,000.\nthanks for keeping it quiet\nGroet, Sam\n-- \nSam Jones, 06 1234",
      { greeting: "hi", signOff: "Groet, Sam", words: 17 },
    ],
    [
      "finds neither where a mail only says something",
      "Dagmar tekent morgen.\nBest prijzig, die offerte",
      { greeting: null, signOff: null, words: 7 },
    ],
  ])("%s", (_, words, habits) => {
    expect(writingHabitsOf(words, "Sam Jones")).toStrictEqual(habits);
  });
});
