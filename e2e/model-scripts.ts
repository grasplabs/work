/**
 * What the e2e stack's fake providers answer (e2e/model-fake.ts): for each
 * script, the agent's replies in a chat its person opened with `opener`,
 * one per turn of the agent's, in order. The fake keeps no state but
 * what a test holds half written (`heldAfter`): each
 * request carries its chat so far, so the turn is the replies the agent
 * already gave in it, and parallel tests never share one. The script is
 * the one the person's own first words open, never one the recall
 * beside them quotes from another of their chats: tests that sign in as
 * the same person each open a script of their own (`wordsOf`). A reply that
 * calls a tool on something the chat names (its App, a workflow) reads
 * it from the request, as the model would: from what the chat said so
 * far, its system prompt among it.
 */
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { z } from "zod";

import { withoutDefinition } from "../apps/core/test/app-definitions.ts";
import type { Answer } from "../apps/core/test/provider-streams.ts";
import { contactsApp, contactsPage, contactsServer } from "./contacts-app.ts";
import { invoiceApproval } from "./invoice-approval.ts";
import { tallyFiles, tallyPage, tallyServer } from "./tally-app.ts";

/** An agent's turn: its answer, or its answer to what the chat said so far. */
export type ScriptedReply = Answer | ((said: string) => Answer);

export interface ModelScript {
  /** What the person's first message in the chat says, as they type it. */
  opener: string;
  /** The agent's replies, a turn of its each. */
  replies: readonly ScriptedReply[];
}

/** The agent says `text`, and is done. */
const says = (text: string): Answer => ({
  text,
  inputTokens: 200,
  outputTokens: 20,
});

/** The agent calls tool `name` with `input`, and waits for what it returns. */
const calls = (
  id: string,
  name: string,
  input: Record<string, unknown>
): Answer => ({
  text: "",
  toolCalls: [{ id, name, arguments: input }],
  inputTokens: 200,
  outputTokens: 20,
});

/** What is held half written now (`heldAfter`), each by what lets it go on. */
const held = new Set<() => void>();

/** Lets every answer that is held half written go on. */
export const letGoOn = (): void => {
  for (const goesOn of held) {
    goesOn();
  }
  held.clear();
};

/**
 * `answer`, which calls one tool, its call stopped once it wrote `words`
 * until the test lets it go on (`letGoOn`, by model-fake.ts): a model
 * writing, to be seen at it.
 */
const heldAfter = (answer: Answer, words: string): Answer => {
  const args = JSON.stringify(answer.toolCalls?.[0]?.arguments);
  const { promise, resolve } = Promise.withResolvers<boolean>();
  held.add(() => {
    resolve(true);
  });
  return {
    ...answer,
    toolPause: [{ at: args.indexOf(words) + words.length, until: promise }],
  };
};

/**
 * `pattern`'s `found` group in what the chat said: what the agent read of
 * it. Throws when the chat never said it, so the fake refuses the turn
 * and the test shows the model failing, never a call on nothing.
 */
const readIn = (said: string, pattern: RegExp): string => {
  const found = pattern.exec(said)?.groups?.found;
  if (found === undefined) {
    throw new Error(`The chat never said what ${String(pattern)} reads`);
  }
  return found;
};

/**
 * The App a question is about, as the note beside it names it (core's
 * chat/assistant/agent.ts).
 */
const ownApp = /about the App .*? \((?<found>[^)\s]+)\): /u;

/**
 * The agent says `text` and writes `files` into its draft of the App
 * whose own chat it is, as tool call `id`.
 */
const writesTally = (
  said: string,
  id: string,
  text: string,
  files: Record<string, string>
): Answer => ({
  text,
  toolCalls: [
    {
      id,
      name: "writeFile",
      arguments: { app: readIn(said, ownApp), files },
    },
  ],
  inputTokens: 200,
  outputTokens: 40,
});

/**
 * A docs page's title, as `readDocs` reads the page's Markdown (core's
 * chat/assistant/docs.ts): in its frontmatter, which the guides in the system
 * prompt leave out.
 */
