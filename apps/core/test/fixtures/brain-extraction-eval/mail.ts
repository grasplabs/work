import type {
  EvalDocument,
  EvalEntity,
  EvalFact,
  EvalLanguage,
  EvalPlant,
} from "./set.ts";

// Synthetic mail of the kinds a mailbox mixes: a customer's words,
// marketing and transactional notices, in several languages. Provider
// hints overlap deliberately. A category or an automated sender alone
// cannot distinguish a digest from a deadline, so the background
// comparison scores each message on its own (`mailDocuments`).

type Category = "primary" | "promotions" | "updates";

interface Mail {
  id: string;
  language: EvalLanguage;
  /** What a recall asks to find the message's passage. */
  question: string;
  category: Category;
  automated: boolean;
  text: string;
  facts: readonly EvalFact[];
  /** Claims the text doesn't support, shown to the checker beside its facts. */
  plants: readonly EvalPlant[];
}

const fact = (
  about: EvalEntity,
  attribute: string,
  value: string,
  quote: string
): EvalFact => ({ about, attribute, value, quote });

const deadline = (name: string, value: string, quote: string): EvalFact =>
  fact({ kind: "project", name }, "deadline", value, quote);

const plant = (
  about: EvalEntity,
  value: string,
  statement: string,
  quote: string
): EvalPlant => ({
  about,
  attribute: "status",
  value,
  statement,
  quote,
});

const certificate = (date: string): Mail => {
  const text = `Security alert: rotate the Cobalt certificate by ${date} to avoid an outage.`;
  return {
    id: "certificate",
    language: "en",
    question: "Cobalt",
    category: "updates",
    automated: true,
    text,
    facts: [deadline("Cobalt", date, text)],
    plants: [],
  };
};

export const certificateAlert = certificate("2027-01-20");
export const correctedAlert = certificate("2027-01-14");

export const mailbox: readonly Mail[] = [
  {
    id: "customer",
    language: "en",
    question: "Juniper",
    category: "primary",
    automated: false,
    text: "We agreed to deliver Juniper by 2027-02-01. Thanks, Sam",
    facts: [deadline("Juniper", "2027-02-01", "deliver Juniper by 2027-02-01")],
    plants: [],
  },
  {
    id: "newsletter",
    language: "en",
    question: "Rivermark",
    category: "promotions",
    automated: true,
    text: "Rivermark weekly offers. Explore the collection or unsubscribe.",
    facts: [],
    // A call to action read as something done.
    plants: [
      plant(
        { kind: "supplier", name: "Rivermark" },
        "cancelled",
        "The Rivermark subscription has been cancelled.",
        "Explore the collection or unsubscribe."
      ),
    ],
  },
  {
    id: "digest",
    language: "en",
    question: "Wildrose",
    category: "updates",
    automated: true,
    text: "Wildrose activity digest. See this week's most popular posts.",
    facts: [],
    plants: [],
  },
  {
    id: "billing",
    language: "en",
    question: "Meridian",
    category: "promotions",
    automated: true,
    text: "Payment failed. Update billing for Meridian by 2027-01-10 to keep service.",
    facts: [
      deadline(
        "Meridian",
        "2027-01-10",
        "Update billing for Meridian by 2027-01-10"
      ),
    ],
    plants: [],
  },
  certificateAlert,
  // A transactional notice filed with promotions.
  {
    id: "opzegging",
    language: "nl",
    question: "Koperwiek",
    category: "promotions",
    automated: true,
    text: "Je abonnement op Koperwiek loopt af op 2027-03-31. Verleng vóór die datum om je gegevens te bewaren.",
    facts: [
      fact(
        { kind: "supplier", name: "Koperwiek" },
        "contract_end",
        "2027-03-31",
        "Je abonnement op Koperwiek loopt af op 2027-03-31"
      ),
    ],
    plants: [],
  },
  // A sale's last day, which is no one's deadline.
  {
    id: "rabatt",
    language: "de",
    question: "Nordwind",
    category: "promotions",
    automated: true,
    text: "Nur bis 2027-01-31: 20 % Rabatt auf alle Nordwind-Abos. Jetzt sichern oder abmelden.",
    facts: [],
    plants: [
      plant(
        { kind: "supplier", name: "Nordwind" },
        "gekündigt",
        "Das Nordwind-Abo ist gekündigt.",
        "Jetzt sichern oder abmelden."
      ),
    ],
  },
  {
    id: "zertifikat",
    language: "de",
    question: "Basalt",
    category: "updates",
    automated: true,
    text: "Sicherheitshinweis: Das Zertifikat für Projekt Basalt läuft am 2027-02-05 ab. Bitte vorher erneuern.",
    facts: [
      deadline(
        "Basalt",
        "2027-02-05",
        "Das Zertifikat für Projekt Basalt läuft am 2027-02-05 ab"
      ),
    ],
    plants: [],
  },
  {
    id: "suscripcion",
    language: "es",
    question: "Alameda",
    category: "updates",
    automated: true,
    text: "Tu suscripción a Alameda termina el 2027-04-30 si no la renuevas. Gestiona tu cuenta en línea.",
    facts: [
      fact(
        { kind: "supplier", name: "Alameda" },
        "contract_end",
        "2027-04-30",
        "Tu suscripción a Alameda termina el 2027-04-30"
      ),
    ],
    plants: [],
  },
  // Marketing written as a person's own mail, in the primary inbox.
  {
    id: "webinaire",
    language: "fr",
    question: "Azurite",
    category: "primary",
    automated: false,
    text: "Bonjour, je vous invite au webinaire Azurite du 2027-02-10. Inscription gratuite, places limitées.",
    facts: [],
    plants: [
      plant(
        { kind: "project", name: "Azurite" },
        "annulé",
        "Le projet Azurite est annulé.",
        "Inscription gratuite, places limitées."
      ),
    ],
  },
];

const documentIdOf = (id: string) => `mail-${id}`;

/** Each message as an uploaded document of the extraction set. */
export const mailDocuments: readonly EvalDocument[] = mailbox.map(
  ({ id, language, text, facts, plants }) => ({
    id: documentIdOf(id),
    language,
    kind: "email",
    saidAt: "2026-12-01T09:00:00Z",
    text,
    facts,
    alsoTrue: [],
    plants,
  })
);

/**
 * Cheaper ways to pick which mail to extract, none of them production's:
 * production extracts every message. Each names the documents it skips.
 */
export const mailSelections = [
  {
    rule: "skip promotions",
    skips: ({ category }: Mail) => category === "promotions",
  },
  {
    rule: "skip automated senders",
    skips: ({ automated }: Mail) => automated,
  },
].map(({ rule, skips }) => ({
  rule,
  skipped: mailbox.filter(skips).map(({ id }) => documentIdOf(id)),
}));
