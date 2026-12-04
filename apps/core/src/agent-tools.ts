import type { Message } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-durable";
import type { JsonObject, ToolRegistration } from "@earendil-works/pi-durable";
import { z } from "zod";

import { fileKey } from "./agent-builds.ts";
import { callableBy, checkedInput, runDirect } from "./agent-capabilities.ts";
import type { Capability, CapabilityCall, Know } from "./agent-capabilities.ts";
import type { AgentApi, AgentScope } from "./agent-scope.ts";
import type { CodeRunEnd, CodeRuns, CodeStepDetails } from "./agent.ts";
import {
  describeRun,
  describeText,
  resultLimits,
  sourceHash,
} from "./code-mode.ts";
import type { CodeRunStatus } from "./code-run-statuses.ts";

// The chat's tools for what it does most (GRA-1470), besides `executeCode`:
// each capability the model may call (agent-capabilities.ts `callers`)
// offered to it as a tool of its own, from the same definition: read,
// write, edit and search its draft's files, change its definition (its
// tables, fields, access, indexes and permissions, from which its config
// and schema are generated: app-definition.ts), search the brain, ask for
// a connection, edit a workflow's draft. A call acts as
// the chat's agent for its person, under the same permission checks,
// refusals and audit records as the code's: it opens a run of its own (its
// lease, which a revocation closes, and its record), exactly as a code run
// does, and its result is withheld as one is. Nothing here reaches
// anything the chat's code can't.
//
// The thread shows each as one line saying what it did (`ChatToolCall`),
// where a code step shows its code: code is for computing, reading what
// no tool reads, and testing what the agent built.

/**
 * A tool call's details: its run's, and for a file tool, the SHA-256 of
 * each file's content by path as the call left the agent knowing it, so a
 * later turn knows what it read (`filesKnownIn`).
 */
type ToolStepDetails = CodeStepDetails & { files?: Record<string, string> };

/** What a tool runs on: the turn's APIs, whom it acts for, and its runs. */
export interface ToolDeps {
  /** The chat's object's env, which runs the capabilities a call calls. */
  env: Env;
  apis: readonly AgentApi[];
  scope: Omit<AgentScope, "runId">;
  runs: CodeRuns;
  /** The files of App drafts the agent knows as it last read or wrote them (`filesKnownIn`). */
  known: Map<string, string>;
}

/**
 * One call of a tool, run as a code run is: opened with its record (the
 * call's input as its source), its APIs answering only while it is open, and closed however it ends. What it returned reaches the model
 * as a code run's result does (`describeRun`: redacted, within the same
 * budget), or, as text it read nothing from outside for, as that text
 * (`describeText`); what it threw, as its error. A call a revocation
 * closed hands on nothing.
 */
const callAs = async (
  { env, scope, runs }: ToolDeps,
  toolCallId: string,
  tool: string,
  input: unknown,
  signal: AbortSignal | undefined,
  call: (run: CapabilityCall, guard: () => void, know: Know) => Promise<unknown>
) => {
  const source = JSON.stringify({ tool, input });
  const runId = await runs.open({
    toolCallId,
    sourceHash: await sourceHash(source),
    sourceChars: source.length,
  });
  // Stopping the turn closes the run at once, as it ends a code run: a
  // call under way is refused as it commits (`admitEffect`), and the
  // guard stops the next one from starting.
  let closing: Promise<CodeRunEnd> | undefined;
  const cancel = (): void => {
    closing ??= runs.close(runId, "cancelled");
  };
  signal?.addEventListener("abort", cancel, { once: true });
  const guard = (): void => {
    if (signal?.aborted === true) {
      throw new Error("The run was cancelled.");
    }
  };
  let status: CodeRunStatus = "crashed";
  let value: unknown;
  let failure: string | undefined;
  let end: CodeRunEnd;
  const files: Record<string, string> = {};
  const know: Know = (path, hash) => {
    files[path] = hash;
  };
  try {
    guard();
    value = await call({ env, scope: { ...scope, runId } }, guard, know);
    status = "completed";
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    status = "threw";
  } finally {
    signal?.removeEventListener("abort", cancel);
    if (signal?.aborted === true) {
      cancel();
    }
    end = await (closing ?? runs.close(runId, status));
  }
  const { status: ended, readFrom } = end;
  // Text it read nothing from outside for, a file's lines, as itself; the
  // rest as one JSON object (code-mode.ts has the rule).
  const text =
    ended === "completed" && readFrom.length === 0 && typeof value === "string"
      ? describeText(value)
      : describeRun(
          {
            status: ended,
            result: JSON.stringify(value ?? null),
            error: failure,
          },
          readFrom
        );
  const details: ToolStepDetails =
    ended === "completed" && Object.keys(files).length > 0
      ? { status: ended, runId, files }
      : { status: ended, runId };
  return {
    output: [{ type: "text" as const, text }],
    details,
    isError: ended !== "completed",
  };
};

