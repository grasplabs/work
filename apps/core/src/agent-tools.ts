import { awaitWithContext } from "@earendil-works/chord/context";
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Message } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-durable";
import type { JsonObject, ToolRegistration } from "@earendil-works/pi-durable";
import { definitionToolNames } from "@grasp-os/shared/chat-tools";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { z } from "zod";

import { fileKey } from "./agent-builds.ts";
import {
  callableBy,
  checkedInput,
  runCapability,
} from "./agent-capabilities.ts";
import type { Capability, CapabilityCall, Know } from "./agent-capabilities.ts";
import { runRefusal } from "./agent-scope.ts";
import type { AgentApi, AgentScope } from "./agent-scope.ts";
import type { CodeRunEnd, CodeRuns, CodeStepDetails } from "./agent.ts";
import { resultLimits } from "./code-mode.ts";
import type { CodeRunStatus } from "./platform/code-run-statuses.ts";
import { describeRun, describeText } from "./run-result.ts";

// The chat's capabilities as pi tools (GRA-1470), one per capability
// (agent-capabilities.ts), offered to whom it says (`callers`): a script
// calls it as `tools.<name>(input)` in pi's code mode, and the model calls
// the ones it may as tools of their own (read, write, edit and search its
// draft's files, change its definition, search the brain, ask for a
// connection, edit a workflow's draft). A call acts as the chat's agent
// for its person, under the same permission checks, refusals and audit
// records either way. A script's calls run in its run (code-runs.ts): its
// lease, which a revocation closes, and its record. The model's own call
// opens a run of its own, exactly as a script does, and its result is
// withheld as a script's is. Nothing a script reaches is beyond what the
// model's own calls reach.
//
// The thread shows the model's own call as one line saying what it did
// (`ChatToolCall`), and a script's as a code step with its calls under it:
// code is for computing, reading what no tool reads, and testing what the
// agent built.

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
export const callAs = async (
  { env, scope, runs }: Pick<ToolDeps, "env" | "scope" | "runs">,
  toolCallId: string,
  tool: string,
  input: unknown,
  signal: AbortSignal | undefined,
  call: (run: CapabilityCall, guard: () => void, know: Know) => Promise<unknown>
) => {
  const source = JSON.stringify({ tool, input });
  const runId = await runs.open({
    toolCallId,
    sourceHash: await sha256Hex(source),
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
  // rest as one JSON object (run-result.ts has the rule).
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
  return ended === "completed"
    ? {
        output: [{ type: "text" as const, text }],
        // SAFETY: a capability's answer is JSON its `returns` declares,
        // which pi checks against `structuredOutputSchema`.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        structuredOutput: (value ?? null) as JsonValue,
        details,
      }
    : { output: [{ type: "text" as const, text }], details, isError: true };
};

/** The App a call of a file tool names. */
const fileToolInputSchema = z.object({ app: z.string() });

/** What a file tool's result keeps of the files it left the agent knowing. */
const knownDetailsSchema = z.object({
  files: z.record(z.string(), z.string()),
});

/**
 * The tools that leave the agent knowing a file as it is: the file tools,
 * and the definition tools, of the files the definition generates.
 */
const knowingTools: ReadonlySet<string> = new Set([
  "readFile",
  "writeFile",
  "editFile",
  ...definitionToolNames,
]);

/**
 * The files the chat's agent read or wrote in `history`, by key, each with
 * the SHA-256 of its content as it last knew it: each call of a
 * `knowingTools` tool that succeeded. `editFile` edits only these, and
 * `writeFile` and the definition tools change one only while the draft
 * still holds it as the agent knew it, so none changes a file the agent
 * hasn't seen.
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
 * pi's name of a script's call (`<code tool call>/c<n>`, from 1): its last
 * `/c<n>`, whatever the code tool call's ID holds.
 */
const nestedCall = /^(?<script>.+)\/c[1-9]\d*$/u;

/**
 * The code tool call a script's call `callId` is nested in: pi names it
 * `<code tool call>/c<n>`.
 */
export const scriptCallOf = (callId: string): string | undefined =>
  nestedCall.exec(callId)?.groups?.script;

/**
 * One call of a script, in the run of the code tool call it is nested in
 * (`CodeRuns.of`): refused as a call of an ended run where that run has
 * closed, or the call isn't a script's.
 */
const callInScript = async (
  { env, scope, runs, known }: ToolDeps,
  of: Capability,
  callId: string,
  input: unknown,
  context: Context
) => {
  const script = scriptCallOf(callId);
  const runId = script === undefined ? undefined : await runs.of(script);
  if (runId === undefined) {
    throw runRefusal("ended");
  }
  // A call still under way when the turn stops ends with it, so a stop
  // never waits on an outside system: its run is closed by then, so
  // nothing the call still does is admitted or handed on.
  const answer = await awaitWithContext(
    runCapability(of, { env, scope: { ...scope, runId } }, input, {
      guard: () => {
        context.abortSignal?.throwIfAborted();
      },
      known,
    }),
    context
  );
  // What a script gets is the answer itself; the model never reads a
  // script's call, only what the script outputs.
  return {
    output: [{ type: "text" as const, text: "" }],
    // SAFETY: a capability's answer is JSON its `returns` declares, which
    // pi checks against `structuredOutputSchema`.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    structuredOutput: (answer ?? null) as JsonValue,
  };
};

/**
 * A capability as a pi tool of the turn, for whom it says: a script's
 * calls run in its run (`callInScript`), the model's own by `callAs`.
 * Its input is checked as pi prepares a call (`checkedInput`), whoever
 * calls it, and what it answers pi holds to its `returns`.
 */
const capabilityTool = (deps: ToolDeps, of: Capability): ToolRegistration =>
  defineTool({
    name: of.name,
    description: of.description,
    parameters: of.parameters,
    structuredOutputSchema: of.returns,
    callers: of.callers.map((caller) =>
      caller === "code" ? "tools" : "model"
    ),
    ...(of.executionMode === undefined
      ? {}
      : { executionMode: of.executionMode }),
    outputLimits: resultLimits,
    prepareArguments: (args) =>
      // SAFETY: `checkedInput` passed it as the capability's parameters,
      // always an object of JSON.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      checkedInput(of, args) as JsonObject,
    execute: async (args, { callId }, context) => {
      const { abortSignal } = context;
      if (scriptCallOf(callId) !== undefined) {
        return await callInScript(deps, of, callId, args, context);
      }
      const answer = await callAs(
        deps,
        callId,
        of.name,
        args,
        abortSignal,
        async (call, guard, know) =>
          await runCapability(of, call, args, {
            guard,
            know,
            known: deps.known,
          })
      );
      return of.endsTurn === true && answer.isError !== true
        ? { ...answer, control: { terminate: true } }
        : answer;
    },
  });

/**
 * The turn's capabilities `which` takes, as pi tools: each of the chat's
 * APIs', for whom it says.
 */
export const capabilityTools = (
  deps: ToolDeps,
  which: (each: Capability) => boolean
): ToolRegistration[] =>
  deps.apis.flatMap(({ capabilities }) =>
    capabilities
      .filter(
        (each) =>
          (callableBy(each, "code") || callableBy(each, "model")) && which(each)
      )
      .map((each) => capabilityTool(deps, each))
  );
