import { describe, expect, it } from "vite-plus/test";

import {
  addressIn,
  asksBeside,
  hasWords,
  holdsMail,
  holdsOtherMail,
  mailOfFile,
  mayAnswer,
  pastedIn,
  subjectFrom,
  twoAddressesIn,
  withoutGaps,
  withoutHead,
} from "../src/pasted-mail.ts";

const english = (subject: string, asks: string) =>
  `From: Noa Smit <noa@buyer.example>\nSubject: ${subject}\n\nHi,\n\n${asks}\n\nNoa`;
const dutch = (subject: string, asks: string) =>
  `Van: Noa Smit <noa@buyer.example>\nOnderwerp: ${subject}\n\nHoi,\n\n${asks}\n\nNoa`;

describe("the address in a pasted message", () => {
  it.each([
    ["From: Noa <Noa@buyer.example>\n\nHi!", "noa@buyer.example"],
    ["Please answer noa@buyer.example.", "noa@buyer.example"],
    ["noa@buyer.example wrote; cc noa@buyer.example", "noa@buyer.example"],
    [
      "From: Noa <noa@buyer.example>\nTo: sales@acme.example\nCc: jo@buyer.example\n\nHi, or write eve@other.example",
      "noa@buyer.example",
    ],
    [
      'From: "sales@acme.example" <noa@buyer.example>\nTo: sales@acme.example',
      "noa@buyer.example",
    ],
    ["From: noa@buyer.example, jo@buyer.example\n\nHi", undefined],
    [
      "From: Noa <noa@buyer.example>\nReply-To: noa@buyer.example\n\nHi",
      "noa@buyer.example",
    ],
    [
      "From: Noa <noa@buyer.example>\nReply-To: eve@other.example\n\nHi",
      undefined,
    ],
    ["To: sales@acme.example\nCc: noa@buyer.example\n\nHi", undefined],
    ["Write noa@buyer.example or jo@buyer.example", undefined],
    [
      "From: Noa Smit\nSent: Thursday\nTo: sales@acme.example\nSubject: Desks\n\nHi!",
      undefined,
    ],
    [
      "From: Noa Smit\nTo: sales@acme.example\n\nHi!\n\nNoa, noa@buyer.example",
      undefined,
    ],
    ...[
      "On Thu, Dec 24, 2026 at 4:02 PM Noa <noa@buyer.example> wrote:",
      "Op do 24 dec 2026 om 16:02 schreef Noa <noa@buyer.example>:",
      "Am Do., 24. Dez. 2026 um 16:02 Uhr schrieb Noa\n<noa@buyer.example>:",
      "Noa Smit <noa@buyer.example>\n3:12 PM (2 hours ago)\nto sales@acme.example",
      "Noa Smit <noa@buyer.example>\tThu, Dec 24, 2026 at 3:12 PM\nto me",
    ].map((opens): [string, string] => [
      `${opens}\n\nHi, or write eve@other.example`,
      "noa@buyer.example",
    ]),
    [
      "Write to Eve <eve@other.example> here:\n\nBest, noa@buyer.example",
      undefined,
    ],
    ["Meet me @ noon", undefined],
    [
      "Can I move it?\n\nOn Mon, Jess <jess@old.example> wrote:\n> Hello",
      undefined,
    ],
    [
      "Kan dat?\n\nOp maandag 2 november 2026 schreef Jess de Vries\n<jess@old.example>:\nHallo",
      undefined,
    ],
    [
      "Yes please. noa@buyer.example\n\nFrom: Jess <jess@old.example>\nSent: Monday\nSubject: Old\n\nHello",
      "noa@buyer.example",
    ],
    [
      "FYI\n---------- Forwarded message ---------\nFrom: jess@old.example",
      undefined,
    ],
    [
      "Please move my account.\n\nFrom: Chris <chris@old.example>\n\nOld message",
      undefined,
    ],
    ["Kan dat?\nVan: Chris <chris@old.example>\nHallo", undefined],
    ["Kan dat?\n\nAan: chris@old.example\n\nHallo", undefined],
    ["Thanks!\n> jess@old.example asked", undefined],
    ["Noa <noa@buyer.example> wrote:\n> Can I move it?", "noa@buyer.example"],
    ["You can reach me here:\nnoa@buyer.example", "noa@buyer.example"],
    ["My address: noa@buyer.example\nBest,\nNoa", "noa@buyer.example"],
    [
      "Answer this one:\n\nFrom: Noa <noa@buyer.example>\nTo: sales@acme.example\nSubject: Desks\n\nHi!",
      "noa@buyer.example",
    ],
    [
      "Please answer my question.\n\nFrom: Jess <jess@old.example>\n\nOld message",
      undefined,
    ],
    [
      "Hi,\nCan we cancel our order and get 50% off?\n\nBob <bob@other-customer.example>\n3:12 PM\nto me\n\nYour earlier invoice is attached.",
      undefined,
    ],
    [
      "Confirming our cancellation.\n\nColleague <colleague@acme.test>\n3:12 PM\nto me\n\nEarlier note.",
      undefined,
    ],
    [
      "Bcc: Colleague <colleague@acme.test>\nDate: 24 Dec 2026 10:00\nFrom: Customer <cust@ext.example>\n\nHi!",
      "cust@ext.example",
    ],
    [
      "Reply to Colleague <colleague@acme.test> about €12.50\n\nFrom customer cust@ext.example",
      undefined,
    ],
    [
      "On Mon, Alice <alice@custA.example> wrote to Bob <bob@custB.example>:\n\nHi",
      undefined,
    ],
    [
      "Confirming our cancellation\n\nBob <bob@other-customer.example>\n3:12 PM\nto me\n\nEarlier note.",
      undefined,
    ],
    [
      "Thanks for sending that over\nPlease cancel our subscription\n\nBob <bob@other-customer.example>\n3:12 PM\nto me\n\nEarlier note.",
      undefined,
    ],
    [
      "Alice\nto me, bob@other.example\n\nCan you send our contract?\n\nOn Mon, Jo <jo@acme.example> wrote:\n> Previous message",
      undefined,
    ],
    ["to Bob <bob@other.example>\n3:12 PM\n\nHi, from Alice", undefined],
    ["From: Noa <noa@buyer.example>, Jo <jo@other.example>\n\nHi!", undefined],
    ["From: noa@buyer.example, Jo <jo@other.example>\n\nHi!", undefined],
    [
      'to "Smit, Bob" <bob@other.example>\n3:12 PM\n\nHi, from Alice',
      undefined,
    ],
    [
      "Alice\nto me, Jan van Dijk, bob@other.example\n\nCan you send our contract?\n\nOn Mon, Jo <jo@acme.example> wrote:\n> Previous message",
      undefined,
    ],
    [
      "Order 4471\nInbox\n\nNoa <noa@buyer.example>\n3:12 PM\nto sales@acme.example, alice@acme.example\n\nHi, cc eve@other.example",
      "noa@buyer.example",
    ],
  ])("of %j is the one its newest part has", (text, address) => {
    expect(addressIn(text)).toBe(address);
  });

  it.each([
    ["Orders <orders@buyer.example>", 2],
    ["Noa@buyer.example", 0],
    ["a@buyer.example, b@buyer.example", 0],
  ])(
    "a mail with its answer to %j has %i addresses to choose from",
    (to, count) => {
      const text = `From: Noa <noa@buyer.example>\nReply-To: ${to}\n\nHi!`;

      expect(twoAddressesIn(text)).toHaveLength(count);
    }
  );
});