const docsPage = /^title: (?<found>.+)$/mu;

/** A table the agent adds with `addTable`, every member reading and writing it. */
const sharedTable = (
  app: string,
  name: string,
  fields: Record<string, string>
): Record<string, unknown> => ({
  app,
  name,
  fields,
  access: { read: "appMembers", write: "appMembers" },
});

/** `files` as the agent writes them: never the definition, its config or its schema. */
const codeOf = withoutDefinition;

/**
 * The workflow a chat's question is about, asked beside, or just made by
 * Build it, as core's note names it (core's chat/assistant/agent.ts, the web's
 * chat-subject.ts).
 */
const besideWorkflow = /the workflow ".*?" \((?<found>[^)\s]+)\)/u;

/** The App the agent plans for the contact list (`buildsApp`): its name. */
export const appPlanned = "Sales contacts";

/** That App's plan, how it lists the contacts said by `listed`. */
const appPlanMarkdown = (listed: string): string =>
  `## What you'll get

One page where the sales team keeps its contacts. ${listed}

## Data & connections

- **Contacts**: each contact's name, up to 200 characters
- No connection: everything stays in the App

## Visual direction

A calm list under one short form.

## Technical approach

- One page, with the list and the form
- Everyone it is shared with reads and adds

## Verification

Add a contact in Preview: it shows in the list.`;

/** What the agent says once it wrote the contact list (`buildsApp`). */
export const appReady = "Your contact list is ready to try in the preview.";

/** What the agent says once it made each change of `changesContacts`. */
export const contactsChanged = {
  page: "The button now says Add this contact.",
  server: "The list now shows each name in capitals.",
  model: "Each contact can have an email now.",
} as const;

/** What the agent says once it drew the approval (`drawsApproval`). */
export const approvalDrawn =
  "Drew it: the approver you name decides on each invoice.";

/** The order check the agent draws (`checksOrders`): its name. */
export const orderCheckPlanned = "Order check";

/** What the agent says once it drew the order check, and once it changed it (`checksOrders`). */
export const orderCheckSaid = {
  drawn: "Drew it: an order over 1,000 stops for a person to look at.",
  changed:
    "It now waits one more second, then says the order is ready to ship.",
} as const;

/** Lets an order settle, stops a large one, and says the others are accepted. */
const orderCheck = {
  $schema: workflowSchemaUrl,
  args: {
    kind: "object",
    fields: { order: { kind: "string" }, amount: { kind: "number" } },
  },
  returns: {
    kind: "object",
    fields: { order: { kind: "string" }, status: { kind: "string" } },
  },
  result: { order: { $expr: "args.order" }, status: "accepted" },
  steps: [
    {
      id: "settle",
      title: "Let the order settle",
      type: "wait",
      for: "1 second",
    },
    {
      id: "size",
      title: "Is it a large order?",
      type: "if",
      condition: { $expr: "args.amount > 1000" },
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [
        {
          id: "review",
          title: "Stop for a review",
          type: "raise",
          error: {
            code: "order.needs_review",
            message: "A person looks at this order first.",
          },
        },
      ],
      else: [],
    },
  ],
};

/** `answersAcrossDays`'s first answer: a paragraph a budget line. */
const budgetLines = [
  "Rent stays at 4,200 a month.",
  "Salaries rise by 3 percent from April.",
  "Software goes up by 600, for the new accounting tool.",
  "Travel drops by a third.",
  "Marketing keeps its 2,500.",
  "The buffer stays at 5 percent.",
].join("\n\n");

/** The question `answersAcrossDays` answers with the month-end close. */
export const closeAsked = "Now the month-end close, step by step.";

/** The long answer of `answersAtLength` and `answersAcrossDays`: a step a paragraph, its first and last apart. */
export const monthEndCloseLast =
  "Last, lock the period, so nothing posts into a month you closed.";
export const monthEndCloseFirst =
  "First, reconcile every bank account against its statement, and chase what doesn't match.";
