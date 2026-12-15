import type {
  ChatMessage,
  ChatPartial,
  ChatToolCall,
  ChatWaiting,
  ChatWaits,
  HeldAppCall,
} from "@grasp-os/shared/chat";
import type { PendingAction } from "@grasp-os/shared/connect";
import type { DependencyRequest } from "@grasp-os/shared/dependencies";
import {
  agentIdSchema,
  chatIdSchema,
  workspaceIdSchema,
} from "@grasp-os/shared/ids";

// Sample data for the local board of chat states (board.tsx). Local only.

export type Asked = Extract<ChatMessage, { role: "user" }>;
export type Reply = Extract<ChatMessage, { role: "assistant" }>;

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();
const daysAgo = (days: number): string => minutesAgo(days * 24 * 60);
export const when = {
  now: minutesAgo(2),
  later: new Date(Date.now() - 2 * 60_000 + 6000).toISOString(),
  yesterday: daysAgo(1),
  week: daysAgo(6),
};

export const ask = (
  id: number,
  text: string,
  over: Partial<Asked> = {}
): Asked => ({ id, role: "user", text, at: when.now, ...over });
export const reply = (
  id: number,
  text: string,
  over: Partial<Reply> = {}
): Reply => ({
  id,
  role: "assistant",
  text,
  code: [],
  tools: [],
  end: "done",
  at: when.later,
  ...over,
});
export const result = (
  id: number,
  callId: string,
  text: string,
  failed = false
): ChatMessage => ({
  id,
  role: "result",
  callId,
  text,
  failed,
  at: when.later,
});
export const tool = (
  callId: string,
  name: string,
  input: Record<string, unknown>
): ChatToolCall => ({
  callId,
  tool: name,
  codeBefore: 0,
  input,
});
export const writing = (over: Partial<ChatPartial>): ChatPartial => ({
  text: "",
  code: [],
  tools: [],
  reasoning: "",
  ...over,
});

export const rich = `Closing the month is slow for three reasons.

## Where the time goes

Invoices arrive late, and **two people** check each one. See the [close checklist](https://example.com/checklist).

- Chasing missing invoices
- Matching bank lines by hand
- Waiting for the last approval

| Step | Today | Could be |
| --- | --- | --- |
| Collect invoices | 3 days | 1 day |
| Match bank lines | 2 days | 2 hours |

> The last approval alone takes a day and a half.

\`\`\`ts
const late = invoices.filter((invoice) => invoice.dueIn < 0);
\`\`\`

Start with the bank lines: it is the quickest win.`;

export const tables = {
  figures: `These are the clients who still owe us.

| Client | Open invoices | Amount | Oldest |
| :--- | ---: | ---: | ---: |
| Northwind | 4 | € 12,400 | 31 days |
| Acme | 2 | € 3,150 | 12 days |
| Halden & Sons | 1 | € 980 | 8 days |
| Fjord Logistics | 7 | € 28,720 | 64 days |

Start with Fjord Logistics: it is the oldest and the largest.`,
  short: `Two steps take most of the time.

| Step | Today | Could be |
| --- | --- | --- |
| Collect invoices | 3 days | 1 day |
| Match bank lines | 2 days | 2 hours |`,
  wide: `Each month, side by side.

| Client | July | August | September | October | November | December | Total |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Northwind | 1,200 | 980 | 1,430 | 2,010 | 1,870 | 1,120 | 8,610 |
| Acme | 640 | 720 | 510 | 880 | 930 | 760 | 4,440 |
| Fjord Logistics | 3,400 | 3,150 | 4,020 | 3,870 | 4,410 | 3,980 | 22,830 |`,
  long: `What each option means.

| Option | What it does | Watch out for |
| --- | --- | --- |
| **Remind** | Sends a short, friendly mail three days before the due date | Clients who pay by direct debit |
| **Escalate** | Puts the account manager in the loop after two weeks | Only for amounts over € 1,000 |`,
};

/** A chat with many questions: the rail beside it goes between them. */
export const longChat: ChatMessage[] = [
  ["Why is our month-end close slow?", rich],
  [
    "Who is always late with invoices?",
    "Contoso, three months in a row. Their invoices go to an address nobody reads. Northwind is late now and then, mostly around holidays.",
  ],
  ["Show me who still owes us", tables.figures],
  [
    "Can you remind them?",
    "Yes. I'd send a short, friendly mail three days before the due date, and a firmer one a week after it.",
  ],
  ["How long do the bank lines take?", tables.short],
  [
    "What if we match them automatically?",
    "Then two days become about two hours. Someone still looks at the ones that don't match: around one in twenty.",
  ],
  ["And per month?", tables.wide],
  [
    "Which client should I call first?",
    "Fjord Logistics. It is the oldest and the largest, and Lena there answers quickly.",
  ],
  ["What are my options?", tables.long],
  [
    "Thanks, put this in a note for Ben",
    "Done. Ben can read it in the finance notes: the three causes, who to call and what we could match automatically.",
  ],
].flatMap(([question = "", answer = ""], at) => [
  ask(at * 2 + 1, question),
  reply(at * 2 + 2, answer),
]);