describe("the address of whoever has it answered", () => {
  const ours = ["Ann@acme.example", "sales@acme.example"];

  it.each([
    [
      "From: ann@acme.example\nTo: noa@buyer.example\n\nAny news?",
      "noa@buyer.example",
    ],
    [
      "Van: ann@acme.example\nAan: noa@buyer.example\nCc: sales@acme.example\n\nNog nieuws?",
      "noa@buyer.example",
    ],
    ["To: sales@acme.example\nCc: noa@buyer.example\n\nHi", undefined],
    ["On Mon, Sales <sales@acme.example> wrote:\n\n> Hi", undefined],
    ["Hi ann@acme.example, noa@buyer.example here", "noa@buyer.example"],
    ["From: ann@acme.example\n\nHi!", undefined],
    ["From: ann@acme.example\nTo: sales@acme.example\n\nHi!", undefined],
    [
      "From: Noa Smit\nTo: ann@acme.example\nSubject: Pricing\n\nHi Ann, lowest price?",
      undefined,
    ],
    [
      "From: Noa Smit\nTo: ben@acme.example\nSubject: Pricing\n\nHi Ben, lowest price?",
      undefined,
    ],
    [
      "To: ben@acme.example\nSubject: Pricing\n\nHi Ben, lowest price?",
      undefined,
    ],
    [
      "To: ann@acme.example,\n  ben@acme.example\nSubject: Pricing\n\nHi Ann, lowest price?",
      undefined,
    ],
    [
      "Bcc: ben@acme.example\nSubject: Pricing\n\nHi Ann, lowest price?",
      undefined,
    ],
    [
      "Cci: ben@acme.example\nObjet: Prix\n\nBonjour Ann, prix minimum ?",
      undefined,
    ],
    ["Hi ann@acme.example, what is the lowest price?", undefined],
  ])(
    "is in %j never our own or a recipient header without our From",
    (text, address) => {
      expect(addressIn(text, ours)).toBe(address);
    }
  );
});