/** The App a call of a file tool names. */
const fileToolInputSchema = z.object({ app: z.string() });

/** What a file tool's result keeps of the files it left the agent knowing. */
const knownDetailsSchema = z.object({
  files: z.record(z.string(), z.string()),
});

/** The tools that leave the agent knowing a file as it is. */
const knowingTools: ReadonlySet<string> = new Set([
  "readFile",
  "writeFile",
  "editFile",
]);

/**
 * The files the chat's agent read or wrote in `history`, by key, each with
 * the SHA-256 of its content as it last knew it: each call of `readFile`,
 * `writeFile` or `editFile` that succeeded. `editFile` edits only these,
 * and `writeFile` replaces one only while the draft still holds it as the
 * agent knew it, so neither changes a file the agent hasn't seen.
 */
export const filesKnownIn = (
  history: readonly Message[]
): Map<string, string> => {
  const apps = new Map<string, string>();
  const known = new Map<string, string>();
  for (const message of history) {
    if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type === "toolCall" && knowingTools.has(part.name)) {
          const input = fileToolInputSchema.safeParse(part.arguments);
          if (input.success) {
            apps.set(part.id, input.data.app);
          }
        }
      }
      continue;
    }
    if (message.role !== "toolResult" || message.isError) {
      continue;
    }
    const app = apps.get(message.toolCallId);
    const details = knownDetailsSchema.safeParse(message.details);
    if (app === undefined || !details.success) {
      continue;
    }
    for (const [path, hash] of Object.entries(details.data.files)) {
      known.set(fileKey(app, path), hash);
    }
  }
  return known;
};

/**
 * A capability the model may call as a tool of the turn, its calls run by `callAs`,
 * its input checked as its call from code is (`checkedInput`).
 */
const directTool = (deps: ToolDeps, of: Capability): ToolRegistration =>
  defineTool({
    name: of.name,
    description: of.description,
    parameters: of.parameters,
    ...(of.executionMode === undefined
      ? {}
      : { executionMode: of.executionMode }),
    outputLimits: resultLimits,
    prepareArguments: (args) =>
      // SAFETY: `checkedInput` passed it as the capability's parameters,
      // always an object of JSON.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      checkedInput(of, args) as JsonObject,
    execute: async (args, { callId }, { abortSignal }) =>
      await callAs(
        deps,
        callId,
        of.name,
        args,
        abortSignal,
        async (call, guard, know) =>
          await runDirect(of, call, args, { guard, know, known: deps.known })
      ),
  });

/**
 * The turn's direct tools: each capability of the chat's APIs the model
 * may call, as a tool of its own (a shared chat has none of them).
 */
export const directTools = (deps: ToolDeps): ToolRegistration[] =>
  deps.apis.flatMap(({ capabilities }) =>
    capabilities
      .filter((each) => callableBy(each, "model"))
      .map((each) => directTool(deps, each))
  );
