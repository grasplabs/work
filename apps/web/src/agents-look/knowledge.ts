import type { Cite } from "./teammates.ts";

// What the made-up company of `/agents-look` knows: the facts in its Brain,
// and when its person is free.

/** A fact of the Brain, and the sentence it gives a reply. */
export interface Fact extends Omit<Cite, "kind"> {
  /** The words in an email that ask for it. */
  askedBy: readonly string[];
  about: string;
  reply: string;
}

const company = "Brain · Company";

export const facts: readonly Fact[] = [
  {
    id: "sla",
    says: "Enterprise SLA: 4h response",
    where: company,
    from: "Service agreement 2026, section 3",
    askedBy: [
      "sla",
      "response time",
      "how fast",
      "how quickly",
      "respond",
      "support",
    ],
    about: "the response time",
    reply:
      "On the Enterprise plan you get a first answer within 4 hours, day and night.",
    words: "a first answer within 4 hours",
  },
  {
    id: "discount",
    says: "Two-year term: 8% off",
    where: "Brain · Pricing",
    from: "Price book 2026, confirmed by Ruben",
    askedBy: ["discount", "price", "cheaper", "budget", "cost"],
    about: "the price",
    reply: "If you sign for two years, the price goes down by 8%.",
    words: "the price goes down by 8%",
  },
  {
    id: "rollout",
    says: "Rollout takes 3 weeks for up to 200 people",
    where: "Brain · Delivery",
    from: "Project plans of the last six rollouts",
    askedBy: [
      "rollout",
      "roll out",
      "go live",
      "onboarding",
      "implementation",
      "how long",
    ],
    about: "the rollout",
    reply: "For a team of your size the rollout takes three weeks.",
    words: "the rollout takes three weeks",
  },
  {
    id: "residency",
    says: "All customer data stays in the EU",
    where: company,
    from: "Data processing agreement, annex 2",
    askedBy: ["gdpr", "data", "privacy", "europe", " eu ", "hosted"],
    about: "where data is kept",
    reply: "All your data stays in the EU, and that is in the contract.",
    words: "All your data stays in the EU",
  },
  {
    id: "terms",
    says: "Payment term: 30 days, 14 more on request",
    where: "Brain · Finance",
    from: "Finance policy, confirmed by Ilse",
    askedBy: ["invoice", "payment", "pay", "paid", "overdue", "extension"],
    about: "the payment term",
    reply:
      "We can give you 14 extra days, so no reminder goes out before then.",
    words: "14 extra days",
  },
  {
    id: "seats",
    says: "Seats can be added any day, billed from that day",
    where: "Brain · Pricing",
    from: "Price book 2026, confirmed by Ruben",
    askedBy: ["seat", "licence", "license", "add people", "more users"],
    about: "extra seats",
    reply:
      "You can add seats any day, and you only pay for them from that day on.",
    words: "only pay for them from that day on",
  },
];

/** When the person is free, from their calendar. */
export const times = "Tuesday 10:00 AM or Wednesday 2:30 PM";

export const slots: readonly Cite[] = [
  {
    id: "slot-tue",
    kind: "calendar",
    says: "Tuesday 10:00 AM",
    where: "Free on Calendar",
    from: "Ruben’s calendar, free or busy only",
    words: "Tuesday 10:00 AM",
  },
  {
    id: "slot-wed",
    kind: "calendar",
    says: "Wednesday 2:30 PM",
    where: "Free on Calendar",
    from: "Ruben’s calendar, free or busy only",
    words: "Wednesday 2:30 PM",
  },
];

/** The words in an email that ask for a talk. */
export const asksForTime: readonly string[] = [
  "call",
  "meet",
  "demo",
  "talk",
  "this week",
  "next week",
  "walk us through",
];