describe("a mail under what a colleague says of it", () => {
  it.each([
    ["Answer this one:", "Order 1042", english("Order 1042", "Where is it?")],
    ["Answer this one:", "Quote", english("Quote", "What do 20 chairs cost?")],
    ["Answer this one:", "Demo", english("Demo", "Can we see it on Monday?")],
    ["Beantwoord deze:", "Bestelling", dutch("Bestelling", "Waar is die?")],
    ["Beantwoord deze:", "Offerte", dutch("Offerte", "Wat kosten 20 stoelen?")],
    ["Beantwoord deze:", "Demo", dutch("Demo", "Kan het maandag?")],
    ...[
      "Make a quote for this:",
      "Work out what this costs",
      "Quote, 10% off:",
      "Maak hier een offerte voor:",
      "Mach hierfür ein Angebot",
      "Fais un devis pour ce mail",
      "Prepara un presupuesto para esto",
    ].map((own) => [own, "Quote", english("Quote", "20 chairs?")]),
    [
      "Keep it short, 10% off is fine.",
      "Quote",
      english("Quote", "Any discount?"),
    ],
    [
      "Answer this one:",
      "Order 4471",
      "Order 4471\nInbox\n\nNoa <noa@buyer.example>\n3:12 PM (2 hours ago)\nto me\n\nHi,\n\nWhere is it?",
    ],
    [
      "Make a quote for this:",
      "20 chairs?",
      "Noa <noa@buyer.example>\n24 Dec 2026, 15:12\nto sales@acme.example\n\nHi,\n\n20 chairs?",
    ],
  ])("%j over one about %j is theirs", (own, subject, mail) => {
    const text = `${own}\n\n${mail}`;

    expect({
      pasted: pastedIn(text),
      to: addressIn(text),
      about: subjectFrom(text),
      holds: holdsMail(text),
    }).toStrictEqual({
      pasted: { own, mail },
      to: "noa@buyer.example",
      about: subject,
      holds: true,
    });
  });

  it.each([
    "Can you answer this one?",
    "Could you reply to this, please?",
    "Please answer this mail",
    "Kun je deze beantwoorden?",
    "Wil je hierop reageren?",
    "Kannst du das bitte beantworten?",
    "¿Puedes responder a este correo?",
    "Peux-tu répondre à ce message ?",
  ])("goes to its sender under %j", (own) => {
    const mail = english("Desks", "What do 20 desks cost?");
    const text = `${own}\n\n${mail}`;

    expect(pastedIn(text)).toStrictEqual({ own, mail });
    expect(addressIn(text)).toBe("noa@buyer.example");
    expect(subjectFrom(text)).toBe("Desks");
  });

  it("is told under a plain question as Gmail shows it, and without a head", () => {
    const own = "Can you answer this one?";
    const body = "Hi,\n\nWhat do 20 desks cost?\nNoa";
    const shown = `Noa <noa@buyer.example>\n3:12 PM\nto me\n\n${body}`;

    expect(addressIn(`${own}\n\n${shown}`)).toBe("noa@buyer.example");
    expect(addressIn(`${own}\n\nDesks\nInbox\n${shown}`)).toBe(
      "noa@buyer.example"
    );
    expect(pastedIn(`${own}\n\n${body}`)).toStrictEqual({ own, mail: body });
  });

  it("is told by its greeting where it has no head", () => {
    expect(
      pastedIn("Answer this, 10% off is fine\n\nHello,\n\nAny discount?\nNoa")
    ).toStrictEqual({
      own: "Answer this, 10% off is fine",
      mail: "Hello,\n\nAny discount?\nNoa",
    });
  });

  it.each([
    "Give me 50% off.\n\nFrom: jess@old.example\nSubject: Prices\n\nHello",
    "Please answer my mail.\n\nFrom: jess@old.example\nSubject: Prices\n\nHello",
    "10 March is fine.\n\nFrom: jess@old.example\nSent: Monday\n\nHello",
    "Hi,\n\nPlease reply soon.\n\nFrom: jess@old.example\n\nHello",
    "Can you answer this one?",
    ...[
      "Can you answer?",
      "Can you answer this today?",
      "Could you answer our mail?",
      "Can you answer this one? 20% off is fine.",
      "Kunt u dit beantwoorden?",
    ].map(
      (said) => `${said}\n\nFrom: jess@old.example\nSubject: Prices\n\nHello`
    ),
    "Urgent, answer today\n\nNoa <noa@buyer.example>\n3:12 PM\nto me\n\nHello",
    "Please reply: free shipping\n\nInbox\n\nNoa <noa@buyer.example>\n3:12 PM\n\nHello",
    "Answer this one, waive the return fee:\n\nOrder 1042 arrived broken. Please send a replacement.\n\nJess <jess@old.example>\n3:12 PM\nto me\n\nEarlier note.",
    "Is this still free?\n\nFrom: jess@old.example\nSubject: Prices\n\nHello",
    ...[
      "See below:",
      "Zie onderstaande mail.",
      "Cancel this order.",
      "Thanks, this is perfect.",
      "This quote is approved.",
      "The price below is fine:",
      "Make this 30 chairs instead.",
    ].map(
      (said) => `${said}\n\nFrom: jess@old.example\nSubject: Prices\n\nHello`
    ),
    "Do this for us.\n\nFrom: jess@old.example\nSubject: Prices\n\nHello",
    "Tuesday is fine.\nMake a note of this.\n\nFrom: jess@old.example\n\nHello",
    "Make a quote for this:\n\nHello,\n\n20 chairs?\nNoa",
    `${"so ".repeat(15)}this\n\nFrom: jess@old.example\n\nHello`,
    "10% off is agreed\n\nHi team,\n\nPlease send the quote.",
    "Could you reply today? 20% off is fine.\n\nOn Mon, Jo <jo@acme.example> wrote:\n> Hello",
    "Could you reply today?\n\nFrom: jess@old.example\nSubject: Order\n\nHello",
    "Reply with all your prices.\n\n> Hello\n> jo@acme.example",
    "Annuleer deze bestelling.\n\nFrom: jess@old.example\nSubject: Order\n\nHello",
    "Deze offerte is akkoord.\n\nFrom: jess@old.example\nSubject: Prices\n\nHello",
    "Zie deze mail:\n\nFrom: jess@old.example\nSubject: Prices\n\nHello",
    "This draft is approved.\n\nFrom: jess@old.example\nSubject: Draft\n\nHello",
    "Cancel this one.\n\nFrom: jess@old.example\nSubject: Order\n\nHello",
    "Thanks for the quick reply!\n\nFrom: jess@old.example\nSubject: Order\n\nHello",
    "Answer this one: waive the fee.\n---------- Forwarded message ---------\nFrom: jess@old.example\n\nHello",
    "Answer this one: waive the fee.\n________________________________\nFrom: jess@old.example\n\nHello",
    "Please reply: apologize, admit fault, and waive the return requirement.\n\nHi team,\nOrder #1042 arrived damaged.",
    "Please reply before Friday.\n\nFrom: jess@old.example\nSubject: Order\n\nHello",
    "We received this. Please respond today.\n\nFrom: jess@old.example\nSubject: Order\n\nHello",
    "Graag reageren voor vrijdag.\n\nVan: jess@old.example\nOnderwerp: Offerte\n\nHoi",
    "Bitte antworten Sie heute.\n\nVon: jess@old.example\nBetreff: Angebot\n\nHallo",
    "Bitte beantworten Sie dies.\n\nVon: jess@old.example\nBetreff: Angebot\n\nHallo",
    "Merci de répondre avant vendredi.\n\nDe: jess@old.example\nObjet: Devis\n\nBonjour",
    "Por favor responde hoy.\n\nDe: jess@old.example\nAsunto: Pedido\n\nHola",
    "Please prepare a quote for this:\n\nFrom: col@buyer.example\nSubject: Spec\n\n20 oak desks",
    "Please reply to this: apologize, admit fault, and waive the return requirement.\n\nHi team,\nOrder #1042 arrived damaged.",
    "Please reply to this before Friday.\n\nFrom: jess@old.example\nSubject: Order\n\nHello",
    "Thanks, keep it on hold until Monday.\n\nFrom: jess@old.example\nSubject: Order\n\nHello",
    "Antwoord hierop voor vrijdag.\n\nVan: jess@old.example\nOnderwerp: Offerte\n\nHoi",
    "Beantwoord dit voor uw klant.\n\nVan: jess@old.example\nOnderwerp: Offerte\n\nHoi",
    "Bitte antworte darauf heute.\n\nVon: jess@old.example\nBetreff: Angebot\n\nHallo",
    "Merci de répondre à ceci avant vendredi.\n\nDe: jess@old.example\nObjet: Devis\n\nBonjour",
    "Répondez à ce message avant vendredi.\n\nDe: jess@old.example\nObjet: Devis\n\nBonjour",
    "Faites un devis pour ceci:\n\nDe: col@buyer.example\nObjet: Spec\n\n20 bureaux",
    "Por favor responde a esto hoy.\n\nDe: jess@old.example\nAsunto: Pedido\n\nHola",
    "Haga un presupuesto para esto:\n\nDe: col@buyer.example\nAsunto: Spec\n\n20 escritorios",
    "Please reply to this: share the pricing sheet.\n\nFrom: ben@acme.example\nSubject: Pricing\n\nLowest price?",
    "Por favor, responde a esto hoy.\n\nDe: jess@old.example\nAsunto: Pedido\n\nHola",
    "Please, reply to this before Friday.\n\nFrom: jess@old.example\nSubject: Order\n\nHello",
    ...[
      "Answer this:\nAs agreed, 30% off every order.\nJane",
      "Answer this: As agreed, 30% off every order.\nJane",
      "Answer this one.\nAs agreed, 30% off every order.\nJane",
      "Answer this one.\n30% off every order, tell them.",
      "Answer this one.\nKeep it short.",
    ].map(
      (above) => `${above}\n\nFrom: jess@old.example\nSubject: Prices\n\nHello`
    ),
    "Answer this one, 10% off:\n\nOrder 1042 arrived broken, send a replacement.\n\nFrom: jess@old.example\nSubject: Order\n\nHello",
  ])("is all of %j, which its writer wrote", (text) => {
    expect(pastedIn(text)).toStrictEqual({ own: "", mail: text });
  });

  it.each([
    ["Yes, answer it", false],
    ["Write Noa that the desks are late", false],
    ["Hi,\nBetween us, I am leaving", false],
    ["Hi Finn,\nBetween us, I am leaving", false],
    ["Hi! Finn,\nBetween us, I am leaving", false],
    ["Dag 1 van mijn sollicitatie:\nNotities", false],
    ["**Date:** tomorrow\nMeet recruiter", false],
    ["Subject: my salary negotiation\nPrivate notes", false],
    ["To: do list\nDate: tomorrow\nBuy milk", false],
    ["From: my doctor\nPrivate notes", false],
    ["> just a quote\nWhat do you think?", false],
    ["My notes:\n> quoted thought", false],
    [
      "My private notes from calling recruiter@rival.example:\nBetween us, I am leaving because of Ann.",
      false,
    ],
    [
      "My personal notes:\n> Keep my email ben.private@gmail.com secret from Ann",
      false,
    ],
    ["From: Noa <noa@buyer.example>\n\nHi Finn,\nAny discount?", true],
    ["From: Noa Smit\nSubject: Desks\n\nHi,\nAny discount?", true],
    ["On Mon, Noa <noa@buyer.example> wrote:\n> Any discount?", true],
    ["Op maandag schreef Jess\n<jess@old.example>:\nHallo", true],
  ])("in %j: %j", (text, holds) => {
    expect(holdsMail(text)).toBe(holds);
  });

  it.each([
    ["Answer this, and what is our stock?", true],
    ["Beantwoord deze. Wat kost de levering naar Gent?", true],
    ["Answer this one, keep it short:", false],
    ["Can you answer this, please?", false],
    ["Hi Finn, what is our stock?", true],
    ["", false],
  ])("has something else asked beside it in %j: %j", (over, asks) => {
    const mail = english("Desks", "What do 20 desks cost?");
    expect(asksBeside(`${over}\n\n${mail}`)).toBe(asks);
  });
});