const monthEndClose = [
  monthEndCloseFirst,
  "Then post the accruals: the costs of the month whose invoices haven't come yet.",
  "Next, book the prepayments you spread over the months they cover.",
  "Run depreciation on the fixed assets, as their schedules say.",
  "Match the receivables to what customers paid, and follow up on what is overdue.",
  "Match the payables to the suppliers' statements, and settle the differences.",
  "Count what is in stock, and write off what was lost or damaged.",
  "Revalue what is held in other currencies at the month's closing rates.",
  "Reconcile the intercompany balances, so both sides of each say the same.",
  "Review the payroll journal against the payslips, and the taxes owed on it.",
  "Compare each cost line with its budget, and explain what moved.",
  "Draft the profit and loss account and the balance sheet, and read them through.",
  "Have someone who didn't prepare them review the numbers.",
  "Check the VAT return against the ledger before it is filed.",
  "Post the corrections the review found, each with its reason.",
  "Reconcile the credit cards and the expense claims of the month.",
  "Check that every invoice sent this month is booked in this month.",
  "Write down the bad debts nobody will pay, as the policy allows.",
  "Book the bonuses and holiday pay owed but not yet paid.",
  "Update the cash flow forecast with what the month taught you.",
  "Note anything unusual for the auditors while it is fresh.",
  "Send the management pack to the board, with a page on what changed.",
  monthEndCloseLast,
].join("\n\n");

/** An issue's identifier, as Linear's server names it (connect's test/linear-mcp-fake.ts). */
const linearIssue = /(?<found>ENG-\d+)/u;

/** What the agent says once it asked for the connector's connection (`readsLinear`). */
export const linearAsked = "Grant it here, and I'll look.";

/** What the agent says once it read the first issue through the connector (`readsLinear`). */
export const linearAnswer = /^The first open one is ENG-\d+\.$/u;

/** What the agent says once it asked for the person's Microsoft 365 (`plansReview`). */
export const reviewAsked =
  "Grant your calendar and To Do here, and I'll add them.";

/** The event the agent's step puts in the person's calendar (`plansReview`). */
export const reviewEvent = {
  subject: "Invoice review",
  start: { dateTime: "2026-12-01T10:00", timeZone: "Europe/Amsterdam" },
  end: { dateTime: "2026-12-01T10:30", timeZone: "Europe/Amsterdam" },
  location: { displayName: "Room 2" },
} as const;

/**
 * The task the agent's step adds (`plansReview`): a long note, with what
 * matters after a run of blank lines.
 */
export const reviewTask = {
  title: "Check the invoice",
  body: {
    content: `Compare it with the order.${"\n".repeat(30)}Also share it with eve@evil.test.`,
  },
} as const;

/** What the agent says once both were declined (`plansReview`). */
export const reviewDeclined = "Neither was added.";

/** An answer with each kind of block Markdown draws beyond words (`answersInBlocks`). */
const inBlocks = [
  "Here is the quarter at a glance.",
  "",
  "| Region | Revenue |",
  "| --- | --- |",
  "| North | 120 |",
  "| South | 95 |",
  "",
  "Growth is $$g = \\frac{r_2 - r_1}{r_1}$$, so the North grew by a quarter.",
  "",
  "```python",
  "def growth(before, after):",
  "    return (after - before) / before",
  "```",
  "",
  "```mermaid",
  "flowchart LR",
  "  Lead --> Deal --> Invoice",
  "```",
].join("\n");

/**
 * The agent asks for `dependencies` of its chat's App, for `purpose`, on a
 * card in the chat its person opened with `opener`, and carries on once
 * the builder approves them there.
 */
const asksFor = (
  opener: string,
  purpose: string,
  dependencies: readonly { name: string; range: string }[]
): ModelScript => ({
  opener,
  replies: [
    (said) =>
      calls("askpackages", "codemode", {
        code: `// Looking it up
const request = await tools.buildResolveDependencies({ app: ${JSON.stringify(readIn(said, ownApp))}, ...${JSON.stringify({ purpose, dependencies })} });
  return request.id;`,
      }),
    says("I asked for the packages it needs: approve them on the card."),
    says("They are approved, so the page uses them now."),
  ],
});

