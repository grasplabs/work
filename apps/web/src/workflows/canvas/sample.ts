import type {
  DiagramScope,
  DiagramTask,
  TraceState,
} from "@grasp-os/shared/workflow-diagrams";

// A concept's sample (concept/workflow-canvas only, never merged): a
// client onboarding as Grasp's chat would write it, every step titled in
// plain words, with a branch, a loop, an approval and a wait, so the
// canvas concepts are judged on a real shape.

const task = (
  id: string,
  pointer: string,
  kind: string,
  label: string,
  scopes: DiagramScope[] = []
): DiagramTask => ({
  id,
  pointer,
  kind,
  label,
  detail: null,
  guarded: false,
  next: { kind: "continue" },
  scopes,
});

const scope = (
  kind: DiagramScope["kind"],
  tasks: DiagramTask[]
): DiagramScope => ({ kind, name: null, guarded: false, next: null, tasks });

export const sampleTasks: DiagramTask[] = [
  task("read", "/steps/0", "call", "Read the application in the email"),
  task("hasClient", "/steps/1", "if", "The application names a client", [
    scope("then", [
      task("open", "/steps/1/then/0", "call", "Open a client file in the CRM"),
      task(
        "letter",
        "/steps/1/then/1",
        "generate",
        "Draft a welcome letter for the client"
      ),
    ]),
    scope("else", [
      task("noClient", "/steps/1/else/0", "raise", "Stop: no client is named"),
    ]),
  ]),
  task(
    "eachDocument",
    "/steps/2",
    "forEach",
    "Go through each document they sent",
    [
      scope("each", [
        task(
          "facts",
          "/steps/2/do/0",
          "generate",
          "Pull the key facts out of the document"
        ),
      ]),
    ]
  ),
  task(
    "approve",
    "/steps/3",
    "decide",
    "Ask Finance to approve the new client"
  ),
  task(
    "contract",
    "/steps/4",
    "waitForEvent",
    "Wait up to 5 days for the signed contract"
  ),
  task("welcome", "/steps/5", "call", "Send the welcome email"),
  task(
    "register",
    "/steps/6",
    "call",
    "Look the client up in the KvK register"
  ),
  task("risk", "/steps/7", "generate", "Score the client's risk"),
  task("kickoff", "/steps/8", "call", "Book a kickoff call with the client"),
];

/** Phases the chat would group it in. */
export const samplePhases: { id: string; title: string; steps: string[] }[] = [
  { id: "intake", title: "Intake", steps: ["read", "register", "hasClient"] },
  { id: "review", title: "Review", steps: ["eachDocument", "risk", "approve"] },
  {
    id: "welcome",
    title: "Welcome",
    steps: ["contract", "welcome", "kickoff"],
  },
];

/** The last run, laid over it: waiting for the contract. */
export const sampleRun: ReadonlyMap<string, TraceState> = new Map([
  ["read", "reached"],
  ["hasClient", "reached"],
  ["open", "reached"],
  ["letter", "reached"],
  ["eachDocument", "reached"],
  ["facts", "reached"],
  ["approve", "reached"],
  ["contract", "waiting"],
]);

/** Concept E's steps: the same, in the order its phases read them. */
export const sampleTasksInOrder: DiagramTask[] = samplePhases.flatMap(
  ({ steps }) =>
    steps.flatMap((id) => sampleTasks.filter((each) => each.id === id))
);

/**
 * What each step is set to, beyond its title, as the step panel shows it:
 * in a real workflow, what its definition says (`step-body.ts` reads a
 * step's body from the draft); here, sample words.
 */
export const sampleSettings: Readonly<Record<string, Record<string, string>>> =
  {
    read: { app: "Outlook", action: "Read an email" },
    register: { app: "KvK register", action: "Look up a company" },
    hasClient: {
      condition: "The email names a client: a company name or a KvK number",
    },
    open: { app: "HubSpot", action: "Create a company" },
    letter: {
      instructions:
        "Write a short, warm welcome letter in the client's language. Name their contact person.",
    },
    noClient: {
      reason: "No client is named in the application, so nothing was set up.",
    },
    eachDocument: { items: "Each attachment in the email" },
    facts: {
      instructions:
        "Pull out the company name, KvK number, VAT number and signatory.",
    },
    risk: {
      instructions:
        "Score the risk from 1 to 5 from the facts and the register.",
    },
    approve: { who: "Finance", question: "Do we take this client on?" },
    contract: { event: "A signed contract comes back", timeout: "5 days" },
    welcome: { app: "Outlook", action: "Send an email" },
    kickoff: { app: "Outlook", action: "Book a meeting" },
  };

/**
 * Concept E's Overview, in sample figures. Each field names where its real
 * value is read today; the description has no source yet.
 */
export const sampleOverview = {
  /**
   * The dev stack's own Client onboarding (`vp run seed`), so the
   * Overview's links open a real workflow's Runs and Settings there.
   */
  workflowId: "2eb1c502-eab6-43c3-b0b2-172ef1a43c32",
  name: "Client onboarding",
  /** None today: nothing keeps a plain-language description of a workflow. */
  summary:
    "Sets up each new client who applies by email: checks who they are, has Finance approve them, and welcomes them once the contract is signed.",
  /** Its triggers, in words: `trigger-description.ts` over `workflowTriggers`. */
  triggers: [
    {
      id: "email",
      words: "When an email arrives at aanvragen@noordkade.nl",
      kind: "Email",
    },
  ],
  /** `WorkflowResource.process` (`business-process.tsx`). */
  process: "o2c",
  /**
   * The connectors it works through: `workflowAppsOf` (`workflow-apps.ts`)
   * over Integrations, `workflows.byConnection` and the version's
   * bindings; each by its integration key (`integrationKey`).
   */
  connectors: [
    {
      key: "native:microsoft-365",
      name: "Microsoft 365",
      brand: "microsoft",
      account: "aanvragen@noordkade.nl",
      connected: true,
    },
    {
      key: "composio:hubspot",
      name: "HubSpot",
      brand: "hubspot",
      account: "Noordkade Finance",
      connected: true,
    },
    {
      key: "composio:kvk",
      name: "KvK register",
      brand: null,
      account: null,
      connected: false,
    },
  ],
  /**
   * Its runs over the last 30 days: `workflows.activity`, its
   * `RunActivityWorkflow` row for this workflow (started, completed,
   * failed, completedAlone).
   */
  runs: { started: 48, completed: 43, failed: 3, completedAlone: 31 },
  /** `workflowResources.members` (`@grasp-os/shared/subject-members`). */
  members: [
    { type: "person", id: "eva", name: "Eva Bakker", role: "builder" },
    { type: "team", id: "finance", name: "Finance", role: "user" },
    { type: "team", id: "services", name: "Client services", role: "user" },
  ],
  /** `WorkflowResource.owner`, named from the organization's members. */
  builtBy: "Sanne de Wit",
  /** `WorkflowResource.currentVersion`. */
  liveVersion: 4,
  /** `WorkflowResource.createdAt`. */
  createdAt: "2026-10-14",
} as const;