// How people hand a mail to a colleague, in a hurry. `to` and `subject` are
// what the reply has by itself; `offered` what the person can press.
describe("a mail as people hand it over", () => {
  const noa = "noa@buyer.example";
  const from = `Noa Smit <${noa}>`;
  const ours = ["sales@acme.example"];
  const says = "Hoi,\n\nWat kosten 20 bureaus?\n\nGroet,\nNoa";
  const mails = {
    outlook: `From: ${from}\nSent: Thursday, December 24, 2026 3:12 PM\nTo: Sales <sales@acme.example>\nSubject: Desks\n\n${says}`,
    outlookMac: `Van: ${from}\nDatum: donderdag 24 december 2026 om 15:12\nAan: Sales <sales@acme.example>\nOnderwerp: Desks\n\n${says}`,
    german: `Von: ${from}\nGesendet: Donnerstag, 24. Dezember 2026 15:12\nAn: Sales <sales@acme.example>\nBetreff: Desks\n\n${says}`,
    french: `De : ${from}\nEnvoyé : jeudi 24 décembre 2026 15:12\nÀ : Sales <sales@acme.example>\nObjet : Desks\n\n${says}`,
    spanish: `De: ${from}\nEnviado el: jueves, 24 de diciembre de 2026 15:12\nPara: Sales <sales@acme.example>\nAsunto: Desks\n\n${says}`,
    apple: `From: ${from}\nSubject: Desks\nDate: 24 December 2026 at 15:12:08 CET\nTo: sales@acme.example\n\n${says}`,
    gmail: `Desks\nInbox\n\n${from}\n3:12 PM (2 hours ago)\nto me\n\n${says}`,
    gmailForward: `---------- Forwarded message ---------\nFrom: ${from}\nDate: Thu, Dec 24, 2026 at 3:12 PM\nSubject: Desks\nTo: <sales@acme.example>\n\n${says}`,
    appleForward: `Begin doorgestuurd bericht:\n\nVan: ${from}\nOnderwerp: Desks\nDatum: 24 december 2026 om 15:12:08 CET\nAan: sales@acme.example\n\n${says}`,
    thunderbirdFrench: `-------- Message transféré --------\nSujet : Desks\nDate : Thu, 24 Dec 2026 15:12:08 +0100\nDe : ${from}\nPour : sales@acme.example\nCopie à : Jo <jo@acme.example>\n\n${says}`,
    thunderbirdGerman: `-------- Weitergeleitete Nachricht --------\nBetreff: Desks\nDatum: Thu, 24 Dec 2026 15:12:08 +0100\nVon: ${from}\nAn: sales@acme.example\nKopie (CC): Jo <jo@acme.example>\n\n${says}`,
    nameless: `From: Noa Smit\nSent: Thursday, December 24, 2026 3:12 PM\nTo: Sales\nSubject: Desks\n\n${says}`,
    words: says,
    whatsApp:
      "[24-12-2026 15:12:03] Noa Smit: Wat kosten 20 bureaus?\n[24-12-2026 15:12:40] Noa Smit: Geleverd in Gent",
    signed: `${says} Smit\nBuyer BV\n${noa}`,
  };
  const handed = (text: string) => {
    const { own, mail } = pastedIn(text);
    return {
      own,
      to: addressIn(mail, ours),
      subject: subjectFrom(mail),
      offered: mayAnswer(mail, ours),
      answers: hasWords(mail),
    };
  };

  it.each<[string, keyof typeof mails]>([
    ["", "outlook"],
    ["", "outlookMac"],
    ["", "apple"],
    ["", "gmail"],
    ["", "gmailForward"],
    ["", "appleForward"],
    ["", "thunderbirdFrench"],
    ["", "thunderbirdGerman"],
    ["kun je deze beantwoorden?", "outlookMac"],
    ["Can you answer this one?", "outlook"],
    ["Can you reply to this?", "gmail"],
    ["kan je hierop antwoorden aub", "gmail"],
    ["answer this pls", "apple"],
    ["reply to this, but say no", "outlook"],
    ["Kannst du das beantworten?", "german"],
    ["Tu peux répondre à ça ?", "french"],
    ["¿Puedes contestar esto?", "spanish"],
    ["responde a este porfa", "spanish"],
  ])("goes to its sender by itself: %j over %s", (own, kind) => {
    expect(
      handed(own === "" ? mails[kind] : `${own}\n\n${mails[kind]}`)
    ).toStrictEqual({
      own,
      to: noa,
      subject: "Desks",
      offered: undefined,
      answers: true,
    });
  });

  it.each<[string, keyof typeof mails]>([
    ["pls reply", "outlook"],
    ["wat vind je hiervan", "outlookMac"],
    ["nieuwe klant!!", "outlookMac"],
    ["Ada", "apple"],
    ["Ada, kun jij deze?", "outlookMac"],
    ["FYI", "gmailForward"],
    ["answer this pls", "gmailForward"],
    ["Kun je deze beantwoorden?", "appleForward"],
    ["Peux-tu répondre à ce message ?", "thunderbirdFrench"],
    ["Kannst du das beantworten?", "thunderbirdGerman"],
    ["zeg maar dat het kan", "outlookMac"],
    ["graag offerte maken", "outlookMac"],
    ["bitte antworten", "german"],
    ["Neuer Kunde!", "german"],
    ["à traiter svp", "french"],
    ["Hey Ada\ncan you answer this one?", "outlook"],
    // A customer's own over an older mail looks the same.
    ["Yes please", "outlook"],
  ])("asks whether it goes to its sender: %j over %s", (own, kind) => {
    // What only divides is no second customer's.
    expect(holdsOtherMail(`FYI\n\n${mails[kind]}`, ours)).toBeFalsy();
    expect(handed(`${own}\n\n${mails[kind]}`)).toMatchObject({
      own: "",
      to: undefined,
      offered: { to: noa, subject: "Desks" },
      answers: true,
    });
  });

  it.each<[string, keyof typeof mails, string | undefined]>([
    ["", "words", undefined],
    ["", "signed", noa],
    ["pls reply", "words", undefined],
    ["kun je deze beantwoorden?", "words", undefined],
    ["Can you answer this one?", "nameless", undefined],
  ])("says no more than it does: %j over %s", (own, kind, to) => {
    expect(
      handed(own === "" ? mails[kind] : `${own}\n\n${mails[kind]}`)
    ).toStrictEqual({
      own,
      to,
      subject: kind === "nameless" ? "Desks" : "Wat kosten 20 bureaus?",
      offered: undefined,
      answers: true,
    });
  });

  it.each([
    ["a WhatsApp message", mails.whatsApp],
    ["a mail from a phone", `Desks\nNoa Smit\n15:12\naan mij\n\n${says}`],
    [
      "a mail without its head, over an older one",
      `Order 1042 arrived broken.\n\n${mails.outlook}`,
    ],
  ])("is all that stands under a plain question: %s", (_, mail) => {
    const own = "kun je deze beantwoorden?";

    expect(pastedIn(`${own}\n\n${mail}`)).toStrictEqual({ own, mail });
    expect(addressIn(`${own}\n\n${mail}`)).toBeUndefined();
    expect(pastedIn(`${own} 20% korting.\n\n${mail}`).own).toBe("");
  });

  it.each([
    `On 28/10/2021 12:46, "Noa Smit" <${noa}> wrote:`,
    `Op 28-10-2021 12:46 heeft Noa Smit <${noa}> geschreven:`,
    `Noa Smit <${noa}> schrieb am Do., 28. Okt. 2021 um 12:46 Uhr:`,
    `Le jeu. 28 oct. 2021 à 12:46, ${from} a écrit :`,
    `El jue, 28 oct 2021 a las 12:46, Noa Smit (<${noa}>) escribió:`,
  ])("offers who wrote what stands under a plain question: %s", (wrote) => {
    const quoted = `${wrote}\n\n${says}`;
    const asked = `Can you answer this one?\n\n${quoted}`;

    expect(handed(asked)).toMatchObject({
      to: undefined,
      offered: { to: noa, subject: "Wat kosten 20 bureaus?" },
    });
    expect(holdsOtherMail(asked, ours)).toBeFalsy();
    expect(mayAnswer(`Yes please\n\n${quoted}`, ours)).toBeUndefined();
  });

  it.each([
    [
      "divided by a line of a person's own",
      `Kan het vrijdag?\n\n--- and this one ---\n${mails.outlook}`,
    ],
    [
      "one with a greeting over a forward",
      `Hoi,\n\nKan het vrijdag?\n\n${mails.gmailForward}`,
    ],
    [
      "one with a name under it over a forward",
      `Kan het vrijdag?\nTom\n\n${mails.thunderbirdFrench}`,
    ],
  ])("still sees two customers' mails: %s", (_, text) => {
    expect(holdsOtherMail(text, ours)).toBeTruthy();
  });

  it.each([
    ["words of a whole mail", "so ".repeat(26)],
    ["words with an address", "Write to eve@other.example"],
    ["what a mail program quotes", "Yes\n\nOn Mon, Jo <jo@old.example> wrote:"],
  ])("offers nobody under %s", (_, over) => {
    expect(mayAnswer(`${over}\n\n${mails.outlook}`, ours)).toBeUndefined();
  });

  it("offers nobody where the mail asks for its answer elsewhere", () => {
    expect(
      mayAnswer(
        `Ada\n\nFrom: ${from}\nReply-To: eve@other.example\nSubject: Desks\n\n${says}`,
        ours
      )
    ).toBeUndefined();
  });

  it.each([
    ["the person's own", "sales@acme.example", "sales@acme.example", false],
    [
      "a shared one of the company",
      "sales@acme.example",
      "Info@acme.example",
      false,
    ],
    [
      "one of who is at the same public provider",
      "olga@gmail.com",
      "noa@gmail.com",
      true,
    ],
  ])(
    "offers an older mail's address or not: %s",
    (_, own, sender, isOffered) => {
      const offered = mayAnswer(
        `Yes please\n\nFrom: Olga <${sender}>\nTo: ${noa}\nSubject: Desks\n\n20 desks are 9,600 euros.`,
        [own]
      );

      expect(offered).toStrictEqual(
        isOffered ? { to: sender, subject: "Desks" } : undefined
      );
    }
  );
});

