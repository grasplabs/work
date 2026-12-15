import { describe, expect, it } from "vite-plus/test";

import { needsNobody, ownWordsOf } from "../src/home-mail-text.ts";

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
    ["On Mon, 14 Dec 2026 at 09:00, Sam <sam@acme.test> wrote:\n> Hi", "en"],
    [
      "On Mon, 14 Dec 2026 at 09:00, Sam Long-Surname\n<sam@acme.test> wrote:\n> Hi",
      "a wrapped opener",
    ],
    ["Op ma 14 dec 2026 om 09:00 schreef Sam <sam@acme.test>:\n> Hoi", "nl"],
    ["Am Mo., 14. Dez. 2026 um 09:00 schrieb Sam <sam@acme.test>:", "de"],
    ["El lun, 14 dic 2026 a las 9:00, Sam (<sam@acme.test>) escribió:", "es"],
    ["Le lun. 14 déc. 2026 à 09:00, Sam <sam@acme.test> a écrit :", "fr"],
    ["-----Original Message-----\nFrom: Sam", "a divider"],
    ["**From:** Sam\n**Sent:** Monday\n**To:** Lena\nEarlier", "Outlook"],
    ["Van: Sam\nVerzonden: maandag\nEerder", "Outlook in Dutch"],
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
      plain: ownWordsOf("On Monday we spoke.\nFrom: here on it is simple."),
    }).toStrictEqual({
      below: "Yes, at ten.",
      forwarded:
        "From: Sam\nSent: Monday\nSubject: Lease\n\nPlease sign the lease.",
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