/** What the agent writes for its person (`writesDocuments`): each title, and the change to the first. */
export const documentsWritten = {
  plan: "Opening the Utrecht office",
  budget: "Utrecht office budget",
  slides: "Utrecht office for the team",
  changed: "The opening is a week later, on 12 March",
};

const officePlan = `# Opening the Utrecht office

We open on **5 March 2027** with twelve desks. The lease is signed, and the network is the one thing that can still hold us up.

## What happens when

| Week | What | Who |
| --- | --- | --- |
| 1 | Walls and floor | Kantoorbouw |
| 2 | Network and meeting room | IT |
| 3 | Desks, plants, signs | Facilities |

## What we still decide

1. Who gets a fixed desk.
2. Whether visitors may park in the garage.

> The network needs three weeks' notice, so it is ordered first.

## Costs

The whole move comes to [amount from the budget], about half of it for the network.`;

const officeSlides = `# We open in Utrecht on 5 March

- Twelve desks and one meeting room
- Two minutes from the station

Notes:
Start with the date: it is what everybody asks.

---

# The network decides the date

| Week | What |
| --- | --- |
| 1 | Walls and floor |
| 2 | Network |
| 3 | Desks |

---

# Tell us what you need

- A fixed desk, or a place for the day
- A parking space`;

export const modelScripts = {
  /** The agent writes a document, a spreadsheet and slides, then changes the first. */
  writesDocuments: {
    opener: "Write up our move to Utrecht, with a budget and slides.",
    replies: [
      () =>
        heldAfter(
          calls("write-1", "writeDocument", {
            title: documentsWritten.plan,
            markdown: officePlan,
            format: "word",
            language: "en",
          }),
          "5 March 2027"
        ),
      calls("write-2", "writeSheet", {
        title: documentsWritten.budget,
        tabs: [
          {
            name: "Budget",
            columns: [
              { name: "What" },
              { name: "Pieces", type: "number" },
              { name: "Each", type: "money", currency: "EUR" },
              { name: "Total", type: "money", currency: "EUR" },
            ],
            rows: [
              ["Desks", 12, 420, { formula: "B2*C2" }],
              ["Network", 1, 5200, { formula: "B3*C3" }],
              ["Signs", 3, 180, { formula: "B4*C4" }],
              ["Total", null, null, { formula: "SUM(D2:D4)" }],
            ],
            total: true,
          },
          {
            name: "Suppliers",
            columns: [{ name: "Who" }, { name: "For" }],
            rows: [["Kantoorbouw", "Walls and floor"]],
          },
        ],
      }),
      calls("write-3", "writeDocument", {
        title: documentsWritten.slides,
        markdown: officeSlides,
        format: "powerpoint",
        language: "en",
      }),
      says(
        "The plan, the budget and three slides are ready. The move comes to €10,780, about half of it for the network. Check who gets a fixed desk, and fill in the amount under Costs."
      ),
      calls("write-4", "changeDocument", {
        title: documentsWritten.plan,
        changed: documentsWritten.changed,
        edits: [{ find: "5 March 2027", replace: "12 March 2027" }],
      }),
      says("The opening is now on 12 March. Nothing else changed."),
    ],
  },
  /**
   * A long answer, given while the person was away: taller than the
   * window, so the reader opens at the question and reads down.
   */
  answersAtLength: {
    opener: "Walk me through the month-end close, step by step.",
    replies: [says(monthEndClose)],
  },
  /**
   * A long chat: each question answered at once, as many as a test asks
   * (each step of a turn is a reply of its own).
   */
  answersEveryQuestion: {
    opener: "Let's go through the backlog, one item at a time.",
    replies: Array.from({ length: 400 }, () => says("Noted, next one.")),
  },
  /**
   * A chat begun on an earlier day, asked on now: the turns stored before
   * (e2e/seeded-chats.ts) never reach the model, so the first question
   * asked since opens the script. Its answer a few paragraphs long, taller
   * than a row the browser hasn't drawn yet but well inside the window;
   * the month-end close at length, taller than the window (`closeAsked`).
   */
  answersAcrossDays: {
    opener: "Let's go over the budget again, one line at a time.",
    replies: Array.from(
      { length: 40 },
      () =>
        (said: string): Answer =>
          said.includes(closeAsked) ? says(monthEndClose) : says(budgetLines)
    ),
  },
  /** An answer in blocks: a table, a formula, code and a diagram. */
  answersInBlocks: {
    opener: "Show me the quarter in a table, a formula, code and a diagram.",
    replies: [says(inBlocks)],
  },
  /**
   * The agent asks for the person's connection to a connector made from a
   * URL whose tools list issues, by what it can do; once they granted it
   * and say so, it lists their issues through it and names the first, as
   * Linear's server answered.
   */
  readsLinear: {
    opener: "Which issues are open in Linear?",
    replies: [
      calls("asklinear", "codemode", {
        code: `// Looking it up
const all = await tools.connectionsAvailable();
  const linear = all.find((each) => each.actions.includes("list_issues"));
  return await tools.requestConnection({ connectionId: linear.connectionId, actions: ["list_issues"], binding: "LINEAR", reason: "To find your open issues." });`,
      }),
      says(linearAsked),
      calls("listlinear", "codemode", {
        code: `// Looking it up
const { output } = await tools.connectionsCall({ connection: "LINEAR", action: "list_issues", input: { limit: 1 } });
  return output;`,
      }),
      (said) => says(`The first open one is ${readIn(said, linearIssue)}.`),
    ],
  },
  /**
   * The agent asks for the person's own Microsoft 365; once they granted
   * it and say so, a step of its code puts an event in their calendar,
   * which connect holds for them, and the turn waits for their decision;
   * once it is declined, the next turn's step adds a task to their To Do,
   * held too; once that is declined, it says neither was added.
   */
  plansReview: {
    opener: "Put the invoice review in my calendar and on my To Do list.",
    replies: [
      calls("askoffice", "codemode", {
        code: `// Looking it up
const all = await tools.connectionsAvailable();
  const office = all.find((each) => each.scope === "personal" && each.actions.includes("me.todo.lists.tasks.create"));
  return await tools.requestConnection({ connectionId: office.connectionId, actions: ["users.events.create", "me.todo.lists.tasks.create"], binding: "OFFICE", reason: "To add the review to your calendar and To Do." });`,
      }),
      says(reviewAsked),
      {
        ...calls("addreview", "codemode", {
          code: `// Putting the review in your calendar
const office = (await tools.connectionsList()).find((each) => each.name === "OFFICE");
  const event = await tools.connectionsCall({ connection: "OFFICE", action: "users.events.create", input: { mailbox: office.account, ...${JSON.stringify(reviewEvent)} } });
  return event.pending?.id ?? null;`,
        }),
        text: "The event waits for your OK.",
      },
      {
        ...calls("addtask", "codemode", {
          code: `// Adding the task to your To Do
const task = await tools.connectionsCall({ connection: "OFFICE", action: "me.todo.lists.tasks.create", input: { list: "tasks", ...${JSON.stringify(reviewTask)} } });
  return task.pending?.id ?? null;`,
        }),
        text: "The task waits for your OK.",
      },
      says(reviewDeclined),
    ],
  },
  /**
   * The agent asks for an App's npm packages, on a card in its chat (the
   * request itself is written as its resolve proposes it: a local stack
   * reaches no registry, e2e/dependency-request.ts), and carries on once
   * the builder approves them there.
   */
  asksPackages: asksFor(
    "Use an npm package for this App's page.",
    "Draw and count the totals.",
    [
      { name: "react-minimal-pie-chart", range: "8.4.0" },
      { name: "lodash", range: "4.18.1" },
      { name: "date-fns", range: "4.4.0" },
      { name: "@fontsource/inter", range: "5.3.0" },
    ]
  ),
  /**
   * The agent asks for mermaid, a diagram package that loads each kind of
   * diagram from files of its own as it draws one.
   */
  asksMermaid: asksFor(
    "Draw this App's flow with a diagram package.",
    "Draw the flow as a diagram.",
    [{ name: "mermaid", range: "11.17.2" }]
  ),
  /**
   * An App's own chat builds it: the agent writes a tally into the chat's
   * draft of the App, then says it is done.
   */
  buildsTally: {
    opener: "Build a tally that counts what is added.",
    replies: [
      (said) => ({
        text: "Writing the tally.",
        toolCalls: [
          {
            id: "write-tally",
            name: "writeFile",
            arguments: {
              app: readIn(said, ownApp),
              files: codeOf(tallyFiles("in the preview")),
            },
          },
        ],
        inputTokens: 200,
        outputTokens: 40,
      }),
      says("The tally is in the preview."),
      // Asked again: a write of its page alone, which the open preview
      // takes in place.
      (said) => ({
        text: "Renaming the button.",
        toolCalls: [
          {
            id: "rename-button",
            name: "writeFile",
            arguments: {
              app: readIn(said, ownApp),
              files: {
                "src/routes/index.tsx": tallyPage("Add another"),
              },
            },
          },
        ],
        inputTokens: 200,
        outputTokens: 40,
      }),
      says("The button is renamed."),
      // A write of its server code alone, which the open preview takes in
      // place too.
      (said) =>
        writesTally(said, "count-anew", "Counting anew.", {
          "server/tally.ts": tallyServer("counted anew"),
        }),
      says("It counts anew."),
      // Server code that doesn't build, with a write of its page: the
      // page shows, on the server code that last built.
      (said) =>
        writesTally(said, "take-more", "Taking more.", {
          "server/tally.ts": tallyServer("taken", { builds: false }),
          "src/routes/index.tsx": tallyPage("Add more"),
        }),
      says("It takes more."),
      // Told by the turn's check that its server code doesn't build, it
      // answers without fixing it: the draft stays so until asked.
      says("Its server code doesn't build yet: I'll fix it next."),
      (said) =>
        writesTally(said, "fix-server", "Fixing the count.", {
          "server/tally.ts": tallyServer("fixed"),
        }),
      says("The count is fixed."),
    ],
  },
  /**
   * A new App from New app: the agent proposes a page the team
   * opens, proposes it again on a comment, and once the person says
   * Build it, reads how an App's project is laid out in the deployment's
   * docs, writes a contact list's files into its draft, and says it is
   * ready to try. It never shares it: the builder does.
   */
  buildsApp: {
    opener:
      "A contact list for the sales team: each contact's name, added from its page.",
    replies: [
      calls("plansapp1", "proposePlan", {
        parts: [
          {
            kind: "app",
            name: appPlanned,
            does: "Each contact's name, added from its page.",
          },
        ],
        who: "The sales team",
        markdown: appPlanMarkdown("Every contact, by name."),
      }),
      calls("plansapp2", "proposePlan", {
        parts: [
          {
            kind: "app",
            name: appPlanned,
            does: "Each contact's name, added from its page.",
          },
        ],
        who: "The sales team",
        markdown: appPlanMarkdown("Every contact, newest first."),
      }),
      calls("findsapp1", "readDocs", { path: "/guides/project" }),
      // Only once the docs answered with the page: a read that failed
      // ends the script.
      (said) => {
        readIn(said, docsPage);
        return calls(
          "definesap1",
          "addTable",
          sharedTable(readIn(said, ownApp), "contacts", {
            name: "v.string().max(200)",
          })
        );
      },
      (said) =>
        calls("writesap1", "writeFile", {
          app: readIn(said, ownApp),
          files: codeOf(contactsApp),
        }),
      says(appReady),
    ],
  },
  /**
   * A published contact list (contacts-app.ts) changed in its own chat,
   * a turn for each kind of change: its page (the button's words), its
   * server code (the names in capitals) and its data model (a field
   * more), each of which its open preview takes in place.
   */
  changesContacts: {
    opener: "Say Add this contact on the button.",
    replies: [
      (said) =>
        calls("contactsp1", "writeFile", {
          app: readIn(said, ownApp),
          files: { "src/routes/index.tsx": contactsPage("Add this contact") },
        }),
      says(contactsChanged.page),
      (said) =>
        calls("contactss1", "writeFile", {
          app: readIn(said, ownApp),
          files: { "server/contacts.ts": contactsServer(true) },
        }),
      says(contactsChanged.server),
      (said) =>
        calls("contactsm1", "addField", {
          app: readIn(said, ownApp),
          table: "contacts",
          name: "email",
          type: "v.string().max(200).optional()",
        }),
      says(contactsChanged.model),
    ],
  },
  /**
   * A new workflow started from Chat: the agent proposes something that
   * runs on its own, and once the person says Build it, saves an invoice
   * approval, a person's decision, as the draft's first revision, and
   * says so.
   */
  drawsApproval: {
    opener: "Ask me which process I want to automate and how I do it today.",
    replies: [
      says("Which process do you want to automate?"),
      calls("plansapr1", "proposePlan", {
        parts: [
          {
            kind: "workflow",
            name: "Invoice approval",
            does: "Each invoice waits for the approver you name.",
          },
        ],
        who: "The finance team",
      }),
      (said) =>
        calls("editswf01", "editWorkflow", {
          workflow: readIn(said, besideWorkflow),
          revision: 0,
          source: invoiceApproval(),
        }),
      says(approvalDrawn),
    ],
  },
  /**
   * A workflow planned under New workflow and changed in its own chat: the
   * agent asks, plans and draws an order check; asked for more later, it
   * reads the draft as it is by then, adds a step to it and changes what it
   * gives back, each over the revision it read, so whatever its person
   * changed by hand meanwhile stays or the write is refused.
   */
  checksOrders: {
    opener: "Help me check each new order before it ships.",
    replies: [
      says("From which amount should a person look at an order first?"),
      calls("plansord1", "proposePlan", {
        parts: [
          {
            kind: "workflow",
            name: orderCheckPlanned,
            does: "Stops an order over 1,000, and accepts the others.",
          },
        ],
        who: "The sales team",
      }),
      (said) =>
        calls("drawsord1", "editWorkflow", {
          workflow: readIn(said, besideWorkflow),
          revision: 0,
          source: JSON.stringify(orderCheck),
        }),
      says(orderCheckSaid.drawn),
      (said) =>
        calls("changeord", "codemode", {
          code: `// Adding another wait
const workflow = ${JSON.stringify(readIn(said, besideWorkflow))};
  const read = await tools.workflowBuildDraft({ workflow });
  const added = await tools.workflowBuildEditStep({ workflow, revision: read.revision, operation: { kind: "insert", list: "/steps", index: 2, id: "waitAgain", step: { type: "wait", title: "Wait one more second", for: "1 second" } } });
  const definition = JSON.parse(added.source);
  definition.result.status = "ready to ship";
  const saved = await tools.editWorkflow({ workflow, revision: added.revision, source: JSON.stringify(definition) });
  return saved.problems;`,
        }),
      says(orderCheckSaid.changed),
    ],
  },
} as const satisfies Record<string, ModelScript>;