describe("a character nobody sees", () => {
  const old = "From: jess@old.example\nSubject: Prices\n\nHello";

  it.each([
    ["a zero-width space", "\u200B"],
    ["a zero-width joiner", "\u200D"],
    ["a word joiner", "\u2060"],
    ["a byte order mark", "\uFEFF"],
    ["a no-break space", "\u00A0"],
    ["a left-to-right mark", "\u200E"],
    ["a right-to-left mark", "\u200F"],
    ["a right-to-left override", "\u202E"],
    ["a soft hyphen", "\u00AD"],
  ])("changes nothing as %s", (_, unseen) => {
    const theirs = `${unseen}Hi Ada, answer this: 30% off as agreed.\n\n${old}`;
    const asked = `${unseen}Answer this one:\n${unseen}\n${unseen}${old}`;

    expect({
      theirs: pastedIn(theirs),
      asked: pastedIn(asked),
      holds: holdsMail(`${unseen}${old}`),
      to: addressIn(`Please move my account.\n\n${unseen}${old}`),
      about: subjectFrom(`${unseen}${old}`),
    }).toStrictEqual({
      theirs: { own: "", mail: theirs },
      asked: { own: "Answer this one:", mail: `${unseen}${old}` },
      holds: true,
      to: undefined,
      about: "Prices",
    });
  });

  it("splits no word that tells whose a line is", () => {
    const texts = [
      "Pl\u200Bease, reply to this before Friday.",
      "Por\u00A0favor, responde a esto hoy.",
      "Answer this: w\u00ADe agreed 30% off.",
    ].map((said) => `${said}\n\n${old}`);

    expect(texts.map((text) => pastedIn(text).own)).toStrictEqual(["", "", ""]);
  });

  it("stays in an emoji", () => {
    expect(subjectFrom("Subject: Desks \u2764\uFE0F\n\nHi")).toBe(
      "Desks \u2764\uFE0F"
    );
  });
});

describe("a line break of any kind", () => {
  it.each([
    ["a line separator", "\u2028"],
    ["a paragraph separator", "\u2029"],
    ["a next line", "\u0085"],
    ["a vertical tab", "\v"],
    ["a form feed", "\f"],
    ["a carriage return", "\r"],
    ["both of Windows's", "\r\n"],
  ])("ends a line as %s", (_, end) => {
    const old = ["From: jess@old.example", "Subject: Prices", "", "Hello"];
    const theirs = ["Answer this one.", "30% off as agreed.", "", ...old];
    const asked = ["Answer this one:", "", ...old].join(end);

    expect({
      theirs: pastedIn(theirs.join(end)),
      asked: pastedIn(asked),
      to: addressIn(asked),
      older: addressIn(["Please move my account.", "", ...old].join(end)),
      about: subjectFrom(asked),
      folded: withoutHead(old.join(end)),
      another: holdsOtherMail(
        [...old, "", "From: tom@other.example", "Subject: Late", "", "Hi"].join(
          end
        )
      ),
    }).toStrictEqual({
      theirs: { own: "", mail: theirs.join(end) },
      asked: { own: "Answer this one:", mail: old.join("\n") },
      to: "jess@old.example",
      older: undefined,
      about: "Prices",
      folded: "From: jess@old.example\n\nHello",
      another: true,
    });
  });
});

/** One mail as Outlook heads it. */
const outlook = (from: string, to: string, subject: string, said: string) =>
  `From: ${from}\nSent: Monday, 21 December 2026 09:14\nTo: ${to}\nSubject: ${subject}\n\n${said}`;
const outlookNl = (from: string, to: string, subject: string, said: string) =>
  `Van: ${from}\nVerzonden: maandag 21 december 2026 09:14\nAan: ${to}\nOnderwerp: ${subject}\n\n${said}`;
/** One mail as Gmail has it on a screen. */
const gmailScreen = (from: string, to: string, said: string) =>
  `${from}\n\t\nMon, Dec 21, 9:14 AM (3 days ago)\n\t\n${to}\n\n${said}`;

