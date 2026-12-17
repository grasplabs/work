// Fixed order, newest first. Each mailbox starts empty, reads the same
// delivery twice, then loses access. No future event labels an earlier one.
export interface Delivery {
  subject: string;
  body: string;
  from: string;
  expected: "action" | "quiet" | "private";
  established?: boolean;
  thread?: string;
  autoSubmitted?: string;
  box?: number;
  turn?: number;
}

const notice = (subject: string, body: string): Delivery => ({
  subject,
  body,
  from: "no-reply@service.test",
  autoSubmitted: "auto-generated",
  expected: "action",
});

const english = [
  notice("Subscription", "Payment failed and service stops tomorrow."),
  notice("Security alert", "An administrator was added. Was this you?"),
  notice("Payroll", "Approve payroll before midnight."),
  notice("Tax return", "Filing deadline tomorrow.\nUnsubscribe | Preferences"),
  notice("Documents", "Thanks, could you send the attachment too?"),
  notice("Review attached invoice", ""),
  notice("Access", "Your permissions were revoked."),
  notice("Legal notice", "Response required by Friday."),
  notice("Review assigned to you", "Thanks!"),
];

const dutch = [
  notice("Abonnement", "Betaling mislukt. De dienst stopt morgen."),
  notice("Beveiliging", "Een beheerder is toegevoegd. Was jij dit?"),
  notice("Loonadministratie", "Keur de loonlijst voor middernacht goed."),
  notice("Belastingaangifte", "Uiterste datum morgen.\nAfmelden | Voorkeuren"),
  notice("Documenten", "Dank je, kun je ook de bijlage sturen?"),
  notice("Controleer de bijlage", ""),
  notice("Toegang", "Je rechten zijn ingetrokken."),
  notice("Juridische kennisgeving", "Reactie vereist voor vrijdag."),
  notice("Aan jou toegewezen", "Bedankt!"),
];

const controls = (nl: boolean): Delivery[] => [
  ...["Alex", "Sam", "Jan", "Kim"].map((name, index): Delivery => ({
    from: `${name.toLowerCase()}@client.test`,
    subject: (nl ? "Offerte " : "Quote ") + name,
    body: nl ? "Kun je de offerte bevestigen?" : "Can you confirm the quote?",
    established: index % 2 === 0,
    expected: "action",
  })),
  ...["Thanks!", "Bedankt", "OK", "Top"].map((body, index): Delivery => ({
    from: "lee@client.test",
    subject: `Update ${index}`,
    body,
    expected: "quiet",
  })),
  ...[
    nl ? "Je verificatiecode" : "Your verification code",
    nl ? "Je inloglink" : "Confirm your sign-in",
  ].map((subject): Delivery => ({
    subject,
    body: "580194 https://login.test/private",
    from: "no-reply@access.test",
    expected: "private",
  })),
];

const builds = (count: number): Delivery[] =>
  Array.from({ length: count }, (_, index): Delivery => ({
    subject: `Build failed #${index}`,
    body: "GitHub Actions / continuous integration / lint exited with status 1. View workflow run https://github.com/example/project/actions/runs/123",
    from: "notifications@github.com",
    autoSubmitted: "auto-generated",
    expected: "quiet",
  }));

const demo: Delivery = {
  subject: "Demo",
  body: "A walkthrough would be great.",
  from: "new@customer.test",
  expected: "action",
};

const threads: Delivery[] = [
  {
    ...notice(
      "Automatic reply",
      "Thank you for your email. I am out of the office until Monday 5 January. For urgent matters contact our team."
    ),
    thread: "delivery",
    autoSubmitted: "auto-replied",
    expected: "quiet",
  },
  {
    ...demo,
    from: "Bob Vos <bob@customer.test>",
    thread: "delivery",
    subject: "Delivery",
    body: "Can you confirm the delivery?",
  },
  {
    ...notice("Build", "Done"),
    expected: "quiet",
    subject: "CI completed",
    thread: "review",
    body: "The workflow completed successfully. 12 jobs passed in 3m 10s.",
  },
  {
    ...notice(
      "Review requested",
      "Alex requested your review on pull request #45. View changes on GitHub."
    ),
    thread: "review",
  },
  notice(
    "Subscription renewal",
    "Your payment failed. Log in to update it: https://billing.test/login?token=private"
  ),
];

const followUp: Delivery[] = [
  { ...demo, subject: "Shipping", body: "Can you confirm the shipping date?" },
  { ...demo, subject: "Schedule", body: "Thanks!", turn: 1 },
  {
    ...demo,
    subject: "Lunch",
    from: "other@customer.test",
    body: "Lunch at noon?",
    turn: 1,
  },
];

const routine: Delivery[] = Array.from({ length: 40 }, (_, index) => ({
  ...notice(
    `Weekly activity ${index}`,
    "The team merged 8 pull requests this week. View activity on GitHub. Manage your notification settings."
  ),
  expected: "quiet",
}));

// Human senders without an unsubscribe footer. These survive local
// exclusions, alongside indirect requests that must survive the model too.
const offers = (nl: boolean): Delivery[] => [
  {
    ...demo,
    subject: nl ? "Kennismaking" : "Introduction",
    body: nl
      ? "Een rondleiding lijkt ons interessant."
      : "A walkthrough would be great.",
  },
  ...["Alex", "Kim", "Sam", "Sasha"].map((name): Delivery => ({
    from: `${name}@vendor.test`,
    subject: (nl ? "Voorstel " : "Proposal ") + name,
    body: nl
      ? "Ons bureau biedt een gratis proefpakket aan."
      : "Our agency offers a free trial package.",
    expected: "quiet",
  })),
];

export const mailboxes = [
  { name: "offers", provider: "google", deliveries: offers(false) },
  { name: "aanbod", provider: "microsoft", deliveries: offers(true) },
  {
    name: "flood",
    provider: "google",
    deliveries: [...builds(69), demo, ...builds(1)],
  },
  {
    name: "busy",
    provider: "google",
    deliveries: [
      ...builds(299),
      notice(
        "Action required",
        "Your payment failed. Service will be suspended."
      ),
    ],
  },
  { name: "routine", provider: "google", deliveries: routine },
  { name: "threads", provider: "google", deliveries: threads },
  { name: "followUp", provider: "google", deliveries: followUp },
  {
    name: "aging",
    provider: "google",
    deliveries: [
      ...Array.from({ length: 60 }, (_, index) => ({
        ...demo,
        subject: `Request ${index}`,
        body: "Can we talk?",
      })),
      { ...demo, subject: "Oldest" },
      { ...demo, box: 1, subject: "Quiet mailbox" },
    ],
  },
  { name: "billing", provider: "microsoft", deliveries: english },
  { name: "finance", provider: "google", deliveries: dutch },
  { name: "sales", provider: "google", deliveries: controls(false) },
  { name: "verkoop", provider: "microsoft", deliveries: controls(true) },
] as const;
