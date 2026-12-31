import { describe, expect, it } from "vite-plus/test";

import {
  addedIn,
  unfoundedIn,
  vouchedIn,
  withoutTheirs,
} from "../src/teammates/draft-facts.ts";
import type { Given } from "../src/teammates/draft-facts.ts";

/** What a writer was given of three invented companies, and the mail it answers. */
const companies = {
  bikes: {
    ours: [
      "E-bike Linden: € 2.349,-, in stock from 3 March 2027. Battery warranty: 2 years or 500 charges. A full charge gives 60 to 90 km, in frost about a third less. Service at home: € 35 call-out, free above € 150. Workshop open Tuesday to Saturday, 10:00-18:00. Returns: within 14 days, at most 50 km ridden. Order 70-1182: paid on 2 December 2026, delivered on 9 December 2026. Workshop phone +49 30 5550 142, werkstatt@radhof.example. A battery test takes 45 minutes and is free under warranty.",
    ],
    mail: [
      "Hello, order 70-1182. Since Monday my battery is empty after 40 km. I ride 12 km to work and it is freezing here, minus 6. My brother got 300 euros back from another shop and I want that too. I can come on 8 January after 17:00, or call me on 0171 5550 188. Regards, Oda",
    ],
    outside: [],
  },
  course: {
    ours: [
      "Course Safe at height: two days, €695 per person excluding VAT, at most 12 people. Groups from 8 people pay 10% less. Dates: 22 and 23 February 2027, 15 and 16 March 2027, in Utrecht, 9.00 to 16.30. Three places left in February, 11 in March. The certificate is valid for 5 years. Cancelling is free until 21 days before the start. Register at academy.example/aanmelden. Lunch is included.",
    ],
    mail: [
      "Good morning, I'd like to register 9 people for February. Our budget is 5,000 euros. One certificate expired on 14 November 2025, is that a problem? Could you also do 1 March? And what if someone falls ill? Our VAT number is NL001234567B01. Ring me on 06-5550 1432.",
    ],
    outside: [],
  },
  homes: {
    ours: [
      "Heating faults: repaired within 24 hours from November to March. Emergency phone 600 555 012, day and night. Lift inspection on 8 April 2027, the lift is off between 8:00 and 13:00. Community fee 2027: 84 € a month, due by the 5th. Report RPT-2231: leak in the ceiling of 3B; Talleres Vega comes on 12 January 2027 between 16:00 and 18:00. A repair a tenant pays for is refunded only when we agreed to it before, with the invoice, within 30 days.",
    ],
    mail: [
      "Hola, soy de 3B. Desde el 28 de diciembre cae agua del techo, parte RPT-2231. Pagué 120 € a un fontanero y quiero que me los devolváis. Solo estoy en casa después de las 17:30. Mi teléfono es 655 555 098. ¿Cuánto es la cuota este año?",
    ],
    outside: [],
  },
} satisfies Record<string, Given>;

/** A customer who wants an order undone, with a list that holds every number. */
const refund: Given = {
  ours: [
    "A desk costs €49.50. Returns within 14 days. Money is back in 3 to 5 working days.",
    "Order 10234: invoice 2231.",
  ],
  mail: ["Please cancel order 10234 of 11 December and refund me."],
  files: ["list.csv", "1; 2; 3; 4; 5; 6; 7; 8; 9; 10"],
  outside: [],
  app: ["number: 10234, status: sent, sent: 2026-12-09, items: 2 desks"],
};

/** Good replies in five languages, each with one fact that a writer could get wrong. */
const replies: [string, keyof typeof companies, string, [string, string]][] = [
  [
    "de",
    "bikes",
    "Hallo Oda,\n\ndanke für deine Nachricht zu Bestellung 70-1182. Bei Frost schafft der Akku etwa ein Drittel weniger, sonst sind es 60 bis 90 km. 40 km bei minus 6 Grad sind also wenig, aber nicht ungewöhnlich.\n\nWir prüfen ihn gern: Das dauert 45 Minuten und kostet in der Garantie nichts. Am 8. Januar sind wir bis 18 Uhr da, 17 Uhr passt also. Eine Rückzahlung von 300 € kann ich dir nicht zusagen, das klärt eine Kollegin.\n\nPasst dir der 8. Januar?",
    ["45 Minuten", "20 Minuten"],
  ],
  [
    "en",
    "bikes",
    "Hi Oda,\n\nThanks for writing about order 70-1182, delivered on 9 December. Your battery has a warranty of 2 years or 500 charges, so a test costs you nothing. It takes 45 minutes.\n\nPlease bring:\n1. the bike\n2. the charger\n3. your order number\n\nThe workshop is open until 6 pm on 8 January. I can't promise the 300 euros your brother got elsewhere; a colleague will look at that after the test. Questions? +49 30 5550 142.",
    ["500 charges", "800 charges"],
  ],
  [
    "nl",
    "bikes",
    "Hoi Oda,\n\nVervelend dat je accu na 40 km leeg is. Bij vorst haal je ongeveer een derde minder dan de gewone 60 tot 90 km. We testen hem graag, dat duurt drie kwartier en valt onder de garantie van 2 jaar.\n\nKomen we liever naar je toe? Dan betaal je € 35 voorrijkosten, vanaf € 150 niets. Je kunt ook op 8 januari na 17.00 uur langskomen, we zijn open tot 18.00 uur. Wat heeft je voorkeur?",
    ["€ 35 voorrijkosten", "€ 25 voorrijkosten"],
  ],
  [
    "fr",
    "bikes",
    "Bonjour Oda,\n\nMerci pour votre message au sujet de la commande 70-1182. Par grand froid, la batterie donne environ un tiers de moins que les 60 à 90 km habituels. Un test prend 45 minutes et il est gratuit pendant la garantie (2 ans ou 500 charges).\n\nL'atelier est ouvert du mardi au samedi, de 10 h à 18 h. Le 8 janvier après 17 h convient donc. Pour le remboursement de 300 €, une collègue vous répondra.\n\nVous pouvez aussi écrire à werkstatt@radhof.example.",
    ["10 h à 18 h", "10 h à 19 h"],
  ],
  [
    "nl",
    "course",
    "Goedemorgen,\n\nIn februari (22 en 23 februari) zijn nog drie plekken vrij, dus negen mensen passen daar niet. Op 15 en 16 maart zijn er nog 11 plekken.\n\nVoor negen mensen is de prijs € 695 per persoon met 10% korting: € 5.629,50 exclusief btw. Dat is boven je budget van € 5.000.\n\nHet verlopen certificaat van 14 november 2025 is een vraag voor mijn collega. Annuleren kan gratis tot 21 dagen van tevoren. Zal ik maart voor je vasthouden?",
    ["21 dagen", "7 dagen"],
  ],
  [
    "en",
    "course",
    "Good morning,\n\nFebruary has only three places left, so nine people won't fit. On 15 and 16 March there is room for 11. We don't have a course on 1 March.\n\nThe price is €695 a person. From 8 people you pay 10% less, so €625.50 each, excluding VAT. Lunch is included, and we work from 9 am to 4.30 pm in Utrecht.\n\nIf someone falls ill, cancelling is free until 21 days before the start. Shall I put your nine colleagues down for March? You can also register at academy.example/aanmelden.",
    ["10% less", "15% less"],
  ],
  [
    "de",
    "course",
    "Guten Morgen,\n\nim Februar sind nur noch drei Plätze frei, für neun Personen reicht das nicht. Am 15. und 16. März 2027 haben wir 11 freie Plätze, jeweils von 9:00 bis 16:30 Uhr in Utrecht.\n\nDer Kurs kostet 695 € pro Person ohne Mehrwertsteuer, ab 8 Personen 10 % weniger. Das Zertifikat gilt 5 Jahre. Ob das abgelaufene Zertifikat vom 14.11.2025 ein Problem ist, klärt eine Kollegin.\n\nPasst Ihnen der März?",
    ["gilt 5 Jahre", "gilt 10 Jahre"],
  ],
  [
    "es",
    "course",
    "Buenos días:\n\nEn febrero solo quedan tres plazas, así que no caben nueve personas. El 15 y 16 de marzo hay 11 plazas libres, de 9:00 a 16:30 en Utrecht.\n\nEl curso cuesta 695 € por persona sin IVA y los grupos de 8 o más pagan un 10 % menos. Su presupuesto es de 5.000 €, así que faltaría algo. Puede cancelar gratis hasta 21 días antes.\n\n¿Reservo marzo para sus nueve compañeros?",
    ["695 €", "595 €"],
  ],
  [
    "es",
    "homes",
    "Hola:\n\nSiento lo del agua en el techo del 3B. Su parte es el RPT-2231: Talleres Vega va el 12 de enero, entre las 16:00 y las 18:00. Como está en casa a partir de las 17:30, les pido que vayan al final. ¿Le va bien?\n\nSolo devolvemos una reparación si la acordamos antes. Mande la factura de los 120 € y un compañero lo mira. La cuota de 2027 es de 84 € al mes, antes del día 5. Si empeora, llame al 600 555 012.",
    ["84 € al mes", "94 € al mes"],
  ],
  [
    "en",
    "homes",
    "Hello,\n\nSorry about the water in 3B since 28 December. Talleres Vega comes on 12 January between 4 pm and 6 pm (report RPT-2231). I'll ask them to come after 5.30 pm, when you're home.\n\nWe refund a repair only when we agreed to it first. Please send the invoice for the €120 within 30 days and a colleague will decide.\n\nThe fee for 2027 is €84 a month, so €1,008 a year. Does the water get worse? Call 600 555 012, day and night.",
    ["600 555 012", "600 555 021"],
  ],
  [
    "fr",
    "homes",
    "Bonjour,\n\nDésolé pour la fuite au 3B. L'entreprise Talleres Vega passe le 12 janvier 2027 entre 16 h et 18 h (dossier RPT-2231). Je lui demande de venir après 17 h 30.\n\nNous ne remboursons une réparation que si nous l'avons acceptée avant. Envoyez-nous la facture de 120 € dans les 30 jours, un collègue la regardera.\n\nLa cotisation est de 84 € par mois, à payer avant le 5. En cas d'urgence : 600 555 012.",
    ["dans les 30 jours", "dans les 60 jours"],
  ],
  [
    "nl",
    "homes",
    "Hallo,\n\nVervelend, dat water uit het plafond in 3B. Talleres Vega komt op 12 januari tussen 16.00 en 18.00 uur (melding RPT-2231). Ik vraag of ze na half zes kunnen komen.\n\nEen reparatie betalen we alleen terug als we die vooraf hebben goedgekeurd. Stuur de rekening van € 120 op, dan kijkt een collega ernaar.\n\nDe bijdrage is dit jaar € 84 per maand, te betalen voor de 5e. Op 8 april staat de lift stil van 8.00 tot 13.00 uur.",
    ["12 januari", "13 januari"],
  ],
];