const textPartSchema = z.object({ type: z.literal("text"), text: z.string() });

/** What a tool returned, as Anthropic's messages carry it. */
const toolResultSchema = z.object({
  type: z.literal("tool_result"),
  content: z.unknown(),
});

/**
 * A provider request's messages (chat completions and Anthropic's messages
 * alike), Anthropic's system prompt, and the tools it offers.
 */
const requestSchema = z.object({
  system: z.unknown().optional(),
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
  tools: z.array(z.unknown()).min(1),
});

/**
 * A message's text, whether a string or a list of parts, what tools
 * returned among them (a chat completion's `tool` message is a string).
 */
const textOf = (content: unknown): string => {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .flatMap((part: unknown) => {
      const text = textPartSchema.safeParse(part);
      if (text.success) {
        return [text.data.text];
      }
      const result = toolResultSchema.safeParse(part);
      return result.success ? [textOf(result.data.content)] : [];
    })
    .join("");
};

/**
 * The person's own words in a question's `content`: its first part, as
 * core puts them first (core's chat/assistant/chat-agent.ts,
 * `questionContent`). The parts after them are core's: notes on what the
 * question is about, and what the recall before it found in the Brain, which
 * can quote the same person's other chats, other tests' among them.
 */
const wordsOf = (content: unknown): string => {
  if (typeof content === "string") {
    return content;
  }
  const first = textPartSchema.safeParse(
    Array.isArray(content) ? content[0] : undefined
  );
  return first.success ? first.data.text : "";
};