export const oneQuestion = {
  callId: "ask-1",
  questions: [
    {
      kind: "choice" as const,
      header: "Process",
      question: "Which process would you like to automate?",
      recommended: 0,
      options: [
        {
          label: "Client onboarding",
          description: "Collect what you need when a new client starts.",
        },
        {
          label: "Complaint handling",
          description: "Register, acknowledge and follow complaints.",
        },
        {
          label: "Month-end close",
          description: "Chase invoices and match bank lines.",
        },
      ],
    },
  ],
};
export const twoQuestions = {
  callId: "ask-2",
  questions: [
    ...oneQuestion.questions,
    {
      kind: "choice" as const,
      header: "Who",
      question: "Who should see it?",
      multiple: true,
      options: [
        { label: "Finance" },
        { label: "Sales" },
        { label: "Everyone" },
      ],
    },
  ],
};
export const openQuestion = {
  callId: "ask-3",
  questions: [
    {
      kind: "choice" as const,
      question: "What should the email say?",
      options: [],
    },
  ],
};

const action = (over: Partial<PendingAction>): PendingAction => ({
  id: "pending-1",
  subject: { type: "agent", agentId: agentIdSchema.parse("agent-1") },
  appVersion: null,
  mode: "interactive",
  context: {
    type: "chat",
    workspaceId: workspaceIdSchema.parse("person:someone"),
    chatId: chatIdSchema.parse("chat-1"),
  },
  permissionId: "permission-1",
  binding: null,
  connectionId: "connection-1",
  connectionName: "Linear",
  resource: null,
  action: "LINEAR_CREATE_LINEAR_ISSUE",
  idempotencyKey: "key-1",
  input: JSON.stringify({
    title: "Send the invoice to Northwind",
    team: "Finance",
    priority: "High",
  }),
  inputHash: "c".repeat(64),
  requestedAt: when.now,
  ...over,
});
export const issue = action({});
const mail = {
  mailbox: "sanne@noordkade.test",
  to: ["ben@northwind.test"],
  subject: "Invoice INV-7",
  body: "Hi Ben,\n\nThe invoice for November is attached. Could you pay it before Friday?\n\nThanks,\nSanne",
};
export const email = action({
  id: "pending-3",
  connectionId: "connection-3",
  connectionName: "Gmail",
  action: "mail.send",
  input: JSON.stringify(mail),
  inputHash: "e".repeat(64),
  description: {
    title: "Send an email",
    fields: [
      { input: "mailbox", label: "From", value: mail.mailbox },
      { input: "to", label: "To", value: mail.to },
      { input: "subject", label: "Subject", value: mail.subject },
      { input: "body", label: "Body", value: mail.body },
    ],
    complete: true,
    shows: {
      kind: "email",
      to: ["to"],
      cc: ["cc"],
      bcc: ["bcc"],
      subject: ["subject"],
      body: ["body"],
    },
  },
});
export const event = action({
  id: "pending-4",
  connectionId: "connection-3",
  connectionName: "Google Calendar",
  action: "calendar.create",
  input: JSON.stringify({
    subject: "Month-end review",
    start: "2026-12-18T10:00:00",
    end: "2026-12-18T10:30:00",
    timeZone: "Europe/Amsterdam",
    location: "Meeting room 2",
  }),
  inputHash: "a".repeat(64),
  description: {
    title: "Put an event in your calendar",
    fields: [],
    complete: false,
    shows: {
      kind: "event",
      title: ["subject"],
      start: ["start"],
      end: ["end"],
      startTimeZone: ["timeZone"],
      endTimeZone: ["timeZone"],
      location: ["location"],
    },
  },
});
export const note: HeldAppCall = {
  id: "held-1",
  appId: "app-1",
  appName: "Notes",
  function: "notes.create",
  kind: "mutation",
  request: JSON.stringify({ args: { title: "Invoice sent" } }),
  requestHash: "f".repeat(64),
  heldAt: when.now,
  expiresAt: new Date(Date.now() + 8 * 3_600_000).toISOString(),
};
export const packages: DependencyRequest = {
  id: "request-1",
  subject: { type: "app", id: "app-1", name: "Invoice overview" },
  status: "pending",
  purpose: "Format the invoice dates",
  graphHash: "a".repeat(64),
  lock: {
    lockfileVersion: 2,
    registry: "https://registry.npmjs.org",
    requested: { "date-fns": "^4.1.0" },
    direct: { "date-fns": "4.1.0" },
    entries: ["date-fns"],
    packages: {
      "date-fns@4.1.0": {
        name: "date-fns",
        version: "4.1.0",
        integrity: `sha512-${"A".repeat(86)}==`,
        license: "MIT",
        publishedAt: "2024-09-17T00:00:00.000Z",
        dependencies: {},
      },
    },
  },
  removed: [],
  findings: [],
  requestedBy: { userId: "user-1", name: "Sanne de Wit" },
  requestedAt: when.now,
};
export const connection = {
  id: "request-9",
  connectionId: "connection-9",
  name: "Gmail",
  accountName: "sanne@noordkade.test",
  resource: null,
  actions: ["send"],
  binding: "sanne@noordkade.test",
  reason: "To send the invoice to Northwind.",
  requestedAt: when.now,
};
export const waits = (...waiting: ChatWaiting[]): ChatWaits => ({
  at: 1,
  waiting,
  more: {},
  refused: [],
});
export const held = (
  actions: PendingAction[],
  state:
    | "waiting"
    | "sending"
    | "done"
    | "declined"
    | "unknown"
    | "failed" = "waiting"
): ChatWaits =>
  waits(
    {
      kind: "step",
      item: {
        step: "call-1",
        calls: actions.map(
          ({
            id,
            action: name,
            connectionId,
            connectionName,
            description,
          }) => ({
            id,
            state,
            named: {
              action: name,
              connectionId,
              connectionName,
              ...(description === undefined
                ? {}
                : { title: description.title }),
            },
          })
        ),
      },
    },
    ...(state === "waiting"
      ? actions.map((item): ChatWaiting => ({ kind: "action", item }))
      : [])
  );
