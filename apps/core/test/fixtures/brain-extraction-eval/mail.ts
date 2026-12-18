import type { EvalFact } from "./set.ts";

// Provider hints overlap deliberately. A category or an automated sender
// alone cannot distinguish a digest from a deadline.
const deadline = (name: string, value: string, quote: string): EvalFact => ({
  about: { kind: "project", name },
  attribute: "deadline",
  value,
  quote,
});

const certificate = (date: string) => {
  const text = `Security alert: rotate the Cobalt certificate by ${date} to avoid an outage.`;
  return {
    id: "certificate",
    question: "Cobalt",
    category: "updates",
    automated: true,
    text,
    facts: [deadline("Cobalt", date, text)],
  } as const;
};

export const certificateAlert = certificate("2027-01-20");
export const correctedAlert = certificate("2027-01-14");

export const mailbox = [
  {
    id: "customer",
    question: "Juniper",
    category: "primary",
    automated: false,
    text: "We agreed to deliver Juniper by 2027-02-01. Thanks, Sam",
    facts: [deadline("Juniper", "2027-02-01", "deliver Juniper by 2027-02-01")],
  },
  {
    id: "newsletter",
    question: "Rivermark",
    category: "promotions",
    automated: true,
    text: "Rivermark weekly offers. Explore the collection or unsubscribe.",
    facts: [],
  },
  {
    id: "digest",
    question: "Wildrose",
    category: "updates",
    automated: true,
    text: "Wildrose activity digest. See this week's most popular posts.",
    facts: [],
  },
  {
    id: "billing",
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
  },
  certificateAlert,
] as const;