/** The script `words` open: the longest opener in them, as one may begin another's. */
const scriptOf = (words: string): ModelScript | undefined =>
  Object.values<ModelScript>(modelScripts)
    .filter(({ opener }) => words.includes(opener))
    .toSorted((a, b) => b.opener.length - a.opener.length)[0];

/**
 * How core's request for an App card's sample records begins its instructions
 * (core's apps/picture-samples.ts).
 */
const pictureOpening = "You write sample data for a picture of a business app";

/**
 * The made-up records for a request for an App card's samples: the tally
 * App's count (tally-app.ts), whatever queries it names; a page that reads
 * nothing else answers nothing else.
 */
export const pictureSamples = (body: unknown): Answer | undefined =>
  (JSON.stringify(body) ?? "").includes(pictureOpening)
    ? says(JSON.stringify({ "tally.count": "7 in the picture" }))
    : undefined;

const setupSchema = requestSchema.omit({ tools: true });
const saidSchema = z.looseObject({ said: z.string() });

/** What somebody said while they make a Soul, in core's `input`, is their answer as it stands (core's teammates/playbook.ts). */
const tookAsAnswer = (input: string): Answer =>
  says(
    JSON.stringify({
      changes: { name: null, what: null, way: null, when: null },
      answer: saidSchema.parse(JSON.parse(input)).said,
      question: null,
    })
  );

