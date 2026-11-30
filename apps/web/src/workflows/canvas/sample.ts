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