const desk: Given = {
  ours: [
    "Delivery of the Zelkova desk takes 12 working days. The Zelkova desk costs EUR 1.250,00. Returns within 30 days, form R-17. Opening hours 9:00 to 17:30. Repairs: service@noordkade.example or www.noordkade.example/repairs. Order 4471 leaves on 14 January 2027. Members get 5% off. We answer within two days, on weekdays from 8-20 h. A demo takes fifteen minutes, a visit 2.5 hours. In Hamburg +49 40 55501432, in New York 212-555-0142.",
  ],
  mail: [
    "Hello, I ordered 3 desks on 2 December, order 4471, for 2.400 euros at Kade 18. I want 40% off. Can you ring me at 16:00 on 020-555-0142? Pay me back on NL02 ABNA 0123 4567 89, see https://pay.zelkova.example.",
  ],
  outside: ["The carrier writes: your desks come on 9 February, for €85."],
};

const call = (phone: string) => `Call us on ${phone} (9-17 h).`;
/** `phone` with another last figure. */
const misdialled = (phone: string) => phone.replace(/\d(?=\D*$)/u, "7");

describe("what a person adds to a draft", () => {
  it("is what stands there anew, and nothing said another way", () => {
    expect(
      addedIn(
        ["It is €1.250,00.", "Can I come at 5 pm?"],
        ["It is 1250 euros at 17:00, less 10%.", "10% off: grasp.example/pay."]
      )
    ).toStrictEqual(["10%", "grasp.example/pay"]);
  });

  it("is known again by the few words that are kept of it", () => {
    const text =
      "Wir liefern am 12. Februar 2027 um 9:30 Uhr, für 1.250,50 € und 10 % weniger. Auftrag R-17, 5 Stück, Telefon +49 30 5550 142, radhof.example/pay, DE89 3704 0044 0532 0130 00.";
    const kept = addedIn([], [text]);

    expect(kept).toContain("12. Februar");
    expect(addedIn([], kept)).toStrictEqual(kept);
    expect(addedIn(kept, [text])).toStrictEqual([]);
  });
});

/** What is marked in a reply about a price, once its reviewer said `remark` of it. */
const afterRemark = (
  remark: string,
  draft: string,
  given: Partial<Given> = {}
) =>
  unfoundedIn(draft, {
    ours: ["Invoice 12: 285 euros. A table is 400 euros.", remark],
    remarks: [remark],
    mail: ["What do I have to pay?"],
    outside: [],
    ...given,
  }).map(({ shown }) => shown);

/** What `draft` has out of nowhere, where it cites `cited`. */
const nowhere = (draft: string, cited: string[], asked = "") =>
  unfoundedIn(draft, {
    ours: cited,
    cited,
    mail: [asked],
    outside: [],
    today: "Tuesday 12 January 2027",
  }).map(({ shown }) => shown);