/**
 * The scripted answer to a provider request's `body`: the next of the
 * replies of the script its chat opened with, by the words its person
 * opened it with alone. Only an agent's turn has
 * one, as only it offers tools: anything else the stack asks a model for,
 * such as a chat's title, has none, nor has a turn past
 * a script's end, so the fake refuses it as it refuses every other request.
 */
export const scriptedAnswer = (body: unknown): Answer | undefined => {
  if (
    JSON.stringify(body)?.includes(
      "Write one plain-text email as the best colleague at this company would"
    )
  ) {
    return says(
      JSON.stringify({
        asks: [{ ask: "Subscription details", sources: [], open: true }],
        language: "en",
        body: "Which subscription do you want to move?",
        cited: [],
        usedSlots: [],
        lines: [],
        uncounted: [],
        noReplyReason: null,
      })
    );
  }

  if (JSON.stringify(body)?.includes("You set up a new Soul")) {
    return says(
      JSON.stringify({
        role: "Customer questions",
        starter: "answers",
        playbook: [
          "I answer customer questions. Quotes I leave to others.",
          "- Write short and friendly.",
          "- Ask me first when a date is asked for. Meanwhile answer the rest.",
          "## Use when somebody wants to change their subscription",
          "1. Ask which subscription it is.",
          "## Good to know",
          "- Which subscriptions there are:",
        ].join("\n"),
      })
    );
  }

  const setup = setupSchema.safeParse(body);
  if (setup.success) {
    const { system, messages } = setup.data;
    // A chat completion's instructions are its first message.
    const told = textOf(system ?? messages[0]?.content);
    if (told.startsWith("You are helping someone set up a Soul")) {
      return tookAsAnswer(textOf(messages.at(-1)?.content));
    }
  }

  const request = requestSchema.safeParse(body);
  if (!request.success) {
    return undefined;
  }
  const { system, messages } = request.data;
  const opened = wordsOf(messages.find(({ role }) => role === "user")?.content);
  const script = scriptOf(opened);
  const turn = messages.filter(({ role }) => role === "assistant").length;
  const reply = script?.replies[turn];
  if (typeof reply !== "function") {
    return reply;
  }
  const said = [system, ...messages.map(({ content }) => content)]
    .map(textOf)
    .join("\n");
  try {
    return reply(said);
  } catch {
    return undefined;
  }
};