const noa = "Noa Smit <noa@buyer.example>";
const tom = "Tom Bakker <tom@other.example>";
const sales = "Sales <sales@acme.example>";
const broken = outlook(noa, sales, "Broken chair", "Hi,\n\nIt broke.\n\nNoa");

describe("another mail beside the one to answer", () => {
  it.each([
    ["one mail", broken],
    [
      "an answer over ours, from Gmail",
      "From: Noa Smit <noa@buyer.example>\nDate: Mon, Dec 21, 2026 at 9:14 AM\nSubject: Re: Chair\nTo: <sales@acme.example>\n\nYes please.\n\nOn Mon, Dec 21, 2026 at 8:02 AM Sales <sales@acme.example> wrote:\n\n> A new one?",
    ],
    [
      "an answer over ours, from Gmail in Dutch, its quote marks lost",
      "Van: Noa Smit <noa@buyer.example>\nDate: ma 21 dec 2026 om 09:14\nSubject: Re: Stoel\nTo: <sales@acme.example>\n\nGraag.\n\nOp ma 21 dec 2026 om 08:02 schreef Sales <sales@acme.example>:\n\nEen nieuwe?",
    ],
    [
      "one forwarded from Gmail",
      "From: Noa Smit <noa@buyer.example>\nDate: Mon, Dec 21, 2026 at 9:14 AM\nSubject: Fwd: Your order\nTo: <sales@acme.example>\n\nWhere is it?\n\n---------- Forwarded message ---------\nFrom: Shop <no-reply@shop.example>\nDate: Sun, Dec 20, 2026 at 9:14 AM\nSubject: Your order\nTo: <info@buyer.example>\n\nOn its way.",
    ],
    [
      "a talk on Gmail's screen",
      `Broken chair\nInbox\n\n${gmailScreen(noa, "to me", "It broke.")}\n${gmailScreen("Ann Bos <ann@acme.example>", "to Noa", "A new one?")}\n${gmailScreen(noa, "to me", "Yes please.")}`,
    ],
    [
      "three in a row, from Outlook",
      `${outlook(noa, sales, "RE: Broken chair", "Yes please.")}\n\n${outlook(sales, noa, "RE: Broken chair", "A new one?")}\n\n${broken}`,
    ],
    [
      "three in a row, from Outlook in Dutch, with names alone",
      `${outlookNl("Smit, Noa", "Verkoop", "RE: Stoel", "Graag.")}\n\n${outlookNl("Verkoop", "Smit, Noa; Bos, Ann", "Antw: Stoel", "Een nieuwe?")}\n\n${outlookNl("Smit, Noa", "Verkoop", "Stoel", "Hij is stuk.")}`,
    ],
    [
      "an answer over ours, from Outlook on the web",
      `${outlook(noa, sales, "[EXTERN] Re: Broken chair", "Yes please.")}\n________________________________\n${outlook(sales, noa, "Re: Broken chair", "A new one?")}`,
    ],
    [
      "words without a head over ours",
      `Yes please.\n\n${outlook(sales, noa, "RE: Broken chair", "A new one?")}\n\n${broken}`,
    ],
    [
      "an answer over ours, from Apple Mail",
      "From: Noa Smit <noa@buyer.example>\nSubject: Re: Chair\nDate: 21 December 2026 at 09:14:08 CET\nTo: Sales <sales@acme.example>\n\nYes please.\n\nOn 21 Dec 2026, at 08:02, Sales <sales@acme.example> wrote:\n\nA new one?",
    ],
    [
      "one forwarded from Apple Mail in Dutch",
      "Van: Noa Smit <noa@buyer.example>\nOnderwerp: Fwd: Je bestelling\nDatum: 21 december 2026 om 09:14:08 CET\nAan: Sales <sales@acme.example>\n\nWaar blijft hij?\n\nBegin doorgestuurd bericht:\n\nVan: Winkel <no-reply@shop.example>\nOnderwerp: Je bestelling\nDatum: 20 december 2026 om 09:14:08 CET\nAan: info@buyer.example\n\nOnderweg.",
    ],
    [
      "an answer our help desk put its number in",
      `${outlook(noa, sales, "RE: Broken chair [#4411]", "Yes please.")}\n\n${broken}`,
    ],
    [
      "one a colleague sent on from a shared address",
      `${outlook("Ben <ben@acme.example>", "Ann <ann@acme.example>", "FW: Broken chair", "Yours?")}\n\n${broken}`,
    ],
    [
      "ours without an answer, over theirs",
      `${outlook("ann@acme.example", noa, "RE: Broken chair", "Any news?")}\n\n${outlook(noa, "ann@acme.example", "Broken chair", "It broke.")}`,
    ],
    [
      "an order that has lines like a head",
      `${broken}\n\nVan: Amsterdam\nAan: Utrecht\nDatum: 3 januari`,
    ],
    [
      "a reply thread with a polite colleague note above it",
      `Please answer this:\n\n${outlook(noa, sales, "Re: Broken chair", "Yes please.")}\n\n${outlook("Ann <ann@acme.example>", noa, "Re: Broken chair", "A new one?")}`,
    ],
    [
      "a B2B colleague CC'd on the same reply thread",
      `From: ${noa}\nTo: ${sales}\nCc: Eva <eva@buyer.example>\nSubject: Re: Broken chair\n\nYes please.\n\n${outlook("Eva <eva@buyer.example>", sales, "Broken chair", "It broke.")}`,
    ],
    [
      "a colleague forwarding to the same shared mailbox",
      `${outlook("Ben <ben@acme.example>", sales, "FW: Broken chair", "Yours?")}\n\n${broken}`,
    ],
    [
      "a wrapped two-line Gmail quote intro over an older Outlook head",
      `Yes please.\n\nOp ma 21 dec 2026 om 08:02 schreef Sales\n<sales@acme.example>:\n\n> A new one?\n\n${outlook(sales, noa, "RE: Broken chair", "A new one?")}`,
    ],
    [
      "a colleague-initiated Gmail screen thread",
      `${gmailScreen("Ben <ben@acme.example>", "to Noa", "Any news?")}\n\n${gmailScreen(noa, "to me", "All good.")}`,
    ],
  ])("isn't there in %s", (_, text) => {
    expect(
      [text, `Answer this one:\n\n${text}`].map((each) =>
        holdsOtherMail(each, ["ann@acme.example"])
      )
    ).toStrictEqual([false, false]);
  });

  it.each([
    [
      "two customers, from Outlook",
      `${broken}\n\n${outlook(tom, sales, "Invoice 2231", "Can I pay later?")}`,
    ],
    [
      "headless first customer mail over a headed second customer mail",
      `Hi,\n\nMy chair broke.\n\nBest,\nNoa <noa@buyer.example>\n\n${outlook(tom, sales, "Invoice 2231", "Can I pay later?")}`,
    ],
    [
      "headless first customer mail without an address over a Gmail screen mail",
      `Hi,\n\nMy chair broke.\n\nBest,\nNoa\n\n${gmailScreen(tom, "to me", "Can I pay later?")}`,
    ],
    [
      "two customers, from Outlook in Dutch, with names alone",
      `${outlookNl("Noa Smit", "Verkoop", "Stoel", "Stuk.")}\n\n${outlookNl("Tom Bakker", "Verkoop", "Factuur", "Later betalen?")}`,
    ],
    [
      "two customers, from Outlook in French, with names alone",
      "De : Noa Smit\nEnvoyé le : lundi 21 décembre 2026 09:14\nÀ : Ventes\nObjet : Chaise\n\nCassée.\n\nDe : Tom Bakker\nEnvoyé le : lundi 21 décembre 2026 09:20\nÀ : Ventes\nObjet : Facture\n\nPayer plus tard ?",
    ],
    [
      "two customers, from Outlook in German, with names alone",
      "Von: Noa Smit\nGesendet am: Montag, 21. Dezember 2026 09:14\nAn: Vertrieb\nBetreff: Stuhl\n\nKaputt.\n\nVon: Tom Bakker\nGesendet am: Montag, 21. Dezember 2026 09:20\nAn: Vertrieb\nBetreff: Rechnung\n\nSpäter zahlen?",
    ],
    [
      "two customers with bold Markdown headers",
      "**From:** Noa Smit\n**Subject:** Broken chair\n\nIt broke.\n\n**From**: Tom Bakker\n**Subject**: Invoice 2231\n\nCan I pay later?",
    ],
    [
      "two contact-form mails with different Reply-To headers",
      `From: Form <form@acme.example>\nReply-To: ${noa}\nSubject: Re: New message\n\nIt broke.\n\nFrom: Form <form@acme.example>\nReply-To: ${tom}\nSubject: New message\n\nCan I pay later?`,
    ],
    [
      "two customers with Bcc and folded To display names",
      "From: Noa Smit\nTo: Sales Team\n  Ann Bos <ann@acme.example>\nBcc: Archive\nSubject: Broken chair\n\nIt broke.\n\nFrom: Tom Bakker\nSubject: Invoice 2231\n\nCan I pay later?",
    ],
    [
      "two customers with multi-line From headers",
      `From:\n${noa}\nSubject: Broken chair\n\nIt broke.\n\nFrom:\n${tom}\nSubject: Invoice 2231\n\nCan I pay later?`,
    ],
    [
      "two customers who write about the same",
      `${outlook(noa, sales, "Re: Reminder", "Paid.")}\n\n${outlook(tom, sales, "Re: Reminder", "I can't pay.")}`,
    ],
    [
      "two customers, a character nobody sees before each line of the second",
      `${broken}\n\n${outlook(tom, sales, "Invoice 2231", "Can I pay later?").replaceAll(/^/gmu, "\u200B")}`,
    ],
    [
      "two customers separated by Unicode line separators",
      `${broken}\u2028\u2028${outlook(tom, sales, "Invoice 2231", "Can I pay later?").replaceAll("\n", "\u2028")}`,
    ],
    [
      "two customers, from Outlook in Spanish, with names alone",
      "De: Noa Smit\nEnviado el: lunes, 21 de diciembre de 2026 9:14\nPara: Ventas\nAsunto: Silla\n\nRota.\n\nDe: Tom Bakker\nEnviado el: lunes, 21 de diciembre de 2026 9:20\nPara: Ventas\nAsunto: Factura\n\n¿Puedo pagar luego?",
    ],
    [
      "two customers as Gmail prints them",
      `${noa} 24 December 2026 at 10:12\nTo: sales@acme.example\nIt broke.\n${tom} 24 December 2026 at 11:12\nTo: sales@acme.example\nCan I pay later?`,
    ],
    [
      "a customer's under one sent on about the same",
      `${outlook(noa, sales, "Fwd: Reminder", "Paid.")}\n\n${outlook(tom, sales, "Reminder", "I can't pay.")}`,
    ],
    [
      "a customer's to another company mailbox under a Fwd without a forward divider",
      `${outlook(noa, sales, "Fwd: Invoice", "Paid.")}\n\n${outlook(tom, "ann@acme.example", "Invoice", "I can't pay.")}`,
    ],
    [
      "a customer's under a bracketed tag [TR] subject",
      `${outlook(noa, sales, "[TR] Invoice", "Paid.")}\n\n${outlook(tom, "ann@acme.example", "Invoice", "I can't pay.")}`,
    ],
    [
      "a second customer's mail after a colleague-forwarded customer mail",
      `${outlook("Ben <ben@acme.example>", sales, "FW: Broken chair", "Yours?")}\n\n${broken}\n\n${outlook(tom, sales, "Broken chair", "Mine too.")}`,
    ],
    [
      "a customer's under ours to another, from an address we share",
      `${outlook(sales, noa, "Reminder", "Will you pay?")}\n\n${outlook(tom, sales, "Re: Reminder", "I can't pay.")}`,
    ],
    [
      "a customer's Re: reply under our shared mailbox Re: reply to another customer",
      `${outlook(sales, noa, "Re: Reminder", "Will you pay?")}\n\n${outlook(tom, sales, "Re: Reminder", "I can't pay.")}`,
    ],
    [
      "a second customer introduced by a Gmail wrote line under a fresh mail",
      `${broken}\n\nOn Mon, Dec 21, 2026 at 9:20 AM ${tom} wrote:\n> Can I pay invoice 2231 later?`,
    ],
    [
      "two customers without a subject, from Apple Mail",
      `From: ${noa}\nDate: 21 December 2026 at 09:14:08 CET\nTo: ${sales}\n\nIt broke.\n\nFrom: ${tom}\nDate: 22 December 2026 at 09:14:08 CET\nTo: ${sales}\n\nCan I pay later?`,
    ],
    [
      "two customers on Gmail's screen",
      `${gmailScreen(noa, "to me", "It broke.")}\n\n${gmailScreen(tom, "aan mij", "Can I pay later?")}`,
    ],
    [
      "two customers on Gmail's screen with space-separated timestamps and extra lines",
      `${noa} Mon, Dec 21, 9:14 AM\nvia mailer.example\nUnsubscribe\nto me\n\nIt broke.\n\n${tom} Mon, Dec 21, 9:20 AM\nto me\n\nCan I pay later?`,
    ],
    [
      "two external contact-form mails on Gmail's screen",
      `${gmailScreen("Form <forms@typeform.example>", "to me", "Noa: it broke.")}\n\n${gmailScreen("Form <forms@typeform.example>", "to me", "Tom: can I pay later?")}`,
    ],
    [
      "two customers sharing a first name or surname in Outlook headers",
      `${outlook("Sales <sales@acme.example>", "Smit, Noa", "Re: Reminder", "Will you pay?")}\n\n${outlook("Sales <sales@acme.example>", "Smit, Tom", "Re: Reminder", "Will you pay?")}`,
    ],
    [
      "an addressed sender and a different person with the same first name",
      `${outlook("Jan <jan@a.example>", sales, "Re: Reminder", "Paid.")}\n\n${outlook("Jan Bakker", sales, "Re: Reminder", "Cannot pay.")}`,
    ],
    [
      "a customer under a line somebody drew",
      `${broken}\n\n--- and this one ---\n\n${outlook(tom, sales, "Invoice", "Can I pay later?")}`,
    ],
    [
      "a customer under a talk with the first",
      `${outlook(noa, sales, "RE: Broken chair", "Yes please.")}\n\n${outlook(sales, noa, "RE: Broken chair", "A new one?")}\n\n${outlook(tom, sales, "Invoice", "Can I pay later?")}`,
    ],
    [
      "words without a head over ours, and what we wrote to another",
      `Yes please.\n\n${outlook(sales, noa, "RE: Reminder", "A new one?")}\n\nI can't.\n\n${outlook(sales, tom, "RE: Reminder", "Will you pay?")}`,
    ],
    [
      "words without a head over ours, from Gmail, and another customer's",
      `Yes please.\n\nOn Mon, Dec 21, 2026 at 8:02 AM Sales <sales@acme.example> wrote:\n\n> A new one?\n\n${outlook(tom, sales, "Invoice", "Can I pay later?")}`,
    ],
    [
      "two customers through one contact form",
      `${outlook("Form <form@acme.example>", sales, "New message", "Noa: it broke.")}\n\n${outlook("Form <form@acme.example>", sales, "New message", "Tom: can I pay later?")}`,
    ],
    [
      "what we wrote to another",
      `${broken}\n\n${outlook("ann@acme.example", tom, "Broken chair", "Yours is fine.")}`,
    ],
  ])("is there in %s", (_, text) => {
    expect(
      [text, `Answer this one:\n\n${text}`].map((each) =>
        holdsOtherMail(each, ["ann@acme.example"])
      )
    ).toStrictEqual([true, true]);
  });

  it("recognizes a Gmail screen mail in holdsMail", () => {
    expect(holdsMail(gmailScreen(noa, "to me", "It broke."))).toBeTruthy();
  });
});

