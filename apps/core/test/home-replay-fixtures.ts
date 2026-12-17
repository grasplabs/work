// Fixed order, newest first. Each mailbox starts empty, reads the same
// delivery twice, then loses access. No future event labels an earlier one.
export interface Delivery {
  subject: string;
  body: string;
  from: string;
  expected: "action" | "quiet" | "private";
  established?: boolean;
}

const notice = (subject: string, body: string): Delivery => ({
  subject,
  body,
  from: "no-reply@service.test",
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

const flood: Delivery[] = [
  ...Array.from({ length: 25 }, (_, index): Delivery => ({
    subject: `Build ${index}`,
    body: "All checks have passed.",
    from: "notifications@github.com",
    expected: "quiet",
  })),
  {
    subject: "Customer demo",
    body: "Could you give our team a demo?",
    from: "new@customer.test",
    expected: "action",
  },
];

export const mailboxes = [
  { name: "flood", provider: "google", deliveries: flood },
  { name: "billing", provider: "microsoft", deliveries: english },
  { name: "finance", provider: "google", deliveries: dutch },
  { name: "sales", provider: "google", deliveries: controls(false) },
  { name: "verkoop", provider: "microsoft", deliveries: controls(true) },
];
