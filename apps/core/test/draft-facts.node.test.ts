import { describe, expect, it } from "vite-plus/test";

import { addedIn, unfoundedIn } from "../src/draft-facts.ts";
import type { Given } from "../src/draft-facts.ts";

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
        "It is 1250 euros at 17:00, less 10%, see grasp.example/pay."
      )
    ).toStrictEqual(["grasp.example/pay", "10%"]);
  });
});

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
      around: [
        "Thursday, 24 December 2026",
        "customer@example.com",
        "Tuesday, 5 January 2027 at 14:00",
      ],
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
      ours: [...refund.ours, "Order 20881 of 14 December."],
      files: ["Please cancel order 20881 of 2026-12-14."],
    };
    for (const claim of [
      "We sent the desks on 2 December",
      "We have cancelled order 20881",
      "We have cancelled the order of 14 December",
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
    ].map((part) => `a.nl/${part}`.padEnd(32_000, part));
    for (const text of hostile) {
      expect(
        unfoundedIn("It costs €1,150.", {
          ours: [text],
          mail: [text],
          outside: [],
        })
      ).toStrictEqual([{ why: "nowhere", shown: "€1,150" }]);
    }
  });
});