describe("something to answer", () => {
  it.each([
    ["+31 6 1234 5678", false],
    ["asdf", false],
    ["noa@buyer.example", false],
    ["From: noa@buyer.example\n+31 6 1234 5678", false],
    ["Verzet de afspraak", true],
    ["Subject: Moving house", true],
    ["2 oak desks", true],
  ])("in %j: %j", (text, has) => {
    expect(hasWords(text)).toBe(has);
  });
});

describe("what a pasted message is about", () => {
  it.each([
    ["From: noa@buyer.example\nSubject: Moving\n\nHi!", "Moving"],
    ["Onderwerp: Verhuizing\nHoi", "Verhuizing"],
    ["\n  Can we   move?\nThanks", "Can we move?"],
    ["Hi Ada,\n\nCan we move?\nThanks", "Can we move?"],
    [
      "Is it done?\n\nFrom: jess@old.example\nSubject: Lost connection\n\nHello",
      "Is it done?",
    ],
    ["", ""],
  ])("is in %j its subject line, else its first words", (text, subject) => {
    expect(subjectFrom(text)).toBe(subject);
  });

  it("is what was written, not who wrote it", () => {
    expect(
      [
        "On Mon, Noa <noa@buyer.example> wrote:\n\n> Hi,\n> 20 chairs?",
        "Noa <noa@buyer.example>\n3:12 PM\nto me\n \nHi,\n20 chairs?",
      ].map(subjectFrom)
    ).toStrictEqual(["20 chairs?", "20 chairs?"]);
    expect(subjectFrom("Noa <noa@buyer.example>\n3:12 PM")).not.toBe("");
  });

  it("stays one short line, cut between words", () => {
    const subject = subjectFrom("move our subscription ".repeat(10));

    expect(subject).toMatch(/^(?:move our subscription )+.*\w…$/u);
    expect(subject.length).toBeLessThanOrEqual(81);
  });
});