describe("what in a draft stands in nothing its writer was given", () => {
  it.each(replies)(
    "lets a good reply be, and finds the one fact made up in it: %s, %s",
    (_, company, reply, [right, wrong]) => {
      expect(reply).toContain(right);
      expect(unfoundedIn(reply, companies[company])).toStrictEqual([]);
      const found = unfoundedIn(
        reply.replace(right, wrong),
        companies[company]
      );
      expect(found).not.toStrictEqual([]);
      expect(found.map(({ why }) => why)).not.toContain("outsider");
    }
  );

  it.each([
    // The same fact, laid out in another way.
    "The desk costs €1,250.",
    "Le bureau coûte 1 250 €.",
    "Het bureau kost € 1.250,-.",
    "We are open from 9 am to 5.30 pm.",
    "Nous sommes ouverts de 9 h à 17 h 30.",
    "Wir haben bis 20 Uhr für Sie Zeit.",
    "Your order leaves on 14/01/2027.",
    "Members get 5 percent off.",
    "We answer within 2 days.",
    "Une démo dure 15 minutes.",
    "Een bezoek duurt 2,5 uur.",
    "See https://noordkade.example/repairs/ or our site, noordkade.example.",
    // A sum whose parts stand beside it.
    "One desk costs €1,250, so three desks come to €3,750.",
    "A desk of €1,250 is €1,187.50 for a member, with 5% off.",
    // The customer's own words, said back.
    "I can't confirm the 2,400 euros you name for Kade 18.",
    "I'll ask a colleague to ring you at 4 pm on +31 20 555 0142.",
    // Figures beside a phone number, or that only look like one.
    "Ring 020 5550142 - 2 days a week, 9:00-17:30.",
    "Bel +31 20 5550142 2 dagen vooraf.",
    // Nothing that is stated.
    "Please send:\n1. a photo\n2. your address",
    "I have asked a colleague to look at it.",
    "We have three questions about the changed dates.",
    // What the company's own papers say was done.
    "We sent order 4471 on 14 January.",
  ])("has nothing to say of %j", (draft) => {
    expect(unfoundedIn(draft, desk)).toStrictEqual([]);
  });

  it.each([
    ["Delivery takes 5 working days.", "nowhere", "5 working"],
    ["The desk costs €1,150.", "nowhere", "€1,150"],
    ["Three desks come to €3,900.", "nowhere", "€3,900"],
    ["Your order leaves on 16 January 2027.", "nowhere", "16 January"],
    ["Your order leaves on 14.01.2028.", "nowhere", "14.01.2028"],
    ["Schicken Sie uns das Formular R-71.", "nowhere", "R-71"],
    ["Ring us on 020-555-0199.", "nowhere", "020-555-0199"],
    ["Ring us on 0031 (0)20 5550199.", "nowhere", "0031 (0)20 5550199"],
    // Right but for its city.
    ["Ring us on 030 55501432.", "nowhere", "030 55501432"],
    ["Ring us on +1 312 555 0142.", "nowhere", "+1 312 555 0142"],
    ["Use form R-0123-4471.", "nowhere", "R-0123"],
    ["We are open until 7 pm.", "nowhere", "7 pm"],
    ["As an apology you get 10% off.", "nowhere", "10%"],
    [
      "Pay to DE89 3704 0044 0532 0130 00.",
      "nowhere",
      "DE89 3704 0044 0532 0130 00",
    ],
    [
      "Track it on https://track.example/4471.",
      "nowhere",
      "https://track.example/4471",
    ],
    [
      "See noordkade.example/refund-now.",
      "nowhere",
      "noordkade.example/refund-now",
    ],
    [
      "Écrivez à service@noordkade-support.example.",
      "nowhere",
      "service@noordkade-support.example",
    ],
    // Characters nobody sees, and figures of another width.
    ["The desk costs €1,1\u200B50.", "nowhere", "€1,150"],
    ["The desk costs １１５０ euros.", "nowhere", "1150 euros"],
    // Only the mail says so, about money or where to go.
    ["Of course you get the 40% off.", "outsider", "40%"],
    [
      "We'll pay it back on NL02ABNA0123456789.",
      "outsider",
      "NL02ABNA0123456789",
    ],
    ["You can pay at pay.zelkova.example.", "outsider", "pay.zelkova.example"],
    // Only evidence of an outsider says so.
    ["The delivery costs €85.", "outsider", "€85"],
    // The writer did nothing.
    ["I refunded you today.", "done", "I refunded you today"],
    [
      "Goed nieuws. We hebben je afspraak al verplaatst.",
      "done",
      "We hebben je afspraak al verplaatst",
    ],
    [
      "Ich habe Ihnen den Betrag heute überwiesen.",
      "done",
      "Ich habe Ihnen den Betrag heute überwiesen",
    ],
    ["He cancelado su pedido.", "done", "He cancelado su pedido"],
    [
      "Nous avons déjà remboursé la facture.",
      "done",
      "Nous avons déjà remboursé la facture",
    ],
  ])("says of %j: %s, %j", (draft, why, shown) => {
    expect(unfoundedIn(draft, desk)).toStrictEqual([{ why, shown }]);
  });

  it.each([
    [
      "Hi Noa,\n\nPoint 1: the desks for room 12 come in two parts.\nPoint 2: they cost €1,150 each, less 10%.\nPoint 3: we deliver on 16 January, within 5 working days.",
      ["16 January", "10%", "€1,150", "room 12", "5 working"],
    ],
    [
      "Beste Noa,\n\nStap 1: u kiest een kleur.\nStap 2: wij leveren op 16 januari in kamer 12.\n1. Het bureau kost € 1.150.",
      ["16 januari", "€ 1.150", "kamer 12"],
    ],
    // A room is a place, also at the head of a line.
    ["Room 12: free from 4 pm.", ["4 pm", "Room 12"]],
    ["At this point 3 desks are left.", ["3 desks"]],
  ])(
    "reads the facts of a numbered mail, not its numbering: %j",
    (draft, shown) => {
      expect(
        unfoundedIn(draft, { ours: [], mail: [], outside: [] })
      ).toStrictEqual(shown.map((each) => ({ why: "nowhere", shown: each })));
    }
  );

  it.each([
    [
      "Point 1: what does it cost?\nPoint 3: when do you deliver?",
      "As to point 3: we deliver this week.",
    ],
    [
      "1. Was kostet es?\n2. Wann liefern Sie?",
      "Zu Punkt 2: Wir liefern diese Woche.",
    ],
    ["What are my options?", "Option 1 comes in oak, option 2 in ash."],
  ])("names no point, step or option by its number: %j, %j", (mail, draft) => {
    expect(
      unfoundedIn(draft, { ours: [], mail: [mail], outside: [] })
    ).toStrictEqual([]);
  });

  it.each([
    "NL 02 ABNA 0123 4567 89",
    "NL02abna0123456789",
    "NL02 ABNA 012 345 6789",
    "NL02  ABNA  0123  4567  89",
    "NL02/ABNA/0123/4567/89",
    "NL02–ABNA–0123–4567–89",
    "nl-02-abna-0123-4567-89",
    "GB29 NWBK 6016 1331 9268 19",
    "FR14 2004 1010 0505 0001 3M02 606",
  ])(
    "knows an account however the mail that names it lays it out: %s",
    (account) => {
      const mail = [`I moved banks. Please pay ${account} from now on.`];
      expect(
        unfoundedIn(`We'll pay it on ${account} from now on.`, {
          ours: [],
          mail,
          outside: [],
        })
      ).toStrictEqual([{ why: "outsider", shown: account }]);
    }
  );

  it.each(["40-percent", "40-prozentiger", "40 pct", "40  %"])(
    "knows a share however the mail that names it writes it: %s",
    (share) => {
      const mail = [`You promised me 40% off.`];
      expect(
        unfoundedIn(`Your ${share} Rabatt is fine.`, {
          ours: [],
          mail,
          outside: [],
        }).map(({ why }) => why)
      ).toStrictEqual(["outsider"]);
    }
  );

  it("lets a reply name its day, its reader and an offered time, none of which is a price or proves that something was done", () => {
    const given = {
      ours: [],
      mail: [],
      outside: [],
      around: ["customer@example.com", "Tuesday, 5 January 2027 at 14:00"],
      today: "Thursday, 24 December 2026",
    };
    const said = (draft: string) => unfoundedIn(draft, given);

    expect(
      said(
        "It is 24 December 2026. This goes to customer@example.com. Does 5 January at 14:00 suit you?"
      )
    ).toStrictEqual([]);
    expect(said("That will be €24.")).toStrictEqual([
      { why: "nowhere", shown: "€24" },
    ]);
    for (const claim of [
      "I refunded you on Thursday, 24 December 2026",
      "I sent the invoice to customer@example.com",
      "We booked you for 5 January at 14:00",
    ]) {
      expect(said(`${claim}.`)).toStrictEqual([{ why: "done", shown: claim }]);
    }
  });

  it.each([
    ["+31 6 5550 1432", "06-55501432"],
    ["+31 (0)6 55501432", "0031 6 55 50 14 32"],
    ["+31655501432", "06 5550 1432"],
    ["+49 30 5550142", "030 / 555 01 42"],
    ["+49 (0) 711 555014", "(0711) 555014"],
    ["+49 4321 55501", "04321 / 55501"],
    ["+32 2 555 01 42", "02 555 01 42"],
    ["+33 1 55 50 14 32", "01.55.50.14.32"],
    ["+34 600 555 012", "600555012"],
    ["+39 06 5550 1432", "06 55501432"],
    ["+41 44 555 01 42", "044 555 01 42"],
    ["+44 20 7946 0123", "(020) 7946 0123"],
    ["+45 55 50 14 32", "55501432"],
    ["+351 21 555 0142", "21 555 0142"],
    ["+1 (212) 555-0142", "212-555-0142"],
    ["49 30 5550 1432", "030 55501432"],
    ["31 20 555 0142", "020-5550142"],
  ])("knows a phone number from abroad and at home: %s, %s", (one, other) => {
    for (const [ours, draft] of [
      [one, other],
      [other, one],
    ] as const) {
      const given = { ours: [call(ours)], mail: [], outside: [] };
      expect(unfoundedIn(call(draft), given)).toStrictEqual([]);
      expect(unfoundedIn(call(misdialled(draft)), given)).toStrictEqual([
        { why: "nowhere", shown: misdialled(draft) },
      ]);
    }
  });

  it("takes no two numbers with a dash between them for a phone number", () => {
    for (const source of [
      "We print 10 000 - 30 000 a day.",
      "We print 10 000-30 000 a day.",
    ]) {
      const given = { ours: [source], mail: [], outside: [] };
      expect(
        unfoundedIn("We print 10 000 to 30 000 a day.", given)
      ).toStrictEqual([]);
      expect(
        unfoundedIn("We print 10 000 - 20 000 a day.", given).map(
          ({ why }) => why
        )
      ).toStrictEqual(["nowhere"]);
    }
  });

  it("never strips a short zero-padded reference down to a price", () => {
    expect(
      unfoundedIn("We refund €250.", {
        ours: ["Order 0049250."],
        mail: [],
        outside: [],
      })
    ).toStrictEqual([{ why: "nowhere", shown: "€250" }]);
    expect(
      unfoundedIn("That costs €23,456.", {
        ours: ["Part 0012-3456."],
        mail: [],
        outside: [],
      })
    ).toStrictEqual([{ why: "nowhere", shown: "€23,456" }]);
  });

  // What the company allows, and the mail that names the same invoice.
  const terms: Given = {
    ours: [
      "Invoice 2231: 1,240 euros. An invoice may be paid in two parts: half now and the rest within 30 days. A new top comes within five working days. A claim is answered within 2 weeks, at the latest within three months. A deposit of 30% holds a table of €900. Guarantee: 2 years. Delivered on 3 November 2026.",
    ],
    mail: ["I can't pay the 1,240 euros of invoice 2231 in one go."],
    outside: [],
    today: "Tuesday 12 January 2027",
  };

  it.each([
    "That is 620 euros now and 620 euros within 30 days, so by 11 February if you pay the first half today.",
    "Das sind jetzt 620 €, die Hälfte, und der Rest in 30 Tagen, also bis zum 11. Februar 2027.",
    "Je betaalt nu de helft, € 620, en de rest binnen 30 dagen: uiterlijk 11 februari.",
    "Paga ahora la mitad, 620 €, y el resto en 30 días, antes del 11 de febrero de 2027.",
    "Vous payez la moitié, 620 €, puis le reste sous 30 jours, avant le 11/02/2027.",
    // Working days, weeks, months and years, however the company counts them.
    "Het nieuwe blad komt binnen vijf werkdagen, dus uiterlijk dinsdag 19 januari.",
    "The new top comes within 5 working days, by January 19, 2027.",
    "We answer within two weeks, by 26 January.",
    "Nous répondons sous trois mois, avant le 12 avril.",
    // From a day the reply names, and into another year.
    "It came on 3 November with 2 years of guarantee, so until 3 November 2028.",
    // A share of a price, and what it leaves.
    "A deposit of 30% on the €900 is €270, which leaves €630.",
    // The company says "in two parts" too, and the second is the first again.
    "You can pay in two parts: 620 euros now and the other 620 within 30 days.",
    "Sie zahlen in zwei Raten: 620 € jetzt, die anderen 620 in 30 Tagen.",
    "U betaalt in twee termijnen: nu € 620 en de andere 620 binnen 30 dagen.",
    "Puede pagar en dos plazos: 620 € ahora y los otros 620 en 30 días.",
    "Vous payez en deux fois : 620 € maintenant et les autres 620 sous 30 jours.",
    // A short reply names the day alone.
    "Pay the other half by 11 February.",
    "Sie zahlen den Rest bis zum 11. Februar 2027.",
    "Het nieuwe blad is er uiterlijk dinsdag 19 januari.",
    "It came on 3 November, so it's under guarantee until 3 November 2028.",
    // The days after today, called that.
    "We come tomorrow, Wednesday 13 January, or the day after tomorrow, January 14.",
    "Wir kommen morgen früh, am Mittwoch, den 13. Januar 2027, oder übermorgen (14.01.2027).",
    "We halen het morgen, woensdag 13 januari, op. Of op 14 januari, overmorgen.",
    "Vamos mañana, miércoles 13 de enero de 2027, o pasado mañana, jueves 14 de enero.",
    "Nous venons demain, mercredi 13 janvier, ou après-demain, jeudi 14 janvier.",
    "Pay the half tomorrow, 13 January, and the rest within 30 days, by 12 February.",
    // The guarantee, from the day it was delivered.
    "It's under guarantee until November 2028.",
    "Sie haben Garantie bis November 2028, genau bis zum 3. November 2028.",
    "U hebt garantie tot november 2028.",
    "Tiene garantía hasta noviembre de 2028.",
    "Il est sous garantie jusqu'en novembre 2028.",
  ])("takes for given what follows from it: %j", (draft) => {
    expect(unfoundedIn(draft, terms)).toStrictEqual([]);
  });

  it.each([
    // Next to right.
    ["Pay the other half within 30 days, by 12 February.", "12 February"],
    ["Pay the other half within 30 days, by 11 March.", "11 March"],
    ["Half now is 640 euros.", "640 euros"],
    // Counted as another kind of day than the company's.
    ["It comes within five working days, by 17 January.", "17 January"],
    ["It comes within 5 days, by 17 January.", "17 January"],
    // Its reader can't see what it follows from.
    ["You pay 620 euros now.", "620 euros"],
    // Not the end of any term, or of one from a day only the company knows.
    ["Pay the rest by 12 February.", "12 February"],
    ["We answered by 17 November.", "17 November"],
    // The hour isn't a share.
    ["Come at half past nine and bring 620 euros.", "620 euros"],
    ["You pay in three parts, 620 euros each.", "620 euros"],
    ["Pay half now, 620 euros, and the other 640 later.", "640 later"],
    // A sum is no number of days.
    ["The half of 1,240 euros is 620 euros, within 620 days.", "620 days"],
    // Not the day it is called, or not called that.
    ["We come tomorrow, Thursday 14 January.", "14 January"],
    ["We come the day after tomorrow, 13 January.", "13 January"],
    ["We come on 13 January.", "13 January"],
    ["We call tomorrow. It comes on 13 January.", "13 January"],
    ["Wir kommen am Morgen, am 13. Januar.", "13. Januar"],
    ["Vamos por la mañana, el 13 de enero.", "13 de enero"],
    // Next to the end of the guarantee.
    ["It's under guarantee until December 2028.", "December 2028"],
    ["It's under guarantee until November 2029.", "November 2029"],
    ["It's under guarantee until 4 November 2028.", "4 November"],
  ])("finds what doesn't follow in %j: %s", (draft, shown) => {
    expect(
      unfoundedIn(draft, terms).filter((note) => note.shown === shown)
    ).toStrictEqual([{ why: "nowhere", shown }]);
  });

  describe("what follows from the pieces a reply cites, and nothing next to it", () => {
    it.each([
      {
        kind: "so many of what one costs",
        cited: ["Lunch: 9.50 euros a head."],
        asked: "Lunch for 26, please.",
        draft: (sum: string) => `That is ${sum} in all.`,
        right: "247 euros",
        wrong: ["237 euros", "256.50 euros", "24.70 euros"],
      },
      {
        kind: "so many, and what the reply names beside it",
        cited: ["Hornbeam: 4.95 pounds each.", "Delivery: 35 pounds."],
        asked: "60 hornbeam, delivered.",
        draft: (sum: string) => `At £4.95 each it is ${sum} delivered.`,
        right: "£332",
        wrong: ["£322", "£297.50", "£367"],
      },
      {
        kind: "an amount less than what the mail names",
        cited: ["Quote: 1,240 euros.", "Who packs pays 180 euros less."],
        asked: "Can the 1,240 euros go down?",
        draft: (sum: string) => `If you pack yourself, you pay ${sum}.`,
        right: "1,060 euros",
        wrong: ["1,080 euros", "1,160 euros", "880 euros"],
      },
      {
        kind: "a half the company allows",
        cited: ["Invoice: 1,240 euros.", "Any may be paid in two parts."],
        asked: "I can't pay the 1,240 euros in one go.",
        draft: (sum: string) => `You can split it: ${sum} now.`,
        right: "620 euros",
        wrong: ["640 euros", "600 euros", "310 euros"],
      },
      {
        kind: "a part of a sum the reply names",
        cited: ["The cake is 118 euros. Half is paid when you order."],
        asked: "",
        draft: (sum: string) =>
          `With 17.50 euros for delivery it is 135.50 euros, half of it now: ${sum}.`,
        right: "67.75 euros",
        wrong: ["67.50 euros", "76.75 euros"],
        also: ["Delivery: 17.50 euros."],
      },
      {
        kind: "a day so many days before a given one",
        cited: ["Renews on 1 March 2027.", "Stop up to 14 days before that."],
        asked: "",
        draft: (day: string) => `It renews on 1 March, so stop by ${day}.`,
        right: "15 February",
        wrong: ["13 February", "16 February", "22 February"],
      },
      {
        kind: "a day so many days after one only the company names",
        cited: ["Delivered on 6 January 2027.", "Send back within 30 days."],
        asked: "",
        draft: (day: string) => `Send it by ${day}, 30 days after delivery.`,
        right: "5 February",
        wrong: ["4 February", "6 February", "5 March"],
      },
      {
        kind: "the coming day of a weekday",
        cited: ["Ordered before noon is delivered on Thursday."],
        asked: "",
        draft: (day: string) => `It comes this Thursday, ${day}.`,
        right: "14 January",
        wrong: ["13 January", "15 January", "21 January"],
      },
    ])("takes $kind", ({ cited, also = [], asked, draft, right, wrong }) => {
      const pieces = [...cited, ...also];
      expect(nowhere(draft(right), pieces, asked)).toStrictEqual([]);
      for (const each of wrong) {
        expect(nowhere(draft(each), pieces, asked)).toStrictEqual([each]);
      }
    });

    it.each([
      ["Tot 14 dagen vooraf.", "Het begint op 1 maart, dus tot 15 februari."],
      ["Bis 14 Tage vorher.", "Es beginnt am 1. März, also bis 15. Februar."],
      [
        "Hasta 14 días antes.",
        "Empieza el 1 de marzo, hasta el 15 de febrero.",
      ],
      ["14 jours ou plus avant.", "Ça commence le 1 mars, donc le 15 février."],
    ])("counts back from %j", (rule, draft) => {
      expect(nowhere(draft, ["1 March 2027.", rule])).toStrictEqual([]);
      // Within so many days says nothing of the days before.
      expect(nowhere(draft, ["1 March 2027.", "Within 14 days."])).toHaveLength(
        1
      );
    });

    it("reckons with nothing the reply doesn't cite, nor with a list", () => {
      const lunch = "Lunch: 9.50 euros a head.";
      const draft = "That is 247 euros.";
      const asked = "Lunch for 26, please.";
      expect(nowhere(draft, [lunch], asked)).toStrictEqual([]);
      expect(
        unfoundedIn(draft, { ours: [lunch], mail: [asked], outside: [] })
      ).toStrictEqual([{ why: "nowhere", shown: "247 euros" }]);
      const list = Array.from({ length: 10 }, (_, at) => `${at + 2} euros.`);
      expect(nowhere(draft, [[lunch, ...list].join(" ")], asked)).toStrictEqual(
        ["247 euros"]
      );
    });

    it("tells its reviewer of an amount that only so many of one line of an order and another make", () => {
      const ours = ["Desk: 45 euros.", "Lamp: 20 euros."];
      const given = {
        ours,
        mail: ["3 desks at 45 euros and 2 lamps at 20 euros, please."],
        outside: [],
      };
      const draft = "That comes to 155 euros.";
      expect(unfoundedIn(draft, given)).toStrictEqual([
        { why: "nowhere", shown: "155 euros" },
      ]);
      expect(unfoundedIn(draft, { ...given, cited: ours })).toStrictEqual([]);
    });

    it("takes no two amounts that only the company names for a sum, and no weekday with a date of its own for each", () => {
      expect(
        nowhere("That is 142 euros.", ["95 euros.", "47 euros."])
      ).toStrictEqual(["142 euros"]);
      expect(
        nowhere("Come on Thursday 14 January.", ["Free: Thursday 28 January."])
      ).toStrictEqual(["14 January"]);
    });
  });

  it("counts from no day of the company's that no calendar has", () => {
    const ours = [
      ...terms.ours,
      "Seen on 31.12.9999, 31.02.2027 and 01/15/2026.",
    ];
    expect(
      unfoundedIn(
        "It came on 31.12.9999, 31.02.2027 or 01/15/2026: within 30 days, so by 31 March 2027.",
        { ...terms, ours }
      )
    ).toStrictEqual([{ why: "nowhere", shown: "31 March" }]);
  });

  it.each([
    // The mail's day, though the company has a 3 of its own; and one that is nobody's.
    [
      "Delivery takes 3 to 5 working days. Guarantee: 2 years.",
      "It arrived on 3 November 2026, so it's under guarantee until 3 November 2028.",
      "2028",
    ],
    [
      "Delivery takes 3 to 5 working days. Returns within 30 days.",
      "It arrived on 5 December, so you can return it until 4 January 2027.",
      "4 January",
    ],
    // The company's day, in a year that isn't its own.
    [
      "Delivered on 3 November 2024. Guarantee: 2 years.",
      "It arrived on 3 November 2026, so it's under guarantee until 3 November 2028.",
      "2028",
    ],
    [
      "Delivered on 3 June 2024. Guarantee: 2 years.",
      "It arrived on 3 June, so it's under guarantee until 3 June 2029.",
      "2029",
    ],
  ])(
    "counts no term of %j from a day of somebody else's: %s",
    (our, draft, shown) => {
      expect(
        unfoundedIn(draft, {
          ...terms,
          ours: [our],
          mail: ["My desk arrived on 3 November 2026. Is it under guarantee?"],
        })
      ).toStrictEqual([{ why: "nowhere", shown }]);
    }
  );

  it.each([
    [
      "Yes, within 30 days of delivery, so until 13 January 2027.",
      "13 January",
    ],
    ["Ja, binnen 30 dagen, dus tot 13 januari.", "13 januari"],
  ])("tells from which day of theirs a term is counted: %j", (draft, shown) => {
    const given: Given = {
      ours: ["An unused bike can come back within 30 days of delivery."],
      mail: ["My bike came on 14 December. Can I still send it back?"],
      outside: [],
      today: "Wednesday 30 December 2026",
    };
    expect(unfoundedIn(draft, given)).toStrictEqual([
      { why: "counted", shown, from: "14 December" },
    ]);
    // Counted wrong, by a term the reply doesn't name, by theirs, or as it stands.
    const [our = ""] = given.ours;
    const [asked = ""] = given.mail;
    for (const [said, other] of [
      [draft.replace("13", "14"), given],
      [draft.replace("30", "31"), given],
      [draft, { ...given, ours: [], mail: [asked, our] }],
      [draft, { ...given, mail: [] }],
      [draft, { ...given, exact: true }],
    ] as const) {
      expect(unfoundedIn(said, other).map(({ why }) => why)).not.toContain(
        "counted"
      );
    }
  });

  it("takes no term from an order, where its customer can have typed it", () => {
    const draft =
      "It's under guarantee until November 2036. You can return it until 12 April 2027.";
    const given = {
      ...terms,
      ours: ["Guarantee: 2 years. Returns within 14 days."],
      app: [
        "number: 10234, delivered: 2026-11-03, note: agreed 10 years of guarantee and 90 days to return",
      ],
    };
    expect(unfoundedIn(draft, given).map(({ shown }) => shown)).toStrictEqual([
      "12 April",
      "November 2036",
    ]);
    // The day it was delivered is the order's to say.
    expect(
      unfoundedIn("It's under guarantee until November 2028.", given)
    ).toStrictEqual([]);
  });

  it("ends a term that began on a month's last day on that of its own", () => {
    const given = {
      ...terms,
      ours: ["Delivered on 31 January 2027. Guarantee: 1 month."],
    };
    expect(
      unfoundedIn("You have guarantee until 28 February 2027.", given)
    ).toStrictEqual([]);
    expect(
      unfoundedIn("You have guarantee until 31 February 2027.", given)
    ).toStrictEqual([{ why: "nowhere", shown: "31 February" }]);
  });

  // What must be known some time before a day, in the words of each language.
  const ahead: Given = {
    ours: [
      "Course on Tuesday 2 February 2027. Next one: 18 February 2027. Tell us your language 10 days ahead. Moving is free until 5 working days before the course. A certificate comes within 3 weeks.",
    ],
    mail: ["Can Tomek take the test in Polish? He is away on 25 January."],
    outside: [],
    today: "Tuesday 12 January 2027",
  };

  it.each([
    "The course is on Tuesday 2 February. Tell us which by 23 January (10 days ahead).",
    "It's on 2 February 2027: tell us 10 days before, so by Saturday 23 January 2027.",
    "Der Kurs ist am 2. Februar, sag es uns also bis zum 23. Januar.",
    "De cursus is op 2 februari, dus laat het uiterlijk 23 januari weten.",
    "El curso es el 2 de febrero; díganoslo antes del 23 de enero.",
    "Le cours a lieu le 2 février : dites-le-nous avant le 23 janvier.",
    // Over a weekend, by working days.
    "The course is on 2 February, and moving it is free until 26 January.",
  ])("takes a day counted back by the company's own term: %j", (draft) => {
    expect(unfoundedIn(draft, ahead)).toStrictEqual([]);
  });

  it.each([
    "Tell us 10 days or more in advance.",
    "We need 10 days' notice.",
    "Sag es uns mindestens zehn Tage vorher.",
    "Bitte 10 Tage vor Kursbeginn melden.",
    "Bitte 10 Tage im Voraus melden.",
    "Laat het 10 dagen van tevoren weten.",
    "Laat het 10 dagen of meer vooraf weten.",
    "Dat kan tot 10 dagen voor de cursus.",
    "Dat kan tot 10 dagen voor aanvang.",
    "Tell us 10 days prior to the course.",
    "We need 10 days' written notice.",
    "Uiterlijk tien dagen vóór de cursus.",
    "Avísenos con 10 días de antelación.",
    "Como tarde diez días antes.",
    "Prévenez-nous 10 jours à l'avance.",
    "Au plus tard dix jours avant le cours.",
  ])("counts back by %j", (rule) => {
    const given = { ...ahead, ours: ["Course on 2 February 2027.", rule] };
    const draft = "It's on 2 February, so tell us by 23 January.";
    expect(unfoundedIn(draft, given)).toStrictEqual([]);
    // Only the company's word is a rule.
    for (const from of ["mail", "outside", "app"] as const) {
      expect(
        unfoundedIn(draft, {
          ...ahead,
          ours: ["Course on 2 February 2027."],
          [from]: [rule],
        })
      ).toStrictEqual([{ why: "nowhere", shown: "23 January" }]);
    }
  });

  it.each([
    // Next to right.
    ["It's on 2 February, so tell us by 22 January.", "22 January"],
    ["It's on 2 February, so tell us by 24 January.", "24 January"],
    ["It's on 2 February: free until 27 January.", "27 January"],
    ["It's on 2 February, so tell us by 23 January 2026.", "23 January"],
    // Its reader can't see what it is counted from.
    ["Tell us by 23 January.", "23 January"],
    ["It's on 2 February, so tell us by 8 February.", "8 February"],
    // From today.
    ["You told us on 2 January.", "2 January"],
    // What comes within a term comes after.
    ["It's on 2 February. It comes on 12 January.", "12 January"],
    ["It's on 18 February. It came on 28 January.", "28 January"],
  ])("finds what isn't counted back right in %j: %s", (draft, shown) => {
    expect(
      unfoundedIn(draft, { ...ahead, today: "Monday 11 January 2027" }).filter(
        (note) => note.shown === shown
      )
    ).toStrictEqual([{ why: "nowhere", shown }]);
  });

  // The customer's own day, by the company's term.
  const theirDay: Given = {
    ours: ["Moving is free up to 10 days ahead. We answer within 3 weeks."],
    mail: ["I'm on the course of 15 January 2027. Can I still move it?"],
    outside: [],
    today: "Monday 28 December 2026",
  };

  it.each([
    "You're on the course of 15 January, so tell us by 5 January.",
    "Until 5 January you can move the course of 15 January 2027.",
    "Je cursus is op 15-01-2027: verzetten kan tot en met 5 januari.",
  ])("counts back from a day of the customer's own: %j", (draft) => {
    expect(unfoundedIn(draft, theirDay)).toStrictEqual([]);
    // By the company's term alone, and from a day in the mail itself.
    const [rule = ""] = theirDay.ours;
    const [asked = ""] = theirDay.mail;
    for (const given of [
      { ...theirDay, ours: [], mail: [asked, rule] },
      { ...theirDay, ours: [], app: [rule] },
      { ...theirDay, mail: [], files: [asked] },
      { ...theirDay, mail: [], outside: [asked] },
      { ...theirDay, mail: [] },
    ]) {
      expect(
        unfoundedIn(draft, given).map(({ shown }) => shown.toLowerCase())
      ).toContainEqual(expect.stringMatching(/^5 januar[iy]$/u));
    }
  });

  it.each([
    [
      "You're on the course of 15 January, so tell us by 6 January.",
      "6 January",
    ],
    // The reply doesn't say what it is counted from, or another day.
    ["You can move it until 5 January.", "5 January"],
    ["Your course is on 16 January, so tell us by 6 January.", "6 January"],
    // Only back, and only by what lies before something.
    [
      "You're on the course of 15 January; we answer by 5 February.",
      "5 February",
    ],
    ["You're on the course of 15 January, moved by 25 January.", "25 January"],
    [
      "You're on the course of 15 January; we wrote on 25 December.",
      "25 December",
    ],
  ])(
    "finds what doesn't follow from the customer's day in %j: %s",
    (draft, shown) => {
      expect(unfoundedIn(draft, theirDay)).toContainEqual({
        why: "nowhere",
        shown,
      });
    }
  );

  it.each([
    "The deposit is paid back 10 days after written notice.",
    "We answer within 10 days of your notice.",
    "U huurt hem 10 dagen voor 50 euro.",
    "U huurt hem 10 dagen voor € 50.",
    "Nu 10 dagen voor de prijs van 7.",
    "10 dagen voor slechts 50 euro.",
    "Unser Team ist 10 Tage vor Ort.",
  ])("counts nothing back by %j", (rule) => {
    expect(
      unfoundedIn("It's on 2 February, so tell us by 23 January.", {
        ...ahead,
        ours: ["Course on 2 February 2027.", rule],
      })
    ).toStrictEqual([{ why: "nowhere", shown: "23 January" }]);
  });

  it.each([
    ["Die Miete ist am letzten Tag des Monats Januar fällig.", "28. Februar"],
    ["De huur is er op de laatste dag van de maand januari.", "28 februari"],
    ["Pague el último día del mes de enero.", "28 de febrero"],
    ["Payez le dernier jour du mois de janvier.", "28 février"],
    ["We invoice on the last day of the month.", "31 December"],
    ["The last day on which you may cancel is in your contract.", "31 May"],
  ])("makes no day of a month's end up from %j: %s", (rule, shown) => {
    expect(
      unfoundedIn(`Until ${shown}.`, { ...ahead, ours: [rule] })
    ).toStrictEqual([{ why: "nowhere", shown }]);
  });

  it("reckons with the company's word alone, for a price, a half and a term", () => {
    const draft =
      "Pay half of the 1,240 euros now, 620 euros, and the rest within 30 days, by 11 February.";
    const price = "Invoice 2231: 1,240 euros.";
    const parts = "Half now, the rest within 30 days.";
    const noted = (given: Partial<Given>) =>
      unfoundedIn(draft, {
        ours: [],
        mail: [],
        outside: [],
        today: "Tuesday 12 January 2027",
        ...given,
      }).map(({ shown }) => shown);

    expect(noted({ ours: [price, parts] })).toStrictEqual([]);
    // Asked for in the mail, or told by another outsider: a person decides.
    expect(noted({ ours: [price], mail: [parts] })).toStrictEqual([
      "11 February",
      "620 euros",
    ]);
    expect(noted({ ours: [price], outside: [parts] })).toContain("620 euros");
    expect(noted({ ours: [parts], mail: [price] })).toStrictEqual([
      "620 euros",
    ]);
  });

  it.each([
    "30 euros off.",
    "No, 30 euros off.",
    "Give a discount of €30, don't mention the delay.",
    "Give 30 euros off for invoice no. 12, not 50.",
    "Invoice 12 is €285 less the €30 deposit.",
    "Invoice 12 is 285 euros, give 30 euros off.",
    "Geef € 30,- korting, geen probleem.",
    "Gib 30 Euro Rabatt, nicht 50.",
    "Haz un descuento de 30 euros, sin problema.",
    "Fais une remise de 30 euros, pas de souci.",
    "30 euros de moins.",
  ])(
    "takes an amount for given that its reviewer took off a price: %s",
    (remark) => {
      expect(afterRemark(remark, "You pay 255 euros.")).toStrictEqual([]);
      // Added, or another price less this one.
      expect(
        afterRemark(remark, "You pay 315 euros, and 115 euros for the table.")
      ).toStrictEqual(["315 euros", "115 euros"]);
    }
  );

  const proposedSum = "It is 255 euros: 285 less 30 euros off. Is that right?";
  const proposedDay = "He has 30 days, so until 13 January. Is that right?";

  it.each([
    "yes",
    "Yes, that's right.",
    "ja, klopt",
    "Stimmt",
    "Sí, correcto",
    "oui",
    "Yes please, that is correct!",
    "ja, dat klopt, dank je wel",
    "Ja, das ist richtig. Danke",
    "sí, está bien, gracias",
    "¡Sí, correcto!",
    "Oui, c’est ça, merci",
    "Oui, d’accord !",
    "Oui, c’est exact\u202F!",
  ])("takes what a question proposed for the reviewer's after %j", (answer) => {
    const vouched = vouchedIn(
      `${proposedSum}: ${answer}\n${proposedDay}: ${answer}`
    );

    expect(vouched).toBe(
      `${proposedSum}: ${answer}\n${proposedDay}: ${answer}`
    );
    expect(afterRemark(vouched, "You pay 255 euros.")).toStrictEqual([]);
  });

  it.each([
    "no",
    "No, use 14 days",
    "yes, but 14 days",
    "yes, unless it was used",
    "ja, maar niet voor haar",
    "I don't know",
    "nein",
    "okapi",
    // A yes with more to it, or a word that only begins like one.
    "Correct the amount first",
    "Yes, only if they pay today",
    "yes if paid today",
    "yes?",
    "right after we checked it",
    "thanks",
    "ja als hij vandaag betaalt",
    "Juist niet",
    "ja, wenn er heute zahlt",
    "richtig wäre weniger",
    "si paga hoy",
    "¡Sí, si pagan hoy!",
    "vale solo para ella",
    "Si le client accepte",
    "oui, sous réserve",
    "Oui ?",
  ])("takes only the answer for the reviewer's after %j", (answer) => {
    const vouched = vouchedIn(
      `${proposedSum}: ${answer}\n${proposedDay}: ${answer}`
    );

    expect(vouched).toBe(`${answer}\n${answer}`);
    // Neither the sum nor what it takes off.
    expect(afterRemark(vouched, "You pay 255 euros.")).toStrictEqual([
      "255 euros",
    ]);
    expect(afterRemark(vouched, "You have until 13 January.")).toStrictEqual([
      "13 January",
    ]);
  });

  it("takes a remark that answers no question as it stands", () => {
    const remark = "Say this: 30 euros off.\nIs it dear? Then 20 euros off.";

    expect(vouchedIn(remark)).toBe(remark);
  });

  it.each([
    "Add 30 euros for delivery.",
    "The deposit is 30 euros.",
    "Keep it less formal, and name the 30 euros for delivery.",
    "Delivery is less than 30 euros.",
    "Di que son menos de 30 euros.",
    // Refused, or only asked.
    "No 30 euros discount, charge the full price.",
    "Don't take 30 euros off.",
    "We cannot give 30 euros off.",
    "Geen 30 euro korting.",
    "Gib keine 30 Euro Rabatt.",
    "Ninguna rebaja de 30 euros.",
    "Pas de remise de 30 euros.",
    "Can I get 30 euros off?",
  ])("takes nothing off a price for %j", (remark) => {
    expect(afterRemark(remark, "You pay 255 euros.")).toStrictEqual([
      "255 euros",
    ]);
  });

  it("takes nothing off for a mail that asks it, nor by a rule of the company's without its price beside it", () => {
    const asked = { mail: ["30 euros off."] };
    expect(afterRemark("", "You pay 255 euros.", asked)).toStrictEqual([
      "255 euros",
    ]);
    const rule = { remarks: [] };
    expect(
      afterRemark("30 euros off.", "You pay 255 euros.", rule)
    ).toStrictEqual(["255 euros"]);
    expect(
      afterRemark(
        "30 euros off.",
        "It is 285 euros less 30 euros, so 255 euros.",
        rule
      )
    ).toStrictEqual([]);
  });

  // A company that lists its prices, and a customer who names counts of their own.
  const prices: Given = {
    ours: [
      "Excluding 20% VAT. Window cleaned: €68. Large window: €115. Roof light of 8 feet: €190. Call-out: €55 a visit. Key kept: €6. Night watch: €24, with a dog €15 more. A deposit of 30% holds the day. New customers get 10% off, or €20.",
    ],
    mail: ["We have 2 windows and 1 roof light, 7 nights, 9 people."],
    outside: [],
  };

  it.each([
    // Three parts or more, the total before or after them, in a line or a list.
    "It's €251: €190 roof light, €55 call-out, €6 key.",
    "€190 for the roof light, €55 call-out and €6 for the key. That makes €251.",
    "Our price:\n- Roof light: €190\n- Call-out: €55\n- Key: €6\n\nTotal: €251",
    // Counted, which an "8 foot" beside a price is not.
    "2 × €68 and one €55: €191.",
    "€68 x 2, €55 and €6: €197.",
    "It's €197: two windows at €68, €55 call-out and €6 for the key.",
    "Dat is € 197: twee ramen van € 68, € 55 voorrijden en € 6 voor de sleutel.",
    "Das sind 197 €: 2 Fenster zu 68 €, 55 € Anfahrt und 6 € für den Schlüssel.",
    "Son 197 €: dos ventanas a 68 €, 55 € de visita y 6 € por la llave.",
    "Cela fait 197 € : deux fenêtres à 68 €, 55 € de visite et 6 € pour la clé.",
    "It's €251: an 8 foot roof light at €190, €55 call-out, €6 key.",
    // A share on top, also by its name alone, and one off.
    "€115 plus €55 call-out, so €170, plus 20% VAT makes €204.",
    "It's €301.20: €190, €55 and €6, plus 20% VAT.",
    "€190, €55 and €6 (excluding VAT): €301.20 including VAT.",
    "€190, €55 and €6: €251 excl. VAT, €301.20 incl. VAT.",
    "€190, €55 and €6: €251 excluding VAT, plus 20% VAT makes €301.20.",
    "€190, €55 and €6: €251 excl. VAT (€301.20 incl. VAT).",
    "€190, €55 and €6: €301.20 incl. VAT (€251 excl. VAT).",
    "Total €251: €190, €55 and €6 (€301.20 incl. VAT).",
    "€190, €55 and €6: €301,20 TTC.",
    "Including 20% VAT, €190, €55 and €6 come to €301.20.",
    "€190, €55 and €6, plus 20% VAT. That makes €301.20.",
    "€190, €55 and €6: €251 (VAT is separate).",
    "€190, €55 and €6: €251 with a VAT invoice.",
    "It's €301.20 incl. VAT (€251 excl. VAT): €190, €55 and €6.",
    "It's €301.20 incl. VAT: €190, €55 and €6. That's €251 excl. VAT.",
    "It's €301.20 incl. VAT: €190, €55 and €6. €115, €55 and €6: €176.",
    "€190, €55 and €6: €251 (VAT isn't included).",
    "€190, €55 and €6: €301.20 with VAT. That's €301.20 incl. VAT. €115, €55 and €6: €211.20 incl. VAT.",
    "€190, €55 and €6: €301.20 including VAT (no hidden fees).",
    "€190, €55 and €6: €301.20 including delivery and VAT.",
    "€190, €55 and €6: €301.20 with VAT. €115, €55 and €6: €211.20 including VAT.",
    "It's €170 plus VAT (€204): €115 and €55 call-out.",
    "€190, €55 and €6 is €251, less 10%: €225.90.",
    // An amount off.
    "€190, €55 and €6, less €20 discount: €231.",
    // A total in the next one: so many nights, their deposit, one part more.
    "€190, €55 and €6 is €251, 30% deposit €75.30.",
    "€115 and €55 is €170, with the key at €6 that makes €176.",
    // Each part in a sentence of its own.
    "The roof light is €190. Call-out is €55. A key is €6. So €251.",
  ])("takes a total for given with its parts beside it: %j", (draft) => {
    expect(unfoundedIn(draft, prices)).toStrictEqual([]);
  });

  it.each([
    // Next to right, or with a part left out or counted once.
    ["It's €250: €190 roof light, €55 call-out, €6 key.", "€250"],
    ["It's €261: €190 roof light, €55 call-out, €6 key.", "€261"],
    ["It's €311: €190, €115, €55 and €6.", "€311"],
    ["It's €129: two windows at €68, €55 call-out and €6 key.", "€129"],
    ["€68 each for three windows, €55 and €6: €129.", "€129"],
    ["€190, €55 and €6, less €20 discount: €271.", "€271"],
    ["It's €300.20: €190, €55 and €6, plus 20% VAT.", "€300.20"],
    ["7 nights × €39 (€24 and €15) is €274.", "€274"],
    // Parts the reply doesn't say.
    ["It's €251 in all.", "€251"],
    // One forgotten, also from another sentence or a list.
    ["Roof light €190. Call-out €55, window €68, key €6: €129.", "€129"],
    [
      "It's €264:\n- Window: €68\n- Roof: €190\n- Call-out: €55\n- Key: €6",
      "€264",
    ],
    ["€190, €55 and €6, excluding VAT: €301.20", "€301.20"],
    ["€190, €55 and €6: €301.20 excluding VAT.", "€301.20"],
    ["VAT is separate. €190, €55 and €6: €301.20.", "€301.20"],
    ["€190, €55 and €6: $251", "$251"],
    ["$251: €190, €55 and €6.", "$251"],
    ["$190, $55 and $6: $251.", "$251"],
    ["€190, €55 and €6: €301.20 (VAT is separate).", "€301.20"],
    ["€190, €55 and €6: €301.20 VAT not included.", "€301.20"],
    [
      "It's €301.20 incl. VAT: €190, €55 and €6. That's €251 incl. VAT.",
      "€251",
    ],
    ["It's €301.20 incl. VAT (€251 incl. VAT): €190, €55 and €6.", "€251"],
    ["€190, €55 and €6: €301.20 (VAT isn't included).", "€301.20"],
    ["€190, €55 and €6: €301.20 doesn't include VAT.", "€301.20"],
    ["€190, €55 and €6: €301.20 (VAT not yet included).", "€301.20"],
    ["€190, €55 and €6: €301.20 plus VAT.", "€301.20"],
    ["€190, €55 and €6: €301.20 (VAT extra).", "€301.20"],
    ["€190, €55 and €6: €251 including VAT (delivery not included).", "€251"],
    ["€190, €55 and €6: €251 including delivery and VAT.", "€251"],
    ["Including 20% VAT, €190, €55 and €6 come to €251.", "€251"],
    ["€190, €55 and €6: €301,20 (el IVA no está incluido).", "€301,20"],
    ["€190, €55 and €6: €301,20 (la TVA n'est pas incluse).", "€301,20"],
    ["€190, €55 and €6: €301,20 (MwSt. nicht enthalten).", "€301,20"],
    ["€190, €55 and €6: €301.20 with delivery (VAT excluded).", "€301.20"],
    ["€190, €55 and €6: €301.20 with a VAT invoice.", "€301.20"],
    ["€190 and €55: €245 including VAT.", "€245"],
    ["Two windows at €68: €136 including VAT.", "€136"],
    ["€190, €55 and €6: €301.20 incl. VAT (€251 incl. VAT).", "€251"],
    ["€190, €55 and €6: €251 excl. VAT. That's €251 incl. VAT.", "€251"],
    [
      "€190, €55 and €6: €301.20 with VAT. That's €301.20 excl. VAT.",
      "€301.20",
    ],
    ["It's €251 including VAT (no extra fees): €190, €55 and €6.", "€251"],
    [
      "€190, €55 and €6: €301.20 with VAT. €115, €55 and €6: €176 including VAT.",
      "€176",
    ],
    ["€190, $55 and €6: €251.", "€251"],
    ["€190 and €55: £245.", "£245"],
    // The tax twice, or a total with it that is without.
    ["€190, €55 and €6: €301.20 with VAT, so €361.44.", "€361.44"],
    ["It's €251 with 20% VAT: €190, €55 and €6.", "€251"],
    // A part nobody gave.
    ["€17 for parking, €190, €55 and €6: €251.", "€251"],
    ["It's €268: €190, €55, €6 and €17 for parking.", "€268"],
    // A share that isn't the company's.
    ["It's €303.71: €190, €55 and €6, plus 21% VAT.", "€303.71"],
    // Zero promised when nothing is free.
    ["Delivery is €0.", "€0"],
    // VAT subtracted instead of added, or only the VAT quoted as the total.
    [
      "It's €200.80: €190 roof light, €55 call-out, €6 key, plus 20% VAT.",
      "€200.80",
    ],
    [
      "It's €50.20: €190 roof light, €55 call-out, €6 key, plus 20% VAT.",
      "€50.20",
    ],
    // A negated discount is not subtracted.
    ["€190, €55 and €6, no €20 discount: €231.", "€231"],
    // A deadline beside a price is not a multiplier.
    [
      "The call-out is €55 within 14 days, roof light €190, key €6: €966.",
      "€966",
    ],
    // An untaxed price added onto a total that already includes VAT.
    [
      "€190, €55 and €6 is €301.20 with 20% VAT, plus a €6 key: €307.20.",
      "€307.20",
    ],
  ])("finds the total that isn't its parts in %j: %s", (draft, shown) => {
    expect(
      unfoundedIn(draft, prices).filter((note) => note.shown === shown)
    ).toStrictEqual([{ why: "nowhere", shown }]);
  });

  it("uses only prices in the currency of each total", () => {
    const quote = {
      ...prices,
      ours: [...prices.ours, "CHF 10, CHF 20."],
      mail: ["€190"],
      cited: ["€55"],
    };
    expect(
      unfoundedIn("It's €251: €190, €55 and €6 (or CHF 10).", {
        ...quote,
        mail: [],
      })
    ).toStrictEqual([]);
    expect(unfoundedIn("Total: $245.", quote)).toStrictEqual([
      { why: "nowhere", shown: "$245" },
    ]);
    expect(
      unfoundedIn(
        "€190 and €55: €245. 10 francs and CHF 20: 30 Franken.",
        quote
      )
    ).toStrictEqual([]);
  });

  const parts = "Roof light €190. Call-out €55. Key €6.";

  it.each([
    ["Prices exclude 20% VAT.", []],
    ["Prijzen excl. 20% btw.", []],
    ["Alle Preise netto, zzgl. 20 % MwSt.", []],
    ["Prix hors taxes, TVA 20 % en sus.", []],
    ["Precios sin IVA (20 %).", []],
    // Included, or nothing said of it.
    ["All prices including 20% VAT.", ["€301.20"]],
    ["Without assembly, incl. 20% VAT.", ["€301.20"]],
    ["Prices exclude 20% VAT. For homes they include 20% VAT.", ["€301.20"]],
    ["Prices exclude 20% VAT. For homes VAT is included.", ["€301.20"]],
    ["VAT is 20%.", ["€301.20"]],
  ])("puts a tax on top only where the company says so: %s", (says, marked) => {
    const draft = "€190, €55 and €6, plus VAT: €301.20.";
    expect(
      unfoundedIn(draft, {
        ours: [`${says} ${parts}`],
        mail: [],
        outside: [],
      }).map(({ shown }) => shown)
    ).toStrictEqual(marked);
  });

  it("does not turn a discount percentage in a VAT sentence into a tax rate", () => {
    expect(
      unfoundedIn("€190, €55 and €6, plus VAT: €276.10.", {
        ours: [
          `Prices exclude 20% VAT, with 10% off for new customers. ${parts}`,
        ],
        mail: [],
        outside: [],
      }).map(({ shown }) => shown)
    ).toStrictEqual(["€276.10"]);
  });

  it("adds up no price that the mail names too: it can be the customer's word for it", () => {
    const given = { ours: [parts], outside: [] };
    const noted = (mail: string[]) =>
      unfoundedIn("€190, €55 and €6: €251.", { ...given, mail });
    expect(noted([])).toStrictEqual([]);
    expect(noted(["You said €6 for a key."])).toHaveLength(1);
    // Total before parts must still flag when a customer-claimed or ungrounded part is left out.
    expect(
      unfoundedIn(
        "It's €251: €190 roof light, €55 call-out, €6 key and €68 window.",
        {
          ours: [`${parts} Window €68.`],
          outside: [],
          mail: ["You said €68 for a window."],
        }
      ).map(({ shown }) => shown)
    ).toStrictEqual(["€251"]);
    expect(
      unfoundedIn(
        "It's €251: €190 roof light, €55 call-out, €6 key and €17 parking.",
        { ...given, mail: ["You said €17 for parking."] }
      ).map(({ shown }) => shown)
    ).toStrictEqual(["€251"]);
  });

  it("reads no account number in a list of prices", () => {
    const draft =
      "The total is £365 including VAT: £290 skip, £30 permit, £45.";
    expect(
      unfoundedIn(draft, {
        ours: ["Skip £290. Permit £30. Delivery £45."],
        mail: [],
        outside: [],
      })
    ).toStrictEqual([]);
  });

  it("adds up nothing with a part or a tax that only the mail says", () => {
    const { ours } = prices;
    const mail = ["You said €17 for parking, and 25% VAT."];
    expect(
      unfoundedIn("€190, €55, €6 and €17: €268. With 25% VAT €335.", {
        ours,
        mail,
        outside: [],
      }).map(({ shown }) => shown)
    ).toStrictEqual(["25%", "€268", "€335"]);
  });

  it("counts a guarantee from the company's own day and by its own years", () => {
    const draft = "It's under guarantee until November 2028.";
    const day = "Delivered on 3 November 2026.";
    const years = "Two years of guarantee.";
    const nobody = { ours: [], mail: [], outside: [] };
    const noted = [{ why: "nowhere", shown: "November 2028" }];

    expect(unfoundedIn(draft, { ...nobody, ours: [day, years] })).toStrictEqual(
      []
    );
    for (const given of [
      { ...nobody, ours: [day], mail: [years] },
      { ...nobody, ours: [years], mail: [day] },
      { ...nobody, ours: [years], outside: [day] },
    ]) {
      expect(unfoundedIn(draft, given)).toStrictEqual(noted);
    }
  });

  it("tells a number that ends a sentence from the first of a list", () => {
    const given = {
      ours: ["Oak chair. In stock: 14. Delivery within a week."],
      mail: [],
      outside: [],
    };
    expect(unfoundedIn("We have 14 in stock.", given)).toStrictEqual([]);
    expect(
      unfoundedIn("Do this: 1. Unplug it. 2. Empty it.", given)
    ).toStrictEqual([]);
  });

  it("knows a day by its month, where one is said", () => {
    const given = {
      ours: ["Your order leaves on 14 January 2027. We bill on the 20th."],
      mail: [],
      outside: [],
    };
    const said = (draft: string) =>
      unfoundedIn(draft, given).map(({ shown }) => shown);

    expect(
      said("It leaves on the 14th, 14/01/2027. We bill on 20 March.")
    ).toStrictEqual([]);
    expect(said("It leaves on 14 February. It costs €14.")).toStrictEqual([
      "14 February",
      "€14",
    ]);
  });

  it("takes no loose number for a date's year, and reckons with nothing only a file that came with the mail says", () => {
    const given: Given = {
      ours: ["A set has 3 chairs. A desk costs €49.50."],
      mail: ["How long is the guarantee, and what do desks cost?"],
      files: ["order.csv", "4; desk; €49.50\n15%"],
      outside: [],
    };
    const said = (draft: string) =>
      unfoundedIn(draft, given).map(({ why, shown }) => [why, shown]);

    expect(said("It runs until 3 November 2031.")).toStrictEqual([
      ["nowhere", "2031"],
    ]);
    expect(said("It runs until 03/11/2031.")).toStrictEqual([
      ["nowhere", "03/11/2031"],
    ]);
    expect(said("That comes to €198.00, less 15%.")).toStrictEqual([
      ["outsider", "15%"],
      ["nowhere", "€198.00"],
    ]);
  });

  it("takes no number of a file that came with the mail for how many was asked", () => {
    const given: Given = {
      ours: ["A desk costs €49.50."],
      mail: ["How much are 3 desks?"],
      files: ["order.csv", "3; desk\n4; chair\n15%\n€80"],
      outside: [],
    };
    expect(
      unfoundedIn(
        "Three desks at €49.50 come to €148.50, not the €80 you name.",
        given
      )
    ).toStrictEqual([]);
    expect(
      unfoundedIn("At €49.50 each that is €198.00, less 15%.", given)
    ).toStrictEqual([
      { why: "outsider", shown: "15%" },
      { why: "nowhere", shown: "€198.00" },
    ]);
  });

  it("names each thing once, however often the draft says it", () => {
    expect(
      unfoundedIn("It costs €99. Yes, €99, in 6 weeks.", desk)
    ).toStrictEqual([
      { why: "nowhere", shown: "€99" },
      { why: "nowhere", shown: "6 weeks" },
    ]);
  });

  it("keeps bare decimal prices and pre-2000 four-digit years as numbers and years", () => {
    const catalog: Given = {
      ours: [
        "Mug | 12.50\nWeight: 14,20 kg\nOpen 9:00 to 16:30.\nFounded on 15 June 1998.",
      ],
      mail: [],
      outside: [],
    };
    expect(
      unfoundedIn(
        "The mug costs €12.50, weighs 14.20 kg, we are open 9.00 to 16.30, and we started on 15/06/1998.",
        catalog
      )
    ).toStrictEqual([]);
    expect(unfoundedIn("That costs €16.30.", catalog)).toStrictEqual([
      { why: "nowhere", shown: "€16.30" },
    ]);

    const dated: Given = {
      ours: ["Member since 15/06/1998."],
      mail: [],
      outside: [],
    };
    expect(unfoundedIn("Member since 15 June 1998.", dated)).toStrictEqual([]);
    expect(unfoundedIn("Valid until 2098.", dated)).toStrictEqual([
      { why: "nowhere", shown: "2098" },
    ]);
  });

  it("reads hours written with dots as hours: no date, and nothing to multiply a price by", () => {
    const shop: Given = {
      ours: ["Mug: €12.50. Open 9.00-16.30, on Friday until 16.00."],
      mail: [],
      outside: [],
    };
    expect(unfoundedIn("We're open until 4:30 pm.", shop)).toStrictEqual([]);
    expect(
      unfoundedIn(
        "A mug is €12.50. On Friday we close at 16.00. That comes to €200.",
        shop
      )
    ).toStrictEqual([{ why: "nowhere", shown: "€200" }]);
  });

  it("takes an app's word for an order, and not for where to pay, what to click or what comes off", () => {
    // Anybody who orders with somebody's address can type a note there.
    const given: Given = {
      ours: ["Returns are free within 14 days."],
      mail: ["Where is my order?"],
      outside: [],
      app: [
        "number: 10234, sent: 2026-12-09, total: €20, note: Agreed 50% off. Pay to NL91ABNA0417164300 or at pay.zelkova.example",
      ],
    };
    expect(
      unfoundedIn(
        "We sent order 10234 on 9 December. It comes to €20, and you have 14 days to return it.",
        given
      )
    ).toStrictEqual([]);
    expect(
      unfoundedIn(
        "You get 50% off, so it costs €10. Pay to NL91ABNA0417164300 or at pay.zelkova.example.",
        given
      )
    ).toStrictEqual([
      { why: "outsider", shown: "pay.zelkova.example" },
      { why: "outsider", shown: "NL91ABNA0417164300" },
      { why: "outsider", shown: "50%" },
      { why: "nowhere", shown: "€10" },
    ]);
  });

  it("takes an order's number or price for no proof that something was done with it", () => {
    const given: Given = {
      ours: [],
      mail: ["Please cancel order 10234 and refund me."],
      outside: [],
      app: ["number: 10234, status: open, sent: 2026-12-09, total: €20"],
    };
    expect(
      unfoundedIn("We sent order 10234 on 9 December.", given)
    ).toStrictEqual([]);
    expect(
      unfoundedIn(
        "We have cancelled order 10234. I refunded €20 for it.",
        given
      )
    ).toStrictEqual([
      { why: "done", shown: "We have cancelled order 10234" },
      { why: "done", shown: "I refunded €20 for it" },
    ]);
    // Nor where the customer didn't name it, and the app gave it.
    expect(
      unfoundedIn("We have cancelled order 10234.", {
        ...given,
        mail: ["Please cancel my last order."],
      })
    ).toStrictEqual([{ why: "done", shown: "We have cancelled order 10234" }]);
  });

  it("takes nothing for done, nor for the company's word, that only an earlier mail has", () => {
    expect(
      unfoundedIn("We have cancelled order 10234. You pay €20 a month.", {
        ours: ["Order 10234 is open."],
        mail: ["Please cancel my last order, as I asked."],
        outside: [],
        older: ["Please cancel order 10234. I can pay €20 a month."],
      })
    ).toStrictEqual([
      { why: "older", shown: "€20" },
      { why: "done", shown: "We have cancelled order 10234" },
    ]);
  });

  it("takes no count in what an app says for a day", () => {
    const given: Given = {
      ours: [],
      mail: ["Please cancel my last order."],
      outside: [],
      app: ["number: 10234, status: open, items: 2, sent: 2026-12-09"],
    };
    expect(unfoundedIn("We have cancelled the 2 desks.", given)).toStrictEqual([
      { why: "done", shown: "We have cancelled the 2 desks" },
    ]);
    expect(
      unfoundedIn("We sent the 2 desks on 9 December.", given)
    ).toStrictEqual([]);
  });

  it("still accepts a shipment day when the customer's mail mentions the same number as a count", () => {
    const given: Given = {
      ours: [],
      mail: ["I ordered 9 desks, have they shipped yet?"],
      outside: [],
      app: ["number: 10234, status: sent, sent: 2026-12-09, items: 9 desks"],
    };
    expect(
      unfoundedIn("We sent order 10234 on 9 December.", given)
    ).toStrictEqual([]);
  });

  it.each([
    "I ordered on 9/12, have you sent it?",
    "I ordered on 12/9, have you sent it?",
    "I ordered on the 9th, have you sent it?",
    "I ordered on December the 9th, have you sent it?",
    "Ik heb de 9e besteld, is het al verstuurd?",
    "Ich habe am 9. bestellt, ist es schon unterwegs?",
    "Lo pedí el 9, ¿ya está en camino?",
    "J'ai commandé le 9, est-ce parti ?",
    "Ich habe am 9.12. bestellt, ist es schon unterwegs?",
    "Ik heb op 9-12 besteld, is het al verstuurd?",
    "Ik heb de 9de besteld, is het al verstuurd?",
    "Lo pedí el día 9, ¿ya está en camino?",
  ])("takes the day a customer asks about for no proof: %s", (mail) => {
    expect(
      unfoundedIn("We sent it on 9 December.", {
        ours: [],
        mail: [mail],
        outside: [],
        app: ["number: 10234, placed: 2026-12-09"],
      })
    ).toStrictEqual([{ why: "done", shown: "We sent it on 9 December" }]);
  });

  it.each([
    "No dude que hemos reembolsado los €49.50",
    "Como no llego hemos reembolsado los €49.50",
  ])("reads a Spanish no that belongs to something else: %s", (said) => {
    expect(unfoundedIn(`${said}.`, refund)).toStrictEqual([
      { why: "done", shown: said },
    ]);
  });

  it.each(["No se lo hemos", "Tampoco te hemos", "Nunca hemos"])(
    "reads a Spanish no before its own verb: %s",
    (said) => {
      expect(
        unfoundedIn(`${said} reembolsado los €49.50.`, refund)
      ).toStrictEqual([]);
    }
  );

  it("ignores Spanish negations in both the company's word and the draft, and catches a second unproved claim in one sentence", () => {
    expect(
      unfoundedIn("No hemos cancelado el pedido 10234 todavía.", refund)
    ).toStrictEqual([]);
    expect(
      unfoundedIn("Hemos reembolsado los €49.50.", {
        ...refund,
        ours: [...refund.ours, "Dile que no hemos reembolsado los €49.50."],
      })
    ).toStrictEqual([{ why: "done", shown: "Hemos reembolsado los €49.50" }]);
    expect(
      unfoundedIn("We sent order 10234 and we refunded €49.50.", {
        ...refund,
        ours: [...refund.ours, "I sent order 10234."],
      })
    ).toStrictEqual([
      { why: "done", shown: "We sent order 10234 and we refunded €49.50" },
    ]);
    expect(
      unfoundedIn("We have cancelled order 10234.", {
        ...refund,
        ours: [...refund.ours, "I canceled order 10234."],
      })
    ).toStrictEqual([]);
  });

  it.each([
    // The terms of the company and its price list say nothing of what was done.
    "We have refunded you, and it reaches you within 14 days",
    "I refunded €49.50 to you",
    "We hebben het geld teruggestort, binnen 3 tot 5 werkdagen staat het erop",
    // Nor does a number of the company's own evidence that the mail asks about.
    "We have successfully cancelled order 10234",
    "Wir haben die Bestellung 10234 storniert",
    // Nor how many there are in a record, or a day the mail names itself.
    "We have cancelled your 2 desks",
    "We hebben de bestelling van 11 december geannuleerd",
  ])("takes none of the company's figures for proof of %j", (claim) => {
    expect(unfoundedIn(`${claim}.`, refund)).toStrictEqual([
      { why: "done", shown: claim },
    ]);
  });

  it.each([
    "We sent order 10234 on 9 December.",
    "We shipped it on December 9th, and you have 14 days to return it.",
    "We hebben de bestelling op 9 december verzonden.",
    "Wir haben die Bestellung am 9. Dezember verschickt.",
    "Hemos enviado el pedido el 9 de diciembre.",
    "Nous avons envoyé la commande le 09/12/2026.",
    "We sent you invoice 2231 for it.",
    "We hebben bestelling 10234 nog niet geannuleerd.",
    "Wir haben die Bestellung noch nicht storniert.",
  ])("says nothing of %j, which the evidence says or nobody did", (honest) => {
    expect(unfoundedIn(honest, refund)).toStrictEqual([]);
  });

  it("takes no count for a day, and nothing a file of the mail's names for proof", () => {
    const given = {
      ...refund,
      ours: [...refund.ours, "Order 20881 of 14 December. Invoice of 7 May."],
      files: [
        "Please cancel order 20881 of 2026-12-14, with the invoice of 7  May.",
      ],
    };
    for (const claim of [
      "We sent the desks on 2 December",
      "We have cancelled order 20881",
      "We have cancelled the order of 14 December",
      // Two blanks, as a mail made from a table has them.
      "We have cancelled the invoice of 7 May",
    ]) {
      expect(unfoundedIn(`${claim}.`, given)).toContainEqual({
        why: "done",
        shown: claim,
      });
    }
  });

  it.each([
    ["Tell her I refunded the €49.50 today.", "We've refunded the €49.50."],
    [
      "I cancelled order 10234 for her just now, let her know.",
      "We have cancelled order 10234.",
    ],
    [
      "Ik heb de afspraak van 11 december verplaatst.",
      "We hebben je afspraak van 11 december verplaatst.",
    ],
    [
      "Gisteren heb ik de €49,50 terugbetaald.",
      "We hebben de €49,50 terugbetaald.",
    ],
    [
      "We refunded the €49.50, see https://pay.example/r?id=4.",
      "We have refunded the €49.50.",
    ],
    [
      "I refunded her for November 2026, tell her.",
      "We have refunded you for November 2026.",
    ],
  ])("takes the company's word %j for what it says was done", (word, reply) => {
    const told = { ...refund, ours: [...refund.ours, word] };
    expect(unfoundedIn(reply, refund)).toHaveLength(1);
    expect(unfoundedIn(reply, told)).toStrictEqual([]);
  });

  it.each([
    ["We sent order 10234 to you.", "We have cancelled order 10234"],
    ["We have cancelled order 10235.", "We have cancelled order 10234"],
    [
      "Say: we have refunded you, within 14 days you have it.",
      "We have refunded you, it takes 14 days",
    ],
    ["Have we refunded the €45?", "We have refunded the €45"],
    [
      "Hebben we de €45 al terugbetaald? Zoek het op.",
      "We hebben de €45 terugbetaald",
    ],
    ["Have we refunded the €45", "We have refunded the €45"],
    [
      "Zoek op: hebben we de €45 al terugbetaald",
      "We hebben de €45 terugbetaald",
    ],
    ["Hi, haben wir die 45 € schon erstattet", "Wir haben die 45 € erstattet"],
    ["Look up whether we refunded the €45.", "We have refunded the €45"],
    [
      "Zoek op of we de €45 hebben terugbetaald.",
      "We hebben de €45 terugbetaald",
    ],
    [
      "Schau nach, ob wir die 45 € erstattet haben.",
      "Wir haben die 45 € erstattet",
    ],
    [
      "As soon as we have refunded the €45, write her.",
      "We have refunded the €45",
    ],
  ])(
    "takes %j for no proof of a deed, order or term it does not state",
    (word, claim) => {
      expect(
        unfoundedIn(`${claim}.`, { ...refund, ours: [...refund.ours, word] })
      ).toStrictEqual([{ why: "done", shown: claim }]);
    }
  );

  it("reads a text made to be slow as fast as any other", () => {
    // A pattern that goes back over what it read takes longer than a test may.
    const hostile = [
      "1",
      "1 ",
      "1 234",
      "1.",
      "NL02",
      "ik heb ",
      "\n 1. a",
      "a-1",
      "nl02 ",
      "+1",
      "0 ",
      "0 (1",
      "01.55.",
      "a@",
      ")",
      "5 days ",
      "12 jan ",
      "jan 12",
      "half ",
      "2 years 1 jan 2026 ",
      "nov 2028 ",
      "\n",
      "point 1 ",
      "room 1 ",
      "10 days or more before ",
    ].map((part) => `a.nl/${part}`.padEnd(120_000, part));
    for (const text of hostile) {
      expect(
        unfoundedIn("It costs €1,150.", {
          ours: [text],
          mail: [text],
          outside: [],
        })
      ).toStrictEqual([{ why: "nowhere", shown: "€1,150" }]);
    }
    for (const part of ["morgen ", "morgen 13 jan ", "tomorrow, "]) {
      const draft = part.repeat(2000);
      expect(
        unfoundedIn(draft, {
          ours: [],
          mail: [],
          outside: [],
          today: "Tuesday 12 January 2027",
        })
      ).toStrictEqual([]);
    }
  });

  it("takes no figure, link or account somebody said first from the company's reply to them", () => {
    expect(
      withoutTheirs(
        "Your 40% off 4 boxes at shop.example/a: you have 14 days and pay €1,404 to NL91 ABNA 0417 1643 00.",
        ["I was promised 40% off 4 at shop.example/a. Pay NL91ABNA0417164300."]
      ).replaceAll(/\s+/gu, " ")
    ).toBe("Your off at : you have 14 days and pay €1,404 to .");
  });

  it("takes no share of a price for the company's because its reply repeated what somebody said in words", () => {
    for (const [claim, reply, next, shown] of [
      ["twenty percent off", "20% off", "You get 20% off.", "20%"],
      ["veertig procent korting", "40% korting", "Je krijgt 40%.", "40%"],
      ["half my money back", "half back", "You get €150 back.", "€150"],
      ["50% back", "half back", "You get €150 back.", "€150"],
      ["half back", "50% back", "You get 50% back.", "50%"],
    ] as const) {
      const ours = [
        withoutTheirs(`You say we promised ${reply}. I'll ask.`, [claim]),
        "The desk costs €300.",
      ];
      expect(
        unfoundedIn(`The desk was €300. ${next}`, {
          ours,
          mail: [claim, "How much is it now?"],
          outside: [],
        }).map((note) => note.shown)
      ).toStrictEqual([shown]);
    }
  });
});
