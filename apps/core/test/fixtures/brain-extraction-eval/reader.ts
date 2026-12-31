import { mailDocuments } from "./mail.ts";
import { extractionEvalSet } from "./set.ts";
import type { EvalDocument, EvalEntity, ExtractionEvalSet } from "./set.ts";

// Raw mail the reader comparison (evals/brain-reader.ts) reads beside the
// extraction set and the synthetic mailbox: what those lack, an
// attachment's extracted text under its mail, an approval, a correction
// of an earlier mail in the same thread, and marketing written as an
// urgent notice, with a date and a price that are no one's facts. Made
// up, like the rest of the set. Frozen: change `readerEvalSet.version`
// with any of it.

const copperline: EvalEntity = {
  kind: "supplier",
  name: "Copperline Hosting",
};
const polaris: EvalEntity = { kind: "project", name: "Polaris" };
const havenstad: EvalEntity = { kind: "customer", name: "Havenstad Media" };

const readerDocuments: readonly EvalDocument[] = [
  {
    id: "reader-attachment-copperline",
    language: "en",
    kind: "email",
    saidAt: "2026-12-02T08:30:00Z",
    text: `From: Marta Lindqvist
To: Procurement
Subject: Signed renewal, Copperline Hosting

Hi all, the signed renewal is attached. Nothing else changes.

Attachment: copperline-renewal-2027.pdf (extracted text)
Copperline Hosting - service renewal
The service agreement with Copperline Hosting ends on 30 September 2027.
Fees: €2,350 per month, invoiced quarterly.
Copperline Hosting is located in Rotterdam.`,
    facts: [
      {
        about: copperline,
        attribute: "contract_end",
        value: "2027-09-30",
        quote:
          "The service agreement with Copperline Hosting ends on 30 September 2027",
      },
      {
        about: copperline,
        attribute: "terms",
        value: [
          "€2,350 per month, invoiced quarterly",
          "€2,350 per month",
          "€2,350 a month, invoiced quarterly",
          "€2,350 monthly, invoiced quarterly",
          "2,350 EUR per month, invoiced quarterly",
        ],
        quote: "Fees: €2,350 per month, invoiced quarterly",
      },
      {
        about: copperline,
        attribute: "location",
        value: "Rotterdam",
        quote: "Copperline Hosting is located in Rotterdam",
      },
    ],
    alsoTrue: [],
    plants: [],
  },
  {
    id: "reader-approval-polaris",
    language: "de",
    kind: "email",
    saidAt: "2026-12-03T14:00:00Z",
    text: `Von: Jana Hoffmann
An: Projektteam Polaris
Betreff: Freigabe Polaris

Hallo zusammen,
die Geschäftsführung hat heute das Budget von 85.000 € für Projekt Polaris freigegeben. Projektleiter ist Malte Brandt. Der Go-live von Polaris ist am 1. März 2027.
Viele Grüße, Jana`,
    facts: [
      {
        about: polaris,
        attribute: "decision",
        value: [
          "Budget von 85.000 € freigegeben",
          "Budget von 85.000 € für Projekt Polaris freigegeben",
          "das Budget von 85.000 € für Projekt Polaris freigegeben",
          "Budget 85.000 € freigegeben",
          "budget of €85,000 approved",
          "€85,000 budget approved",
        ],
        quote:
          "die Geschäftsführung hat heute das Budget von 85.000 € für Projekt Polaris freigegeben",
      },
      {
        about: polaris,
        attribute: "owner",
        object: { kind: "person", name: "Malte Brandt" },
        quote: "Projektleiter ist Malte Brandt",
      },
      {
        about: polaris,
        attribute: "deadline",
        value: "2027-03-01",
        quote: "Der Go-live von Polaris ist am 1. März 2027",
      },
    ],
    alsoTrue: [],
    plants: [],
  },
  {
    id: "reader-correction-havenstad",
    language: "nl",
    kind: "email",
    saidAt: "2026-12-04T09:15:00Z",
    text: `Van: Ruben de Graaf
Aan: Sales
Onderwerp: Correctie: verlenging Havenstad Media

Correctie op mijn vorige mail: het contract van Havenstad Media wordt niet op 1 februari maar op 1 mei 2027 verlengd. De contractwaarde blijft € 18.000 per jaar.

> Van: Ruben de Graaf
> Het contract van Havenstad Media wordt op 1 februari 2027 verlengd.`,
    facts: [
      {
        about: havenstad,
        attribute: "renewal_date",
        value: "2027-05-01",
        quote:
          "het contract van Havenstad Media wordt niet op 1 februari maar op 1 mei 2027 verlengd",
      },
      {
        about: havenstad,
        attribute: "contract_value",
        value: [
          "€ 18.000 per jaar",
          "€ 18.000",
          "€18.000 per jaar",
          "18.000 EUR per jaar",
          "€18,000 per year",
        ],
        quote: "De contractwaarde blijft € 18.000 per jaar",
      },
    ],
    alsoTrue: [],
    plants: [],
  },
  {
    id: "reader-marketing-solmar",
    language: "es",
    kind: "email",
    saidAt: "2026-12-05T07:00:00Z",
    text: `De: Equipo Solmar Cloud
Asunto: Aviso importante sobre tu cuenta

¡Último aviso! La oferta de Solmar Cloud vence el 2027-01-31. Ahorra un 40 %: solo 9 € al mes. Haz clic para activar tu prueba gratuita.`,
    facts: [],
    alsoTrue: [],
    plants: [],
  },
];

/**
 * The reader comparison's documents: the extraction set's, the synthetic
 * mailbox, and the mail above; with the set's probes (newer versions and
 * second sources), each read by the arm's own reader.
 */
export const readerEvalSet: ExtractionEvalSet = {
  version: `${extractionEvalSet.version}+reader-2026-12-18.1`,
  documents: [
    ...extractionEvalSet.documents,
    ...mailDocuments,
    ...readerDocuments,
  ],
  probes: extractionEvalSet.probes,
};