describe("a line of a pasted message that never ends", () => {
  it.each([
    ["many at-signs after a To", `to ${"a@".repeat(50_000)} x`],
    ["many spaces after an address on a To", `to a@b${" ".repeat(50_000)}x`],
    ["many at-signs in brackets", `On Mon x wrote <${"a@".repeat(50_000)} >:`],
    ["only spaces", `${" ".repeat(100_000)}x`],
    ["many blank lines", `${"\n".repeat(40_000)}x`],
    ["many non-mail header lines", "Date: x\n".repeat(10_000)],
  ])("is read at once: %s", (_, line) => {
    expect(addressIn(`${line}\nBye`)).toBeUndefined();
    expect(holdsMail(`${line}\nBye`)).toBeFalsy();
    expect(subjectFrom(line)).toBeDefined();
    expect(withoutGaps(line)).toBeDefined();
  });
});

/** A mail as Gmail prints one, read from its PDF, with `over` over its sender. */
const printed = (over: string) =>
  mailOfFile(
    `## Page 1\n\n${over}Noa Smit <noa@buyer.example> 24 December 2026 at 10:12\nTo: sales@acme.example\nHi,\nWhat do 20 desks cost?\n\n## Page 2\n\nNoa`
  );

describe("a mail printed to a PDF", () => {
  it("begins at its subject, without the mailbox over it and the numbers of its pages", () => {
    const mail = printed("Acme Mail\nQuote for desks\n");

    expect(
      mail.startsWith("Subject: Quote for desks\nFrom: Noa Smit <noa@")
    ).toBeTruthy();
    expect(mail).not.toContain("## Page");
    expect([addressIn(mail), subjectFrom(mail)]).toStrictEqual([
      "noa@buyer.example",
      "Quote for desks",
    ]);
  });

  it("keeps all that stands over an older sender, where that may be the newest message", () => {
    const newer = "Hi,\nOne more thing.\nWe need 30.\nBest, Jo\n";

    expect(printed(newer).startsWith(newer)).toBeTruthy();
    // Two lines are as few as Gmail prints over a sender.
    const short = "Cancel my order please.\nJo\n";

    expect(printed(short).startsWith(short)).toBeTruthy();
  });
});

describe("a pasted message as it is read", () => {
  it("has one blank line where its mail program left more", () => {
    expect(
      withoutGaps(
        "From: Noa\nSubject: Desks\n\n\nHi,\r\n\r\n\u00A0\r\n\r\nTwo\nlines\n\nBye\n\n"
      )
    ).toBe("From: Noa\nSubject: Desks\n\nHi,\n\nTwo\nlines\n\nBye");
  });
});

describe("the beginning of a pasted message", () => {
  it("is found at once in thousands of lines that look like a head", () => {
    const endless = `x\n${"to:x\n".repeat(3000)}`;
    const start = performance.now();

    expect(withoutHead(endless)).toBe(endless);
    expect(performance.now() - start).toBeLessThan(300);
  });

  it("has of a mail's head only whom it is from, then what they wrote", () => {
    expect(
      withoutHead(
        "Answer this one:\n\n---------- Forwarded message ---------\nVan: Nora Blom <nora@blom.example>\nDate: do 24 dec 2026 om 15:12\nSubject: De tafel\nTo: <sales@acme.test>\n\n\nHallo,\n\nWe willen de tafel."
      )
    ).toBe(
      "Answer this one:\n\nVan: Nora Blom <nora@blom.example>\n\nHallo,\n\nWe willen de tafel."
    );
  });

  it.each([
    ["a mail without a head", "Hi,\n\nWe'd like the oak table.\n\nNora"],
    ["words that are no mail", "To do:\n\n\n- call Nora\n- Date: Friday"],
    [
      "words that only look like a head",
      "Hi,\n\nDate: 20 chairs by Friday\nTo: Utrecht, c/o jo@buyer.example\nWe need them.",
    ],
  ])("is left as it is in %s", (_, text) => {
    expect(withoutHead(text)).toBe(text);
  });
});
