import { hook, ToolTask } from "@earendil-works/pi-durable";
import type {
  HookRegistration,
  ToolExecutionResult,
} from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import { z } from "zod";

import { auditToolCall, isRunRefusal, requireOpenRun } from "./agent-scope.ts";
import type { AgentScope } from "./agent-scope.ts";
import type { CodeRunEnd, CodeRuns, CodeStepDetails } from "./agent.ts";
import { describeScript, sourceHash } from "./code-mode.ts";
import type { CodeRunStatus } from "./code-run-statuses.ts";
import { declineWaiting } from "./held-steps.ts";

// A script's run (pi's code mode, agent.ts `codeParts`): one run per code
// tool call, opened before pi starts the script and closed with its
// result. Every call the script makes is a call of that run
// (agent-tools.ts `callInScript`), so the run's lease bounds them as it
// bounds the model's own calls: open only while the script runs, closed
// by a revocation, at most `codeLimits.subRequests` calls. pi resumes a
// script after a restart without running its finished calls again; its
// run is opened again then (`CodeRuns.open`), as it was opened, so a
// revocation since still closes it. What the model reads of a script's
// result is described here, as every result is (`describeScript`): what
// it read from, redacted, or nothing of a run a revocation closed. A
// script that made a change waiting for the person ends the turn with
// it (`terminate`): the person decides, and the model hears of it in the
// chat's next message.

/** What a script's run needs: whom it acts for, and the chat's runs. */
export interface CodeRunDeps {
  env: Env;
  scope: Omit<AgentScope, "runId">;
  runs: CodeRuns;
  /**
   * The run of the script under way, kept as it opens and closes: a
   * turn's scripts run one at a time (pi's code tool is sequential).
   */
  current: { runId?: string };
}

/** pi's header of a script's result: whether it completed, its wall time. */
const scriptHeader = /^Script (?:completed|failed)\n/u;

/**
 * The text of a script's result after pi's header, its images left out:
 * what it output and returned, and why it failed; or, for a call pi ended
 * without the script's result (a stop), what pi says of it.
 */
const textOf = (result: ToolExecutionResult): string =>
  (result.output ?? [])
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .filter((text, index) => index > 0 || !scriptHeader.test(text))
    .join("\n")
    .trim();

/** What pi says of a script the runtime ended for its CPU time. */
const cpuExceeded = /exceeded CPU time limit/u;

/** What pi says of a script whose sandbox the runtime ended otherwise: memory, say. */
const crashed = /^Script error:\nScript sandbox failed/mu;

/** What pi says of a script it ended at its deadline (`timeoutMs`). */
const timedOut = /^Script error:\nScript timed out/mu;

/** What pi says of a script that didn't load: it isn't JavaScript. */
const unloaded = /^Script error:\nSyntaxError/mu;

/** How a script ended, by pi's result. */
const statusOf = (result: ToolExecutionResult): CodeRunStatus => {
  if (result.isError !== true) {
    return "completed";
  }
  // Stopped with its turn: pi ends the call with its own words.
  if ((result.diagnostics ?? []).some(({ code }) => code === "aborted")) {
    return "cancelled";
  }
  const text = textOf(result);
  if (cpuExceeded.test(text)) {
    return "cpu_exceeded";
  }
  if (timedOut.test(text)) {
    return "wall_expired";
  }
  if (unloaded.test(text)) {
    return "load_failed";
  }
  return crashed.test(text) ? "crashed" : "threw";
};

/** Whether `diagnostics` say pi refused a call's arguments. */
const refusedInput = (result: ToolExecutionResult): boolean =>
  (result.diagnostics ?? []).some(({ code }) => code === "invalid_arguments");

/** Whether a script's run ended with changes that wait for its person. */
const waits = (end: CodeRunEnd): boolean =>
  end.held.length > 0 && end.status !== "revoked";

/**
 * pi's details of a script, each call it lists without its arguments:
 * those quote what the script read, which the chat keeps only where an
 * erasure or a revocation reaches it (the run's result), never beside it.
 */
const piCalls = z.object({ calls: z.array(z.record(z.string(), z.unknown())) });

const withoutCallArgs = (details: object): object => {
  const listed = piCalls.safeParse(details);
  return listed.success
    ? {
        ...details,
        calls: listed.data.calls.map(({ args: _args, ...call }) => call),
      }
    : details;
};

/**
 * The model's view of the script `result` of run `runId`, which ended as
 * `end`: described as every result is, and the turn ended where it held
 * changes for the person.
 */
const described = (
  result: ToolExecutionResult,
  runId: string,
  end: CodeRunEnd
): ToolExecutionResult => {
  const details: CodeStepDetails = { status: end.status, runId };
  const piDetails =
    typeof result.details === "object" &&
    result.details !== null &&
    !Array.isArray(result.details)
      ? withoutCallArgs(result.details)
      : {};
  return {
    output: [
      {
        type: "text",
        text: describeScript(
          { status: end.status, text: textOf(result) },
          end.readFrom,
          end.held
        ),
      },
    ],
    details: { ...piDetails, ...details },
    isError: end.status !== "completed",
    ...(waits(end) ? { control: { terminate: true } } : {}),
  };
};

/**
 * Opens a script's run before pi starts it, and closes it with its
 * result, which it describes for the model (`described`); and counts and
 * records a script's call whose input pi refused, under the capability's
 * name, as any call of the run is.
 */
export const codeRunHooks = ({
  env,
  scope,
  runs,
  current,
}: CodeRunDeps): HookRegistration =>
  hook(ToolTask, {
    beforeTool: async (call) => {
      if (call.name === CODEMODE_TOOL_NAME && call.parent === undefined) {
        const { code: given } = call.arguments;
        const code = typeof given === "string" ? given : "";
        current.runId = await runs.open({
          toolCallId: call.id,
          sourceHash: await sourceHash(code),
          sourceChars: code.length,
        });
      }
      return {};
    },
    afterTool: async (call, result) => {
      if (call.parent !== undefined) {
        const runId = refusedInput(result)
          ? await runs.of(call.parent.callId)
          : undefined;
        if (runId !== undefined) {
          const inRun = { ...scope, runId };
          try {
            await requireOpenRun(env, inRun, call.name);
            await auditToolCall(
              env,
              inRun,
              { method: call.name },
              { outcome: "refused", reason: "agent.input_invalid" }
            );
          } catch (error) {
            // A run that closed meanwhile records its own refusal.
            if (!isRunRefusal(error)) {
              throw error;
            }
          }
        }
        return result;
      }
      const runId =
        call.name === CODEMODE_TOOL_NAME ? await runs.of(call.id) : undefined;
      if (runId === undefined) {
        return result;
      }
      if (current.runId === runId) {
        current.runId = undefined;
      }
      const end = await runs.close(runId, statusOf(result));
      // A run a revocation closed waits on nothing: what it held is
      // declined in connect, where nothing would answer it any more.
      if (end.status === "revoked" && end.held.length > 0) {
        await declineWaiting(
          env,
          scope.personId,
          end.held.map((id) => ({ id, key: id, reason: null, answer: null }))
        );
      }
      // A stopped script's call ends as pi ends it: nothing of the script
      // reaches the model.
      if (end.status === "cancelled") {
        return result;
      }
      return described(result, runId, end);
    },
  });
